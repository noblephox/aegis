package tunnel

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/netip"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/noblephox/aegis/internal/peercred"
)

// The hub is a program of its own (aegis-tunnel.service): its port is open
// to the internet, so it must not share a process with the CA's key. It
// keeps nothing on disk. The daemon tells it over a Unix socket what to run,
// and it goes on with that while the daemon restarts.

// Config is all that the hub has to run.
type Config struct {
	Port       int     `json:"port"`
	PrivateKey string  `json:"private_key"`
	Params     Params  `json:"params"`
	Peers      []Peer  `json:"peers"`
	Routes     []Route `json:"routes"`
	SSH        *SSH    `json:"ssh,omitempty"` // nil: there is no jump host
}

// Peer is a server that has joined, or a token that lets one join.
type Peer struct {
	Name      string     `json:"name"`
	PublicKey string     `json:"public_key"`
	Addr      netip.Addr `json:"addr"`
	Join      bool       `json:"join"`
}

// Route leads from a socket on this machine to an address on a server.
type Route struct {
	Socket string     `json:"socket"` // file name
	Server netip.Addr `json:"server"`
	Target string     `json:"target"`
}

// State is what the hub tells the daemon.
type State struct {
	Config Config               `json:"config"` // what it runs; the daemon compares
	Error  string               `json:"error,omitempty"`
	Peers  map[string]PeerState `json:"peers"`  // by name, joined ones
	Joins  []Join               `json:"joins"`  // to be saved by the daemon
	Routes map[string]string    `json:"routes"` // socket: why the last try failed

	SSHError  string     `json:"ssh_error,omitempty"` // the jump host cannot run
	SSHEvents []SSHEvent `json:"ssh_events,omitempty"`
}

type PeerState struct {
	Connected bool      `json:"connected"`
	Version   string    `json:"version"`
	LastSeen  time.Time `json:"last_seen"`
}

// Join is a server that has a valid token and sends the key it made.
type Join struct {
	JoinKey   string `json:"join_key"`
	PublicKey string `json:"public_key"`
}

const (
	// ControlSocket is in the hub's directory, next to the routes' sockets.
	ControlSocket = "control.sock"
	pingEvery     = 3 * time.Second
	retryEvery    = 5 * time.Second
	joinLinger    = 5 * time.Second // a token's key stays this long, so its answer arrives
)

type Hub struct {
	dir string

	apply  sync.Mutex // one Apply at a time
	mu     sync.Mutex
	cfg    Config
	err    string
	link   *link
	stop   context.CancelFunc // of what runs on the link
	routes map[string]*routeSocket
	peers  map[string]PeerState
	joins  map[string]Join // by JoinKey
	saved  chan struct{}   // closed and renewed by every Apply
	failed map[string]string
	sshErr string
	sshLog []SSHEvent

	jump *jump // held by apply
}

type routeSocket struct {
	Route
	ln    net.Listener
	conns map[net.Conn]bool // Caddy's, under way; nil once the route is gone
}

func NewHub(dir string) *Hub {
	return &Hub{dir: dir, routes: map[string]*routeSocket{}, peers: map[string]PeerState{}, joins: map[string]Join{}, failed: map[string]string{}, saved: make(chan struct{})}
}

// Serve answers the daemon until ctx ends. Only root, the hub's own user and
// allowed may talk to it.
func (h *Hub) Serve(ctx context.Context, allowed ...uint32) error {
	path := filepath.Join(h.dir, ControlSocket)
	_ = os.Remove(path)
	ln, err := net.Listen("unix", path)
	if err != nil {
		return err
	}
	if err := os.Chmod(path, 0o660); err != nil {
		return err
	}
	allowed = append(allowed, 0, uint32(os.Getuid()))
	type uidKey struct{}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /state", func(w http.ResponseWriter, _ *http.Request) { _ = json.NewEncoder(w).Encode(h.State()) })
	mux.HandleFunc("PUT /config", func(w http.ResponseWriter, r *http.Request) {
		var cfg Config
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<20)).Decode(&cfg); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		if err := h.Apply(cfg); err != nil {
			http.Error(w, err.Error(), http.StatusConflict)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
	srv := &http.Server{
		ReadHeaderTimeout: 10 * time.Second,
		ConnContext: func(ctx context.Context, c net.Conn) context.Context {
			uid, err := peercred.UID(c)
			return context.WithValue(ctx, uidKey{}, err == nil && slices.Contains(allowed, uid))
		},
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if ok, _ := r.Context().Value(uidKey{}).(bool); !ok {
				http.Error(w, "forbidden", http.StatusForbidden)
				return
			}
			mux.ServeHTTP(w, r)
		}),
	}
	go func() {
		<-ctx.Done()
		_ = srv.Close()
		_ = h.Apply(Config{})
	}()
	if err := srv.Serve(ln); !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

func (h *Hub) State() State {
	h.mu.Lock()
	defer h.mu.Unlock()
	st := State{Config: h.cfg, Error: h.err, Peers: map[string]PeerState{}, Routes: map[string]string{},
		SSHError: h.sshErr, SSHEvents: slices.Clone(h.sshLog)}
	for k, v := range h.peers {
		st.Peers[k] = v
	}
	for k, v := range h.failed {
		st.Routes[k] = v
	}
	for _, j := range h.joins {
		st.Joins = append(st.Joins, j)
	}
	return st
}

// Apply makes the hub run cfg. Connections of servers and routes that stay
// are not disturbed. Port 0 stops everything.
func (h *Hub) Apply(cfg Config) (err error) {
	h.apply.Lock()
	defer h.apply.Unlock()
	defer func() {
		h.mu.Lock()
		h.err = ""
		if err != nil {
			h.err = err.Error()
		}
		h.mu.Unlock()
	}()
	h.mu.Lock()
	old := h.cfg
	fresh := h.link == nil || old.Port != cfg.Port || old.PrivateKey != cfg.PrivateKey || old.Params != cfg.Params
	h.mu.Unlock()
	if fresh {
		h.shut()
		old.Peers = nil
		if cfg.Port == 0 {
			h.setRoutes(nil)
			_ = h.setSSH(nil)
			h.mu.Lock()
			h.cfg = cfg
			h.mu.Unlock()
			return nil
		}
		l, err := newLink(HubAddr, fmt.Sprintf("private_key=%s\nlisten_port=%d\n", cfg.PrivateKey, cfg.Port)+cfg.Params.ipc(), log.Printf)
		if err != nil {
			return fmt.Errorf("open UDP port %d: %w", cfg.Port, err)
		}
		ctx, stop := context.WithCancel(context.Background())
		h.mu.Lock()
		h.link, h.stop = l, stop
		h.mu.Unlock()
		if err := h.serveJoins(ctx, l); err != nil {
			h.shut()
			return err
		}
		go h.pingAll(ctx, l)
		go h.retryFailed(ctx, l)
	}
	if err := h.setPeers(old.Peers, cfg.Peers); err != nil {
		return err
	}
	if err := h.setRoutes(cfg.Routes); err != nil {
		return err
	}
	if err := h.setSSH(cfg.SSH); err != nil {
		return err
	}
	h.mu.Lock()
	h.cfg = cfg
	for name := range h.peers {
		if !slices.ContainsFunc(cfg.Peers, func(p Peer) bool { return p.Name == name && !p.Join }) {
			delete(h.peers, name)
		}
	}
	for key, j := range h.joins { // saved, or the token is gone
		if !slices.ContainsFunc(cfg.Peers, func(p Peer) bool { return p.PublicKey == j.JoinKey }) {
			delete(h.joins, key)
		}
	}
	close(h.saved)
	h.saved = make(chan struct{})
	h.mu.Unlock()
	return nil
}

func (h *Hub) shut() {
	h.mu.Lock()
	l, stop := h.link, h.stop
	h.link, h.stop = nil, nil
	h.mu.Unlock()
	if stop != nil {
		stop()
	}
	l.close()
}

func (h *Hub) setPeers(old, next []Peer) error {
	var b strings.Builder
	var late []Peer
	for _, p := range old {
		if slices.Contains(next, p) {
			continue
		}
		h.mu.Lock()
		_, joined := h.joins[p.PublicKey]
		h.mu.Unlock()
		if joined {
			late = append(late, p)
			continue
		}
		fmt.Fprintf(&b, "public_key=%s\nremove=true\n", p.PublicKey)
	}
	for _, p := range next {
		if !validKey(p.PublicKey) || !p.Addr.IsValid() {
			return fmt.Errorf("server %s has no valid key", p.Name)
		}
		if !slices.Contains(old, p) {
			fmt.Fprintf(&b, "public_key=%s\nreplace_allowed_ips=true\nallowed_ip=%s/32\n", p.PublicKey, p.Addr)
		}
	}
	dev := h.link.dev
	if b.Len() > 0 {
		if err := dev.IpcSet(b.String()); err != nil {
			return err
		}
	}
	for _, p := range late {
		time.AfterFunc(joinLinger, func() { _ = dev.IpcSet(fmt.Sprintf("public_key=%s\nremove=true\n", p.PublicKey)) })
	}
	return nil
}

// ---------- Joining ----------

func (h *Hub) serveJoins(ctx context.Context, l *link) error {
	ln, err := l.net.listen(joinPort)
	if err != nil {
		return err
	}
	go func() { <-ctx.Done(); _ = ln.Close() }()
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func() {
				defer c.Close()
				_ = c.SetDeadline(time.Now().Add(lineWait))
				line, err := readLine(bufio.NewReaderSize(c, 256))
				if err != nil {
					return
				}
				_ = c.SetDeadline(time.Now().Add(joinWait + lineWait))
				if err := h.join(ctx, c.RemoteAddr(), line); err != nil {
					fmt.Fprintf(c, "error %s\n", err)
				} else {
					fmt.Fprint(c, "ok\n")
				}
				_, _ = c.Read(make([]byte, 1)) // until the agent has read it
			}()
		}
	}()
	return nil
}

const joinWait = 20 * time.Second

func (h *Hub) join(ctx context.Context, from net.Addr, line string) error {
	key, ok := strings.CutPrefix(line, "join ")
	if !ok || !validKey(key) {
		return errors.New("unknown request")
	}
	ap, err := netip.ParseAddrPort(from.String())
	if err != nil {
		return err
	}
	end := time.After(joinWait)
	for {
		h.mu.Lock()
		saved := h.saved
		done, token := false, ""
		for _, p := range h.cfg.Peers {
			done = done || !p.Join && p.PublicKey == key
			if p.Join && p.Addr == ap.Addr().Unmap() {
				token = p.PublicKey
			}
		}
		if !done && token != "" {
			h.joins[token] = Join{JoinKey: token, PublicKey: key}
		}
		h.mu.Unlock()
		if done {
			return nil
		}
		if token == "" {
			return errors.New("this token was used already, or it has expired")
		}
		select {
		case <-saved:
		case <-ctx.Done():
			return ctx.Err()
		case <-end:
			return errors.New("the main server did not answer in time")
		}
	}
}

// ---------- Who is there ----------

func (h *Hub) pingAll(ctx context.Context, l *link) {
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	next := map[string]time.Time{}
	busy := map[string]bool{}
	var mu sync.Mutex
	for {
		h.mu.Lock()
		peers := slices.Clone(h.cfg.Peers)
		h.mu.Unlock()
		for _, p := range peers {
			id := p.Name + p.PublicKey
			mu.Lock()
			due := !p.Join && !busy[id] && time.Now().After(next[id])
			if due {
				busy[id] = true
			}
			mu.Unlock()
			if !due {
				continue
			}
			go func() {
				version, err := ping(ctx, l, p.Addr)
				mu.Lock()
				busy[id] = false
				next[id] = time.Now().Add(pingEvery)
				if err != nil {
					next[id] = time.Now().Add(time.Second)
				}
				mu.Unlock()
				h.mu.Lock()
				defer h.mu.Unlock()
				if !slices.Contains(h.cfg.Peers, p) {
					return
				}
				st := h.peers[p.Name]
				st.Connected = err == nil
				if err == nil {
					st.Version, st.LastSeen = version, time.Now().UTC().Truncate(time.Second)
				}
				h.peers[p.Name] = st
			}()
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

func ping(ctx context.Context, l *link, addr netip.Addr) (string, error) {
	c, err := dial(ctx, l, netip.AddrPortFrom(addr, agentPort))
	if err != nil {
		return "", err
	}
	defer c.Close()
	version, _, err := request(c, lineWait, "ping")
	return version, err
}

func dial(ctx context.Context, l *link, to netip.AddrPort) (net.Conn, error) {
	ctx, cancel := context.WithTimeout(ctx, lineWait)
	defer cancel()
	return l.net.dial(ctx, to)
}

// ---------- Routes ----------

func (h *Hub) setRoutes(next []Route) error {
	for name, r := range h.routes {
		if !slices.Contains(next, r.Route) {
			_ = r.ln.Close()
			delete(h.routes, name)
			// Caddy keeps connections open, and would go on with the former app.
			h.mu.Lock()
			for c := range r.conns {
				_ = c.Close()
			}
			r.conns = nil
			h.mu.Unlock()
			h.note(name, nil)
		}
	}
	for _, r := range next {
		if _, ok := h.routes[r.Socket]; ok {
			continue
		}
		if r.Socket != filepath.Base(r.Socket) || r.Socket == ControlSocket {
			return fmt.Errorf("bad socket name %q", r.Socket)
		}
		path := filepath.Join(h.dir, r.Socket)
		_ = os.Remove(path)
		ln, err := net.Listen("unix", path)
		if err != nil {
			return err
		}
		if err := os.Chmod(path, 0o660); err != nil { // for Caddy's group
			_ = ln.Close()
			return err
		}
		rs := &routeSocket{r, ln, map[net.Conn]bool{}}
		h.routes[r.Socket] = rs
		go func() {
			for {
				c, err := ln.Accept()
				if err != nil {
					if errors.Is(err, net.ErrClosed) {
						return
					}
					time.Sleep(50 * time.Millisecond)
					continue
				}
				go h.carry(rs, c)
			}
		}()
	}
	return nil
}

func (h *Hub) note(socket string, err error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if err == nil {
		delete(h.failed, socket)
	} else {
		h.failed[socket] = err.Error()
	}
}

// carry takes one connection of Caddy to the server.
func (h *Hub) carry(rs *routeSocket, local net.Conn) {
	r := rs.Route
	h.mu.Lock()
	l, gone := h.link, rs.conns == nil
	if !gone {
		rs.conns[local] = true
	}
	h.mu.Unlock()
	if l == nil || gone {
		_ = local.Close()
		return
	}
	defer func() {
		h.mu.Lock()
		delete(rs.conns, local)
		h.mu.Unlock()
	}()
	far, rest, err := open(context.Background(), l, r)
	h.mu.Lock()
	gone = rs.conns == nil
	h.mu.Unlock()
	if gone { // while it was opened
		if err == nil {
			_ = far.Close()
		}
		_ = local.Close()
		return
	}
	h.note(r.Socket, err)
	if err != nil {
		_ = local.Close()
		return
	}
	pipe(local, local, far, rest)
}

// open connects to the app of a route.
func open(ctx context.Context, l *link, r Route) (net.Conn, *bufio.Reader, error) {
	return ask(ctx, l, r.Server, "open "+r.Target)
}

// ask sends an agent a request that opens something.
func ask(ctx context.Context, l *link, server netip.Addr, line string) (net.Conn, *bufio.Reader, error) {
	far, err := dial(ctx, l, netip.AddrPortFrom(server, agentPort))
	if err != nil {
		return nil, nil, errors.New("the server is not connected")
	}
	_, rest, err := request(far, 2*lineWait, line)
	if err != nil {
		_ = far.Close()
		return nil, nil, err
	}
	return far, rest, nil
}

// retryFailed tries the routes that failed last, so that State does not go on
// saying so until the next visitor comes.
func (h *Hub) retryFailed(ctx context.Context, l *link) {
	tick := time.NewTicker(retryEvery)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
		h.mu.Lock()
		routes := slices.DeleteFunc(slices.Clone(h.cfg.Routes), func(r Route) bool { return h.failed[r.Socket] == "" })
		h.mu.Unlock()
		var work sync.WaitGroup
		for _, r := range routes {
			work.Go(func() {
				far, _, err := open(ctx, l, r)
				if err == nil {
					_ = far.Close()
				}
				h.mu.Lock()
				still := slices.Contains(h.cfg.Routes, r)
				h.mu.Unlock()
				if still && ctx.Err() == nil {
					h.note(r.Socket, err)
				}
			})
		}
		work.Wait()
	}
}
