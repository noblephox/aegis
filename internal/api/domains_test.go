package api

import (
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"

	"github.com/noblephox/aegis/internal/auth"
	"github.com/noblephox/aegis/internal/dns"
	"github.com/noblephox/aegis/internal/sso"
	"github.com/noblephox/aegis/internal/store"
	"github.com/noblephox/aegis/internal/tunnel"
)

func hostsOf(t *testing.T, answer map[string]any) []string {
	t.Helper()
	p, _ := answer["project"].(map[string]any)
	var out []string
	for _, h := range p["domains"].([]any) {
		out = append(out, h.(string))
	}
	if first := strings.Join(out[:min(1, len(out))], ""); first != p["domain"] {
		t.Fatalf("domain %v is not the first of %v", p["domain"], out)
	}
	return out
}

func TestProjectsOnSeveralDomains(t *testing.T) {
	l := newLab(t)
	l.Server.dns.publicIPs = func(context.Context) []netip.Addr { return nil }
	l.do(200, "PUT", "/domains/example.org", `{"dns":"manual"}`)
	l.do(409, "PUT", "/domains/apps.example.org", `{}`) // inside another
	l.do(400, "PUT", "/domains/com", `{}`)
	l.do(400, "PUT", "/domains/example.net", `{"dns":"cloudflare"}`) // no token

	l.do(201, "POST", "/projects", `{"name":"wiki","domains":["wiki.example.com","docs.example.org"],"upstream":"127.0.0.1:1","sso_enabled":true,"groups":[]}`)
	if f := l.projectsFile(); !strings.Contains(f, "docs.example.org, wiki.example.com {") {
		t.Fatal(f)
	}
	for _, h := range []string{"wiki.example.com", "docs.example.org"} {
		if p, err := l.store.GetProjectByDomain(context.Background(), h); err != nil || p.Name != "wiki" {
			t.Fatalf("%s: %v", h, err)
		}
	}
	// An address belongs to one project, whichever place it has there.
	got := l.do(409, "POST", "/projects", `{"name":"b","domain":"docs.example.org","upstream":"127.0.0.1:1","auth_mode":"public"}`)
	if !strings.Contains(got["detail"].(string), `"wiki"`) {
		t.Fatal(got)
	}
	// SSO needs a domain that is known, on every address.
	l.do(400, "PUT", "/projects/wiki", `{"domains":["wiki.example.com","wiki.example.net"]}`)

	// So does every other project, except for names that it had before.
	const other = `"upstream":"127.0.0.1:1","auth_mode":"public"`
	l.do(400, "POST", "/projects", `{"name":"c","domains":["c.example.net"],`+other+`}`)
	l.do(400, "POST", "/projects", `{"name":"c","domains":["example.org.evil.net"],`+other+`}`)
	l.do(200, "PUT", "/domains/example.net", `{}`)
	l.do(201, "POST", "/projects", `{"name":"c","domains":["c.example.net"],`+other+`}`)
	if err := l.store.DeleteDomain(context.Background(), "example.net"); err != nil { // as from an older version
		t.Fatal(err)
	}
	l.do(200, "PUT", "/projects/c", `{"domains":["c.example.net","c.example.org"]}`)
	l.do(400, "PUT", "/projects/c", `{"auth_mode":"protected","sso_enabled":true,"groups":[]}`)
	l.do(200, "PUT", "/projects/c", `{"domains":["c.example.org"]}`)
	l.do(400, "PUT", "/projects/c", `{"domains":["c.example.net"]}`)
	l.do(204, "DELETE", "/projects/c", "")

	// The order means nothing, and saying the same again changes nothing.
	v := l.do(200, "GET", "/projects/wiki", "")["project"].(map[string]any)["version"]
	if got := l.do(200, "PUT", "/projects/wiki", `{"domains":["wiki.example.com","docs.example.org","wiki.example.com"]}`); got["project"].(map[string]any)["version"] != v {
		t.Fatalf("%v is not still version %v", got, v)
	}

	// An older client knows the first one only; the others stay.
	for body, want := range map[string][]string{
		`{"domain":"docs.example.org","note":"x"}`: {"docs.example.org", "wiki.example.com"},
	} {
		if h := hostsOf(t, l.do(200, "PUT", "/projects/wiki", body)); !slices.Equal(h, want) {
			t.Fatal(h)
		}
	}
	if h := hostsOf(t, l.do(200, "PUT", "/projects/wiki", `{"domain":"zoo.example.org"}`)); !slices.Equal(h, []string{"wiki.example.com", "zoo.example.org"}) {
		t.Fatal(h)
	}

	l.do(409, "DELETE", "/domains/example.org", "") // in use
	l.do(409, "DELETE", "/domains/example.com", "") // primary
	// Without domains a project stays, but Caddy does not know it.
	for range 2 {
		if h := hostsOf(t, l.do(200, "PUT", "/projects/wiki", `{"domains":[]}`)); len(h) != 0 {
			t.Fatal(h)
		}
		l.do(201, "POST", "/projects", `{"name":"idle","upstream":"127.0.0.1:1","auth_mode":"public"}`)
		if f := l.projectsFile(); strings.Contains(f, "wiki") || strings.Contains(f, "idle") {
			t.Fatal(f)
		}
		l.do(204, "DELETE", "/projects/idle", "")
	}
	l.do(204, "DELETE", "/domains/example.org", "")
	l.do(200, "PUT", "/projects/wiki", `{"domains":["wiki2.example.com"]}`)
}

// A visitor signs in at the portal on the primary domain and gets into a
// project on another one.
func TestSignInAcrossDomains(t *testing.T) {
	l := newLab(t)
	ctx := context.Background()
	l.Server.dns.publicIPs = func(context.Context) []netip.Addr { return nil }
	l.do(200, "PUT", "/domains/example.org", `{}`)
	l.do(201, "POST", "/groups", `{"name":"team"}`)
	l.do(201, "POST", "/projects", `{"name":"wiki","domain":"wiki.example.org","upstream":"127.0.0.1:1","sso_enabled":true,"groups":["team"]}`)
	l.do(201, "POST", "/projects", `{"name":"bank","domain":"bank.example.org","upstream":"127.0.0.1:1","sso_enabled":true,"groups":["team"]}`)
	l.do(201, "POST", "/projects", `{"name":"docs","domain":"docs.example.com","upstream":"127.0.0.1:1","sso_enabled":true,"groups":["team"]}`)
	if err := l.store.SetSSOConfig(ctx, store.SSOConfig{Enabled: true, State: store.SSOActive, Host: "auth.example.com", CookieDomain: ".example.com", SessionTTLSec: 3600}); err != nil {
		t.Fatal(err)
	}
	u, err := l.store.CreateUser(ctx, "zoe", []string{"team"}, true, "")
	if err != nil {
		t.Fatal(err)
	}
	hash, err := auth.HashPassword("a long password")
	if err != nil {
		t.Fatal(err)
	}
	if err := l.store.SetUserSSO(ctx, u.ID, hash); err != nil {
		t.Fatal(err)
	}
	portal, portalHash, _ := auth.GenerateSessionToken()
	if _, err := l.store.CreateSSOSession(ctx, u.ID, portalHash, "", "", time.Now().Add(time.Hour)); err != nil {
		t.Fatal(err)
	}

	l.Server.sso = sso.NewHandler(l.store, "int-sec", auth.NewPasswordChecker(l.store))
	h := l.Server.LoopbackHandler()
	get := func(method, target, host string, cookies ...*http.Cookie) *http.Response {
		r := httptest.NewRequest(method, target, nil)
		for k, v := range map[string]string{"X-Aegis-Internal-Secret": l.Server.cfg.InternalSecret, "X-Forwarded-Host": host, "X-Forwarded-Proto": "https",
			"X-Forwarded-Uri": "/page?a=1", "X-Forwarded-Method": "GET", "Accept": "text/html", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Site": "same-origin"} {
			r.Header.Set(k, v)
		}
		for _, c := range cookies {
			r.AddCookie(c)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w.Result()
	}
	cookie := func(r *http.Response, name string) *http.Cookie {
		for _, c := range r.Cookies() {
			if c.Name == name {
				return c
			}
		}
		return nil
	}
	local := func(r *http.Response) (string, *url.URL) {
		loc, err := url.Parse(r.Header.Get("Location"))
		if err != nil || r.StatusCode != http.StatusFound {
			t.Fatalf("no redirect: %d %v", r.StatusCode, err)
		}
		return loc.RequestURI(), loc
	}

	first := get("GET", "/internal/verify", "wiki.example.org")
	handoff, loc := local(first)
	mark := cookie(first, auth.HandoffCookie)
	if loc.Host != "auth.example.com" || loc.Path != "/_auth/handoff" || mark == nil {
		t.Fatalf("%v %v", loc, mark)
	}
	// Not signed in at the portal: its sign-in page, then here again.
	_, loc = local(get("GET", handoff, "auth.example.com"))
	if loc.Path != "/login" || !strings.HasPrefix(loc.Query().Get("next"), "https://auth.example.com/_auth/handoff?") {
		t.Fatal(loc)
	}
	signedIn := &http.Cookie{Name: auth.SessionCookieName, Value: portal}
	back := func() string {
		uri, loc := local(get("GET", handoff, "auth.example.com", signedIn))
		if loc.Host != "wiki.example.org" || loc.Path != "/_auth/callback" {
			t.Fatal(loc)
		}
		return uri
	}
	// Another browser, or another site, can't use the code. The first time,
	// sign-in begins again.
	r := get("GET", back(), "wiki.example.org")
	again := cookie(r, "aegis_again")
	if to, _ := local(r); to != "/page?a=1" || again == nil || cookie(r, auth.HostSessionCookieName) != nil {
		t.Fatalf("without the mark: %v", to)
	}
	if r := get("GET", back(), "wiki.example.org", again); r.StatusCode != 400 || cookie(r, auth.HostSessionCookieName) != nil {
		t.Fatalf("without the mark, twice: %d", r.StatusCode)
	}
	if r := get("GET", back(), "wiki.example.org", again, &http.Cookie{Name: auth.HandoffCookie, Value: strings.Repeat("x", 43)}); r.StatusCode != 400 {
		t.Fatalf("with another mark: %d", r.StatusCode)
	}
	if r := get("GET", back(), "auth.example.com", mark); r.StatusCode != 400 {
		t.Fatalf("at another site: %d", r.StatusCode)
	}
	callback := back()
	done := get("GET", callback, "wiki.example.org", mark)
	to, _ := local(done)
	own := cookie(done, auth.HostSessionCookieName)
	if to != "/page?a=1" || own == nil || own.Domain != "" || !own.HttpOnly || !own.Secure || own.Value == portal {
		t.Fatalf("%s %+v", to, own)
	}
	if r := get("GET", callback, "wiki.example.org", mark, again); r.StatusCode != 400 {
		t.Fatalf("a code worked twice: %d", r.StatusCode)
	}
	if r := get("GET", "/internal/verify", "wiki.example.org", own); r.StatusCode != 200 || r.Header.Get("X-Forwarded-User") != "zoe" {
		t.Fatalf("not signed in: %d", r.StatusCode)
	}
	// The way back never leaves the site.
	for _, to := range []string{"//evil.net/", "/%09/evil.net/", "/%5Cevil.net/", "https://evil.net/", "/%0A/evil.net/"} {
		if _, loc := local(get("GET", "/_auth/callback?to="+to, "wiki.example.org")); loc.String() != "/" {
			t.Errorf("%s leads to %q", to, loc)
		}
	}
	// A cookie that a neighbour put in front does not hide the session.
	if r := get("GET", "/internal/verify", "wiki.example.org", &http.Cookie{Name: auth.HostSessionCookieName, Value: strings.Repeat("j", 43)}, own); r.StatusCode != 200 {
		t.Fatalf("hidden by another cookie: %d", r.StatusCode)
	}
	// The session is good for that one site: its app could have caught the code.
	for _, h := range []string{"bank.example.org", "docs.example.com"} {
		if r := get("GET", "/internal/verify", h, own); r.StatusCode == 200 {
			t.Fatalf("the session of wiki opens %s", h)
		}
	}
	if r := get("GET", "/internal/session", "auth.example.com", own); r.Header.Get("X-Forwarded-User") != "" {
		t.Fatal("the session of wiki is one at the portal")
	}
	if _, loc := local(get("GET", handoff, "auth.example.com", own)); loc.Path != "/login" {
		t.Fatalf("the session of wiki hands itself on: %s", loc)
	}
	if got, _ := l.store.GetUserByUsername(ctx, "zoe"); got.Sessions != 1 {
		t.Fatalf("%d sessions for one sign-in", got.Sessions)
	}
	// Only sites with SSO here are somewhere to go.
	for _, to := range []string{"https://docs.example.com/", "https://evil.example.net/", "http://wiki.example.org/", "https://a@wiki.example.org/", "https://wiki.example.org:8443/"} {
		if r := get("GET", "/_auth/handoff?"+url.Values{"to": {to}, "state": {"s"}}.Encode(), "auth.example.com", signedIn); r.StatusCode != 400 {
			t.Errorf("%s: %d %s", to, r.StatusCode, r.Header.Get("Location"))
		}
	}
	// Refused, they can still go there as someone else.
	if _, err := l.store.UpdateUser(ctx, "zoe", nil, true, ""); err != nil {
		t.Fatal(err)
	}
	denied := get("GET", "/internal/verify", "wiki.example.org", own, mark)
	if _, loc := local(denied); loc.Path != "/denied" || !strings.HasPrefix(loc.Query().Get("next"), "https://auth.example.com/_auth/handoff?") {
		t.Fatal(loc)
	}
	// Signing out on one domain signs out on all.
	out := get("POST", "/_auth/logout", "wiki.example.org", &http.Cookie{Name: auth.HostSessionCookieName, Value: strings.Repeat("j", 43)}, own)
	if out.StatusCode != 204 || cookie(out, auth.HostSessionCookieName).Domain != "" {
		t.Fatalf("%d %v", out.StatusCode, out.Cookies())
	}
	if r := get("GET", "/internal/verify", "wiki.example.org", own); r.StatusCode == 200 {
		t.Fatal("still signed in")
	}
	if _, loc := local(get("GET", handoff, "auth.example.com", signedIn)); loc.Path != "/login" {
		t.Fatal("still signed in at the portal")
	}
}

func TestServersJoinAndCarryProjects(t *testing.T) {
	l := newLab(t)
	dir, err := os.MkdirTemp("/tmp", "aegis-hub-*")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	l.Server.cfg.TunnelDir = dir
	ctx, cancel := context.WithCancel(context.Background())
	hub := tunnel.NewHub(dir)
	hubDone := make(chan struct{})
	go func() { _ = hub.Serve(ctx); close(hubDone) }()
	go l.Server.RunTunnel(ctx)
	defer func() { cancel(); <-hubDone }()

	if got := l.do(409, "POST", "/servers", `{"name":"home"}`); got["code"] != "no_tunnel" {
		t.Fatal(got)
	}
	root := func(want int, method, body string) {
		t.Helper()
		rec := httptest.NewRecorder()
		r := httptest.NewRequest(method, "/api/v1/tunnel", strings.NewReader(body))
		l.managementHandler().ServeHTTP(rec, r.WithContext(context.WithValue(context.WithValue(ctx, ctxKeyActor, store.ReservedRootActor), ctxKeyPeerUID, uint32(0))))
		if rec.Code != want {
			t.Fatalf("%s tunnel = %d: %s", method, rec.Code, rec.Body)
		}
	}
	l.do(403, "PUT", "/tunnel", `{}`) // root only: not for the web panel
	free, err := net.ListenUDP("udp", nil)
	if err != nil {
		t.Fatal(err)
	}
	port := free.LocalAddr().(*net.UDPAddr).Port
	_ = free.Close()
	root(200, "PUT", fmt.Sprintf(`{"port":%d,"endpoint":"127.0.0.1"}`, port))
	waitFor(t, func() bool { return l.do(200, "GET", "/tunnel", "")["running"] == true })
	token := l.do(201, "POST", "/servers", `{"name":"home"}`)["token"].(string)
	l.do(409, "POST", "/servers", `{"name":"home"}`)
	state := func() string {
		return l.do(200, "GET", "/servers", "")["servers"].([]any)[0].(map[string]any)["state"].(string)
	}
	if s := state(); s != "waiting" {
		t.Fatal(s)
	}

	tok, err := tunnel.ParseToken(token)
	if err != nil {
		t.Fatal(err)
	}
	key, _, _ := tunnel.NewKey()
	agent := &tunnel.Agent{Path: filepath.Join(dir, "agent.json"), Version: "v1"}
	if err := (&tunnel.AgentState{Token: tok, PrivateKey: key, Allow: tunnel.DefaultAllow}).Save(agent.Path); err != nil {
		t.Fatal(err)
	}
	agentDone := make(chan struct{})
	go func() { _ = agent.Run(ctx); close(agentDone) }()
	defer func() { cancel(); <-agentDone }()
	waitFor(t, func() bool { return state() == "connected" })

	app := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte("from home")) }))
	defer app.Close()
	l.do(400, "POST", "/projects", `{"name":"nas","domain":"nas.example.com","server":"nowhere","upstream":"127.0.0.1:1","auth_mode":"public"}`)
	l.do(201, "POST", "/projects", `{"name":"nas","domain":"nas.example.com","server":"home","upstream":"`+strings.TrimPrefix(app.URL, "http://")+`","auth_mode":"public"}`)
	p, _ := l.store.GetProjectByDomain(ctx, "nas.example.com")
	sock := filepath.Join(dir, "project-1.sock")
	if p.Server != "home" || !strings.Contains(l.projectsFile(), "reverse_proxy unix/"+sock) {
		t.Fatalf("%+v\n%s", p, l.projectsFile())
	}
	waitFor(t, func() bool { _, err := os.Stat(sock); return err == nil })

	// SSH: off until asked for, then at hub.<domain> for every server.
	info := func() map[string]any { return l.do(200, "GET", "/tunnel", "")["ssh"].(map[string]any) }
	if info()["enabled"] != false {
		t.Fatal(info())
	}
	sshd, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer sshd.Close()
	go func() {
		for {
			c, err := sshd.Accept()
			if err != nil {
				return
			}
			_, _ = c.Write([]byte("SSH-2.0-home\r\n"))
			_ = c.Close()
		}
	}()
	taken, err := net.Listen("tcp", ":0")
	if err != nil {
		t.Fatal(err)
	}
	sshPort := taken.Addr().(*net.TCPAddr).Port
	_ = taken.Close()
	root(400, "PUT", `{"ssh":{"enabled":true,"port":70000}}`)
	root(200, "PUT", fmt.Sprintf(`{"ssh":{"enabled":true,"port":%d}}`, sshPort))
	if got := info(); got["host"] != "hub.example.com" || !strings.HasPrefix(got["fingerprint"].(string), "SHA256:") {
		t.Fatal(got)
	}
	l.do(400, "PATCH", "/servers/home", `{"ssh":"no port"}`)
	l.do(404, "PATCH", "/servers/nowhere", `{"ssh":""}`)
	l.do(200, "PATCH", "/servers/home", `{"ssh":"`+sshd.Addr().String()+`"}`)
	visit := func() string {
		c, err := ssh.Dial("tcp", fmt.Sprintf("127.0.0.1:%d", sshPort), &ssh.ClientConfig{User: "x", HostKeyCallback: ssh.InsecureIgnoreHostKey(), Timeout: 5 * time.Second})
		if err != nil {
			return ""
		}
		defer c.Close()
		far, err := c.Dial("tcp", "home.hub.example.com:22")
		if err != nil {
			return ""
		}
		raw, _ := io.ReadAll(far)
		return string(raw)
	}
	waitFor(t, func() bool { return visit() == "SSH-2.0-home\r\n" })
	hosts, err := hostsInUse(ctx, l.store)
	if err != nil || !slices.ContainsFunc(hosts, func(h hostInUse) bool { return h.Host == "hub.example.com" && h.SSH }) {
		t.Fatal(hosts, err)
	}
	l.do(200, "PATCH", "/servers/home", `{"ssh":""}`)
	waitFor(t, func() bool { return visit() == "" })
	before := info()["fingerprint"]
	root(200, "PUT", `{"ssh":{"enabled":false}}`)
	root(200, "PUT", `{"ssh":{"enabled":true}}`)
	if got := info(); got["fingerprint"] != before || got["port"] != float64(sshPort) {
		t.Fatal(got)
	}

	l.do(409, "DELETE", "/servers/home", "")
	root(409, "DELETE", "")
	l.do(200, "PUT", "/projects/nas", `{"server":""}`)
	if !strings.Contains(l.projectsFile(), "reverse_proxy 127.0.0.1:") {
		t.Fatal(l.projectsFile())
	}
	l.do(204, "DELETE", "/servers/home", "")
	root(204, "DELETE", "")
}

// Caddy gets a new name at Cloudflare once it is known there, and all others
// at once.
func TestNewNamesWaitForTheirRecords(t *testing.T) {
	l := newLab(t)
	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	l.Server.dns.publicIPs = func(context.Context) []netip.Addr { return []netip.Addr{netip.MustParseAddr("1.2.3.4")} }
	var mu sync.Mutex
	live := map[string]bool{}
	old := dns.IsLive
	defer func() { dns.IsLive = old }()
	dns.IsLive = func(_ context.Context, _, host string, _ []netip.Addr) bool {
		mu.Lock()
		defer mu.Unlock()
		return live[host]
	}
	if err := l.store.SaveDomain(ctx, store.Domain{Name: "example.org", DNS: store.DNSCloudflare, AutoDNS: true, Token: "t", ZoneID: "z"}); err != nil {
		t.Fatal(err)
	}
	go l.Server.RunSync(ctx)
	fresh := func(answer map[string]any) string {
		return fmt.Sprint(answer["project"].(map[string]any)["new_domains"])
	}

	p := l.do(201, "POST", "/projects", `{"name":"a","domains":["a.example.org","a.example.com"],"upstream":"127.0.0.1:1","auth_mode":"public"}`)
	if f := l.projectsFile(); fresh(p) != "[a.example.org]" || strings.Contains(f, "a.example.org") || !strings.Contains(f, "a.example.com {") {
		t.Fatalf("%s\n%s", fresh(p), f)
	}
	// Another change meanwhile does not let it slip in.
	l.do(201, "POST", "/projects", `{"name":"b","domains":["b.example.com"],"upstream":"127.0.0.1:1","auth_mode":"public"}`)
	if strings.Contains(l.projectsFile(), "a.example.org") {
		t.Fatal(l.projectsFile())
	}
	mu.Lock()
	live["a.example.org"] = true
	mu.Unlock()
	for end := time.Now().Add(10 * time.Second); !strings.Contains(l.projectsFile(), "a.example.com, a.example.org {"); time.Sleep(20 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal(l.projectsFile())
		}
	}
	if got := fresh(l.do(200, "PUT", "/projects/a", `{"note":"x"}`)); got != "[]" {
		t.Fatal(got)
	}
	// A change that fails holds nothing back.
	l.do(409, "POST", "/projects", `{"name":"a","domains":["c.example.org"],"upstream":"127.0.0.1:1","auth_mode":"public"}`)
	if held := l.Server.heldOf([]string{"a.example.org", "c.example.org"}); len(held) > 0 {
		t.Fatal(held)
	}
	// Caddy is asked at once whether it will take the name: later, it would
	// keep every other site from changing.
	const d = `{"name":"d","domains":["d.example.org"],"upstream":"127.0.0.1:1","auth_mode":"public"}`
	l.refuse.Store(true)
	before := l.projectsFile()
	if got := l.do(502, "POST", "/projects", d); !strings.Contains(got["detail"].(string), "ambiguous") {
		t.Fatal(got)
	}
	l.refuse.Store(false)
	l.caddyDown()
	if got := l.do(503, "POST", "/projects", d); got["code"] != "caddy_down" || !strings.Contains(fmt.Sprint(got["sites"]), "d.example.org") {
		t.Fatal(got)
	}
	l.caddyUp()
	if held := l.Server.heldOf([]string{"d.example.org"}); len(held) > 0 || l.projectsFile() != before {
		t.Fatal(held, l.projectsFile())
	}
	l.do(201, "POST", "/projects", d)
	if strings.Contains(l.projectsFile(), "d.example.org") {
		t.Fatal(l.projectsFile())
	}
	// Taking access away works meanwhile, also without Caddy.
	l.caddyDown()
	l.do(200, "PUT", "/projects/b", `{"enabled":false}`)
	l.caddyUp()
	mu.Lock()
	live["d.example.org"] = true
	mu.Unlock()
	for end := time.Now().Add(20 * time.Second); len(l.Server.heldOf([]string{"d.example.org"})) > 0; time.Sleep(20 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("still held")
		}
	}
}

// The DNS of a name that was just added is known with the next answer, and
// asking for the names alone never looks.
func TestNewNamesAreLookedUpAtOnce(t *testing.T) {
	l := newLab(t)
	l.Server.dns.publicIPs = func(context.Context) []netip.Addr { return nil }
	l.do(200, "PUT", "/domains/aegis.invalid", `{}`)
	l.do(201, "POST", "/projects", `{"name":"a","domains":["a.aegis.invalid"],"upstream":"127.0.0.1:1","auth_mode":"public"}`)
	known := func() bool {
		l.Server.dns.mu.Lock()
		defer l.Server.dns.mu.Unlock()
		_, ok := l.Server.dns.states["a.aegis.invalid"]
		return ok
	}
	if l.do(200, "GET", "/domains?check=0", ""); known() {
		t.Fatal("?check=0 looked at the DNS")
	}
	if l.do(200, "GET", "/domains", ""); !known() {
		t.Fatal("the new name was not looked up")
	}
}

// One domain: what its token can do, and every record there, whoever made it.
func TestDomainAtCloudflare(t *testing.T) {
	l := newLab(t)
	l.Server.dns.publicIPs = func(context.Context) []netip.Addr { return []netip.Addr{netip.MustParseAddr("1.2.3.4")} }
	mark, err := l.store.InstanceID(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	allowed, permissions := true, ""
	cf := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		result := `[]`
		switch {
		case !allowed:
			w.WriteHeader(http.StatusForbidden)
			fmt.Fprint(w, `{"success":false,"errors":[{"message":"no"}]}`)
			return
		case strings.HasSuffix(r.URL.Path, "/verify"):
			result = `{"status":"active"}`
		case r.URL.Path == "/zones" && r.URL.Query().Get("name") == "example.org":
			result = `[{"id":"z","name":"example.org","permissions":` + permissions + `}]`
		case r.URL.Path == "/zones/z/dns_records" && r.URL.Query().Get("name") == "" && r.URL.Query().Get("comment.exact") == "":
			result = `[{"type":"MX","name":"example.org","content":"mx.example.net","priority":10,"ttl":1,"comment":"mail"},
				{"type":"A","name":"a.example.org","content":"1.2.3.4","ttl":120,"comment":"managed by aegis ` + mark + `"},
				{"type":"A","name":"z.example.org","content":"9.9.9.9","ttl":120,"comment":"managed by aegis other"}]`
		}
		fmt.Fprint(w, `{"success":true,"result":`+result+`}`)
	}))
	defer cf.Close()
	l.Server.dns.cloudflare = cf.URL
	set := func(v bool, p string) {
		mu.Lock()
		defer mu.Unlock()
		allowed, permissions = v, p
	}
	token := func(answer map[string]any) map[string]any {
		got, _ := answer["domain"].(map[string]any)["cloudflare"].(map[string]any)
		return got
	}

	set(true, `["#dns_records:read"]`)
	if got := l.do(400, "PUT", "/domains/example.org", `{"dns":"cloudflare","token":"t"}`); !strings.Contains(got["detail"].(string), "only read") {
		t.Fatal(got)
	}
	// While the domain is elsewhere, a record at Cloudflare leads nobody here.
	old := dns.Lookup
	defer func() { dns.Lookup = old }()
	dns.Lookup = func(context.Context, string) ([]netip.Addr, error) { return nil, &net.DNSError{IsNotFound: true} }
	set(true, `["#dns_records:edit"],"status":"pending"`)
	l.do(200, "PUT", "/domains/example.org", `{"dns":"cloudflare","token":"cf-secret"}`)
	l.do(201, "POST", "/projects", `{"name":"far","domains":["far.example.org"],"upstream":"127.0.0.1:1","auth_mode":"public"}`)
	l.Server.unhold("far.example.org")
	got := l.do(200, "GET", "/domains/example.org?check=1", "")
	if h := got["domain"].(map[string]any)["hosts"].([]any)[0].(map[string]any); token(got)["state"] != dns.TokenPending || h["state"] != dns.Missing {
		t.Fatal(got)
	}
	l.do(204, "DELETE", "/projects/far", "")
	set(true, `["#dns_records:edit"]`)
	l.do(200, "PUT", "/domains/example.org", `{"dns":"cloudflare","token":"cf-secret"}`)
	l.do(404, "GET", "/domains/example.net", "")

	got = l.do(200, "GET", "/domains/example.org", "")
	if token(got)["state"] != dns.TokenOK {
		t.Fatal(got)
	}
	var seen []string
	for _, r := range got["records"].([]any) {
		r := r.(map[string]any)
		seen = append(seen, fmt.Sprint(r["type"], " ", r["name"], " ", r["by_aegis"], " ", r["comment"]))
	}
	if s := strings.Join(seen, "; "); s != "A a.example.org true <nil>; MX example.org false mail; A z.example.org false managed by aegis other" {
		t.Fatal(s)
	}
	if strings.Contains(fmt.Sprint(got), "cf-secret") {
		t.Fatal(got)
	}

	// A token that stops working is said, and the page still answers.
	set(false, "")
	if got = l.do(200, "GET", "/domains/example.org?check=1", ""); token(got)["state"] != dns.TokenRefused || len(got["records"].([]any)) != 0 {
		t.Fatal(got)
	}
	// Removed all the same, but nobody is told that its records are gone.
	if got = l.do(200, "DELETE", "/domains/example.org", ""); !strings.Contains(fmt.Sprint(got["warning"]), "may still be at Cloudflare") {
		t.Fatal(got)
	}
	set(true, `["#dns_records:edit"]`)
	l.do(200, "PUT", "/domains/example.org", `{"dns":"cloudflare","token":"cf-secret"}`)
	l.do(204, "DELETE", "/domains/example.org", "")
	l.do(200, "PUT", "/domains/example.org", `{"dns":"cloudflare","token":"cf-secret"}`)
	l.do(200, "PUT", "/domains/example.org", `{"dns":"manual"}`)
	if got = l.do(200, "GET", "/domains/example.org", ""); token(got) != nil || got["domain"].(map[string]any)["dns"] != "manual" {
		t.Fatal(got)
	}
}

// One look that finds no IPv4 address does not take it away from the records.
func TestAddressIsKeptForAWhile(t *testing.T) {
	l := newLab(t)
	ip4, ip6 := netip.MustParseAddr("1.2.3.4"), netip.MustParseAddr("2001:db8::1")
	var now []netip.Addr
	l.Server.dns.publicIPs = func(context.Context) []netip.Addr { return now }
	look := func(found ...netip.Addr) netip.Addr {
		now = found
		l.Server.refreshDNS(context.Background())
		return l.Server.dns.ips[0]
	}
	if got := look(ip6); got != ip6 { // a server without IPv4
		t.Fatal(got)
	}
	for _, found := range [][]netip.Addr{{ip4, ip6}, {ip6}, {ip6}, {ip4}, {ip6}} {
		if got := look(found...); got != ip4 {
			t.Fatalf("%v: %v", found, got)
		}
	}
	now = nil
	l.Server.refreshDNS(context.Background())
	if got := look(ip6); got != ip4 {
		t.Fatalf("after a round without any: %v", got)
	}
	l.Server.dns.families = [2]family{} // the daemon starts again
	if got := look(ip6); got != ip4 {
		t.Fatalf("after a restart: %v", got)
	}
	l.Server.dns.families[four].at = time.Now().Add(-addressKept)
	for range 2 { // and it does not come back
		if got := look(ip6); got != ip6 {
			t.Fatal(got)
		}
	}
}
