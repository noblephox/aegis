package api

import (
	"bytes"
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/noblephox/aegis/internal/auth"
	"github.com/noblephox/aegis/internal/caddy"
	"github.com/noblephox/aegis/internal/store"
)

// A client that disconnects while Caddy reloads must not leave the database
// and the Caddy config disagreeing, whether the reload then works or fails.
func TestClientDisconnectDuringReloadKeepsDBAndCaddyInSync(t *testing.T) {
	for _, tc := range []struct {
		name       string
		reloadCode int
		wantMode   string
	}{
		{"reload succeeds", http.StatusOK, store.AuthModeProtected},
		{"reload fails", http.StatusBadRequest, store.AuthModePublic},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := context.Background()
			dir := t.TempDir()
			st, err := store.Open(filepath.Join(dir, "aegis.db"))
			if err != nil {
				t.Fatal(err)
			}
			defer st.Close()
			if err := st.SetSetting(ctx, store.SettingDomain, "example.com"); err != nil {
				t.Fatal(err)
			}
			if _, err := st.CreateGroup(ctx, "ops", ""); err != nil {
				t.Fatal(err)
			}

			// Short path: macOS limits Unix socket paths to 104 bytes.
			sockDir, err := os.MkdirTemp("/tmp", "aegis-*")
			if err != nil {
				t.Fatal(err)
			}
			defer os.RemoveAll(sockDir)
			sock := filepath.Join(sockDir, "c.sock")
			ln, err := net.Listen("unix", sock)
			if err != nil {
				t.Fatal(err)
			}
			var onReload atomic.Pointer[func() int]
			fakeCaddy := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				if fn := onReload.Load(); fn != nil {
					w.WriteHeader((*fn)())
				}
			})}
			go func() { _ = fakeCaddy.Serve(ln) }()
			defer fakeCaddy.Close()

			caddyfile := filepath.Join(dir, "Caddyfile")
			if err := os.WriteFile(caddyfile, []byte("# test\n"), 0o600); err != nil {
				t.Fatal(err)
			}
			managed := filepath.Join(dir, "managed")
			client := caddy.NewClient(sock)
			srv := NewServer(Config{
				DataDir: dir, ListenAddr: "127.0.0.1:18081", ListenPort: 18081,
				InternalSecret: "int-sec", BackendToken: "tok",
			}, st, client, caddy.NewSyncer(caddyfile, managed, client, false), auth.NewVerifier(st, "int-sec"), nil)

			do := func(ctx context.Context, method, path, body string) {
				req := httptest.NewRequest(method, path, bytes.NewBufferString(body)).WithContext(ctx)
				srv.managementHandler().ServeHTTP(httptest.NewRecorder(), req)
			}
			do(ctx, http.MethodPost, "/api/v1/projects",
				`{"name":"App","domain":"app.example.com","upstream":"127.0.0.1:3000","auth_mode":"public"}`)

			reqCtx, disconnect := context.WithCancel(ctx)
			defer disconnect()
			reload := func() int {
				disconnect()
				return tc.reloadCode
			}
			onReload.Store(&reload)
			do(reqCtx, http.MethodPut, "/api/v1/projects/app.example.com",
				`{"name":"App","domain":"app.example.com","upstream":"127.0.0.1:3000","auth_mode":"protected","token_enabled":true,"groups":["ops"]}`)

			p, err := st.GetProjectByDomain(ctx, "app.example.com")
			if err != nil {
				t.Fatal(err)
			}
			if p.AuthMode != tc.wantMode {
				t.Errorf("database auth_mode = %s, want %s", p.AuthMode, tc.wantMode)
			}
			raw, err := os.ReadFile(filepath.Join(managed, "10-projects.caddy"))
			if err != nil {
				t.Fatal(err)
			}
			if got, want := strings.Contains(string(raw), "forward_auth"), tc.wantMode == store.AuthModeProtected; got != want {
				t.Errorf("Caddy config protected = %v, want %v", got, want)
			}
		})
	}
}
