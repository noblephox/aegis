package caddy

import (
	"context"
	"errors"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/noblephox/aegis/internal/store"
)

// blocks splits rendered Caddyfile text into its innermost {...} blocks.
func blocks(rendered string) [][]string {
	var out [][]string
	var stack [][]string
	for _, raw := range strings.Split(rendered, "\n") {
		line := strings.TrimSpace(raw)
		switch {
		case strings.HasSuffix(line, "{"):
			stack = append(stack, nil)
		case line == "}":
			if n := len(stack); n > 0 {
				out = append(out, stack[n-1])
				stack = stack[:n-1]
			}
		case len(stack) > 0:
			stack[len(stack)-1] = append(stack[len(stack)-1], line)
		}
	}
	return out
}

// assertNoSetDeleteCollision: Caddy applies a block's header deletes after
// its sets, so "header_up -X" next to "header_up X v" silently drops X.
func assertNoSetDeleteCollision(t *testing.T, rendered string) {
	t.Helper()
	for _, blk := range blocks(rendered) {
		set, del := map[string]bool{}, map[string]bool{}
		for _, line := range blk {
			f := strings.Fields(line)
			if len(f) < 2 || (f[0] != "header_up" && f[0] != "request_header") {
				continue
			}
			name := strings.ToLower(f[1])
			if strings.HasPrefix(name, "-") {
				del[name[1:]] = true
			} else if len(f) >= 3 {
				set[name] = true
			}
		}
		for name := range set {
			for d := range del {
				if d == name || (strings.HasSuffix(d, "*") && strings.HasPrefix(name, strings.TrimSuffix(d, "*"))) {
					t.Fatalf("block both sets %q and deletes %q:\n%s", name, d, rendered)
				}
			}
		}
	}
}

func TestRenderStockCaddySnippets(t *testing.T) {
	params := RenderParams{
		ListenAddr:     "127.0.0.1:18081",
		CAPemPath:      "/var/lib/aegis/ca.pem",
		InternalSecret: "topsecret",
		LogDir:         "/var/log/aegis",
		LogPolicy:      store.DefaultLogPolicy(),
		SSO: store.SSOConfig{
			Enabled:      true,
			Host:         "auth.example.com",
			CookieDomain: ".example.com",
			PortalPort:   3200,
			PortalSecret: "portalsecret",
		},
	}

	ssoCfg := RenderSSOCaddy(params)
	for _, want := range []string{
		"auth.example.com {",
		"request_header -X-Forwarded-User",
		"@auth_api path /_auth/login /_auth/logout",
		"header_up X-Aegis-Internal-Secret topsecret",
		"uri /internal/session",
		"copy_headers X-Forwarded-User X-Forwarded-Groups X-Auth-Method",
		"reverse_proxy 127.0.0.1:3200",
		"header_up X-Proxy-Secret portalsecret",
	} {
		if !strings.Contains(ssoCfg, want) {
			t.Fatalf("missing %q in SSO portal snippet:\n%s", want, ssoCfg)
		}
	}
	assertNoSetDeleteCollision(t, ssoCfg)

	// Hybrid mTLS + SSO + token project with a public webhook path.
	p := store.Project{
		Name:         "Grafana",
		Domains:      []string{"grafana.example.com"},
		Upstream:     "127.0.0.1:3000",
		Enabled:      true,
		AuthMode:     store.AuthModeProtected,
		MTLSEnabled:  true,
		SSOEnabled:   true,
		TokenEnabled: true,
		ProxySecret:  "projsecret",
		PublicPaths:  []string{"/webhook/*"},
	}
	rendered := RenderProjectBlock(p, params, false)
	for _, want := range []string{
		"mode verify_if_given",
		"trust_pool file /var/lib/aegis/ca.pem",
		"request_header -X-Forwarded-User",
		"request_header -X-Forwarded-Groups",
		"request_header -X-Auth-Method",
		"request_header -X-Proxy-Secret",
		"request_header -X-Aegis-*",
		"@auth_api path /_auth/logout /_auth/callback",
		"path /webhook/*",
		"not vars_regexp {http.request.uri} `" + unclearPath + "`",
		"header ?Strict-Transport-Security max-age=31536000",
		"import aegis_errors",
		"request_header @odd_connection Connection close",
		"header_up X-Forwarded-Host {host}", "header_up X-Forwarded-For {client_ip}",
		"header_up X-Aegis-Client-Fingerprint {http.request.tls.client.fingerprint}",
		"copy_headers X-Forwarded-User X-Forwarded-Groups X-Auth-Method",
		"header_up -Authorization",
		"header_up X-Proxy-Secret projsecret",
		"output file /var/log/aegis/caddy/access.log",
		"roll_size 25MiB",
		"request>headers>Aegis-Token delete",
	} {
		if !strings.Contains(rendered, want) {
			t.Fatalf("missing %q in rendered caddyfile:\n%s", want, rendered)
		}
	}
	for _, gone := range []string{"Ashy", "/_next/static", "/login"} {
		if strings.Contains(rendered, gone) {
			t.Fatalf("unexpected %q in rendered caddyfile:\n%s", gone, rendered)
		}
	}
	// Apps keep their own bearer tokens on public paths, but never see Aegis-Token
	// or a password there.
	if strings.Count(rendered, "header_up -Aegis-Token") != 2 || strings.Count(rendered, "request_header @basic_auth -Authorization") != 1 {
		t.Fatalf("public path lets a credential through:\n%s", rendered)
	}
	if strings.Count(rendered, "header_up X-Proxy-Secret projsecret") != 2 || strings.Count(rendered, "header_up -Authorization") != 1 {
		t.Fatalf("public path / main route proxies differ unexpectedly:\n%s", rendered)
	}
	assertNoSetDeleteCollision(t, rendered)

	// mTLS-only: certificate required at the handshake, no logout route, Authorization untouched.
	panel := store.Project{
		Name: "Aegis Panel", Domains: []string{"aegis.example.com"}, Upstream: "127.0.0.1:3100",
		Enabled: true, AuthMode: store.AuthModeProtected,
		MTLSEnabled: true, ProxySecret: "panelsecret",
	}
	panelBlock := RenderProjectBlock(panel, params, false)
	if !strings.Contains(panelBlock, "mode require_and_verify") || strings.Contains(panelBlock, "/_auth/logout") || strings.Contains(panelBlock, "-Authorization") {
		t.Fatalf("unexpected mTLS-only block:\n%s", panelBlock)
	}
	assertNoSetDeleteCollision(t, panelBlock)

	// mTLS-only with public paths must use verify_if_given so public routes can complete TLS handshake.
	mtlsPub := store.Project{
		Name: "Hook App", Domains: []string{"hooks.example.com"}, Upstream: "127.0.0.1:3101",
		Enabled: true, AuthMode: store.AuthModeProtected,
		MTLSEnabled: true, PublicPaths: []string{"/webhook/*"}, ProxySecret: "hooksecret",
	}
	mtlsPubBlock := RenderProjectBlock(mtlsPub, params, false)
	if !strings.Contains(mtlsPubBlock, "mode verify_if_given") {
		t.Fatalf("expected verify_if_given for mTLS + public paths:\n%s", mtlsPubBlock)
	}

	// Public project: stripped, but still gets the proxy secret.
	public := store.Project{Name: "Status", Domains: []string{"status.example.com"}, Upstream: "127.0.0.1:5000", Enabled: true, AuthMode: store.AuthModePublic, ProxySecret: "pubsecret"}
	pubBlock := RenderProjectBlock(public, params, false)
	if !strings.Contains(pubBlock, "request_header -X-Forwarded-User") || !strings.Contains(pubBlock, "header_up X-Proxy-Secret pubsecret") || strings.Contains(pubBlock, "forward_auth") {
		t.Fatalf("unexpected public block:\n%s", pubBlock)
	}
	assertNoSetDeleteCollision(t, pubBlock)

	// No app-facing proxy passes the domain-wide SSO session cookie on.
	for name, r := range map[string]struct {
		cfg     string
		proxies int
	}{"portal": {ssoCfg, 1}, "protected + public path": {rendered, 2}, "mtls": {panelBlock, 1}, "public": {pubBlock, 1}} {
		if n := strings.Count(r.cfg, "header_up Cookie `(^|;\\s*)aegis_session=[^;]*` \"\""); n != r.proxies {
			t.Fatalf("%s: session cookie stripped in %d proxies, want %d:\n%s", name, n, r.proxies, r.cfg)
		}
	}

	// Previews never show secrets.
	if prev := RenderProjectPreview(p, params); strings.Contains(prev, "projsecret") || strings.Contains(prev, "topsecret") {
		t.Fatalf("preview leaks a secret:\n%s", prev)
	}

	env := strings.Join(EnvLines(p, true), "\n")
	if env != "AUTH_MODE=headers\nPROXY_SECRET=projsecret" {
		t.Fatalf("unexpected env: %q", env)
	}
	if env := strings.Join(EnvLines(public, false), "\n"); !strings.HasPrefix(env, "AUTH_MODE=public\nPROXY_SECRET=<hidden") {
		t.Fatalf("unexpected public env: %q", env)
	}

	// SSO-only project WITHOUT SSO portal enabled: falls back to HTTP Basic Auth,
	// omits /_auth/logout, and strips Authorization so passwords never reach the app.
	noPortalParams := params
	noPortalParams.SSO.Enabled = false
	ssoOnly := store.Project{
		Name: "Grafana", Domains: []string{"grafana.example.com"}, Upstream: "127.0.0.1:3000",
		Enabled: true, AuthMode: store.AuthModeProtected,
		SSOEnabled: true, ProxySecret: "projsecret",
	}
	basicBlock := RenderProjectBlock(ssoOnly, noPortalParams, false)
	if strings.Contains(basicBlock, "/_auth/logout") {
		t.Fatalf("SSO Basic Auth fallback should not mount /_auth/logout:\n%s", basicBlock)
	}
	if !strings.Contains(basicBlock, "header_up -Authorization") {
		t.Fatalf("SSO Basic Auth fallback must strip Authorization:\n%s", basicBlock)
	}
	assertNoSetDeleteCollision(t, basicBlock)

	// With the portal the app keeps its own bearer tokens, but a password the
	// browser remembered from before is removed, before the daemon is asked.
	portalBlock := RenderProjectBlock(ssoOnly, params, false)
	strip, ask := strings.Index(portalBlock, "request_header @basic_auth -Authorization"), strings.Index(portalBlock, "forward_auth")
	if strip < 0 || strip > ask || strings.Contains(portalBlock, "header_up -Authorization") {
		t.Fatalf("SSO with portal must strip only Basic, before forward_auth:\n%s", portalBlock)
	}
}

func TestUnclearPath(t *testing.T) {
	re := regexp.MustCompile(unclearPath)
	for _, uri := range []string{
		"/admin/run/..%2f..%2fhook%2fa", "/admin/../hook/a", "/hook/..;/admin", "/hook/%252e%252e/admin",
		"/hook/..%5cadmin", `/hook/..\admin`, "/hook/..%20/admin", "/./hook/a", "//hook/a", "/hook/a/..", "/hook/.?x", "/hook/%2E%2E/admin",
		"/hook/%c0%ae%c0%ae/admin", "/hook/%e0%80%ae/a", "/hook/a%00", "/hook/a%3Fb", "/hook/a%23", "/hook/a;b",
	} {
		if !re.MatchString(uri) {
			t.Errorf("%q counts as public", uri)
		}
	}
	for _, uri := range []string{
		"/hook/a", "/hook/%20ok", "/hook/%C3%BC", "/hook/a?next=../..//%2f;x", "/.well-known/a", "/hook/", "/hook/.env",
		"/_next/static/chunks/%5B...slug%5D/page.js", "/hook/a..b",
	} {
		if re.MatchString(uri) {
			t.Errorf("%q needs sign-in", uri)
		}
	}
}

func TestValidationGuards(t *testing.T) {
	if _, err := ValidateUsername("root"); err == nil {
		t.Fatal("expected reserved root username to fail validation")
	}
	for _, bad := range []string{"/", "/*", "/**", "/***", "/*/", "/a//b", "/a/./b", "/a/."} {
		if _, err := ValidatePublicPath(bad); err == nil {
			t.Fatalf("expected wildcard %q public path to be rejected", bad)
		}
	}
	if _, err := ValidateUpstreamSafe("169.254.169.254:80"); err == nil {
		t.Fatal("expected link-local metadata IP to be rejected")
	}
	if _, err := ValidateUpstreamSafe("127.0.0.1:18081", 18081); err == nil {
		t.Fatal("expected blocked internal port to be rejected")
	}
	if !IsLoopbackUpstream("127.0.0.1:3000") || IsLoopbackUpstream("10.0.0.5:3000") {
		t.Fatal("IsLoopbackUpstream returned unexpected result")
	}
}

func TestSyncerReloadSendsMustRevalidate(t *testing.T) {
	dir := t.TempDir()
	sockDir, err := os.MkdirTemp("/tmp", "aegis-caddy-*")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(sockDir) })
	sock := filepath.Join(sockDir, "admin.sock")
	caddyfile := filepath.Join(dir, "Caddyfile")
	if err := os.WriteFile(caddyfile, []byte(":80 {}\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	ln, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()

	var gotCacheControl string
	srv := &http.Server{
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/load" {
				gotCacheControl = r.Header.Get("Cache-Control")
				w.WriteHeader(http.StatusOK)
				return
			}
			w.WriteHeader(http.StatusNotFound)
		}),
	}
	go func() { _ = srv.Serve(ln) }()
	defer srv.Close()

	syncer := NewSyncer(caddyfile, filepath.Join(dir, "aegis"), NewClient(sock), false)
	if err := syncer.Reload(context.Background()); err != nil {
		t.Fatalf("Reload: %v", err)
	}
	if gotCacheControl != "must-revalidate" {
		t.Fatalf("expected Cache-Control=must-revalidate on Syncer.Reload, got %q", gotCacheControl)
	}
}

func TestStartWithAClashNamesIt(t *testing.T) {
	dir := t.TempDir()
	// Stands in for the caddy program: only its words matter here.
	fake := `#!/bin/sh
echo '{"level":"warn","ts":1,"msg":"not formatted"}' >&2
echo '{"level":"error","ts":1,"msg":"ambiguous site definition: blog.example.com"}' >&2
exit 1
`
	if err := os.WriteFile(filepath.Join(dir, "caddy"), []byte(fake), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir+":"+os.Getenv("PATH"))
	caddyfile := filepath.Join(dir, "Caddyfile")
	if err := os.WriteFile(caddyfile, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	s := NewSyncer(caddyfile, filepath.Join(dir, "aegis"), NewClient(filepath.Join(dir, "none.sock")), false)
	want := Want{Projects: []store.Project{{Name: "Blog", Domains: []string{"blog.example.com"}, Upstream: "127.0.0.1:1", Enabled: true, AuthMode: store.AuthModePublic}}}
	if err := s.Sync(context.Background(), want); err == nil {
		t.Fatal("synced without Caddy")
	}
	if r := s.State().Reason; !strings.Contains(r, "The site blog.example.com is in Aegis and also") || !strings.Contains(r, "projects edit blog.example.com --remove-domain blog.example.com") {
		t.Fatalf("reason: %s", r)
	}
	want.Params.SSO = store.SSOConfig{Host: "blog.example.com"}
	_ = s.Sync(context.Background(), want)
	if r := s.State().Reason; !strings.Contains(r, "sudo aegis sso remove") {
		t.Fatalf("reason: %s", r)
	}
}

func TestHangingCaddyIsAskedShortlyTheSecondTime(t *testing.T) {
	old := loadWait
	loadWait = 3 * time.Second
	defer func() { loadWait = old }()
	dir := t.TempDir()
	sockDir, err := os.MkdirTemp("/tmp", "aegis-*")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(sockDir)
	ln, err := net.Listen("unix", filepath.Join(sockDir, "c.sock")) // takes calls, never answers
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	caddyfile := filepath.Join(dir, "Caddyfile")
	if err := os.WriteFile(caddyfile, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	s := NewSyncer(caddyfile, filepath.Join(dir, "aegis"), NewClient(filepath.Join(sockDir, "c.sock")), false)
	for _, limit := range []time.Duration{3500 * time.Millisecond, 2500 * time.Millisecond} {
		start := time.Now()
		if _, err := s.Apply(context.Background(), Want{}); err != nil {
			t.Fatalf("a saved change is reported as failed: %v", err)
		}
		if took := time.Since(start); took > limit {
			t.Fatalf("took %s", took)
		}
	}
	if r := s.State().Reason; !strings.Contains(r, "Caddy hangs") {
		t.Fatalf("reason: %s", r)
	}
	var unchecked *UncheckedSiteError
	_, err = s.Apply(context.Background(), Want{Projects: []store.Project{{Domains: []string{"a.example.com"}, Enabled: true, AuthMode: store.AuthModePublic}}})
	if !errors.As(err, &unchecked) || !unchecked.Hangs {
		t.Fatalf("new site: %v", err)
	}
}
