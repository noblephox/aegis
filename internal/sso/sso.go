package sso

import (
	"encoding/json"
	"fmt"
	"io"
	"math"
	"mime"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/noblephox/aegis/internal/auth"
	"github.com/noblephox/aegis/internal/logging"
	"github.com/noblephox/aegis/internal/store"
)

// Handler serves the SSO login API, `/_auth/login` + `/_auth/logout` (the
// Ashy auth contract). The login page itself is the separate aegis-sso app.
type Handler struct {
	store          *store.Store
	internalSecret string
	logger         *logging.Logger
	ipLimiter      *auth.FailureLimiter
	userLimiter    *auth.FailureLimiter
	verifySem      chan struct{}
	nowFunc        func() time.Time
}

func (h *Handler) SetLogger(l *logging.Logger) {
	h.logger = l
}

func (h *Handler) logEvent(ev logging.Event) {
	if h.logger != nil {
		h.logger.Write(ev)
	}
}

func NewHandler(st *store.Store, internalSecret string) *Handler {
	return &Handler{
		store:          st,
		internalSecret: internalSecret,
		ipLimiter:      auth.NewFailureLimiter(15, 5*time.Minute),
		userLimiter:    auth.NewFailureLimiter(8, 5*time.Minute),
		verifySem:      make(chan struct{}, 4),
		nowFunc:        func() time.Time { return time.Now().UTC() },
	}
}

func (h *Handler) now() time.Time {
	return h.nowFunc().UTC()
}

// HandleLogin serves POST /_auth/login per the Ashy v3.1 auth contract.
func (h *Handler) HandleLogin(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json; charset=utf-8")

	if !auth.ConstantTimeEqual(r.Header.Get("X-Aegis-Internal-Secret"), h.internalSecret) {
		writeJSON(w, http.StatusForbidden, map[string]string{"detail": "Forbidden."})
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"detail": "Method not allowed."})
		return
	}

	ctx := r.Context()
	cfg, err := h.store.GetSSOConfig(ctx)
	if err != nil || !cfg.Enabled {
		writeJSON(w, http.StatusNotFound, map[string]string{"detail": "SSO is not enabled."})
		return
	}

	if !checkSameOriginCSRF(r, cfg.Host) {
		writeJSON(w, http.StatusForbidden, map[string]string{"detail": "Cross-origin login request blocked."})
		return
	}

	if ct := strings.TrimSpace(r.Header.Get("Content-Type")); ct != "" {
		if mediaType, _, err := mime.ParseMediaType(ct); err != nil || mediaType != "application/json" {
			writeJSON(w, http.StatusUnsupportedMediaType, map[string]string{"detail": "Content-Type must be application/json."})
			return
		}
	} else {
		writeJSON(w, http.StatusUnsupportedMediaType, map[string]string{"detail": "Content-Type must be application/json."})
		return
	}

	var body struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	dec := json.NewDecoder(io.LimitReader(r.Body, 8*1024))
	if err := dec.Decode(&body); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"detail": "Invalid JSON body."})
		return
	}
	username := strings.ToLower(strings.TrimSpace(body.Username))
	password := body.Password
	if username == "" || password == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"detail": "Username and password are required."})
		return
	}

	now := h.now()
	clientIP := extractClientIP(r)
	if limited, wait := h.ipLimiter.RetryAfter(clientIP, now); limited {
		h.logEvent(logging.Event{Level: "warn", Component: "sso", Event: "sso.login.ratelimited", Actor: username, Host: cfg.Host, IP: clientIP, Detail: "ip rate limit"})
		writeRateLimited(w, wait)
		return
	}
	if limited, wait := h.userLimiter.RetryAfter(username, now); limited {
		h.logEvent(logging.Event{Level: "warn", Component: "sso", Event: "sso.login.ratelimited", Actor: username, Host: cfg.Host, IP: clientIP, Detail: "user rate limit"})
		writeRateLimited(w, wait)
		return
	}

	// Cap concurrent Argon2id verifications (64 MiB each) so a request flood
	// cannot OOM-kill the daemon or bypass rate limits with parallel bursts.
	if h.verifySem != nil {
		waitTimer := time.NewTimer(2 * time.Second)
		select {
		case h.verifySem <- struct{}{}:
			waitTimer.Stop()
			defer func() { <-h.verifySem }()
		case <-ctx.Done():
			waitTimer.Stop()
			return
		case <-waitTimer.C:
			w.Header().Set("Retry-After", "2")
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"detail": "Authentication service is busy. Please try again."})
			return
		}
		// Re-check rate limits after waiting for a slot so concurrent bursts
		// are rejected once earlier attempts record failures.
		now = h.now()
		if limited, wait := h.ipLimiter.RetryAfter(clientIP, now); limited {
			h.logEvent(logging.Event{Level: "warn", Component: "sso", Event: "sso.login.ratelimited", Actor: username, Host: cfg.Host, IP: clientIP, Detail: "ip rate limit"})
			writeRateLimited(w, wait)
			return
		}
		if limited, wait := h.userLimiter.RetryAfter(username, now); limited {
			h.logEvent(logging.Event{Level: "warn", Component: "sso", Event: "sso.login.ratelimited", Actor: username, Host: cfg.Host, IP: clientIP, Detail: "user rate limit"})
			writeRateLimited(w, wait)
			return
		}
	}

	user, err := h.store.GetUserByUsername(ctx, username)
	hashToCheck := auth.DummyHash
	canLogin := false
	if err == nil && user != nil && user.Enabled && user.SSO != nil && user.SSO.PasswordHash != "" {
		hashToCheck = user.SSO.PasswordHash
		canLogin = true
	}

	ok := auth.VerifyPassword(password, hashToCheck)
	if !canLogin || !ok {
		h.ipLimiter.RecordFailure(clientIP, now)
		h.userLimiter.RecordFailure(username, now)
		h.logEvent(logging.Event{Level: "warn", Component: "sso", Event: "sso.login.fail", Actor: username, Host: cfg.Host, Method: "sso", IP: clientIP, Detail: "invalid credentials"})
		writeJSON(w, http.StatusUnauthorized, map[string]string{"detail": "Invalid username or password."})
		return
	}

	h.userLimiter.Reset(username)

	rawSession, sessionHash, err := auth.GenerateSessionToken()
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"detail": "Could not create session."})
		return
	}
	ttl := time.Duration(cfg.SessionTTLSec) * time.Second
	if ttl < 5*time.Minute {
		ttl = time.Duration(store.DefaultSSOSessionTTL) * time.Second
	}
	ua := r.UserAgent()
	if len(ua) > 200 {
		ua = ua[:200]
	}
	if _, err := h.store.CreateSSOSession(ctx, user.ID, sessionHash, ua, clientIP, now.Add(ttl)); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"detail": "Could not store session."})
		return
	}
	h.store.TouchUserSSO(ctx, user.ID, now)
	h.logEvent(logging.Event{Level: "info", Component: "sso", Event: "sso.login.ok", Actor: user.Username, Host: cfg.Host, Method: "sso", IP: clientIP})

	http.SetCookie(w, &http.Cookie{
		Name:     auth.SessionCookieName,
		Value:    rawSession,
		Path:     "/",
		Domain:   cfg.CookieDomain,
		MaxAge:   int(ttl.Seconds()),
		HttpOnly: true,
		Secure:   true,
		SameSite: http.SameSiteLaxMode,
	})
	writeJSON(w, http.StatusOK, map[string]string{"username": user.Username})
}

// HandleLogout serves POST /_auth/logout on both auth.<domain> and every project with SSO.
func (h *Handler) HandleLogout(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !auth.ConstantTimeEqual(r.Header.Get("X-Aegis-Internal-Secret"), h.internalSecret) {
		writeJSON(w, http.StatusForbidden, map[string]string{"detail": "Forbidden."})
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"detail": "Method not allowed."})
		return
	}

	expectedHost := normalizeHost(r.Header.Get("X-Forwarded-Host"))
	if expectedHost == "" {
		expectedHost = normalizeHost(r.Host)
	}
	if !checkSameOriginCSRF(r, expectedHost) {
		writeJSON(w, http.StatusForbidden, map[string]string{"detail": "Cross-origin logout request blocked."})
		return
	}

	ctx := r.Context()
	cfg, err := h.store.GetSSOConfig(ctx)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"detail": "Could not sign out."})
		return
	}
	if c, err := r.Cookie(auth.SessionCookieName); err == nil && strings.TrimSpace(c.Value) != "" {
		if err := h.store.DeleteSSOSessionByHash(ctx, auth.HashToken(c.Value)); err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"detail": "Could not revoke session."})
			return
		}
		h.logEvent(logging.Event{Level: "info", Component: "sso", Event: "sso.logout", Host: expectedHost, Method: "sso", IP: extractClientIP(r)})
	}

	http.SetCookie(w, &http.Cookie{
		Name:     auth.SessionCookieName,
		Value:    "",
		Path:     "/",
		Domain:   cfg.CookieDomain,
		MaxAge:   -1,
		HttpOnly: true,
		Secure:   true,
		SameSite: http.SameSiteLaxMode,
	})
	w.WriteHeader(http.StatusNoContent)
}

// SafeReturnURL validates `?next=` against AUTH_SCOPE (e.g. ".example.com") and rejects open redirects.
// Returns (safeURL, targetHost).
func SafeReturnURL(raw, cookieDomain, selfHost string) (string, string) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || len(trimmed) > 2048 {
		return "/", ""
	}
	for _, r := range trimmed {
		if r < 0x20 || r == 0x7f || r == '\\' {
			return "/", ""
		}
	}
	if strings.HasPrefix(trimmed, "/") {
		if strings.HasPrefix(trimmed, "//") || strings.HasPrefix(trimmed, "/login") {
			return "/", ""
		}
		return trimmed, ""
	}

	u, err := url.Parse(trimmed)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Host == "" {
		return "/", ""
	}
	host := strings.ToLower(u.Hostname())
	if host == "" || host == strings.ToLower(selfHost) {
		return "/", ""
	}
	if !hostMatchesScope(host, cookieDomain) {
		return "/", ""
	}
	return u.String(), host
}

func hostMatchesScope(host, cookieDomain string) bool {
	scope := strings.ToLower(strings.TrimSpace(cookieDomain))
	if scope == "" {
		return false
	}
	if strings.HasPrefix(scope, ".") {
		bare := strings.TrimPrefix(scope, ".")
		return host == bare || strings.HasSuffix(host, scope)
	}
	return host == scope
}

func checkSameOriginCSRF(r *http.Request, expectedHost string) bool {
	sfs := strings.ToLower(strings.TrimSpace(r.Header.Get("Sec-Fetch-Site")))
	if sfs != "" {
		return sfs == "same-origin"
	}
	origin := strings.TrimSpace(r.Header.Get("Origin"))
	if origin == "" || expectedHost == "" {
		return false
	}
	u, err := url.Parse(origin)
	if err != nil || u.Scheme != "https" {
		return false
	}
	if port := u.Port(); port != "" && port != "443" {
		return false
	}
	return strings.EqualFold(u.Hostname(), expectedHost)
}

func extractClientIP(r *http.Request) string {
	if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
		parts := strings.Split(xff, ",")
		if ip := strings.TrimSpace(parts[0]); ip != "" {
			return ip
		}
	}
	if host, _, err := net.SplitHostPort(r.RemoteAddr); err == nil {
		return host
	}
	return r.RemoteAddr
}

func normalizeHost(raw string) string {
	h := strings.TrimSpace(raw)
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
	writeJSON(w, http.StatusTooManyRequests, map[string]string{
		"detail": fmt.Sprintf("Wait %d seconds before trying again.", secs),
	})
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
