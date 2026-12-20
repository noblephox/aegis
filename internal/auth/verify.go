package auth

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/noblephox/aegis/internal/logging"
	"github.com/noblephox/aegis/internal/store"
)

const SessionCookieName = "aegis_session"

// Verifier handles Caddy `forward_auth` `/internal/verify` requests across
// mTLS, SSO cookie sessions, and API tokens with live group authorization.
type Verifier struct {
	store          *store.Store
	internalSecret string
	logger         *logging.Logger
	nowFunc        func() time.Time

	mu          sync.RWMutex
	cacheGen    uint64
	projByHost  map[string]*store.Project
	ssoCfg      *store.SSOConfig
	mtlsCache   map[string]*store.User
	tokenCache  map[string]*store.User
	sessCache   map[string]*cachedSession
	lastTouched map[string]time.Time
}

type cachedSession struct {
	user      *store.User
	sessionID int64
	expiresAt time.Time
}

func NewVerifier(st *store.Store, internalSecret string) *Verifier {
	v := &Verifier{
		store:          st,
		internalSecret: internalSecret,
		nowFunc:        func() time.Time { return time.Now().UTC() },
		projByHost:     make(map[string]*store.Project),
		mtlsCache:      make(map[string]*store.User),
		tokenCache:     make(map[string]*store.User),
		sessCache:      make(map[string]*cachedSession),
		lastTouched:    make(map[string]time.Time),
	}
	st.SetOnMutate(v.InvalidateCache)
	return v
}

// SetLogger attaches a structured event logger for verify decisions.
func (v *Verifier) SetLogger(l *logging.Logger) {
	v.mu.Lock()
	v.logger = l
	v.mu.Unlock()
}

func (v *Verifier) logEvent(ev logging.Event) {
	v.mu.RLock()
	l := v.logger
	v.mu.RUnlock()
	if l != nil {
		l.Write(ev)
	}
}

// InvalidateCache immediately flushes all in-memory verification caches on any DB mutation.
func (v *Verifier) InvalidateCache() {
	v.mu.Lock()
	v.cacheGen++
	v.projByHost = make(map[string]*store.Project)
	v.ssoCfg = nil
	v.mtlsCache = make(map[string]*store.User)
	v.tokenCache = make(map[string]*store.User)
	v.sessCache = make(map[string]*cachedSession)
	v.mu.Unlock()
}

func (v *Verifier) now() time.Time {
	return v.nowFunc().UTC()
}

// HandleVerify serves Caddy's `forward_auth` `/internal/verify` endpoint.
func (v *Verifier) HandleVerify(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")

	if !ConstantTimeEqual(r.Header.Get("X-Aegis-Internal-Secret"), v.internalSecret) {
		writeJSONError(w, http.StatusForbidden, "Forbidden.")
		return
	}

	host := normalizeHost(r.Header.Get("X-Forwarded-Host"))
	if host == "" {
		host = normalizeHost(r.Host)
	}
	if host == "" {
		writeJSONError(w, http.StatusBadRequest, "Missing forwarded host.")
		return
	}

	ctx := r.Context()
	now := v.now()

	proj, err := v.getProject(ctx, host)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeJSONError(w, http.StatusForbidden, "Unknown host.")
			return
		}
		writeJSONError(w, http.StatusInternalServerError, "Verification backend error.")
		return
	}
	if !proj.Enabled {
		writeJSONError(w, http.StatusForbidden, "Project is disabled.")
		return
	}
	if proj.AuthMode == store.AuthModePublic {
		w.WriteHeader(http.StatusOK)
		return
	}

	var authedUser *store.User
	var authMethod string

	// 1. mTLS client certificate (verified by stock Caddy TLS handshake, passed via SHA-256 fingerprint).
	if proj.MTLSEnabled {
		if fp := strings.ToLower(strings.TrimSpace(r.Header.Get("X-Aegis-Client-Fingerprint"))); fp != "" {
			if u := v.verifyMTLS(ctx, fp, now); u != nil {
				authedUser = u
				authMethod = "mtls"
			}
		}
	}

	// 2. SSO session cookie.
	if authedUser == nil && proj.SSOEnabled {
		if c, err := r.Cookie(SessionCookieName); err == nil && strings.TrimSpace(c.Value) != "" {
			if u := v.verifySession(ctx, c.Value, now); u != nil {
				authedUser = u
				authMethod = "sso"
			}
		}
	}

	// 3. Token (Aegis-Token, Authorization: Bearer, or Basic Auth carrying a token).
	if authedUser == nil && proj.TokenEnabled {
		for _, candidate := range extractTokenCandidates(r) {
			if u := v.verifyToken(ctx, candidate, now); u != nil {
				authedUser = u
				authMethod = "token"
				break
			}
		}
	}

	// Unauthenticated: 302 to SSO portal for browser navigations, else 401 JSON.
	if authedUser == nil {
		v.logEvent(logging.Event{
			Level:     "info",
			Component: "auth",
			Event:     "verify.unauthenticated",
			Host:      host,
			IP:        clientIPFrom(r),
		})
		if proj.SSOEnabled && isBrowserNavigation(r) {
			if ssoCfg, err := v.getSSOConfig(ctx); err == nil && ssoCfg.Enabled && ssoCfg.Host != "" {
				origURI := r.Header.Get("X-Forwarded-Uri")
				if origURI == "" || !strings.HasPrefix(origURI, "/") {
					origURI = "/"
				}
				proto := strings.ToLower(strings.TrimSpace(r.Header.Get("X-Forwarded-Proto")))
				if proto != "http" && proto != "https" {
					proto = "https"
				}
				returnTo := fmt.Sprintf("%s://%s%s", proto, host, origURI)
				loginURL := fmt.Sprintf("https://%s/login?next=%s", ssoCfg.Host, url.QueryEscape(returnTo))
				http.Redirect(w, r, loginURL, http.StatusFound)
				return
			}
		}
		if proj.TokenEnabled {
			w.Header().Set("WWW-Authenticate", `Bearer realm="Aegis"`)
		}
		writeJSONError(w, http.StatusUnauthorized, "Authentication required.")
		return
	}

	// Authorization: strict groups-only policy (no groups => no access).
	if !IsAuthorized(authedUser, proj) {
		v.logEvent(logging.Event{
			Level:     "warn",
			Component: "auth",
			Event:     "verify.deny",
			Actor:     authedUser.Username,
			Host:      host,
			Method:    authMethod,
			IP:        clientIPFrom(r),
			Detail:    "insufficient group permissions",
		})
		writeJSONError(w, http.StatusForbidden, "Insufficient permissions.")
		return
	}

	w.Header().Set(store.HeaderUser, authedUser.Username)
	w.Header().Set(store.HeaderGroups, strings.Join(authedUser.Groups, ","))
	w.Header().Set(store.HeaderAuthMethod, authMethod)
	w.WriteHeader(http.StatusOK)
}

// HandleSession serves `/internal/session`, the forward_auth check in front
// of the SSO portal app on auth.<domain>. It never blocks: the login page
// must load for anonymous visitors. With a valid SSO session it adds the
// same identity headers as /internal/verify, so the portal can show who is
// signed in and send them straight on.
func (v *Verifier) HandleSession(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !ConstantTimeEqual(r.Header.Get("X-Aegis-Internal-Secret"), v.internalSecret) {
		writeJSONError(w, http.StatusForbidden, "Forbidden.")
		return
	}
	if c, err := r.Cookie(SessionCookieName); err == nil && strings.TrimSpace(c.Value) != "" {
		if u := v.verifySession(r.Context(), c.Value, v.now()); u != nil && u.Enabled {
			w.Header().Set(store.HeaderUser, u.Username)
			w.Header().Set(store.HeaderGroups, strings.Join(u.Groups, ","))
			w.Header().Set(store.HeaderAuthMethod, "sso")
		}
	}
	w.WriteHeader(http.StatusOK)
}

func (v *Verifier) getProject(ctx context.Context, host string) (*store.Project, error) {
	v.mu.RLock()
	gen := v.cacheGen
	if p, ok := v.projByHost[host]; ok {
		v.mu.RUnlock()
		return p, nil
	}
	v.mu.RUnlock()

	p, err := v.store.GetProjectByDomain(ctx, host)
	if err != nil {
		return nil, err
	}
	v.mu.Lock()
	if v.cacheGen == gen {
		v.projByHost[host] = p
	}
	v.mu.Unlock()
	return p, nil
}

func (v *Verifier) getSSOConfig(ctx context.Context) (store.SSOConfig, error) {
	v.mu.RLock()
	gen := v.cacheGen
	if v.ssoCfg != nil {
		cfg := *v.ssoCfg
		v.mu.RUnlock()
		return cfg, nil
	}
	v.mu.RUnlock()

	cfg, err := v.store.GetSSOConfig(ctx)
	if err != nil {
		return store.SSOConfig{}, err
	}
	v.mu.Lock()
	if v.cacheGen == gen {
		copyCfg := cfg
		v.ssoCfg = &copyCfg
	}
	v.mu.Unlock()
	return cfg, nil
}

func (v *Verifier) verifyMTLS(ctx context.Context, fingerprint string, now time.Time) *store.User {
	v.mu.RLock()
	gen := v.cacheGen
	cached, ok := v.mtlsCache[fingerprint]
	v.mu.RUnlock()
	if ok {
		if cached == nil || !cached.Enabled || cached.MTLS == nil || now.Before(cached.MTLS.NotBefore) || now.After(cached.MTLS.NotAfter) {
			return nil
		}
		v.touchThrottled(fmt.Sprintf("mtls:%d", cached.ID), now, func() {
			v.store.TouchUserMTLS(ctx, cached.ID, now)
		})
		return cached
	}

	u, m, err := v.store.FindUserByMTLSFingerprint(ctx, fingerprint)
	if err != nil || u == nil || !u.Enabled || m == nil || now.Before(m.NotBefore) || now.After(m.NotAfter) {
		return nil
	}
	v.mu.Lock()
	if v.cacheGen == gen && len(v.mtlsCache) < 4096 {
		v.mtlsCache[fingerprint] = u
	}
	v.mu.Unlock()
	v.touchThrottled(fmt.Sprintf("mtls:%d", u.ID), now, func() {
		v.store.TouchUserMTLS(ctx, u.ID, now)
	})
	return u
}

func (v *Verifier) verifyToken(ctx context.Context, rawToken string, now time.Time) *store.User {
	if rawToken == "" || len(rawToken) > MaxCustomTokenLen {
		return nil
	}
	hashHex := HashToken(rawToken)

	v.mu.RLock()
	gen := v.cacheGen
	cached, ok := v.tokenCache[hashHex]
	v.mu.RUnlock()
	if ok {
		if cached == nil || !cached.Enabled || cached.Token == nil {
			return nil
		}
		if cached.Token.ExpiresAt != nil && !cached.Token.ExpiresAt.After(now) {
			return nil
		}
		v.touchThrottled(fmt.Sprintf("tok:%d", cached.ID), now, func() {
			v.store.TouchUserToken(ctx, cached.ID, now)
		})
		return cached
	}

	u, tok, err := v.store.FindUserByTokenHash(ctx, hashHex)
	if err != nil || u == nil || !u.Enabled || tok == nil {
		return nil
	}
	if tok.ExpiresAt != nil && !tok.ExpiresAt.After(now) {
		return nil
	}
	v.mu.Lock()
	if v.cacheGen == gen && len(v.tokenCache) < 4096 {
		v.tokenCache[hashHex] = u
	}
	v.mu.Unlock()
	v.touchThrottled(fmt.Sprintf("tok:%d", u.ID), now, func() {
		v.store.TouchUserToken(ctx, u.ID, now)
	})
	return u
}

func (v *Verifier) verifySession(ctx context.Context, rawCookie string, now time.Time) *store.User {
	if rawCookie == "" || len(rawCookie) > 256 {
		return nil
	}
	hashHex := HashToken(rawCookie)

	v.mu.RLock()
	gen := v.cacheGen
	cached, ok := v.sessCache[hashHex]
	v.mu.RUnlock()
	if ok {
		if cached == nil || cached.user == nil || !cached.user.Enabled || cached.user.SSO == nil || !cached.expiresAt.After(now) {
			return nil
		}
		v.touchThrottled(fmt.Sprintf("sess:%d", cached.sessionID), now, func() {
			v.store.TouchSSOSession(ctx, cached.sessionID, now)
		})
		return cached.user
	}

	u, sess, err := v.store.FindUserBySessionHash(ctx, hashHex, now)
	if err != nil || u == nil || !u.Enabled || u.SSO == nil || sess == nil {
		return nil
	}
	v.mu.Lock()
	if v.cacheGen == gen && len(v.sessCache) < 4096 {
		v.sessCache[hashHex] = &cachedSession{user: u, sessionID: sess.ID, expiresAt: sess.ExpiresAt}
	}
	v.mu.Unlock()
	v.touchThrottled(fmt.Sprintf("sess:%d", sess.ID), now, func() {
		v.store.TouchSSOSession(ctx, sess.ID, now)
	})
	return u
}

func (v *Verifier) touchThrottled(key string, now time.Time, fn func()) {
	v.mu.Lock()
	if last, ok := v.lastTouched[key]; ok && now.Sub(last) < time.Minute {
		v.mu.Unlock()
		return
	}
	if len(v.lastTouched) > 8192 {
		v.lastTouched = make(map[string]time.Time)
	}
	v.lastTouched[key] = now
	v.mu.Unlock()
	fn()
}

// IsAuthorized reports whether user u is allowed to access protected project p.
// Authorization is strictly group-based: a user with no groups cannot access
// any protected project, and a protected project with no groups grants access
// to nobody (fail-closed).
func IsAuthorized(u *store.User, p *store.Project) bool {
	if u == nil || p == nil || !u.Enabled {
		return false
	}
	if len(p.Groups) == 0 || len(u.Groups) == 0 {
		return false
	}
	if p.GroupsMatch == store.MatchAll {
		for _, req := range p.Groups {
			if !u.HasGroup(req) {
				return false
			}
		}
		return true
	}
	for _, req := range p.Groups {
		if u.HasGroup(req) {
			return true
		}
	}
	return false
}

func clientIPFrom(r *http.Request) string {
	if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
		if ip := strings.TrimSpace(strings.Split(xff, ",")[0]); ip != "" {
			return ip
		}
	}
	if host, _, err := net.SplitHostPort(r.RemoteAddr); err == nil {
		return host
	}
	return r.RemoteAddr
}

// extractTokenCandidates pulls token candidates from Aegis-Token, Authorization: Bearer,
// or HTTP Basic Auth carrying a token (never checking human SSO passwords).
func extractTokenCandidates(r *http.Request) []string {
	var out []string
	if tok := strings.TrimSpace(r.Header.Get("Aegis-Token")); tok != "" {
		out = append(out, tok)
	}
	authz := strings.TrimSpace(r.Header.Get("Authorization"))
	if authz == "" {
		return out
	}
	parts := strings.SplitN(authz, " ", 2)
	if len(parts) != 2 {
		return out
	}
	scheme := strings.ToLower(strings.TrimSpace(parts[0]))
	val := strings.TrimSpace(parts[1])
	switch scheme {
	case "bearer":
		if val != "" {
			out = append(out, val)
		}
	case "basic":
		if decoded, err := base64.StdEncoding.DecodeString(val); err == nil {
			user, pass, ok := strings.Cut(string(decoded), ":")
			if ok {
				if p := strings.TrimSpace(pass); p != "" {
					out = append(out, p)
				}
				if u := strings.TrimSpace(user); u != "" {
					out = append(out, u)
				}
			}
		}
	}
	return out
}

func isBrowserNavigation(r *http.Request) bool {
	origURI := r.Header.Get("X-Forwarded-Uri")
	if strings.HasPrefix(origURI, "/api/") || origURI == "/api" {
		return false
	}
	if strings.EqualFold(r.Header.Get("Sec-Fetch-Mode"), "navigate") {
		return true
	}
	accept := strings.ToLower(r.Header.Get("Accept"))
	return strings.Contains(accept, "text/html")
}

func normalizeHost(raw string) string {
	h := strings.TrimSpace(raw)
	if h == "" {
		return ""
	}
	if comma := strings.IndexByte(h, ','); comma >= 0 {
		h = strings.TrimSpace(h[:comma])
	}
	if host, _, err := net.SplitHostPort(h); err == nil {
		h = host
	}
	return strings.TrimSuffix(strings.ToLower(h), ".")
}

func writeJSONError(w http.ResponseWriter, status int, detail string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{"detail": detail})
}
