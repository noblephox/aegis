package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/noblephox/aegis/panel/api/internal/auth"
	"github.com/noblephox/aegis/panel/api/internal/caddy"
	"github.com/noblephox/aegis/panel/api/internal/config"
	"github.com/noblephox/aegis/panel/api/internal/store"
)

const (
	maxJSONBodyBytes = 1 << 20 // 1 MiB
	caddyConfigTTL   = 60 * time.Second
)

var previewIDRe = regexp.MustCompile(`^[a-z]{3}_[0-9a-f]{16}$`)

// Server wires HTTP routes for /healthz, /internal/verify, and /api/*.
type Server struct {
	Cfg      *config.Config
	Store    *store.Store
	Verifier *auth.Verifier
	Caddy    *caddy.Client
	Syncer   *caddy.Syncer
	mux      *http.ServeMux
	authMux  *http.ServeMux
	apiMux   *http.ServeMux

	// projectMu serializes project mutations and Caddy reloads outside SQLite
	// transactions so Caddy /load never stalls /internal/verify reads and
	// concurrent reloads cannot overwrite newer mutations with stale snapshots.
	projectMu sync.Mutex

	caddyCfgMu        sync.RWMutex
	cachedAppCfg      caddy.AegisAppConfig
	cachedReachable   bool
	cachedAppCfgUntil time.Time
}

func NewServer(cfg *config.Config, st *store.Store, client *caddy.Client, syncer *caddy.Syncer) *Server {
	s := &Server{
		Cfg:          cfg,
		Store:        st,
		Caddy:        client,
		Syncer:       syncer,
		cachedAppCfg: caddy.AegisAppConfig{HeaderPrefix: "X-Aegis"},
	}
	// Prime cached Caddy scope & header_prefix once at construction (non-fatal if Caddy isn't up yet).
	s.refreshCaddyAppConfig(context.Background(), false)

	s.Verifier = auth.NewVerifier(
		st,
		cfg.Secrets.InternalAuthSecret,
		cfg.Secrets.CacheHMACKeyHex,
		s.cachedScope,
		s.cachedHeaderPrefix,
	)

	authMux := http.NewServeMux()
	authMux.HandleFunc("GET /healthz", s.handleHealth)
	authMux.Handle("/internal/verify", s.Verifier)

	apiMux := http.NewServeMux()
	apiMux.HandleFunc("GET /healthz", s.handleHealth)
	s.registerAPIRoutes(apiMux)

	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", s.handleHealth)
	mux.Handle("/internal/verify", s.Verifier)
	s.registerAPIRoutes(mux)

	s.authMux = authMux
	s.apiMux = apiMux
	s.mux = mux
	return s
}

func (s *Server) registerAPIRoutes(mux *http.ServeMux) {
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
	mux.HandleFunc("GET /api/users/{id}", s.withAPIAuth(s.handleGetUser))
	mux.HandleFunc("POST /api/users/{id}/secret", s.withAPIAuth(s.handleRevealUserSecret))
	mux.HandleFunc("PUT /api/users/{id}", s.withAPIAuth(s.handleUpdateUser))
	mux.HandleFunc("DELETE /api/users/{id}", s.withAPIAuth(s.handleDeleteUser))

	mux.HandleFunc("GET /api/tokens", s.withAPIAuth(s.handleListTokens))
	mux.HandleFunc("POST /api/tokens", s.withAPIAuth(s.handleCreateToken))
	mux.HandleFunc("GET /api/tokens/{id}", s.withAPIAuth(s.handleGetToken))
	mux.HandleFunc("POST /api/tokens/{id}/secret", s.withAPIAuth(s.handleRevealTokenSecret))
	mux.HandleFunc("PUT /api/tokens/{id}", s.withAPIAuth(s.handleUpdateToken))
	mux.HandleFunc("DELETE /api/tokens/{id}", s.withAPIAuth(s.handleDeleteToken))
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	s.mux.ServeHTTP(w, r)
}

// AuthHandler returns a handler exposing only /healthz and /internal/verify
// (used on the host-reachable loopback port when API_LISTEN_ADDR is set).
func (s *Server) AuthHandler() http.Handler {
	return s.authMux
}

// APIHandler returns a handler exposing only /healthz and /api/*
// (used on the internal Docker-network-only port when API_LISTEN_ADDR is set).
func (s *Server) APIHandler() http.Handler {
	return s.apiMux
}

func (s *Server) refreshCaddyAppConfig(ctx context.Context, triggerResync bool) (caddy.AegisAppConfig, bool) {
	if s.Cfg.SkipCaddySync || s.Caddy == nil {
		return caddy.AegisAppConfig{HeaderPrefix: "X-Aegis"}, false
	}
	qCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	appCfg, reachable := s.Caddy.GetAegisAppConfig(qCtx)
	s.caddyCfgMu.Lock()
	if reachable {
		s.cachedAppCfg = appCfg
	}
	s.cachedReachable = reachable
	s.cachedAppCfgUntil = time.Now().Add(caddyConfigTTL)
	out := s.cachedAppCfg
	s.caddyCfgMu.Unlock()
	if reachable && s.Syncer != nil {
		if changed := s.Syncer.SetHeaderPrefix(out.HeaderPrefix); changed && triggerResync {
			go func(prefix string) {
				s.projectMu.Lock()
				defer s.projectMu.Unlock()
				resyncCtx, resyncCancel := context.WithTimeout(context.Background(), 15*time.Second)
				defer resyncCancel()
				if err := s.Syncer.ApplyFromStore(resyncCtx, s.Store); err != nil {
					log.Printf("aegis-panel-api: WARNING failed to resync Caddy snippets after header_prefix change to %q: %v", prefix, err)
				} else {
					log.Printf("aegis-panel-api: resynchronized Caddy snippets for updated header_prefix=%q", prefix)
				}
			}(out.HeaderPrefix)
		}
	}
	return out, reachable
}

func (s *Server) getCachedAppConfig() caddy.AegisAppConfig {
	s.caddyCfgMu.RLock()
	cfg := s.cachedAppCfg
	expired := time.Now().After(s.cachedAppCfgUntil)
	s.caddyCfgMu.RUnlock()
	if expired && !s.Cfg.SkipCaddySync && s.Caddy != nil {
		// Refresh asynchronously so hot /internal/verify requests never stall on Caddy's admin socket.
		s.caddyCfgMu.Lock()
		if time.Now().After(s.cachedAppCfgUntil) {
			s.cachedAppCfgUntil = time.Now().Add(10 * time.Second)
			go s.refreshCaddyAppConfig(context.Background(), true)
		}
		s.caddyCfgMu.Unlock()
	}
	return cfg
}

func (s *Server) cachedScope() string {
	return s.getCachedAppConfig().Scope
}

func (s *Server) cachedHeaderPrefix() string {
	return s.getCachedAppConfig().HeaderPrefix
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

func (s *Server) handleHealth(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleOverview(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	projects, err := s.Store.ListProjects(ctx)
	if err != nil {
		log.Printf("aegis-panel-api: overview list projects error: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}
	users, err := s.Store.ListUsers(ctx)
	if err != nil {
		log.Printf("aegis-panel-api: overview list users error: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}
	tokens, err := s.Store.ListTokens(ctx)
	if err != nil {
		log.Printf("aegis-panel-api: overview list tokens error: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}

	var scope string
	var reachable bool
	var external []caddy.DiscoveredSite
	if !s.Cfg.SkipCaddySync && s.Caddy != nil {
		appCfg, ok := s.refreshCaddyAppConfig(ctx, true)
		scope = appCfg.Scope
		reachable = ok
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
	})
}

func (s *Server) handleReloadCaddy(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	s.projectMu.Lock()
	defer s.projectMu.Unlock()
	s.refreshCaddyAppConfig(ctx, false)
	if err := s.Syncer.ApplyFromStore(ctx, s.Store); err != nil {
		writeMutationError(w, err)
		return
	}
	auditLog(r, "caddy.reload", s.Cfg.PanelDomain, "manual reload")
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
		log.Printf("aegis-panel-api: list projects error: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}
	external := []caddy.DiscoveredSite{}
	reachable := false
	if !s.Cfg.SkipCaddySync && s.Caddy != nil {
		_, reachable = s.refreshCaddyAppConfig(ctx, true)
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
		log.Printf("aegis-panel-api: get project error: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"project":           p,
		"caddyfile_preview": caddy.RenderProjectBlock(p, s.Syncer.SnapshotOpts(), true),
	})
}

type projectPayload struct {
	ID            string   `json:"id"`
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
	upstream, err := caddy.ValidateUpstreamSafe(in.Upstream, s.Cfg.PanelPort, s.Cfg.AuthPort)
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
	if err := decodeJSON(w, r, &in); err != nil {
		writeDecodeError(w, err)
		return
	}
	p, err := s.validateProjectPayload(in)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if pid := strings.TrimSpace(in.ID); pid != "" {
		if !previewIDRe.MatchString(pid) {
			writeError(w, http.StatusBadRequest, "invalid project id")
			return
		}
		p.ID = pid
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"caddyfile": caddy.RenderProjectBlock(p, s.Syncer.SnapshotOpts(), true),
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
	if err := decodeJSON(w, r, &in); err != nil {
		writeDecodeError(w, err)
		return
	}
	proj, err := s.validateProjectPayload(in)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	ctx := r.Context()
	s.projectMu.Lock()
	defer s.projectMu.Unlock()

	existingManaged, err := s.Store.ListProjects(ctx)
	if err != nil {
		log.Printf("aegis-panel-api: create project list error: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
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
		return txErr
	})
	if err != nil {
		writeMutationError(w, err)
		return
	}

	if err := s.Syncer.ApplyFromStore(ctx, s.Store); err != nil {
		rbCtx, rbCancel := context.WithTimeout(context.Background(), 5*time.Second)
		if rbErr := s.Store.RunInTx(rbCtx, func(tx *store.Tx) error {
			_, dErr := tx.DeleteProject(rbCtx, created.ID)
			return dErr
		}); rbErr != nil {
			log.Printf("aegis-panel-api: CRITICAL compensating rollback failed after create project %s: %v", created.ID, rbErr)
		}
		rbCancel()
		writeMutationError(w, err)
		return
	}

	s.Verifier.Cache.Flush()
	auditLog(r, "project.create", created.Domain, fmt.Sprintf("id=%s upstream=%s auth=%s", created.ID, created.Upstream, created.AuthMode))
	writeJSON(w, http.StatusCreated, map[string]any{
		"project":           created,
		"caddyfile_preview": caddy.RenderProjectBlock(created, s.Syncer.SnapshotOpts(), true),
	})
}

func (s *Server) handleUpdateProject(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var in projectPayload
	if err := decodeJSON(w, r, &in); err != nil {
		writeDecodeError(w, err)
		return
	}
	proj, err := s.validateProjectPayload(in)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	proj.ID = id

	ctx := r.Context()
	s.projectMu.Lock()
	defer s.projectMu.Unlock()

	existingManaged, err := s.Store.ListProjects(ctx)
	if err != nil {
		log.Printf("aegis-panel-api: update project list error: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}
	if err := s.checkExternalDomainCollision(ctx, proj.Domain, existingManaged); err != nil {
		writeError(w, http.StatusConflict, err.Error())
		return
	}

	var prev, updated store.Project
	err = s.Store.RunInTx(ctx, func(tx *store.Tx) error {
		var txErr error
		prev, txErr = tx.GetProject(ctx, id)
		if txErr != nil {
			return txErr
		}
		updated, txErr = tx.UpdateProject(ctx, proj)
		return txErr
	})
	if err != nil {
		writeMutationError(w, err)
		return
	}

	if err := s.Syncer.ApplyFromStore(ctx, s.Store); err != nil {
		rbCtx, rbCancel := context.WithTimeout(context.Background(), 5*time.Second)
		if rbErr := s.Store.RunInTx(rbCtx, func(tx *store.Tx) error {
			return tx.RestoreProject(rbCtx, prev)
		}); rbErr != nil {
			log.Printf("aegis-panel-api: CRITICAL compensating rollback failed after update project %s: %v", id, rbErr)
		}
		rbCancel()
		writeMutationError(w, err)
		return
	}

	s.Verifier.Cache.Flush()
	auditLog(r, "project.update", updated.Domain, fmt.Sprintf("id=%s upstream=%s auth=%s", updated.ID, updated.Upstream, updated.AuthMode))
	writeJSON(w, http.StatusOK, map[string]any{
		"project":           updated,
		"caddyfile_preview": caddy.RenderProjectBlock(updated, s.Syncer.SnapshotOpts(), true),
	})
}

func (s *Server) handleDeleteProject(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	ctx := r.Context()

	s.projectMu.Lock()
	defer s.projectMu.Unlock()

	var deleted store.Project
	err := s.Store.RunInTx(ctx, func(tx *store.Tx) error {
		var txErr error
		deleted, txErr = tx.DeleteProject(ctx, id)
		return txErr
	})
	if err != nil {
		writeMutationError(w, err)
		return
	}

	if err := s.Syncer.ApplyFromStore(ctx, s.Store); err != nil {
		rbCtx, rbCancel := context.WithTimeout(context.Background(), 5*time.Second)
		if rbErr := s.Store.RunInTx(rbCtx, func(tx *store.Tx) error {
			return tx.RestoreProject(rbCtx, deleted)
		}); rbErr != nil {
			log.Printf("aegis-panel-api: CRITICAL compensating rollback failed after delete project %s: %v", id, rbErr)
		}
		rbCancel()
		writeMutationError(w, err)
		return
	}

	s.Verifier.Cache.Flush()
	auditLog(r, "project.delete", deleted.Domain, fmt.Sprintf("id=%s", deleted.ID))
	w.WriteHeader(http.StatusNoContent)
}

// --- Users ---

func userSecretAAD(id string) string {
	return "aegis-panel:user-password:v1:" + id
}

func tokenSecretAAD(id string) string {
	return "aegis-panel:token-value:v1:" + id
}

func (s *Server) handleListUsers(w http.ResponseWriter, r *http.Request) {
	users, err := s.Store.ListUsers(r.Context())
	if err != nil {
		log.Printf("aegis-panel-api: list users error: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"users": users})
}

func (s *Server) handleGetUser(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	user, err := s.Store.GetUser(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "user not found")
		return
	}
	if err != nil {
		log.Printf("aegis-panel-api: get user error: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"user": user})
}

func (s *Server) handleRevealUserSecret(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	user, err := s.Store.GetUser(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "user not found")
		return
	}
	if err != nil {
		log.Printf("aegis-panel-api: reveal user load error: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}
	if user.PasswordEnc == "" {
		writeError(w, http.StatusNotFound, "no stored password available for this user")
		return
	}
	pt, err := auth.OpenSecret(s.Cfg.Secrets.VaultKeyHex, userSecretAAD(user.ID), user.PasswordEnc)
	if err != nil {
		log.Printf("aegis-panel-api: ERROR failed to decrypt stored password for user %s: %v", user.ID, err)
		writeError(w, http.StatusInternalServerError, "failed to decrypt stored credential")
		return
	}
	auditLog(r, "user.secret_reveal", user.Login, fmt.Sprintf("id=%s", user.ID))
	writeJSON(w, http.StatusOK, map[string]string{"secret": pt})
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
	if err := decodeJSON(w, r, &in); err != nil {
		writeDecodeError(w, err)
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
	id, err := store.NewID("usr")
	if err != nil {
		log.Printf("aegis-panel-api: generate user id error: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}
	enc, err := auth.SealSecret(s.Cfg.Secrets.VaultKeyHex, userSecretAAD(id), in.Password)
	if err != nil {
		log.Printf("aegis-panel-api: seal password error: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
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

	user, err := s.Store.CreateUser(r.Context(), id, name, login, hash, enc, note, enabled)
	if err != nil {
		writeMutationError(w, err)
		return
	}
	s.Verifier.Cache.Flush()
	auditLog(r, "user.create", user.Login, fmt.Sprintf("id=%s enabled=%t", user.ID, user.Enabled))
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
	if err := decodeJSON(w, r, &in); err != nil {
		writeDecodeError(w, err)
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
	var newHash, newEnc *string
	if in.Password != nil && *in.Password != "" {
		h, err := auth.HashPassword(*in.Password)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		e, err := auth.SealSecret(s.Cfg.Secrets.VaultKeyHex, userSecretAAD(id), *in.Password)
		if err != nil {
			log.Printf("aegis-panel-api: seal updated password error: %v", err)
			writeError(w, http.StatusInternalServerError, "internal server error")
			return
		}
		newHash = &h
		newEnc = &e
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

	user, err := s.Store.UpdateUser(r.Context(), id, name, login, note, enabled, newHash, newEnc)
	if err != nil {
		writeMutationError(w, err)
		return
	}
	s.Verifier.Cache.Flush()
	auditLog(r, "user.update", user.Login, fmt.Sprintf("id=%s enabled=%t password_rotated=%t", user.ID, user.Enabled, newHash != nil))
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
	auditLog(r, "user.delete", deleted.Login, fmt.Sprintf("id=%s", deleted.ID))
	w.WriteHeader(http.StatusNoContent)
}

// --- Tokens ---

func (s *Server) handleListTokens(w http.ResponseWriter, r *http.Request) {
	tokens, err := s.Store.ListTokens(r.Context())
	if err != nil {
		log.Printf("aegis-panel-api: list tokens error: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"tokens": tokens})
}

func (s *Server) handleGetToken(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	tok, err := s.Store.GetToken(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "token not found")
		return
	}
	if err != nil {
		log.Printf("aegis-panel-api: get token error: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"token": tok})
}

func (s *Server) handleRevealTokenSecret(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	tok, err := s.Store.GetToken(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "token not found")
		return
	}
	if err != nil {
		log.Printf("aegis-panel-api: reveal token load error: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}
	if tok.TokenEnc == "" {
		writeError(w, http.StatusNotFound, "no stored token value available")
		return
	}
	pt, err := auth.OpenSecret(s.Cfg.Secrets.VaultKeyHex, tokenSecretAAD(tok.ID), tok.TokenEnc)
	if err != nil {
		log.Printf("aegis-panel-api: ERROR failed to decrypt stored token %s: %v", tok.ID, err)
		writeError(w, http.StatusInternalServerError, "failed to decrypt stored credential")
		return
	}
	auditLog(r, "token.secret_reveal", tok.Name, fmt.Sprintf("id=%s prefix=%s", tok.ID, tok.Prefix))
	writeJSON(w, http.StatusOK, map[string]string{"secret": pt})
}

type createTokenPayload struct {
	Name        string  `json:"name"`
	CustomToken *string `json:"custom_token"`
	ExpiresAt   *string `json:"expires_at"`
	Note        string  `json:"note"`
}

func (s *Server) handleCreateToken(w http.ResponseWriter, r *http.Request) {
	var in createTokenPayload
	if err := decodeJSON(w, r, &in); err != nil {
		writeDecodeError(w, err)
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

	id, err := store.NewID("tok")
	if err != nil {
		log.Printf("aegis-panel-api: generate token id error: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}
	enc, err := auth.SealSecret(s.Cfg.Secrets.VaultKeyHex, tokenSecretAAD(id), plaintext)
	if err != nil {
		log.Printf("aegis-panel-api: seal token error: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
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

	tok, err := s.Store.CreateToken(r.Context(), id, name, prefix, hashHex, enc, note, exp)
	if err != nil {
		writeMutationError(w, err)
		return
	}
	auditLog(r, "token.create", tok.Name, fmt.Sprintf("id=%s prefix=%s", tok.ID, tok.Prefix))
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
	if err := decodeJSON(w, r, &in); err != nil {
		writeDecodeError(w, err)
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
	auditLog(r, "token.update", tok.Name, fmt.Sprintf("id=%s enabled=%t", tok.ID, tok.Enabled))
	writeJSON(w, http.StatusOK, map[string]any{"token": tok})
}

func (s *Server) handleDeleteToken(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	deleted, err := s.Store.DeleteToken(r.Context(), id)
	if err != nil {
		writeMutationError(w, err)
		return
	}
	auditLog(r, "token.delete", deleted.Name, fmt.Sprintf("id=%s prefix=%s", deleted.ID, deleted.Prefix))
	w.WriteHeader(http.StatusNoContent)
}

func auditLog(r *http.Request, action, target, detail string) {
	actor := strings.TrimSpace(r.Header.Get("X-Auth-Username"))
	if actor == "" {
		actor = "unknown"
	}
	log.Printf("aegis-panel-api: AUDIT actor=%q action=%q target=%q detail=%q", actor, action, target, detail)
}

// --- Helpers ---

func decodeJSON(w http.ResponseWriter, r *http.Request, dst any) error {
	r.Body = http.MaxBytesReader(w, r.Body, maxJSONBodyBytes)
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		return err
	}
	var trailing any
	if err := dec.Decode(&trailing); err != io.EOF {
		return errors.New("unexpected trailing data after JSON body")
	}
	return nil
}

func writeDecodeError(w http.ResponseWriter, err error) {
	var maxErr *http.MaxBytesError
	if errors.As(err, &maxErr) {
		writeError(w, http.StatusRequestEntityTooLarge, "request body too large")
		return
	}
	writeError(w, http.StatusBadRequest, "invalid JSON payload: "+err.Error())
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
	case strings.Contains(err.Error(), "caddy reload failed"):
		writeError(w, http.StatusUnprocessableEntity, err.Error())
	case strings.Contains(err.Error(), "connect to caddy admin socket"):
		writeError(w, http.StatusBadGateway, "Caddy Admin API is unreachable")
	default:
		log.Printf("aegis-panel-api: mutation error: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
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
