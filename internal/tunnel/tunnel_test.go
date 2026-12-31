package tunnel

import (
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"io"
	mrand "math/rand/v2"
	"net"
	"net/http"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/amnezia-vpn/amneziawg-go/v3/conn"
)

// lossy loses one packet in a hundred, like a bad connection.
type lossy struct{ conn.Bind }

func (l lossy) Send(bufs [][]byte, ep conn.Endpoint) error {
	var kept [][]byte
	for _, b := range bufs {
		if mrand.IntN(100) != 0 {
			kept = append(kept, b)
		}
	}
	if len(kept) == 0 {
		return nil
	}
	return l.Bind.Send(kept, ep)
}

func TestLostPackets(t *testing.T) {
	old := newBind
	newBind = func() conn.Bind { return lossy{old()} }
	defer func() { newBind = old }()
	w := newWorld(t)
	app, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer app.Close()
	body := bytes.Repeat([]byte("0123456789abcdef"), 1<<15) // 512 KB; the race detector makes encryption very slow
	go func() {
		_ = http.Serve(app, http.HandlerFunc(func(rw http.ResponseWriter, _ *http.Request) { _, _ = rw.Write(body) }))
	}()
	stop := w.run(t)
	defer stop()
	w.accept(t)
	until(t, "the server is connected", func() bool { return w.hub.State().Peers["home"].Connected })
	w.cfg.Routes = []Route{{Socket: "a.sock", Server: ServerAddr(1), Target: app.Addr().String()}}
	if err := w.hub.Apply(w.cfg); err != nil {
		t.Fatal(err)
	}
	got, err := w.get("a.sock")
	if err != nil || got != string(body) {
		t.Fatalf("%d bytes, %v", len(got), err)
	}
}

func freeUDP(t *testing.T) int {
	t.Helper()
	c, err := net.ListenPacket("udp4", ":0")
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	return c.LocalAddr().(*net.UDPAddr).Port
}

func until(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for end := time.Now().Add(20 * time.Second); time.Now().Before(end); time.Sleep(20 * time.Millisecond) {
		if ok() {
			return
		}
	}
	t.Fatalf("never happened: %s", what)
}

// world is a hub, and one agent with a token.
type world struct {
	hub   *Hub
	cfg   Config
	agent *Agent
	dir   string
}

func newWorld(t *testing.T) *world {
	t.Helper()
	dir, err := os.MkdirTemp("/tmp", "aegis-tun-*") // short enough for macOS
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	params, err := NewParams()
	if err != nil {
		t.Fatal(err)
	}
	private, public, _ := NewKey()
	joinPrivate, joinPublic, _ := NewKey()
	own, _, _ := NewKey()
	w := &world{hub: NewHub(dir), dir: dir}
	w.cfg = Config{Port: freeUDP(t), PrivateKey: private, Params: params,
		Peers: []Peer{{Name: "home", PublicKey: joinPublic, Addr: JoinAddr(1), Join: true}}}
	if err := w.hub.Apply(w.cfg); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = w.hub.Apply(Config{}) })
	tok := Token{Name: "home", Endpoint: net.JoinHostPort("127.0.0.1", itoa(w.cfg.Port)), HubKey: public, Params: params,
		JoinKey: joinPrivate, JoinAddr: JoinAddr(1), Addr: ServerAddr(1), Expires: time.Now().Add(time.Hour)}
	back, err := ParseToken(tok.String())
	if err != nil {
		t.Fatal(err)
	}
	w.agent = &Agent{Path: filepath.Join(dir, "agent.json"), Version: "v9"}
	st := AgentState{Token: back, PrivateKey: own, Allow: DefaultAllow}
	if err := st.Save(w.agent.Path); err != nil {
		t.Fatal(err)
	}
	return w
}

func itoa(n int) string {
	return netip.AddrPortFrom(HubAddr, uint16(n)).String()[len(HubAddr.String())+1:]
}

// accept does the daemon's part of a join.
func (w *world) accept(t *testing.T) {
	t.Helper()
	until(t, "the agent asks to join", func() bool { return len(w.hub.State().Joins) == 1 })
	j := w.hub.State().Joins[0]
	w.cfg.Peers = []Peer{{Name: "home", PublicKey: j.PublicKey, Addr: ServerAddr(1)}}
	if err := w.hub.Apply(w.cfg); err != nil {
		t.Fatal(err)
	}
}

func (w *world) run(t *testing.T) (stop func()) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { _ = w.agent.Run(ctx); close(done) }()
	stop = func() { cancel(); <-done }
	t.Cleanup(stop)
	return stop
}

func (w *world) get(socket string) (string, error) {
	c := http.Client{Timeout: 25 * time.Second, Transport: &http.Transport{DisableKeepAlives: true, DialContext: func(context.Context, string, string) (net.Conn, error) {
		return net.Dial("unix", filepath.Join(w.dir, socket))
	}}}
	resp, err := c.Get("http://x/")
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	return string(raw), err
}

func TestJoinThenCarry(t *testing.T) {
	w := newWorld(t)
	big := make([]byte, 1<<20)
	_, _ = rand.Read(big)
	app, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer app.Close()
	go func() {
		_ = http.Serve(app, http.HandlerFunc(func(rw http.ResponseWriter, _ *http.Request) { _, _ = rw.Write(big) }))
	}()
	stop := w.run(t)
	w.accept(t)
	until(t, "the server is connected", func() bool { return w.hub.State().Peers["home"].Connected })
	if v := w.hub.State().Peers["home"].Version; v != "v9" {
		t.Fatalf("version %q", v)
	}
	st, _ := LoadAgent(w.agent.Path)
	if !st.Joined || st.JoinKey != "" {
		t.Fatalf("not saved as joined: %+v", st)
	}

	w.cfg.Routes = []Route{{Socket: "a.sock", Server: ServerAddr(1), Target: app.Addr().String()}}
	if err := w.hub.Apply(w.cfg); err != nil {
		t.Fatal(err)
	}
	if got, err := w.get("a.sock"); err != nil || !bytes.Equal([]byte(got), big) {
		t.Fatalf("1 MB came back wrong: %d bytes, %v", len(got), err)
	}

	// The agent decides what it opens, and says why not.
	for target, want := range map[string]string{
		"192.0.2.1:80": "does not allow",
		"127.0.0.1:1":  "nothing answers",
	} {
		w.cfg.Routes = []Route{{Socket: "b.sock", Server: ServerAddr(1), Target: target}}
		if err := w.hub.Apply(w.cfg); err != nil {
			t.Fatal(err)
		}
		if _, err := w.get("b.sock"); err == nil {
			t.Fatalf("%s was opened", target)
		}
		if why := w.hub.State().Routes["b.sock"]; !strings.Contains(why, want) {
			t.Fatalf("%s: %q", target, why)
		}
	}
	if _, err := w.get("a.sock"); err == nil {
		t.Fatal("a removed route still works")
	}

	// An app that comes back is noticed without a visitor.
	late, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := late.Addr().String()
	_ = late.Close()
	w.cfg.Routes = []Route{{Socket: "c.sock", Server: ServerAddr(1), Target: addr}}
	if err := w.hub.Apply(w.cfg); err != nil {
		t.Fatal(err)
	}
	if _, err := w.get("c.sock"); err == nil || w.hub.State().Routes["c.sock"] == "" {
		t.Fatal("nothing listens there")
	}
	if late, err = net.Listen("tcp", addr); err != nil {
		t.Skip("the port was taken meanwhile")
	}
	defer late.Close()
	until(t, "the app is back", func() bool { return w.hub.State().Routes["c.sock"] == "" })

	// The hub restarts and does not know where the server is: it calls again.
	if err := w.hub.Apply(Config{}); err != nil {
		t.Fatal(err)
	}
	time.Sleep(time.Second)
	if err := w.hub.Apply(w.cfg); err != nil {
		t.Fatal(err)
	}
	until(t, "the server calls again", func() bool { return w.hub.State().Peers["home"].Connected })

	// It comes back after a restart, with the key it made.
	stop()
	until(t, "the server is gone", func() bool { return !w.hub.State().Peers["home"].Connected })
	w.run(t)
	until(t, "the server is back", func() bool { return w.hub.State().Peers["home"].Connected })
}

// Caddy keeps its connections: another address, or a rule that is gone, has to
// count for those too.
func TestOpenConnectionsFollow(t *testing.T) {
	w := newWorld(t)
	app := func(name string) string {
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = ln.Close() })
		go func() {
			_ = http.Serve(ln, http.HandlerFunc(func(rw http.ResponseWriter, _ *http.Request) { _, _ = io.WriteString(rw, name) }))
		}()
		return ln.Addr().String()
	}
	stop := w.run(t)
	defer stop()
	w.accept(t)
	until(t, "the server is connected", func() bool { return w.hub.State().Peers["home"].Connected })
	client := &http.Client{Timeout: 10 * time.Second, Transport: &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return new(net.Dialer).DialContext(ctx, "unix", filepath.Join(w.dir, "a.sock"))
	}}}
	get := func() string {
		res, err := client.Get("http://app/")
		if err != nil {
			return ""
		}
		defer res.Body.Close()
		body, _ := io.ReadAll(res.Body)
		return string(body)
	}
	for _, name := range []string{"one", "two"} {
		w.cfg.Routes = []Route{{Socket: "a.sock", Server: ServerAddr(1), Target: app(name)}}
		if err := w.hub.Apply(w.cfg); err != nil {
			t.Fatal(err)
		}
		for range 2 {
			if got := get(); got != name {
				t.Fatalf("%q answers, not %q", got, name)
			}
		}
	}
	st, err := LoadAgent(w.agent.Path)
	if err != nil {
		t.Fatal(err)
	}
	st.Allow = nil
	if err := st.Save(w.agent.Path); err != nil {
		t.Fatal(err)
	}
	until(t, "the app is closed", func() bool { return get() == "" })
}

func TestTokenWorksOnce(t *testing.T) {
	w := newWorld(t)
	st, _ := LoadAgent(w.agent.Path)
	stop := w.run(t)
	w.accept(t)
	until(t, "the server is connected", func() bool { return w.hub.State().Peers["home"].Connected })
	stop()

	// Somebody else with the same token, after its key is gone.
	time.Sleep(joinLinger + 500*time.Millisecond)
	thief := &Agent{Path: filepath.Join(w.dir, "thief.json")}
	st.PrivateKey, _, _ = NewKey()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := thief.Join(ctx, st); err == nil {
		t.Fatal("a used token let somebody in")
	}
	if len(w.hub.State().Joins) != 0 {
		t.Fatal("a used token still asks to join")
	}
}

func TestAnswerToJoinGetsLost(t *testing.T) {
	w := newWorld(t)
	st, _ := LoadAgent(w.agent.Path)
	public, _ := PublicKey(st.PrivateKey)
	w.cfg.Peers = []Peer{{Name: "home", PublicKey: public, Addr: ServerAddr(1)}} // saved, but the agent never heard
	if err := w.hub.Apply(w.cfg); err != nil {
		t.Fatal(err)
	}
	if err := w.agent.Join(context.Background(), st); err != nil {
		t.Fatal(err)
	}
}

func TestControlSocket(t *testing.T) {
	w := newWorld(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = w.hub.Serve(ctx) }()
	c := NewControl(w.dir)
	until(t, "the hub answers", func() bool { _, err := c.State(ctx); return err == nil })
	st, err := c.State(ctx)
	if err != nil || !st.Config.Same(w.cfg) {
		t.Fatalf("state: %+v, %v", st, err)
	}
	if err := c.Apply(ctx, Config{Port: 70000, PrivateKey: w.cfg.PrivateKey, Params: w.cfg.Params}); err == nil {
		t.Fatal("a bad port was accepted")
	}
	if _, err := NewControl(t.TempDir()).State(ctx); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("no hub: %v", err)
	}
}

func TestAllowRules(t *testing.T) {
	rules := []string{"127.0.0.0/8", "192.168.1.5:8080", "fd00::/8", "10.0.0.7"}
	for to, want := range map[string]bool{
		"127.0.0.1:22": true, "192.168.1.5:8080": true, "192.168.1.5:80": false, "192.168.1.6:8080": false,
		"[fd00::1]:80": true, "10.0.0.7:1": true, "169.254.169.254:80": false, "[::ffff:127.0.0.1]:80": true,
	} {
		if got := allowed(rules, netip.MustParseAddrPort(to)); got != want {
			t.Errorf("%s: %v", to, got)
		}
	}
	for _, bad := range []string{"", "home", "1.2.3.4:0", "1.2.3.4/33"} {
		if _, _, err := ParseAllow(bad); err == nil {
			t.Errorf("%q was accepted", bad)
		}
	}
}

func TestParamsNeverMeet(t *testing.T) {
	for range 200 {
		p, err := NewParams()
		if err != nil {
			t.Fatal(err)
		}
		seen := map[string]bool{}
		for _, h := range p.H {
			seen[h] = true
		}
		if len(seen) != 4 || p.S < 12 || p.Jmin >= p.Jmax {
			t.Fatalf("%+v", p)
		}
	}
	if _, err := ParseToken("aegis-join-abc"); err == nil {
		t.Fatal("half a token was accepted")
	}
}
