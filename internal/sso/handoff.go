package sso

import (
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/noblephox/aegis/internal/auth"
	"github.com/noblephox/aegis/internal/logging"
	"github.com/noblephox/aegis/internal/store"
)

// A cookie works on one domain and the names below it. The portal is on the
// primary domain, so a project on another one gets its session this way:
//
//  1. The project sends the visitor to the portal's /_auth/handoff, and
//     leaves a random state in a cookie of its own (auth.HandoffCookie).
//  2. If they are signed in there, the portal's domain answers with a code
//     that works once, for that project and that state; if not, they sign in
//     first and come back to 1.
//  3. The project's /_auth/callback changes the code for a session cookie of
//     its own. The state shows that it is the same browser as in 1.
//
// The new session belongs to the one at the portal, and ends with it. It is
// good for that one site: an app can catch the code on its way to 3 (with a
// service worker), and must not get into any other site with it.

const codeLife = time.Minute

type handoffCode struct {
	session *store.SSOSession
	user    string
	host    string
	state   string
	expires time.Time
}

type handoffs struct {
	mu    sync.Mutex
	codes map[string]handoffCode // by hash
}

func (h *handoffs) put(hash string, c handoffCode, now time.Time) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.codes == nil {
		h.codes = map[string]handoffCode{}
	}
	for k, v := range h.codes {
		if !v.expires.After(now) {
			delete(h.codes, k)
		}
	}
	h.codes[hash] = c
}

func (h *handoffs) take(hash string) (handoffCode, bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	c, ok := h.codes[hash]
	delete(h.codes, hash)
	return c, ok
}

func (h *Handler) refuseHandoff(w http.ResponseWriter, status int, text string) {
	auth.WriteRefusalPage(w, status, "Sign-in did not work", text, "Open the site again.")
}

// HandleHandoff serves GET /_auth/handoff on the portal's host.
func (h *Handler) HandleHandoff(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	if r.Method != http.MethodGet || !auth.ConstantTimeEqual(r.Header.Get("X-Aegis-Internal-Secret"), h.internalSecret) {
		writeJSON(w, http.StatusForbidden, map[string]string{"detail": "Forbidden."})
		return
	}
	ctx := r.Context()
	cfg, err := h.store.GetSSOConfig(ctx)
	if err != nil || !cfg.Enabled {
		writeJSON(w, http.StatusNotFound, map[string]string{"detail": "SSO is not enabled."})
		return
	}
	to, err := url.Parse(r.URL.Query().Get("to"))
	state := r.URL.Query().Get("state")
	if err != nil || to.Scheme != "https" || to.User != nil || to.Port() != "" || state == "" || len(state) > 100 {
		h.refuseHandoff(w, http.StatusBadRequest, "This address is not complete.")
		return
	}
	// Only a project that uses SSO is an address to go back to.
	host := strings.ToLower(to.Hostname())
	if auth.OnPortalDomain(cfg, host) { // the portal's own cookie works there
		h.refuseHandoff(w, http.StatusBadRequest, "This site needs no sign-in of its own.")
		return
	}
	p, err := h.store.GetProjectByDomain(ctx, host)
	if err != nil || !p.Enabled || !p.SSOEnabled {
		h.refuseHandoff(w, http.StatusBadRequest, "There is no such site here.")
		return
	}
	var user *store.User
	var session *store.SSOSession
	for _, value := range auth.SessionCookies(r, cfg, cfg.Host) {
		if u, s, err := h.store.FindUserBySessionHash(ctx, auth.HashToken(value), h.now()); err == nil && s.Host == "" {
			user, session = u, s
			break
		}
	}
	if user == nil || !user.Enabled || user.SSO == nil {
		self := "https://" + cfg.Host + "/_auth/handoff?" + url.Values{"to": {to.String()}, "state": {state}}.Encode()
		http.Redirect(w, r, "https://"+cfg.Host+"/login?next="+url.QueryEscape(self), http.StatusFound)
		return
	}
	code, hash, err := auth.GenerateSessionToken()
	if err != nil {
		h.refuseHandoff(w, http.StatusInternalServerError, "Try again in a minute.")
		return
	}
	h.handoffs.put(hash, handoffCode{session: session, user: user.Username, host: host, state: state, expires: h.now().Add(codeLife)}, h.now())
	back := url.URL{Scheme: "https", Host: host, Path: "/_auth/callback",
		RawQuery: url.Values{"code": {code}, "state": {state}, "to": {to.RequestURI()}}.Encode()}
	http.Redirect(w, r, back.String(), http.StatusFound)
}

// HandleCallback serves GET /_auth/callback on every SSO project.
func (h *Handler) HandleCallback(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	if r.Method != http.MethodGet || !auth.ConstantTimeEqual(r.Header.Get("X-Aegis-Internal-Secret"), h.internalSecret) {
		writeJSON(w, http.StatusForbidden, map[string]string{"detail": "Forbidden."})
		return
	}
	ctx := r.Context()
	host := normalizeHost(r.Header.Get("X-Forwarded-Host"))
	q := r.URL.Query()
	c, ok := h.handoffs.take(auth.HashToken(q.Get("code")))
	mark, err := r.Cookie(auth.HandoffCookie) // it stays: other tabs may be on their way too
	if !ok || !c.expires.After(h.now()) || c.host != host || err != nil ||
		!auth.ConstantTimeEqual(mark.Value, c.state) || !auth.ConstantTimeEqual(q.Get("state"), c.state) {
		// Two tabs opened at once, or one that waited for long: begin again,
		// but only once.
		if _, err := r.Cookie(againCookie); err != nil && h.isSSOProject(r, host) {
			http.SetCookie(w, &http.Cookie{Name: againCookie, Value: "1", Path: "/_auth/callback", MaxAge: 30, HttpOnly: true, Secure: true, SameSite: http.SameSiteLaxMode})
			http.Redirect(w, r, backTo(q), http.StatusFound)
			return
		}
		h.refuseHandoff(w, http.StatusBadRequest, "This sign-in has expired, or was started in another browser.")
		return
	}
	raw, hash, err := auth.GenerateSessionToken()
	if err == nil {
		ua := r.UserAgent()
		if len(ua) > 200 {
			ua = ua[:200]
		}
		err = h.store.CreateLinkedSSOSession(ctx, c.session, host, hash, ua, auth.ClientIP(r))
	}
	if err != nil {
		h.refuseHandoff(w, http.StatusInternalServerError, "Try again in a minute.")
		return
	}
	h.logEvent(logging.Event{Level: "info", Component: "sso", Event: "sso.handoff.ok", Actor: c.user, Host: host, Method: "sso", IP: auth.ClientIP(r)})
	http.SetCookie(w, &http.Cookie{
		Name: auth.HostSessionCookieName, Value: raw, Path: "/", // no Domain: for this host alone
		MaxAge: int(c.session.ExpiresAt.Sub(h.now()).Seconds()), HttpOnly: true, Secure: true, SameSite: http.SameSiteLaxMode,
	})
	http.Redirect(w, r, backTo(q), http.StatusFound)
}

// againCookie marks a browser whose sign-in was begun again.
const againCookie = "aegis_again"

// backTo is the page of this site that the visitor wanted.
func backTo(q url.Values) string {
	to := q.Get("to")
	if !strings.HasPrefix(to, "/") || strings.HasPrefix(to, "//") ||
		strings.ContainsFunc(to, func(r rune) bool { return r < 0x20 || r == 0x7f || r == '\\' }) { // browsers drop tabs
		return "/"
	}
	return to
}

func (h *Handler) isSSOProject(r *http.Request, host string) bool {
	p, err := h.store.GetProjectByDomain(r.Context(), host)
	return err == nil && p.Enabled && p.SSOEnabled
}
