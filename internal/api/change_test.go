package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/noblephox/aegis/internal/auth"
	"github.com/noblephox/aegis/internal/ca"
	"github.com/noblephox/aegis/internal/caddy"
	"github.com/noblephox/aegis/internal/store"
)

// lab is a server with a stand-in for Caddy's admin socket.
type lab struct {
	*Server
	t       *testing.T
	dir     string
	sock    string
	caddy   *http.Server
	refuse  atomic.Bool
	onLoad  atomic.Pointer[func()]
	loads   atomic.Int32
	forced  atomic.Int32
	managed string
}

func newLab(t *testing.T) *lab {
	t.Helper()
	ctx := context.Background()
	l := &lab{t: t, dir: t.TempDir()}
	st, err := store.Open(filepath.Join(l.dir, "aegis.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(st.SetSetting(ctx, store.SettingDomain, "example.com"))
	gen, err := ca.GenerateCA("example.com", 365, time.Now().UTC())
	must(err)
	keyPath := filepath.Join(l.dir, "ca.key")
	must(ca.WriteFileAtomic(keyPath, gen.KeyPEM, 0o600))
	_, err = st.InsertCAKey(ctx, store.CARoleActive, string(gen.CertPEM), keyPath, gen.Fingerprint, gen.Serial, gen.NotBefore, gen.NotAfter)
	must(err)
	for _, g := range []string{"ops", "dev", "sudo"} {
		_, err = st.CreateGroup(ctx, g, "")
		must(err)
	}
	// Short path: macOS limits Unix socket paths to 104 bytes.
	sockDir, err := os.MkdirTemp("/tmp", "aegis-*")
	must(err)
	t.Cleanup(func() { _ = os.RemoveAll(sockDir) })
	l.sock = filepath.Join(sockDir, "c.sock")
	caddyfile := filepath.Join(l.dir, "Caddyfile")
	must(os.WriteFile(caddyfile, []byte("# test\n"), 0o600))
	l.managed = filepath.Join(l.dir, "managed")
	client := caddy.NewClient(l.sock)
	l.Server = NewServer(Config{
		DataDir: l.dir, ListenAddr: "127.0.0.1:18081", ListenPort: 18081, InternalSecret: "int-sec", BackendToken: "tok",
	}, st, client, caddy.NewSyncer(caddyfile, l.managed, client, false), auth.NewVerifier(st, "int-sec"), nil)
	l.Server.dns.answers = func(context.Context, netip.Addr) bool { return true }
	l.caddyUp()
	t.Cleanup(l.caddyDown)
	must(l.syncNow(ctx))
	return l
}

func (l *lab) caddyUp() {
	ln, err := net.Listen("unix", l.sock)
	if err != nil {
		l.t.Fatal(err)
	}
	l.caddy = &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/adapt" && l.refuse.Load() {
			http.Error(w, "ambiguous site definition: x", http.StatusBadRequest)
			return
		}
		if r.URL.Path != "/load" {
			return
		}
		if l.refuse.Load() {
			http.Error(w, "no such thing", http.StatusBadRequest)
			return
		}
		l.loads.Add(1)
		if fn := l.onLoad.Load(); fn != nil {
			(*fn)()
		}
		if r.Header.Get("Cache-Control") == "must-revalidate" {
			l.forced.Add(1)
		}
	})}
	go func(s *http.Server) { _ = s.Serve(ln) }(l.caddy)
}

func (l *lab) caddyDown() { _ = l.caddy.Close() }

func (l *lab) do(want int, method, path, body string) map[string]any {
	l.t.Helper()
	rec := httptest.NewRecorder()
	l.managementHandler().ServeHTTP(rec, httptest.NewRequest(method, "/api/v1"+path, strings.NewReader(body)))
	if rec.Code != want {
		l.t.Fatalf("%s %s = %d, want %d: %s", method, path, rec.Code, want, rec.Body)
	}
	out := map[string]any{}
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	out["_waiting"] = rec.Header().Get("X-Aegis-Caddy") == "waiting"
	return out
}

func (l *lab) projectsFile() string {
	raw, err := os.ReadFile(filepath.Join(l.managed, "10-projects.caddy"))
	if err != nil {
		l.t.Fatal(err)
	}
	return string(raw)
}

func (l *lab) lastAudit() string {
	e, err := l.store.ListAudit(context.Background(), "", 1)
	if err != nil || len(e) == 0 {
		l.t.Fatal(e, err)
	}
	return e[0].Action + " " + e[0].DetailsJSON
}

const appPublic = `{"name":"App","domain":"app.example.com","upstream":"127.0.0.1:3000","auth_mode":"public"}`
const appClosed = `{"auth_mode":"protected","token_enabled":true,"groups":["ops"]}`

func TestRefusedChangeLeavesNothingBehind(t *testing.T) {
	l := newLab(t)
	l.do(201, "POST", "/projects", appPublic)
	before, _ := l.store.GetProjectByDomain(context.Background(), "app.example.com")
	files, audit := l.projectsFile(), l.lastAudit()

	l.refuse.Store(true)
	l.do(502, "PUT", "/projects/App", appClosed)
	l.do(502, "DELETE", "/projects/App", "")
	l.do(502, "POST", "/ca/rotate", `{"mode":"immediate"}`)
	after, err := l.store.GetProjectByDomain(context.Background(), "app.example.com")
	if err != nil || after.ID != before.ID || after.Version != before.Version || after.AuthMode != store.AuthModePublic {
		t.Fatalf("after refusals: %+v %v", after, err)
	}
	if l.projectsFile() != files || l.lastAudit() != audit {
		t.Fatal("a refused change left a trace")
	}
	if keys, _ := filepath.Glob(filepath.Join(l.dir, "ca-*.key")); len(keys) != 0 {
		t.Fatalf("orphan keys %v", keys)
	}
	if st := l.syncer.State(); st.State != caddy.StateInStep {
		t.Fatalf("state %+v", st)
	}
	if names, _ := filepath.Glob(filepath.Join(l.managed, ".*")); len(names) != 0 {
		t.Fatalf("leftovers %v", names)
	}
}

func TestChangeWhileCaddyIsDownIsCaughtUp(t *testing.T) {
	l := newLab(t)
	l.do(201, "POST", "/projects", appPublic)
	l.caddyDown()
	if r := l.do(200, "PUT", "/projects/App", appClosed); r["_waiting"] != true {
		t.Fatal("the answer does not say that Caddy is behind")
	}
	if !strings.Contains(l.projectsFile(), "forward_auth") {
		t.Fatal("the open rule is still on disk")
	}
	st := l.do(200, "GET", "/status", "")["caddy_sync"].(map[string]any)
	if st["state"] != "waiting" || st["reason"] == "" || st["since"] == nil {
		t.Fatalf("status says %v", st)
	}

	ctx, stop := context.WithCancel(context.Background())
	var wg sync.WaitGroup
	wg.Go(func() { l.RunSync(ctx) })
	defer wg.Wait()
	defer stop()
	time.Sleep(200 * time.Millisecond)
	forced := l.forced.Load()
	l.caddyUp()
	waitFor(t, func() bool { return l.syncer.State().State == caddy.StateInStep })
	if l.forced.Load() == forced {
		t.Fatal("Caddy was not made to read its files again")
	}
}

func waitFor(t *testing.T, ok func() bool) {
	t.Helper()
	for end := time.Now().Add(8 * time.Second); time.Now().Before(end); time.Sleep(20 * time.Millisecond) {
		if ok() {
			return
		}
	}
	t.Fatal("waited in vain")
}

// Files on disk that are older than the database never win at the start.
func TestStartReplacesOlderFilesEvenWithoutCaddy(t *testing.T) {
	l := newLab(t)
	l.do(201, "POST", "/projects", appPublic)
	open := l.projectsFile()
	l.do(200, "PUT", "/projects/App", appClosed)
	if err := os.WriteFile(filepath.Join(l.managed, "10-projects.caddy"), []byte(open), 0o640); err != nil {
		t.Fatal(err)
	}
	l.caddyDown()
	if err := l.syncNow(context.Background()); err == nil {
		t.Fatal("sync without Caddy succeeded")
	}
	if !strings.Contains(l.projectsFile(), "forward_auth") {
		t.Fatal("the older, open rule is still on disk")
	}
}

func TestFailedCommitPutsCaddyBack(t *testing.T) {
	l := newLab(t)
	l.do(201, "POST", "/projects", appPublic)
	files := l.projectsFile()
	runs := 0
	err := l.apply(context.Background(), func(t *store.Store) error {
		if runs++; runs == 2 {
			return errors.New("database or disk is full (13)")
		}
		p, err := t.GetProjectByDomain(context.Background(), "app.example.com")
		if err != nil {
			return err
		}
		return t.DeleteProject(context.Background(), p.ID)
	})
	if err == nil || l.projectsFile() != files || l.syncer.State().State != caddy.StateInStep {
		t.Fatalf("err %v, state %+v", err, l.syncer.State())
	}
	rec := httptest.NewRecorder()
	l.writeFailure(rec, err)
	if rec.Code != http.StatusInsufficientStorage {
		t.Fatalf("full disk = %d", rec.Code)
	}
}

func TestRotationNeedsForceWhileOneIsOpen(t *testing.T) {
	l := newLab(t)
	l.do(201, "POST", "/users", `{"username":"alice","groups":["ops"]}`)
	l.do(201, "POST", "/users/alice/mtls", `{"passwordless":true}`)
	l.do(200, "POST", "/ca/rotate", "")
	r := l.do(409, "POST", "/ca/rotate", `{"mode":"grace"}`)
	if r["code"] != "rotation_open" || fmt.Sprint(r["would_stop"]) != "[alice]" || !strings.Contains(r["detail"].(string), "alice") {
		t.Fatalf("answer %v", r)
	}
	if u, _ := l.store.GetUserByUsername(context.Background(), "alice"); u.MTLS == nil {
		t.Fatal("the certificate is gone")
	}
	if n := fmt.Sprint(l.do(200, "GET", "/ca", "")["retiring_users"]); n != "[alice]" {
		t.Fatalf("retiring_users %s", n)
	}
	if r := l.do(200, "POST", "/ca/rotate", `{"force":true}`); fmt.Sprint(r["stopped_users"]) != "[alice]" {
		t.Fatalf("answer %v", r)
	}
}

func TestEditsChangeOnlyWhatTheyName(t *testing.T) {
	l := newLab(t)
	l.do(201, "POST", "/projects", `{"name":"App","domain":"app.example.com","upstream":"127.0.0.1:3000","token_enabled":true,"groups":["ops","dev"],"public_paths":["/hook"]}`)
	p := l.do(200, "PUT", "/projects/App", `{"groups":["ops"]}`)["project"].(map[string]any)
	old := p["version"].(float64) - 1
	p = l.do(200, "PUT", "/projects/App", `{"note":"n"}`)["project"].(map[string]any)
	if fmt.Sprint(p["groups"], p["public_paths"], p["token_enabled"], p["enabled"]) != "[ops] [/hook] true true" {
		t.Fatalf("project %v", p)
	}
	r := l.do(409, "PUT", "/projects/App", fmt.Sprintf(`{"note":"x","version":%v}`, old))
	if r["code"] != "changed" || r["project"].(map[string]any)["note"] != "n" {
		t.Fatalf("conflict %v", r)
	}
	l.do(200, "PUT", "/projects/App", fmt.Sprintf(`{"note":"x","version":%v}`, p["version"]))
	if r := l.do(200, "PUT", "/projects/App", `{"public_paths":null}`)["project"].(map[string]any); fmt.Sprint(r["public_paths"]) != "[]" {
		t.Fatalf("public paths %v", r["public_paths"])
	}

	l.do(201, "POST", "/users", `{"username":"bob","groups":["ops","dev"]}`)
	u := l.do(200, "PUT", "/users/bob", `{"enabled":false}`)["user"].(map[string]any)
	if r := l.do(409, "PUT", "/users/bob", `{"groups":["ops"],"version":1}`); r["user"].(map[string]any)["enabled"] != false {
		t.Fatalf("conflict %v", r)
	}
	l.do(200, "PUT", "/users/bob", fmt.Sprintf(`{"note":"hm","version":%v}`, u["version"]))
	if a := l.lastAudit(); a != `user.update {"note":{"from":"","to":"hm"}}` {
		t.Fatalf("audit %s", a)
	}
}

func TestNoteEditNeverEnablesADisabledUser(t *testing.T) {
	l := newLab(t)
	l.do(201, "POST", "/users", `{"username":"bob","groups":["ops"]}`)
	// The note's body arrives slowly while somebody else disables bob.
	body, send := io.Pipe()
	done := make(chan int)
	go func() {
		rec := httptest.NewRecorder()
		l.managementHandler().ServeHTTP(rec, httptest.NewRequest("PUT", "/api/v1/users/bob", body))
		done <- rec.Code
	}()
	_, _ = send.Write([]byte(`{"note":`))
	l.do(200, "PUT", "/users/bob", `{"enabled":false}`)
	_, _ = send.Write([]byte(`"hello"}`))
	_ = send.Close()
	if code := <-done; code != 200 {
		t.Fatal(code)
	}
	if u, _ := l.store.GetUserByUsername(context.Background(), "bob"); u.Enabled || u.Note != "hello" {
		t.Fatalf("bob is enabled=%v, note %q", u.Enabled, u.Note)
	}
}

func TestAllGroupsStaysUntilAccessIsChanged(t *testing.T) {
	l := newLab(t)
	ctx := context.Background()
	l.do(201, "POST", "/projects", `{"name":"App","domain":"app.example.com","upstream":"127.0.0.1:3000","token_enabled":true,"groups":["ops","dev"]}`)
	p, _ := l.store.GetProjectByDomain(ctx, "app.example.com")
	in := inputOf(*p)
	in.GroupsMatch = store.MatchAll
	if _, err := l.store.UpdateProject(ctx, p.ID, in); err != nil {
		t.Fatal(err)
	}
	// What an older client sends with every save.
	full := `{"name":"App","domain":"app.example.com","upstream":"127.0.0.1:3000","enabled":%v,"auth_mode":"protected","token_enabled":true,"groups":["dev","ops"],"groups_match":"any","note":"n"}`
	for _, on := range []bool{false, true} {
		r := l.do(200, "PUT", "/projects/App", fmt.Sprintf(full, on))
		if m := r["project"].(map[string]any)["groups_match"]; m != "all" || r["notice"] != nil {
			t.Fatalf("groups_match %v, notice %v", m, r["notice"])
		}
	}
	r := l.do(200, "PUT", "/projects/App", `{"groups":["ops","sudo"]}`)
	if m := r["project"].(map[string]any)["groups_match"]; m != "any" || r["notice"] == nil {
		t.Fatalf("groups_match %v, notice %v", m, r["notice"])
	}
	if a := l.lastAudit(); !strings.Contains(a, `"groups_match":{"from":"all","to":"any"}`) {
		t.Fatalf("audit %s", a)
	}
}

func TestProjectAuditNamesEveryChange(t *testing.T) {
	l := newLab(t)
	l.do(201, "POST", "/projects", appPublic)
	l.do(200, "PUT", "/projects/App", `{"domain":"b.example.com","upstream":"127.0.0.1:3001","auth_mode":"protected","token_enabled":true,"groups":["ops"],"public_paths":["/api/*"]}`)
	want := `project.update {"auth":{"from":"public","to":"token"},"domains":{"from":["app.example.com"],"to":["b.example.com"]},` +
		`"groups":{"from":[],"to":["ops"]},"rules":{"from":[],"to":["/api/* anyone"]},"upstream":{"from":"127.0.0.1:3000","to":"127.0.0.1:3001"}}`
	if a := l.lastAudit(); a != want {
		t.Fatalf("audit\n%s\nwant\n%s", a, want)
	}
}

func TestProjectNamesAreUnique(t *testing.T) {
	l := newLab(t)
	ctx := context.Background()
	l.do(201, "POST", "/projects", appPublic)
	l.do(409, "POST", "/projects", `{"name":"app","domain":"z.example.com","upstream":"127.0.0.1:3000","auth_mode":"public"}`)
	// From before names had to be unique.
	if _, err := l.store.CreateProject(ctx, store.ProjectInput{Name: "App", Domains: []string{"a.example.com"}, Upstream: "127.0.0.1:1", AuthMode: "public"}); err != nil {
		t.Fatal(err)
	}
	for _, m := range []string{"GET", "PUT", "DELETE"} {
		if r := l.do(409, m, "/projects/App", `{}`); !strings.Contains(r["detail"].(string), "Use a domain or the ID: 1, 2") {
			t.Fatalf("%s: %v", m, r)
		}
	}
	l.do(200, "PUT", "/projects/a.example.com", `{"note":"still editable"}`)
}

func TestLengthsAreCountedInCharacters(t *testing.T) {
	l := newLab(t)
	l.do(201, "POST", "/users", `{"username":"bob","note":"`+strings.Repeat("я", 500)+`"}`)
	l.do(400, "PUT", "/users/bob", `{"note":"`+strings.Repeat("я", 501)+`"}`)
	l.do(200, "PUT", "/groups/ops", `{"description":"`+strings.Repeat("я", 200)+`"}`)
	l.do(400, "PUT", "/groups/ops", `{"description":"`+strings.Repeat("я", 201)+`"}`)
}

func TestLosingAccessReloadsOnceForManyChanges(t *testing.T) {
	l := newLab(t)
	ctx, stop := context.WithCancel(context.Background())
	var wg sync.WaitGroup
	wg.Go(func() { l.RunSync(ctx) })
	defer wg.Wait()
	defer stop()
	forced := l.forced.Load()
	waitFor(t, func() bool { return l.forced.Load() == forced+1 })
	l.do(201, "POST", "/projects", appToken)
	l.do(201, "POST", "/users", `{"username":"bob","groups":["ops"]}`)
	l.do(201, "POST", "/users/bob/token", "")
	for range 5 {
		l.do(200, "PUT", "/users/bob", `{"enabled":false}`)
		l.do(200, "PUT", "/users/bob", `{"enabled":true}`)
	}
	waitFor(t, func() bool { return l.forced.Load() == forced+2 })
	time.Sleep(2 * syncSettle)
	if n := l.forced.Load() - forced - 1; n != 1 {
		t.Fatalf("%d reloads", n)
	}
}

func TestNewPortalIsWaitedFor(t *testing.T) {
	l := newLab(t)
	l.do(201, "POST", "/projects", `{"name":"App","domain":"app.example.com","upstream":"127.0.0.1:3000","sso_enabled":true,"groups":["ops"]}`)
	alone := l.projectsFile()

	var proof atomic.Pointer[string]
	var asked atomic.Int32
	portal := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked.Add(1)
		if p := proof.Load(); p != nil {
			w.Header().Set(HeaderPortal, *p)
		}
	}))
	defer portal.Close()
	_, port, _ := net.SplitHostPort(portal.Listener.Addr().String())
	n, _ := strconv.Atoi(port)

	r := l.do(200, "PUT", "/sso", fmt.Sprintf(`{"host":"auth.example.com","portal_port":%d,"session_ttl_sec":3600}`, n))
	if r["state"] != "waiting" || r["enabled"] != false || r["env"] == nil || r["reason"] == "" {
		t.Fatalf("setup says %v", r)
	}
	if l.projectsFile() != alone {
		t.Fatal("projects changed before the portal runs")
	}
	site, _ := os.ReadFile(filepath.Join(l.managed, "00-sso.caddy"))
	if !strings.Contains(string(site), "auth.example.com {") {
		t.Fatal("the portal has no site yet")
	}

	ctx, stop := context.WithCancel(context.Background())
	var wg sync.WaitGroup
	wg.Go(func() { l.RunPortalWatch(ctx) })
	defer wg.Wait()
	defer stop()
	waitFor(t, func() bool { return asked.Load() > 0 })
	waitFor(t, func() bool {
		r := l.do(200, "GET", "/sso", "")
		return r["state"] == "waiting" && strings.Contains(r["reason"].(string), "does not say that it is the portal")
	})
	cfg, _ := l.store.GetSSOConfig(ctx)
	right := PortalProof(cfg.PortalSecret)
	proof.Store(&right)
	waitFor(t, func() bool { return l.do(200, "GET", "/sso", "")["state"] == "active" })
	if !strings.Contains(l.projectsFile(), "/_auth/logout") {
		t.Fatal("projects do not use the portal")
	}
	if a := l.lastAudit(); a != `sso.active {"state":{"from":"waiting","to":"active"}}` {
		t.Fatalf("audit %s", a)
	}
	// One that stops stays in use, but Aegis says so.
	portal.Close()
	silent := func() bool {
		r := l.do(200, "GET", "/sso", "")
		return r["state"] == "active" && strings.Contains(fmt.Sprint(r["reason"]), "Nothing answers")
	}
	for end := time.Now().Add(5 * portalEvery); !silent(); time.Sleep(200 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("nobody says that the portal is gone")
		}
	}
	// Moving an active portal keeps it active, and what is not named.
	r = l.do(200, "PUT", "/sso", `{"host":"login.example.com"}`)
	if r["state"] != "active" || r["portal_port"] != float64(n) || r["session_ttl_sec"] != 3600.0 {
		t.Fatalf("moved portal %v", r)
	}
	// A look at the .env, with its secret, changes nothing and leaves no trace.
	audit, files := l.lastAudit(), l.projectsFile()
	if r = l.do(200, "GET", "/sso", ""); r["env"] != nil {
		t.Fatalf("the secret was not asked for: %v", r)
	}
	r = l.do(200, "GET", "/sso?reveal_secret=1", "")
	if env := fmt.Sprint(r["env"]); !strings.Contains(env, "PROXY_SECRET="+cfg.PortalSecret) || r["host"] != "login.example.com" {
		t.Fatalf("env %v", r)
	}
	if l.lastAudit() != audit || l.projectsFile() != files {
		t.Fatal("a look left a trace")
	}
	// Only the lifetime: the host stays the one from meanwhile.
	r = l.do(200, "PUT", "/sso", `{"session_ttl_sec":7200}`)
	if r["host"] != "login.example.com" || r["session_ttl_sec"] != 7200.0 || r["portal_port"] != float64(n) {
		t.Fatalf("lifetime %v", r)
	}
	if a := l.lastAudit(); a != `sso.update {"session_ttl_sec":{"from":3600,"to":7200}}` {
		t.Fatalf("audit %s", a)
	}
	if r = l.do(200, "DELETE", "/sso", ""); r["state"] != "off" {
		t.Fatalf("removed portal %v", r)
	}
	// Without a host nothing turns it on again, and there is no .env to see.
	l.do(409, "PUT", "/sso", `{"session_ttl_sec":3600}`)
	l.do(409, "PUT", "/sso", `{"activate":true}`)
	if r = l.do(200, "GET", "/sso?reveal_secret=1", ""); r["env"] != nil || r["state"] != "off" {
		t.Fatalf("env of no portal %v", r)
	}
	if r = l.do(200, "PUT", "/sso", `{"host":"login.example.com","activate":true}`); r["state"] != "active" {
		t.Fatalf("activate %v", r)
	}
}

const appToken = `{"name":"App","domain":"app.example.com","upstream":"127.0.0.1:3000","token_enabled":true,"groups":["ops","dev"]}`

func TestNewSitesNeedCaddy(t *testing.T) {
	l := newLab(t)
	l.do(201, "POST", "/projects", appToken)
	l.do(201, "POST", "/projects", `{"name":"Off","domain":"off.example.com","upstream":"127.0.0.1:3000","token_enabled":true,"enabled":false}`)
	files, audit := l.projectsFile(), l.lastAudit()
	l.caddyDown()
	for _, c := range [][3]string{
		{"POST", "/projects", `{"name":"B","domain":"b.example.com","upstream":"127.0.0.1:3000","auth_mode":"public"}`},
		{"PUT", "/projects/Off", `{"enabled":true}`},
		{"PUT", "/projects/App", `{"domain":"c.example.com"}`},
		{"PUT", "/sso", `{"host":"auth.example.com"}`},
	} {
		r := l.do(503, c[0], c[1], c[2])
		if r["code"] != "caddy_down" || !strings.Contains(r["detail"].(string), "sudo systemctl restart caddy") {
			t.Fatalf("%v: %v", c, r)
		}
	}
	if l.projectsFile() != files || l.lastAudit() != audit {
		t.Fatal("a refused site left a trace")
	}
	if cfg, _ := l.store.GetSSOConfig(context.Background()); cfg.State != store.SSOOff {
		t.Fatalf("portal %s", cfg.State)
	}
	// What closes or narrows goes on.
	l.do(200, "PUT", "/projects/App", `{"groups":["ops"],"note":"n"}`)
	l.do(200, "PUT", "/projects/App", `{"enabled":false}`)
	if r := l.do(204, "DELETE", "/projects/Off", ""); r["_waiting"] != true {
		t.Fatalf("delete %v", r)
	}
	if strings.Contains(l.projectsFile(), "app.example.com") {
		t.Fatal("the disabled project is still served")
	}
}

func TestReloadsOnlyWhenSomebodyLosesAccess(t *testing.T) {
	l := newLab(t)
	forced := l.forced.Load()
	closes := func() (n int) { // once is enough
		select {
		case <-l.syncAsked:
			n = 1
		default:
		}
		n += int(l.forced.Load() - forced)
		forced = l.forced.Load()
		return n
	}
	l.do(201, "POST", "/projects", appToken)
	l.do(201, "POST", "/users", `{"username":"dave"}`)
	l.do(201, "POST", "/users", `{"username":"bob","groups":["ops","dev"]}`)
	l.do(201, "POST", "/users/bob/token", "")
	l.do(201, "POST", "/users/bob/mtls", `{"passwordless":true}`)
	l.do(200, "PUT", "/users/bob/sso", `{"password":"long enough password"}`)
	for _, c := range []struct {
		method, path, body string
		status             int
		want               bool
	}{
		{"DELETE", "/users/dave/sessions", "", 200, false},
		{"DELETE", "/users/dave", "", 204, false},
		{"DELETE", "/users/bob/sessions", "", 200, false},
		{"DELETE", "/users/bob/mtls", "", 204, false},              // no project takes certificates
		{"PUT", "/users/bob", `{"groups":["ops"]}`, 200, false},    // ops still opens the project
		{"POST", "/users/bob/token/rotate", "", 201, true},         // the old token was good
		{"PUT", "/projects/App", `{"groups":["ops"]}`, 200, false}, // nobody came in by dev alone
		{"PUT", "/projects/App", `{"note":"x"}`, 200, false},       //
		{"DELETE", "/groups/dev", "", 204, false},                  //
		{"PUT", "/users/bob", `{"groups":[]}`, 200, true},          //
		{"PUT", "/users/bob", `{"groups":["ops"]}`, 200, false},    //
		{"PUT", "/projects/App", `{"groups":["sudo"]}`, 200, true}, // also when Caddy's files stay the same
		{"PUT", "/users/bob", `{"groups":["sudo"]}`, 200, false},   //
		{"PUT", "/projects/App", `{"groups":["ops"],"upstream":"127.0.0.1:3001"}`, 200, true},
		{"PUT", "/users/bob", `{"groups":["ops"]}`, 200, false}, //
		{"DELETE", "/groups/ops?force=1", "", 204, true},        //
	} {
		l.do(c.status, c.method, c.path, c.body)
		if got := closes(); got > 1 || (got == 1) != c.want {
			t.Errorf("%s %s %s: %d forced reloads, want %v", c.method, c.path, c.body, got, c.want)
		}
	}
}

// Caddy closes the old connections before the database has the change, so
// whoever comes back in between has to be shut out once more.
func TestAccessAskedForDuringAChangeIsClosedAgain(t *testing.T) {
	l := newLab(t)
	l.do(201, "POST", "/projects", appToken)
	l.do(201, "POST", "/users", `{"username":"bob","groups":["ops"]}`)
	l.do(201, "POST", "/users/bob/token", "")
	back := func() {
		r := httptest.NewRequest("GET", "/internal/verify", nil)
		r.Header.Set("X-Forwarded-Host", "app.example.com")
		l.LoopbackHandler().ServeHTTP(httptest.NewRecorder(), r)
	}
	l.onLoad.Store(&back)
	l.do(200, "PUT", "/projects/App", `{"groups":["dev"],"upstream":"127.0.0.1:3001"}`)
	if len(l.syncAsked) != 1 {
		t.Fatal("no second reload")
	}
}

func TestWaitingTooLongForOthersSavesNothing(t *testing.T) {
	old := lockWait
	lockWait = 50 * time.Millisecond
	defer func() { lockWait = old }()
	l := newLab(t)
	l.syncMu.Lock()
	l.do(503, "POST", "/projects", appToken)
	l.syncMu.Unlock()
	if p, _ := l.store.ListProjects(context.Background()); len(p) != 0 {
		t.Fatal("saved all the same")
	}
}

func TestAuditOfOneTarget(t *testing.T) {
	l := newLab(t)
	for _, name := range []string{"zed", "zedd"} {
		l.do(201, "POST", "/users", `{"username":"`+name+`"}`)
		l.do(200, "PUT", "/users/"+name, `{"note":"about zed"}`)
	}
	list := l.do(200, "GET", "/audit?target_type=user&target_id=zed", "")["entries"].([]any)
	if len(list) != 2 {
		t.Fatalf("%d entries: %v", len(list), list)
	}
	for _, e := range list {
		if e.(map[string]any)["target_id"] != "zed" {
			t.Fatal(e)
		}
	}
}

func TestRulesOfPublicProject(t *testing.T) {
	l, _ := newZoneLab(t)
	rules := `"rules":[{"path":"/admin/*","access":"groups","groups":[]}]`
	l.do(200, "PUT", "/domains/example.org", `{"dns":"manual"}`)
	l.do(400, "POST", "/projects", `{"name":"a","domains":["a.example.org"],"upstream":"127.0.0.1:1","auth_mode":"public",`+rules+`}`)
	l.do(201, "POST", "/projects", `{"name":"a","domains":["a.example.org"],"upstream":"127.0.0.1:1","auth_mode":"public"}`)
	l.do(400, "PUT", "/projects/a", `{`+rules+`}`)
	l.do(200, "PUT", "/projects/a", `{"auth_mode":"protected","sso_enabled":true,"rest_access":"anyone",`+rules+`}`)
	l.do(200, "PUT", "/projects/a", `{"auth_mode":"public","rules":[]}`)
}
