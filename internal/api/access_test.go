package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/noblephox/aegis/internal/ca"
)

func (l *lab) panel(token, user string) int {
	r := httptest.NewRequest("GET", "/api/v1/status", nil)
	r.Header.Set("Authorization", "Bearer "+token)
	r.Header.Set("X-Forwarded-User", user)
	w := httptest.NewRecorder()
	l.LoopbackHandler().ServeHTTP(w, r)
	return w.Code
}

func TestWhoCanUseThePanelsAPI(t *testing.T) {
	l := newLab(t)
	ctx := context.Background()
	l.do(201, "POST", "/users", `{"username":"alice","groups":["sudo"]}`)
	l.do(201, "POST", "/users", `{"username":"bob","groups":["ops"]}`)
	if got := l.panel("tok", "alice"); got != 403 {
		t.Fatalf("without a panel project: %d", got)
	}
	l.do(201, "POST", "/projects", `{"name":"panel","domain":"aegis.example.com","upstream":"127.0.0.1:3100","mtls_enabled":true,"groups":["sudo"]}`)
	p, err := l.store.GetProjectByDomain(ctx, "aegis.example.com")
	if err != nil {
		t.Fatal(err)
	}
	if err := l.store.SetPanelProjectID(ctx, p.ID); err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		token, user string
		want        int
	}{{"tok", "alice", 200}, {"tok", "bob", 403}, {"tok", "nobody", 403}, {"tok", "", 401}, {"wrong", "alice", 401}, {"", "alice", 401}} {
		if got := l.panel(c.token, c.user); got != c.want {
			t.Errorf("%q as %q: %d, want %d", c.token, c.user, got, c.want)
		}
	}
	l.do(200, "PUT", "/users/alice", `{"enabled":false}`)
	if got := l.panel("tok", "alice"); got != 403 {
		t.Errorf("a disabled operator: %d", got)
	}
	l.do(200, "PUT", "/users/alice", `{"enabled":true}`)
	l.do(200, "PUT", "/projects/panel", `{"enabled":false}`)
	if got := l.panel("tok", "alice"); got != 403 {
		t.Errorf("a disabled panel: %d", got)
	}
	_ = l.store.Close()
	if got := l.panel("tok", "alice"); got != 500 {
		t.Errorf("rules that can't be read: %d", got)
	}
}

func TestSocketIsForRoot(t *testing.T) {
	l := newLab(t)
	ask := func(ctx context.Context) int {
		w := httptest.NewRecorder()
		l.UnixHandler().ServeHTTP(w, httptest.NewRequest("GET", "/api/v1/status", nil).WithContext(ctx))
		return w.Code
	}
	for name, c := range map[string]struct {
		ctx  context.Context
		want int
	}{
		"nobody known": {context.Background(), http.StatusForbidden},
		"user 1000":    {context.WithValue(context.Background(), ctxKeyPeerUID, uint32(1000)), http.StatusForbidden},
		"root":         {context.WithValue(context.Background(), ctxKeyPeerUID, uint32(0)), http.StatusOK},
	} {
		if got := ask(c.ctx); got != c.want {
			t.Errorf("%s: %d, want %d", name, got, c.want)
		}
	}
}

// opened asks the verifier whether a certificate gets in.
func (l *lab) opened(host, fingerprint string) bool {
	r := httptest.NewRequest("GET", "/internal/verify", nil)
	r.Header.Set("X-Aegis-Internal-Secret", "int-sec")
	r.Header.Set("X-Forwarded-Host", host)
	r.Header.Set("X-Aegis-Client-Fingerprint", fingerprint)
	w := httptest.NewRecorder()
	l.LoopbackHandler().ServeHTTP(w, r)
	return w.Code == http.StatusOK
}

func TestCARotationEndsWhatItShould(t *testing.T) {
	for _, mode := range []string{"immediate", "finish"} {
		l := newLab(t)
		ctx, stop := context.WithCancel(context.Background())
		l.do(201, "POST", "/users", `{"username":"alice","groups":["ops"]}`)
		l.do(201, "POST", "/projects", `{"name":"app","domain":"app.example.com","upstream":"127.0.0.1:1","mtls_enabled":true,"groups":["ops"]}`)
		fp := l.do(201, "POST", "/users/alice/mtls", `{}`)["fingerprint"].(string)
		u, _ := l.store.GetUserByUsername(ctx, "alice")
		if _, err := l.store.CreateSSOSession(ctx, u.ID, "h", "", "", time.Now().Add(time.Hour)); err != nil {
			t.Fatal(err)
		}
		if !l.opened("app.example.com", fp) {
			t.Fatal("the certificate does not open")
		}
		if mode == "finish" {
			l.do(200, "POST", "/ca/rotate", `{"mode":"grace"}`)
			if !l.opened("app.example.com", fp) {
				t.Fatal("a planned rotation ends the certificate at once")
			}
		}
		done := make(chan struct{})
		go func() { l.RunSync(ctx); close(done) }()
		waitFor(t, func() bool { return l.forced.Load() > 0 })
		time.Sleep(syncSettle)
		// Whoever came back between Caddy's load and the commit has to go too.
		loads := l.loads.Load()
		l.do(200, "POST", "/ca/rotate", `{"mode":"`+mode+`"}`)
		waitFor(t, func() bool { return l.loads.Load() >= loads+2 })
		stop()
		<-done
		if l.opened("app.example.com", fp) {
			t.Errorf("%s: the certificate still opens", mode)
		}
		u, _ = l.store.GetUserByUsername(context.Background(), "alice")
		if u.MTLS != nil || (u.Sessions == 0) != (mode == "immediate") {
			t.Errorf("%s: %+v, %d sessions", mode, u.MTLS, u.Sessions)
		}
		if _, err := os.Stat(filepath.Join(l.dir, "ca.key")); !os.IsNotExist(err) {
			t.Errorf("%s: the old key is still there (%v)", mode, err)
		}
		active, err := l.store.GetActiveCA(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		if info, err := os.Stat(active.KeyPath); err != nil || info.Mode().Perm() != 0o600 {
			t.Errorf("%s: the new key: %v %v", mode, info, err)
		}
		pem, err := os.ReadFile(filepath.Join(l.dir, "ca.pem"))
		if err != nil {
			t.Fatal(err)
		}
		want, _ := ca.ParseCertPEM([]byte(active.CertPEM))
		if got, err := ca.ParseCertPEM(pem); err != nil || !got.Equal(want) {
			t.Errorf("%s: ca.pem is not the new one", mode)
		}
	}
}

func TestRotatedTokenLastsAsLong(t *testing.T) {
	l := newLab(t)
	l.do(201, "POST", "/users", `{"username":"bot","groups":["ops"]}`)
	days := func(answer map[string]any) int {
		at, ok := answer["expires_at"].(string)
		if !ok {
			return 0
		}
		when, err := time.Parse(time.RFC3339, at)
		if err != nil {
			t.Fatal(err)
		}
		return int(time.Until(when).Hours()/24 + 0.5)
	}
	for _, c := range []struct {
		path, body string
		want       int
	}{
		{"", `{"expires_days":30}`, 30}, {"/rotate", `{}`, 30}, {"/rotate", `{"expires_days":7}`, 7}, {"/rotate", `{}`, 7},
		{"/rotate", `{"expires_days":0}`, 0}, {"/rotate", `{}`, 0},
	} {
		if got := days(l.do(201, "POST", "/users/bot/token"+c.path, c.body)); got != c.want {
			t.Errorf("%s %s: %d days, want %d", c.path, c.body, got, c.want)
		}
	}
}

func TestExpiryClosesConnections(t *testing.T) {
	l := newLab(t)
	ctx := context.Background()
	l.do(201, "POST", "/users", `{"username":"bot","groups":["ops"]}`)
	l.do(201, "POST", "/users/bot/token", `{"expires_days":1}`)
	asked := func(from, to time.Duration) bool {
		for len(l.syncAsked) > 0 {
			<-l.syncAsked
		}
		l.CloseExpired(ctx, time.Now().Add(from), time.Now().Add(to))
		return len(l.syncAsked) > 0
	}
	if asked(23*time.Hour, 25*time.Hour) {
		t.Fatal("a token that opens nothing")
	}
	l.do(201, "POST", "/projects", `{"name":"app","domain":"app.example.com","upstream":"127.0.0.1:1","token_enabled":true,"groups":["ops"]}`)
	if asked(0, time.Hour) || !asked(23*time.Hour, 25*time.Hour) {
		t.Fatal("not when it expires")
	}
	_ = l.store.Close()
	if !asked(0, time.Hour) {
		t.Fatal("an error counts as nothing expired")
	}
}
