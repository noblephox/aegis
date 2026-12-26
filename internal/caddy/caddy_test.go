package caddy

import (
	"context"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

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
		Domain:       "grafana.example.com",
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
		"handle /_auth/logout",
		"@public_paths path /webhook/*",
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
	// Public paths get the secret but never the token-consuming deletes.
	if strings.Count(rendered, "header_up X-Proxy-Secret projsecret") != 2 || strings.Count(rendered, "header_up -Authorization") != 1 {
		t.Fatalf("public path / main route proxies differ unexpectedly:\n%s", rendered)
	}
	assertNoSetDeleteCollision(t, rendered)

	// mTLS-only: certificate required at the handshake, no logout route, Authorization untouched.
	panel := store.Project{
		Name: "Aegis Panel", Domain: "aegis.example.com", Upstream: "127.0.0.1:3100",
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
		Name: "Hook App", Domain: "hooks.example.com", Upstream: "127.0.0.1:3101",
		Enabled: true, AuthMode: store.AuthModeProtected,
		MTLSEnabled: true, PublicPaths: []string{"/webhook/*"}, ProxySecret: "hooksecret",
	}
	mtlsPubBlock := RenderProjectBlock(mtlsPub, params, false)
	if !strings.Contains(mtlsPubBlock, "mode verify_if_given") {
		t.Fatalf("expected verify_if_given for mTLS + public paths:\n%s", mtlsPubBlock)
	}

	// Public project: stripped, but still gets the proxy secret.
	public := store.Project{Name: "Status", Domain: "status.example.com", Upstream: "127.0.0.1:5000", Enabled: true, AuthMode: store.AuthModePublic, ProxySecret: "pubsecret"}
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
		Name: "Grafana", Domain: "grafana.example.com", Upstream: "127.0.0.1:3000",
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
	if strings.Contains(basicBlock, "header_up -Aegis-Token") {
		t.Fatalf("SSO-only project without token auth should not strip Aegis-Token:\n%s", basicBlock)
	}
	assertNoSetDeleteCollision(t, basicBlock)
}

func TestValidationGuards(t *testing.T) {
	if _, err := ValidateUsername("root"); err == nil {
		t.Fatal("expected reserved root username to fail validation")
	}
	for _, bad := range []string{"/", "/*", "/**", "/***", "/*/"} {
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
