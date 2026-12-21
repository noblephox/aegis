package api

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"

	"github.com/noblephox/aegis/internal/caddy"
	"github.com/noblephox/aegis/internal/store"
)

type projectPayload struct {
	Name         string   `json:"name"`
	Domain       string   `json:"domain"`
	Upstream     string   `json:"upstream"`
	Enabled      *bool    `json:"enabled"`
	AuthMode     string   `json:"auth_mode"` // "public" | "protected"
	MTLSEnabled  bool     `json:"mtls_enabled"`
	SSOEnabled   bool     `json:"sso_enabled"`
	TokenEnabled bool     `json:"token_enabled"`
	Groups       []string `json:"groups"`
	GroupsMatch  string   `json:"groups_match"` // "any" | "all"
	PublicPaths  []string `json:"public_paths"`
	Note         string   `json:"note"`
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

func (s *Server) validateProjectPayload(ctx context.Context, body projectPayload, existingSecret string) (store.ProjectInput, error) {
	name, err := caddy.ValidateDisplayName(body.Name)
	if err != nil {
		return store.ProjectInput{}, err
	}
	domain, err := caddy.ValidateDomain(body.Domain)
	if err != nil {
		return store.ProjectInput{}, err
	}
	upstream, err := caddy.ValidateUpstreamSafe(body.Upstream, s.cfg.ListenPort)
	if err != nil {
		return store.ProjectInput{}, err
	}

	ssoCfg, err := s.store.GetSSOConfig(ctx)
	if err != nil {
		return store.ProjectInput{}, err
	}
	if ssoCfg.Enabled && domain == ssoCfg.Host {
		return store.ProjectInput{}, fmt.Errorf("domain %q is reserved for the built-in SSO portal", domain)
	}

	authMode := strings.ToLower(strings.TrimSpace(body.AuthMode))
	if authMode == "" {
		authMode = store.AuthModeProtected
	}
	if authMode != store.AuthModePublic && authMode != store.AuthModeProtected {
		return store.ProjectInput{}, errors.New("auth mode must be public or protected")
	}

	mtls, ssoOn, tok := body.MTLSEnabled, body.SSOEnabled, body.TokenEnabled
	var groups []string
	var pubPaths []string
	match := store.MatchAny
	if authMode == store.AuthModePublic {
		mtls, ssoOn, tok = false, false, false
		groups = []string{}
		pubPaths = []string{}
	} else {
		if !mtls && !ssoOn && !tok {
			return store.ProjectInput{}, errors.New("protected project must enable at least one auth method (mtls, sso, or token)")
		}
		if ssoOn {
			if !ssoCfg.Enabled {
				return store.ProjectInput{}, errors.New("SSO is not set up on this server; run `aegis init sso` first")
			}
			serverDomain, _ := s.store.GetDomain(ctx)
			if serverDomain != "" && domain != serverDomain && !strings.HasSuffix(domain, "."+serverDomain) {
				return store.ProjectInput{}, fmt.Errorf("SSO project domain %q must be under server domain %q", domain, serverDomain)
			}
		}
		groups, err = caddy.NormalizeGroups(body.Groups)
		if err != nil {
			return store.ProjectInput{}, err
		}
		rawMatch := strings.ToLower(strings.TrimSpace(body.GroupsMatch))
		if rawMatch != "" && rawMatch != store.MatchAny {
			return store.ProjectInput{}, errors.New("groups_match must be 'any'")
		}
		pubPaths, err = caddy.NormalizePublicPaths(body.PublicPaths)
		if err != nil {
			return store.ProjectInput{}, err
		}
	}

	enabled := true
	if body.Enabled != nil {
		enabled = *body.Enabled
	}

	// Every project has a proxy secret; an edit keeps the existing one.
	proxySecret := existingSecret
	if proxySecret == "" {
		if proxySecret, err = store.NewProxySecret(); err != nil {
			return store.ProjectInput{}, err
		}
	}

	note := strings.TrimSpace(body.Note)
	if len(note) > 500 {
		return store.ProjectInput{}, errors.New("note must be <= 500 characters")
	}

	return store.ProjectInput{
		Name:         name,
		Domain:       domain,
		Upstream:     upstream,
		Enabled:      enabled,
		AuthMode:     authMode,
		MTLSEnabled:  mtls,
		SSOEnabled:   ssoOn,
		TokenEnabled: tok,
		Groups:       groups,
		GroupsMatch:  match,
		ProxySecret:  proxySecret,
		PublicPaths:  pubPaths,
		Note:         note,
	}, nil
}

func (s *Server) handleProjectsList(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	projects, err := s.store.ListProjects(ctx)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	params, err := s.renderParams(ctx)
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
				if params.SSO.Enabled && d.Domain == params.SSO.Host {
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
	p, err := s.store.GetProjectByNameOrDomain(ctx, r.PathValue("id"))
	if errors.Is(err, store.ErrNotFound) {
		writeErr(w, http.StatusNotFound, fmt.Sprintf("Project %s not found.", r.PathValue("id")))
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	params, err := s.renderParams(ctx)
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
	in, err := s.validateProjectPayload(ctx, body, "<project-proxy-secret>")
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	params, err := s.renderParams(ctx)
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
	s.syncMu.Lock()
	defer s.syncMu.Unlock()

	in, err := s.validateProjectPayload(ctx, body, "")
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}

	p, err := s.store.CreateProject(ctx, in)
	if errors.Is(err, store.ErrConflict) {
		writeErr(w, http.StatusConflict, fmt.Sprintf("domain %q is already registered", in.Domain))
		return
	}
	if errors.Is(err, store.ErrGroupNotFound) {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	if err := s.syncCaddy(ctx); err != nil {
		_ = s.store.DeleteProject(ctx, p.ID)
		writeErr(w, http.StatusBadGateway, err.Error())
		return
	}
	_ = s.store.RecordAudit(ctx, actorFrom(r), "project.create", "project", p.Domain, map[string]any{
		"name": p.Name, "auth_mode": p.AuthMode, "groups": p.Groups,
	})
	params, _ := s.renderParams(ctx)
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

	s.syncMu.Lock()
	defer s.syncMu.Unlock()

	existing, err := s.store.GetProjectByNameOrDomain(ctx, r.PathValue("id"))
	if errors.Is(err, store.ErrNotFound) {
		writeErr(w, http.StatusNotFound, fmt.Sprintf("Project %s not found.", r.PathValue("id")))
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}

	in, err := s.validateProjectPayload(ctx, body, existing.ProxySecret)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}

	updated, err := s.store.UpdateProject(ctx, existing.ID, in)
	if errors.Is(err, store.ErrConflict) {
		writeErr(w, http.StatusConflict, fmt.Sprintf("domain %q is already registered", in.Domain))
		return
	}
	if errors.Is(err, store.ErrGroupNotFound) {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	if err := s.syncCaddy(ctx); err != nil {
		// Roll back DB to previous project state.
		_, _ = s.store.UpdateProject(ctx, existing.ID, store.ProjectInput{
			Name: existing.Name, Domain: existing.Domain, Upstream: existing.Upstream,
			Enabled:  existing.Enabled,
			AuthMode: existing.AuthMode, MTLSEnabled: existing.MTLSEnabled,
			SSOEnabled: existing.SSOEnabled, TokenEnabled: existing.TokenEnabled,
			Groups: existing.Groups, GroupsMatch: existing.GroupsMatch,
			ProxySecret: existing.ProxySecret,
			PublicPaths: existing.PublicPaths, Note: existing.Note,
		})
		writeErr(w, http.StatusBadGateway, err.Error())
		return
	}
	_ = s.store.RecordAudit(ctx, actorFrom(r), "project.update", "project", updated.Domain, map[string]any{
		"enabled": updated.Enabled, "auth_mode": updated.AuthMode, "groups": updated.Groups,
	})
	params, _ := s.renderParams(ctx)
	writeJSON(w, http.StatusOK, map[string]any{
		"project": s.decorateProject(*updated, params, false),
	})
}

func (s *Server) handleProjectDelete(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	s.syncMu.Lock()
	defer s.syncMu.Unlock()

	existing, err := s.store.GetProjectByNameOrDomain(ctx, r.PathValue("id"))
	if errors.Is(err, store.ErrNotFound) {
		writeErr(w, http.StatusNotFound, fmt.Sprintf("Project %s not found.", r.PathValue("id")))
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	panelProj, _ := s.store.GetPanelProject(ctx)
	wasPanel := panelProj != nil && panelProj.ID == existing.ID

	if err := s.store.DeleteProject(ctx, existing.ID); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	if err := s.syncCaddy(ctx); err != nil {
		// Restore deleted project on reload failure.
		restored, rErr := s.store.CreateProject(ctx, store.ProjectInput{
			Name: existing.Name, Domain: existing.Domain, Upstream: existing.Upstream,
			Enabled: existing.Enabled, AuthMode: existing.AuthMode,
			MTLSEnabled: existing.MTLSEnabled, SSOEnabled: existing.SSOEnabled,
			TokenEnabled: existing.TokenEnabled, Groups: existing.Groups,
			GroupsMatch: existing.GroupsMatch, ProxySecret: existing.ProxySecret,
			PublicPaths: existing.PublicPaths,
			Note:        existing.Note,
		})
		if rErr == nil && restored != nil && wasPanel {
			_ = s.store.SetPanelProjectID(ctx, restored.ID)
		}
		writeErr(w, http.StatusBadGateway, err.Error())
		return
	}
	_ = s.store.RecordAudit(ctx, actorFrom(r), "project.delete", "project", existing.Domain, nil)
	w.WriteHeader(http.StatusNoContent)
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
	group := store.ReservedSudoGroup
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
	if port == 0 {
		port = 3100
	}
	if port < 1 || port > 65535 || port == s.cfg.ListenPort {
		writeErr(w, http.StatusBadRequest, fmt.Sprintf("invalid panel port %d (must be 1..65535 and not the Aegis port %d)", port, s.cfg.ListenPort))
		return
	}
	upstream := "127.0.0.1:" + strconv.Itoa(port)

	ctx := r.Context()
	s.syncMu.Lock()
	defer s.syncMu.Unlock()

	ssoCfg, _ := s.store.GetSSOConfig(ctx)
	if ssoCfg.Enabled && host == ssoCfg.Host {
		writeErr(w, http.StatusConflict, "frontend host cannot match SSO portal host")
		return
	}

	// Ensure the panel access group (default "sudo", or user's override) exists
	// as a first-class group before registering the project.
	if _, err := s.store.EnsureGroup(ctx, group, "Web panel access"); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}

	existing, err := s.store.GetPanelProject(ctx)
	if err != nil {
		existing = nil
	}
	// Re-running setup keeps the panel's secret, so a running panel keeps working.
	proxySecret := ""
	if existing != nil {
		proxySecret = existing.ProxySecret
	}
	if proxySecret == "" {
		if proxySecret, err = store.NewProxySecret(); err != nil {
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
	}

	in := store.ProjectInput{
		Name:         "Aegis Panel",
		Domain:       host,
		Upstream:     upstream,
		Enabled:      true,
		AuthMode:     store.AuthModeProtected,
		MTLSEnabled:  true,
		SSOEnabled:   false,
		TokenEnabled: false,
		Groups:       []string{group},
		GroupsMatch:  store.MatchAny,
		ProxySecret:  proxySecret,
		Note:         "Aegis web panel",
	}
	// It also keeps what was edited on the project since: setup only decides
	// the address and the group.
	if existing != nil {
		in.Name, in.Note, in.PublicPaths = existing.Name, existing.Note, existing.PublicPaths
		in.AuthMode, in.MTLSEnabled = existing.AuthMode, existing.MTLSEnabled
		in.SSOEnabled, in.TokenEnabled = existing.SSOEnabled, existing.TokenEnabled
	}

	prevGroup, _ := s.store.GetPanelGroup(ctx)
	if err := s.store.SetSetting(ctx, store.SettingPanelGroup, group); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	var saved *store.Project
	if existing != nil {
		saved, err = s.store.UpdateProject(ctx, existing.ID, in)
	} else {
		saved, err = s.store.CreateProject(ctx, in)
	}
	if errors.Is(err, store.ErrConflict) {
		_ = s.store.SetSetting(ctx, store.SettingPanelGroup, prevGroup)
		writeErr(w, http.StatusConflict, fmt.Sprintf("domain %q is already registered by another project", host))
		return
	}
	if err != nil {
		_ = s.store.SetSetting(ctx, store.SettingPanelGroup, prevGroup)
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	_ = s.store.SetPanelProjectID(ctx, saved.ID)
	if err := s.syncCaddy(ctx); err != nil {
		if existing == nil {
			_ = s.store.DeleteProject(ctx, saved.ID)
			_ = s.store.SetSetting(ctx, store.SettingPanelProjectID, "")
		} else {
			_, _ = s.store.UpdateProject(ctx, existing.ID, store.ProjectInput{
				Name: existing.Name, Domain: existing.Domain, Upstream: existing.Upstream,
				Enabled: existing.Enabled, AuthMode: existing.AuthMode,
				MTLSEnabled: existing.MTLSEnabled, SSOEnabled: existing.SSOEnabled,
				TokenEnabled: existing.TokenEnabled, Groups: existing.Groups,
				GroupsMatch: existing.GroupsMatch, ProxySecret: existing.ProxySecret,
				PublicPaths: existing.PublicPaths, Note: existing.Note,
			})
			_ = s.store.SetPanelProjectID(ctx, existing.ID)
		}
		_ = s.store.SetSetting(ctx, store.SettingPanelGroup, prevGroup)
		writeErr(w, http.StatusBadGateway, err.Error())
		return
	}
	_ = s.store.RecordAudit(ctx, actorFrom(r), "frontend.add", "project", saved.Domain, map[string]any{"port": port, "group": group})
	writeJSON(w, http.StatusCreated, map[string]any{
		"project":       saved,
		"host":          saved.Domain,
		"port":          port,
		"backend_url":   "http://" + s.cfg.ListenAddr + "/api/v1",
		"backend_token": s.cfg.BackendToken,
		"proxy_secret":  proxySecret,
		"auth_mode":     "headers",
		"group":         group,
	})
}

func (s *Server) handleFrontendRemove(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	s.syncMu.Lock()
	defer s.syncMu.Unlock()

	existing, err := s.store.GetPanelProject(ctx)
	if errors.Is(err, store.ErrNotFound) {
		writeErr(w, http.StatusNotFound, "No web panel frontend is registered.")
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	if err := s.store.DeleteProject(ctx, existing.ID); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	if err := s.syncCaddy(ctx); err != nil {
		restored, rErr := s.store.CreateProject(ctx, store.ProjectInput{
			Name: existing.Name, Domain: existing.Domain, Upstream: existing.Upstream,
			Enabled: existing.Enabled, AuthMode: existing.AuthMode,
			MTLSEnabled: existing.MTLSEnabled, SSOEnabled: existing.SSOEnabled,
			TokenEnabled: existing.TokenEnabled, Groups: existing.Groups,
			GroupsMatch: existing.GroupsMatch, ProxySecret: existing.ProxySecret,
			PublicPaths: existing.PublicPaths, Note: existing.Note,
		})
		if rErr == nil && restored != nil {
			_ = s.store.SetPanelProjectID(ctx, restored.ID)
		}
		writeErr(w, http.StatusBadGateway, err.Error())
		return
	}
	_ = s.store.RecordAudit(ctx, actorFrom(r), "frontend.remove", "project", existing.Domain, nil)
	w.WriteHeader(http.StatusNoContent)
}
