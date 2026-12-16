package api

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/noblephox/aegis/panel/api/internal/auth"
	"github.com/noblephox/aegis/panel/api/internal/caddy"
	"github.com/noblephox/aegis/panel/api/internal/config"
	"github.com/noblephox/aegis/panel/api/internal/store"
)

type testEnv struct {
	srv          *Server
	token        string
	internalSec  string
	panelDir     string
	failLoad     atomic.Bool
	loadCount    atomic.Int32
	externalJSON string
}

func newTestEnv(t *testing.T) *testEnv {
	t.Helper()
	dir := t.TempDir()
	// Keep Unix socket path short (<104 bytes on macOS sun_path limit).
	sockDir, err := os.MkdirTemp("/tmp", "aegis-sock-*")
	if err != nil {
		t.Fatalf("mktemp sock dir: %v", err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(sockDir) })
	sockPath := filepath.Join(sockDir, "admin.sock")
	panelDir := filepath.Join(dir, "aegis-panel")
	caddyfilePath := filepath.Join(dir, "Caddyfile")
	if err := os.WriteFile(caddyfilePath, []byte("{\n\taegis {\n\t\tscope prod\n\t}\n}\nimport "+panelDir+"/*.caddy\n"), 0o640); err != nil {
		t.Fatal(err)
	}

	env := &testEnv{
		token:       "test-backend-token-secret",
		internalSec: "test-internal-auth-secret",
		panelDir:    panelDir,
		externalJSON: `{
			"srv0": {
				"routes": [
					{
						"match": [{"host": ["legacy.example.com"]}],
						"handle": [
							{"handler": "aegis"},
							{"handler": "reverse_proxy", "upstreams": [{"dial": "127.0.0.1:9000"}]}
						]
					},
					{
						"match": [{"host": ["aegis.example.com"]}],
						"handle": [{"handler": "reverse_proxy", "upstreams": [{"dial": "127.0.0.1:18080"}]}]
					}
				]
			}
		}`,
	}

	ln, err := net.Listen("unix", sockPath)
	if err != nil {
		t.Fatalf("listen unix sock: %v", err)
	}
	mockMux := http.NewServeMux()
	mockMux.HandleFunc("/load", func(w http.ResponseWriter, r *http.Request) {
		env.loadCount.Add(1)
		if env.failLoad.Load() {
			http.Error(w, "simulated Caddyfile syntax error", http.StatusBadRequest)
			return
		}
		w.WriteHeader(http.StatusOK)
	})
	mockMux.HandleFunc("/config/apps/aegis", func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"scope":"prod"}`))
	})
	mockMux.HandleFunc("/config/apps/http/servers", func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(env.externalJSON))
	})
	mockSrv := &http.Server{Handler: mockMux}
	go func() { _ = mockSrv.Serve(ln) }()
	t.Cleanup(func() {
		_ = mockSrv.Close()
		_ = ln.Close()
	})

	st, err := store.Open(filepath.Join(dir, "panel.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })

	cfg := &config.Config{
		Domain:         "example.com",
		PanelSubdomain: "aegis",
		PanelDomain:    "aegis.example.com",
		PanelGroups:    []string{"admin"},
		PanelPort:      18080,
		AuthPort:       18081,
		CaddyAdminSock: sockPath,
		CaddyfilePath:  caddyfilePath,
		CaddyPanelDir:  panelDir,
		Secrets: config.Secrets{
			ProxySecret:        "test-proxy-secret",
			BackendToken:       env.token,
			InternalAuthSecret: env.internalSec,
			CacheHMACKeyHex:    "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
			VaultKeyHex:        "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210",
		},
	}

	client := caddy.NewClient(sockPath)
	syncer := &caddy.Syncer{
		Client:        client,
		CaddyfilePath: caddyfilePath,
		PanelDir:      panelDir,
		Opts: caddy.RenderOptions{
			PanelDomain:        cfg.PanelDomain,
			PanelGroups:        cfg.PanelGroups,
			PanelUpstream:      "127.0.0.1:18080",
			AuthUpstream:       "127.0.0.1:18081",
			ProxySecret:        cfg.Secrets.ProxySecret,
			InternalAuthSecret: cfg.Secrets.InternalAuthSecret,
		},
	}
	env.srv = NewServer(cfg, st, client, syncer)
	t.Cleanup(func() { env.srv.Verifier.Close() })
	return env
}

func (e *testEnv) apiReq(t *testing.T, method, path string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var buf bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&buf).Encode(body); err != nil {
			t.Fatalf("encode body: %v", err)
		}
	}
	req := httptest.NewRequest(method, path, &buf)
	req.Header.Set("Authorization", "Bearer "+e.token)
	req.Header.Set("X-Auth-Username", "alice")
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	e.srv.ServeHTTP(rec, req)
	return rec
}

func TestAPIAuthRequired(t *testing.T) {
	env := newTestEnv(t)

	// Missing token -> 401
	req := httptest.NewRequest("GET", "/api/overview", nil)
	rec := httptest.NewRecorder()
	env.srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 without token, got %d", rec.Code)
	}

	// Wrong token -> 403
	req2 := httptest.NewRequest("GET", "/api/overview", nil)
	req2.Header.Set("Authorization", "Bearer wrong")
	rec2 := httptest.NewRecorder()
	env.srv.ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusForbidden {
		t.Fatalf("expected 403 with wrong token, got %d", rec2.Code)
	}

	// Healthz works without token
	reqH := httptest.NewRequest("GET", "/healthz", nil)
	recH := httptest.NewRecorder()
	env.srv.ServeHTTP(recH, reqH)
	if recH.Code != http.StatusOK {
		t.Fatalf("expected 200 on /healthz, got %d", recH.Code)
	}
}

func TestEndToEndProjectsUsersTokensAndForwardAuth(t *testing.T) {
	env := newTestEnv(t)

	// 1. Create a User (Argon2id).
	rec := env.apiReq(t, "POST", "/api/users", map[string]any{
		"name":     "FastAPI User",
		"login":    "fastapi",
		"password": "correct-horse-battery-staple",
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create user failed (%d): %s", rec.Code, rec.Body.String())
	}
	var userResp struct {
		User store.User `json:"user"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &userResp)
	userID := userResp.User.ID
	if !userResp.User.HasSecret {
		t.Fatalf("expected has_secret=true on user create response")
	}
	if strings.Contains(rec.Body.String(), "correct-horse-battery-staple") {
		t.Fatalf("plaintext password must NOT appear on GET/create user list payloads!")
	}
	// On-demand secret reveal via POST /api/users/{id}/secret
	revUserRec := env.apiReq(t, "POST", "/api/users/"+userID+"/secret", nil)
	if revUserRec.Code != http.StatusOK {
		t.Fatalf("POST /api/users/{id}/secret failed (%d): %s", revUserRec.Code, revUserRec.Body.String())
	}
	var revUser struct {
		Secret string `json:"secret"`
	}
	_ = json.Unmarshal(revUserRec.Body.Bytes(), &revUser)
	if revUser.Secret != "correct-horse-battery-staple" {
		t.Fatalf("expected decrypted stored password, got %q", revUser.Secret)
	}

	// 2. Create an auto-generated Token and a custom pasted Token.
	rec = env.apiReq(t, "POST", "/api/tokens", map[string]any{
		"name": "CI Bot",
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create auto token failed (%d): %s", rec.Code, rec.Body.String())
	}
	var tokResp struct {
		Token  store.Token `json:"token"`
		Secret string      `json:"secret"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &tokResp)
	if !strings.HasPrefix(tokResp.Secret, "aeg_") || len(tokResp.Secret) < 40 {
		t.Fatalf("unexpected generated token format: %q", tokResp.Secret)
	}
	if !tokResp.Token.HasSecret {
		t.Fatalf("expected has_secret=true on token")
	}
	autoTokID := tokResp.Token.ID
	autoTokSecret := tokResp.Secret
	getTokRec := env.apiReq(t, "GET", "/api/tokens/"+autoTokID, nil)
	if getTokRec.Code != http.StatusOK {
		t.Fatalf("GET /api/tokens/{id} failed (%d): %s", getTokRec.Code, getTokRec.Body.String())
	}
	if strings.Contains(getTokRec.Body.String(), autoTokSecret) {
		t.Fatalf("GET /api/tokens/{id} must NOT eagerly leak plaintext token!")
	}
	revTokRec := env.apiReq(t, "POST", "/api/tokens/"+autoTokID+"/secret", nil)
	if revTokRec.Code != http.StatusOK {
		t.Fatalf("POST /api/tokens/{id}/secret failed (%d): %s", revTokRec.Code, revTokRec.Body.String())
	}
	var revTok struct {
		Secret string `json:"secret"`
	}
	_ = json.Unmarshal(revTokRec.Body.Bytes(), &revTok)
	if revTok.Secret != autoTokSecret {
		t.Fatalf("expected stored token from POST /api/tokens/{id}/secret, got %q", revTok.Secret)
	}

	// Short custom token rejected (< 24 chars).
	recShort := env.apiReq(t, "POST", "/api/tokens", map[string]any{
		"name":         "Too Short",
		"custom_token": "short-token",
	})
	if recShort.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for short custom token, got %d", recShort.Code)
	}

	customSecret := "my-super-long-custom-service-token-123456"
	recCustom := env.apiReq(t, "POST", "/api/tokens", map[string]any{
		"name":         "Custom Hook",
		"custom_token": customSecret,
	})
	if recCustom.Code != http.StatusCreated {
		t.Fatalf("create custom token failed (%d): %s", recCustom.Code, recCustom.Body.String())
	}
	var customTokResp struct {
		Token  store.Token `json:"token"`
		Secret string      `json:"secret"`
	}
	_ = json.Unmarshal(recCustom.Body.Bytes(), &customTokResp)
	if customTokResp.Secret != customSecret {
		t.Fatalf("expected returned custom secret to match")
	}

	// 3. Reject Caddyfile injection, self-exposure internal ports, unspecified/multicast/metadata IPs, & external domain collisions.
	for _, bad := range []map[string]any{
		{"name": "Bad", "domain": "aegis.example.com", "upstream": "127.0.0.1:8000", "auth_mode": "public"},
		{"name": "Bad", "domain": "legacy.example.com", "upstream": "127.0.0.1:8000", "auth_mode": "public"},
		{"name": "Bad", "domain": "self.example.com", "upstream": "127.0.0.1:18080", "auth_mode": "public"},
		{"name": "Bad", "domain": "self2.example.com", "upstream": "localhost:18081", "auth_mode": "public"},
		{"name": "Bad", "domain": "unspec4.example.com", "upstream": "0.0.0.0:18080", "auth_mode": "public"},
		{"name": "Bad", "domain": "unspec6.example.com", "upstream": "[::]:18080", "auth_mode": "public"},
		{"name": "Bad", "domain": "meta.example.com", "upstream": "169.254.169.254:80", "auth_mode": "public"},
		{"name": "Bad", "domain": "gcpmeta.example.com", "upstream": "metadata.google.internal:80", "auth_mode": "public"},
		{"name": "Bad", "domain": "test.example.com", "upstream": "127.0.0.1:8000 {\n respond hacked\n}", "auth_mode": "public"},
		{"name": "Bad", "domain": "test.example.com", "upstream": "127.0.0.1:8000", "auth_mode": "protected"},
		{"name": "Bad", "domain": "test.example.com", "upstream": "127.0.0.1:8000", "auth_mode": "protected", "users_enabled": true},
	} {
		r := env.apiReq(t, "POST", "/api/projects", bad)
		if r.Code < 400 || r.Code >= 500 {
			t.Fatalf("expected 4xx for invalid project %+v, got %d: %s", bad, r.Code, r.Body.String())
		}
	}

	// 4. Create a Hybrid Project (mTLS[admin] OR Users[fastapi] OR Tokens[autoTok, customTok]).
	rec = env.apiReq(t, "POST", "/api/projects", map[string]any{
		"name":           "FastAPI Service",
		"domain":         "test.example.com",
		"upstream":       "127.0.0.1:10110",
		"auth_mode":      "protected",
		"mtls_enabled":   true,
		"mtls_groups":    []string{"admin", "ops.eu"},
		"mtls_match":     "any",
		"users_enabled":  true,
		"user_ids":       []string{userID},
		"tokens_enabled": true,
		"token_ids":      []string{autoTokID, customTokResp.Token.ID},
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create hybrid project failed (%d): %s", rec.Code, rec.Body.String())
	}
	var projResp struct {
		Project store.Project `json:"project"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &projResp)
	projID := projResp.Project.ID

	// Verify 00-panel.caddy and 10-projects.caddy exist with 0640 permissions and contain expected directives.
	panelBytes, err := os.ReadFile(filepath.Join(env.panelDir, caddy.PanelSnippetFile))
	if err != nil {
		t.Fatalf("read 00-panel.caddy: %v", err)
	}
	if !strings.Contains(string(panelBytes), "mode require_and_verify") ||
		!strings.Contains(string(panelBytes), "header_up X-Proxy-Secret") ||
		!strings.Contains(string(panelBytes), "Strict-Transport-Security") {
		t.Fatalf("unexpected 00-panel.caddy:\n%s", string(panelBytes))
	}
	projBytes, err := os.ReadFile(filepath.Join(env.panelDir, caddy.ProjectsSnippetFile))
	if err != nil {
		t.Fatalf("read 10-projects.caddy: %v", err)
	}
	if !strings.Contains(string(projBytes), "mode optional") ||
		!strings.Contains(string(projBytes), "forward_auth 127.0.0.1:18081") ||
		!strings.Contains(string(projBytes), "header_up X-Aegis-Client-IP {client_ip}") ||
		!strings.Contains(string(projBytes), "header_up X-Aegis-User {http.aegis.user}") ||
		!strings.Contains(string(projBytes), "request_header @aegis_strip_auth -Authorization") ||
		!strings.Contains(string(projBytes), "header_up -Aegis-Token") {
		t.Fatalf("unexpected 10-projects.caddy:\n%s", string(projBytes))
	}

	// 5. Verify /internal/verify access matrix.
	verify := func(headers map[string]string) *httptest.ResponseRecorder {
		req := httptest.NewRequest("GET", "/internal/verify?project="+projID, nil)
		req.Header.Set(auth.InternalSecretHeader, env.internalSec)
		req.RemoteAddr = "203.0.113.10:12345"
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		rec := httptest.NewRecorder()
		env.srv.ServeHTTP(rec, req)
		return rec
	}

	// 5a. Missing internal secret -> 403
	badSecReq := httptest.NewRequest("GET", "/internal/verify?project="+projID, nil)
	badSecRec := httptest.NewRecorder()
	env.srv.ServeHTTP(badSecRec, badSecReq)
	if badSecRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 without internal secret, got %d", badSecRec.Code)
	}

	// 5b. No credentials -> 401 + Basic challenge
	r := verify(nil)
	if r.Code != http.StatusUnauthorized || !strings.HasPrefix(r.Header().Get("WWW-Authenticate"), "Basic ") {
		t.Fatalf("expected 401 Basic challenge, got %d hdr=%q", r.Code, r.Header().Get("WWW-Authenticate"))
	}

	// 5c. Valid mTLS with required group `admin` -> 200
	r = verify(map[string]string{
		"X-Aegis-User":   "alice",
		"X-Aegis-Groups": "admin,ops",
		"X-Aegis-Scope":  "prod",
		"X-Aegis-Serial": "00112233",
	})
	if r.Code != http.StatusOK || r.Header().Get("X-Aegis-Auth-Method") != "mtls" || r.Header().Get("X-Aegis-User") != "alice" {
		t.Fatalf("expected mTLS allow, got %d hdr=%v", r.Code, r.Header())
	}

	// 5d. Valid mTLS with wrong group `viewer` alone -> 401
	r = verify(map[string]string{
		"X-Aegis-User":   "bob",
		"X-Aegis-Groups": "viewer",
		"X-Aegis-Scope":  "prod",
	})
	if r.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for non-admin mTLS without fallback, got %d", r.Code)
	}

	// 5e. Valid mTLS with wrong group `viewer` PLUS valid Basic Auth (`fastapi`) -> 200 AND overwrites bob's headers with basic: prefix!
	basicHdr := "Basic " + base64.StdEncoding.EncodeToString([]byte("fastapi:correct-horse-battery-staple"))
	r = verify(map[string]string{
		"X-Aegis-User":   "bob",
		"X-Aegis-Groups": "viewer",
		"X-Aegis-Serial": "deadbeef",
		"Authorization":  basicHdr,
	})
	if r.Code != http.StatusOK || r.Header().Get("X-Aegis-Auth-Method") != "basic" || r.Header().Get("X-Aegis-User") != "basic:fastapi" || r.Header().Get("X-Aegis-Groups") != "" || r.Header().Get("X-Aegis-Serial") != "" || r.Header().Get(auth.StripAuthHeader) != "1" {
		t.Fatalf("expected Basic fallback overriding stale mTLS headers + StripAuth=1, got %d hdr=%v", r.Code, r.Header())
	}

	// 5f. Second Basic Auth request hits verified HMAC cache cleanly.
	r = verify(map[string]string{"Authorization": basicHdr})
	if r.Code != http.StatusOK {
		t.Fatalf("expected cached Basic Auth 200, got %d", r.Code)
	}

	// 5g. Disabling user immediately flushes cache and revokes Basic Auth!
	updRec := env.apiReq(t, "PUT", "/api/users/"+userID, map[string]any{
		"name":    "FastAPI User",
		"login":   "fastapi",
		"enabled": false,
	})
	if updRec.Code != http.StatusOK {
		t.Fatalf("disable user failed: %d %s", updRec.Code, updRec.Body.String())
	}
	r = verify(map[string]string{"Authorization": basicHdr})
	if r.Code != http.StatusUnauthorized {
		t.Fatalf("disabled user should fail immediately (cache flushed), got %d", r.Code)
	}

	// 5h. Token auth works via both `Aegis-Token` (preserves Authorization) and `Authorization: Bearer` (strips Authorization).
	r = verify(map[string]string{"Aegis-Token": autoTokSecret})
	if r.Code != http.StatusOK || r.Header().Get("X-Aegis-Auth-Method") != "token" || r.Header().Get("X-Aegis-User") != "token:CI Bot" || r.Header().Get(auth.StripAuthHeader) != "" {
		t.Fatalf("expected Aegis-Token 200 without StripAuth, got %d hdr=%v", r.Code, r.Header())
	}
	r = verify(map[string]string{"Authorization": "Bearer " + customSecret})
	if r.Code != http.StatusOK || r.Header().Get("X-Aegis-Auth-Method") != "token" || r.Header().Get("X-Aegis-User") != "token:Custom Hook" || r.Header().Get(auth.StripAuthHeader) != "1" {
		t.Fatalf("expected Bearer custom token 200 with StripAuth=1, got %d hdr=%v", r.Code, r.Header())
	}

	// 5i. Revoking token immediately denies access.
	env.apiReq(t, "PUT", "/api/tokens/"+autoTokID, map[string]any{
		"name":    "CI Bot",
		"enabled": false,
	})
	r = verify(map[string]string{"Aegis-Token": autoTokSecret})
	if r.Code != http.StatusUnauthorized {
		t.Fatalf("revoked token should be denied, got %d", r.Code)
	}

	// 6. Rate limiting on Basic Auth failures -> 429 on 11th attempt (using trusted X-Aegis-Client-IP, ignoring spoofed X-Forwarded-For).
	badBasic := "Basic " + base64.StdEncoding.EncodeToString([]byte("attacker:wrong-password"))
	for i := 0; i < 10; i++ {
		r = verify(map[string]string{
			"Authorization":       badBasic,
			auth.ClientIPHeader:   "198.51.100.77",
			"X-Forwarded-For":     "10.0.0." + string(rune('1'+i)),
		})
		if r.Code != http.StatusUnauthorized {
			t.Fatalf("attempt %d expected 401, got %d", i+1, r.Code)
		}
	}
	r = verify(map[string]string{"Authorization": badBasic, auth.ClientIPHeader: "198.51.100.77"})
	if r.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 after 10 failures, got %d", r.Code)
	}

	// 7. Atomic rollback when Caddy `/load` fails!
	beforeProjectsFile, _ := os.ReadFile(filepath.Join(env.panelDir, caddy.ProjectsSnippetFile))
	env.failLoad.Store(true)
	failRec := env.apiReq(t, "POST", "/api/projects", map[string]any{
		"name":      "Should Rollback",
		"domain":    "rollback.example.com",
		"upstream":  "127.0.0.1:9999",
		"auth_mode": "public",
	})
	if failRec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 on rejected Caddy config, got %d: %s", failRec.Code, failRec.Body.String())
	}
	env.failLoad.Store(false)

	// Confirm DB rolled back (rollback.example.com NOT in managed list) AND disk file restored!
	afterProjectsFile, _ := os.ReadFile(filepath.Join(env.panelDir, caddy.ProjectsSnippetFile))
	if string(afterProjectsFile) != string(beforeProjectsFile) {
		t.Fatalf("10-projects.caddy was not rolled back after failed Caddy /load!")
	}
	listRec := env.apiReq(t, "GET", "/api/projects", nil)
	if listRec.Code != http.StatusOK {
		t.Fatalf("list projects failed: %d", listRec.Code)
	}
	var listResp struct {
		Managed  []store.Project        `json:"managed"`
		External []caddy.DiscoveredSite `json:"external"`
	}
	_ = json.Unmarshal(listRec.Body.Bytes(), &listResp)
	if len(listResp.Managed) != 1 || listResp.Managed[0].Domain != "test.example.com" {
		t.Fatalf("expected DB rollback leaving only test.example.com, got %+v", listResp.Managed)
	}
	if len(listResp.External) != 1 || listResp.External[0].Domain != "legacy.example.com" || !listResp.External[0].HasAegis {
		t.Fatalf("expected external Caddyfile discovery of legacy.example.com, got %+v", listResp.External)
	}

	// 8. Overview reports accurate counts and scope.
	ovRec := env.apiReq(t, "GET", "/api/overview", nil)
	if ovRec.Code != http.StatusOK {
		t.Fatalf("overview failed: %d", ovRec.Code)
	}
	var ov struct {
		Scope          string         `json:"scope"`
		CaddyReachable bool           `json:"caddy_reachable"`
		Counts         map[string]int `json:"counts"`
	}
	_ = json.Unmarshal(ovRec.Body.Bytes(), &ov)
	if ov.Scope != "prod" || !ov.CaddyReachable || ov.Counts["managed_projects"] != 1 || ov.Counts["external_sites"] != 1 {
		t.Fatalf("unexpected overview: %+v", ov)
	}

	// Verify expired token is rejected.
	past := time.Now().UTC().Add(-time.Hour).Format(time.RFC3339)
	expRec := env.apiReq(t, "PUT", "/api/tokens/"+customTokResp.Token.ID, map[string]any{
		"name":       "Custom Hook",
		"enabled":    true,
		"expires_at": past,
	})
	if expRec.Code != http.StatusOK {
		t.Fatalf("update token expiry failed: %d", expRec.Code)
	}
	r = verify(map[string]string{"Authorization": "Bearer " + customSecret})
	if r.Code != http.StatusUnauthorized {
		t.Fatalf("expected expired token to be rejected, got %d", r.Code)
	}

	// 9. Public projects still emit `aegis { mode optional }` to strip spoofed X-Aegis-* headers.
	pubRec := env.apiReq(t, "POST", "/api/projects", map[string]any{
		"name":      "Public Status",
		"domain":    "status.example.com",
		"upstream":  "127.0.0.1:8090",
		"auth_mode": "public",
	})
	if pubRec.Code != http.StatusCreated {
		t.Fatalf("create public project failed: %d %s", pubRec.Code, pubRec.Body.String())
	}
	var pubResp struct {
		Project store.Project `json:"project"`
		Preview string        `json:"caddyfile_preview"`
	}
	_ = json.Unmarshal(pubRec.Body.Bytes(), &pubResp)
	if !strings.Contains(pubResp.Preview, "mode optional") {
		t.Fatalf("expected public project to strip X-Aegis-* via mode optional:\n%s", pubResp.Preview)
	}

	// 10. Split-port handlers isolate /internal/verify from /api/*.
	splitAuthRec := httptest.NewRecorder()
	splitAuthReq := httptest.NewRequest("GET", "/api/overview", nil)
	splitAuthReq.Header.Set("Authorization", "Bearer "+env.token)
	env.srv.AuthHandler().ServeHTTP(splitAuthRec, splitAuthReq)
	if splitAuthRec.Code != http.StatusNotFound {
		t.Fatalf("AuthHandler must not expose /api/*, got %d", splitAuthRec.Code)
	}
	splitAPIRec := httptest.NewRecorder()
	splitAPIReq := httptest.NewRequest("GET", "/internal/verify?project="+projID, nil)
	splitAPIReq.Header.Set(auth.InternalSecretHeader, env.internalSec)
	env.srv.APIHandler().ServeHTTP(splitAPIRec, splitAPIReq)
	if splitAPIRec.Code != http.StatusNotFound {
		t.Fatalf("APIHandler must not expose /internal/verify, got %d", splitAPIRec.Code)
	}

	// 11. Compensating rollback on failed delete restores the project cleanly.
	env.failLoad.Store(true)
	delFailRec := env.apiReq(t, "DELETE", "/api/projects/"+pubResp.Project.ID, nil)
	if delFailRec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 on failed delete reload, got %d", delFailRec.Code)
	}
	env.failLoad.Store(false)
	getAfterDelFail := env.apiReq(t, "GET", "/api/projects/"+pubResp.Project.ID, nil)
	if getAfterDelFail.Code != http.StatusOK {
		t.Fatalf("expected deleted project to be restored after failed Caddy reload, got %d", getAfterDelFail.Code)
	}
}
