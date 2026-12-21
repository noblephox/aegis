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
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/noblephox/aegis/internal/auth"
	"github.com/noblephox/aegis/internal/backup"
	"github.com/noblephox/aegis/internal/ca"
	"github.com/noblephox/aegis/internal/caddy"
	"github.com/noblephox/aegis/internal/logging"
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
	syncMu   sync.Mutex
}

// SetLogger attaches the daemon's rotating structured event logger.
func (s *Server) SetLogger(l *logging.Logger) {
	s.logger = l
}

// ssoHandler avoids importing internal/sso into tests that don't need it, while accepting *sso.Handler directly.
type ssoHandler interface {
	HandleLogin(w http.ResponseWriter, r *http.Request)
	HandleLogout(w http.ResponseWriter, r *http.Request)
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
	}
}

// ConnContext attaches peer UID to request context for Unix socket connections.
func ConnContext(ctx context.Context, c net.Conn) context.Context {
	if uid, err := peerUIDFromConn(c); err == nil {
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
		mux.HandleFunc("/internal/verify", s.verifier.HandleVerify)
		mux.HandleFunc("/internal/session", s.verifier.HandleSession)
	}
	if s.sso != nil {
		mux.HandleFunc("/_auth/login", s.sso.HandleLogin)
		mux.HandleFunc("/_auth/logout", s.sso.HandleLogout)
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
		panelProj, panelErr := s.store.GetPanelProject(ctx)
		if panelErr == nil && panelProj != nil && !panelProj.Enabled {
			writeErr(w, http.StatusForbidden, "Web panel project is disabled.")
			return
		}
		username := strings.ToLower(strings.TrimSpace(r.Header.Get(store.HeaderUser)))

		// If the web panel project itself is configured as public, allow requests
		// that carry the valid BACKEND_TOKEN, but never trust an unverified
		// operator header — attribute them strictly to "anonymous".
		if panelErr == nil && panelProj != nil && panelProj.AuthMode == store.AuthModePublic {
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
		if panelErr == nil && panelProj != nil {
			if !auth.IsAuthorized(u, panelProj) {
				writeErr(w, http.StatusForbidden, "Operator does not match the web panel's access groups.")
				return
			}
		} else {
			group, _ := s.store.GetPanelGroup(ctx)
			if !u.HasGroup(group) {
				writeErr(w, http.StatusForbidden, fmt.Sprintf("Operator is not in the %s group.", group))
				return
			}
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

func (s *Server) renderParams(ctx context.Context) (caddy.RenderParams, error) {
	ssoCfg, err := s.store.GetSSOConfig(ctx)
	if err != nil {
		return caddy.RenderParams{}, err
	}
	logPolicy, err := s.store.GetLogPolicy(ctx)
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
	}, nil
}

func (s *Server) syncCaddy(ctx context.Context) error {
	projects, err := s.store.ListProjects(ctx)
	if err != nil {
		return err
	}
	params, err := s.renderParams(ctx)
	if err != nil {
		return err
	}
	return s.syncer.Apply(ctx, projects, params)
}

func (s *Server) writeCAPemCerts(certs []string) error {
	var b strings.Builder
	for _, c := range certs {
		b.WriteString(strings.TrimSpace(c))
		b.WriteByte('\n')
	}
	return ca.WriteFileAtomic(filepath.Join(s.cfg.DataDir, "ca.pem"), []byte(b.String()), 0o644)
}

// ---------- Status, CA, SSO, Audit, Backup ----------

func (s *Server) handleStatus(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	domain, _ := s.store.GetDomain(ctx)
	ssoCfg, _ := s.store.GetSSOConfig(ctx)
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
	var panelGroup string
	if panelProj, err := s.store.GetPanelProject(ctx); err == nil && panelProj != nil {
		panelDomain = panelProj.Domain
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
		managedSet[p.Domain] = struct{}{}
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
				if ssoCfg.Enabled && d.Domain == ssoCfg.Host {
					continue
				}
				externalCount++
			}
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"version":         s.cfg.Version,
		"domain":          domain,
		"actor":           actorFrom(r),
		"caddy_reachable": caddyOK,
		"panel_domain":    panelDomain,
		"panel_enabled":   panelEnabled,
		"panel_auth_mode": panelAuthMode,
		"panel_auth":      panelAuth,
		"panel_group":     panelGroup,
		"sso":             ssoCfg,
		"ca_keys":         caKeys,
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
	writeJSON(w, http.StatusOK, map[string]any{"ca_keys": keys})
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
	ctx := r.Context()
	domain, _ := s.store.GetDomain(ctx)

	s.syncMu.Lock()
	defer s.syncMu.Unlock()

	caPemPath := filepath.Join(s.cfg.DataDir, "ca.pem")
	oldCAPem, oldCAErr := os.ReadFile(caPemPath)
	restoreCAPem := func() {
		if oldCAErr == nil {
			_ = ca.WriteFileAtomic(caPemPath, oldCAPem, 0o644)
		}
	}

	switch mode {
	case "finish":
		curKeys, err := s.store.ListCAKeys(ctx)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
		var activeCerts []string
		hasRetiring := false
		for _, k := range curKeys {
			if k.Role == store.CARoleRetiring {
				hasRetiring = true
			} else {
				activeCerts = append(activeCerts, k.CertPEM)
			}
		}
		if !hasRetiring {
			writeErr(w, http.StatusBadRequest, "No retiring CA to finalize.")
			return
		}
		if err := s.writeCAPemCerts(activeCerts); err != nil {
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
		if err := s.syncer.Reload(ctx); err != nil {
			restoreCAPem()
			writeErr(w, http.StatusBadGateway, err.Error())
			return
		}
		removed, err := s.store.RotateCAFinish(ctx)
		if err != nil {
			restoreCAPem()
			_ = s.syncer.Reload(ctx)
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
		for _, k := range removed {
			if k.KeyPath != "" {
				_ = os.Remove(k.KeyPath)
			}
		}
		_ = s.store.RecordAudit(ctx, actorFrom(r), "ca.rotate.finish", "ca", strconv.Itoa(len(removed)), nil)
		keys, _ := s.store.ListCAKeys(ctx)
		writeJSON(w, http.StatusOK, map[string]any{"mode": "finish", "removed_count": len(removed), "ca_keys": keys})

	case "grace", "immediate":
		curKeys, err := s.store.ListCAKeys(ctx)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
		gen, err := ca.GenerateCA(domain, body.CADays, time.Now().UTC())
		if err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		keyFile := filepath.Join(s.cfg.DataDir, fmt.Sprintf("ca-%s.key", gen.Serial[:12]))
		if err := ca.WriteFileAtomic(keyFile, gen.KeyPEM, 0o600); err != nil {
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
		targetCerts := []string{string(gen.CertPEM)}
		if mode == "grace" {
			for _, k := range curKeys {
				if k.Role == store.CARoleActive {
					targetCerts = append(targetCerts, k.CertPEM)
				}
			}
		}
		if err := s.writeCAPemCerts(targetCerts); err != nil {
			_ = os.Remove(keyFile)
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
		if err := s.syncer.Reload(ctx); err != nil {
			restoreCAPem()
			_ = os.Remove(keyFile)
			writeErr(w, http.StatusBadGateway, err.Error())
			return
		}
		var (
			newKey  *store.CAKey
			removed []store.CAKey
		)
		if mode == "immediate" {
			newKey, removed, err = s.store.RotateCAImmediate(ctx, string(gen.CertPEM), keyFile, gen.Fingerprint, gen.Serial, gen.NotBefore, gen.NotAfter)
		} else {
			newKey, removed, err = s.store.RotateCAStart(ctx, string(gen.CertPEM), keyFile, gen.Fingerprint, gen.Serial, gen.NotBefore, gen.NotAfter)
		}
		if err != nil {
			restoreCAPem()
			_ = s.syncer.Reload(ctx)
			_ = os.Remove(keyFile)
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
		for _, k := range removed {
			if k.KeyPath != "" && k.KeyPath != keyFile {
				_ = os.Remove(k.KeyPath)
			}
		}
		_ = s.store.RecordAudit(ctx, actorFrom(r), "ca.rotate."+mode, "ca", newKey.Fingerprint[:16], map[string]any{
			"mode": mode, "serial": newKey.Serial,
		})
		keys, _ := s.store.ListCAKeys(ctx)
		writeJSON(w, http.StatusOK, map[string]any{"mode": mode, "active": newKey, "ca_keys": keys})

	default:
		writeErr(w, http.StatusBadRequest, "rotation mode must be grace, finish, or immediate")
	}
}

func (s *Server) handleSSOGet(w http.ResponseWriter, r *http.Request) {
	cfg, err := s.store.GetSSOConfig(r.Context())
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, cfg)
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

func (s *Server) handleSSOPut(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Host          string `json:"host"`
		SessionTTLSec int    `json:"session_ttl_sec"`
		PortalPort    int    `json:"portal_port"`
	}
	if err := decodeJSON(r, &body, 8*1024); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	host, err := caddy.ValidateDomain(body.Host)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	ttl := body.SessionTTLSec
	if ttl == 0 {
		ttl = store.DefaultSSOSessionTTL
	}
	if ttl < 300 || ttl > 90*24*3600 {
		writeErr(w, http.StatusBadRequest, "session lifetime must be between 5 minutes and 90 days")
		return
	}

	ctx := r.Context()
	s.syncMu.Lock()
	defer s.syncMu.Unlock()

	domain, _ := s.store.GetDomain(ctx)
	if domain != "" && host != domain && !strings.HasSuffix(host, "."+domain) {
		writeErr(w, http.StatusBadRequest, fmt.Sprintf("SSO host %q must be under server domain %q", host, domain))
		return
	}
	if existing, err := s.store.GetProjectByDomain(ctx, host); err == nil && existing != nil {
		writeErr(w, http.StatusConflict, fmt.Sprintf("host %q is already used by project %q", host, existing.Name))
		return
	}

	prev, _ := s.store.GetSSOConfig(ctx)
	port := body.PortalPort
	if port == 0 {
		port = prev.PortalPort
	}
	if port < 1 || port > 65535 || port == s.cfg.ListenPort {
		writeErr(w, http.StatusBadRequest, fmt.Sprintf("invalid portal port %d (must be 1..65535 and not the Aegis port %d)", port, s.cfg.ListenPort))
		return
	}
	secret := prev.PortalSecret
	if secret == "" {
		if secret, err = store.NewProxySecret(); err != nil {
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
	}
	next := store.SSOConfig{Enabled: true, Host: host, SessionTTLSec: ttl, PortalPort: port, PortalSecret: secret}
	if err := s.store.SetSSOConfig(ctx, next); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	if err := s.syncCaddy(ctx); err != nil {
		_ = s.store.SetSSOConfig(ctx, prev)
		writeErr(w, http.StatusBadGateway, err.Error())
		return
	}
	_ = s.store.RecordAudit(ctx, actorFrom(r), "sso.enable", "sso", host, map[string]any{"session_ttl_sec": ttl, "portal_port": port})
	updated, _ := s.store.GetSSOConfig(ctx)
	writeJSON(w, http.StatusOK, map[string]any{
		"enabled":         updated.Enabled,
		"host":            updated.Host,
		"cookie_domain":   updated.CookieDomain,
		"session_ttl_sec": updated.SessionTTLSec,
		"portal_port":     updated.PortalPort,
		"env":             ssoEnvLines(updated),
	})
}

func (s *Server) handleSSODelete(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	s.syncMu.Lock()
	defer s.syncMu.Unlock()

	projects, err := s.store.ListProjects(ctx)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	var using []string
	for _, p := range projects {
		if p.Enabled && p.SSOEnabled {
			using = append(using, p.Domain)
		}
	}
	if len(using) > 0 {
		writeErr(w, http.StatusConflict, fmt.Sprintf("cannot turn off SSO while these projects use it: %s", strings.Join(using, ", ")))
		return
	}

	prev, _ := s.store.GetSSOConfig(ctx)
	off := prev
	off.Enabled = false
	if err := s.store.SetSSOConfig(ctx, off); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	if err := s.syncCaddy(ctx); err != nil {
		_ = s.store.SetSSOConfig(ctx, prev)
		writeErr(w, http.StatusBadGateway, err.Error())
		return
	}
	_ = s.store.RecordAudit(ctx, actorFrom(r), "sso.disable", "sso", prev.Host, nil)
	updated, _ := s.store.GetSSOConfig(ctx)
	writeJSON(w, http.StatusOK, updated)
}

func (s *Server) handleAuditList(w http.ResponseWriter, r *http.Request) {
	actorFilter := r.URL.Query().Get("actor")
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	entries, err := s.store.ListAudit(r.Context(), actorFilter, limit)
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
	s.syncMu.Lock()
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

func decodeJSON(r *http.Request, dst any, maxBytes int64) error {
	dec := json.NewDecoder(io.LimitReader(r.Body, maxBytes))
	dec.DisallowUnknownFields()
	return dec.Decode(dst)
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
