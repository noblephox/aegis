package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/noblephox/aegis/internal/caddy"
	"github.com/noblephox/aegis/internal/store"
)

// projectPayload names the fields to set; an edit leaves the others alone.
type projectPayload struct {
	Name         *string  `json:"name"`
	Domain       *string  `json:"domain"`
	Upstream     *string  `json:"upstream"`
	Enabled      *bool    `json:"enabled"`
	AuthMode     *string  `json:"auth_mode"` // "public" | "protected"
	MTLSEnabled  *bool    `json:"mtls_enabled"`
	SSOEnabled   *bool    `json:"sso_enabled"`
	TokenEnabled *bool    `json:"token_enabled"`
	Groups       listPart `json:"groups"`
	GroupsMatch  string   `json:"groups_match"` // see mergeProject
	PublicPaths  listPart `json:"public_paths"`
	Note         *string  `json:"note"`
	Version      *int64   `json:"version"` // of the state that was edited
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
}

func (s *Server) decorateProject(p store.Project, params caddy.RenderParams, revealSecret bool) projectResponse {
	return projectResponse{
		Project:          p,
		CaddyfilePreview: caddy.RenderProjectPreview(p, params),
		Env:              caddy.EnvLines(p, revealSecret),
		LoopbackWarning:  !caddy.IsLoopbackUpstream(p.Upstream),
	}
}

const noticeAnyGroup = "This project used to ask for all of its groups. From now on one of them is enough."

// mergeProject puts the named fields over base (the zero value for a new
// project) and checks the outcome. The notice is something the admin has to
// be told about it.
//
// "All groups must match" is no longer offered, but a project that still has
// it keeps it until its groups or its way of signing in are changed. Clients
// send groups_match "any" with every save, so that alone means nothing.
func (s *Server) mergeProject(ctx context.Context, t *store.Store, base store.ProjectInput, body projectPayload) (in store.ProjectInput, notice string, err error) {
	fail := func(err error) (store.ProjectInput, string, error) { return store.ProjectInput{}, "", err }
	isNew := base.Domain == ""
	in = base

	if isNew || body.Name != nil {
		setIf(&in.Name, body.Name)
		if in.Name, err = caddy.ValidateDisplayName(in.Name); err != nil {
			return fail(badRequest(err))
		}
	}
	if isNew || body.Domain != nil {
		setIf(&in.Domain, body.Domain)
		if in.Domain, err = caddy.ValidateDomain(in.Domain); err != nil {
			return fail(badRequest(err))
		}
	}
	if isNew || body.Upstream != nil {
		setIf(&in.Upstream, body.Upstream)
		if in.Upstream, err = caddy.ValidateUpstreamSafe(in.Upstream, s.cfg.ListenPort); err != nil {
			return fail(badRequest(err))
		}
	}

	ssoCfg, err := t.GetSSOConfig(ctx)
	if err != nil {
		return fail(err)
	}
	if ssoCfg.State != store.SSOOff && in.Domain == ssoCfg.Host {
		return fail(badRequest(fmt.Errorf("domain %q is reserved for the built-in SSO portal", in.Domain)))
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
		in.MTLSEnabled, in.SSOEnabled, in.TokenEnabled = false, false, false
		in.Groups, in.PublicPaths = []string{}, []string{}
	case store.AuthModeProtected:
		if !in.MTLSEnabled && !in.SSOEnabled && !in.TokenEnabled {
			return fail(badRequest(errors.New("protected project must enable at least one auth method (mtls, sso, or token)")))
		}
		if in.SSOEnabled {
			domain, err := t.GetDomain(ctx)
			if err != nil {
				return fail(err)
			}
			if domain != "" && in.Domain != domain && !strings.HasSuffix(in.Domain, "."+domain) {
				return fail(badRequest(fmt.Errorf("SSO project domain %q must be under server domain %q", in.Domain, domain)))
			}
		}
		if isNew || body.Groups.named {
			if in.Groups, err = caddy.NormalizeGroups(body.Groups.items); err != nil {
				return fail(badRequest(err))
			}
		}
		if isNew || body.PublicPaths.named {
			if in.PublicPaths, err = caddy.NormalizePublicPaths(body.PublicPaths.items); err != nil {
				return fail(badRequest(err))
			}
		}
	default:
		return fail(badRequest(errors.New("auth mode must be public or protected")))
	}

	wantMatch := strings.ToLower(strings.TrimSpace(body.GroupsMatch))
	if wantMatch != "" && wantMatch != store.MatchAny && !(wantMatch == store.MatchAll && base.GroupsMatch == store.MatchAll) {
		return fail(badRequest(errors.New("groups_match must be 'any'")))
	}
	if base.GroupsMatch != store.MatchAll || !sameAccess(base, in) {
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
		return fail(badRequest(errors.New("note must be <= 500 characters")))
	}
	return in, notice, nil
}

func sameAccess(a, b store.ProjectInput) bool {
	return a.AuthMode == b.AuthMode && a.MTLSEnabled == b.MTLSEnabled && a.SSOEnabled == b.SSOEnabled &&
		a.TokenEnabled == b.TokenEnabled && !lost(a.Groups, b.Groups) && !lost(b.Groups, a.Groups)
}

func inputOf(p store.Project) store.ProjectInput {
	return store.ProjectInput{
		Name: p.Name, Domain: p.Domain, Upstream: p.Upstream, Enabled: p.Enabled,
		AuthMode: p.AuthMode, MTLSEnabled: p.MTLSEnabled, SSOEnabled: p.SSOEnabled, TokenEnabled: p.TokenEnabled,
		Groups: p.Groups, GroupsMatch: p.GroupsMatch, ProxySecret: p.ProxySecret,
		PublicPaths: p.PublicPaths, Note: p.Note,
	}
}

// projectDiff is for the audit log: every changed field, never the secret.
func projectDiff(a, b store.ProjectInput) map[string]any {
	return diff(
		field{"name", a.Name, b.Name},
		field{"domain", a.Domain, b.Domain},
		field{"upstream", a.Upstream, b.Upstream},
		field{"enabled", a.Enabled, b.Enabled},
		field{"auth", authWords(a), authWords(b)},
		field{"groups", sorted(a.Groups), sorted(b.Groups)},
		field{"groups_match", a.GroupsMatch, b.GroupsMatch},
		field{"public_paths", sorted(a.PublicPaths), sorted(b.PublicPaths)},
		field{"note", a.Note, b.Note},
	)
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
		return nil, &apiError{status: http.StatusConflict, detail: fmt.Sprintf("domain %q is already registered", in.Domain)}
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
		managedSet[p.Domain] = struct{}{}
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
	var body projectPayload
	if err := decodeJSON(r, &body, 32*1024); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	ctx := r.Context()
	in, _, err := s.mergeProject(ctx, s.store, store.ProjectInput{ProxySecret: "<project-proxy-secret>"}, body)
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
		Name:         in.Name,
		Domain:       in.Domain,
		Upstream:     in.Upstream,
		Enabled:      in.Enabled,
		AuthMode:     in.AuthMode,
		MTLSEnabled:  in.MTLSEnabled,
		SSOEnabled:   in.SSOEnabled,
		TokenEnabled: in.TokenEnabled,
		Groups:       in.Groups,
		GroupsMatch:  in.GroupsMatch,
		ProxySecret:  in.ProxySecret,
		PublicPaths:  in.PublicPaths,
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"caddyfile_preview": caddy.RenderProjectPreview(previewProj, params),
		"env":               caddy.EnvLines(previewProj, false),
		"loopback_warning":  !caddy.IsLoopbackUpstream(in.Upstream),
	})
}

func (s *Server) handleProjectCreate(w http.ResponseWriter, r *http.Request) {
	var body projectPayload
	if err := decodeJSON(r, &body, 32*1024); err != nil {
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
		return t.RecordAudit(ctx, actorFrom(r), "project.create", "project", p.Domain, map[string]any{
			"name": p.Name, "upstream": p.Upstream, "enabled": p.Enabled, "auth": authWords(in),
			"groups": p.Groups, "public_paths": p.PublicPaths,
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
	ctx := r.Context()
	var body projectPayload
	if err := decodeJSON(r, &body, 32*1024); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}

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
		changes := projectDiff(inputOf(*before), in)
		if len(changes) == 0 {
			after = before
			return "", nil
		}
		if after, err = saveProject(ctx, t, before.ID, before.Name, in); err != nil {
			return "", err
		}
		if err := t.RecordAudit(ctx, actorFrom(r), "project.update", "project", after.Domain, changes); err != nil {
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
		return t.RecordAudit(ctx, actorFrom(r), "project.delete", "project", p.Domain, nil)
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
		in.Domain = host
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
		if err := t.RecordAudit(ctx, actorFrom(r), "frontend.add", "project", saved.Domain, details); err != nil {
			return "", err
		}
		return lostHost(ctx, t, was, *saved)
	})
	if !ok {
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"project":       saved,
		"host":          saved.Domain,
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
		return t.RecordAudit(ctx, actorFrom(r), "frontend.remove", "project", panel.Domain, nil)
	}) {
		w.WriteHeader(http.StatusNoContent)
	}
}
