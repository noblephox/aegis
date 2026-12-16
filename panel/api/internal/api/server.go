package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/noblephox/aegis/panel/api/internal/auth"
	"github.com/noblephox/aegis/panel/api/internal/caddy"
	"github.com/noblephox/aegis/panel/api/internal/config"
	"github.com/noblephox/aegis/panel/api/internal/store"
)

const maxJSONBodyBytes = 1 << 20 // 1 MiB

// Server wires HTTP routes for /healthz, /internal/verify, and /api/*.
type Server struct {
	Cfg      *config.Config
	Store    *store.Store
	Verifier *auth.Verifier
	Caddy    *caddy.Client
	Syncer   *caddy.Syncer
	mux      *http.ServeMux
}

func NewServer(cfg *config.Config, st *store.Store, client *caddy.Client, syncer *caddy.Syncer) *Server {
	s := &Server{
		Cfg:    cfg,
		Store:  st,
		Caddy:  client,
		Syncer: syncer,
	}
	s.Verifier = auth.NewVerifier(st, cfg.Secrets.InternalAuthSecret, cfg.Secrets.CacheHMACKeyHex, func() string {
		if cfg.SkipCaddySync || client == nil {
			return ""
		}
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		scope, _ := client.GetAegisScope(ctx)
		return scope
	})

	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", s.handleHealth)
	mux.Handle("/internal/verify", s.Verifier)

	mux.HandleFunc("GET /api/overview", s.withAPIAuth(s.handleOverview))
	mux.HandleFunc("POST /api/caddy/reload", s.withAPIAuth(s.handleReloadCaddy))

	mux.HandleFunc("GET /api/projects", s.withAPIAuth(s.handleListProjects))
	mux.HandleFunc("POST /api/projects/preview", s.withAPIAuth(s.handlePreviewProject))
	mux.HandleFunc("POST /api/projects", s.withAPIAuth(s.handleCreateProject))
	mux.HandleFunc("GET /api/projects/{id}", s.withAPIAuth(s.handleGetProject))
	mux.HandleFunc("PUT /api/projects/{id}", s.withAPIAuth(s.handleUpdateProject))
	mux.HandleFunc("DELETE /api/projects/{id}", s.withAPIAuth(s.handleDeleteProject))

	mux.HandleFunc("GET /api/users", s.withAPIAuth(s.handleListUsers))
	mux.HandleFunc("POST /api/users", s.withAPIAuth(s.handleCreateUser))
	mux.HandleFunc("PUT /api/users/{id}", s.withAPIAuth(s.handleUpdateUser))
	mux.HandleFunc("DELETE /api/users/{id}", s.withAPIAuth(s.handleDeleteUser))

	mux.HandleFunc("GET /api/tokens", s.withAPIAuth(s.handleListTokens))
	mux.HandleFunc("POST /api/tokens", s.withAPIAuth(s.handleCreateToken))
	mux.HandleFunc("PUT /api/tokens/{id}", s.withAPIAuth(s.handleUpdateToken))
	mux.HandleFunc("DELETE /api/tokens/{id}", s.withAPIAuth(s.handleDeleteToken))

	mux.HandleFunc("GET /api/audit", s.withAPIAuth(s.handleListAudit))

	s.mux = mux
	return s
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	s.mux.ServeHTTP(w, r)
}

func (s *Server) withAPIAuth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		authz := strings.TrimSpace(r.Header.Get("Authorization"))
		if len(authz) <= 7 || !strings.EqualFold(authz[:7], "Bearer ") {
			writeError(w, http.StatusUnauthorized, "missing backend bearer token")
			return
		}
		tok := strings.TrimSpace(authz[7:])
		if !auth.ConstantTimeEqual(tok, s.Cfg.Secrets.BackendToken) {
			writeError(w, http.StatusForbidden, "invalid backend token")
			return
		}
		next(w, r)
	}
}

func actorFrom(r *http.Request) string {
	if u := strings.TrimSpace(r.Header.Get("X-Auth-Username")); u != "" {
		return u
	}
	return "operator"
}

func (s *Server) handleHealth(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleOverview(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	projects, err := s.Store.ListProjects(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load projects")
		return
	}
	users, err := s.Store.ListUsers(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load users")
		return
	}
	tokens, err := s.Store.ListTokens(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load tokens")
		return
	}
	audit, err := s.Store.ListAudit(ctx, 20)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load audit log")
		return
	}

	var scope string
	var reachable bool
	var external []caddy.DiscoveredSite
	if !s.Cfg.SkipCaddySync && s.Caddy != nil {
		scope, reachable = s.Caddy.GetAegisScope(ctx)
		if reachable {
			discovered, err := s.Caddy.DiscoverSites(ctx)
			if err == nil {
				external = s.filterExternalSites(discovered, projects)
			}
		}
	}

	protectedCount := 0
	publicCount := 0
	for _, p := range projects {
		if p.AuthMode == "public" {
			publicCount++
		} else {
			protectedCount++
		}
	}
	activeUsers := 0
	for _, u := range users {
		if u.Enabled {
			activeUsers++
		}
	}
	now := time.Now().UTC()
	activeTokens := 0
	for _, t := range tokens {
		if !t.Enabled {
			continue
		}
		if t.ExpiresAt != nil && *t.ExpiresAt != "" {
			if exp, err := time.Parse(time.RFC3339, *t.ExpiresAt); err == nil && now.After(exp) {
				continue
			}
		}
		activeTokens++
	}

	panelGroups := s.Cfg.PanelGroups
	if panelGroups == nil {
		panelGroups = []string{}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"domain":          s.Cfg.Domain,
		"panel_domain":    s.Cfg.PanelDomain,
		"panel_groups":    panelGroups,
		"caddy_reachable": reachable,
		"scope":           scope,
		"counts": map[string]int{
			"total_sites":        len(projects) + len(external) + 1,
			"managed_projects":   len(projects),
			"external_sites":     len(external),
			"protected_projects": protectedCount,
			"public_projects":    publicCount,
			"users_total":        len(users),
			"users_active":       activeUsers,
			"tokens_total":       len(tokens),
			"tokens_active":      activeTokens,
		},
		"recent_audit": audit,
	})
}

func (s *Server) handleReloadCaddy(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	projects, err := s.Store.ListProjects(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load projects")
		return
	}
	if err := s.Syncer.Apply(ctx, projects); err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	s.Store.AddAudit(ctx, actorFrom(r), "caddy.reload", "caddy", s.Cfg.PanelDomain, "manual sync & reload")
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// --- Projects ---

func (s *Server) filterExternalSites(discovered []caddy.DiscoveredSite, managed []store.Project) []caddy.DiscoveredSite {
	known := make(map[string]struct{}, len(managed)+1)
	known[s.Cfg.PanelDomain] = struct{}{}
	for _, p := range managed {
		known[p.Domain] = struct{}{}
	}
	ext := make([]caddy.DiscoveredSite, 0)
	for _, d := range discovered {
		if _, ok := known[d.Domain]; !ok {
			ext = append(ext, d)
		}
	}
	return ext
}

func (s *Server) handleListProjects(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	managed, err := s.Store.ListProjects(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load projects")
		return
	}
	external := []caddy.DiscoveredSite{}
	reachable := false
	if !s.Cfg.SkipCaddySync && s.Caddy != nil {
		_, reachable = s.Caddy.GetAegisScope(ctx)
		if reachable {
			if discovered, err := s.Caddy.DiscoverSites(ctx); err == nil {
				external = s.filterExternalSites(discovered, managed)
			}
		}
	}
	panelGroups := s.Cfg.PanelGroups
	if panelGroups == nil {
		panelGroups = []string{}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"domain": s.Cfg.Domain,
		"panel": map[string]any{
			"domain":   s.Cfg.PanelDomain,
			"upstream": fmt.Sprintf("127.0.0.1:%d", s.Cfg.PanelPort),
			"groups":   panelGroups,
		},
		"managed":         managed,
		"external":        external,
		"caddy_reachable": reachable,
	})
}

func (s *Server) handleGetProject(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	p, err := s.Store.GetProject(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "project not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load project")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"project":           p,
		"caddyfile_preview": caddy.RenderProjectBlock(p, s.Syncer.Opts, true),
	})
}

type projectPayload struct {
	Name          string   `json:"name"`
	Domain        string   `json:"domain"`
	Upstream      string   `json:"upstream"`
	Enabled       *bool    `json:"enabled"`
	AuthMode      string   `json:"auth_mode"`
	MTLSEnabled   bool     `json:"mtls_enabled"`
	MTLSGroups    []string `json:"mtls_groups"`
	MTLSMatch     string   `json:"mtls_match"`
	UsersEnabled  bool     `json:"users_enabled"`
	TokensEnabled bool     `json:"tokens_enabled"`
	UserIDs       []string `json:"user_ids"`
	TokenIDs      []string `json:"token_ids"`
	Note          string   `json:"note"`
}

func (s *Server) validateProjectPayload(in projectPayload) (store.Project, error) {
	name, err := caddy.ValidateDisplayName(in.Name)
	if err != nil {
		return store.Project{}, fmt.Errorf("name: %w", err)
	}
	domain, err := caddy.ValidateDomain(in.Domain)
	if err != nil {
		return store.Project{}, err
	}
	if domain == s.Cfg.PanelDomain {
		return store.Project{}, fmt.Errorf("domain %q is reserved for the Aegis Panel", domain)
	}
	upstream, err := caddy.ValidateUpstream(in.Upstream)
	if err != nil {
		return store.Project{}, err
	}

	enabled := true
	if in.Enabled != nil {
		enabled = *in.Enabled
	}

	authMode := strings.ToLower(strings.TrimSpace(in.AuthMode))
	if authMode == "" {
		authMode = "protected"
	}
	if authMode != "public" && authMode != "protected" {
		return store.Project{}, fmt.Errorf("auth_mode must be \"public\" or \"protected\"")
	}

	matchMode := strings.ToLower(strings.TrimSpace(in.MTLSMatch))
	if matchMode == "" {
		matchMode = "any"
	}
	if matchMode != "any" && matchMode != "all" {
		return store.Project{}, fmt.Errorf("mtls_match must be \"any\" or \"all\"")
	}

	groups, err := caddy.NormalizeGroups(in.MTLSGroups)
	if err != nil {
		return store.Project{}, err
	}

	userIDs := cleanIDs(in.UserIDs)
	tokenIDs := cleanIDs(in.TokenIDs)

	p := store.Project{
		Name:          name,
		Domain:        domain,
		Upstream:      upstream,
		Enabled:       enabled,
		AuthMode:      authMode,
		MTLSEnabled:   in.MTLSEnabled,
		MTLSGroups:    groups,
		MTLSMatch:     matchMode,
		UsersEnabled:  in.UsersEnabled,
		TokensEnabled: in.TokensEnabled,
		UserIDs:       userIDs,
		TokenIDs:      tokenIDs,
		Note:          strings.TrimSpace(in.Note),
	}

	if len(p.Note) > 500 {
		return store.Project{}, fmt.Errorf("note must be at most 500 characters")
	}

	if p.AuthMode == "public" {
		p.MTLSEnabled = false
		p.MTLSGroups = []string{}
		p.UsersEnabled = false
		p.TokensEnabled = false
		p.UserIDs = []string{}
		p.TokenIDs = []string{}
	} else {
		if !p.MTLSEnabled && !p.UsersEnabled && !p.TokensEnabled {
			return store.Project{}, fmt.Errorf("protected projects must enable at least one authentication method (mTLS, Users, or Tokens)")
		}
		if p.UsersEnabled && len(p.UserIDs) == 0 {
			return store.Project{}, fmt.Errorf("select at least one user when Login & Password auth is enabled")
		}
		if p.TokensEnabled && len(p.TokenIDs) == 0 {
			return store.Project{}, fmt.Errorf("select at least one token when Token auth is enabled")
		}
		if !p.MTLSEnabled {
			p.MTLSGroups = []string{}
		}
		if !p.UsersEnabled {
			p.UserIDs = []string{}
		}
		if !p.TokensEnabled {
			p.TokenIDs = []string{}
		}
	}

	return p, nil
}

func (s *Server) handlePreviewProject(w http.ResponseWriter, r *http.Request) {
	var in projectPayload
	if err := decodeJSON(r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	p, err := s.validateProjectPayload(in)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"caddyfile": caddy.RenderProjectBlock(p, s.Syncer.Opts, true),
	})
}

func (s *Server) checkExternalDomainCollision(ctx context.Context, domain string, managed []store.Project) error {
	if s.Cfg.SkipCaddySync || s.Caddy == nil {
		return nil
	}
	discovered, err := s.Caddy.DiscoverSites(ctx)
	if err != nil {
		return nil
	}
	for _, ext := range s.filterExternalSites(discovered, managed) {
		if ext.Domain == domain {
			return fmt.Errorf("domain %q is already defined in an external Caddyfile site", domain)
		}
	}
	return nil
}

func (s *Server) handleCreateProject(w http.ResponseWriter, r *http.Request) {
	var in projectPayload
	if err := decodeJSON(r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	proj, err := s.validateProjectPayload(in)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	ctx := r.Context()
	existingManaged, err := s.Store.ListProjects(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load projects")
		return
	}
	if err := s.checkExternalDomainCollision(ctx, proj.Domain, existingManaged); err != nil {
		writeError(w, http.StatusConflict, err.Error())
		return
	}

	var created store.Project
	err = s.Store.RunInTx(ctx, func(tx *store.Tx) error {
		var txErr error
		created, txErr = tx.CreateProject(ctx, proj)
		if txErr != nil {
			return txErr
		}
		all, txErr := tx.ListProjects(ctx)
		if txErr != nil {
			return txErr
		}
		return s.Syncer.Apply(ctx, all)
	})
	if err != nil {
		writeMutationError(w, err)
		return
	}

	s.Verifier.Cache.Flush()
	s.Store.AddAudit(ctx, actorFrom(r), "project.create", "project", created.Domain, fmt.Sprintf("upstream=%s auth=%s", created.Upstream, created.AuthMode))
	writeJSON(w, http.StatusCreated, map[string]any{
		"project":           created,
		"caddyfile_preview": caddy.RenderProjectBlock(created, s.Syncer.Opts, true),
	})
}

func (s *Server) handleUpdateProject(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var in projectPayload
	if err := decodeJSON(r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	proj, err := s.validateProjectPayload(in)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	proj.ID = id

	ctx := r.Context()
	existingManaged, err := s.Store.ListProjects(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load projects")
		return
	}
	if err := s.checkExternalDomainCollision(ctx, proj.Domain, existingManaged); err != nil {
		writeError(w, http.StatusConflict, err.Error())
		return
	}

	var updated store.Project
	err = s.Store.RunInTx(ctx, func(tx *store.Tx) error {
		var txErr error
		updated, txErr = tx.UpdateProject(ctx, proj)
		if txErr != nil {
			return txErr
		}
		all, txErr := tx.ListProjects(ctx)
		if txErr != nil {
			return txErr
		}
		return s.Syncer.Apply(ctx, all)
	})
	if err != nil {
		writeMutationError(w, err)
		return
	}

	s.Verifier.Cache.Flush()
	s.Store.AddAudit(ctx, actorFrom(r), "project.update", "project", updated.Domain, fmt.Sprintf("upstream=%s auth=%s enabled=%v", updated.Upstream, updated.AuthMode, updated.Enabled))
	writeJSON(w, http.StatusOK, map[string]any{
		"project":           updated,
		"caddyfile_preview": caddy.RenderProjectBlock(updated, s.Syncer.Opts, true),
	})
}

func (s *Server) handleDeleteProject(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	ctx := r.Context()

	var deleted store.Project
	err := s.Store.RunInTx(ctx, func(tx *store.Tx) error {
		var txErr error
		deleted, txErr = tx.DeleteProject(ctx, id)
		if txErr != nil {
			return txErr
		}
		all, txErr := tx.ListProjects(ctx)
		if txErr != nil {
			return txErr
		}
		return s.Syncer.Apply(ctx, all)
	})
	if err != nil {
		writeMutationError(w, err)
		return
	}

	s.Verifier.Cache.Flush()
	s.Store.AddAudit(ctx, actorFrom(r), "project.delete", "project", deleted.Domain, fmt.Sprintf("upstream=%s", deleted.Upstream))
	w.WriteHeader(http.StatusNoContent)
}

// --- Users ---

func (s *Server) handleListUsers(w http.ResponseWriter, r *http.Request) {
	users, err := s.Store.ListUsers(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load users")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"users": users})
}

type createUserPayload struct {
	Name     string `json:"name"`
	Login    string `json:"login"`
	Password string `json:"password"`
	Enabled  *bool  `json:"enabled"`
	Note     string `json:"note"`
}

func (s *Server) handleCreateUser(w http.ResponseWriter, r *http.Request) {
	var in createUserPayload
	if err := decodeJSON(r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	name, err := caddy.ValidateDisplayName(in.Name)
	if err != nil {
		writeError(w, http.StatusBadRequest, "name: "+err.Error())
		return
	}
	login := strings.TrimSpace(in.Login)
	if err := caddy.ValidateLogin(login); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	hash, err := auth.HashPassword(in.Password)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	enabled := true
	if in.Enabled != nil {
		enabled = *in.Enabled
	}
	note := strings.TrimSpace(in.Note)
	if len(note) > 500 {
		writeError(w, http.StatusBadRequest, "note must be at most 500 characters")
		return
	}

	user, err := s.Store.CreateUser(r.Context(), name, login, hash, note, enabled)
	if err != nil {
		writeMutationError(w, err)
		return
	}
	s.Verifier.Cache.Flush()
	s.Store.AddAudit(r.Context(), actorFrom(r), "user.create", "user", user.Login, user.Name)
	writeJSON(w, http.StatusCreated, map[string]any{"user": user})
}

type updateUserPayload struct {
	Name     string  `json:"name"`
	Login    string  `json:"login"`
	Password *string `json:"password"`
	Enabled  *bool   `json:"enabled"`
	Note     string  `json:"note"`
}

func (s *Server) handleUpdateUser(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var in updateUserPayload
	if err := decodeJSON(r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	name, err := caddy.ValidateDisplayName(in.Name)
	if err != nil {
		writeError(w, http.StatusBadRequest, "name: "+err.Error())
		return
	}
	login := strings.TrimSpace(in.Login)
	if err := caddy.ValidateLogin(login); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	var newHash *string
	if in.Password != nil && *in.Password != "" {
		h, err := auth.HashPassword(*in.Password)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		newHash = &h
	}
	enabled := true
	if in.Enabled != nil {
		enabled = *in.Enabled
	}
	note := strings.TrimSpace(in.Note)
	if len(note) > 500 {
		writeError(w, http.StatusBadRequest, "note must be at most 500 characters")
		return
	}

	user, err := s.Store.UpdateUser(r.Context(), id, name, login, note, enabled, newHash)
	if err != nil {
		writeMutationError(w, err)
		return
	}
	s.Verifier.Cache.Flush()
	detail := fmt.Sprintf("enabled=%v", user.Enabled)
	if newHash != nil {
		detail += " password_reset=true"
	}
	s.Store.AddAudit(r.Context(), actorFrom(r), "user.update", "user", user.Login, detail)
	writeJSON(w, http.StatusOK, map[string]any{"user": user})
}

func (s *Server) handleDeleteUser(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	deleted, err := s.Store.DeleteUser(r.Context(), id)
	if err != nil {
		writeMutationError(w, err)
		return
	}
	s.Verifier.Cache.Flush()
	s.Store.AddAudit(r.Context(), actorFrom(r), "user.delete", "user", deleted.Login, deleted.Name)
	w.WriteHeader(http.StatusNoContent)
}

// --- Tokens ---

func (s *Server) handleListTokens(w http.ResponseWriter, r *http.Request) {
	tokens, err := s.Store.ListTokens(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load tokens")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"tokens": tokens})
}

type createTokenPayload struct {
	Name        string  `json:"name"`
	CustomToken *string `json:"custom_token"`
	ExpiresAt   *string `json:"expires_at"`
	Note        string  `json:"note"`
}

func (s *Server) handleCreateToken(w http.ResponseWriter, r *http.Request) {
	var in createTokenPayload
	if err := decodeJSON(r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	name, err := caddy.ValidateDisplayName(in.Name)
	if err != nil {
		writeError(w, http.StatusBadRequest, "name: "+err.Error())
		return
	}

	var plaintext, prefix, hashHex string
	if in.CustomToken != nil && strings.TrimSpace(*in.CustomToken) != "" {
		plaintext, prefix, hashHex, err = auth.ValidateCustomToken(*in.CustomToken)
	} else {
		plaintext, prefix, hashHex, err = auth.GenerateToken()
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	exp, err := validateOptionalRFC3339(in.ExpiresAt)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	note := strings.TrimSpace(in.Note)
	if len(note) > 500 {
		writeError(w, http.StatusBadRequest, "note must be at most 500 characters")
		return
	}

	tok, err := s.Store.CreateToken(r.Context(), name, prefix, hashHex, note, exp)
	if err != nil {
		writeMutationError(w, err)
		return
	}
	mode := "generated"
	if in.CustomToken != nil && strings.TrimSpace(*in.CustomToken) != "" {
		mode = "custom"
	}
	s.Store.AddAudit(r.Context(), actorFrom(r), "token.create", "token", tok.Name, fmt.Sprintf("prefix=%s mode=%s", tok.Prefix, mode))
	writeJSON(w, http.StatusCreated, map[string]any{
		"token":  tok,
		"secret": plaintext,
	})
}

type updateTokenPayload struct {
	Name      string  `json:"name"`
	Enabled   *bool   `json:"enabled"`
	ExpiresAt *string `json:"expires_at"`
	Note      string  `json:"note"`
}

func (s *Server) handleUpdateToken(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var in updateTokenPayload
	if err := decodeJSON(r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	name, err := caddy.ValidateDisplayName(in.Name)
	if err != nil {
		writeError(w, http.StatusBadRequest, "name: "+err.Error())
		return
	}
	enabled := true
	if in.Enabled != nil {
		enabled = *in.Enabled
	}
	exp, err := validateOptionalRFC3339(in.ExpiresAt)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	note := strings.TrimSpace(in.Note)
	if len(note) > 500 {
		writeError(w, http.StatusBadRequest, "note must be at most 500 characters")
		return
	}

	tok, err := s.Store.UpdateToken(r.Context(), id, name, note, enabled, exp)
	if err != nil {
		writeMutationError(w, err)
		return
	}
	s.Store.AddAudit(r.Context(), actorFrom(r), "token.update", "token", tok.Name, fmt.Sprintf("enabled=%v", tok.Enabled))
	writeJSON(w, http.StatusOK, map[string]any{"token": tok})
}

func (s *Server) handleDeleteToken(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	deleted, err := s.Store.DeleteToken(r.Context(), id)
	if err != nil {
		writeMutationError(w, err)
		return
	}
	s.Store.AddAudit(r.Context(), actorFrom(r), "token.delete", "token", deleted.Name, deleted.Prefix)
	w.WriteHeader(http.StatusNoContent)
}

// --- Audit ---

func (s *Server) handleListAudit(w http.ResponseWriter, r *http.Request) {
	limit := 50
	if raw := strings.TrimSpace(r.URL.Query().Get("limit")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 && n <= 200 {
			limit = n
		}
	}
	entries, err := s.Store.ListAudit(r.Context(), limit)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load audit log")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"entries": entries})
}

// --- Helpers ---

func decodeJSON(r *http.Request, dst any) error {
	dec := json.NewDecoder(io.LimitReader(r.Body, maxJSONBodyBytes))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		return fmt.Errorf("invalid JSON payload: %w", err)
	}
	return nil
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, detail string) {
	writeJSON(w, status, map[string]string{"detail": detail})
}

func writeMutationError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, store.ErrNotFound):
		writeError(w, http.StatusNotFound, err.Error())
	case errors.Is(err, store.ErrConflict):
		writeError(w, http.StatusConflict, err.Error())
	case strings.Contains(err.Error(), "FOREIGN KEY"):
		writeError(w, http.StatusBadRequest, "referenced user or token does not exist")
	case strings.Contains(err.Error(), "caddy reload failed") || strings.Contains(err.Error(), "connect to caddy admin socket"):
		writeError(w, http.StatusBadGateway, err.Error())
	default:
		writeError(w, http.StatusInternalServerError, err.Error())
	}
}

func cleanIDs(ids []string) []string {
	seen := make(map[string]struct{}, len(ids))
	out := make([]string, 0, len(ids))
	for _, raw := range ids {
		id := strings.TrimSpace(raw)
		if id == "" {
			continue
		}
		if _, dup := seen[id]; dup {
			continue
		}
		seen[id] = struct{}{}
		out = append(out, id)
	}
	return out
}

func validateOptionalRFC3339(raw *string) (*string, error) {
	if raw == nil {
		return nil, nil
	}
	trimmed := strings.TrimSpace(*raw)
	if trimmed == "" {
		return nil, nil
	}
	t, err := time.Parse(time.RFC3339, trimmed)
	if err != nil {
		return nil, fmt.Errorf("expires_at must be an RFC3339 timestamp (e.g. 2027-01-01T00:00:00Z)")
	}
	formatted := t.UTC().Format(time.RFC3339)
	return &formatted, nil
}
