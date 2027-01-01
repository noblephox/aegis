package tunnel

import (
	"fmt"
	"io"
	"net"
	"net/netip"
	"runtime"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
)

func freeTCP(t *testing.T) int {
	t.Helper()
	ln, err := net.Listen("tcp", ":0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	return ln.Addr().(*net.TCPAddr).Port
}

// echo stands for the SSH server of a server: it says who visits, then
// repeats what it hears.
func echo(t *testing.T) string {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ln.Close() })
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func() {
				defer c.Close()
				host, _, _ := net.SplitHostPort(c.RemoteAddr().String())
				fmt.Fprintf(c, "%-15s", host)
				_, _ = io.Copy(c, c)
			}()
		}
	}()
	return ln.Addr().String()
}

func sshWorld(t *testing.T) (*world, string) {
	t.Helper()
	w := newWorld(t)
	w.run(t)
	w.accept(t)
	until(t, "the server is connected", func() bool { return w.hub.State().Peers["home"].Connected })
	key, err := NewSSHKey()
	if err != nil {
		t.Fatal(err)
	}
	target := echo(t)
	w.cfg.SSH = &SSH{Port: freeTCP(t), Host: "hub.example.com", Key: key, Servers: []SSHServer{{"home", ServerAddr(1), target}}}
	if err := w.hub.Apply(w.cfg); err != nil {
		t.Fatal(err)
	}
	return w, target
}

func (w *world) visit(t *testing.T) *ssh.Client {
	t.Helper()
	signer, err := sshSigner(w.cfg.SSH.Key)
	if err != nil {
		t.Fatal(err)
	}
	c, err := ssh.Dial("tcp", net.JoinHostPort("127.0.0.1", itoa(w.cfg.SSH.Port)), &ssh.ClientConfig{
		User: "whoever", HostKeyCallback: ssh.FixedHostKey(signer.PublicKey()), Timeout: 10 * time.Second})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = c.Close() })
	return c
}

func read(t *testing.T, r io.Reader, n int) string {
	t.Helper()
	buf := make([]byte, n)
	if _, err := io.ReadFull(r, buf); err != nil {
		t.Fatal(err)
	}
	return strings.TrimSpace(string(buf))
}

func TestSSHLeadsToServers(t *testing.T) {
	w, _ := sshWorld(t)
	c := w.visit(t)
	for _, name := range []string{"home.hub.example.com:22", "HOME.Hub.example.com.:22", "home:22"} {
		far, err := c.Dial("tcp", name)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		from := read(t, far, 15)
		if want := standIn(netip.MustParseAddr("127.0.0.1")).String(); runtime.GOOS == "linux" && from != want {
			t.Fatalf("it comes from %s, not %s", from, want)
		}
		if _, err := io.WriteString(far, "hello"); err != nil {
			t.Fatal(err)
		}
		if got := read(t, far, 5); got != "hello" {
			t.Fatal(got)
		}
		_ = far.Close()
	}
	until(t, "three visits are written down", func() bool {
		n := 0
		for _, e := range w.hub.State().SSHEvents {
			if e.Kind == SSHClosed && e.Server == "home" && e.IP == "127.0.0.1" {
				n++
			}
		}
		return n == 3
	})
}

func TestSSHLeadsNowhereElse(t *testing.T) {
	w, target := sshWorld(t)
	c := w.visit(t)
	_, port, _ := net.SplitHostPort(target)
	var said []string
	for _, name := range []string{"office.hub.example.com:22", "127.0.0.1:22", target, "home:" + port, "hub.example.com:22", "home.evil.com:22"} {
		far, err := c.Dial("tcp", name)
		if err == nil {
			_ = far.Close()
			t.Fatalf("%s is open", name)
		}
		said = append(said, err.Error())
	}
	for _, s := range said {
		if s != said[0] {
			t.Fatalf("answers differ: %q", said)
		}
	}
	if _, err := c.NewSession(); err == nil || !strings.Contains(err.Error(), "ssh -J hub.example.com") {
		t.Fatalf("a shell: %v", err)
	}
	if _, err := c.Listen("tcp", "127.0.0.1:0"); err == nil {
		t.Fatal("it listens for a visitor")
	}
}

func TestSSHEndsWithItsServer(t *testing.T) {
	w, _ := sshWorld(t)
	far, err := w.visit(t).Dial("tcp", "home:22")
	if err != nil {
		t.Fatal(err)
	}
	read(t, far, 15)

	// A change that has nothing to do with it does not end it.
	next := *w.cfg.SSH
	next.Servers = append([]SSHServer{{"office", ServerAddr(2), DefaultSSHTarget}}, next.Servers...)
	w.cfg.SSH = &next
	if err := w.hub.Apply(w.cfg); err != nil {
		t.Fatal(err)
	}
	if _, err := io.WriteString(far, "still"); err != nil {
		t.Fatal(err)
	}
	if got := read(t, far, 5); got != "still" {
		t.Fatal(got)
	}

	last := next
	last.Servers = next.Servers[:1]
	w.cfg.SSH = &last
	if err := w.hub.Apply(w.cfg); err != nil {
		t.Fatal(err)
	}
	if _, err := far.Read(make([]byte, 1)); err == nil {
		t.Fatal("the way is closed, the visit goes on")
	}

	w.cfg.SSH = nil
	if err := w.hub.Apply(w.cfg); err != nil {
		t.Fatal(err)
	}
	if _, err := net.DialTimeout("tcp", net.JoinHostPort("127.0.0.1", itoa(last.Port)), time.Second); err == nil {
		t.Fatal("it is off, and answers")
	}

	// Another name on the same port works at once.
	w.cfg.SSH = &last
	for _, host := range []string{"a.example.com", "b.example.com", "c.example.com"} {
		renamed := last
		renamed.Host = host
		w.cfg.SSH = &renamed
		if err := w.hub.Apply(w.cfg); err != nil {
			t.Fatal(err)
		}
		if problem := w.hub.State().SSHError; problem != "" {
			t.Fatal(problem)
		}
	}
}

func TestSSHPortTaken(t *testing.T) {
	w := newWorld(t)
	ln, err := net.Listen("tcp", ":0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	key, _ := NewSSHKey()
	w.cfg.SSH = &SSH{Port: ln.Addr().(*net.TCPAddr).Port, Host: "hub.example.com", Key: key}
	w.cfg.Routes = []Route{{Socket: "a.sock", Server: ServerAddr(1), Target: "127.0.0.1:1"}}
	if err := w.hub.Apply(w.cfg); err != nil {
		t.Fatalf("it stops the rest: %v", err)
	}
	if st := w.hub.State(); st.SSHError == "" || st.Error != "" {
		t.Fatalf("%+v", st)
	}
	_ = ln.Close()
	until(t, "it takes the port once it is free", func() bool { return w.hub.State().SSHError == "" })
	w.visit(t)
}

func TestSSHVisitorsAreLimited(t *testing.T) {
	j := &jump{conns: map[net.Conn]bool{}, visitors: map[netip.Prefix]*visitor{}}
	now := time.Now()
	in := func(ip string, at time.Time) (net.Conn, bool) {
		a, b := net.Pipe()
		t.Cleanup(func() { _, _ = a.Close(), b.Close() })
		return a, j.admit(a, netOf(netip.MustParseAddr(ip)), at)
	}
	for i := range sshBurst {
		c, ok := in("2001:db8::"+fmt.Sprint(i+1), now)
		if !ok {
			t.Fatalf("visit %d is refused", i)
		}
		j.leave(c, netOf(netip.MustParseAddr("2001:db8::1")))
	}
	if _, ok := in("2001:db8::ffff", now); ok {
		t.Fatal("one network may come as often as it likes")
	}
	if _, ok := in("203.0.113.5", now); !ok {
		t.Fatal("another visitor pays for it")
	}
	if _, ok := in("2001:db8::1", now.Add(2*time.Second)); !ok {
		t.Fatal("it stays shut out")
	}
}

func TestStandIn(t *testing.T) {
	a, b := standIn(netip.MustParseAddr("203.0.113.5")), standIn(netip.MustParseAddr("203.0.113.6"))
	if a == b || !a.IsLoopback() || a.As4()[1] == 0 {
		t.Fatal(a, b)
	}
	if standIn(netip.MustParseAddr("2001:db8::1")) != standIn(netip.MustParseAddr("2001:db8::2")) {
		t.Fatal("one network has many")
	}
}
