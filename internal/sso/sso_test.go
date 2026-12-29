package sso

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/noblephox/aegis/internal/auth"
	"github.com/noblephox/aegis/internal/store"
)

func TestSSOLoginPortalAndLogoutFlow(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(filepath.Join(t.TempDir(), "aegis.db"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer st.Close()

	_ = st.SetSetting(ctx, store.SettingDomain, "example.com")
	_ = st.SetSSOConfig(ctx, store.SSOConfig{Enabled: true, Host: "auth.example.com", SessionTTLSec: 3600})

	if _, err := st.CreateGroup(ctx, "ops", ""); err != nil {
		t.Fatalf("CreateGroup: %v", err)
	}
	u, err := st.CreateUser(ctx, "alice", []string{"ops"}, true, "")
	if err != nil {
		t.Fatalf("CreateUser: %v", err)
	}
	hash, _ := auth.HashPassword("super-strong-pass")
	_ = st.SetUserSSO(ctx, u.ID, hash)

	const secret = "sso-internal-secret"
	h := NewHandler(st, secret, auth.NewPasswordChecker(st))

	// 1. Anonymous visitors pass the portal's session check without identity.
	verifier := auth.NewVerifier(st, secret)
	req := httptest.NewRequest(http.MethodGet, "/internal/session", nil)
	req.Header.Set("X-Aegis-Internal-Secret", secret)
	rec := httptest.NewRecorder()
	verifier.HandleSession(rec, req)
	if rec.Code != http.StatusOK || rec.Header().Get("X-Forwarded-User") != "" {
		t.Fatalf("anonymous session check: %d user=%q", rec.Code, rec.Header().Get("X-Forwarded-User"))
	}

	// 2. POST /_auth/login without CSRF header -> 403.
	req = httptest.NewRequest(http.MethodPost, "/_auth/login", bytes.NewBufferString(`{"username":"alice","password":"super-strong-pass"}`))
	req.Header.Set("X-Aegis-Internal-Secret", secret)
	req.Header.Set("Content-Type", "application/json")
	rec = httptest.NewRecorder()
	h.HandleLogin(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 without Sec-Fetch-Site/Origin, got %d", rec.Code)
	}

	// 3. POST /_auth/login valid -> 200 + Set-Cookie Domain=.example.com.
	// It ends the session that the browser had, with the ones linked to it.
	former, linked := strings.Repeat("f", 43), strings.Repeat("l", 43)
	parent, err := st.CreateSSOSession(ctx, u.ID, auth.HashToken(former), "", "", time.Now().Add(time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	if err := st.CreateLinkedSSOSession(ctx, parent, "x.example.org", auth.HashToken(linked), "", ""); err != nil {
		t.Fatal(err)
	}
	req = httptest.NewRequest(http.MethodPost, "/_auth/login", bytes.NewBufferString(`{"username":"alice","password":"super-strong-pass"}`))
	req.Header.Set("X-Aegis-Internal-Secret", secret)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Sec-Fetch-Site", "same-origin")
	req.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: former})
	rec = httptest.NewRecorder()
	h.HandleLogin(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /_auth/login status = %d body=%s", rec.Code, rec.Body.String())
	}
	for _, old := range []string{former, linked} {
		if _, _, err := st.FindUserBySessionHash(ctx, auth.HashToken(old), time.Now()); err == nil {
			t.Fatalf("the %s session goes on", old)
		}
	}
	cookies := rec.Result().Cookies()
	if len(cookies) != 1 || cookies[0].Name != auth.SessionCookieName || cookies[0].Domain != "example.com" || !cookies[0].HttpOnly || !cookies[0].Secure {
		t.Fatalf("unexpected Set-Cookie: %+v", cookies)
	}
	sessCookie := cookies[0]

	// 4. With the session cookie, the portal's session check names the user.
	req = httptest.NewRequest(http.MethodGet, "/internal/session", nil)
	req.Header.Set("X-Aegis-Internal-Secret", secret)
	req.AddCookie(sessCookie)
	rec = httptest.NewRecorder()
	verifier.HandleSession(rec, req)
	if rec.Code != http.StatusOK || rec.Header().Get("X-Forwarded-User") != "alice" || rec.Header().Get("X-Auth-Method") != "sso" {
		t.Fatalf("signed-in session check: %d %+v", rec.Code, rec.Header())
	}
	// Without the internal secret it refuses.
	req = httptest.NewRequest(http.MethodGet, "/internal/session", nil)
	rec = httptest.NewRecorder()
	verifier.HandleSession(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("session check without secret: %d", rec.Code)
	}

	// 5. POST /_auth/logout from sibling app revokes session and clears cookie.
	req = httptest.NewRequest(http.MethodPost, "/_auth/logout", nil)
	req.Header.Set("X-Aegis-Internal-Secret", secret)
	req.Header.Set("X-Forwarded-Host", "grafana.example.com")
	req.Header.Set("Sec-Fetch-Site", "same-origin")
	req.AddCookie(sessCookie)
	rec = httptest.NewRecorder()
	h.HandleLogout(rec, req)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("POST /_auth/logout status = %d", rec.Code)
	}
	sessions, _ := st.ListUserSSOSessions(ctx, u.ID)
	if len(sessions) != 0 {
		t.Fatalf("expected 0 active sessions after logout, got %d", len(sessions))
	}

	// 6. Non-JSON Content-Type rejected with 415.
	req = httptest.NewRequest(http.MethodPost, "/_auth/login", bytes.NewBufferString(`{"username":"alice","password":"super-strong-pass"}`))
	req.Header.Set("X-Aegis-Internal-Secret", secret)
	req.Header.Set("Content-Type", "text/plain")
	req.Header.Set("Sec-Fetch-Site", "same-origin")
	rec = httptest.NewRecorder()
	h.HandleLogin(rec, req)
	if rec.Code != http.StatusUnsupportedMediaType {
		t.Fatalf("expected 415 for text/plain Content-Type, got %d", rec.Code)
	}

	// 7. Origin with non-443 port rejected with 403.
	req = httptest.NewRequest(http.MethodPost, "/_auth/login", bytes.NewBufferString(`{"username":"alice","password":"super-strong-pass"}`))
	req.Header.Set("X-Aegis-Internal-Secret", secret)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", "https://auth.example.com:8443")
	rec = httptest.NewRecorder()
	h.HandleLogin(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for non-443 Origin port, got %d", rec.Code)
	}
}

func TestLoginAndLogoutAnswers(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(filepath.Join(t.TempDir(), "aegis.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	on := store.SSOConfig{Enabled: true, Host: "auth.example.com", SessionTTLSec: 3600}
	_ = st.SetSetting(ctx, store.SettingDomain, "example.com")
	_ = st.SetSSOConfig(ctx, on)
	u, err := st.CreateUser(ctx, "alice", nil, true, "")
	if err != nil {
		t.Fatal(err)
	}
	hash, _ := auth.HashPassword("super-strong-pass")
	_ = st.SetUserSSO(ctx, u.ID, hash)
	h := NewHandler(st, "s", auth.NewPasswordChecker(st))
	send := func(handler http.HandlerFunc, body string, headers map[string]string, cookies ...*http.Cookie) *http.Response {
		r := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(body))
		r.Header.Set("X-Aegis-Internal-Secret", "s")
		r.Header.Set("X-Forwarded-Host", "auth.example.com")
		r.Header.Set("X-Forwarded-For", "192.0.2.9")
		r.Header.Set("Content-Type", "application/json")
		for k, v := range headers {
			r.Header.Set(k, v)
		}
		for _, c := range cookies {
			r.AddCookie(c)
		}
		w := httptest.NewRecorder()
		handler(w, r)
		return w.Result()
	}
	const good, wrong = `{"username":"alice","password":"super-strong-pass"}`, `{"username":"alice","password":"wrong-password"}`
	same := map[string]string{"Origin": "https://auth.example.com"}

	in := send(h.HandleLogin, good, same)
	if in.StatusCode != 200 || len(in.Cookies()) != 1 {
		t.Fatalf("with its own Origin: %d", in.StatusCode)
	}
	c := in.Cookies()[0]
	if c.SameSite != http.SameSiteLaxMode || c.Path != "/" || c.MaxAge != 3600 || !c.HttpOnly || !c.Secure {
		t.Fatalf("%+v", c)
	}
	for what, r := range map[string]*http.Response{
		"another Origin":    send(h.HandleLogin, good, map[string]string{"Origin": "https://evil.example.net"}),
		"a sibling":         send(h.HandleLogin, good, map[string]string{"Sec-Fetch-Site": "same-site"}),
		"no Origin":         send(h.HandleLogin, good, nil),
		"a wrong secret":    send(h.HandleLogin, good, map[string]string{"Origin": "https://auth.example.com", "X-Aegis-Internal-Secret": "x"}),
		"logout by another": send(h.HandleLogout, "", map[string]string{"Origin": "https://evil.example.net"}, c),
		"logout, no Origin": send(h.HandleLogout, "", nil, c),
	} {
		if r.StatusCode != 403 || len(r.Cookies()) != 0 {
			t.Errorf("%s: %d", what, r.StatusCode)
		}
	}
	if list, _ := st.ListUserSSOSessions(ctx, u.ID); len(list) != 1 {
		t.Fatalf("%d sessions, want the one from the start", len(list))
	}
	for body, want := range map[string]int{wrong: 401, `{"username":"nobody","password":"wrong-password"}`: 401, `{`: 400, `{"username":"alice"}`: 400,
		`{"username":"alice","password":"` + strings.Repeat("x", 9000) + `"}`: 400} {
		if r := send(h.HandleLogin, body, same); r.StatusCode != want || len(r.Cookies()) != 0 {
			t.Errorf("%.40s: %d, want %d", body, r.StatusCode, want)
		}
	}
	limited := false
	for i := range 12 {
		r := send(h.HandleLogin, `{"username":"alice","password":"wrong-password`+string(rune('a'+i))+`"}`, same)
		limited = limited || r.StatusCode == 429 && r.Header.Get("Retry-After") != ""
	}
	if !limited {
		t.Error("no limit on wrong passwords")
	}
	// Many cookies in front do not save the session from its sign-out.
	var many []*http.Cookie
	for range 30 {
		many = append(many, &http.Cookie{Name: auth.SessionCookieName, Value: strings.Repeat("j", 43)})
	}
	if r := send(h.HandleLogout, "", same, append(many, c)...); r.StatusCode != 204 {
		t.Fatal(r.StatusCode)
	}
	if list, _ := st.ListUserSSOSessions(ctx, u.ID); len(list) != 0 {
		t.Error("signed out, but the session goes on")
	}
	_ = st.SetSSOConfig(ctx, store.SSOConfig{Host: "auth.example.com"})
	if r := send(h.HandleLogin, good, same); r.StatusCode != 404 {
		t.Errorf("without a portal: %d", r.StatusCode)
	}
	_ = st.Close()
	if r := send(h.HandleLogout, "", same, c); r.StatusCode != 500 {
		t.Errorf("signing out without a database: %d", r.StatusCode)
	}
}

// A page that is open since version 2.3.0 has its session under the old name.
func TestSignOutOnAnotherDomain(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(filepath.Join(t.TempDir(), "aegis.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	_ = st.SetSetting(ctx, store.SettingDomain, "example.com")
	_ = st.SetSSOConfig(ctx, store.SSOConfig{Enabled: true, Host: "auth.example.com"})
	u, _ := st.CreateUser(ctx, "alice", nil, true, "")
	_ = st.SetUserSSO(ctx, u.ID, "h")
	h := NewHandler(st, "s", auth.NewPasswordChecker(st))
	for _, name := range []string{auth.HostSessionCookieName, auth.SessionCookieName} {
		parent, err := st.CreateSSOSession(ctx, u.ID, "p"+name, "", "", time.Now().Add(time.Hour))
		if err != nil {
			t.Fatal(err)
		}
		value := strings.Repeat("v", 43)
		if err := st.CreateLinkedSSOSession(ctx, parent, "wiki.example.org", auth.HashToken(value), "", ""); err != nil {
			t.Fatal(err)
		}
		r := httptest.NewRequest(http.MethodPost, "/_auth/logout", nil)
		r.Header.Set("X-Aegis-Internal-Secret", "s")
		r.Header.Set("X-Forwarded-Host", "wiki.example.org")
		r.Header.Set("Sec-Fetch-Site", "same-origin")
		r.AddCookie(&http.Cookie{Name: name, Value: value})
		w := httptest.NewRecorder()
		h.HandleLogout(w, r)
		left, _ := st.ListUserSSOSessions(ctx, u.ID)
		if w.Code != 204 || len(left) != 0 {
			t.Errorf("%s: %d, %d sessions left", name, w.Code, len(left))
		}
		for _, c := range w.Result().Cookies() {
			if c.Domain != "" || c.MaxAge >= 0 || !c.Secure || c.Path != "/" {
				t.Errorf("%+v", c)
			}
		}
	}
}
