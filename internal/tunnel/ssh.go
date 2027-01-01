package tunnel

import (
	"bufio"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"
)

// SSH to other servers leads through a jump host here: one port for all of
// them, since an SSH client says which server it wants only to a jump host
// (ssh -J hub.example.com:2222 home.hub.example.com). It passes connections on
// and nothing else. Who may sign in is up to the SSH server at the other end:
// the session is encrypted up to there, and this end cannot read it.

const (
	// DefaultSSHPort is the TCP port of the jump host unless told otherwise.
	DefaultSSHPort = 2222
	// DefaultSSHTarget is where the SSH server of a server is.
	DefaultSSHTarget = "127.0.0.1:22"

	sshHello     = 15 * time.Second // the longest that greeting a visitor takes
	sshIdle      = time.Minute      // a visitor without a connection to a server goes
	sshConns     = 256              // visitors at once
	sshPerIP     = 64               // of one address
	sshChannels  = 16               // connections to servers of one visitor
	sshBurst     = 64               // new visits of one address at once, then
	sshPerSecond = 1                // that many a second
	sshEvents    = 500              // kept for the daemon
)

// SSH is the jump host.
type SSH struct {
	Port    int         `json:"port"`
	Host    string      `json:"host"` // servers are names below it
	Key     string      `json:"key"`  // its host key: an Ed25519 seed in hex
	Servers []SSHServer `json:"servers"`
}

// SSHServer is a server that can be reached.
type SSHServer struct {
	Name   string     `json:"name"`
	Addr   netip.Addr `json:"addr"`
	Target string     `json:"target"`
}

// SSHEvent is one visit that began, ended or failed.
type SSHEvent struct {
	At      time.Time     `json:"at"` // each one has its own
	Kind    string        `json:"kind"`
	Server  string        `json:"server"`
	IP      string        `json:"ip"`
	Lasted  time.Duration `json:"lasted,omitempty"`
	Problem string        `json:"problem,omitempty"`
}

// Kinds of SSHEvent.
const (
	SSHOpened = "open"
	SSHClosed = "close"
	SSHFailed = "fail"
)

// NewSSHKey makes a host key.
func NewSSHKey() (string, error) {
	seed := make([]byte, ed25519.SeedSize)
	_, err := rand.Read(seed)
	return hex.EncodeToString(seed), err
}

func sshSigner(key string) (ssh.Signer, error) {
	seed, err := hex.DecodeString(key)
	if err != nil || len(seed) != ed25519.SeedSize {
		return nil, errors.New("the SSH host key is damaged")
	}
	return ssh.NewSignerFromKey(ed25519.NewKeyFromSeed(seed))
}

// SSHFingerprint is what a client shows at the first visit.
func SSHFingerprint(key string) (string, error) {
	s, err := sshSigner(key)
	if err != nil {
		return "", err
	}
	return ssh.FingerprintSHA256(s.PublicKey()), nil
}

// jump is the running jump host of a hub.
type jump struct {
	hub    *Hub
	server *ssh.ServerConfig
	stop   context.CancelFunc

	mu       sync.Mutex
	cfg      SSH
	ln       net.Listener
	conns    map[net.Conn]bool // nil once it has stopped
	visits   map[*visit]bool
	visitors map[netip.Prefix]*visitor
}

// visitor is one address, or one IPv6 network.
type visitor struct {
	open   int
	tokens float64
	at     time.Time
}

// visit is one connection to a server.
type visit struct {
	to    SSHServer
	close func()
}

// setSSH makes the jump host run next. Visits to servers that stay as they
// are go on. A port that is taken does not stop the rest of the hub.
func (h *Hub) setSSH(next *SSH) error {
	j := h.jump
	if j != nil && (next == nil || j.cfg.Port != next.Port || j.cfg.Host != next.Host || j.cfg.Key != next.Key) {
		j.shut()
		h.jump, j = nil, nil
	}
	if next == nil {
		h.noteSSH(nil)
		return nil
	}
	if j != nil {
		j.setServers(next.Servers)
		return nil
	}
	signer, err := sshSigner(next.Key)
	if err != nil {
		return err
	}
	ctx, stop := context.WithCancel(context.Background())
	j = &jump{hub: h, stop: stop, cfg: *next, conns: map[net.Conn]bool{}, visits: map[*visit]bool{}, visitors: map[netip.Prefix]*visitor{},
		server: &ssh.ServerConfig{NoClientAuth: true, ServerVersion: "SSH-2.0-Aegis"}}
	j.server.AddHostKey(signer)
	h.jump = j
	h.noteSSH(j.listen())
	go j.run(ctx)
	return nil
}

// listen takes the port, unless the jump host was stopped meanwhile.
func (j *jump) listen() error {
	ln, err := net.Listen("tcp", ":"+strconv.Itoa(j.cfg.Port))
	if err != nil {
		return err
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	if j.conns == nil {
		return ln.Close()
	}
	j.ln = ln
	return nil
}

func (h *Hub) noteSSH(err error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.sshErr = ""
	if err != nil {
		h.sshErr = err.Error()
	}
}

// sshEvent keeps an event until the daemon has had time to read it.
func (h *Hub) sshEvent(e SSHEvent) {
	h.mu.Lock()
	defer h.mu.Unlock()
	e.At = time.Now().UTC()
	if n := len(h.sshLog); n > 0 && !e.At.After(h.sshLog[n-1].At) {
		e.At = h.sshLog[n-1].At.Add(1)
	}
	h.sshLog = append(h.sshLog, e)
	if over := len(h.sshLog) - sshEvents; over > 0 {
		h.sshLog = slices.Delete(h.sshLog, 0, over)
	}
}

// run takes visitors until ctx ends. While the port is taken it tries again.
func (j *jump) run(ctx context.Context) {
	for j.ln == nil {
		select {
		case <-ctx.Done():
			return
		case <-time.After(retryEvery):
		}
		err := j.listen()
		if ctx.Err() != nil {
			return
		}
		j.hub.noteSSH(err)
	}
	for {
		c, err := j.ln.Accept()
		if ctx.Err() != nil {
			if err == nil {
				_ = c.Close()
			}
			return
		}
		if err != nil {
			time.Sleep(50 * time.Millisecond)
			continue
		}
		go j.greet(c)
	}
}

// shut returns once the port is free: the next one may want it at once.
func (j *jump) shut() {
	j.stop()
	j.mu.Lock()
	conns := j.conns
	j.conns = nil
	if j.ln != nil {
		_ = j.ln.Close()
	}
	j.mu.Unlock()
	for c := range conns {
		_ = c.Close()
	}
}

func (j *jump) setServers(next []SSHServer) {
	j.mu.Lock()
	j.cfg.Servers = next
	var gone []func()
	for v := range j.visits {
		if !slices.Contains(next, v.to) {
			gone = append(gone, v.close)
		}
	}
	j.mu.Unlock()
	for _, end := range gone {
		end()
	}
}

// netOf is what counts as one visitor: whoever has IPv6 has a whole /64.
func netOf(ip netip.Addr) netip.Prefix {
	bits := ip.BitLen()
	if ip.Is6() {
		bits = 64
	}
	p, _ := ip.Prefix(bits)
	return p
}

// admit says whether a visitor may come in, and counts it.
func (j *jump) admit(c net.Conn, from netip.Prefix, now time.Time) bool {
	j.mu.Lock()
	defer j.mu.Unlock()
	if j.conns == nil || len(j.conns) >= sshConns {
		return false
	}
	if len(j.visitors) > 4*sshConns { // those that could come anew at full count
		for p, v := range j.visitors {
			if v.open == 0 && now.Sub(v.at) > sshBurst/sshPerSecond*time.Second {
				delete(j.visitors, p)
			}
		}
	}
	v := j.visitors[from]
	if v == nil {
		v = &visitor{tokens: sshBurst, at: now}
		j.visitors[from] = v
	}
	v.tokens = min(sshBurst, v.tokens+now.Sub(v.at).Seconds()*sshPerSecond)
	v.at = now
	if v.open >= sshPerIP || v.tokens < 1 {
		return false
	}
	v.tokens--
	v.open++
	j.conns[c] = true
	return true
}

func (j *jump) leave(c net.Conn, from netip.Prefix) {
	j.mu.Lock()
	defer j.mu.Unlock()
	delete(j.conns, c)
	if v := j.visitors[from]; v != nil {
		v.open--
	}
}

func (j *jump) greet(c net.Conn) {
	defer c.Close()
	ap, err := netip.ParseAddrPort(c.RemoteAddr().String())
	if err != nil {
		return
	}
	ip := ap.Addr().Unmap().WithZone("")
	if !j.admit(c, netOf(ip), time.Now()) {
		return
	}
	defer j.leave(c, netOf(ip))
	_ = c.SetDeadline(time.Now().Add(sshHello))
	conn, channels, requests, err := ssh.NewServerConn(c, j.server)
	if err != nil {
		return
	}
	_ = c.SetDeadline(time.Time{})
	go ssh.DiscardRequests(requests)

	var mu sync.Mutex
	open := 0
	idle := time.AfterFunc(sshIdle, func() { _ = conn.Close() })
	defer idle.Stop()
	for nc := range channels {
		if nc.ChannelType() != "direct-tcpip" {
			_ = nc.Reject(ssh.Prohibited, fmt.Sprintf("this only leads to servers: ssh -J %s <user>@<server>.%s", j.address(), j.cfg.Host))
			continue
		}
		mu.Lock()
		if open >= sshChannels {
			mu.Unlock()
			_ = nc.Reject(ssh.ResourceShortage, "too many connections at once")
			continue
		}
		open++
		idle.Stop()
		mu.Unlock()
		go func() {
			j.carry(nc, ip)
			mu.Lock()
			defer mu.Unlock()
			if open--; open == 0 {
				idle.Reset(sshIdle)
			}
		}()
	}
}

func (j *jump) address() string { return net.JoinHostPort(j.cfg.Host, strconv.Itoa(j.cfg.Port)) }

// find returns the server with that name, with or without the host behind it.
func (j *jump) find(host string) (SSHServer, bool) {
	name := strings.ToLower(strings.TrimSuffix(host, "."))
	name = strings.TrimSuffix(name, "."+strings.ToLower(j.cfg.Host))
	j.mu.Lock()
	defer j.mu.Unlock()
	i := slices.IndexFunc(j.cfg.Servers, func(s SSHServer) bool { return s.Name == name })
	if i < 0 {
		return SSHServer{}, false
	}
	return j.cfg.Servers[i], true
}

// carry takes one connection of a visitor to the SSH server it names.
func (j *jump) carry(nc ssh.NewChannel, ip netip.Addr) {
	var want struct {
		Host     string
		Port     uint32
		FromHost string
		FromPort uint32
	}
	if err := ssh.Unmarshal(nc.ExtraData(), &want); err != nil {
		_ = nc.Reject(ssh.Prohibited, "bad request")
		return
	}
	// Nobody has to sign in here, so nobody learns which names there are.
	nowhere := func() {
		_ = nc.Reject(ssh.ConnectionFailed, "there is no such server, or it cannot be reached now")
	}
	to, ok := j.find(want.Host)
	if !ok || want.Port != 22 {
		nowhere()
		return
	}
	j.hub.mu.Lock()
	l := j.hub.link
	j.hub.mu.Unlock()
	if l == nil {
		nowhere()
		return
	}
	far, rest, err := openSSH(context.Background(), l, to, ip)
	if err != nil {
		j.hub.sshEvent(SSHEvent{Kind: SSHFailed, Server: to.Name, IP: ip.String(), Problem: err.Error()})
		nowhere()
		return
	}
	defer far.Close()
	ch, requests, err := nc.Accept()
	if err != nil {
		return
	}
	go ssh.DiscardRequests(requests)
	v := &visit{to, func() { _, _ = far.Close(), ch.Close() }}
	j.mu.Lock()
	still := j.conns != nil && slices.Contains(j.cfg.Servers, to) // while it was opened
	if still {
		j.visits[v] = true
	}
	j.mu.Unlock()
	if !still {
		v.close()
		return
	}
	start := time.Now()
	j.hub.sshEvent(SSHEvent{Kind: SSHOpened, Server: to.Name, IP: ip.String()})
	pipe(ch, ch, far, rest)
	j.mu.Lock()
	delete(j.visits, v)
	j.mu.Unlock()
	j.hub.sshEvent(SSHEvent{Kind: SSHClosed, Server: to.Name, IP: ip.String(), Lasted: time.Since(start).Round(time.Second)})
}

// openSSH connects to the SSH server of a server and says who visits. An
// older agent does not know that request.
func openSSH(ctx context.Context, l *link, to SSHServer, ip netip.Addr) (net.Conn, *bufio.Reader, error) {
	far, rest, err := ask(ctx, l, to.Addr, "ssh "+ip.String()+" "+to.Target)
	if err != nil && err.Error() == unknownRequest {
		return ask(ctx, l, to.Addr, "open "+to.Target)
	}
	return far, rest, err
}
