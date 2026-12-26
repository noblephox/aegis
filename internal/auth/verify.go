package auth

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/noblephox/aegis/internal/logging"
	"github.com/noblephox/aegis/internal/store"
)

const (
	SessionCookieName = "aegis_session"
	basicCacheTTL     = 5 * time.Minute
)

// Verifier handles Caddy `forward_auth` `/internal/verify` requests across
// mTLS, SSO cookie sessions (with HTTP Basic Auth fallback when no SSO portal
// is configured), and API tokens with live group authorization.
type Verifier struct {
	store          *store.Store
	internalSecret string
	logger         *logging.Logger
	nowFunc        func() time.Time
	basicCacheKey  [32]byte
	ipLimiter      *FailureLimiter
	userLimiter    *FailureLimiter
	verifySem      chan struct{}

	mu            sync.RWMutex
	cacheGen      uint64
	projByHost    map[string]*store.Project
	ssoCfg        *store.SSOConfig
	mtlsCache     map[string]*store.User
	tokenCache    map[string]*store.User
	sessCache     map[string]*cachedSession
	basicCache    map[string]*cachedBasic
	basicInflight map[string]*inflightBasic
	lastTouched   map[string]time.Time
}

type cachedSession struct {
	user      *store.User
	sessionID int64
	expiresAt time.Time
}

type cachedBasic struct {
	user         *store.User
	passwordHash string
	verifiedAt   time.Time
}

type basicAuthStatus int

const (
	basicAuthNone basicAuthStatus = iota
	basicAuthOK
	basicAuthInvalid
	basicAuthRateLimited
	basicAuthBusy
)

type inflightBasic struct {
	done chan struct{}
	user *store.User
	res  basicAuthStatus
	wait time.Duration
}

func NewVerifier(st *store.Store, internalSecret string) *Verifier {
	v := &Verifier{
		store:          st,
		internalSecret: internalSecret,
		nowFunc:        func() time.Time { return time.Now().UTC() },
		ipLimiter:      NewFailureLimiter(15, 5*time.Minute),
		userLimiter:    NewFailureLimiter(8, 5*time.Minute),
		verifySem:      make(chan struct{}, 4),
		projByHost:     make(map[string]*store.Project),
		mtlsCache:      make(map[string]*store.User),
		tokenCache:     make(map[string]*store.User),
		sessCache:      make(map[string]*cachedSession),
		basicCache:     make(map[string]*cachedBasic),
		basicInflight:  make(map[string]*inflightBasic),
		lastTouched:    make(map[string]time.Time),
	}
	_, _ = rand.Read(v.basicCacheKey[:])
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
	v.basicCache = make(map[string]*cachedBasic)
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

	var ssoCfg store.SSOConfig
	ssoPortalActive := false
	if proj.SSOEnabled {
		if cfg, cfgErr := v.getSSOConfig(ctx); cfgErr == nil {
			ssoCfg = cfg
			ssoPortalActive = cfg.Enabled && strings.TrimSpace(cfg.Host) != ""
		}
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

	// 2. SSO session cookie (active when the optional SSO portal is configured).
	if authedUser == nil && proj.SSOEnabled && ssoPortalActive {
		if c, err := r.Cookie(SessionCookieName); err == nil && strings.TrimSpace(c.Value) != "" {
			if u := v.verifySession(ctx, c.Value, now); u != nil {
				authedUser = u
				authMethod = "sso"
			}
		}
	}

	// 3. Token (Aegis-Token, Authorization: Bearer, or Basic Auth carrying a token).
	// Checked before HTTP Basic Auth SSO fallback so Basic-with-token requests on
	// sso+token projects authenticate via SHA-256 without invoking Argon2id.
	if authedUser == nil && proj.TokenEnabled {
		for _, candidate := range extractTokenCandidates(r) {
			if u := v.verifyToken(ctx, candidate, now); u != nil {
				authedUser = u
				authMethod = "token"
				break
			}
		}
	}

	// 4. SSO HTTP Basic Auth fallback (active when SSO is enabled on the project
	// and no optional SSO portal is configured).
	if authedUser == nil && proj.SSOEnabled && !ssoPortalActive {
		if user, pass, ok := extractBasicAuth(r); ok {
			u, status, wait := v.verifyBasicSSO(ctx, user, pass, host, clientIPFrom(r), now)
			switch status {
			case basicAuthOK:
				authedUser = u
				authMethod = "basic"
			case basicAuthRateLimited:
				writeRateLimited(w, wait)
				return
			case basicAuthBusy:
				w.Header().Set("Retry-After", "2")
				writeJSONError(w, http.StatusServiceUnavailable, "Authentication service is busy. Please try again.")
				return
			}
		}
	}

	// Unauthenticated: 302 to SSO portal for browser navigations when portal is
	// enabled, HTTP Basic Auth challenge when SSO portal is absent, else 401 JSON.
	if authedUser == nil {
		v.logEvent(logging.Event{
			Level:     "info",
			Component: "auth",
			Event:     "verify.unauthenticated",
			Host:      host,
			IP:        clientIPFrom(r),
		})
		if proj.SSOEnabled && ssoPortalActive && isBrowserNavigation(r) {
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
		if proj.SSOEnabled && !ssoPortalActive {
			w.Header().Add("WWW-Authenticate", `Basic realm="Aegis", charset="UTF-8"`)
		}
		if proj.TokenEnabled {
			w.Header().Add("WWW-Authenticate", `Bearer realm="Aegis"`)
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

func (v *Verifier) basicDigest(username, password string) string {
	mac := hmac.New(sha256.New, v.basicCacheKey[:])
	mac.Write([]byte(username))
	mac.Write([]byte{0})
	mac.Write([]byte(password))
	return hex.EncodeToString(mac.Sum(nil))
}

func (v *Verifier) lookupBasicCache(digest string, now time.Time) (*store.User, bool) {
	v.mu.RLock()
	cached, ok := v.basicCache[digest]
	v.mu.RUnlock()
	if !ok || cached == nil || cached.user == nil || !cached.user.Enabled || cached.user.SSO == nil {
		return nil, false
	}
	if cached.passwordHash == "" || cached.user.SSO.PasswordHash != cached.passwordHash {
		return nil, false
	}
	if now.Sub(cached.verifiedAt) >= basicCacheTTL {
		return nil, false
	}
	return cached.user, true
}

// verifyBasicSSO verifies HTTP Basic Auth credentials against a user's SSO Argon2id
// password hash when no optional SSO portal is configured. Uses a short-lived
// HMAC-keyed cache (flushed immediately on any DB mutation), concurrent credential
// deduplication (so parallel browser asset loads run Argon2id once), concurrency
// capping, and IP/username failure rate limiting.
func (v *Verifier) verifyBasicSSO(ctx context.Context, rawUser, password, host, clientIP string, now time.Time) (*store.User, basicAuthStatus, time.Duration) {
	username := strings.ToLower(strings.TrimSpace(rawUser))
	if username == "" || password == "" || len(username) > 128 || len(password) > MaxPasswordLen {
		return nil, basicAuthNone, 0
	}

	if limited, wait := v.ipLimiter.RetryAfter(clientIP, now); limited {
		v.logEvent(logging.Event{Level: "warn", Component: "auth", Event: "verify.basic.ratelimited", Actor: username, Host: host, Method: "basic", IP: clientIP, Detail: "ip rate limit"})
		return nil, basicAuthRateLimited, wait
	}

	digest := v.basicDigest(username, password)
	if u, ok := v.lookupBasicCache(digest, now); ok {
		v.touchThrottled(fmt.Sprintf("sso-basic:%d", u.ID), now, func() {
			v.store.TouchUserSSO(ctx, u.ID, now)
		})
		return u, basicAuthOK, 0
	}

	if limited, wait := v.userLimiter.RetryAfter(username, now); limited {
		v.logEvent(logging.Event{Level: "warn", Component: "auth", Event: "verify.basic.ratelimited", Actor: username, Host: host, Method: "basic", IP: clientIP, Detail: "user rate limit"})
		return nil, basicAuthRateLimited, wait
	}

	// Deduplicate concurrent Basic Auth verifications for the same credential
	// (e.g. a browser loading HTML + assets in parallel right after sign-in).
	v.mu.Lock()
	if cached, ok := v.basicCache[digest]; ok && cached != nil && cached.user != nil &&
		cached.user.Enabled && cached.user.SSO != nil &&
		cached.user.SSO.PasswordHash == cached.passwordHash &&
		now.Sub(cached.verifiedAt) < basicCacheTTL {
		u := cached.user
		v.mu.Unlock()
		v.touchThrottled(fmt.Sprintf("sso-basic:%d", u.ID), now, func() {
			v.store.TouchUserSSO(ctx, u.ID, now)
		})
		return u, basicAuthOK, 0
	}
	if existing, ok := v.basicInflight[digest]; ok {
		v.mu.Unlock()
		select {
		case <-existing.done:
			return existing.user, existing.res, existing.wait
		case <-ctx.Done():
			return nil, basicAuthNone, 0
		}
	}
	gen := v.cacheGen
	call := &inflightBasic{done: make(chan struct{})}
	v.basicInflight[digest] = call
	v.mu.Unlock()

	defer func() {
		v.mu.Lock()
		delete(v.basicInflight, digest)
		v.mu.Unlock()
		close(call.done)
	}()

	// Cap concurrent Argon2id verifications (64 MiB each) to prevent OOM floods.
	if v.verifySem != nil {
		waitTimer := time.NewTimer(2 * time.Second)
		select {
		case v.verifySem <- struct{}{}:
			waitTimer.Stop()
			defer func() { <-v.verifySem }()
		case <-ctx.Done():
			waitTimer.Stop()
			call.res = basicAuthNone
			return nil, basicAuthNone, 0
		case <-waitTimer.C:
			call.res = basicAuthBusy
			return nil, basicAuthBusy, 0
		}

		now = v.now()
		if limited, wait := v.ipLimiter.RetryAfter(clientIP, now); limited {
			v.logEvent(logging.Event{Level: "warn", Component: "auth", Event: "verify.basic.ratelimited", Actor: username, Host: host, Method: "basic", IP: clientIP, Detail: "ip rate limit"})
			call.res, call.wait = basicAuthRateLimited, wait
			return nil, basicAuthRateLimited, wait
		}
		if limited, wait := v.userLimiter.RetryAfter(username, now); limited {
			v.logEvent(logging.Event{Level: "warn", Component: "auth", Event: "verify.basic.ratelimited", Actor: username, Host: host, Method: "basic", IP: clientIP, Detail: "user rate limit"})
			call.res, call.wait = basicAuthRateLimited, wait
			return nil, basicAuthRateLimited, wait
		}
	}

	lookupCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	user, err := v.store.GetUserByUsername(lookupCtx, username)
	hashToCheck := DummyHash
	canLogin := false
	if err == nil && user != nil && user.Enabled && user.SSO != nil && user.SSO.PasswordHash != "" {
		hashToCheck = user.SSO.PasswordHash
		canLogin = true
	}

	ok := VerifyPassword(password, hashToCheck)
	if !canLogin || !ok {
		v.ipLimiter.RecordFailure(clientIP, now)
		v.userLimiter.RecordFailure(username, now)
		v.logEvent(logging.Event{Level: "warn", Component: "auth", Event: "verify.basic.fail", Actor: username, Host: host, Method: "basic", IP: clientIP, Detail: "invalid credentials"})
		call.res = basicAuthInvalid
		return nil, basicAuthInvalid, 0
	}

	v.userLimiter.Reset(username)
	v.mu.Lock()
	if v.cacheGen == gen {
		if len(v.basicCache) >= 4096 {
			v.basicCache = make(map[string]*cachedBasic)
		}
		v.basicCache[digest] = &cachedBasic{
			user:         user,
			passwordHash: user.SSO.PasswordHash,
			verifiedAt:   now,
		}
	}
	v.mu.Unlock()

	v.touchThrottled(fmt.Sprintf("sso-basic:%d", user.ID), now, func() {
		v.store.TouchUserSSO(lookupCtx, user.ID, now)
	})
	v.logEvent(logging.Event{Level: "info", Component: "auth", Event: "verify.basic.ok", Actor: user.Username, Host: host, Method: "basic", IP: clientIP})
	call.user, call.res = user, basicAuthOK
	return user, basicAuthOK, 0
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

// extractBasicAuth parses HTTP Basic Auth username and password from Authorization header.
func extractBasicAuth(r *http.Request) (username, password string, ok bool) {
	authz := strings.TrimSpace(r.Header.Get("Authorization"))
	if authz == "" {
		return "", "", false
	}
	parts := strings.SplitN(authz, " ", 2)
	if len(parts) != 2 || !strings.EqualFold(strings.TrimSpace(parts[0]), "basic") {
		return "", "", false
	}
	decoded, err := base64.StdEncoding.DecodeString(strings.TrimSpace(parts[1]))
	if err != nil {
		return "", "", false
	}
	user, pass, found := strings.Cut(string(decoded), ":")
	if !found {
		return "", "", false
	}
	return user, pass, true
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

func writeRateLimited(w http.ResponseWriter, wait time.Duration) {
	secs := int(math.Ceil(wait.Seconds()))
	if secs < 1 {
		secs = 1
	}
	w.Header().Set("Retry-After", strconv.Itoa(secs))
	writeJSONError(w, http.StatusTooManyRequests, fmt.Sprintf("Wait %d seconds before trying again.", secs))
}

func writeJSONError(w http.ResponseWriter, status int, detail string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{"detail": detail})
}
