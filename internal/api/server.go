package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/noblephox/aegis/internal/auth"
	"github.com/noblephox/aegis/internal/backup"
	"github.com/noblephox/aegis/internal/ca"
	"github.com/noblephox/aegis/internal/caddy"
	"github.com/noblephox/aegis/internal/dns"
	"github.com/noblephox/aegis/internal/logging"
	"github.com/noblephox/aegis/internal/peercred"
	"github.com/noblephox/aegis/internal/store"
)

type ctxKey int

const (
	ctxKeyPeerUID ctxKey = iota + 1
	ctxKeyActor
)

// Config holds runtime paths and secrets for the Aegis v2 control plane API.
type Config struct {
	Version        string
	DataDir        string
	LogDir         string
	ListenAddr     string // e.g. "127.0.0.1:18081"
	ListenPort     int    // blocked from being targeted as an upstream
	InternalSecret string
	BackendToken   string
	TunnelDir      string // the runtime directory of aegis-tunnel
	// AllowNonRootSocketUID permits non-zero peer UIDs on the Unix socket (ONLY for unit tests).
	AllowNonRootSocketUID bool
}

// Server serves both the management REST API (/api/v1/*) and internal Caddy/SSO routes.
type Server struct {
	cfg      Config
	store    *store.Store
	caddy    *caddy.Client
	syncer   *caddy.Syncer
	verifier *auth.Verifier
	sso      ssoHandler
	logger   *logging.Logger
	syncMu   sync.Mutex // one change of Caddy's files at a time

	syncAsked    chan struct{}
	portalReason atomic.Pointer[string]
	watch        atomic.Pointer[siteWatch]
	dns          dnsBoard
	certs        certBoard
	tunnel       tunnelBoard
}

// SetLogger attaches the daemon's rotating structured event logger.
func (s *Server) SetLogger(l *logging.Logger) {
	s.logger = l
}

// ssoHandler avoids importing internal/sso into tests that don't need it, while accepting *sso.Handler directly.
type ssoHandler interface {
	HandleLogin(w http.ResponseWriter, r *http.Request)
	HandleLogout(w http.ResponseWriter, r *http.Request)
	HandleHandoff(w http.ResponseWriter, r *http.Request)
	HandleCallback(w http.ResponseWriter, r *http.Request)
}

func NewServer(cfg Config, st *store.Store, caddyClient *caddy.Client, syncer *caddy.Syncer, verifier *auth.Verifier, ssoH ssoHandler) *Server {
	if cfg.Version == "" {
		cfg.Version = "2.0.0-dev"
	}
	return &Server{
		cfg:      cfg,
		store:    st,
		caddy:    caddyClient,
		syncer:   syncer,
		verifier: verifier,
		sso:      ssoH,

		syncAsked: make(chan struct{}, 1),
		dns:       dnsBoard{asked: make(chan struct{}, 1), leadsHere: dns.LeadsHere, answers: dns.Answers},
		certs:     newCertBoard(cfg.DataDir),
		tunnel:    tunnelBoard{asked: make(chan struct{}, 1)},
	}
}

// ConnContext attaches peer UID to request context for Unix socket connections.
func ConnContext(ctx context.Context, c net.Conn) context.Context {
	if uid, err := peercred.UID(c); err == nil {
		return context.WithValue(ctx, ctxKeyPeerUID, uid)
	}
	return ctx
}

// UnixHandler returns the HTTP handler bound to `/run/aegis/aegis.sock` (root CLI only, actor = "root").
func (s *Server) UnixHandler() http.Handler {
	mgmt := s.managementHandler()
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		uidVal := r.Context().Value(ctxKeyPeerUID)
		uid, ok := uidVal.(uint32)
		if !ok {
			writeErr(w, http.StatusForbidden, "Could not verify peer credentials.")
			return
		}
		if uid != 0 && !s.cfg.AllowNonRootSocketUID {
			writeErr(w, http.StatusForbidden, "Aegis CLI requires root privileges (use sudo).")
			return
		}
		ctx := context.WithValue(r.Context(), ctxKeyActor, store.ReservedRootActor)
		mgmt.ServeHTTP(w, r.WithContext(ctx))
	})
}

// LoopbackHandler returns the HTTP handler bound to 127.0.0.1:<port> serving:
// - /healthz
// - /internal/verify (Caddy forward_auth)
// - /internal/session (Caddy forward_auth in front of the SSO portal app; never blocks)
// - /_auth/login, /_auth/logout (SSO login API; logout also from every SSO project)
// - /api/v1/* (authenticated by BACKEND_TOKEN + an active sudo user in X-Forwarded-User)
func (s *Server) LoopbackHandler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"ok":true}`))
	})
	if s.verifier != nil {
		mux.HandleFunc("/internal/verify", s.handleVerify)
		mux.HandleFunc("/internal/session", s.verifier.HandleSession)
	}
	if s.sso != nil {
		mux.HandleFunc("/_auth/login", s.sso.HandleLogin)
		mux.HandleFunc("/_auth/logout", s.sso.HandleLogout)
		mux.HandleFunc("/_auth/handoff", s.sso.HandleHandoff)
		mux.HandleFunc("/_auth/callback", s.sso.HandleCallback)
	}

	mgmt := s.managementHandler()
	mux.Handle("/api/v1/", s.panelAuthMiddleware(mgmt))
	return mux
}

func (s *Server) panelAuthMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		authz := strings.TrimSpace(r.Header.Get("Authorization"))
		const prefix = "Bearer "
		if !strings.HasPrefix(authz, prefix) || !auth.ConstantTimeEqual(strings.TrimSpace(authz[len(prefix):]), s.cfg.BackendToken) {
			writeErr(w, http.StatusUnauthorized, "Invalid backend token.")
			return
		}
		ctx := r.Context()
		// Without the panel's own project there are no rules that let anybody in.
		panelProj, err := s.store.GetPanelProject(ctx)
		if errors.Is(err, store.ErrNotFound) {
			writeErr(w, http.StatusForbidden, "The web panel is not a project here. Set it up: sudo aegis modules install panel")
			return
		}
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "The web panel's access rules could not be read.")
			return
		}
		if !panelProj.Enabled {
			writeErr(w, http.StatusForbidden, "Web panel project is disabled.")
			return
		}
		username := strings.ToLower(strings.TrimSpace(r.Header.Get(store.HeaderUser)))

		// If the web panel project itself is configured as public, allow requests
		// that carry the valid BACKEND_TOKEN, but never trust an unverified
		// operator header — attribute them strictly to "anonymous".
		if panelProj.AuthMode == store.AuthModePublic {
			next.ServeHTTP(w, r.WithContext(context.WithValue(ctx, ctxKeyActor, "anonymous")))
			return
		}

		if username == "" {
			writeErr(w, http.StatusUnauthorized, "Missing operator identity header.")
			return
		}
		u, err := s.store.GetUserByUsername(ctx, username)
		if err != nil || !u.Enabled {
			writeErr(w, http.StatusForbidden, "Operator account is missing or disabled.")
			return
		}
		if !auth.IsAuthorized(u, panelProj) {
			writeErr(w, http.StatusForbidden, "Operator does not match the web panel's access groups.")
			return
		}
		next.ServeHTTP(w, r.WithContext(context.WithValue(ctx, ctxKeyActor, u.Username)))
	})
}

// detachWrites lets a change run to its end even if the client goes away.
// Changes touch the database and Caddy together: stopping halfway would also
// cancel the rollback and leave the two disagreeing about who may access a
// site. Each step has its own timeout, so nothing here waits forever.
func detachWrites(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			r = r.WithContext(context.WithoutCancel(r.Context()))
		}
		next.ServeHTTP(w, r)
	})
}

func (s *Server) managementHandler() http.Handler {
	return detachWrites(s.managementMux())
}

func (s *Server) managementMux() *http.ServeMux {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/v1/status", s.handleStatus)
	mux.HandleFunc("GET /api/v1/ca", s.handleCAList)
	mux.HandleFunc("GET /api/v1/ca/cert", s.handleCACert)
	mux.HandleFunc("POST /api/v1/ca/rotate", s.handleCARotate)

	mux.HandleFunc("GET /api/v1/sso", s.handleSSOGet)
	mux.HandleFunc("PUT /api/v1/sso", s.handleSSOPut)
	mux.HandleFunc("DELETE /api/v1/sso", s.handleSSODelete)

	mux.HandleFunc("GET /api/v1/projects", s.handleProjectsList)
	mux.HandleFunc("POST /api/v1/projects", s.handleProjectCreate)
	mux.HandleFunc("POST /api/v1/projects/preview", s.handleProjectPreview)
	mux.HandleFunc("GET /api/v1/projects/{id}", s.handleProjectGet)
	mux.HandleFunc("PUT /api/v1/projects/{id}", s.handleProjectUpdate)
	mux.HandleFunc("DELETE /api/v1/projects/{id}", s.handleProjectDelete)

	mux.HandleFunc("GET /api/v1/domains", s.handleDomainsList)
	mux.HandleFunc("GET /api/v1/domains/{name}", s.handleDomainGet)
	mux.HandleFunc("PUT /api/v1/domains/{name}", s.handleDomainPut)
	mux.HandleFunc("DELETE /api/v1/domains/{name}", s.handleDomainDelete)
	mux.HandleFunc("GET /api/v1/addresses", s.handleAddressesGet)
	mux.HandleFunc("PUT /api/v1/addresses", s.handleAddressesPut)

	mux.HandleFunc("GET /api/v1/tunnel", s.handleTunnelGet)
	mux.HandleFunc("PUT /api/v1/tunnel", s.requireUnixRoot(s.handleTunnelPut))
	mux.HandleFunc("DELETE /api/v1/tunnel", s.requireUnixRoot(s.handleTunnelDelete))
	mux.HandleFunc("GET /api/v1/servers", s.handleServersList)
	mux.HandleFunc("POST /api/v1/servers", s.handleServerAdd)
	mux.HandleFunc("POST /api/v1/servers/{name}/token", s.handleServerToken)
	mux.HandleFunc("PATCH /api/v1/servers/{name}", s.handleServerPatch)
	mux.HandleFunc("DELETE /api/v1/servers/{name}", s.handleServerDelete)

	mux.HandleFunc("POST /api/v1/frontend", s.requireUnixRoot(s.handleFrontendAdd))
	mux.HandleFunc("DELETE /api/v1/frontend", s.requireUnixRoot(s.handleFrontendRemove))

	mux.HandleFunc("GET /api/v1/users", s.handleUsersList)
	mux.HandleFunc("POST /api/v1/users", s.handleUserCreate)
	mux.HandleFunc("GET /api/v1/users/{username}", s.handleUserGet)
	mux.HandleFunc("PUT /api/v1/users/{username}", s.handleUserUpdate)
	mux.HandleFunc("DELETE /api/v1/users/{username}", s.handleUserDelete)

	mux.HandleFunc("POST /api/v1/users/{username}/mtls", s.handleUserMTLSIssue)
	mux.HandleFunc("POST /api/v1/users/{username}/mtls/rotate", s.handleUserMTLSRotate)
	mux.HandleFunc("DELETE /api/v1/users/{username}/mtls", s.handleUserMTLSRevoke)

	mux.HandleFunc("POST /api/v1/users/{username}/token", s.handleUserTokenIssue)
	mux.HandleFunc("POST /api/v1/users/{username}/token/rotate", s.handleUserTokenRotate)
	mux.HandleFunc("DELETE /api/v1/users/{username}/token", s.handleUserTokenRevoke)

	mux.HandleFunc("PUT /api/v1/users/{username}/sso", s.handleUserSSOSet)
	mux.HandleFunc("DELETE /api/v1/users/{username}/sso", s.handleUserSSODelete)
	mux.HandleFunc("GET /api/v1/users/{username}/sessions", s.handleUserSessionsList)
	mux.HandleFunc("DELETE /api/v1/users/{username}/sessions", s.handleUserSessionsRevoke)

	mux.HandleFunc("GET /api/v1/groups", s.handleGroupsList)
	mux.HandleFunc("POST /api/v1/groups", s.handleGroupCreate)
	mux.HandleFunc("GET /api/v1/groups/{name}", s.handleGroupGet)
	mux.HandleFunc("PUT /api/v1/groups/{name}", s.handleGroupUpdate)
	mux.HandleFunc("DELETE /api/v1/groups/{name}", s.handleGroupDelete)

	mux.HandleFunc("GET /api/v1/audit", s.handleAuditList)
	mux.HandleFunc("GET /api/v1/logs/policy", s.handleLogsPolicyGet)
	mux.HandleFunc("PUT /api/v1/logs/policy", s.handleLogsPolicyPut)
	mux.HandleFunc("POST /api/v1/logs/prune", s.handleLogsPrune)
	mux.HandleFunc("GET /api/v1/logs/events", s.handleLogsEvents)
	mux.HandleFunc("POST /api/v1/backup", s.handleBackupCreate)
	return mux
}

func (s *Server) requireUnixRoot(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if _, ok := r.Context().Value(ctxKeyPeerUID).(uint32); !ok || actorFrom(r) != store.ReservedRootActor {
			writeErr(w, http.StatusForbidden, "This endpoint is only available via the root CLI (sudo aegis).")
			return
		}
		next(w, r)
	}
}

func actorFrom(r *http.Request) string {
	if v, ok := r.Context().Value(ctxKeyActor).(string); ok && v != "" {
		return v
	}
	return "unknown"
}

func (s *Server) renderParams(ctx context.Context, t *store.Store) (caddy.RenderParams, error) {
	ssoCfg, err := t.GetSSOConfig(ctx)
	if err != nil {
		return caddy.RenderParams{}, err
	}
	domains, err := t.ListDomains(ctx)
	if err != nil {
		return caddy.RenderParams{}, err
	}
	logPolicy, err := t.GetLogPolicy(ctx)
	if err != nil {
		logPolicy = store.DefaultLogPolicy()
	}
	logDir := s.cfg.LogDir
	if s.logger != nil && s.logger.Dir() != "" {
		logDir = s.logger.Dir()
	}
	return caddy.RenderParams{
		ListenAddr:     s.cfg.ListenAddr,
		CAPemPath:      filepath.Join(s.cfg.DataDir, "ca.pem"),
		InternalSecret: s.cfg.InternalSecret,
		SSO:            ssoCfg,
		LogDir:         logDir,
		LogPolicy:      logPolicy,
		TunnelDir:      s.cfg.TunnelDir,
		Certificates:   s.certificatesInUse(domains),
	}, nil
}

// ---------- Status, CA, SSO, Audit, Backup ----------

func (s *Server) handleStatus(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	domain, _ := s.store.GetDomain(ctx)
	ssoCfg, _ := s.ssoConfig(ctx)
	caKeys, _ := s.store.ListCAKeys(ctx)
	users, _ := s.store.ListUsers(ctx)
	groups, _ := s.store.ListGroups(ctx)
	projects, _ := s.store.ListProjects(ctx)
	caddyOK := s.caddy != nil && s.caddy.Ping(ctx)

	var activeCerts, activeTokens, activeSSO, activeSessions, sudoUsers int
	for _, u := range users {
		if u.IsSudo() && u.Enabled {
			sudoUsers++
		}
		if u.MTLS != nil {
			activeCerts++
		}
		if u.Token != nil {
			activeTokens++
		}
		if u.SSO != nil {
			activeSSO++
		}
		activeSessions += u.Sessions
	}

	var protectedProjects, publicProjects int
	var panelDomain, panelAuthMode, panelAuth string
	var panelEnabled bool
	var panelID int64
	var panelGroup string
	if panelProj, err := s.store.GetPanelProject(ctx); err == nil && panelProj != nil {
		panelID, panelDomain = panelProj.ID, panelProj.Domain
		panelEnabled = panelProj.Enabled
		panelAuthMode = panelProj.AuthMode
		if panelProj.AuthMode == store.AuthModePublic {
			panelAuth = store.AuthModePublic
			panelGroup = ""
		} else {
			var methods []string
			if panelProj.MTLSEnabled {
				methods = append(methods, "mtls")
			}
			if panelProj.SSOEnabled {
				methods = append(methods, "sso")
			}
			if panelProj.TokenEnabled {
				methods = append(methods, "token")
			}
			panelAuth = strings.Join(methods, ",")
			panelGroup = strings.Join(panelProj.Groups, ",")
		}
	} else {
		panelGroup, _ = s.store.GetPanelGroup(ctx)
	}
	managedSet := make(map[string]struct{}, len(projects))
	for _, p := range projects {
		for _, h := range p.Domains {
			managedSet[h] = struct{}{}
		}
		if p.AuthMode == store.AuthModePublic {
			publicProjects++
		} else {
			protectedProjects++
		}
	}
	externalCount := 0
	if caddyOK {
		if discovered, err := s.caddy.DiscoverSites(ctx); err == nil {
			for _, d := range discovered {
				if _, ok := managedSet[d.Domain]; ok {
					continue
				}
				if ssoCfg.State != store.SSOOff && d.Domain == ssoCfg.Host {
					continue
				}
				externalCount++
			}
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"version":          s.cfg.Version,
		"domain":           domain,
		"actor":            actorFrom(r),
		"caddy_reachable":  caddyOK,
		"caddy_sync":       s.syncer.State(),
		"panel_project_id": panelID, // 0: not set up
		"panel_domain":     panelDomain,
		"panel_enabled":    panelEnabled,
		"panel_auth_mode":  panelAuthMode,
		"panel_auth":       panelAuth,
		"panel_group":      panelGroup,
		"sso":              ssoCfg,
		"ca_keys":          caKeys,
		"counts": map[string]int{
			"users":              len(users),
			"groups":             len(groups),
			"sudo_users":         sudoUsers,
			"active_certs":       activeCerts,
			"active_tokens":      activeTokens,
			"active_sso_users":   activeSSO,
			"active_sessions":    activeSessions,
			"projects":           len(projects),
			"protected_projects": protectedProjects,
			"public_projects":    publicProjects,
			"external_sites":     externalCount,
		},
	})
}

func (s *Server) handleCAList(w http.ResponseWriter, r *http.Request) {
	keys, err := s.store.ListCAKeys(r.Context())
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	retiring, err := s.store.UsersWithCertsOf(r.Context(), store.CARoleRetiring)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ca_keys": keys, "retiring_users": retiring})
}

func (s *Server) handleCACert(w http.ResponseWriter, r *http.Request) {
	raw, err := os.ReadFile(filepath.Join(s.cfg.DataDir, "ca.pem"))
	if err != nil {
		writeErr(w, http.StatusNotFound, "ca.pem not found")
		return
	}
	w.Header().Set("Content-Type", "application/x-pem-file")
	w.Header().Set("Content-Disposition", `attachment; filename="ca.pem"`)
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(raw)
}

func (s *Server) handleCARotate(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Mode   string `json:"mode"` // "grace" (default) | "finish" | "immediate"
		CADays int    `json:"ca_days"`
		Force  bool   `json:"force"` // grace: drop a CA that is still retiring
	}
	if err := decodeJSON(r, &body, 8*1024); err != nil && !errors.Is(err, io.EOF) {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if body.CADays < 0 {
		writeErr(w, http.StatusBadRequest, "ca_days must be >= 0")
		return
	}
	mode := strings.ToLower(strings.TrimSpace(body.Mode))
	if mode == "" {
		mode = "grace"
	}
	if mode != "grace" && mode != "finish" && mode != "immediate" {
		writeErr(w, http.StatusBadRequest, "rotation mode must be grace, finish, or immediate")
		return
	}
	ctx := r.Context()
	domain, _ := s.store.GetDomain(ctx)

	if !s.lockSync(w) {
		return
	}
	defer s.syncMu.Unlock()

	var gen *ca.GeneratedCA
	var keyFile string
	if mode != "finish" {
		var err error
		if gen, err = ca.GenerateCA(domain, body.CADays, time.Now().UTC()); err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		keyFile = filepath.Join(s.cfg.DataDir, fmt.Sprintf("ca-%s.key", gen.Serial[:12]))
		if err := ca.WriteFileAtomic(keyFile, gen.KeyPEM, 0o600); err != nil {
			s.writeFailure(w, err)
			return
		}
	}

	var (
		active  *store.CAKey
		removed []store.CAKey
		stopped []string // whose certificates stop working now
	)
	ok := s.change(w, r, func(t *store.Store) error {
		var err error
		if stopped, err = t.UsersWithCertsOf(ctx, store.CARoleRetiring); err != nil {
			return err
		}
		keys, err := t.ListCAKeys(ctx)
		if err != nil {
			return err
		}
		open := false
		for _, k := range keys {
			open = open || k.Role == store.CARoleRetiring
		}
		switch mode {
		case "finish":
			if !open {
				return &apiError{status: http.StatusBadRequest, detail: "No retiring CA to finalize."}
			}
			if removed, err = t.RotateCAFinish(ctx); err != nil {
				return err
			}
			return t.RecordAudit(ctx, actorFrom(r), "ca.rotate.finish", "ca", strconv.Itoa(len(removed)), map[string]any{"stopped_users": stopped})
		case "grace":
			if open && !body.Force {
				return rotationOpen(stopped)
			}
			active, removed, err = t.RotateCAStart(ctx, string(gen.CertPEM), keyFile, gen.Fingerprint, gen.Serial, gen.NotBefore, gen.NotAfter)
		case "immediate":
			current, listErr := t.UsersWithCertsOf(ctx, store.CARoleActive)
			if listErr != nil {
				return listErr
			}
			stopped = append(stopped, current...)
			sort.Strings(stopped)
			active, removed, err = t.RotateCAImmediate(ctx, string(gen.CertPEM), keyFile, gen.Fingerprint, gen.Serial, gen.NotBefore, gen.NotAfter)
		}
		if err != nil {
			return err
		}
		return t.RecordAudit(ctx, actorFrom(r), "ca.rotate."+mode, "ca", active.Fingerprint[:16], map[string]any{
			"mode": mode, "serial": active.Serial, "stopped_users": stopped,
		})
	})
	if !ok {
		if keyFile != "" {
			_ = os.Remove(keyFile)
		}
		return
	}
	for _, k := range removed {
		if k.KeyPath == "" {
			continue
		}
		if err := os.Remove(k.KeyPath); err != nil && !errors.Is(err, os.ErrNotExist) {
			s.logger.Write(logging.Event{Level: "error", Component: "ca", Event: "ca.key.left", Detail: err.Error() + ". Aegis tries again when it starts"})
		}
	}
	// Caddy has closed the open connections already, but whoever came back
	// before the database had the change got in once more.
	if mode == "immediate" || len(stopped) > 0 {
		s.syncSoon()
	}
	keys, _ := s.store.ListCAKeys(ctx)
	resp := map[string]any{"mode": mode, "ca_keys": keys, "stopped_users": stopped}
	if active != nil {
		resp["active"] = active
	} else {
		resp["removed_count"] = len(removed)
	}
	writeJSON(w, http.StatusOK, resp)
}

func rotationOpen(users []string) error {
	who := "Nobody uses it any more."
	if len(users) > 0 {
		who = "Certificates it signed are still used by " + strings.Join(users, ", ") + ". They would stop working at once."
	}
	return &apiError{
		status: http.StatusConflict,
		detail: "A CA rotation is already running: finish it first. Starting another one drops the old CA. " + who,
		extra:  map[string]any{"code": "rotation_open", "would_stop": users},
	}
}

// ssoResponse carries the portal's .env only when it was asked for or just set.
type ssoResponse struct {
	store.SSOConfig
	Env []string `json:"env,omitempty"`
}

// handleSSOGet tells the settings, with ?reveal_secret=1 also the portal's
// .env. A portal that is turned off has none.
func (s *Server) handleSSOGet(w http.ResponseWriter, r *http.Request) {
	cfg, err := s.ssoConfig(r.Context())
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	resp := ssoResponse{SSOConfig: cfg}
	if r.URL.Query().Get("reveal_secret") == "1" && cfg.State != store.SSOOff {
		w.Header().Set("Cache-Control", "no-store")
		resp.Env = ssoEnvLines(cfg)
	}
	writeJSON(w, http.StatusOK, resp)
}

// ssoEnvLines is what the aegis-sso portal app needs in its .env.
func ssoEnvLines(cfg store.SSOConfig) []string {
	return []string{
		"PORT=" + strconv.Itoa(cfg.PortalPort),
		"AUTH_MODE=proxy",
		"AUTH_SCOPE=" + cfg.CookieDomain,
		"PROXY_SECRET=" + cfg.PortalSecret,
	}
}

// handleSSOPut sets the portal up, or changes one that is: what is left out
// stays as it is. Without a host it never turns a portal on.
func (s *Server) handleSSOPut(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Host          string `json:"host"`
		SessionTTLSec int    `json:"session_ttl_sec"`
		PortalPort    int    `json:"portal_port"`
		Activate      bool   `json:"activate"` // do not wait for the portal to answer
	}
	if err := decodeJSON(r, &body, 8*1024); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	named := ""
	if strings.TrimSpace(body.Host) != "" {
		var err error
		if named, err = caddy.ValidateDomain(body.Host); err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
	}
	if ttl := body.SessionTTLSec; ttl != 0 && (ttl < 300 || ttl > 90*24*3600) {
		writeErr(w, http.StatusBadRequest, "session lifetime must be between 5 minutes and 90 days")
		return
	}

	ctx := r.Context()
	if !s.lockSync(w) {
		return
	}
	defer s.syncMu.Unlock()

	freshSecret, err := store.NewProxySecret()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	ok := s.change(w, r, func(t *store.Store) error {
		prev, err := t.GetSSOConfig(ctx)
		if err != nil {
			return err
		}
		host := named
		if host == "" {
			if prev.State == store.SSOOff {
				return &apiError{status: http.StatusConflict, detail: "The SSO portal is turned off, so nothing was changed. Set it up with a hostname first."}
			}
			host = prev.Host
		}
		domain, err := t.GetDomain(ctx)
		if err != nil {
			return err
		}
		if domain != "" && host != domain && !strings.HasSuffix(host, "."+domain) {
			return badRequest(fmt.Errorf("SSO host %q must be under server domain %q", host, domain))
		}
		if existing, err := t.GetProjectByDomain(ctx, host); err == nil {
			return &apiError{status: http.StatusConflict, detail: fmt.Sprintf("host %q is already used by project %q", host, existing.Name)}
		} else if !errors.Is(err, store.ErrNotFound) {
			return err
		}
		next := store.SSOConfig{State: store.SSOWaiting, Host: host, SessionTTLSec: body.SessionTTLSec, PortalPort: body.PortalPort, PortalSecret: prev.PortalSecret}
		if prev.State == store.SSOActive || body.Activate {
			next.Enabled, next.State = true, store.SSOActive
		}
		if next.SessionTTLSec == 0 {
			next.SessionTTLSec = prev.SessionTTLSec
		}
		if next.PortalPort == 0 {
			next.PortalPort = prev.PortalPort
		}
		if next.PortalPort < 1 || next.PortalPort > 65535 || next.PortalPort == s.cfg.ListenPort {
			return badRequest(fmt.Errorf("invalid portal port %d (must be 1..65535 and not the Aegis port %d)", next.PortalPort, s.cfg.ListenPort))
		}
		if next.PortalSecret == "" {
			next.PortalSecret = freshSecret
		}
		if err := t.SetSSOConfig(ctx, next); err != nil {
			return err
		}
		action := "sso.enable"
		if prev.State != store.SSOOff {
			action = "sso.update"
		}
		return t.RecordAudit(ctx, actorFrom(r), action, "sso", host, diff(
			field{"state", prev.State, next.State},
			field{"host", prev.Host, next.Host},
			field{"portal_port", prev.PortalPort, next.PortalPort},
			field{"session_ttl_sec", prev.SessionTTLSec, next.SessionTTLSec},
		))
	})
	if !ok {
		return
	}
	s.portalReason.Store(nil)
	updated, err := s.ssoConfig(ctx)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, ssoResponse{updated, ssoEnvLines(updated)})
}

func (s *Server) handleSSODelete(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	if !s.lockSync(w) {
		return
	}
	defer s.syncMu.Unlock()

	var off store.SSOConfig
	ok := s.change(w, r, func(t *store.Store) error {
		prev, err := t.GetSSOConfig(ctx)
		if err != nil {
			return err
		}
		off = prev
		off.Enabled, off.State = false, store.SSOOff
		if err := t.SetSSOConfig(ctx, off); err != nil {
			return err
		}
		revoked, err := t.DeleteAllSSOSessions(ctx)
		if err != nil {
			return err
		}
		details := diff(field{"state", prev.State, off.State})
		details["revoked_sessions"] = revoked
		return t.RecordAudit(ctx, actorFrom(r), "sso.disable", "sso", prev.Host, details)
	})
	if ok {
		writeJSON(w, http.StatusOK, off)
	}
}

func (s *Server) handleAuditList(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	filter := store.AuditFilter{Actor: q.Get("actor"), TargetType: q.Get("target_type"), TargetID: q.Get("target_id")}
	limit, _ := strconv.Atoi(q.Get("limit"))
	before, _ := strconv.ParseInt(q.Get("before"), 10, 64)
	entries, err := s.store.ListAuditBefore(r.Context(), filter, before, limit)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"entries": entries})
}

func (s *Server) handleBackupCreate(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Passphrase string `json:"passphrase"`
	}
	if err := decodeJSON(r, &body, 8*1024); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	ctx := r.Context()
	if !s.lockSync(w) {
		return
	}
	blob, err := backup.Create(ctx, s.store, s.cfg.DataDir, body.Passphrase)
	s.syncMu.Unlock()
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	domain, _ := s.store.GetDomain(ctx)
	if domain == "" {
		domain = "server"
	}
	filename := fmt.Sprintf("aegis-backup-%s-%s.enc", domain, time.Now().UTC().Format("20060102-150405"))
	_ = s.store.RecordAudit(ctx, actorFrom(r), "backup.create", "backup", filename, nil)
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, filename))
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(blob)
}

// ---------- JSON Helpers ----------

// errNoBody is io.EOF for whoever takes a request without a body.
type errNoBody struct{}

func (errNoBody) Error() string        { return "the request is empty: it needs a JSON body" }
func (errNoBody) Is(target error) bool { return target == io.EOF }

func decodeJSON(r *http.Request, dst any, maxBytes int64) error {
	body := &io.LimitedReader{R: r.Body, N: maxBytes}
	dec := json.NewDecoder(body)
	dec.DisallowUnknownFields()
	err := dec.Decode(dst)
	if err == io.EOF {
		return errNoBody{}
	}
	if err != nil && body.N <= 0 {
		return fmt.Errorf("that is too much at once: a request can have up to %d KB", maxBytes/1024)
	}
	return err
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, status int, detail string) {
	writeJSON(w, status, map[string]string{"detail": detail})
}
