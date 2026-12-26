package cli

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"

	"github.com/noblephox/aegis/internal/backup"
	"github.com/noblephox/aegis/internal/daemon"
	"github.com/noblephox/aegis/internal/store"
)

func TestInitWebpanelAgainKeepsWhatIsNotNamed(t *testing.T) {
	sock := startDaemon(t)
	env := filepath.Join(t.TempDir(), "x.env")
	mustOK(t, aegis(t, sock, "", "init", "webpanel", "--env", env))
	mustOK(t, aegis(t, sock, "", "groups", "new", "ops"))
	mustOK(t, aegis(t, sock, "", "projects", "edit", "aegis", "--groups", "sudo,ops", "--upstream", "http://127.0.0.1:3111"))
	mustOK(t, aegis(t, sock, "", "projects", "disable", "aegis"))

	panel := func() store.Project {
		t.Helper()
		var out struct {
			Project store.Project `json:"project"`
		}
		r := aegis(t, sock, "", "projects", "show", "aegis", "--json")
		mustOK(t, r)
		if err := json.Unmarshal([]byte(r.stdout), &out); err != nil {
			t.Fatal(err)
		}
		return out.Project
	}
	r := aegis(t, sock, "", "init", "webpanel", "--env", env)
	mustOK(t, r)
	p := panel()
	if !slices.Equal(p.Groups, []string{"ops", "sudo"}) || p.Enabled || p.Upstream != "http://127.0.0.1:3111" {
		t.Fatalf("init webpanel changed what was not named: groups %v, enabled %v, upstream %s", p.Groups, p.Enabled, p.Upstream)
	}
	if !strings.Contains(r.stdout, "ops, sudo") || !strings.Contains(r.stdout, "disabled") {
		t.Fatalf("output does not tell the groups and the status: %s", r.stdout)
	}
	if raw, _ := os.ReadFile(env); !strings.Contains(string(raw), "PORT=3111\n") {
		t.Fatalf(".env: %s", raw)
	}

	// What is named does change, and only that.
	mustOK(t, aegis(t, sock, "", "init", "webpanel", "--env", env, "--port", "3222"))
	if p = panel(); p.Upstream != "127.0.0.1:3222" || len(p.Groups) != 2 || p.Enabled {
		t.Fatalf("--port: %+v", p)
	}
	mustOK(t, aegis(t, sock, "", "init", "webpanel", "--env", env, "--group", "ops"))
	if p = panel(); !slices.Equal(p.Groups, []string{"ops"}) || p.Upstream != "127.0.0.1:3222" {
		t.Fatalf("--group: %+v", p)
	}
	// A panel nobody may open stays closed.
	mustOK(t, aegis(t, sock, "", "projects", "edit", "aegis", "--groups", ""))
	mustOK(t, aegis(t, sock, "", "init", "webpanel", "--env", env))
	if p = panel(); len(p.Groups) != 0 {
		t.Fatalf("groups came back: %v", p.Groups)
	}
}

func TestInitSSOAfterRemoveKeepsSettings(t *testing.T) {
	sock := startDaemon(t)
	env := filepath.Join(t.TempDir(), "x.env")
	mustOK(t, aegis(t, sock, "", "init", "sso", "--subdomain", "login", "--port", "3444", "--ttl", "90m", "--env", env))
	mustOK(t, aegis(t, sock, "", "sso", "remove", "-y"))
	mustOK(t, aegis(t, sock, "", "init", "sso", "--env", env))
	var cfg store.SSOConfig
	if err := NewClient(sock).DoJSON(context.Background(), http.MethodGet, "/api/v1/sso", nil, &cfg); err != nil {
		t.Fatal(err)
	}
	if cfg.Host != "login.example.com" || cfg.PortalPort != 3444 || cfg.SessionTTLSec != 5400 {
		t.Fatalf("settings lost: %+v", cfg)
	}
}

func TestCARotateTwiceIsRefused(t *testing.T) {
	sock := startDaemon(t)
	mustOK(t, aegis(t, sock, "", "users", "new", "alice"))
	mustOK(t, aegis(t, sock, "", "users", "alice", "--auth", "mtls", "-o", t.TempDir()))
	hasCert := func() bool { return strings.Contains(aegis(t, sock, "", "users", "alice").stdout, "mTLS:   active") }

	mustOK(t, aegis(t, sock, "", "ca", "rotate"))
	r := aegis(t, sock, "", "ca", "rotate")
	mustFail(t, r, "already running")
	for _, want := range []string{"alice", "ca rotate --finish", "--force"} {
		if !strings.Contains(r.stderr, want) {
			t.Fatalf("refusal does not say %q: %s", want, r.stderr)
		}
	}
	// The way to go on is explicit, and asks.
	mustFail(t, aegis(t, sock, "", "ca", "rotate", "--force"), "pass --yes")
	if !hasCert() {
		t.Fatal("certificate gone without a yes")
	}
	r = aegis(t, sock, "", "ca", "rotate", "--force", "-y")
	mustOK(t, r)
	if hasCert() || !strings.Contains(r.stdout, "need a new certificate: alice") {
		t.Fatalf("--force: %s", r.stdout)
	}
	mustOK(t, aegis(t, sock, "", "ca", "rotate", "--finish", "-y"))
	mustFail(t, aegis(t, sock, "", "ca", "rotate", "--finish", "-y"), "no retiring CA")
	mustOK(t, aegis(t, sock, "", "ca", "rotate"))
}

func TestEditSendsOnlyWhatChanges(t *testing.T) {
	sock := startDaemon(t)
	mustOK(t, aegis(t, sock, "", "groups", "new", "ops"))
	mustOK(t, aegis(t, sock, "", "projects", "add", "x", "--host", "x.example.com", "--upstream", "127.0.0.1:1", "--auth", "mtls", "-g", "ops"))
	mustOK(t, aegis(t, sock, "", "projects", "edit", "x", "--note", "hello"))
	mustOK(t, aegis(t, sock, "", "projects", "disable", "x"))
	r := aegis(t, sock, "", "audit", "--limit", "2")
	mustOK(t, r)
	if !strings.Contains(r.stdout, "note: none -> hello\n") || !strings.Contains(r.stdout, "enabled: yes -> no\n") {
		t.Fatalf("audit: %s", r.stdout)
	}
}

func TestInitSSOWaitsForThePortal(t *testing.T) {
	sock := startDaemon(t)
	env := filepath.Join(t.TempDir(), "x.env")
	r := aegis(t, sock, "", "init", "sso", "--env", env)
	mustOK(t, r)
	if !strings.Contains(r.stdout, "waiting for the portal") || !strings.Contains(r.stdout, "takes over by itself") {
		t.Fatalf("init sso: %s", r.stdout)
	}
	for _, args := range [][]string{{"sso", "status"}, {"status"}} {
		if r = aegis(t, sock, "", args...); !strings.Contains(r.stdout, "does not answer yet") || !strings.Contains(r.stdout, "docker compose up -d") {
			t.Fatalf("%v: %s", args, r.stdout)
		}
	}
	mustOK(t, aegis(t, sock, "", "init", "sso", "--env", env, "--no-wait"))
	if r = aegis(t, sock, "", "sso", "status"); !strings.Contains(r.stdout, "SSO portal: enabled") {
		t.Fatalf("--no-wait: %s", r.stdout)
	}
}

func TestSavedWhileCaddyIsAway(t *testing.T) {

	srv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("X-Aegis-Caddy", "waiting")
		w.WriteHeader(http.StatusNoContent)
	})}
	sock := filepath.Join(t.TempDir(), "s")
	ln, err := net.Listen("unix", sock)
	if err != nil {
		t.Skip(err) // path too long on this system
	}
	go func() { _ = srv.Serve(ln) }()
	defer srv.Close()
	r := aegis(t, sock, "", "users", "remove", "x", "-y")
	mustOK(t, r)
	if !strings.Contains(r.stderr, "saved, but Caddy has not taken it yet") {
		t.Fatalf("no warning: %q", r.stderr)
	}
}

func TestCustomTokenNotInArguments(t *testing.T) {
	sock := startDaemon(t)
	mustOK(t, aegis(t, sock, "", "users", "new", "bot"))
	const a, b, c = "from-stdin-from-stdin-1234", "from-a-file-from-a-file-1234", "on-the-command-line-123456"
	r := aegis(t, sock, a+"\n", "users", "token", "issue", "bot", "--custom", "-")
	mustOK(t, r)
	if !strings.Contains(r.stdout, a) || r.stderr != "" {
		t.Fatalf("--custom -: %q %q", r.stdout, r.stderr)
	}
	file := filepath.Join(t.TempDir(), "token")
	_ = os.WriteFile(file, []byte(b+"\n"), 0o600)
	r = aegis(t, sock, "", "users", "bot", "--auth", "token", "--custom-file", file, "-y")
	mustOK(t, r)
	if !strings.Contains(r.stdout, b) || r.stderr != "" {
		t.Fatalf("--custom-file: %q %q", r.stdout, r.stderr)
	}
	r = aegis(t, sock, "", "users", "token", "rotate", "bot", "--custom", c)
	mustOK(t, r)
	if !strings.Contains(r.stdout, c) || !strings.Contains(r.stderr, "process list") {
		t.Fatalf("--custom <token>: %q %q", r.stdout, r.stderr)
	}
	mustFail(t, aegis(t, sock, "", "users", "token", "rotate", "bot", "--custom", c, "--custom-file", file), "not both")
}

func TestOutputNeverReplacesADevice(t *testing.T) {
	sock := startDaemon(t)
	// A folder stands in for the device: neither is a normal file.
	dir := t.TempDir()
	for _, args := range [][]string{
		{"ca", "export", "-o", dir},
		{"backup", "-o", dir},
		{"init", "sso", "--env", dir},
		{"init", "webpanel", "--env", dir},
	} {
		mustFail(t, aegis(t, sock, "a passphrase\n", args...), "is not a normal file")
	}
	if r := aegis(t, sock, "", "sso", "status"); !strings.Contains(r.stdout, "not set up") {
		t.Fatalf("a refused init sso still set the portal up: %s", r.stdout)
	}
}

func TestEditWarnsAboutUpstream(t *testing.T) {
	sock := startDaemon(t)
	mustOK(t, aegis(t, sock, "", "projects", "add", "x", "--host", "x.example.com", "--upstream", "127.0.0.1:1", "--auth", "public"))
	r := aegis(t, sock, "", "projects", "edit", "x", "--upstream", "10.1.2.3:80")
	mustOK(t, r)
	if !strings.Contains(r.stderr, "not a loopback address") {
		t.Fatalf("no warning: %q", r.stderr)
	}
}

// makeData sets up a data directory for domain and returns a backup of it.
func makeData(t *testing.T, dir, domain string) []byte {
	t.Helper()
	st, _, _, err := daemon.Bootstrap(context.Background(), daemon.Options{DataDir: dir, Domain: domain})
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	blob, err := backup.Create(context.Background(), st, dir, "a passphrase")
	if err != nil {
		t.Fatal(err)
	}
	return blob
}

func TestRestoreKeepsPresentData(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "aegis")
	file := filepath.Join(root, "b.enc")
	_ = os.WriteFile(file, makeData(t, filepath.Join(root, "old"), "old.example.com"), 0o600)
	makeData(t, dir, "new.example.com")
	oldKey, _ := os.ReadFile(filepath.Join(dir, "ca.key"))
	args := []string{"restore", file, "--data-dir", dir}
	kept := func() []string { m, _ := filepath.Glob(dir + "-before-restore-*"); return m }

	r := aegis(t, "", "a passphrase\n", args...)
	mustFail(t, r, "replace the data of new.example.com")
	if !strings.Contains(r.stderr, "the backup of old.example.com") || !strings.Contains(r.stderr, "--yes") {
		t.Fatalf("question: %s", r.stderr)
	}
	mustFail(t, aegis(t, "", "wrong passphrase\n", append(args, "-y")...), "wrong passphrase")
	if existingDomain(dir) != "new.example.com" || len(kept()) != 0 {
		t.Fatal("data touched without a yes")
	}

	r = aegis(t, "", "a passphrase\n", append(args, "-y")...)
	mustOK(t, r)
	if d := existingDomain(dir); d != "old.example.com" {
		t.Fatalf("restored domain %q", d)
	}
	if len(kept()) != 1 || !strings.Contains(r.stdout, kept()[0]) {
		t.Fatalf("former data: %v\n%s", kept(), r.stdout)
	}
	if d := existingDomain(kept()[0]); d != "new.example.com" {
		t.Fatalf("kept domain %q", d)
	}
	if k, _ := os.ReadFile(filepath.Join(kept()[0], "ca.key")); string(k) != string(oldKey) {
		t.Fatal("kept CA key differs")
	}
	if fi, _ := os.Stat(kept()[0]); fi.Mode().Perm() != 0o710 {
		t.Fatalf("kept folder is %o", fi.Mode().Perm())
	}
	if !strings.Contains(r.stdout, "systemctl enable --now aegis") {
		t.Fatalf("does not say how to start: %s", r.stdout)
	}
}

func TestRestoreRefusesWhileInUse(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("looks in /proc")
	}
	root := t.TempDir()
	dir := filepath.Join(root, "aegis")
	file := filepath.Join(root, "b.enc")
	_ = os.WriteFile(file, makeData(t, dir, "example.com"), 0o600)
	db, err := os.Open(filepath.Join(dir, "aegis.db"))
	if err != nil {
		t.Fatal(err)
	}
	holder := exec.Command("sleep", "60")
	holder.ExtraFiles = []*os.File{db}
	if err := holder.Start(); err != nil {
		t.Fatal(err)
	}
	_ = db.Close()
	defer func() { _ = holder.Process.Kill(); _ = holder.Wait() }()
	mustFail(t, aegis(t, "", "a passphrase\n", "restore", file, "--data-dir", dir, "-y"), "aegis is running; stop it first")
}

func TestSSOEnvPrintsWhatSetupWrote(t *testing.T) {
	sock := startDaemon(t)
	if r := aegis(t, sock, "", "sso", "env"); r.code == 0 || !strings.Contains(r.stderr, "aegis init sso") {
		t.Fatalf("without a portal: %+v", r)
	}
	file := filepath.Join(t.TempDir(), "sso.env")
	mustOK(t, aegis(t, sock, "", "init", "sso", "--env", file))
	want, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	r := aegis(t, sock, "", "sso", "env")
	mustOK(t, r)
	if !strings.Contains(r.stdout, "PROXY_SECRET=") || r.stdout != string(want) {
		t.Fatalf("printed %q, setup wrote %q", r.stdout, want)
	}
}
