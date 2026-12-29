package cli

import (
	"encoding/json"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

// fakeDocker puts a `docker` on PATH that notes its arguments, and fails when
// they contain the word in the file "fail".
func fakeDocker(t *testing.T) (dir string, calls func() string) {
	t.Helper()
	dir = t.TempDir()
	script := `#!/bin/sh
echo "$*" >> "` + dir + `/calls"
if [ -s "` + dir + `/fail" ]; then
  case "$*" in *"$(cat "` + dir + `/fail")"*) echo "manifest unknown" >&2; exit 1;; esac
fi
`
	if err := os.WriteFile(filepath.Join(dir, "docker"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	return dir, func() string { raw, _ := os.ReadFile(filepath.Join(dir, "calls")); return string(raw) }
}

// healthyPort is a port where something answers /healthz.
func healthyPort(t *testing.T) (port string, stop func()) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	srv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(200) })}
	go func() { _ = srv.Serve(ln) }()
	t.Cleanup(func() { _ = srv.Close() })
	return strconv.Itoa(ln.Addr().(*net.TCPAddr).Port), func() { _ = srv.Close() }
}

func moduleState(t *testing.T, sock, id string) moduleStatus {
	t.Helper()
	r := aegis(t, sock, "", "modules", "list", "--json")
	mustOK(t, r)
	var out struct {
		Modules []moduleStatus `json:"modules"`
	}
	if err := json.Unmarshal([]byte(r.stdout), &out); err != nil {
		t.Fatal(err)
	}
	for _, m := range out.Modules {
		if m.ID == id {
			return m
		}
	}
	t.Fatalf("no module %s", id)
	return moduleStatus{}
}

func TestModuleLifecycle(t *testing.T) {
	for _, c := range []struct{ id, folder, secret, host string }{
		{"panel", "aegis-frontend", "BACKEND_TOKEN=", "aegis.example.com"},
		{"sso", "aegis-sso", "AUTH_SCOPE=", "auth.example.com"},
	} {
		t.Run(c.id, func(t *testing.T) {
			sock := startDaemon(t)
			opt := t.TempDir()
			t.Setenv("AEGIS_MODULES_DIR", opt)
			_, calls := fakeDocker(t)
			port, stop := healthyPort(t)
			dir := filepath.Join(opt, c.folder)

			if m := moduleState(t, sock, c.id); m.State != stateNotInstalled {
				t.Fatalf("before: %+v", m)
			}
			r := aegis(t, sock, "", "modules", "install", c.id, "--port", port)
			mustOK(t, r)
			if strings.Contains(r.stdout, "Start it:") {
				t.Fatalf("tells to start what runs: %s", r.stdout)
			}
			env, _ := os.ReadFile(filepath.Join(dir, ".env"))
			for _, want := range []string{"PORT=" + port, "PROXY_SECRET=", c.secret, "IMAGE_TAG=latest"} {
				if !strings.Contains(string(env), want) {
					t.Fatalf(".env lacks %s: %s", want, env)
				}
			}
			if fi, _ := os.Stat(filepath.Join(dir, ".env")); fi.Mode().Perm() != 0o600 {
				t.Fatalf(".env mode %v", fi.Mode())
			}
			if got := calls(); !strings.Contains(got, "pull --quiet") || !strings.Contains(got, "compose up -d") {
				t.Fatalf("docker calls: %s", got)
			}
			if m := moduleState(t, sock, c.id); m.Host != c.host || m.Dir != dir || (c.id == "panel" && m.State != stateRunning) {
				t.Fatalf("after install: %+v", m)
			}

			// An own compose file stays when it is installed again.
			compose := filepath.Join(dir, "docker-compose.yml")
			if err := os.WriteFile(compose, []byte("mine"), 0o644); err != nil {
				t.Fatal(err)
			}
			mustOK(t, aegis(t, sock, "", "modules", "install", c.id))
			if raw, _ := os.ReadFile(compose); string(raw) != "mine" {
				t.Fatal("compose file was replaced")
			}

			stop()
			if m := moduleState(t, sock, c.id); m.State != stateStopped || m.Detail == "" {
				t.Fatalf("stopped: %+v", m)
			}
			mustFail(t, aegis(t, sock, "", "modules", "remove", c.id), "pass --yes")
			mustOK(t, aegis(t, sock, "", "modules", "remove", c.id, "-y"))
			if !strings.Contains(calls(), "compose down") || moduleState(t, sock, c.id).State != stateNotInstalled {
				t.Fatalf("not removed: %s", calls())
			}
			mustFail(t, aegis(t, sock, "", "modules", "remove", c.id, "-y"), "is not installed")
		})
	}
}

func TestModuleInstallWithoutImageChangesNothing(t *testing.T) {
	sock := startDaemon(t)
	opt := t.TempDir()
	t.Setenv("AEGIS_MODULES_DIR", opt)
	bin, _ := fakeDocker(t)
	_ = os.WriteFile(filepath.Join(bin, "fail"), []byte("pull"), 0o644)
	mustFail(t, aegis(t, sock, "", "modules", "install", "panel"), "manifest unknown")
	if m := moduleState(t, sock, "panel"); m.State != stateNotInstalled {
		t.Fatalf("registered without an image: %+v", m)
	}
	if left, _ := os.ReadDir(opt); len(left) != 0 {
		t.Fatalf("left behind: %v", left)
	}
}

func TestModuleUpdate(t *testing.T) {
	sock := startDaemon(t)
	opt := t.TempDir()
	t.Setenv("AEGIS_MODULES_DIR", opt)
	bin, calls := fakeDocker(t)
	port, _ := healthyPort(t)
	mustFail(t, aegis(t, sock, "", "modules", "update", "panel"), "is not installed")
	mustOK(t, aegis(t, sock, "", "modules", "update"))
	mustOK(t, aegis(t, sock, "", "modules", "install", "panel", "--port", port))
	env := filepath.Join(opt, "aegis-frontend", ".env")
	if err := upsertEnvFile(env, map[string]string{"IMAGE_TAG": "v2.0.0"}, nil); err != nil {
		t.Fatal(err)
	}
	// Without the new image the old one stays.
	_ = os.WriteFile(filepath.Join(bin, "fail"), []byte("compose pull"), 0o644)
	mustFail(t, aegis(t, sock, "", "modules", "update"), "stays as it was")
	if v := readEnvValue(env, "IMAGE_TAG"); v != "v2.0.0" {
		t.Fatalf("tag after a failed update: %s", v)
	}
	_ = os.Remove(filepath.Join(bin, "fail"))
	mustOK(t, aegis(t, sock, "", "modules", "update"))
	if v := readEnvValue(env, "IMAGE_TAG"); v != "latest" || !strings.Contains(calls(), "compose pull") {
		t.Fatalf("not updated: %s", v)
	}
}

func TestModuleThatDoesNotAnswer(t *testing.T) {
	sock := startDaemon(t)
	t.Setenv("AEGIS_MODULES_DIR", t.TempDir())
	fakeDocker(t)
	port, stop := healthyPort(t)
	stop()
	old := startWait
	startWait = 300 * time.Millisecond
	defer func() { startWait = old }()
	mustFail(t, aegis(t, sock, "", "modules", "install", "panel", "--port", port), "does not answer")
}

func TestModuleNames(t *testing.T) {
	sock := startDaemon(t)
	mustFail(t, aegis(t, sock, "", "modules", "remove", "tunnel", "-y"), "is not installed")
	mustFail(t, aegis(t, sock, "", "modules", "remove", "nope", "-y"), "unknown module")
	if m := moduleState(t, sock, "tunnel"); m.State != stateNotInstalled {
		t.Fatalf("%+v", m)
	}
}

func TestImageTag(t *testing.T) {
	for in, want := range map[string]string{"v2.3.0": "v2.3.0", "v2.3.0-rc.1": "v2.3.0-rc.1", "2.0.0-dev": "latest", "": "latest"} {
		if got := imageTag(in); got != want {
			t.Errorf("imageTag(%q) = %q, want %q", in, got, want)
		}
	}
}
