package sso

import (
	"encoding/json"
	"errors"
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
	passwords      *auth.PasswordChecker
	nowFunc        func() time.Time
	handoffs       handoffs
}

func (h *Handler) SetLogger(l *logging.Logger) {
	h.logger = l
}

func (h *Handler) logEvent(ev logging.Event) {
	if h.logger != nil {
		h.logger.Write(ev)
	}
}

// NewHandler takes the verifier's password checker: both ways to sign in share
// the limits.
func NewHandler(st *store.Store, internalSecret string, passwords *auth.PasswordChecker) *Handler {
	return &Handler{
		store:          st,
		internalSecret: internalSecret,
		passwords:      passwords,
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
	if strings.TrimSpace(body.Username) == "" || body.Password == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"detail": "Username and password are required."})
		return
	}

	clientIP := auth.ClientIP(r)
	res := h.passwords.Check(ctx, body.Username, body.Password, clientIP, func(res auth.PasswordResult) {
		ev := logging.Event{Level: "warn", Component: "sso", Actor: res.Actor, Host: cfg.Host, IP: clientIP, Detail: res.Detail}
		switch res.Status {
		case auth.PasswordOK:
			return // logged below, once the session exists
		case auth.PasswordLimited:
			ev.Event = "sso.login.ratelimited"
		default:
			ev.Event, ev.Method = "sso.login.fail", "sso"
		}
		h.logEvent(ev)
	})
	switch res.Status {
	case auth.PasswordOK:
	case auth.PasswordLimited:
		writeRateLimited(w, res.Wait)
		return
	case auth.PasswordBusy:
		w.Header().Set("Retry-After", "2")
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"detail": "Authentication service is busy. Please try again."})
		return
	default:
		writeJSON(w, http.StatusUnauthorized, map[string]string{"detail": "Invalid username or password."})
		return
	}
	user, now := res.User, h.now()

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
	// What this browser had before ends, also on other domains: otherwise sites
	// there would still know the former person.
	err = h.store.StartSSOSession(ctx, user.ID, user.SSO.PasswordHash, sessionHash, ua, clientIP, now.Add(ttl),
		hashes(auth.AllSessionCookies(r, cfg, cfg.Host)))
	if errors.Is(err, store.ErrNotFound) { // changed since the password was checked
		writeJSON(w, http.StatusUnauthorized, map[string]string{"detail": "Invalid username or password."})
		return
	}
	if err != nil {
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
	sessions := auth.AllSessionCookies(r, cfg, expectedHost)
	elsewhere := !auth.OnPortalDomain(cfg, expectedHost)
	if elsewhere { // version 2.3.0 used the portal's name here too
		sessions = append(sessions, auth.AllSessionCookies(r, cfg, cfg.Host)...)
	}
	who := ""
	for _, hash := range hashes(sessions) {
		if u, _, err := h.store.FindUserBySessionHash(ctx, hash, time.Now()); err == nil && u != nil {
			who = u.Username
			break
		}
	}
	if err := h.store.DeleteSSOSessionsByHash(ctx, hashes(sessions)); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"detail": "Could not revoke session."})
		return
	}
	if len(sessions) > 0 {
		h.logEvent(logging.Event{Level: "info", Component: "sso", Event: "sso.logout", Actor: who, Host: expectedHost, Method: "sso", IP: auth.ClientIP(r)})
	}

	end := func(name, domain string) {
		http.SetCookie(w, &http.Cookie{
			Name:     name,
			Value:    "",
			Path:     "/",
			Domain:   domain,
			MaxAge:   -1,
			HttpOnly: true,
			Secure:   true,
			SameSite: http.SameSiteLaxMode,
		})
	}
	if elsewhere {
		end(auth.HostSessionCookieName, "") // see handoff.go
		end(auth.SessionCookieName, "")
	} else {
		end(auth.SessionCookieName, cfg.CookieDomain)
	}
	w.WriteHeader(http.StatusNoContent)
}

func hashes(values []string) []string {
	out := make([]string, len(values))
	for i, v := range values {
		out[i] = auth.HashToken(v)
	}
	return out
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
		"detail": auth.WaitText(wait),
	})
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
