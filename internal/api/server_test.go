package api

import (
	"bytes"
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/noblephox/aegis/internal/auth"
	"github.com/noblephox/aegis/internal/ca"
	"github.com/noblephox/aegis/internal/caddy"
	"github.com/noblephox/aegis/internal/sso"
	"github.com/noblephox/aegis/internal/store"
)

func TestUnifiedAPIUnixRootAndPanelSudoParity(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	caddyDir := filepath.Join(t.TempDir(), "aegis")

	st, err := store.Open(filepath.Join(dataDir, "aegis.db"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer st.Close()

	_ = st.SetSetting(ctx, store.SettingDomain, "example.com")
	gen, _ := ca.GenerateCA("example.com", 365, time.Now().UTC())
	keyPath := filepath.Join(dataDir, "ca.key")
	_ = ca.WriteFileAtomic(keyPath, gen.KeyPEM, 0o600)
	_ = ca.WriteFileAtomic(filepath.Join(dataDir, "ca.pem"), gen.CertPEM, 0o644)
	_, _ = st.InsertCAKey(ctx, store.CARoleActive, string(gen.CertPEM), keyPath, gen.Fingerprint, gen.Serial, gen.NotBefore, gen.NotAfter)

	syncer := caddy.NewSyncer("", caddyDir, nil, true)
	verifier := auth.NewVerifier(st, "int-sec")
	ssoH := sso.NewHandler(st, "int-sec", auth.NewPasswordChecker(st))

	srv := NewServer(Config{
		Version:               "2.0.0-test",
		DataDir:               dataDir,
		ListenAddr:            "127.0.0.1:18081",
		ListenPort:            18081,
		InternalSecret:        "int-sec",
		BackendToken:          "backend-tok",
		AllowNonRootSocketUID: true, // unit tests run as non-root
	}, st, nil, syncer, verifier, ssoH)

	// Start real Unix domain socket server to test SO_PEERCRED ConnContext!
	// Use /tmp so the Unix socket path stays under macOS's 104-byte sun_path limit.
	sockDir, err := os.MkdirTemp("/tmp", "aegis-*")
	if err != nil {
		t.Fatalf("mkdirtemp: %v", err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(sockDir) })
	sockPath := filepath.Join(sockDir, "a.sock")
	ln, err := net.Listen("unix", sockPath)
	if err != nil {
		t.Fatalf("listen unix: %v", err)
	}
	unixSrv := &http.Server{Handler: srv.UnixHandler(), ConnContext: ConnContext}
	go func() { _ = unixSrv.Serve(ln) }()
	defer unixSrv.Close()

	unixClient := &http.Client{
		Transport: &http.Transport{
			DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
				return (&net.Dialer{}).DialContext(ctx, "unix", sockPath)
			},
		},
	}

	// 1. CLI (root over Unix socket) registers optional frontend (auto-creating `sudo` group),
	// creates `ops` group, creates user alice in sudo+ops, and issues mTLS.
	doUnix := func(method, path string, body any) *http.Response {
		t.Helper()
		var rdr *bytes.Reader
		if body != nil {
			b, _ := json.Marshal(body)
			rdr = bytes.NewReader(b)
		} else {
			rdr = bytes.NewReader(nil)
		}
		req, _ := http.NewRequest(method, "http://unix"+path, rdr)
		req.Header.Set("Content-Type", "application/json")
		resp, err := unixClient.Do(req)
		if err != nil {
			t.Fatalf("%s %s: %v", method, path, err)
		}
		return resp
	}

	// Registering frontend auto-creates the default `sudo` group.
	resp := doUnix(http.MethodPost, "/api/v1/frontend", map[string]any{"host": "aegis.example.com", "port": 3100})
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("frontend add status = %d", resp.StatusCode)
	}
	var feResp struct {
		Project store.Project `json:"project"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&feResp)
	_ = resp.Body.Close()

	resp = doUnix(http.MethodPost, "/api/v1/groups", map[string]any{"name": "ops", "description": "Operations"})
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create group ops status = %d", resp.StatusCode)
	}
	_ = resp.Body.Close()

	resp = doUnix(http.MethodPost, "/api/v1/users", map[string]any{"username": "alice", "groups": []string{"sudo", "ops"}})
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create user alice status = %d", resp.StatusCode)
	}
	_ = resp.Body.Close()

	resp = doUnix(http.MethodPost, "/api/v1/users/alice/mtls", map[string]any{"days": 90})
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("issue mtls status = %d", resp.StatusCode)
	}
	_ = resp.Body.Close()

	// Duplicate issue without rotate must return 409 Conflict (0..1 rule).
	resp = doUnix(http.MethodPost, "/api/v1/users/alice/mtls", map[string]any{"days": 90})
	if resp.StatusCode != http.StatusConflict {
		t.Fatalf("expected 409 on duplicate mTLS issue, got %d", resp.StatusCode)
	}
	_ = resp.Body.Close()

	// Enable SSO via CLI, then call loopback API as panel operator `alice`!
	resp = doUnix(http.MethodPut, "/api/v1/sso", map[string]any{"host": "auth.example.com"})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("enable sso status = %d", resp.StatusCode)
	}
	_ = resp.Body.Close()

	// 2. Panel (loopback HTTP as `alice` with sudo group) creates a project.
	loopHandler := srv.LoopbackHandler()
	projBody, _ := json.Marshal(map[string]any{
		"name":        "Grafana",
		"domain":      "grafana.example.com",
		"upstream":    "127.0.0.1:3000",
		"auth_mode":   "protected",
		"sso_enabled": true,
		"groups":      []string{"ops"},
	})
	req := httptest.NewRequest(http.MethodPost, "/api/v1/projects", bytes.NewReader(projBody))
	req.Header.Set("Authorization", "Bearer backend-tok")
	req.Header.Set("X-Forwarded-User", "alice")
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	loopHandler.ServeHTTP(rec, req)
	if rec.Code != http.StatusCreated {
		t.Fatalf("panel create project status = %d body=%s", rec.Code, rec.Body.String())
	}

	// Non-sudo user cannot call panel API.
	resp = doUnix(http.MethodPost, "/api/v1/users", map[string]any{"username": "bob", "groups": []string{"ops"}})
	_ = resp.Body.Close()
	req = httptest.NewRequest(http.MethodGet, "/api/v1/status", nil)
	req.Header.Set("Authorization", "Bearer backend-tok")
	req.Header.Set("X-Forwarded-User", "bob")
	rec = httptest.NewRecorder()
	loopHandler.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for non-sudo user on panel API, got %d", rec.Code)
	}

	// Panel project is a normal editable project: edit its groups to include ops so bob may use it.
	resp = doUnix(http.MethodPut, "/api/v1/projects/aegis.example.com", map[string]any{
		"name":         "Aegis Panel",
		"domain":       "aegis.example.com",
		"upstream":     "127.0.0.1:3100",
		"enabled":      true,
		"auth_mode":    "protected",
		"mtls_enabled": true,
		"groups":       []string{"ops"},
	})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected panel project to be editable (200), got %d", resp.StatusCode)
	}
	_ = resp.Body.Close()

	req = httptest.NewRequest(http.MethodGet, "/api/v1/status", nil)
	req.Header.Set("Authorization", "Bearer backend-tok")
	req.Header.Set("X-Forwarded-User", "bob")
	rec = httptest.NewRecorder()
	loopHandler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for ops user after editing panel project groups, got %d", rec.Code)
	}

	// Panel project can even be switched to public (anonymous requests with BACKEND_TOKEN work).
	resp = doUnix(http.MethodPut, "/api/v1/projects/aegis.example.com", map[string]any{
		"name":      "Aegis Panel",
		"domain":    "aegis.example.com",
		"upstream":  "127.0.0.1:3100",
		"enabled":   true,
		"auth_mode": "public",
		"groups":    []string{},
	})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected panel project switch to public (200), got %d", resp.StatusCode)
	}
	_ = resp.Body.Close()
	req = httptest.NewRequest(http.MethodGet, "/api/v1/status", nil)
	req.Header.Set("Authorization", "Bearer backend-tok")
	rec = httptest.NewRecorder()
	loopHandler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for public panel project with BACKEND_TOKEN, got %d", rec.Code)
	}
	_ = feResp

	// 3. Audit log records both "root" (CLI) and "alice" (Panel)!
	resp = doUnix(http.MethodGet, "/api/v1/audit?limit=50", nil)
	var auditResp struct {
		Entries []store.AuditEntry `json:"entries"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&auditResp)
	_ = resp.Body.Close()

	sawRoot, sawAlice := false, false
	for _, e := range auditResp.Entries {
		if e.Actor == "root" {
			sawRoot = true
		}
		if e.Actor == "alice" {
			sawAlice = true
		}
	}
	if !sawRoot || !sawAlice {
		t.Fatalf("expected both root and alice in audit log, got %+v", auditResp.Entries)
	}

	// Public panel never trusts X-Forwarded-User (always attributes to "anonymous").
	req = httptest.NewRequest(http.MethodGet, "/api/v1/status", nil)
	req.Header.Set("Authorization", "Bearer backend-tok")
	req.Header.Set("X-Forwarded-User", "spoofed-admin")
	rec = httptest.NewRecorder()
	loopHandler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 on public panel status, got %d", rec.Code)
	}
	var stResp struct {
		Actor string `json:"actor"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &stResp)
	if stResp.Actor != "anonymous" {
		t.Fatalf("expected public panel actor=anonymous, got %q", stResp.Actor)
	}

	// Loopback cannot call root-only /api/v1/frontend.
	req = httptest.NewRequest(http.MethodPost, "/api/v1/frontend", bytes.NewBufferString(`{"host":"aegis.example.com","port":3100}`))
	req.Header.Set("Authorization", "Bearer backend-tok")
	req.Header.Set("Content-Type", "application/json")
	rec = httptest.NewRecorder()
	loopHandler.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 on loopback POST /api/v1/frontend, got %d", rec.Code)
	}

	// Negative validity days rejected with 400.
	req = httptest.NewRequest(http.MethodPost, "/api/v1/users/alice/token", bytes.NewBufferString(`{"expires_days":-1}`))
	req.Header.Set("Authorization", "Bearer backend-tok")
	req.Header.Set("Content-Type", "application/json")
	rec = httptest.NewRecorder()
	loopHandler.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on negative expires_days, got %d", rec.Code)
	}

	// Public project strips hidden groups.
	req = httptest.NewRequest(http.MethodPost, "/api/v1/projects", bytes.NewBufferString(`{"name":"Pub","domain":"pub.example.com","upstream":"127.0.0.1:4100","auth_mode":"public","groups":["sudo"]}`))
	req.Header.Set("Authorization", "Bearer backend-tok")
	req.Header.Set("Content-Type", "application/json")
	rec = httptest.NewRecorder()
	loopHandler.ServeHTTP(rec, req)
	if rec.Code != http.StatusCreated {
		t.Fatalf("expected 201 for public project, got %d body=%s", rec.Code, rec.Body.String())
	}
	var pubResp struct {
		Project struct {
			Groups []string `json:"groups"`
		} `json:"project"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &pubResp)
	if len(pubResp.Project.Groups) != 0 {
		t.Fatalf("expected public project to have 0 groups, got %v", pubResp.Project.Groups)
	}

	// Disabling the panel project blocks loopback panel API with 403.
	resp = doUnix(http.MethodPut, "/api/v1/projects/aegis.example.com", map[string]any{
		"name":      "Aegis Panel",
		"domain":    "aegis.example.com",
		"upstream":  "127.0.0.1:3100",
		"enabled":   false,
		"auth_mode": "public",
		"groups":    []string{},
	})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 disabling panel project, got %d", resp.StatusCode)
	}
	_ = resp.Body.Close()
	req = httptest.NewRequest(http.MethodGet, "/api/v1/status", nil)
	req.Header.Set("Authorization", "Bearer backend-tok")
	rec = httptest.NewRecorder()
	loopHandler.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 when panel project is disabled, got %d", rec.Code)
	}

	// Optional SSO portal: turning off the SSO portal succeeds even while SSO
	// projects exist, revokes active sessions, and re-renders projects for Basic fallback.
	pwHash, _ := auth.HashPassword("alice-sso-password")
	_ = st.SetUserSSO(ctx, 1, pwHash)
	_, sessHash, _ := auth.GenerateSessionToken()
	_, _ = st.CreateSSOSession(ctx, 1, sessHash, "UA", "127.0.0.1", time.Now().UTC().Add(time.Hour))

	resp = doUnix(http.MethodDelete, "/api/v1/sso", nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 disabling SSO portal while SSO project exists, got %d", resp.StatusCode)
	}
	_ = resp.Body.Close()

	sessions, _ := st.ListUserSSOSessions(ctx, 1)
	if len(sessions) != 0 {
		t.Fatalf("expected active SSO sessions revoked on portal disable, got %d", len(sessions))
	}

	// Creating a new SSO project without an SSO portal succeeds (Basic Auth fallback).
	resp = doUnix(http.MethodPost, "/api/v1/projects", map[string]any{
		"name":        "BasicFallback",
		"domain":      "fallback.example.com",
		"upstream":    "127.0.0.1:4200",
		"auth_mode":   "protected",
		"sso_enabled": true,
		"groups":      []string{"ops"},
	})
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("expected 201 creating SSO project without portal, got %d", resp.StatusCode)
	}
	_ = resp.Body.Close()
}
