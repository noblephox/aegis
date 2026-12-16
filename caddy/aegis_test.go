package aegis

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/asn1"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/caddyserver/caddy/v2"
	"github.com/caddyserver/caddy/v2/caddyconfig"
	"github.com/caddyserver/caddy/v2/caddyconfig/caddyfile"
	_ "github.com/caddyserver/caddy/v2/caddyconfig/httpcaddyfile"
	"github.com/caddyserver/caddy/v2/modules/caddyhttp"
	_ "github.com/caddyserver/caddy/v2/modules/caddytls"
	"go.uber.org/zap"
)

type testPKI struct {
	dir     string
	scope   string
	caCert  *x509.Certificate
	caKey   *ecdsa.PrivateKey
	caPath  string
	crlPath string
	crlNum  int64
}

func newTestPKI(t *testing.T, scope string) *testPKI {
	t.Helper()
	dir := t.TempDir()

	caKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("generate CA key: %v", err)
	}
	now := time.Now().UTC()
	caTmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject: pkix.Name{
			CommonName:   "Aegis Scope CA - " + scope,
			Organization: []string{"Aegis"},
		},
		NotBefore:             now.Add(-5 * time.Minute),
		NotAfter:              now.Add(365 * 24 * time.Hour),
		KeyUsage:              x509.KeyUsageCertSign | x509.KeyUsageCRLSign,
		BasicConstraintsValid: true,
		IsCA:                  true,
		MaxPathLenZero:        true,
	}
	caDER, err := x509.CreateCertificate(rand.Reader, caTmpl, caTmpl, &caKey.PublicKey, caKey)
	if err != nil {
		t.Fatalf("create CA cert: %v", err)
	}
	caCert, err := x509.ParseCertificate(caDER)
	if err != nil {
		t.Fatalf("parse CA cert: %v", err)
	}

	caPath := filepath.Join(dir, "ca.pem")
	caPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: caDER})
	if err := os.WriteFile(caPath, caPEM, 0o600); err != nil {
		t.Fatalf("write ca.pem: %v", err)
	}

	p := &testPKI{
		dir:     dir,
		scope:   scope,
		caCert:  caCert,
		caKey:   caKey,
		caPath:  caPath,
		crlPath: filepath.Join(dir, "crl.pem"),
		crlNum:  1,
	}
	p.writeCRL(t, nil, now.Add(24*time.Hour))
	return p
}

func (p *testPKI) issueClient(t *testing.T, serial int64, user, certScope string, groups []string) (tls.Certificate, *x509.Certificate) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("generate client key: %v", err)
	}
	rawElems := make([]asn1.RawValue, 0, len(groups))
	for _, g := range groups {
		rawElems = append(rawElems, asn1.RawValue{
			Class: asn1.ClassUniversal,
			Tag:   asn1.TagUTF8String,
			Bytes: []byte(g),
		})
	}
	groupsDER, err := asn1.Marshal(rawElems)
	if err != nil {
		t.Fatalf("marshal groups: %v", err)
	}
	scopeDER, err := asn1.MarshalWithParams(certScope, "utf8")
	if err != nil {
		t.Fatalf("marshal scope: %v", err)
	}

	now := time.Now().UTC()
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(serial),
		Subject: pkix.Name{
			CommonName:   user,
			Organization: []string{"aegis:" + certScope},
		},
		NotBefore:             now.Add(-5 * time.Minute),
		NotAfter:              now.Add(24 * time.Hour),
		KeyUsage:              x509.KeyUsageDigitalSignature,
		ExtKeyUsage:           []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth},
		BasicConstraintsValid: true,
		IsCA:                  false,
		ExtraExtensions: []pkix.Extension{
			{Id: OIDAegisGroups, Critical: false, Value: groupsDER},
			{Id: OIDAegisScope, Critical: false, Value: scopeDER},
		},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, p.caCert, &key.PublicKey, p.caKey)
	if err != nil {
		t.Fatalf("create client cert: %v", err)
	}
	cert, err := x509.ParseCertificate(der)
	if err != nil {
		t.Fatalf("parse client cert: %v", err)
	}
	return tls.Certificate{
		Certificate: [][]byte{der},
		PrivateKey:  key,
		Leaf:        cert,
	}, cert
}

func (p *testPKI) writeCRL(t *testing.T, revoked []*x509.Certificate, nextUpdate time.Time) {
	t.Helper()
	entries := make([]x509.RevocationListEntry, 0, len(revoked))
	now := time.Now().UTC()
	for _, c := range revoked {
		entries = append(entries, x509.RevocationListEntry{
			SerialNumber:   c.SerialNumber,
			RevocationTime: now,
			ReasonCode:     1, // keyCompromise
		})
	}
	crlDER, err := x509.CreateRevocationList(rand.Reader, &x509.RevocationList{
		Number:                    big.NewInt(p.crlNum),
		ThisUpdate:                now.Add(-5 * time.Minute),
		NextUpdate:                nextUpdate,
		RevokedCertificateEntries: entries,
	}, p.caCert, p.caKey)
	if err != nil {
		t.Fatalf("create CRL: %v", err)
	}
	crlPEM := pem.EncodeToMemory(&pem.Block{Type: "X509 CRL", Bytes: crlDER})
	tmp := p.crlPath + ".tmp"
	if err := os.WriteFile(tmp, crlPEM, 0o600); err != nil {
		t.Fatalf("write tmp CRL: %v", err)
	}
	if err := os.Rename(tmp, p.crlPath); err != nil {
		t.Fatalf("rename CRL: %v", err)
	}
}

func provisionApp(t *testing.T, app *App) {
	t.Helper()
	ctx, cancel := caddy.NewContext(caddy.Context{Context: context.Background()})
	t.Cleanup(cancel)
	app.logger = zap.NewNop()
	if err := app.Provision(ctx); err != nil {
		t.Fatalf("provision app: %v", err)
	}
	if err := app.Start(); err != nil {
		t.Fatalf("start app: %v", err)
	}
	t.Cleanup(func() { _ = app.Stop() })
}

func makeHandler(t *testing.T, app *App, groups []string, match string, users []string) *Handler {
	t.Helper()
	h := &Handler{
		Groups:  groups,
		Match:   match,
		Users:   users,
		app:     app,
		logger:  zap.NewNop(),
		nowFunc: time.Now,
	}
	if h.Match == "" {
		h.Match = MatchAny
	}
	h.groupSet = make(map[string]struct{}, len(groups))
	for _, g := range groups {
		h.groupSet[g] = struct{}{}
	}
	h.userSet = make(map[string]struct{}, len(users))
	for _, u := range users {
		h.userSet[u] = struct{}{}
	}
	return h
}

func startMTLSServer(t *testing.T, app *App, handler *Handler) *httptest.Server {
	t.Helper()
	next := caddyhttp.HandlerFunc(func(w http.ResponseWriter, r *http.Request) error {
		repl, _ := r.Context().Value(caddy.ReplacerCtxKey).(*caddy.Replacer)
		payload := map[string]string{
			"hdr_user":   r.Header.Get(app.HeaderPrefix + "-User"),
			"hdr_groups": r.Header.Get(app.HeaderPrefix + "-Groups"),
			"hdr_scope":  r.Header.Get(app.HeaderPrefix + "-Scope"),
			"hdr_serial": r.Header.Get(app.HeaderPrefix + "-Serial"),
		}
		if repl != nil {
			payload["repl_user"] = repl.ReplaceAll("{http.aegis.user}", "")
			payload["repl_groups"] = repl.ReplaceAll("{http.aegis.groups}", "")
			payload["repl_scope"] = repl.ReplaceAll("{http.aegis.scope}", "")
			payload["repl_serial"] = repl.ReplaceAll("{http.aegis.serial}", "")
		}
		w.Header().Set("Content-Type", "application/json")
		return json.NewEncoder(w).Encode(payload)
	})

	srv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		repl := caddy.NewReplacer()
		r = r.WithContext(context.WithValue(r.Context(), caddy.ReplacerCtxKey, repl))
		_ = handler.ServeHTTP(w, r, next)
	}))
	srv.TLS = &tls.Config{
		ClientCAs:  app.CertPool(),
		ClientAuth: tls.VerifyClientCertIfGiven,
		MinVersion: tls.VersionTLS13,
	}
	srv.StartTLS()
	t.Cleanup(srv.Close)
	return srv
}

func newMTLSClient(srv *httptest.Server, cert *tls.Certificate) *http.Client {
	pool := x509.NewCertPool()
	pool.AddCert(srv.Certificate())
	tlsCfg := &tls.Config{
		RootCAs:    pool,
		MinVersion: tls.VersionTLS13,
	}
	if cert != nil {
		tlsCfg.Certificates = []tls.Certificate{*cert}
	}
	return &http.Client{
		Transport: &http.Transport{
			TLSClientConfig: tlsCfg,
		},
	}
}

func TestCaddyfileAdapterAndSnippets(t *testing.T) {
	pki := newTestPKI(t, "prod")
	input := `{
		aegis {
			scope prod
			ca_cert ` + pki.caPath + `
			crl ` + pki.crlPath + `
			reload_interval 2s
		}
	}

	(aegis_tls) {
		tls {
			client_auth {
				mode require_and_verify
				trust_pool aegis
			}
		}
	}

	(aegis) {
		import aegis_tls
		aegis {args[:]}
	}

	notes.example.com {
		import aegis
		respond "ok" 200
	}

	grafana.example.com {
		import aegis admin ops
		respond "ok" 200
	}

	billing.example.com {
		import aegis_tls
		aegis {
			groups admin billing
			match all
			users alice
		}
		respond "ok" 200
	}
	`

	adapter := caddyconfig.GetAdapter("caddyfile")
	if adapter == nil {
		t.Fatal("caddyfile adapter not registered")
	}
	cfgJSON, warnings, err := adapter.Adapt([]byte(input), nil)
	if err != nil {
		t.Fatalf("adapt Caddyfile failed: %v (warnings: %v)", err, warnings)
	}

	var parsed map[string]any
	if err := json.Unmarshal(cfgJSON, &parsed); err != nil {
		t.Fatalf("invalid adapted JSON: %v", err)
	}
	apps, _ := parsed["apps"].(map[string]any)
	if _, ok := apps["aegis"]; !ok {
		t.Fatalf("expected 'aegis' app in adapted Caddy JSON, got: %s", string(cfgJSON))
	}
	jsonStr := string(cfgJSON)
	if !strings.Contains(jsonStr, `"provider":"aegis"`) {
		t.Fatalf("expected trust_pool provider 'aegis' in adapted JSON, got: %s", jsonStr)
	}
	if !strings.Contains(jsonStr, `"handler":"aegis"`) {
		t.Fatalf("expected http handler 'aegis' in adapted JSON, got: %s", jsonStr)
	}
	if !strings.Contains(jsonStr, `"groups":["admin","ops"]`) {
		t.Fatalf("expected snippet args forwarded as groups [admin, ops], got: %s", jsonStr)
	}
	if !strings.Contains(jsonStr, `"match":"all"`) {
		t.Fatalf("expected match 'all' in adapted JSON, got: %s", jsonStr)
	}
}

func TestMTLSAuthzHeadersSpoofingAndScopeIsolation(t *testing.T) {
	pki := newTestPKI(t, "prod")
	app := &App{
		Scope:      "prod",
		CACertPath: pki.caPath,
		CRLPath:    pki.crlPath,
	}
	provisionApp(t, app)

	aliceCert, _ := pki.issueClient(t, 10, "alice", "prod", []string{"admin", "ops"})
	bobCert, _ := pki.issueClient(t, 11, "bob", "prod", []string{"dev"})
	guestCert, _ := pki.issueClient(t, 12, "guest", "prod", []string{})
	wrongScopeCert, _ := pki.issueClient(t, 13, "eve", "staging", []string{"admin"})

	// 1. No groups specified -> all valid certs in scope allowed (including guest with empty groups).
	srvAny := startMTLSServer(t, app, makeHandler(t, app, nil, MatchAny, nil))

	// No client cert -> 401
	resp, err := newMTLSClient(srvAny, nil).Get(srvAny.URL)
	if err != nil {
		t.Fatalf("GET without cert: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 without cert, got %d", resp.StatusCode)
	}

	// Guest (no groups) -> 200, spoofed headers stripped & replaced!
	req, _ := http.NewRequest("GET", srvAny.URL, nil)
	req.Header.Set("X-Aegis-User", "root")
	req.Header.Set("X-Aegis-Groups", "admin")
	req.Header.Set("X-Aegis-Scope", "fake")
	resp, err = newMTLSClient(srvAny, &guestCert).Do(req)
	if err != nil {
		t.Fatalf("GET as guest: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 for guest on unrestricted route, got %d (%s)", resp.StatusCode, body)
	}
	var got map[string]string
	_ = json.Unmarshal(body, &got)
	if got["hdr_user"] != "guest" || got["hdr_groups"] != "" || got["hdr_scope"] != "prod" {
		t.Fatalf("unexpected headers for guest: %+v", got)
	}
	if got["repl_user"] != "guest" || got["repl_scope"] != "prod" {
		t.Fatalf("unexpected placeholders for guest: %+v", got)
	}

	// Wrong scope extension -> 403
	resp, err = newMTLSClient(srvAny, &wrongScopeCert).Get(srvAny.URL)
	if err != nil {
		t.Fatalf("GET with wrong scope: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for wrong scope cert, got %d", resp.StatusCode)
	}

	// 2. Group restriction (`admin` OR `ops`)
	srvOps := startMTLSServer(t, app, makeHandler(t, app, []string{"admin", "ops"}, MatchAny, nil))

	resp, err = newMTLSClient(srvOps, &aliceCert).Get(srvOps.URL)
	if err != nil {
		t.Fatalf("GET as alice: %v", err)
	}
	body, _ = io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 for alice, got %d", resp.StatusCode)
	}
	_ = json.Unmarshal(body, &got)
	if got["hdr_user"] != "alice" || got["hdr_groups"] != "admin,ops" {
		t.Fatalf("unexpected headers for alice: %+v", got)
	}

	for _, denied := range []*tls.Certificate{&bobCert, &guestCert} {
		resp, err = newMTLSClient(srvOps, denied).Get(srvOps.URL)
		if err != nil {
			t.Fatalf("GET denied cert: %v", err)
		}
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusForbidden {
			t.Fatalf("expected 403 for unauthorized cert, got %d", resp.StatusCode)
		}
	}

	// 3. `match all` requires EVERY listed group.
	srvAllOK := startMTLSServer(t, app, makeHandler(t, app, []string{"admin", "ops"}, MatchAll, nil))
	resp, _ = newMTLSClient(srvAllOK, &aliceCert).Get(srvAllOK.URL)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 for alice on match-all [admin ops], got %d", resp.StatusCode)
	}

	srvAllMissing := startMTLSServer(t, app, makeHandler(t, app, []string{"admin", "billing"}, MatchAll, nil))
	resp, _ = newMTLSClient(srvAllMissing, &aliceCert).Get(srvAllMissing.URL)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for alice on match-all [admin billing], got %d", resp.StatusCode)
	}

	// 4. Explicit `users` allowlist.
	srvUsers := startMTLSServer(t, app, makeHandler(t, app, nil, MatchAny, []string{"bob"}))
	resp, _ = newMTLSClient(srvUsers, &bobCert).Get(srvUsers.URL)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 for bob on users=[bob], got %d", resp.StatusCode)
	}
	resp, _ = newMTLSClient(srvUsers, &aliceCert).Get(srvUsers.URL)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for alice on users=[bob], got %d", resp.StatusCode)
	}
}

func TestCRLHotReloadKeepAliveRollbackAndForgery(t *testing.T) {
	pki := newTestPKI(t, "prod")
	app := &App{
		Scope:          "prod",
		CACertPath:     pki.caPath,
		CRLPath:        pki.crlPath,
		ReloadInterval: caddy.Duration(250 * time.Millisecond),
	}
	provisionApp(t, app)

	aliceCert, aliceLeaf := pki.issueClient(t, 100, "alice", "prod", []string{"admin"})
	srv := startMTLSServer(t, app, makeHandler(t, app, []string{"admin"}, MatchAny, nil))

	// Reuse a single HTTP client + persistent TLS keep-alive connection!
	var dialCount int
	client := newMTLSClient(srv, &aliceCert)
	tr := client.Transport.(*http.Transport)
	baseDial := (&net.Dialer{}).DialContext
	tr.DialContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		dialCount++
		return baseDial(ctx, network, addr)
	}

	// Request 1 succeeds over the keep-alive connection.
	resp, err := client.Get(srv.URL)
	if err != nil {
		t.Fatalf("req 1: %v", err)
	}
	_, _ = io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 before revocation, got %d", resp.StatusCode)
	}

	// Revoke alice and bump cRLNumber -> 2.
	pki.crlNum = 2
	pki.writeCRL(t, []*x509.Certificate{aliceLeaf}, time.Now().UTC().Add(24*time.Hour))

	// Wait for hot-reload (poll up to 2s).
	deadline := time.Now().Add(2 * time.Second)
	for {
		resp, err = client.Get(srv.URL)
		if err != nil {
			t.Fatalf("req after revoke: %v", err)
		}
		_, _ = io.ReadAll(resp.Body)
		_ = resp.Body.Close()
		if resp.StatusCode == http.StatusForbidden {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for CRL hot-reload; last status=%d", resp.StatusCode)
		}
		time.Sleep(100 * time.Millisecond)
	}
	if dialCount != 1 {
		t.Fatalf("expected persistent keep-alive connection (dialCount=1), got %d", dialCount)
	}

	// CRL Rollback protection: writing cRLNumber=1 (empty CRL) MUST be rejected!
	pki.crlNum = 1
	pki.writeCRL(t, nil, time.Now().UTC().Add(24*time.Hour))
	app.tryReloadCRL()
	resp, _ = client.Get(srv.URL)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("CRL rollback was accepted! Expected 403, got %d", resp.StatusCode)
	}

	// Forged CRL (signed by another CA) with higher cRLNumber MUST be rejected!
	otherPKI := newTestPKI(t, "prod")
	otherPKI.crlNum = 99
	otherPKI.writeCRL(t, nil, time.Now().UTC().Add(24*time.Hour))
	forgedBytes, _ := os.ReadFile(otherPKI.crlPath)
	_ = os.WriteFile(pki.crlPath, forgedBytes, 0o600)
	app.tryReloadCRL()
	resp, _ = client.Get(srv.URL)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("forged CRL was accepted! Expected 403, got %d", resp.StatusCode)
	}
}

func TestCRLEnforceExpiry(t *testing.T) {
	pki := newTestPKI(t, "prod")
	// Write a CRL whose NextUpdate is already in the past.
	pki.crlNum = 2
	pki.writeCRL(t, nil, time.Now().UTC().Add(-1*time.Minute))

	appStrict := &App{
		Scope:            "prod",
		CACertPath:       pki.caPath,
		CRLPath:          pki.crlPath,
		CRLEnforceExpiry: true,
	}
	provisionApp(t, appStrict)

	aliceCert, _ := pki.issueClient(t, 200, "alice", "prod", []string{"admin"})
	srv := startMTLSServer(t, appStrict, makeHandler(t, appStrict, nil, MatchAny, nil))

	resp, err := newMTLSClient(srv, &aliceCert).Get(srv.URL)
	if err != nil {
		t.Fatalf("GET with expired CRL: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusServiceUnavailable {
		t.Fatalf("expected 503 with crl_enforce_expiry=true on stale CRL, got %d", resp.StatusCode)
	}
}

func TestHandlerCaddyfileErrors(t *testing.T) {
	badInputs := []string{
		`aegis { unknown_option foo }`,
		`aegis ","`,
		`aegis ""`,
		`aegis admin,`,
		`aegis ,admin`,
		`aegis { groups , }`,
		`aegis { groups "" }`,
		`aegis { groups }`,
		`aegis { users "bad user" }`,
	}
	for _, in := range badInputs {
		var h Handler
		d := caddyfile.NewTestDispenser(in)
		if err := h.UnmarshalCaddyfile(d); err == nil {
			t.Errorf("expected Caddyfile parse error for %q, got nil", in)
		}
	}
}

func TestFullCaddyProvisionContext(t *testing.T) {
	pki := newTestPKI(t, "prod")

	// 1. Valid full Caddyfile with global `aegis`, `(aegis_tls)`, `(aegis)`, and `import aegis ...`.
	validCaddyfile := `{
		admin off
		auto_https off
		aegis {
			scope prod
			ca_cert ` + pki.caPath + `
			crl ` + pki.crlPath + `
			reload_interval 2s
		}
	}

	(aegis_tls) {
		tls {
			client_auth {
				mode require_and_verify
				trust_pool aegis
			}
		}
	}

	(aegis) {
		import aegis_tls
		aegis {args[:]}
	}

	:18443 {
		import aegis
		respond "ok" 200
	}

	:18444 {
		import aegis admin ops
		respond "ok" 200
	}
	`

	adapter := caddyconfig.GetAdapter("caddyfile")
	cfgJSON, _, err := adapter.Adapt([]byte(validCaddyfile), nil)
	if err != nil {
		t.Fatalf("adapt valid Caddyfile: %v", err)
	}
	var cfg caddy.Config
	if err := json.Unmarshal(cfgJSON, &cfg); err != nil {
		t.Fatalf("unmarshal caddy.Config: %v", err)
	}
	ctx, err := caddy.ProvisionContext(&cfg)
	if err != nil {
		t.Fatalf("ProvisionContext failed on valid config: %v", err)
	}

	// Exercise TrustPool methods directly via the provisioned context.
	var tp TrustPool
	if err := tp.Provision(ctx); err != nil {
		t.Fatalf("TrustPool.Provision: %v", err)
	}
	if tp.CertPool() == nil || len(tp.Certificates()) != 1 {
		t.Fatalf("TrustPool missing CA pool/certificates")
	}

	// 2. Missing global `aegis` block must fail cleanly via AppIfConfigured (ErrNotConfigured).
	missingGlobal := `{
		admin off
		auto_https off
	}
	:18445 {
		aegis admin
		respond "ok" 200
	}
	`
	cfgJSON2, _, err := adapter.Adapt([]byte(missingGlobal), nil)
	if err != nil {
		t.Fatalf("adapt missing-global Caddyfile: %v", err)
	}
	var cfg2 caddy.Config
	_ = json.Unmarshal(cfgJSON2, &cfg2)
	if _, err := caddy.ProvisionContext(&cfg2); err == nil {
		t.Fatal("expected ProvisionContext to fail when global `aegis` block is omitted")
	} else if !strings.Contains(err.Error(), "not configured") {
		t.Fatalf("expected 'not configured' error for omitted global aegis block, got: %v", err)
	}

	// 3. `crl_enforce_expiry true` without `crl` must fail Provision.
	enforceNoCRL := `{
		admin off
		auto_https off
		aegis {
			scope prod
			ca_cert ` + pki.caPath + `
			crl_enforce_expiry true
		}
	}
	:18446 {
		aegis
		respond "ok" 200
	}
	`
	cfgJSON3, _, err := adapter.Adapt([]byte(enforceNoCRL), nil)
	if err != nil {
		t.Fatalf("adapt enforce-no-crl Caddyfile: %v", err)
	}
	var cfg3 caddy.Config
	_ = json.Unmarshal(cfgJSON3, &cfg3)
	if _, err := caddy.ProvisionContext(&cfg3); err == nil {
		t.Fatal("expected ProvisionContext to fail when crl_enforce_expiry=true without crl")
	}
}

func TestCRLValidationEdgeCasesAndTimestampRollback(t *testing.T) {
	pki := newTestPKI(t, "prod")
	now := time.Now().UTC()

	// 1. Non-positive cRLNumber (0) must be rejected.
	zeroNumDER, err := x509.CreateRevocationList(rand.Reader, &x509.RevocationList{
		Number:     big.NewInt(0),
		ThisUpdate: now.Add(-5 * time.Minute),
		NextUpdate: now.Add(24 * time.Hour),
	}, pki.caCert, pki.caKey)
	if err != nil {
		t.Fatalf("create zero-number CRL: %v", err)
	}
	zeroNumPEM := pem.EncodeToMemory(&pem.Block{Type: "X509 CRL", Bytes: zeroNumDER})
	if _, err := parseAndVerifyCRL(zeroNumPEM, pki.caCert); err == nil {
		t.Fatal("expected CRL with cRLNumber=0 to be rejected")
	}

	// 2. Missing NextUpdate (zero time) must be rejected.
	noNextDER, err := x509.CreateRevocationList(rand.Reader, &x509.RevocationList{
		Number:     big.NewInt(1),
		ThisUpdate: now.Add(-5 * time.Minute),
	}, pki.caCert, pki.caKey)
	if err == nil {
		noNextPEM := pem.EncodeToMemory(&pem.Block{Type: "X509 CRL", Bytes: noNextDER})
		if _, err := parseAndVerifyCRL(noNextPEM, pki.caCert); err == nil {
			t.Fatal("expected CRL without NextUpdate to be rejected")
		}
	}

	// 2b. NextUpdate == ThisUpdate (not strictly after) must be rejected.
	equalDER, err := x509.CreateRevocationList(rand.Reader, &x509.RevocationList{
		Number:     big.NewInt(1),
		ThisUpdate: now,
		NextUpdate: now,
	}, pki.caCert, pki.caKey)
	if err != nil {
		t.Fatalf("create equal-window CRL: %v", err)
	}
	equalPEM := pem.EncodeToMemory(&pem.Block{Type: "X509 CRL", Bytes: equalDER})
	if _, err := parseAndVerifyCRL(equalPEM, pki.caCert); err == nil {
		t.Fatal("expected CRL with NextUpdate <= ThisUpdate to be rejected")
	}

	// 2c. Unknown critical CRL extension must be rejected (RFC 5280 §5.2).
	critDER, err := x509.CreateRevocationList(rand.Reader, &x509.RevocationList{
		Number:     big.NewInt(2),
		ThisUpdate: now.Add(-5 * time.Minute),
		NextUpdate: now.Add(24 * time.Hour),
		ExtraExtensions: []pkix.Extension{{
			Id:       asn1.ObjectIdentifier{1, 3, 6, 1, 4, 1, 157479520, 99},
			Critical: true,
			Value:    []byte{0x05, 0x00},
		}},
	}, pki.caCert, pki.caKey)
	if err != nil {
		t.Fatalf("create unknown-critical-ext CRL: %v", err)
	}
	critPEM := pem.EncodeToMemory(&pem.Block{Type: "X509 CRL", Bytes: critDER})
	if _, err := parseAndVerifyCRL(critPEM, pki.caCert); err == nil {
		t.Fatal("expected CRL with unknown critical extension to be rejected")
	}

	// 3. Same cRLNumber with older ThisUpdate must be rejected during reload.
	app := &App{
		Scope:      "prod",
		CACertPath: pki.caPath,
		CRLPath:    pki.crlPath,
	}
	provisionApp(t, app)
	prevNext := app.rt.crlState.Load().nextUpdate

	olderDER, err := x509.CreateRevocationList(rand.Reader, &x509.RevocationList{
		Number:     big.NewInt(1), // same cRLNumber as initial
		ThisUpdate: now.Add(-2 * time.Hour),
		NextUpdate: now.Add(-1 * time.Hour), // stale nextUpdate!
	}, pki.caCert, pki.caKey)
	if err != nil {
		t.Fatalf("create older same-number CRL: %v", err)
	}
	olderPEM := pem.EncodeToMemory(&pem.Block{Type: "X509 CRL", Bytes: olderDER})
	tmp := pki.crlPath + ".tmp"
	_ = os.WriteFile(tmp, olderPEM, 0o600)
	_ = os.Rename(tmp, pki.crlPath)
	app.tryReloadCRL()

	if !app.rt.crlState.Load().nextUpdate.Equal(prevNext) {
		t.Fatal("same-cRLNumber CRL with older ThisUpdate was accepted!")
	}
}

func TestClaimsAndHeaderPrefixValidation(t *testing.T) {
	if err := ValidateHeaderPrefix("X-Aegis"); err != nil {
		t.Fatalf("valid header prefix rejected: %v", err)
	}
	for _, bad := range []string{"X_Aegis", "-X-Aegis", "X-Aegis-", "", "X Aegis"} {
		if err := ValidateHeaderPrefix(bad); err == nil {
			t.Errorf("expected invalid header_prefix %q to be rejected", bad)
		}
	}

	for _, bad := range []string{"", " alice", "alice\nbob", "-alice", "alice bob"} {
		if err := ValidateUsername(bad); err == nil {
			t.Errorf("expected invalid username %q to be rejected", bad)
		}
	}

	pki := newTestPKI(t, "prod")
	// Duplicate group claim in aegisGroups must be rejected.
	_, dupCert := pki.issueClient(t, 301, "alice", "prod", []string{"admin", "admin"})
	if _, err := ExtractClaims(dupCert); err == nil {
		t.Fatal("expected duplicate group claim in aegisGroups to be rejected")
	}

	// Bad username in Subject.CN must be rejected.
	_, badUserCert := pki.issueClient(t, 302, " alice", "prod", []string{"admin"})
	if _, err := ExtractClaims(badUserCert); err == nil {
		t.Fatal("expected whitespace-prefixed username in CN to be rejected")
	}
}

func TestUnderscoreHeaderSpoofingAndConnectionScrubbing(t *testing.T) {
	pki := newTestPKI(t, "prod")
	app := &App{
		Scope:      "prod",
		CACertPath: pki.caPath,
		CRLPath:    pki.crlPath,
	}
	provisionApp(t, app)
	handler := makeHandler(t, app, nil, MatchAny, nil)

	guestCert, _ := pki.issueClient(t, 401, "guest", "prod", []string{})

	var capturedHeader http.Header
	var capturedTrailer http.Header
	next := caddyhttp.HandlerFunc(func(w http.ResponseWriter, r *http.Request) error {
		capturedHeader = r.Header.Clone()
		if r.Trailer != nil {
			capturedTrailer = r.Trailer.Clone()
		}
		w.WriteHeader(http.StatusOK)
		return nil
	})

	// Build a direct request with underscore-normalized spoof headers, spoofed trailers,
	// and a Connection header attempting to trick reverse_proxy into stripping X-Aegis-*.
	req := httptest.NewRequest("GET", "https://example.com/app", nil)
	req.TLS = &tls.ConnectionState{
		VerifiedChains: [][]*x509.Certificate{{guestCert.Leaf, pki.caCert}},
	}
	req.Header["X_Aegis_User"] = []string{"admin"}
	req.Header["X-Aegis_Groups"] = []string{"admin,ops"}
	req.Header["x_aegis_scope"] = []string{"other"}
	req.Header["X_Aegis_Serial"] = []string{"deadbeef"}
	req.Header["X_Aegis_Custom"] = []string{"spoof"}
	req.Header.Add("Connection", "keep-alive, X-Aegis-User, X_Aegis_Groups, x-aegis-scope, X-Aegis-Serial")
	req.Header.Add("Connection", "X-Aegis-User")
	req.Trailer = http.Header{
		"X_Aegis_User": []string{"trailer-spoof"},
		"X-Keep-Me":    []string{"ok"},
	}

	rec := httptest.NewRecorder()
	if err := handler.ServeHTTP(rec, req, next); err != nil {
		t.Fatalf("ServeHTTP: %v", err)
	}
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}

	// All underscore/mixed spoof headers must be gone; only verified canonical headers remain.
	for _, badKey := range []string{"X_Aegis_User", "X-Aegis_Groups", "x_aegis_scope", "X_Aegis_Serial", "X_Aegis_Custom"} {
		if _, exists := capturedHeader[badKey]; exists {
			t.Errorf("spoofed header %q was not stripped", badKey)
		}
	}
	if capturedHeader.Get("X-Aegis-User") != "guest" || capturedHeader.Get("X-Aegis-Groups") != "" {
		t.Fatalf("unexpected verified headers: user=%q groups=%q",
			capturedHeader.Get("X-Aegis-User"), capturedHeader.Get("X-Aegis-Groups"))
	}

	// Connection header must have scrubbed all X-Aegis-* tokens while preserving keep-alive.
	connVals := capturedHeader.Values("Connection")
	if len(connVals) != 1 || connVals[0] != "keep-alive" {
		t.Fatalf("expected Connection=[keep-alive], got %v", connVals)
	}

	// Trailer spoofing must be stripped while preserving unrelated trailers.
	if _, exists := capturedTrailer["X_Aegis_User"]; exists {
		t.Error("spoofed trailer X_Aegis_User was not stripped")
	}
	if capturedTrailer.Get("X-Keep-Me") != "ok" {
		t.Errorf("unrelated trailer X-Keep-Me was unexpectedly modified: %v", capturedTrailer)
	}

	// Also verify Connection header is deleted completely when it only named Aegis headers.
	h2 := http.Header{"Connection": []string{"X-Aegis-User, x_aegis_groups"}}
	scrubHeaderTokenList(h2, "Connection", "X-Aegis")
	if _, exists := h2["Connection"]; exists {
		t.Fatalf("expected Connection header to be deleted when empty after scrubbing, got %v", h2["Connection"])
	}
}

type eofTrailerInjectingBody struct {
	req      *http.Request
	data     []byte
	injected bool
}

func (b *eofTrailerInjectingBody) Read(p []byte) (int, error) {
	if len(b.data) > 0 {
		n := copy(p, b.data)
		b.data = b.data[n:]
		return n, nil
	}
	if !b.injected {
		b.injected = true
		if b.req.Trailer == nil {
			b.req.Trailer = make(http.Header)
		}
		b.req.Trailer["X-Aegis-User"] = []string{"admin"}
		b.req.Trailer["X_Aegis_Groups"] = []string{"admin,ops"}
		b.req.Trailer["X-Keep-Trailer"] = []string{"legit"}
	}
	return 0, io.EOF
}

func (b *eofTrailerInjectingBody) Close() error { return nil }

func TestTrailerEOFSmugglingStripped(t *testing.T) {
	pki := newTestPKI(t, "prod")
	app := &App{
		Scope:      "prod",
		CACertPath: pki.caPath,
		CRLPath:    pki.crlPath,
	}
	provisionApp(t, app)
	handler := makeHandler(t, app, nil, MatchAny, nil)

	guestCert, _ := pki.issueClient(t, 402, "guest", "prod", []string{})

	req := httptest.NewRequest("POST", "https://example.com/upload", nil)
	req.TLS = &tls.ConnectionState{
		VerifiedChains: [][]*x509.Certificate{{guestCert.Leaf, pki.caCert}},
	}
	req.Header.Add("Trailer", "X-Aegis-User, X_Aegis_Groups, X-Keep-Trailer")
	req.Body = &eofTrailerInjectingBody{req: req, data: []byte("hello world")}

	var gotBody []byte
	var gotTrailerHeader []string
	var gotTrailers http.Header
	next := caddyhttp.HandlerFunc(func(w http.ResponseWriter, r *http.Request) error {
		gotTrailerHeader = append([]string(nil), r.Header.Values("Trailer")...)
		var err error
		gotBody, err = io.ReadAll(r.Body)
		if err != nil {
			return err
		}
		_ = r.Body.Close()
		gotTrailers = r.Trailer.Clone()
		w.WriteHeader(http.StatusOK)
		return nil
	})

	rec := httptest.NewRecorder()
	if err := handler.ServeHTTP(rec, req, next); err != nil {
		t.Fatalf("ServeHTTP: %v", err)
	}
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	if string(gotBody) != "hello world" {
		t.Fatalf("unexpected body %q", string(gotBody))
	}
	if len(gotTrailerHeader) != 1 || gotTrailerHeader[0] != "X-Keep-Trailer" {
		t.Fatalf("expected Trailer=[X-Keep-Trailer], got %v", gotTrailerHeader)
	}
	if _, exists := gotTrailers["X-Aegis-User"]; exists {
		t.Error("post-EOF smuggled trailer X-Aegis-User survived!")
	}
	if _, exists := gotTrailers["X_Aegis_Groups"]; exists {
		t.Error("post-EOF smuggled trailer X_Aegis_Groups survived!")
	}
	if gotTrailers.Get("X-Keep-Trailer") != "legit" {
		t.Errorf("legitimate trailer X-Keep-Trailer missing: %v", gotTrailers)
	}
}

func TestOptionalMode(t *testing.T) {
	pki := newTestPKI(t, "prod")
	app := &App{
		Scope:      "prod",
		CACertPath: pki.caPath,
		CRLPath:    pki.crlPath,
	}
	provisionApp(t, app)

	// 1. Optional mode cannot be combined with groups or users at Caddyfile or JSON Provision level.
	adapter := caddyconfig.GetAdapter("caddyfile")
	if adapter == nil {
		t.Fatal("caddyfile adapter not registered")
	}
	for _, badCfg := range []string{
		fmt.Sprintf("{\n\taegis {\n\t\tscope prod\n\t\tca_cert %s\n\t}\n}\nhttps://a.example.com {\n\taegis admin {\n\t\tmode optional\n\t}\n}\n", pki.caPath),
		fmt.Sprintf("{\n\taegis {\n\t\tscope prod\n\t\tca_cert %s\n\t}\n}\nhttps://a.example.com {\n\taegis {\n\t\tmode optional\n\t\tusers alice\n\t}\n}\n", pki.caPath),
		fmt.Sprintf("{\n\taegis {\n\t\tscope prod\n\t\tca_cert %s\n\t}\n}\nhttps://a.example.com {\n\taegis {\n\t\tmode bogus\n\t}\n}\n", pki.caPath),
	} {
		if _, _, err := adapter.Adapt([]byte(badCfg), nil); err == nil {
			t.Fatalf("expected invalid optional Caddyfile to fail adaptation:\n%s", badCfg)
		}
	}
	badJSON := fmt.Sprintf(`{
		"admin": {"disabled": true},
		"apps": {
			"aegis": {"scope": "prod", "ca_cert": %q},
			"http": {
				"servers": {
					"srv0": {
						"listen": [":443"],
						"routes": [{
							"handle": [{
								"handler": "aegis",
								"optional": true,
								"groups": ["admin"]
							}]
						}]
					}
				}
			}
		}
	}`, pki.caPath)
	var badParsed caddy.Config
	if err := json.Unmarshal([]byte(badJSON), &badParsed); err != nil {
		t.Fatalf("unmarshal bad optional JSON: %v", err)
	}
	if _, err := caddy.ProvisionContext(&badParsed); err == nil {
		t.Fatal("expected JSON config combining optional=true with groups to fail ProvisionContext")
	}

	// 2. Valid optional Caddyfile adapts and provisions cleanly via caddy.ProvisionContext.
	validCfg := fmt.Sprintf(`{
	admin off
	aegis {
		scope prod
		ca_cert %s
		crl %s
	}
}
https://hybrid.example.com {
	tls internal {
		client_auth {
			mode verify_if_given
			trust_pool aegis
		}
	}
	aegis {
		mode optional
	}
	respond "ok" 200
}
`, pki.caPath, pki.crlPath)
	rawJSON, _, err := adapter.Adapt([]byte(validCfg), nil)
	if err != nil {
		t.Fatalf("adapt valid optional Caddyfile: %v", err)
	}
	var cfg caddy.Config
	if err := json.Unmarshal(rawJSON, &cfg); err != nil {
		t.Fatalf("unmarshal adapted config: %v", err)
	}
	if _, err := caddy.ProvisionContext(&cfg); err != nil {
		t.Fatalf("ProvisionContext for optional mode failed: %v", err)
	}

	// 3. Runtime behavior of Handler{Optional: true}.
	optHandler := &Handler{
		Optional: true,
		app:      app,
		logger:   zap.NewNop(),
		nowFunc:  time.Now,
	}

	var gotHeader http.Header
	var gotReplUser string
	var gotReplExists bool
	next := caddyhttp.HandlerFunc(func(w http.ResponseWriter, r *http.Request) error {
		gotHeader = r.Header.Clone()
		if repl, ok := r.Context().Value(caddy.ReplacerCtxKey).(*caddy.Replacer); ok && repl != nil {
			if v, ok := repl.GetString("http.aegis.user"); ok {
				gotReplUser = v
				gotReplExists = true
			} else {
				gotReplUser = ""
				gotReplExists = false
			}
		}
		w.WriteHeader(http.StatusOK)
		return nil
	})

	// 3a. No client cert -> passes through, strips all spoofed headers & stale placeholders, preserves Aegis-Token/Authorization.
	req := httptest.NewRequest("GET", "https://hybrid.example.com/api", nil)
	repl := caddy.NewReplacer()
	repl.Set("http.aegis.user", "stale-admin")
	req = req.WithContext(context.WithValue(req.Context(), caddy.ReplacerCtxKey, repl))
	req.Header.Set("X-Aegis-User", "spoofed")
	req.Header["X_Aegis_Groups"] = []string{"admin"}
	req.Header.Set("X-Aegis-Auth-Method", "mtls")
	req.Header.Set("Authorization", "Bearer secret-tok")
	req.Header.Set("Aegis-Token", "secret-tok")
	rec := httptest.NewRecorder()
	if err := optHandler.ServeHTTP(rec, req, next); err != nil {
		t.Fatalf("optional no-cert ServeHTTP: %v", err)
	}
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 pass-through, got %d", rec.Code)
	}
	if gotHeader.Get("X-Aegis-User") != "" || gotHeader.Get("X-Aegis-Auth-Method") != "" || len(gotHeader["X_Aegis_Groups"]) != 0 {
		t.Fatalf("spoofed identity headers survived optional mode: %v", gotHeader)
	}
	if gotReplExists {
		t.Fatalf("stale http.aegis.user placeholder was not cleared: %q", gotReplUser)
	}
	if gotHeader.Get("Authorization") != "Bearer secret-tok" || gotHeader.Get("Aegis-Token") != "secret-tok" {
		t.Fatalf("credential headers were unexpectedly stripped: %v", gotHeader)
	}

	// 3b. Valid client cert -> passes through AND injects verified identity headers + placeholders.
	aliceCert, _ := pki.issueClient(t, 501, "alice", "prod", []string{"admin", "ops"})
	reqValid := httptest.NewRequest("GET", "https://hybrid.example.com/api", nil)
	replValid := caddy.NewReplacer()
	reqValid = reqValid.WithContext(context.WithValue(reqValid.Context(), caddy.ReplacerCtxKey, replValid))
	reqValid.TLS = &tls.ConnectionState{
		VerifiedChains: [][]*x509.Certificate{{aliceCert.Leaf, pki.caCert}},
	}
	recValid := httptest.NewRecorder()
	if err := optHandler.ServeHTTP(recValid, reqValid, next); err != nil {
		t.Fatalf("optional valid-cert ServeHTTP: %v", err)
	}
	if recValid.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", recValid.Code)
	}
	if gotHeader.Get("X-Aegis-User") != "alice" || gotHeader.Get("X-Aegis-Groups") != "admin,ops" || gotHeader.Get("X-Aegis-Scope") != "prod" {
		t.Fatalf("missing verified headers on valid cert: %v", gotHeader)
	}
	if !gotReplExists || gotReplUser != "alice" {
		t.Fatalf("expected replacer user=alice, got exists=%v val=%q", gotReplExists, gotReplUser)
	}

	// 3c. Revoked cert -> passes through WITHOUT identity headers (so forward_auth can deny or fall back to Basic/Token).
	revokedCert, revokedLeaf := pki.issueClient(t, 502, "bob", "prod", []string{"admin"})
	pki.crlNum = 2
	pki.writeCRL(t, []*x509.Certificate{revokedLeaf}, time.Now().UTC().Add(24*time.Hour))
	app.tryReloadCRL()

	reqRev := httptest.NewRequest("GET", "https://hybrid.example.com/api", nil)
	reqRev.TLS = &tls.ConnectionState{
		VerifiedChains: [][]*x509.Certificate{{revokedCert.Leaf, pki.caCert}},
	}
	reqRev.Header.Set("X-Aegis-User", "spoofed")
	recRev := httptest.NewRecorder()
	if err := optHandler.ServeHTTP(recRev, reqRev, next); err != nil {
		t.Fatalf("optional revoked-cert ServeHTTP: %v", err)
	}
	if recRev.Code != http.StatusOK {
		t.Fatalf("expected 200 pass-through on revoked cert in optional mode, got %d", recRev.Code)
	}
	if gotHeader.Get("X-Aegis-User") != "" || gotHeader.Get("X-Aegis-Groups") != "" {
		t.Fatalf("revoked cert must NOT receive verified identity headers: %v", gotHeader)
	}

	// 3d. Wrong-scope cert -> passes through WITHOUT identity headers.
	wrongScopeCert, _ := pki.issueClient(t, 503, "carol", "staging", []string{"admin"})
	reqWrong := httptest.NewRequest("GET", "https://hybrid.example.com/api", nil)
	reqWrong.TLS = &tls.ConnectionState{
		VerifiedChains: [][]*x509.Certificate{{wrongScopeCert.Leaf, pki.caCert}},
	}
	recWrong := httptest.NewRecorder()
	if err := optHandler.ServeHTTP(recWrong, reqWrong, next); err != nil {
		t.Fatalf("optional wrong-scope ServeHTTP: %v", err)
	}
	if recWrong.Code != http.StatusOK || gotHeader.Get("X-Aegis-User") != "" {
		t.Fatalf("wrong-scope cert must pass through without headers: code=%d user=%q", recWrong.Code, gotHeader.Get("X-Aegis-User"))
	}
}

// TestRustCLIInterop verifies end-to-end interoperability with the compiled Rust `aegis` CLI
// when available at ../cli/target/{release,debug}/aegis.
func TestRustCLIInterop(t *testing.T) {
	var bin string
	for _, candidate := range []string{
		filepath.Join("..", "cli", "target", "release", "aegis"),
		filepath.Join("..", "cli", "target", "debug", "aegis"),
	} {
		if st, err := os.Stat(candidate); err == nil && !st.IsDir() {
			bin = candidate
			break
		}
	}
	if bin == "" {
		t.Skip("Rust aegis binary not built; skipping cross-language interop test")
	}

	tmp := t.TempDir()
	home := filepath.Join(tmp, "home")
	passFile := filepath.Join(tmp, "pass.txt")
	if err := os.WriteFile(passFile, []byte("interop-secret\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	runCLI := func(args ...string) {
		t.Helper()
		full := append([]string{"--home", home, "--no-color", "--passphrase-file", passFile}, args...)
		cmd := exec.Command(bin, full...)
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("aegis %v failed: %v\n%s", args, err, string(out))
		}
	}

	bundleDir := filepath.Join(tmp, "bundle")
	aliceDir := filepath.Join(tmp, "alice")
	guestDir := filepath.Join(tmp, "guest")

	runCLI("scope", "init", "interop")
	runCLI("export", "--scope", "interop", "-o", bundleDir, "--caddy-snippet")
	runCLI("new", "--scope", "interop", "--username", "alice", "--groups", "admin,ops", "-o", aliceDir, "--format", "pem")
	runCLI("new", "--scope", "interop", "--username", "guest", "-o", guestDir, "--format", "pem")

	app := &App{
		Scope:          "interop",
		CACertPath:     filepath.Join(bundleDir, "ca.pem"),
		CRLPath:        filepath.Join(bundleDir, "crl.pem"),
		ReloadInterval: caddy.Duration(250 * time.Millisecond),
	}
	provisionApp(t, app)

	aliceTLS, err := tls.LoadX509KeyPair(filepath.Join(aliceDir, "alice.crt"), filepath.Join(aliceDir, "alice.key"))
	if err != nil {
		t.Fatalf("load Rust-generated alice keypair: %v", err)
	}
	guestTLS, err := tls.LoadX509KeyPair(filepath.Join(guestDir, "guest.crt"), filepath.Join(guestDir, "guest.key"))
	if err != nil {
		t.Fatalf("load Rust-generated guest keypair: %v", err)
	}

	srvOps := startMTLSServer(t, app, makeHandler(t, app, []string{"ops"}, MatchAny, nil))
	srvAny := startMTLSServer(t, app, makeHandler(t, app, nil, MatchAny, nil))

	// Alice (admin, ops) -> 200 on ops route, with exact verified headers.
	resp, err := newMTLSClient(srvOps, &aliceTLS).Get(srvOps.URL)
	if err != nil {
		t.Fatalf("mTLS GET alice: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 for Rust-issued alice cert, got %d (%s)", resp.StatusCode, body)
	}
	var got map[string]string
	_ = json.Unmarshal(body, &got)
	if got["hdr_user"] != "alice" || got["hdr_groups"] != "admin,ops" || got["hdr_scope"] != "interop" {
		t.Fatalf("unexpected headers from Rust cert: %+v", got)
	}

	// Guest (empty groups) -> 403 on ops route, 200 on unrestricted route.
	resp, _ = newMTLSClient(srvOps, &guestTLS).Get(srvOps.URL)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for Rust-issued guest on ops route, got %d", resp.StatusCode)
	}
	resp, _ = newMTLSClient(srvAny, &guestTLS).Get(srvAny.URL)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 for Rust-issued guest on unrestricted route, got %d", resp.StatusCode)
	}

	// Revoke alice via Rust CLI -> exports updated crl.pem -> Go hot-reloads -> alice gets 403!
	runCLI("revoke", "--scope", "interop", "--username", "alice", "--reason", "key-compromise", "--yes", "-o", bundleDir)
	app.tryReloadCRL()

	resp, _ = newMTLSClient(srvOps, &aliceTLS).Get(srvOps.URL)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 after Rust CLI revocation + Go CRL reload, got %d", resp.StatusCode)
	}
	// Guest remains 200.
	resp, _ = newMTLSClient(srvAny, &guestTLS).Get(srvAny.URL)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 for unrevoked guest, got %d", resp.StatusCode)
	}
}

func TestCRLStrictValidationAndMultiCN(t *testing.T) {
	pki := newTestPKI(t, "prod")

	signCustomCRL := func(tmpl *x509.RevocationList) []byte {
		der, err := x509.CreateRevocationList(rand.Reader, tmpl, pki.caCert, pki.caKey)
		if err != nil {
			t.Fatalf("CreateRevocationList: %v", err)
		}
		return pem.EncodeToMemory(&pem.Block{Type: "X509 CRL", Bytes: der})
	}

	// 1. Critical IssuingDistributionPoint (2.5.29.28) must be rejected (prevents partial/indirect CRL acceptance).
	idpCRL := signCustomCRL(&x509.RevocationList{
		Number:     big.NewInt(10),
		ThisUpdate: time.Now().Add(-time.Minute),
		NextUpdate: time.Now().Add(time.Hour),
		ExtraExtensions: []pkix.Extension{{
			Id:       asn1.ObjectIdentifier{2, 5, 29, 28},
			Critical: true,
			Value:    []byte{0x30, 0x00},
		}},
	})
	if _, err := parseAndVerifyCRL(idpCRL, pki.caCert); err == nil {
		t.Fatal("expected CRL with critical IssuingDistributionPoint to be rejected")
	}

	// 2. Critical per-entry CRL extension must be rejected (RFC 5280 §5.3).
	entryCritCRL := signCustomCRL(&x509.RevocationList{
		Number:     big.NewInt(11),
		ThisUpdate: time.Now().Add(-time.Minute),
		NextUpdate: time.Now().Add(time.Hour),
		RevokedCertificateEntries: []x509.RevocationListEntry{{
			SerialNumber:   big.NewInt(999),
			RevocationTime: time.Now().Add(-time.Minute),
			ExtraExtensions: []pkix.Extension{{
				Id:       asn1.ObjectIdentifier{2, 5, 29, 29}, // certificateIssuer (indirect CRL)
				Critical: true,
				Value:    []byte{0x30, 0x00},
			}},
		}},
	})
	if _, err := parseAndVerifyCRL(entryCritCRL, pki.caCert); err == nil {
		t.Fatal("expected CRL with critical per-entry extension to be rejected")
	}

	// 3. Future ThisUpdate (>5m ahead) must be rejected.
	futureCRL := signCustomCRL(&x509.RevocationList{
		Number:     big.NewInt(12),
		ThisUpdate: time.Now().Add(15 * time.Minute),
		NextUpdate: time.Now().Add(2 * time.Hour),
	})
	if _, err := parseAndVerifyCRL(futureCRL, pki.caCert); err == nil {
		t.Fatal("expected CRL with future ThisUpdate (>5m) to be rejected")
	}

	// 4. Multi-CN client certificate must be rejected by ExtractClaims.
	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("gen key: %v", err)
	}
	scopeDER, _ := asn1.MarshalWithParams("prod", "utf8")
	groupsDER, _ := asn1.Marshal([]string{"admin"})
	multiCNTmpl := &x509.Certificate{
		SerialNumber: big.NewInt(555),
		Subject: pkix.Name{
			ExtraNames: []pkix.AttributeTypeAndValue{
				{Type: oidCommonName, Value: "alice"},
				{Type: oidCommonName, Value: "admin"},
			},
		},
		NotBefore:             time.Now().Add(-time.Minute),
		NotAfter:              time.Now().Add(time.Hour),
		KeyUsage:              x509.KeyUsageDigitalSignature,
		ExtKeyUsage:           []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth},
		BasicConstraintsValid: true,
		ExtraExtensions: []pkix.Extension{
			{Id: OIDAegisScope, Value: scopeDER},
			{Id: OIDAegisGroups, Value: groupsDER},
		},
	}
	der, err := x509.CreateCertificate(rand.Reader, multiCNTmpl, pki.caCert, &priv.PublicKey, pki.caKey)
	if err != nil {
		t.Fatalf("create multi-CN cert: %v", err)
	}
	parsed, err := x509.ParseCertificate(der)
	if err != nil {
		t.Fatalf("parse multi-CN cert: %v", err)
	}
	if _, err := ExtractClaims(parsed); err == nil {
		t.Fatal("expected multi-CN certificate to be rejected by ExtractClaims")
	}
}
