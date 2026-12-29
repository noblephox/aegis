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

func TestSafeReturnURL(t *testing.T) {
	cases := []struct {
		raw      string
		wantURL  string
		wantHost string
	}{
		{"https://grafana.example.com/d/1?x=2", "https://grafana.example.com/d/1?x=2", "grafana.example.com"},
		{"https://evil.com/steal", "/", ""},
		{"http://grafana.example.com/", "/", ""},
		{"https://auth.example.com/login", "/", ""},
		{"//evil.com/foo", "/", ""},
		{"/dashboard", "/dashboard", ""},
		{"/login?next=/", "/", ""},
	}
	for _, tc := range cases {
		gotURL, gotHost := SafeReturnURL(tc.raw, ".example.com", "auth.example.com")
		if gotURL != tc.wantURL || gotHost != tc.wantHost {
			t.Errorf("SafeReturnURL(%q) = (%q, %q), want (%q, %q)", tc.raw, gotURL, gotHost, tc.wantURL, tc.wantHost)
		}
	}
}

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
	h := NewHandler(st, secret)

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
