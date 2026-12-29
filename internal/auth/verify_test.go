package auth

import (
	"context"
	"encoding/base64"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/noblephox/aegis/internal/store"
)

func TestVerifyAllModesGroupsSudoAndInstantRevocation(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(filepath.Join(t.TempDir(), "aegis.db"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer st.Close()

	_ = st.SetSetting(ctx, store.SettingDomain, "example.com")
	_ = st.SetSSOConfig(ctx, store.SSOConfig{Enabled: true, Host: "auth.example.com", SessionTTLSec: 3600})

	const secret = "internal-test-secret"
	v := NewVerifier(st, secret)
	now := time.Now().UTC()

	caKey, err := st.InsertCAKey(ctx, store.CARoleActive, "CERT", "/tmp/ca.key", "cafp", "01", now.Add(-time.Hour), now.Add(time.Hour))
	if err != nil {
		t.Fatalf("InsertCAKey: %v", err)
	}

	// Create first-class groups.
	for _, g := range []string{"ops", "sudo", "billing", "dev"} {
		if _, err := st.CreateGroup(ctx, g, ""); err != nil {
			t.Fatalf("CreateGroup %s: %v", g, err)
		}
	}

	// Users: alice (ops), bob (sudo), bot (billing), emptyUser (no groups)
	alice, err := st.CreateUser(ctx, "alice", []string{"ops"}, true, "")
	if err != nil {
		t.Fatalf("CreateUser alice: %v", err)
	}
	bob, err := st.CreateUser(ctx, "bob", []string{"sudo"}, true, "")
	if err != nil {
		t.Fatalf("CreateUser bob: %v", err)
	}
	bot, err := st.CreateUser(ctx, "bot", []string{"billing"}, true, "")
	if err != nil {
		t.Fatalf("CreateUser bot: %v", err)
	}
	emptyUser, err := st.CreateUser(ctx, "empty", nil, true, "")
	if err != nil {
		t.Fatalf("CreateUser empty: %v", err)
	}

	_ = st.SetUserMTLS(ctx, alice.ID, caKey.ID, "01", "fp-alice", "PEM", now.Add(-time.Hour), now.Add(time.Hour), false)
	_ = st.SetUserMTLS(ctx, bob.ID, caKey.ID, "02", "fp-bob", "PEM", now.Add(-time.Hour), now.Add(time.Hour), false)
	_ = st.SetUserMTLS(ctx, emptyUser.ID, caKey.ID, "03", "fp-empty", "PEM", now.Add(-time.Hour), now.Add(time.Hour), false)

	pwHash, _ := HashPassword("correct-horse-battery")
	_ = st.SetUserSSO(ctx, alice.ID, pwHash)
	rawSess, sessHash, _ := GenerateSessionToken()
	_, _ = st.CreateSSOSession(ctx, alice.ID, sessHash, "UA", "127.0.0.1", now.Add(time.Hour))

	rawTok, prefix, tokHash, _ := GenerateToken()
	_ = st.SetUserToken(ctx, bot.ID, prefix, tokHash, nil, false)

	// Project 1: ops-only hybrid mTLS + SSO
	_, err = st.CreateProject(ctx, store.ProjectInput{
		Name: "Grafana", Domains: []string{"grafana.example.com"}, Upstream: "127.0.0.1:3000",
		Enabled: true, AuthMode: store.AuthModeProtected,
		MTLSEnabled: true, SSOEnabled: true,
		Groups: []string{"ops"}, GroupsMatch: store.MatchAny,
	})
	if err != nil {
		t.Fatalf("CreateProject grafana: %v", err)
	}

	// Project 2: billing token-only
	_, err = st.CreateProject(ctx, store.ProjectInput{
		Name: "Billing API", Domains: []string{"billing.example.com"}, Upstream: "127.0.0.1:4000",
		Enabled: true, AuthMode: store.AuthModeProtected,
		TokenEnabled: true, Groups: []string{"billing"}, GroupsMatch: store.MatchAny,
	})
	if err != nil {
		t.Fatalf("CreateProject billing: %v", err)
	}

	doVerify := func(host, uri, accept string, mutate func(*http.Request)) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, "/internal/verify", nil)
		req.Header.Set("X-Aegis-Internal-Secret", secret)
		req.Header.Set("X-Forwarded-Host", host)
		req.Header.Set("X-Forwarded-Uri", uri)
		req.Header.Set("X-Forwarded-Proto", "https")
		if accept != "" {
			req.Header.Set("Accept", accept)
		}
		if mutate != nil {
			mutate(req)
		}
		rec := httptest.NewRecorder()
		v.HandleVerify(rec, req)
		return rec
	}

	// 1. Missing internal secret -> 403
	reqBad := httptest.NewRequest(http.MethodGet, "/internal/verify", nil)
	recBad := httptest.NewRecorder()
	v.HandleVerify(recBad, reqBad)
	if recBad.Code != http.StatusForbidden {
		t.Fatalf("expected 403 without internal secret, got %d", recBad.Code)
	}

	// 2. Unauthenticated browser on SSO project -> 302 to auth.example.com/login
	rec := doVerify("grafana.example.com", "/dash?x=1", "text/html", nil)
	if rec.Code != http.StatusFound || !strings.HasPrefix(rec.Header().Get("Location"), "https://auth.example.com/login?next=") {
		t.Fatalf("expected 302 to SSO login, got %d %q", rec.Code, rec.Header().Get("Location"))
	}

	// 3. Unauthenticated API call on SSO project -> 401 JSON (never 302)
	rec = doVerify("grafana.example.com", "/api/dash", "text/html", nil)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 on /api/*, got %d", rec.Code)
	}

	// 4. Alice via mTLS on grafana -> 200 + identity headers
	rec = doVerify("grafana.example.com", "/", "text/html", func(r *http.Request) {
		r.Header.Set("X-Aegis-Client-Fingerprint", "fp-alice")
	})
	if rec.Code != http.StatusOK || rec.Header().Get("X-Forwarded-User") != "alice" || rec.Header().Get("X-Forwarded-Groups") == "" || rec.Header().Get("X-Auth-Method") != "mtls" {
		t.Fatalf("unexpected mTLS response: %d %+v", rec.Code, rec.Header())
	}

	// 5. Bob (`sudo` only) via mTLS on ops-only grafana -> 403 (strict group check, no magic bypass)
	rec = doVerify("grafana.example.com", "/", "text/html", func(r *http.Request) {
		r.Header.Set("X-Aegis-Client-Fingerprint", "fp-bob")
	})
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for bob (not in ops), got %d", rec.Code)
	}

	// 5b. User with zero groups cannot access any protected project -> 403
	rec = doVerify("grafana.example.com", "/", "text/html", func(r *http.Request) {
		r.Header.Set("X-Aegis-Client-Fingerprint", "fp-empty")
	})
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for zero-group user, got %d", rec.Code)
	}

	// 6. Instant revocation: remove alice's mTLS cert -> next request fails immediately (cache flushed)
	if err := st.DeleteUserMTLS(ctx, alice.ID); err != nil {
		t.Fatalf("DeleteUserMTLS: %v", err)
	}
	rec = doVerify("grafana.example.com", "/api/x", "application/json", func(r *http.Request) {
		r.Header.Set("X-Aegis-Client-Fingerprint", "fp-alice")
	})
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected immediate 401 after mTLS revoke, got %d", rec.Code)
	}

	// 7. Alice via SSO cookie -> 200
	rec = doVerify("grafana.example.com", "/", "text/html", func(r *http.Request) {
		r.AddCookie(&http.Cookie{Name: SessionCookieName, Value: rawSess})
	})
	if rec.Code != http.StatusOK || rec.Header().Get("X-Auth-Method") != "sso" {
		t.Fatalf("expected 200 via SSO cookie, got %d %+v", rec.Code, rec.Header())
	}

	// 8. Live group change: drop alice from ops -> refused immediately
	_, _ = st.UpdateUser(ctx, "alice", []string{"dev"}, true, "")
	rec = doVerify("grafana.example.com", "/", "text/html", func(r *http.Request) {
		r.AddCookie(&http.Cookie{Name: SessionCookieName, Value: rawSess})
	})
	if rec.Code != http.StatusFound || !strings.HasPrefix(rec.Header().Get("Location"), "https://auth.example.com/denied?next=") {
		t.Fatalf("expected 302 to /denied after removing ops group, got %d", rec.Code)
	}

	// 9. Token via Bearer, Aegis-Token, and Basic Auth carrying token -> 200
	for _, tc := range []struct {
		name string
		fn   func(*http.Request)
	}{
		{"Bearer", func(r *http.Request) { r.Header.Set("Authorization", "Bearer "+rawTok) }},
		{"Aegis-Token", func(r *http.Request) { r.Header.Set("Aegis-Token", rawTok) }},
		{"Basic-pass", func(r *http.Request) {
			r.Header.Set("Authorization", "Basic "+base64.StdEncoding.EncodeToString([]byte("x:"+rawTok)))
		}},
	} {
		rec = doVerify("billing.example.com", "/v1", "application/json", tc.fn)
		if rec.Code != http.StatusOK || rec.Header().Get("X-Forwarded-User") != "bot" || rec.Header().Get("X-Auth-Method") != "token" {
			t.Fatalf("%s failed: %d %+v", tc.name, rec.Code, rec.Header())
		}
	}

	// 10. Human SSO password is NEVER accepted over Basic Auth on non-SSO or portal-enabled projects
	rec = doVerify("billing.example.com", "/v1", "application/json", func(r *http.Request) {
		r.Header.Set("Authorization", "Basic "+base64.StdEncoding.EncodeToString([]byte("alice:correct-horse-battery")))
	})
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 when sending human SSO password over Basic Auth, got %d", rec.Code)
	}
	rec = doVerify("grafana.example.com", "/api/x", "application/json", func(r *http.Request) {
		r.Header.Set("Authorization", "Basic "+base64.StdEncoding.EncodeToString([]byte("alice:correct-horse-battery")))
	})
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for Basic SSO password when SSO portal is enabled, got %d", rec.Code)
	}
}

func TestVerifySSOBasicAuthFallback(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(filepath.Join(t.TempDir(), "aegis.db"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer st.Close()

	_ = st.SetSetting(ctx, store.SettingDomain, "example.com")
	// SSO portal is NOT enabled (default) -> SSO projects fall back to HTTP Basic Auth.

	const secret = "internal-basic-secret"
	v := NewVerifier(st, secret)
	now := time.Now().UTC()

	for _, g := range []string{"ops", "billing"} {
		if _, err := st.CreateGroup(ctx, g, ""); err != nil {
			t.Fatalf("CreateGroup %s: %v", g, err)
		}
	}
	alice, err := st.CreateUser(ctx, "alice", []string{"ops"}, true, "")
	if err != nil {
		t.Fatalf("CreateUser alice: %v", err)
	}
	bob, err := st.CreateUser(ctx, "bob", []string{"billing"}, true, "")
	if err != nil {
		t.Fatalf("CreateUser bob: %v", err)
	}

	aliceHash, _ := HashPassword("correct-horse-battery")
	_ = st.SetUserSSO(ctx, alice.ID, aliceHash)
	bobHash, _ := HashPassword("bob-secret-password")
	_ = st.SetUserSSO(ctx, bob.ID, bobHash)

	rawTok, prefix, tokHash, _ := GenerateToken()
	_ = st.SetUserToken(ctx, alice.ID, prefix, tokHash, nil, false)

	// SSO-only project (no portal configured)
	_, err = st.CreateProject(ctx, store.ProjectInput{
		Name: "Grafana", Domains: []string{"grafana.example.com"}, Upstream: "127.0.0.1:3000",
		Enabled: true, AuthMode: store.AuthModeProtected,
		SSOEnabled: true, Groups: []string{"ops"}, GroupsMatch: store.MatchAny,
	})
	if err != nil {
		t.Fatalf("CreateProject grafana: %v", err)
	}
	// Hybrid SSO + token project (no portal configured)
	_, err = st.CreateProject(ctx, store.ProjectInput{
		Name: "Hybrid", Domains: []string{"hybrid.example.com"}, Upstream: "127.0.0.1:3001",
		Enabled: true, AuthMode: store.AuthModeProtected,
		SSOEnabled: true, TokenEnabled: true, Groups: []string{"ops"}, GroupsMatch: store.MatchAny,
	})
	if err != nil {
		t.Fatalf("CreateProject hybrid: %v", err)
	}
	// Token-only project
	_, err = st.CreateProject(ctx, store.ProjectInput{
		Name: "API", Domains: []string{"api.example.com"}, Upstream: "127.0.0.1:3002",
		Enabled: true, AuthMode: store.AuthModeProtected,
		TokenEnabled: true, Groups: []string{"ops"}, GroupsMatch: store.MatchAny,
	})
	if err != nil {
		t.Fatalf("CreateProject api: %v", err)
	}

	doVerify := func(host, uri, accept string, mutate func(*http.Request)) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, "/internal/verify", nil)
		req.Header.Set("X-Aegis-Internal-Secret", secret)
		req.Header.Set("X-Forwarded-Host", host)
		req.Header.Set("X-Forwarded-Uri", uri)
		req.Header.Set("X-Forwarded-Proto", "https")
		req.Header.Set("X-Forwarded-For", "198.51.100.10")
		if accept != "" {
			req.Header.Set("Accept", accept)
		}
		if mutate != nil {
			mutate(req)
		}
		rec := httptest.NewRecorder()
		v.HandleVerify(rec, req)
		return rec
	}

	basicHeader := func(u, p string) string {
		return "Basic " + base64.StdEncoding.EncodeToString([]byte(u+":"+p))
	}

	// 1. Unauthenticated browser on SSO project without portal -> 401 + WWW-Authenticate: Basic
	rec := doVerify("grafana.example.com", "/", "text/html", nil)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 without portal, got %d", rec.Code)
	}
	if !strings.Contains(rec.Header().Get("WWW-Authenticate"), `Basic realm="Aegis"`) {
		t.Fatalf("expected Basic WWW-Authenticate challenge, got %v", rec.Header().Values("WWW-Authenticate"))
	}

	// 2. Hybrid SSO + token unauthenticated -> both Basic and Bearer challenges
	rec = doVerify("hybrid.example.com", "/", "text/html", nil)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 on hybrid, got %d", rec.Code)
	}
	wa := strings.Join(rec.Header().Values("WWW-Authenticate"), ", ")
	if !strings.Contains(wa, "Basic") || !strings.Contains(wa, "Bearer") {
		t.Fatalf("expected both Basic and Bearer challenges on hybrid, got %q", wa)
	}

	// 3. Valid Basic Auth on SSO project -> 200 + X-Auth-Method: basic
	rec = doVerify("grafana.example.com", "/", "text/html", func(r *http.Request) {
		r.Header.Set("Authorization", basicHeader("Alice", "correct-horse-battery"))
	})
	if rec.Code != http.StatusOK || rec.Header().Get("X-Forwarded-User") != "alice" || rec.Header().Get("X-Forwarded-Groups") != "ops" || rec.Header().Get("X-Auth-Method") != "basic" {
		t.Fatalf("unexpected Basic Auth response: %d %+v", rec.Code, rec.Header())
	}

	// 4. Parallel burst with same credentials uses dedup/cache cleanly under -race
	var wg sync.WaitGroup
	errs := make(chan int, 12)
	for i := 0; i < 12; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			r := doVerify("grafana.example.com", "/asset.js", "*/*", func(req *http.Request) {
				req.Header.Set("Authorization", basicHeader("alice", "correct-horse-battery"))
			})
			if r.Code != http.StatusOK || r.Header().Get("X-Auth-Method") != "basic" {
				errs <- r.Code
			}
		}()
	}
	wg.Wait()
	close(errs)
	for code := range errs {
		t.Fatalf("parallel Basic Auth request returned %d", code)
	}

	// 5. Valid credentials for user not in project group -> 403 Forbidden (not 401)
	rec = doVerify("grafana.example.com", "/", "text/html", func(r *http.Request) {
		r.Header.Set("Authorization", basicHeader("bob", "bob-secret-password"))
	})
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for bob not in ops, got %d", rec.Code)
	}

	// 6. Hybrid SSO + token project: Basic-with-token authenticates as token (not Basic SSO)
	rec = doVerify("hybrid.example.com", "/v1", "application/json", func(r *http.Request) {
		r.Header.Set("Authorization", basicHeader("x", rawTok))
	})
	if rec.Code != http.StatusOK || rec.Header().Get("X-Auth-Method") != "token" {
		t.Fatalf("expected token auth on hybrid Basic-token, got %d method=%q", rec.Code, rec.Header().Get("X-Auth-Method"))
	}

	// 7. Token-only project still rejects human SSO password over Basic Auth
	rec = doVerify("api.example.com", "/v1", "application/json", func(r *http.Request) {
		r.Header.Set("Authorization", basicHeader("alice", "correct-horse-battery"))
	})
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 on token-only project with SSO password, got %d", rec.Code)
	}

	// 8. Instant cache invalidation when password changes
	newHash, _ := HashPassword("new-horse-battery-pass")
	if err := st.SetUserSSO(ctx, alice.ID, newHash); err != nil {
		t.Fatalf("SetUserSSO: %v", err)
	}
	rec = doVerify("grafana.example.com", "/", "text/html", func(r *http.Request) {
		r.Header.Set("Authorization", basicHeader("alice", "correct-horse-battery"))
	})
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected immediate 401 after password rotation, got %d", rec.Code)
	}

	// 9. Rate limiting kicks in after repeated Basic Auth failures (8 different ones per user)
	for i := 0; i < 8; i++ {
		r := doVerify("grafana.example.com", "/", "text/html", func(req *http.Request) {
			req.Header.Set("X-Forwarded-For", "198.51.100.99")
			req.Header.Set("Authorization", basicHeader("bob", fmt.Sprint("wrong-password-", i)))
		})
		if r.Code != http.StatusUnauthorized {
			t.Fatalf("attempt %d: expected 401, got %d", i+1, r.Code)
		}
	}
	rec = doVerify("grafana.example.com", "/", "text/html", func(r *http.Request) {
		r.Header.Set("X-Forwarded-For", "198.51.100.99")
		r.Header.Set("Authorization", basicHeader("bob", "wrong-password-123"))
	})
	if rec.Code != http.StatusTooManyRequests || rec.Header().Get("Retry-After") == "" {
		t.Fatalf("expected 429 + Retry-After after 8 failures, got %d retry=%q", rec.Code, rec.Header().Get("Retry-After"))
	}

	// 10. Enabling SSO portal switches unauthenticated browser to 302 and stops accepting Basic SSO;
	// disabling it again ignores stale session cookies and restores Basic challenge.
	rawSess, sessHash, _ := GenerateSessionToken()
	_, _ = st.CreateSSOSession(ctx, alice.ID, sessHash, "UA", "127.0.0.1", now.Add(time.Hour))
	_ = st.SetSSOConfig(ctx, store.SSOConfig{Enabled: true, Host: "auth.example.com", SessionTTLSec: 3600})

	rec = doVerify("grafana.example.com", "/dash", "text/html", nil)
	if rec.Code != http.StatusFound || !strings.HasPrefix(rec.Header().Get("Location"), "https://auth.example.com/login?next=") {
		t.Fatalf("expected 302 after enabling portal, got %d %q", rec.Code, rec.Header().Get("Location"))
	}
	rec = doVerify("grafana.example.com", "/api/x", "application/json", func(r *http.Request) {
		r.Header.Set("Authorization", basicHeader("alice", "new-horse-battery-pass"))
	})
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected Basic SSO rejected while portal is enabled, got %d", rec.Code)
	}

	_ = st.SetSSOConfig(ctx, store.SSOConfig{Enabled: false, Host: "auth.example.com", SessionTTLSec: 3600})
	rec = doVerify("grafana.example.com", "/", "text/html", func(r *http.Request) {
		r.AddCookie(&http.Cookie{Name: SessionCookieName, Value: rawSess})
	})
	if rec.Code != http.StatusUnauthorized || !strings.Contains(rec.Header().Get("WWW-Authenticate"), `Basic realm="Aegis"`) {
		t.Fatalf("expected stale cookie ignored and Basic challenge after disabling portal, got %d %v", rec.Code, rec.Header().Values("WWW-Authenticate"))
	}
}
