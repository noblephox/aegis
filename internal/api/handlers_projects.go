package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/noblephox/aegis/internal/caddy"
	"github.com/noblephox/aegis/internal/store"
)

// projectPayload names the fields to set; an edit leaves the others alone.
type projectPayload struct {
	Name         *string           `json:"name"`
	Domain       *string           `json:"domain"`  // from clients that know only one; see mergeDomains
	Domains      listPart          `json:"domains"` // may be empty
	Server       *string           `json:"server"`  // "" is this machine
	Upstream     *string           `json:"upstream"`
	Enabled      *bool             `json:"enabled"`
	AuthMode     *string           `json:"auth_mode"` // "public" | "protected"
	MTLSEnabled  *bool             `json:"mtls_enabled"`
	SSOEnabled   *bool             `json:"sso_enabled"`
	TokenEnabled *bool             `json:"token_enabled"`
	Groups       listPart          `json:"groups"`
	GroupsMatch  string            `json:"groups_match"` // see mergeProject
	Rules        *[]store.PathRule `json:"rules"`
	RestAccess   *string           `json:"rest_access"`
	PublicPaths  listPart          `json:"public_paths"` // from clients that know no rules
	Note         *string           `json:"note"`
	Version      *int64            `json:"version"` // of the state that was edited
}

// listPart is a list that may be left out; null is an empty one.
type listPart struct {
	named bool
	items []string
}

func (l *listPart) UnmarshalJSON(raw []byte) error {
	l.named = true
	return json.Unmarshal(raw, &l.items)
}

// projectBody has room for all rules with all their groups.
const projectBody = 1 << 20

func setIf[T any](dst *T, v *T) {
	if v != nil {
		*dst = *v
	}
}

type projectResponse struct {
	store.Project
	CaddyfilePreview string   `json:"caddyfile_preview"`
	Env              []string `json:"env"`
	LoopbackWarning  bool     `json:"loopback_warning"`
	NewDomains       []string `json:"new_domains"` // Caddy gets them within a minute; see holdNew
}

func (s *Server) decorateProject(p store.Project, params caddy.RenderParams, revealSecret bool) projectResponse {
	return projectResponse{
		Project:          p,
		CaddyfilePreview: caddy.RenderProjectPreview(p, params),
		Env:              caddy.EnvLines(p, revealSecret),
		LoopbackWarning:  p.Server == "" && !caddy.IsLoopbackUpstream(p.Upstream),
		NewDomains:       s.heldOf(p.Domains),
	}
}

const noticeAnyGroup = "This project used to ask for all of its groups. From now on one of them is enough."

// namesFit refuses names under none of the domains here. Those that a project
// has already may stay, unless it uses SSO: the portal can't sign in there.
func namesFit(ctx context.Context, t *store.Store, had, names []string, sso bool) error {
	domains, err := t.ListDomains(ctx)
	if err != nil {
		return err
	}
	if len(domains) == 0 {
		return nil
	}
	for _, h := range names {
		if store.DomainOf(domains, h) != nil || !sso && slices.Contains(had, h) {
			continue
		}
		return badRequest(fmt.Errorf("%q is under none of the domains here. Add its domain first: sudo aegis domains add <domain>", h))
	}
	return nil
}

// mergeProject puts the named fields over base (the zero value for a new
// project) and checks the outcome. The notice is something the admin has to
// be told about it.
//
// "All groups must match" is no longer offered, but a project that still has
// it keeps it until its groups or its way of signing in are changed. Clients
// send groups_match "any" with every save, so that alone means nothing.
func (s *Server) mergeProject(ctx context.Context, t *store.Store, base store.ProjectInput, body projectPayload) (in store.ProjectInput, notice string, err error) {
	fail := func(err error) (store.ProjectInput, string, error) { return store.ProjectInput{}, "", err }
	isNew := base.Name == ""
	in = base

	if isNew || body.Name != nil {
		setIf(&in.Name, body.Name)
		if in.Name, err = caddy.ValidateDisplayName(in.Name); err != nil {
			return fail(badRequest(err))
		}
	}
	if in.Domains, err = mergeDomains(base.Domains, body); err != nil {
		return fail(badRequest(err))
	}
	if body.Server != nil {
		in.Server = strings.ToLower(strings.TrimSpace(*body.Server))
		if in.Server != "" {
			if _, err := t.GetServer(ctx, in.Server); errors.Is(err, store.ErrNotFound) {
				return fail(badRequest(fmt.Errorf("there is no server %q; see: aegis servers", in.Server)))
			} else if err != nil {
				return fail(err)
			}
		}
	}
	if isNew || body.Upstream != nil || in.Server != base.Server {
		setIf(&in.Upstream, body.Upstream)
		if in.Server == "" {
			in.Upstream, err = caddy.ValidateUpstreamSafe(in.Upstream, s.cfg.ListenPort)
		} else { // names mean what they mean over there, and the agent decides what it opens
			in.Upstream, err = caddy.ValidateUpstream(in.Upstream)
		}
		if err != nil {
			return fail(badRequest(err))
		}
	}

	ssoCfg, err := t.GetSSOConfig(ctx)
	if err != nil {
		return fail(err)
	}
	if ssoCfg.State != store.SSOOff && slices.Contains(in.Domains, ssoCfg.Host) {
		return fail(badRequest(fmt.Errorf("domain %q is reserved for the built-in SSO portal", ssoCfg.Host)))
	}

	sso := body.SSOEnabled != nil && *body.SSOEnabled || body.SSOEnabled == nil && in.SSOEnabled
	if err := namesFit(ctx, t, base.Domains, in.Domains, sso); err != nil {
		return fail(err)
	}

	setIf(&in.AuthMode, body.AuthMode)
	in.AuthMode = strings.ToLower(strings.TrimSpace(in.AuthMode))
	if in.AuthMode == "" {
		in.AuthMode = store.AuthModeProtected
	}
	setIf(&in.MTLSEnabled, body.MTLSEnabled)
	setIf(&in.SSOEnabled, body.SSOEnabled)
	setIf(&in.TokenEnabled, body.TokenEnabled)
	switch in.AuthMode {
	case store.AuthModePublic:
		if body.Rules != nil && len(*body.Rules) > 0 {
			return fail(badRequest(errors.New("a public project has no rules: anyone may open every path. To close only some, make it protected and set rest_access to anyone")))
		}
		in.MTLSEnabled, in.SSOEnabled, in.TokenEnabled = false, false, false
		in.Groups, in.Rules, in.RestAccess = []string{}, []store.PathRule{}, store.AccessGroups
	case store.AuthModeProtected:
		if !in.MTLSEnabled && !in.SSOEnabled && !in.TokenEnabled {
			return fail(badRequest(errors.New("protected project must enable at least one auth method (mtls, sso, or token)")))
		}
		if body.Groups.named {
			if in.Groups, err = caddy.NormalizeGroups(body.Groups.items); err != nil {
				return fail(badRequest(err))
			}
		} else if isNew {
			if in.Groups, err = t.DefaultGroups(ctx, true); err != nil {
				return fail(err)
			}
		}
		if in.Rules, in.RestAccess, err = mergeRules(base, body); err != nil {
			return fail(badRequest(err))
		}
	default:
		return fail(badRequest(errors.New("auth mode must be public or protected")))
	}

	wantMatch := strings.ToLower(strings.TrimSpace(body.GroupsMatch))
	if wantMatch != "" && wantMatch != store.MatchAny && !(wantMatch == store.MatchAll && base.GroupsMatch == store.MatchAll) {
		return fail(badRequest(errors.New("groups_match must be 'any'")))
	}
	if base.GroupsMatch != store.MatchAll || !sameDoors(base, in) {
		in.GroupsMatch = store.MatchAny
	}
	if base.GroupsMatch == store.MatchAll && in.GroupsMatch == store.MatchAny && len(in.Groups) > 1 {
		notice = noticeAnyGroup
	}

	if isNew {
		in.Enabled = true
	}
	setIf(&in.Enabled, body.Enabled)
	setIf(&in.Note, body.Note)
	in.Note = strings.TrimSpace(in.Note)
	if utf8.RuneCountInString(in.Note) > 500 {
		return fail(badRequest(errors.New("note can have at most 500 characters")))
	}
	return in, notice, nil
}

// mergeRules puts the rules of a request in place of the present ones. The public
// paths of an older client stand for the rules for anyone: those it still names
// keep their place, new ones go to the top, where they always were in effect.
func mergeRules(base store.ProjectInput, body projectPayload) ([]store.PathRule, string, error) {
	rules, rest := base.Rules, base.RestAccess
	if body.Rules != nil {
		rules = *body.Rules
	} else if body.PublicPaths.named {
		paths, err := caddy.NormalizePublicPaths(body.PublicPaths.items)
		if err != nil {
			return nil, "", err
		}
		kept := []store.PathRule{}
		for _, r := range rules {
			i := slices.Index(paths, r.Path)
			if r.Access != store.AccessAnyone || i >= 0 {
				kept = append(kept, r)
			}
			if i >= 0 {
				paths = slices.Delete(paths, i, i+1)
			}
		}
		added := []store.PathRule{}
		for _, p := range paths {
			added = append(added, store.PathRule{Path: p, Access: store.AccessAnyone})
		}
		rules = append(added, kept...)
	}
	rules, err := caddy.NormalizeRules(rules)
	if err != nil {
		return nil, "", err
	}
	setIf(&rest, body.RestAccess)
	switch rest {
	case "":
		rest = store.AccessGroups
	case store.AccessGroups:
	case store.AccessAnyone:
		if !slices.ContainsFunc(rules, func(r store.PathRule) bool { return r.Access == store.AccessGroups }) {
			return nil, "", errors.New("anyone could open everything: make the project public instead, or give a path to groups")
		}
	default:
		return nil, "", errors.New("rest_access must be groups or anyone")
	}
	return rules, rest, nil
}

// panelStaysGuarded: the panel's API goes by the groups of the project alone, and
// a panel that is open in part gives nobody anything.
func panelStaysGuarded(ctx context.Context, t *store.Store, id int64, in store.ProjectInput) error {
	panel, err := t.GetPanelProject(ctx)
	if errors.Is(err, store.ErrNotFound) || err == nil && panel.ID != id {
		return nil
	}
	if err != nil {
		return err
	}
	if in.RestAccess == store.AccessAnyone || slices.ContainsFunc(in.Rules, func(r store.PathRule) bool { return r.Access == store.AccessGroups }) {
		return badRequest(errors.New("this is the panel's own project: it can't have paths with their own groups"))
	}
	return nil
}

func sameAccess(a, b store.ProjectInput) bool {
	return sameDoors(a, b) && sameRules(a, b)
}

func sameRules(a, b store.ProjectInput) bool {
	return (a.RestAccess == store.AccessAnyone) == (b.RestAccess == store.AccessAnyone) &&
		slices.EqualFunc(a.Rules, b.Rules, func(x, y store.PathRule) bool {
			return x.Path == y.Path && x.Access == y.Access && slices.Equal(sorted(x.Groups), sorted(y.Groups))
		})
}

func sameDoors(a, b store.ProjectInput) bool {
	return a.AuthMode == b.AuthMode && a.MTLSEnabled == b.MTLSEnabled && a.SSOEnabled == b.SSOEnabled &&
		a.TokenEnabled == b.TokenEnabled && !lost(a.Groups, b.Groups) && !lost(b.Groups, a.Groups)
}

func inputOf(p store.Project) store.ProjectInput {
	return store.ProjectInput{
		Name: p.Name, Domains: p.Domains, Server: p.Server, Upstream: p.Upstream, Enabled: p.Enabled,
		AuthMode: p.AuthMode, MTLSEnabled: p.MTLSEnabled, SSOEnabled: p.SSOEnabled, TokenEnabled: p.TokenEnabled,
		Groups: p.Groups, GroupsMatch: p.GroupsMatch, ProxySecret: p.ProxySecret,
		Rules: p.Rules, RestAccess: p.RestAccess, Note: p.Note,
	}
}

// projectDiff is for the audit log: every changed field, never the secret.
func projectDiff(a, b store.ProjectInput) map[string]any {
	return diff(
		field{"name", a.Name, b.Name},
		field{"domains", sorted(a.Domains), sorted(b.Domains)},
		field{"server", a.Server, b.Server},
		field{"upstream", a.Upstream, b.Upstream},
		field{"enabled", a.Enabled, b.Enabled},
		field{"auth", authWords(a), authWords(b)},
		field{"groups", sorted(a.Groups), sorted(b.Groups)},
		field{"groups_match", a.GroupsMatch, b.GroupsMatch},
		field{"rules", ruleWords(a.Rules), ruleWords(b.Rules)},
		field{"rest_access", restWord(a), restWord(b)},
		field{"note", a.Note, b.Note},
	)
}

// ruleWords are the rules in order: "/admin/* ops,sudo".
func ruleWords(rules []store.PathRule) []string {
	out := []string{}
	for _, r := range rules {
		who := strings.Join(sorted(r.Groups), ",")
		if r.Access == store.AccessAnyone {
			who = store.AccessAnyone
		} else if who == "" {
			who = "nobody"
		}
		out = append(out, r.Path+" "+who)
	}
	return out
}

func restWord(in store.ProjectInput) string {
	if in.RestAccess == store.AccessAnyone {
		return store.AccessAnyone
	}
	return store.AccessGroups
}

func sorted(items []string) []string {
	out := append([]string{}, items...)
	sort.Strings(out)
	return out
}

// authWords is "public" or the methods as in the CLI: "mtls,sso".
func authWords(in store.ProjectInput) string {
	if in.AuthMode == store.AuthModePublic {
		return store.AuthModePublic
	}
	var on []string
	for _, m := range []struct {
		name string
		on   bool
	}{{"mtls", in.MTLSEnabled}, {"sso", in.SSOEnabled}, {"token", in.TokenEnabled}} {
		if m.on {
			on = append(on, m.name)
		}
	}
	return strings.Join(on, ",")
}

func findProject(ctx context.Context, t *store.Store, key string) (*store.Project, error) {
	p, err := t.GetProjectByNameOrDomain(ctx, key)
	if errors.Is(err, store.ErrNotFound) {
		if _, err := strconv.Atoi(key); err == nil { // nobody was ever shown this number
			return nil, &apiError{status: http.StatusNotFound, detail: "This project is not here any more."}
		}
		return nil, &apiError{status: http.StatusNotFound, detail: fmt.Sprintf("Project %s not found.", key)}
	}
	return p, err
}

// saveProject creates the project (id 0) or updates it.
func saveProject(ctx context.Context, t *store.Store, id int64, oldName string, in store.ProjectInput) (*store.Project, error) {
	if id == 0 || !strings.EqualFold(in.Name, oldName) {
		taken, err := t.ProjectNameTaken(ctx, in.Name, id)
		if err != nil {
			return nil, err
		}
		if taken {
			return nil, &apiError{status: http.StatusConflict, detail: fmt.Sprintf("another project is already called %q; choose another name", in.Name)}
		}
	}
	var p *store.Project
	var err error
	if id == 0 {
		p, err = t.CreateProject(ctx, in)
	} else {
		p, err = t.UpdateProject(ctx, id, in)
	}
	if errors.Is(err, store.ErrConflict) {
		for _, h := range in.Domains {
			if other, err := t.GetProjectByDomain(ctx, h); err == nil && other.ID != id {
				return nil, &apiError{status: http.StatusConflict, detail: fmt.Sprintf("%s is already registered: it is a domain of the project %q", h, other.Name)}
			}
		}
		return nil, &apiError{status: http.StatusConflict, detail: "another project already has one of these domains"}
	}
	return p, err
}

func (s *Server) handleProjectsList(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	projects, err := s.store.ListProjects(ctx)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	params, err := s.renderParams(ctx, s.store)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}

	managed := make([]projectResponse, 0, len(projects))
	managedSet := make(map[string]struct{}, len(projects))
	for _, p := range projects {
		managed = append(managed, s.decorateProject(p, params, false))
		for _, h := range p.Domains {
			managedSet[h] = struct{}{}
		}
	}

	external := []caddy.DiscoveredSite{}
	if s.caddy != nil {
		if discovered, err := s.caddy.DiscoverSites(ctx); err == nil {
			for _, d := range discovered {
				if _, ok := managedSet[d.Domain]; ok {
					continue
				}
				if params.SSO.State != store.SSOOff && d.Domain == params.SSO.Host {
					continue
				}
				external = append(external, d)
			}
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"managed":  managed,
		"external": external,
	})
}

func (s *Server) handleProjectGet(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	p, err := findProject(ctx, s.store, r.PathValue("id"))
	if err != nil {
		s.writeFailure(w, err)
		return
	}
	params, err := s.renderParams(ctx, s.store)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	reveal := r.URL.Query().Get("reveal_secret") == "1"
	writeJSON(w, http.StatusOK, map[string]any{
		"project": s.decorateProject(*p, params, reveal),
	})
}

func (s *Server) handleProjectPreview(w http.ResponseWriter, r *http.Request) {
	var body struct {
		projectPayload
		ID int64 `json:"id"` // of the project that is edited
	}
	if err := decodeJSON(r, &body, projectBody); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	ctx := r.Context()
	base := store.ProjectInput{ProxySecret: "<project-proxy-secret>"}
	if old, err := s.store.GetProjectByID(ctx, body.ID); err == nil {
		base.Domains = old.Domains // it may keep a name that a new project can't have
	}
	in, _, err := s.mergeProject(ctx, s.store, base, body.projectPayload)
	if err != nil {
		s.writeFailure(w, err)
		return
	}
	params, err := s.renderParams(ctx, s.store)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	previewProj := store.Project{
		ID:           body.ID,
		Name:         in.Name,
		Domains:      in.Domains,
		Server:       in.Server,
		Upstream:     in.Upstream,
		Enabled:      in.Enabled,
		AuthMode:     in.AuthMode,
		MTLSEnabled:  in.MTLSEnabled,
		SSOEnabled:   in.SSOEnabled,
		TokenEnabled: in.TokenEnabled,
		Groups:       in.Groups,
		GroupsMatch:  in.GroupsMatch,
		ProxySecret:  in.ProxySecret,
		Rules:        in.Rules,
		RestAccess:   in.RestAccess,
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"caddyfile_preview": caddy.RenderProjectPreview(previewProj, params),
		"env":               caddy.EnvLines(previewProj, false),
		"loopback_warning":  in.Server == "" && !caddy.IsLoopbackUpstream(in.Upstream),
	})
}

func (s *Server) handleProjectCreate(w http.ResponseWriter, r *http.Request) {
	var body projectPayload
	if err := decodeJSON(r, &body, projectBody); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	ctx := r.Context()
	secret, err := store.NewProxySecret()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	if !s.lockSync(w) {
		return
	}
	defer s.syncMu.Unlock()

	var p *store.Project
	ok := s.change(w, r, func(t *store.Store) error {
		in, _, err := s.mergeProject(ctx, t, store.ProjectInput{ProxySecret: secret}, body)
		if err != nil {
			return err
		}
		if p, err = saveProject(ctx, t, 0, "", in); err != nil {
			return err
		}
		return t.RecordAudit(ctx, actorFrom(r), "project.create", "project", p.Name, map[string]any{
			"name": p.Name, "upstream": p.Upstream, "server": p.Server, "domains": p.Domains, "enabled": p.Enabled, "auth": authWords(in),
			"groups": p.Groups, "rules": ruleWords(p.Rules), "rest_access": p.RestAccess,
		})
	})
	if !ok {
		return
	}
	params, _ := s.renderParams(ctx, s.store)
	writeJSON(w, http.StatusCreated, map[string]any{
		"project": s.decorateProject(*p, params, true),
	})
}

func (s *Server) handleProjectUpdate(w http.ResponseWriter, r *http.Request) {
	var body projectPayload
	if err := decodeJSON(r, &body, projectBody); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	s.updateProject(w, r, func(*store.Store, *store.Project) (projectPayload, error) { return body, nil })
}

// updateProject applies what edit makes of the project as it is now.
func (s *Server) updateProject(w http.ResponseWriter, r *http.Request, edit func(*store.Store, *store.Project) (projectPayload, error)) {
	ctx := r.Context()
	if !s.lockSync(w) {
		return
	}
	defer s.syncMu.Unlock()

	var before, after *store.Project
	var notice string
	ok := s.changeAccess(w, r, func(t *store.Store) (string, error) {
		var err error
		if before, err = findProject(ctx, t, r.PathValue("id")); err != nil {
			return "", err
		}
		body, err := edit(t, before)
		if err != nil {
			return "", err
		}
		if body.Version != nil && *body.Version != before.Version {
			params, err := s.renderParams(ctx, t)
			if err != nil {
				return "", err
			}
			return "", changedMeanwhile("project", s.decorateProject(*before, params, false))
		}
		var in store.ProjectInput
		if in, notice, err = s.mergeProject(ctx, t, inputOf(*before), body); err != nil {
			return "", err
		}
		if err := panelStaysGuarded(ctx, t, before.ID, in); err != nil {
			return "", err
		}
		changes := projectDiff(inputOf(*before), in)
		if len(changes) == 0 {
			after = before
			return "", nil
		}
		if after, err = saveProject(ctx, t, before.ID, before.Name, in); err != nil {
			return "", err
		}
		if err := t.RecordAudit(ctx, actorFrom(r), "project.update", "project", after.Name, changes); err != nil {
			return "", err
		}
		return lostHost(ctx, t, *before, *after)
	})
	if !ok {
		return
	}
	params, _ := s.renderParams(ctx, s.store)
	resp := map[string]any{"project": s.decorateProject(*after, params, false)}
	if notice != "" {
		resp["notice"] = notice
	}
	writeJSON(w, http.StatusOK, resp)
}

// changedMeanwhile answers an edit of a state that is no longer the present
// one, which it sends along.
func changedMeanwhile(what string, now any) error {
	return &apiError{
		status: http.StatusConflict,
		detail: "Somebody else changed this " + what + " meanwhile. Nothing was saved. Look at it as it is now, then try again.",
		extra:  map[string]any{"code": "changed", what: now},
	}
}

func (s *Server) handleProjectDelete(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	if !s.lockSync(w) {
		return
	}
	defer s.syncMu.Unlock()

	if s.change(w, r, func(t *store.Store) error {
		p, err := findProject(ctx, t, r.PathValue("id"))
		if err != nil {
			return err
		}
		if err := t.DeleteProject(ctx, p.ID); err != nil {
			return err
		}
		return t.RecordAudit(ctx, actorFrom(r), "project.delete", "project", p.Name, map[string]any{"domains": p.Domains, "upstream": p.Upstream, "groups": p.Groups})
	}) {
		w.WriteHeader(http.StatusNoContent)
	}
}

// ---------- Optional Web Panel Bootstrap (`aegis frontend add / remove`) ----------

func (s *Server) handleFrontendAdd(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Host  string `json:"host"`
		Port  int    `json:"port"`
		Group string `json:"group"`
	}
	if err := decodeJSON(r, &body, 8*1024); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	group := ""
	if strings.TrimSpace(body.Group) != "" {
		g, err := caddy.ValidateGroup(body.Group)
		if err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		group = g
	}
	host, err := caddy.ValidateDomain(body.Host)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	port := body.Port
	if port < 0 || port > 65535 || (port != 0 && port == s.cfg.ListenPort) {
		writeErr(w, http.StatusBadRequest, fmt.Sprintf("invalid panel port %d (must be 1..65535 and not the Aegis port %d)", port, s.cfg.ListenPort))
		return
	}

	ctx := r.Context()
	freshSecret, err := store.NewProxySecret()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	if !s.lockSync(w) {
		return
	}
	defer s.syncMu.Unlock()

	var saved *store.Project
	ok := s.changeAccess(w, r, func(t *store.Store) (string, error) {
		ssoCfg, err := t.GetSSOConfig(ctx)
		if err != nil {
			return "", err
		}
		if ssoCfg.State != store.SSOOff && host == ssoCfg.Host {
			return "", &apiError{status: http.StatusConflict, detail: "frontend host cannot match SSO portal host"}
		}

		// Re-running setup keeps the panel's secret, so a running panel keeps
		// working, and everything on the project that the request does not name:
		// its groups, its upstream, and being disabled.
		before := store.ProjectInput{}
		in := store.ProjectInput{
			Name:        "Aegis Panel",
			AuthMode:    store.AuthModeProtected,
			MTLSEnabled: true,
			ProxySecret: freshSecret,
			Note:        "Aegis web panel",
			Enabled:     true,
		}
		var id int64
		var was store.Project
		existing, err := t.GetPanelProject(ctx)
		if err == nil {
			id, was, before = existing.ID, *existing, inputOf(*existing)
			in = before
			if in.ProxySecret == "" {
				in.ProxySecret = freshSecret
			}
		} else if !errors.Is(err, store.ErrNotFound) {
			return "", err
		} else {
			if port == 0 {
				port = 3100
			}
			if group == "" {
				group = store.ReservedSudoGroup
			}
		}
		switch {
		case slices.Contains(in.Domains, host):
		case len(in.Domains) > 1:
			in.Domains = append(slices.Clone(in.Domains), host)
		default: // it moves
			in.Domains = []string{host}
		}
		if err := namesFit(ctx, t, before.Domains, in.Domains, false); err != nil {
			return "", err
		}
		if port != 0 {
			in.Upstream = "127.0.0.1:" + strconv.Itoa(port)
		}
		if group != "" {
			if _, err := t.EnsureGroup(ctx, group, "Web panel access"); err != nil {
				return "", err
			}
			if err := t.SetSetting(ctx, store.SettingPanelGroup, group); err != nil {
				return "", err
			}
			in.Groups, in.GroupsMatch = []string{group}, store.MatchAny
		}
		if saved, err = saveProject(ctx, t, id, before.Name, in); err != nil {
			return "", err
		}
		if err := t.SetPanelProjectID(ctx, saved.ID); err != nil {
			return "", err
		}
		details := map[string]any{"upstream": saved.Upstream, "group": group}
		if id != 0 {
			details = projectDiff(before, in)
		}
		if err := t.RecordAudit(ctx, actorFrom(r), "frontend.add", "project", saved.Name, details); err != nil {
			return "", err
		}
		return lostHost(ctx, t, was, *saved)
	})
	if !ok {
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"project":       saved,
		"host":          host,
		"port":          upstreamPort(saved.Upstream),
		"backend_url":   "http://" + s.cfg.ListenAddr + "/api/v1",
		"backend_token": s.cfg.BackendToken,
		"proxy_secret":  saved.ProxySecret,
		"auth_mode":     "headers",
		"group":         strings.Join(saved.Groups, ","),
	})
}

// upstreamPort reads the port of 127.0.0.1:3100 or http://127.0.0.1:3100.
func upstreamPort(upstream string) int {
	port, _ := strconv.Atoi(upstream[strings.LastIndexByte(upstream, ':')+1:])
	return port
}

func (s *Server) handleFrontendRemove(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	if !s.lockSync(w) {
		return
	}
	defer s.syncMu.Unlock()

	if s.change(w, r, func(t *store.Store) error {
		panel, err := t.GetPanelProject(ctx)
		if errors.Is(err, store.ErrNotFound) {
			return &apiError{status: http.StatusNotFound, detail: "No web panel frontend is registered."}
		}
		if err != nil {
			return err
		}
		if err := t.DeleteProject(ctx, panel.ID); err != nil {
			return err
		}
		return t.RecordAudit(ctx, actorFrom(r), "frontend.remove", "project", panel.Name, nil)
	}) {
		w.WriteHeader(http.StatusNoContent)
	}
}
