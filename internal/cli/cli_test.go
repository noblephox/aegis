package cli

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/noblephox/aegis/internal/api"
	"github.com/noblephox/aegis/internal/auth"
	"github.com/noblephox/aegis/internal/ca"
	"github.com/noblephox/aegis/internal/caddy"
	"github.com/noblephox/aegis/internal/sso"
	"github.com/noblephox/aegis/internal/store"
)

// startDaemon serves the management API on a temporary Unix socket, the way
// `aegis serve` does, except that it accepts the (non-root) test user.
func startDaemon(t *testing.T) string {
	t.Helper()
	ctx := context.Background()
	dataDir := t.TempDir()
	st, err := store.Open(filepath.Join(dataDir, "aegis.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	_ = st.SetSetting(ctx, store.SettingDomain, "example.com")
	gen, err := ca.GenerateCA("example.com", 365, time.Now().UTC())
	if err != nil {
		t.Fatalf("generate CA: %v", err)
	}
	keyPath := filepath.Join(dataDir, "ca.key")
	_ = ca.WriteFileAtomic(keyPath, gen.KeyPEM, 0o600)
	_ = ca.WriteFileAtomic(filepath.Join(dataDir, "ca.pem"), gen.CertPEM, 0o644)
	_, _ = st.InsertCAKey(ctx, store.CARoleActive, string(gen.CertPEM), keyPath, gen.Fingerprint, gen.Serial, gen.NotBefore, gen.NotAfter)

	srv := api.NewServer(api.Config{
		Version:               "2.0.0-test",
		DataDir:               dataDir,
		ListenAddr:            "127.0.0.1:18081",
		ListenPort:            18081,
		InternalSecret:        "int-sec",
		BackendToken:          "backend-tok",
		AllowNonRootSocketUID: true,
	}, st, nil, caddy.NewSyncer("", filepath.Join(t.TempDir(), "aegis"), nil, true),
		auth.NewVerifier(st, "int-sec"), sso.NewHandler(st, "int-sec", auth.NewPasswordChecker(st)))

	// /tmp keeps the socket path under macOS's 104-byte limit.
	sockDir, err := os.MkdirTemp("/tmp", "aegis-cli-*")
	if err != nil {
		t.Fatalf("mkdtemp: %v", err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(sockDir) })
	sock := filepath.Join(sockDir, "a.sock")
	ln, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	hs := &http.Server{Handler: srv.UnixHandler(), ConnContext: api.ConnContext}
	go func() { _ = hs.Serve(ln) }()
	t.Cleanup(func() { _ = hs.Close() })
	return sock
}

type result struct {
	stdout, stderr string
	code           int
}

// run executes one CLI invocation the way main does, with stdin fed from
// `stdin` (so it is never a terminal) and stdout/stderr captured.
func run(t *testing.T, sock, stdin string, args ...string) result {
	t.Helper()
	outR, outW, _ := os.Pipe()
	errR, errW, _ := os.Pipe()
	inR, inW, _ := os.Pipe()
	_, _ = inW.WriteString(stdin)
	_ = inW.Close()
	oldOut, oldErr, oldIn := os.Stdout, os.Stderr, os.Stdin
	os.Stdout, os.Stderr, os.Stdin = outW, errW, inR
	defer func() { os.Stdout, os.Stderr, os.Stdin = oldOut, oldErr, oldIn }()

	var outBuf, errBuf bytes.Buffer
	done := make(chan struct{}, 2)
	go func() { _, _ = io.Copy(&outBuf, outR); done <- struct{}{} }()
	go func() { _, _ = io.Copy(&errBuf, errR); done <- struct{}{} }()

	t.Setenv("AEGIS_SOCKET", sock)
	code := Main("2.0.0-test")
	_ = outW.Close()
	_ = errW.Close()
	<-done
	<-done
	r := result{outBuf.String(), errBuf.String(), code}
	t.Logf("$ aegis %s  (exit %d)\n%s%s", strings.Join(args, " "), r.code, r.stdout, r.stderr)
	return r
}

func withArgs(t *testing.T, args []string) {
	t.Helper()
	old := os.Args
	os.Args = append([]string{"aegis"}, args...)
	t.Cleanup(func() { os.Args = old })
}

func aegis(t *testing.T, sock, stdin string, args ...string) result {
	t.Helper()
	withArgs(t, args)
	return run(t, sock, stdin, args...)
}

func mustOK(t *testing.T, r result) {
	t.Helper()
	if r.code != 0 {
		t.Fatalf("exit %d: %s", r.code, r.stderr)
	}
}

func mustFail(t *testing.T, r result, want string) {
	t.Helper()
	if r.code == 0 {
		t.Fatalf("expected failure, got exit 0:\n%s", r.stdout)
	}
	if !strings.Contains(r.stderr, want) {
		t.Fatalf("stderr %q does not contain %q", r.stderr, want)
	}
	if r.stdout != "" {
		t.Fatalf("error case wrote to stdout: %q", r.stdout)
	}
}

func TestCLICommandStructure(t *testing.T) {
	sock := startDaemon(t)

	mustFail(t, aegis(t, sock, "", "projects", "lst"), `unknown command "lst" for "aegis projects" (did you mean "list"?)`)
	// `aegis users <name>` looks the name up; a typo'd subcommand gets a hint.
	mustFail(t, aegis(t, sock, "", "users", "lst"), `did you mean 'aegis users list'?`)
	mustFail(t, aegis(t, sock, "", "user", "mtls", "bogus"), `unknown command "bogus"`)
	mustFail(t, aegis(t, sock, "", "status", "extra"), `takes no arguments`)
	mustFail(t, aegis(t, sock, "", "user", "show"), `missing <username>`)
	mustFail(t, aegis(t, sock, "", "user", "show", "a", "b"), `unexpected argument "b"`)
	mustOK(t, aegis(t, sock, "", "user")) // bare group: help, exit 0

	// --socket is not offered where it means nothing.
	if r := aegis(t, sock, "", "serve", "--help"); strings.Contains(r.stdout, "--json") {
		t.Fatalf("serve offers --json")
	}
	if r := aegis(t, sock, "", "restore", "--help"); strings.Contains(r.stdout, "--socket") {
		t.Fatalf("restore offers --socket")
	}
}

func TestCLIDaemonUnreachable(t *testing.T) {
	r := aegis(t, filepath.Join(t.TempDir(), "missing.sock"), "", "status")
	mustFail(t, r, "cannot reach the aegis daemon")
	if strings.Contains(r.stderr, "dial unix") {
		t.Fatalf("raw dial error leaked: %s", r.stderr)
	}
	// --json errors are JSON too.
	r = aegis(t, filepath.Join(t.TempDir(), "missing.sock"), "", "status", "--json")
	var e map[string]string
	if err := json.Unmarshal([]byte(r.stderr), &e); err != nil || e["error"] == "" {
		t.Fatalf("--json error not JSON: %q", r.stderr)
	}
}

func TestCLIUserFlows(t *testing.T) {
	sock := startDaemon(t)

	r := aegis(t, sock, "", "user", "list")
	mustOK(t, r)
	if strings.TrimSpace(r.stdout) != "No users." {
		t.Fatalf("empty list: %q", r.stdout)
	}

	mustOK(t, aegis(t, sock, "", "user", "add", "zz-cli-test"))
	r = aegis(t, sock, "", "user", "show", "zz-cli-test")
	mustOK(t, r)
	if !strings.Contains(r.stdout, "Groups: everyone") || !strings.Contains(r.stdout, "Status: enabled") {
		t.Fatalf("show output: %q", r.stdout)
	}
	mustFail(t, aegis(t, sock, "", "user", "edit", "zz-cli-test"), "nothing to change")
	mustFail(t, aegis(t, sock, "", "user", "edit", "zz-cli-test", "--groups", "ops,dev"), "group not found")
	mustOK(t, aegis(t, sock, "", "groups", "new", "ops", "--description", "Ops team"))
	mustOK(t, aegis(t, sock, "", "groups", "new", "dev"))
	mustOK(t, aegis(t, sock, "", "user", "edit", "zz-cli-test", "--groups", "ops,dev"))
	mustFail(t, aegis(t, sock, "", "groups", "delete", "ops", "--yes"), "assigned to 1 user")
	mustOK(t, aegis(t, sock, "", "groups", "list"))
	mustOK(t, aegis(t, sock, "", "groups", "show", "ops"))
	r = aegis(t, sock, "", "user", "disable", "zz-cli-test")
	mustOK(t, r)
	if strings.TrimSpace(r.stdout) != "Disabled user zz-cli-test" {
		t.Fatalf("disable output: %q", r.stdout)
	}
	mustOK(t, aegis(t, sock, "", "user", "enable", "zz-cli-test"))
	mustFail(t, aegis(t, sock, "", "user", "show", "nobody"), "error: user nobody not found")

	// mTLS: -o is required, output problems are caught before issuing.
	mustFail(t, aegis(t, sock, "", "user", "mtls", "issue", "zz-cli-test"), "-o is required")
	mustFail(t, aegis(t, sock, "", "user", "mtls", "issue", "zz-cli-test", "-o", t.TempDir(), "--format", "zip"), `unknown --format "zip"`)
	mustFail(t, aegis(t, sock, "", "user", "mtls", "issue", "zz-cli-test", "-o", filepath.Join(t.TempDir(), "x.p12"), "--format", "pem"), "can't hold --format pem")
	r = aegis(t, sock, "", "user", "show", "zz-cli-test")
	if !strings.Contains(r.stdout, "mTLS:   not set") {
		t.Fatalf("a failed issue still issued a cert: %q", r.stdout)
	}
	out := filepath.Join(t.TempDir(), "bundle")
	r = aegis(t, sock, "", "user", "mtls", "issue", "zz-cli-test", "-o", out)
	mustOK(t, r)
	for _, name := range []string{"zz-cli-test.p12", "zz-cli-test.crt", "zz-cli-test.key", "ca.pem"} {
		if _, err := os.Stat(filepath.Join(out, name)); err != nil {
			t.Fatalf("missing %s: %v", name, err)
		}
	}
	// --json with -o doesn't print the key it already wrote.
	r = aegis(t, sock, "", "user", "mtls", "rotate", "zz-cli-test", "-o", filepath.Join(t.TempDir(), "r.p12"), "--json")
	mustOK(t, r)
	if strings.Contains(r.stdout, "PRIVATE KEY") || strings.Contains(r.stdout, "p12_base64") {
		t.Fatalf("key material printed with -o: %s", r.stdout)
	}

	// Token.
	r = aegis(t, sock, "", "user", "token", "issue", "zz-cli-test", "--expires-days", "30")
	mustOK(t, r)
	if !strings.Contains(r.stdout, "  Token:   aeg_") || !strings.Contains(r.stdout, "  Expires: 20") {
		t.Fatalf("token output: %q", r.stdout)
	}
	mustFail(t, aegis(t, sock, "", "user", "token", "rotate", "zz-cli-test", "--expires-days", "99999"), "token expiry must be at most 3650 days")

	// SSO password from piped stdin; a typo'd user fails before any prompt.
	mustFail(t, aegis(t, sock, "correct-horse-battery\n", "user", "sso", "set-password", "nobody"), "user nobody not found")
	mustOK(t, aegis(t, sock, "correct-horse-battery\n", "user", "sso", "set-password", "zz-cli-test"))
	r = aegis(t, sock, "", "user", "sessions", "zz-cli-test")
	mustOK(t, r)
	if !strings.HasPrefix(r.stdout, "No active SSO sessions") {
		t.Fatalf("sessions output: %q", r.stdout)
	}

	// Destructive commands need --yes without a terminal.
	mustFail(t, aegis(t, sock, "", "user", "token", "revoke", "zz-cli-test"), "pass --yes")
	r = aegis(t, sock, "", "user", "token", "revoke", "zz-cli-test", "--yes", "--json")
	mustOK(t, r)
	var done map[string]any
	if err := json.Unmarshal([]byte(r.stdout), &done); err != nil || done["ok"] != true || done["action"] != "user.token.revoke" {
		t.Fatalf("revoke --json: %q", r.stdout)
	}

	mustOK(t, aegis(t, sock, "", "user", "list"))
	mustOK(t, aegis(t, sock, "", "user", "remove", "zz-cli-test", "--yes"))
}

func TestCLIProjectFlows(t *testing.T) {
	sock := startDaemon(t)

	mustOK(t, aegis(t, sock, "", "project", "list"))
	mustOK(t, aegis(t, sock, "", "groups", "new", "ops"))
	mustOK(t, aegis(t, sock, "", "groups", "new", "dev"))
	r := aegis(t, sock, "", "project", "add", "zz-cli-test", "--host", "zz-cli-test.example.com", "--upstream", "127.0.0.1:59999", "--auth", "mtls,token", "--groups", "ops,dev")
	mustOK(t, r)
	if strings.Contains(r.stdout, "\n  PROXY_SECRET=") || !strings.Contains(r.stdout, "\nPROXY_SECRET=") {
		t.Fatalf("env lines not paste-ready: %q", r.stdout)
	}
	r = aegis(t, sock, "", "project", "list")
	mustOK(t, r)
	if strings.Contains(r.stdout, "ashy") || !strings.Contains(r.stdout, "dev,ops") {
		t.Fatalf("list output: %q", r.stdout)
	}
	// Positional `aegis groups <name>` and `aegis groups edit` guard.
	r = aegis(t, sock, "", "groups", "ops")
	mustOK(t, r)
	if !strings.Contains(r.stdout, "Group ops") {
		t.Fatalf("groups <name>: %q", r.stdout)
	}
	mustFail(t, aegis(t, sock, "", "groups", "edit", "ops"), "nothing to change")
	for _, line := range strings.Split(strings.TrimRight(r.stdout, "\n"), "\n") {
		if len(line) > 80 {
			t.Fatalf("list wider than 80 columns: %q", line)
		}
	}
	mustOK(t, aegis(t, sock, "", "project", "show", "zz-cli-test.example.com"))
	mustFail(t, aegis(t, sock, "", "project", "edit", "zz-cli-test.example.com"), "nothing to change")
	mustOK(t, aegis(t, sock, "", "project", "edit", "zz-cli-test.example.com", "--upstream", "127.0.0.1:59998"))
	r = aegis(t, sock, "", "project", "env", "zz-cli-test.example.com")
	mustOK(t, r)
	if !strings.Contains(r.stdout, "AUTH_MODE=headers\nPROXY_SECRET=") || strings.Contains(r.stdout, "hidden") {
		t.Fatalf("project env: %q", r.stdout)
	}
	mustFail(t, aegis(t, sock, "", "project", "add", "x", "--host", "x.example.com", "--upstream", "127.0.0.1:1", "--ashy"), "unknown flag: --ashy")
	r = aegis(t, sock, "", "project", "disable", "zz-cli-test.example.com")
	mustOK(t, r)
	if strings.TrimSpace(r.stdout) != "Disabled project zz-cli-test" {
		t.Fatalf("disable output: %q", r.stdout)
	}
	mustFail(t, aegis(t, sock, "", "project", "show", "nope.example.com"), "project nope.example.com not found")
	mustFail(t, aegis(t, sock, "", "project", "remove", "zz-cli-test.example.com"), "pass --yes")
	mustOK(t, aegis(t, sock, "", "project", "remove", "zz-cli-test.example.com", "-y"))

	mustOK(t, aegis(t, sock, "", "status"))
	mustOK(t, aegis(t, sock, "", "ca", "info"))
	r = aegis(t, sock, "", "ca", "export", "--json")
	mustOK(t, r)
	if !strings.Contains(r.stdout, `"ca_pem"`) {
		t.Fatalf("ca export --json: %q", r.stdout)
	}
	mustOK(t, aegis(t, sock, "", "sso", "status"))
	mustFail(t, aegis(t, sock, "", "init", "sso", "--subdomain", "auth", "--ttl", "1m"), "session lifetime must be between 5 minutes and 90 days")
	mustOK(t, aegis(t, sock, "", "audit", "--limit", "5"))
	mustOK(t, aegis(t, sock, "", "logs", "policy"))
	mustOK(t, aegis(t, sock, "", "logs", "policy", "set", "--audit-ttl", "30", "--audit-max-mb", "20", "--log-ttl", "14", "--log-max-mb", "10", "--log-total-mb", "100"))
	mustOK(t, aegis(t, sock, "", "logs", "prune"))
	mustOK(t, aegis(t, sock, "", "logs", "--limit", "10"))
}

func TestCLISetupAndUserShortcuts(t *testing.T) {
	sock := startDaemon(t)

	// The two optional parts are independent; without a terminal every
	// question takes its default.
	ssoEnv := filepath.Join(t.TempDir(), "sso.env")
	r := aegis(t, sock, "", "init", "sso", "--env", ssoEnv)
	mustOK(t, r)
	if !strings.Contains(r.stdout, "SSO portal at https://auth.example.com") {
		t.Fatalf("init sso: %q", r.stdout)
	}
	raw, _ := os.ReadFile(ssoEnv)
	for _, want := range []string{"PORT=3200\n", "AUTH_MODE=proxy\n", "AUTH_SCOPE=.example.com\n", "PROXY_SECRET="} {
		if !strings.Contains(string(raw), want) {
			t.Fatalf("sso .env missing %q:\n%s", want, raw)
		}
	}
	mustOK(t, aegis(t, sock, "", "sso", "status"))

	panelEnv := filepath.Join(t.TempDir(), "panel.env")
	r = aegis(t, sock, "", "init", "webpanel", "--group", "ops", "--port", "3300", "--env", panelEnv)
	mustOK(t, r)
	if !strings.Contains(r.stdout, "Web panel at https://aegis.example.com") || !strings.Contains(r.stdout, "group ops") {
		t.Fatalf("init webpanel: %q", r.stdout)
	}
	raw, _ = os.ReadFile(panelEnv)
	if !strings.Contains(string(raw), "PORT=3300\n") || !strings.Contains(string(raw), "BACKEND_TOKEN=") {
		t.Fatalf("panel .env:\n%s", raw)
	}
	r = aegis(t, sock, "", "webpanel", "status")
	mustOK(t, r)
	if !strings.Contains(r.stdout, "groups: ops") {
		t.Fatalf("webpanel status: %q", r.stdout)
	}
	mustFail(t, aegis(t, sock, "", "init", "webpanel", "--group", "Bad Group!"), "invalid group")

	// users new: no terminal, so the name must be given.
	mustFail(t, aegis(t, sock, "", "users", "new"), "username is required (pass it as an argument")
	mustFail(t, aegis(t, sock, "", "users", "--auth", "sso"), "missing <username>")
	mustOK(t, aegis(t, sock, "", "users", "new", "zz-cli-test", "--groups", "ops"))
	// Clearing groups via `--groups ""` must empty the user's group list.
	mustOK(t, aegis(t, sock, "", "users", "edit", "zz-cli-test", "--groups", ""))
	r = aegis(t, sock, "", "users", "zz-cli-test", "--json")
	mustOK(t, r)
	if strings.Contains(r.stdout, `"ops"`) {
		t.Fatalf("expected --groups \"\" to clear user groups, got: %s", r.stdout)
	}
	mustOK(t, aegis(t, sock, "", "users", "edit", "zz-cli-test", "--groups", "ops"))
	r = aegis(t, sock, "", "users", "zz-cli-test")
	mustOK(t, r)
	if !strings.Contains(r.stdout, "User zz-cli-test") {
		t.Fatalf("users <name>: %q", r.stdout)
	}

	// --auth shortcuts.
	mustOK(t, aegis(t, sock, "correct-horse-battery\n", "users", "zz-cli-test", "--auth", "sso"))
	// --password-file - reads from stdin explicitly.
	mustOK(t, aegis(t, sock, "second-horse-battery\n", "users", "sso", "set-password", "zz-cli-test", "--password-file", "-"))
	r = aegis(t, sock, "", "users", "zz-cli-test", "--auth", "token")
	mustOK(t, r)
	if !strings.Contains(r.stdout, "Issued an API token") {
		t.Fatalf("--auth token: %q", r.stdout)
	}
	// A second token replaces the first only with confirmation.
	mustFail(t, aegis(t, sock, "", "users", "zz-cli-test", "--auth", "token"), "pass --yes")
	r = aegis(t, sock, "", "users", "zz-cli-test", "--auth", "token", "--yes")
	mustOK(t, r)
	if !strings.Contains(r.stdout, "Rotated an API token") {
		t.Fatalf("--auth token --yes: %q", r.stdout)
	}
	mustFail(t, aegis(t, sock, "", "users", "zz-cli-test", "--auth", "mtls"), "-o is required")
	out := filepath.Join(t.TempDir(), "b")
	r = aegis(t, sock, "", "users", "zz-cli-test", "--auth", "mtls", "-o", out)
	mustOK(t, r)
	if !strings.Contains(r.stdout, ".p12 password:") {
		t.Fatalf("mtls default format should print .p12 password: %q", r.stdout)
	}
	if _, err := os.Stat(filepath.Join(out, "zz-cli-test.p12")); err != nil {
		t.Fatalf("mtls bundle: %v", err)
	}
	// --format pem writes only PEM files and must not print a .p12 password line.
	pemOut := filepath.Join(t.TempDir(), "pem")
	r = aegis(t, sock, "", "users", "mtls", "rotate", "zz-cli-test", "-o", pemOut, "--format", "pem")
	mustOK(t, r)
	if strings.Contains(r.stdout, ".p12 password") {
		t.Fatalf("--format pem should not print .p12 password: %q", r.stdout)
	}
	if _, err := os.Stat(filepath.Join(pemOut, "zz-cli-test.crt")); err != nil {
		t.Fatalf("pem cert: %v", err)
	}
	if _, err := os.Stat(filepath.Join(pemOut, "zz-cli-test.p12")); !os.IsNotExist(err) {
		t.Fatalf("--format pem should not write .p12, stat err=%v", err)
	}
	mustFail(t, aegis(t, sock, "", "users", "zz-cli-test", "--auth", "kerberos"), `unknown --auth "kerberos"`)
	r = aegis(t, sock, "", "users", "zz-cli-test")
	if !strings.Contains(r.stdout, "mTLS:   active") || !strings.Contains(r.stdout, "Token:  active") || !strings.Contains(r.stdout, "SSO:    active") {
		t.Fatalf("credentials after --auth: %q", r.stdout)
	}

	mustOK(t, aegis(t, sock, "", "users", "remove", "zz-cli-test", "--yes"))
	mustOK(t, aegis(t, sock, "", "webpanel", "remove", "--yes"))
	mustOK(t, aegis(t, sock, "", "sso", "remove", "--yes"))
}

func TestCLIProjectNamesAndChanges(t *testing.T) {
	sock := startDaemon(t)
	mustOK(t, aegis(t, sock, "", "groups", "new", "ops"))

	// What `projects add` needs is named when it can't be asked for.
	mustFail(t, aegis(t, sock, "", "projects", "add"), "missing <name>")
	mustFail(t, aegis(t, sock, "", "projects", "paths"), "missing <name-or-domain>")
	mustFail(t, aegis(t, sock, "", "projects", "add", "a", "b"), `unexpected argument "b"`)
	mustFail(t, aegis(t, sock, "", "projects", "add", "x"), "--upstream is required")
	r := aegis(t, sock, "", "projects", "add", "My Grafana", "--host", "grafana.example.com", "--upstream", "127.0.0.1:3000", "--auth", "mtls", "--groups", "ops")
	mustOK(t, r)
	if !strings.Contains(r.stderr, "nobody in ops has a credential") {
		t.Fatalf("no warning about a project nobody can open: %q", r.stderr)
	}

	// Domain, name in any case and first label all find it.
	for _, name := range []string{"grafana.example.com", "my grafana", "grafana"} {
		mustOK(t, aegis(t, sock, "", "projects", "show", name))
	}
	mustOK(t, aegis(t, sock, "", "projects", "grafana"))
	mustFail(t, aegis(t, sock, "", "projects", "edit", "nope", "--auth", "sso"), "project nope not found (projects: My Grafana)")
	mustFail(t, aegis(t, sock, "", "projects", "edit", "grafana", "--auth"), "--auth needs a value: public, or any of mtls,sso,token")

	// Enabling --auth sso works even without setting up the optional SSO portal (HTTP Basic Auth fallback).
	r = aegis(t, sock, "", "projects", "edit", "grafana", "--auth", "mtls,sso")
	mustOK(t, r)
	if !strings.Contains(r.stdout, "mtls -> mtls+sso") {
		t.Fatalf("edit output: %q / %q", r.stdout, r.stderr)
	}
	r = aegis(t, sock, "", "projects", "edit", "grafana", "--auth", "mtls,sso")
	mustOK(t, r)
	if !strings.HasPrefix(r.stdout, "No change:") {
		t.Fatalf("repeated edit: %q", r.stdout)
	}
	// The domains are a list in no order, which can be empty.
	for _, step := range []struct{ flags, want string }{
		{"--add-domain g.example.com,grafana.example.com", "grafana.example.com -> g.example.com,grafana.example.com"},
		{"--domains grafana.example.com,g.example.com", "No change"},
		{"--add-domain h.example.com --remove-domain grafana.example.com", "-> g.example.com,h.example.com"},
		{"--domains=", "g.example.com,h.example.com -> none"},
		{"--host grafana.example.com", "none -> grafana.example.com"}, // as it was called
	} {
		r = aegis(t, sock, "", append([]string{"projects", "edit", "my grafana"}, strings.Fields(step.flags)...)...)
		mustOK(t, r)
		if !strings.Contains(strings.ReplaceAll(r.stdout, ", ", ","), step.want) {
			t.Fatalf("%s: %q", step.flags, r.stdout)
		}
		if none := strings.Contains(r.stderr, "has no domains"); none != (step.flags == "--domains=") {
			t.Fatalf("%s: %q", step.flags, r.stderr)
		}
	}
	mustFail(t, aegis(t, sock, "", "projects", "edit", "grafana", "--remove-domain", "x.example.com"), "x.example.com is not a domain of My Grafana")
	mustOK(t, aegis(t, sock, "", "projects", "add", "idle", "--upstream", "127.0.0.1:3001", "--auth", "public"))
	r = aegis(t, sock, "", "projects", "list")
	mustOK(t, r)
	if !strings.Contains(r.stdout, "idle") || !strings.Contains(r.stdout, "none") {
		t.Fatalf("list: %q", r.stdout)
	}
	// Adding and later removing the optional SSO portal succeeds even while grafana uses sso.
	mustOK(t, aegis(t, sock, "", "init", "sso", "--env", filepath.Join(t.TempDir(), "sso.env")))
	mustOK(t, aegis(t, sock, "", "sso", "remove", "--yes"))
}

func TestCLISetupKeepsLaterEdits(t *testing.T) {
	sock := startDaemon(t)
	env := filepath.Join(t.TempDir(), "x.env")

	mustOK(t, aegis(t, sock, "", "init", "webpanel", "--subdomain", "panel", "--port", "3300", "--group", "ops", "--env", env))
	mustOK(t, aegis(t, sock, "", "init", "sso", "--subdomain", "login", "--ttl", "24h", "--env", env))
	mustOK(t, aegis(t, sock, "", "projects", "edit", "panel", "--auth", "mtls,sso"))
	mustOK(t, aegis(t, sock, "", "init", "webpanel", "--env", env))
	r := aegis(t, sock, "", "projects", "show", "panel")
	mustOK(t, r)
	for _, want := range []string{"mtls+sso", "127.0.0.1:3300", "ops"} {
		if !strings.Contains(r.stdout, want) {
			t.Fatalf("init webpanel again lost %q: %s", want, r.stdout)
		}
	}
	r = aegis(t, sock, "", "init", "sso", "--env", env)
	mustOK(t, r)
	if !strings.Contains(r.stdout, "https://login.example.com") || strings.Contains(r.stdout, "7 days") {
		t.Fatalf("init sso again lost its settings: %s", r.stdout)
	}
}

func TestFindProject(t *testing.T) {
	projects := []projectItemResp{
		{Project: store.Project{ID: 1, Name: "one", Domains: []string{"app.example.com", "uno.example.org"}}},
		{Project: store.Project{ID: 2, Name: "two", Domains: []string{"app.example.org"}}},
		{Project: store.Project{ID: 3, Name: "none"}},
		{Project: store.Project{ID: 4, Name: "404"}},
		{Project: store.Project{ID: 5, Name: "twin"}},
		{Project: store.Project{ID: 6, Name: "Twin", Domains: []string{"twin.example.org"}}},
	}
	for typed, want := range map[string]string{
		"uno.example.org": "one", "APP.example.org": "two", "TWO": "two", "uno": "one", "none": "none", "3": "none",
		"404": "4", "twin.example.org": "6",
	} {
		if got, ok := findProject(projects, typed); !ok || got != want {
			t.Errorf("%s: %q %v, want %q", typed, got, ok, want)
		}
	}
	for _, typed := range []string{"app", "twin", "nope", ""} {
		if got, ok := findProject(projects, typed); ok {
			t.Errorf("%q picked %s", typed, got)
		}
	}
}

func TestTickedFirst(t *testing.T) {
	in := []choice{{"SSO", "sso"}, {"mTLS", "mtls"}, {"Token", "token"}}
	got := tickedFirst(in, map[string]bool{"mtls": true})
	if got[0].value != "mtls" || got[1].value != "sso" || got[2].value != "token" {
		t.Fatalf("order: %v", got)
	}
	if in[0].value != "sso" {
		t.Fatal("input reordered")
	}
}
