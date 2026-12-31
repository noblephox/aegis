package cli

import (
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/noblephox/aegis/internal/api"
	"github.com/noblephox/aegis/internal/caddy"
	"github.com/noblephox/aegis/internal/store"
)

func TestExpiredCredentialsAreCalledExpired(t *testing.T) {
	past, future := time.Now().Add(-time.Hour), time.Now().Add(time.Hour)
	u := store.User{Enabled: true, Groups: []string{"ops"},
		MTLS: &store.UserMTLS{NotAfter: past}, Token: &store.UserToken{ExpiresAt: &past}}
	if got := strings.Join(credentialNames(u), ","); got != "mtls (expired),token (expired)" {
		t.Fatalf("list: %s", got)
	}
	p := store.Project{Groups: []string{"ops"}, MTLSEnabled: true, TokenEnabled: true}
	if anyoneCanSignIn(p, []store.User{u}) {
		t.Fatal("expired credentials count as a way in")
	}
	u.Token.ExpiresAt = &future
	if !anyoneCanSignIn(p, []store.User{u}) || activeWord(&future) != "active" || activeWord(nil) != "active" || activeWord(&past) != "expired" {
		t.Fatal("valid credentials misread")
	}
}

func TestPortalLineTellsTheThreeStates(t *testing.T) {
	cfg := store.SSOConfig{Host: "auth.example.com", CookieDomain: ".example.com", State: store.SSOWaiting}
	if s := portalLine(cfg); !strings.Contains(s, "does not answer yet") || !strings.Contains(s, "docker compose up -d") {
		t.Fatalf("waiting: %s", s)
	}
	cfg.Enabled, cfg.State = true, store.SSOActive
	if s := portalLine(cfg); s != "https://auth.example.com (cookie scope .example.com)" {
		t.Fatalf("active: %s", s)
	}
	cfg.Reason = "Nothing answers at 127.0.0.1:3200."
	if s := portalLine(cfg); !strings.Contains(s, "nobody can sign in with SSO") {
		t.Fatalf("silent: %s", s)
	}
	if s := portalLine(store.SSOConfig{State: store.SSOOff}); !strings.HasPrefix(s, "not set up") {
		t.Fatalf("off: %s", s)
	}
}

func TestAuditDetailsReadWell(t *testing.T) {
	for raw, want := range map[string]string{
		``:     "",
		`null`: "",
		`{"upstream":{"from":"127.0.0.1:3000","to":"127.0.0.1:3001"},"groups":{"from":["ops"],"to":["dev","ops"]}}`: "groups: ops -> dev,ops; upstream: 127.0.0.1:3000 -> 127.0.0.1:3001",
		`{"note":{"from":"","to":"a\n\u001b[31mb"},"enabled":{"from":true,"to":false}}`:                             "enabled: yes -> no; note: none -> a [31mb",
		`{"port":3100,"group":"sudo"}`:                  "group: sudo; port: 3100",
		`{"mode":"grace","stopped_users":[]}`:           "mode: grace",
		`{"session_ttl_sec":{"from":604800,"to":5400}}`: "session ttl sec: 604800 -> 5400",
	} {
		if got := auditDetails(raw); got != want {
			t.Errorf("%s\n got %q\nwant %q", raw, got, want)
		}
	}
}

func TestCaddyAdvice(t *testing.T) {
	for reason, want := range map[string]string{
		`Caddy cannot be reached: dial unix /run/caddy/admin.sock: connect: no such file or directory`: "admin unix//run/caddy/admin.sock|0660",
		`caddy reload failed (403): {"error":"host not allowed: unix"}`:                                "too old for Aegis, which needs 2.10 or newer",
		`Aegis has just started`: "Aegis has just started",
	} {
		if got := caddyAdvice(reason); !strings.Contains(got, want) {
			t.Errorf("%s: %s", reason, got)
		}
	}
}

func TestReadAuditGoesOnPageByPage(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "aegis.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	for range 1203 {
		if err := st.RecordAudit(t.Context(), "root", "x", "t", "", nil); err != nil {
			t.Fatal(err)
		}
	}
	sockDir, err := os.MkdirTemp("/tmp", "aegis-*")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(sockDir)
	sock := filepath.Join(sockDir, "a.sock")
	ln, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	srv := api.NewServer(api.Config{AllowNonRootSocketUID: true}, st, nil, caddy.NewSyncer("", t.TempDir(), nil, true), nil, nil)
	h := &http.Server{Handler: srv.UnixHandler(), ConnContext: api.ConnContext}
	go func() { _ = h.Serve(ln) }()
	defer h.Close()

	for _, c := range []struct {
		before     int64
		limit, got int
		more       bool
	}{{0, 50, 50, true}, {0, 1000, 1000, true}, {0, 1203, 1203, false}, {0, 5000, 1203, false}, {204, 500, 203, false}, {1, 5, 0, false}} {
		entries, more, err := readAudit(t.Context(), NewClient(sock), "root", c.before, c.limit)
		if err != nil || len(entries) != c.got || more != c.more {
			t.Fatalf("%+v: %d entries, more %v, %v", c, len(entries), more, err)
		}
	}
	r := aegis(t, sock, "", "audit", "--limit", "3")
	if !strings.Contains(r.stderr, "There are older entries. Show them with: sudo aegis audit --before 1201 --limit 3") {
		t.Fatalf("%+v", r)
	}
}
