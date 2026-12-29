package auth

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/noblephox/aegis/internal/logging"
	"github.com/noblephox/aegis/internal/store"
)

// SessionCookieName is for the portal's domain and all names under it.
const SessionCookieName = "aegis_session"

// HostSessionCookieName is for one site on another domain. Browsers take a
// __Host- cookie only from the site itself, never from a neighbour.
const HostSessionCookieName = "__Host-aegis_session"

// HandoffCookie marks the browser that a sign-in on another domain than the
// portal's was started in (internal/sso/handoff.go).
const HandoffCookie = "__Host-aegis_handoff"

// AllSessionCookies are the values that can be sessions at host. There can be
// several, as an app on a neighbouring name can add its own.
func AllSessionCookies(r *http.Request, cfg store.SSOConfig, host string) []string {
	name := HostSessionCookieName
	if OnPortalDomain(cfg, host) {
		name = SessionCookieName
	}
	var out []string
	for _, c := range r.CookiesNamed(name) {
		if len(c.Value) == 43 { // as GenerateSessionToken makes them
			out = append(out, c.Value)
		}
	}
	return out
}

// SessionCookies are the first of them: each one that is looked up costs a
// question to the database.
func SessionCookies(r *http.Request, cfg store.SSOConfig, host string) []string {
	all := AllSessionCookies(r, cfg, host)
	return all[:min(len(all), 5)]
}

// OnPortalDomain reports whether the portal's cookie reaches host.
func OnPortalDomain(cfg store.SSOConfig, host string) bool {
	return store.Under(strings.ToLower(host), strings.TrimPrefix(strings.ToLower(cfg.CookieDomain), "."))
}

// Verifier handles Caddy `forward_auth` `/internal/verify` requests across
// mTLS, SSO cookie sessions (with HTTP Basic Auth fallback when no SSO portal
// is configured), and API tokens with live group authorization.
type Verifier struct {
	store          *store.Store
	internalSecret string
	logger         *logging.Logger
	nowFunc        func() time.Time
	passwords      *PasswordChecker

	mu          sync.RWMutex
	cacheGen    uint64
	projByHost  map[string]*store.Project
	ssoCfg      *store.SSOConfig
	domains     []store.Domain
	mtlsCache   map[string]*store.User
	tokenCache  map[string]*store.User
	sessCache   map[string]*cachedSession
	lastTouched map[string]time.Time
}

type cachedSession struct {
	host      string
	user      *store.User
	sessionID int64
	expiresAt time.Time
}

// Passwords is the checker that the portal's login has to share.
func (v *Verifier) Passwords() *PasswordChecker { return v.passwords }

func NewVerifier(st *store.Store, internalSecret string) *Verifier {
	v := &Verifier{
		store:          st,
		internalSecret: internalSecret,
		nowFunc:        func() time.Time { return time.Now().UTC() },
		passwords:      NewPasswordChecker(st),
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

// InvalidateCache immediately flushes all in-memory verification caches on any
// DB mutation. Proven passwords stay: PasswordChecker holds no user data.
func (v *Verifier) InvalidateCache() {
	v.mu.Lock()
	v.cacheGen++
	v.projByHost = make(map[string]*store.Project)
	v.ssoCfg = nil
	v.domains = nil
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
			refuse(w, r, http.StatusForbidden, "Unknown host.", "There is no site here", "Check the address.")
			return
		}
		refuse(w, r, http.StatusInternalServerError, "Verification backend error.", "Sign-in does not work right now",
			"Try again in a minute. If that does not help, tell "+personInCharge+".")
		return
	}
	if !proj.Enabled {
		refuse(w, r, http.StatusForbidden, "Project is disabled.", "This site is switched off", "Ask "+personInCharge+" about it.")
		return
	}
	if proj.AuthMode == store.AuthModePublic {
		w.WriteHeader(http.StatusOK)
		return
	}

	ssoCfg, err := v.getSSOConfig(ctx)
	if err != nil {
		refuse(w, r, http.StatusInternalServerError, "Verification backend error.", "Sign-in does not work right now",
			"Try again in a minute. If that does not help, tell "+personInCharge+".")
		return
	}
	ssoPortalActive := proj.SSOEnabled && ssoCfg.Enabled && strings.TrimSpace(ssoCfg.Host) != ""

	// One way in is enough: a credential whose user has no access here does not
	// stop the next one. Each user is judged by their own groups alone.
	var authedUser, refusedUser *store.User
	var authMethod, refusedMethod string
	found := func(u *store.User, method string) {
		switch {
		case u == nil:
		case IsAuthorized(u, proj):
			authedUser, authMethod = u, method
		case refusedUser == nil:
			refusedUser, refusedMethod = u, method
		}
	}

	// Browsers send a certificate and a remembered password along with whatever
	// another site makes them send; neither has a SameSite to stop it. So those
	// two do not count for such a change.
	domain := store.DomainOf(v.getDomains(ctx), host)
	cookieDomain := ""
	if domain != nil {
		cookieDomain = domain.Name
	}
	crossSite := isCrossSiteChange(r, host, cookieDomain)
	ignored := ""

	// 1. mTLS client certificate (verified by stock Caddy TLS handshake, passed via SHA-256 fingerprint).
	if proj.MTLSEnabled {
		if fp := strings.ToLower(strings.TrimSpace(r.Header.Get("X-Aegis-Client-Fingerprint"))); fp != "" {
			if crossSite {
				ignored = "mtls"
			} else {
				found(v.verifyMTLS(ctx, fp, now), "mtls")
			}
		}
	}

	// 2. SSO session cookie (active when the optional SSO portal is configured).
	if authedUser == nil && proj.SSOEnabled && ssoPortalActive {
		// All of them: an app on a neighbouring name can add one of its own.
		for _, value := range SessionCookies(r, ssoCfg, host) {
			if found(v.verifySession(ctx, value, sessionHost(ssoCfg, host), now), "sso"); authedUser != nil {
				break
			}
		}
	}

	basicFallback := proj.SSOEnabled && !ssoPortalActive
	basicUser, basicPass, hasBasic := extractBasicAuth(r)

	// 3. Token (Aegis-Token, Authorization: Bearer, or Basic Auth carrying a token).
	// Checked before HTTP Basic Auth SSO fallback so Basic-with-token requests on
	// sso+token projects authenticate via SHA-256 without invoking Argon2id.
	if authedUser == nil && proj.TokenEnabled {
		for _, candidate := range extractTokenCandidates(r, !crossSite) {
			u := v.verifyToken(ctx, candidate, now)
			found(u, "token")
			if u != nil && (candidate == strings.TrimSpace(basicUser) || candidate == strings.TrimSpace(basicPass)) {
				hasBasic = false // it holds a token, so it is no wrong password
			}
			if authedUser != nil {
				break
			}
		}
	}

	// 4. SSO HTTP Basic Auth fallback (active when SSO is enabled on the project
	// and no optional SSO portal is configured).
	if authedUser == nil && hasBasic && crossSite {
		ignored = "basic"
	} else if authedUser == nil && basicFallback && hasBasic {
		res := v.verifyBasicSSO(ctx, basicUser, basicPass, host, ClientIP(r), now)
		switch res.Status {
		case PasswordOK:
			found(res.User, "basic")
		case PasswordLimited:
			w.Header().Set("Retry-After", strconv.Itoa(waitSeconds(res.Wait)))
			refuse(w, r, http.StatusTooManyRequests, WaitText(res.Wait), "Too many wrong passwords", WaitText(res.Wait))
			return
		case PasswordBusy:
			w.Header().Set("Retry-After", "2")
			refuse(w, r, http.StatusServiceUnavailable, "Authentication service is busy. Please try again.",
				"Sign-in is busy", "Wait a few seconds, then reload the page.")
			return
		}
	}

	if authedUser == nil && ignored != "" {
		v.logEvent(logging.Event{
			Level:     "warn",
			Component: "auth",
			Event:     "verify.deny",
			Host:      host,
			Method:    ignored,
			IP:        ClientIP(r),
			Detail:    "change sent by another site",
		})
		refuse(w, r, http.StatusForbidden, "Another site may not send this request.",
			"Another website tried to change something here", "Nothing was changed. If you wanted this, open the site yourself and do it there.")
		return
	}

	// Unauthenticated: 302 to SSO portal for browser navigations when portal is
	// enabled, HTTP Basic Auth challenge when SSO portal is absent, else 401 JSON.
	if authedUser == nil && refusedUser == nil {
		v.logEvent(logging.Event{
			Level:     "info",
			Component: "auth",
			Event:     "verify.unauthenticated",
			Host:      host,
			IP:        ClientIP(r),
		})
		if proj.SSOEnabled && ssoPortalActive && isBrowserNavigation(r) {
			loginURL := fmt.Sprintf("https://%s/login?next=%s", ssoCfg.Host, url.QueryEscape(originalURL(r, host)))
			if domain != nil && !domain.Primary { // the portal's cookie does not reach this domain
				var err error
				if loginURL, err = handoffURL(w, r, ssoCfg.Host, host); err != nil {
					refuse(w, r, http.StatusInternalServerError, "Verification backend error.", "Sign-in does not work right now", "Try again in a minute.")
					return
				}
			}
			http.Redirect(w, r, loginURL, http.StatusFound)
			return
		}
		if basicFallback {
			w.Header().Add("WWW-Authenticate", `Basic realm="Aegis", charset="UTF-8"`)
		}
		if proj.TokenEnabled {
			w.Header().Add("WWW-Authenticate", `Bearer realm="Aegis"`)
		}
		refuse(w, r, http.StatusUnauthorized, "Authentication required.", "You are not signed in", signInHelp(r, proj))
		return
	}

	// Authorization: strict groups-only policy (no groups => no access).
	if authedUser == nil {
		v.logEvent(logging.Event{
			Level:     "warn",
			Component: "auth",
			Event:     "verify.deny",
			Actor:     refusedUser.Username,
			Host:      host,
			Method:    refusedMethod,
			IP:        ClientIP(r),
			Detail:    "insufficient group permissions",
		})
		if refusedMethod == "sso" && isPageLoad(r) {
			next := originalURL(r, host)
			if domain != nil && !domain.Primary { // for whoever signs in there next
				var err error
				if next, err = handoffURL(w, r, ssoCfg.Host, host); err != nil {
					refuse(w, r, http.StatusInternalServerError, "Verification backend error.", "Sign-in does not work right now", "Try again in a minute.")
					return
				}
			}
			http.Redirect(w, r, fmt.Sprintf("https://%s/denied?next=%s", ssoCfg.Host, url.QueryEscape(next)), http.StatusFound)
			return
		}
		text := []string{"You are signed in as " + refusedUser.Username + ". Ask " + personInCharge + " to let you in."}
		switch {
		case refusedMethod == "basic":
			text = append(text, "To sign in with another name, close all windows of this browser first.")
		case ssoPortalActive:
			text = append(text, "To use another name, sign in at https://"+ssoCfg.Host+" first, then open this site again.")
		}
		refuse(w, r, http.StatusForbidden, "Insufficient permissions.", "You have no access to this site", text...)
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
	cfg, err := v.getSSOConfig(r.Context())
	if err != nil {
		w.WriteHeader(http.StatusOK)
		return
	}
	for _, value := range SessionCookies(r, cfg, cfg.Host) {
		if u := v.verifySession(r.Context(), value, "", v.now()); u != nil && u.Enabled {
			w.Header().Set(store.HeaderUser, u.Username)
			w.Header().Set(store.HeaderGroups, strings.Join(u.Groups, ","))
			w.Header().Set(store.HeaderAuthMethod, "sso")
			break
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

// getDomains returns none on an error: then no other name counts as related.
func (v *Verifier) getDomains(ctx context.Context) []store.Domain {
	v.mu.RLock()
	gen, cached := v.cacheGen, v.domains
	v.mu.RUnlock()
	if cached != nil {
		return cached
	}
	domains, err := v.store.ListDomains(ctx)
	if err != nil {
		return nil
	}
	v.mu.Lock()
	if v.cacheGen == gen {
		v.domains = domains
	}
	v.mu.Unlock()
	return domains
}

// handoffURL is where the portal hands its session on to host, which is on
// another domain.
func handoffURL(w http.ResponseWriter, r *http.Request, portal, host string) (string, error) {
	state, err := handoffState(w, r)
	if err != nil {
		return "", err
	}
	return "https://" + portal + "/_auth/handoff?" + url.Values{"to": {originalURL(r, host)}, "state": {state}}.Encode(), nil
}

// handoffState marks this browser. Tabs that sign in at the same time share
// the mark.
func handoffState(w http.ResponseWriter, r *http.Request) (string, error) {
	var state string
	if c, err := r.Cookie(HandoffCookie); err == nil && len(c.Value) == 43 {
		state = c.Value
	} else if state, _, err = GenerateSessionToken(); err != nil {
		return "", err
	}
	http.SetCookie(w, &http.Cookie{Name: HandoffCookie, Value: state, Path: "/", MaxAge: 900, HttpOnly: true, Secure: true, SameSite: http.SameSiteLaxMode})
	return state, nil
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
		if cached == nil || !cached.Enabled || cached.MTLS == nil || now.Before(cached.MTLS.NotBefore) || !now.Before(cached.MTLS.NotAfter) {
			return nil
		}
		v.touchThrottled(fmt.Sprintf("mtls:%d", cached.ID), now, func() {
			v.store.TouchUserMTLS(ctx, cached.ID, now)
		})
		return cached
	}

	u, m, err := v.store.FindUserByMTLSFingerprint(ctx, fingerprint)
	if err != nil || u == nil || !u.Enabled || m == nil || now.Before(m.NotBefore) || !now.Before(m.NotAfter) {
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

// sessionHost is what a session has to be for at host: "" for the portal's.
func sessionHost(cfg store.SSOConfig, host string) string {
	if OnPortalDomain(cfg, host) {
		return ""
	}
	return host
}

// verifySession takes a session that is for host, or with "" the portal's.
func (v *Verifier) verifySession(ctx context.Context, rawCookie, host string, now time.Time) *store.User {
	if rawCookie == "" || len(rawCookie) > 256 {
		return nil
	}
	hashHex := HashToken(rawCookie)

	v.mu.RLock()
	gen := v.cacheGen
	cached, ok := v.sessCache[hashHex]
	v.mu.RUnlock()
	if ok {
		if cached == nil || cached.host != host || cached.user == nil || !cached.user.Enabled || cached.user.SSO == nil || !cached.expiresAt.After(now) {
			return nil
		}
		v.touchThrottled(fmt.Sprintf("sess:%d", cached.sessionID), now, func() {
			v.store.TouchSSOSession(ctx, cached.sessionID, now)
		})
		return cached.user
	}

	u, sess, err := v.store.FindUserBySessionHash(ctx, hashHex, now)
	if err != nil || u == nil || !u.Enabled || u.SSO == nil || sess == nil || sess.Host != host {
		return nil
	}
	v.mu.Lock()
	if v.cacheGen == gen && len(v.sessCache) < 4096 {
		v.sessCache[hashHex] = &cachedSession{user: u, sessionID: sess.ID, host: sess.Host, expiresAt: sess.ExpiresAt}
	}
	v.mu.Unlock()
	v.touchThrottled(fmt.Sprintf("sess:%d", sess.ID), now, func() {
		v.store.TouchSSOSession(ctx, sess.ID, now)
	})
	return u
}

// verifyBasicSSO checks a password from the browser's prompt, the way to sign
// in when no SSO portal is configured.
func (v *Verifier) verifyBasicSSO(ctx context.Context, name, password, host, clientIP string, now time.Time) PasswordResult {
	res := v.passwords.Check(ctx, name, password, clientIP, func(res PasswordResult) {
		ev := logging.Event{Level: "warn", Component: "auth", Actor: res.Actor, Host: host, Method: "basic", IP: clientIP, Detail: res.Detail}
		switch res.Status {
		case PasswordOK:
			ev.Level, ev.Event = "info", "verify.basic.ok"
		case PasswordLimited:
			ev.Event = "verify.basic.ratelimited"
		default:
			ev.Event = "verify.basic.fail"
		}
		v.logEvent(ev)
	})
	if res.Status == PasswordOK {
		v.touchThrottled(fmt.Sprintf("sso-basic:%d", res.User.ID), now, func() {
			v.store.TouchUserSSO(ctx, res.User.ID, now)
		})
	}
	return res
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

// ClientIP is the visitor's address as Caddy passes it on.
func ClientIP(r *http.Request) string {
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
	text := string(decoded)
	if !utf8.ValidString(text) {
		// WebKit sends Latin-1, whatever charset the challenge asks for.
		runes := make([]rune, len(decoded))
		for i, b := range decoded {
			runes[i] = rune(b)
		}
		text = string(runes)
	}
	user, pass, found := strings.Cut(text, ":")
	if !found {
		return "", "", false
	}
	return user, pass, true
}

// extractTokenCandidates pulls token candidates from Aegis-Token, Authorization: Bearer,
// or HTTP Basic Auth carrying a token (never checking human SSO passwords).
// Basic is left out when withBasic is false: a browser may have remembered it.
func extractTokenCandidates(r *http.Request, withBasic bool) []string {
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
		if !withBasic {
			break
		}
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

// isCrossSiteChange reports whether another site made a browser send this
// request, and it can change something: any method but GET and HEAD, or a
// WebSocket. Links from other sites stay fine, and so do command line tools,
// which send neither header.
func isCrossSiteChange(r *http.Request, host, cookieDomain string) bool {
	method := r.Header.Get("X-Forwarded-Method")
	webSocket := r.Header.Get("Upgrade") != "" || r.Header.Get("Sec-WebSocket-Version") != ""
	if (method == http.MethodGet || method == http.MethodHead) && !webSocket {
		return false
	}
	if site := strings.TrimSpace(r.Header.Get("Sec-Fetch-Site")); site != "" {
		return strings.EqualFold(site, "cross-site")
	}
	origin := strings.TrimSpace(r.Header.Get("Origin"))
	if origin == "" {
		return false
	}
	u, err := url.Parse(origin)
	if err != nil || u.Scheme != "https" {
		return true
	}
	domain := strings.ToLower(strings.TrimPrefix(cookieDomain, "."))
	inDomain := func(h string) bool {
		return domain != "" && (h == domain || strings.HasSuffix(h, "."+domain))
	}
	from := normalizeHost(u.Host)
	return from != host && !(inDomain(from) && inDomain(host))
}

// originalURL is the address the visitor asked for.
func originalURL(r *http.Request, host string) string {
	uri := r.Header.Get("X-Forwarded-Uri")
	if !strings.HasPrefix(uri, "/") {
		uri = "/"
	}
	proto := strings.ToLower(strings.TrimSpace(r.Header.Get("X-Forwarded-Proto")))
	if proto != "http" && proto != "https" {
		proto = "https"
	}
	return fmt.Sprintf("%s://%s%s", proto, host, uri)
}

// signInHelp says what a visitor who is not signed in can do.
func signInHelp(r *http.Request, p *store.Project) string {
	switch {
	case p.SSOEnabled:
		return "Reload the page, then enter your name and password."
	case p.MTLSEnabled && r.Header.Get("X-Aegis-Client-Fingerprint") != "":
		return "The certificate your browser sent is not accepted. It may have expired or been withdrawn. Ask " + personInCharge + " for a new one."
	case p.MTLSEnabled:
		return "This site needs a certificate in your browser. Ask " + personInCharge + " for one. If you have one, close all windows of this browser, open the site again and pick it."
	default:
		return "This site is for programs that send an access token. Ask " + personInCharge + " if you need one."
	}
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
