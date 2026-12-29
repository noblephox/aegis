package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/noblephox/aegis/internal/caddy"
	"github.com/noblephox/aegis/internal/dns"
	"github.com/noblephox/aegis/internal/logging"
	"github.com/noblephox/aegis/internal/store"
	"github.com/noblephox/aegis/internal/tunnel"
)

// The tunnel runs as a program of its own (internal/tunnel/hub.go). The
// daemon knows the servers, their keys and the projects, tells the tunnel
// what to run, and saves the keys of servers that join.

const (
	settingTunnel = "tunnel" // tunnelSettings as JSON
	tunnelEvery   = 2 * time.Second
	joinLife      = time.Hour
)

type tunnelSettings struct {
	Port       int           `json:"port"`
	Endpoint   string        `json:"endpoint"` // host:port that servers dial
	PrivateKey string        `json:"private_key"`
	Params     tunnel.Params `json:"params"`
}

func getTunnel(ctx context.Context, t *store.Store) (*tunnelSettings, error) {
	raw, ok, err := t.GetSetting(ctx, settingTunnel)
	if err != nil || !ok || raw == "" {
		return nil, err
	}
	var ts tunnelSettings
	return &ts, json.Unmarshal([]byte(raw), &ts)
}

// tunnelBoard is what the tunnel said last.
type tunnelBoard struct {
	mu    sync.Mutex
	state tunnel.State
	err   string // "" while it runs what it should
	asked chan struct{}
}

func (s *Server) tunnelSoon() {
	select {
	case s.tunnel.asked <- struct{}{}:
	default:
	}
}

func (s *Server) tunnelConfig(ctx context.Context) (tunnel.Config, error) {
	ts, err := getTunnel(ctx, s.store)
	if err != nil || ts == nil {
		return tunnel.Config{}, err
	}
	cfg := tunnel.Config{Port: ts.Port, PrivateKey: ts.PrivateKey, Params: ts.Params}
	servers, err := s.store.ListServers(ctx)
	if err != nil {
		return cfg, err
	}
	for _, v := range servers {
		if v.PublicKey != "" {
			cfg.Peers = append(cfg.Peers, tunnel.Peer{Name: v.Name, PublicKey: v.PublicKey, Addr: tunnel.ServerAddr(v.ID)})
		}
		if v.JoinKey != "" && v.JoinExpires != nil && v.JoinExpires.After(time.Now()) {
			cfg.Peers = append(cfg.Peers, tunnel.Peer{Name: v.Name, PublicKey: v.JoinKey, Addr: tunnel.JoinAddr(v.ID), Join: true})
		}
	}
	projects, err := s.store.ListProjects(ctx)
	if err != nil {
		return cfg, err
	}
	for _, p := range projects {
		if p.ServerID != 0 && p.Enabled {
			cfg.Routes = append(cfg.Routes, tunnel.Route{
				Socket: filepath.Base(caddy.TunnelSocket("/", p.ID)),
				Server: tunnel.ServerAddr(p.ServerID),
				Target: strings.TrimPrefix(strings.TrimPrefix(p.Upstream, "https://"), "http://"),
			})
		}
	}
	sort.Slice(cfg.Routes, func(i, j int) bool { return cfg.Routes[i].Socket < cfg.Routes[j].Socket })
	return cfg, nil
}

// RunTunnel keeps the tunnel in step for as long as one is set up.
func (s *Server) RunTunnel(ctx context.Context) {
	ctl := tunnel.NewControl(s.cfg.TunnelDir)
	timer := time.NewTimer(0)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-s.tunnel.asked:
		case <-timer.C:
		}
		st, err := s.stepTunnel(ctx, ctl)
		text := ""
		if err != nil {
			text = err.Error()
		}
		s.tunnel.mu.Lock()
		if text != "" && text != s.tunnel.err {
			s.logger.Write(logging.Event{Level: "warn", Component: "tunnel", Event: "tunnel.failed", Detail: text})
		}
		s.tunnel.state, s.tunnel.err = st, text
		s.tunnel.mu.Unlock()
		timer.Reset(tunnelEvery)
	}
}

func (s *Server) stepTunnel(ctx context.Context, ctl *tunnel.Control) (tunnel.State, error) {
	want, err := s.tunnelConfig(ctx)
	if err != nil {
		return tunnel.State{}, err
	}
	st, err := ctl.State(ctx)
	if err != nil {
		if want.Port == 0 {
			return tunnel.State{}, nil // none is wanted
		}
		return tunnel.State{}, errors.New("The tunnel does not run. Start it: sudo systemctl restart aegis-tunnel. On a new server, install it first: sudo aegis modules install tunnel --endpoint <address of this server>")
	}
	for _, j := range st.Joins {
		err := s.store.InTx(ctx, true, func(t *store.Store) error {
			name, err := t.JoinServer(ctx, j.JoinKey, j.PublicKey, time.Now())
			if err != nil {
				return err
			}
			return t.RecordAudit(ctx, auditDaemon, "server.join", "server", name, nil)
		})
		if err != nil && !errors.Is(err, store.ErrNotFound) {
			return st, err
		}
	}
	if len(st.Joins) > 0 {
		if want, err = s.tunnelConfig(ctx); err != nil {
			return st, err
		}
	}
	if st.Config.Same(want) && st.Error == "" {
		return st, nil
	}
	if err := ctl.Apply(ctx, want); err != nil {
		return st, err
	}
	return ctl.State(ctx)
}

// ---------- API: the tunnel itself ----------

type tunnelView struct {
	Enabled  bool   `json:"enabled"`
	Running  bool   `json:"running"`
	Port     int    `json:"port"`
	Endpoint string `json:"endpoint"`
	Error    string `json:"error"`
}

func (s *Server) tunnelView(ctx context.Context) (tunnelView, error) {
	ts, err := getTunnel(ctx, s.store)
	if err != nil || ts == nil {
		return tunnelView{}, err
	}
	s.tunnel.mu.Lock()
	defer s.tunnel.mu.Unlock()
	return tunnelView{Enabled: true, Running: s.tunnel.err == "" && s.tunnel.state.Config.Port == ts.Port,
		Port: ts.Port, Endpoint: ts.Endpoint, Error: s.tunnel.err}, nil
}

func (s *Server) handleTunnelGet(w http.ResponseWriter, r *http.Request) {
	v, err := s.tunnelView(r.Context())
	if err != nil {
		s.writeFailure(w, err)
		return
	}
	writeJSON(w, http.StatusOK, v)
}

// handleTunnelPut sets the tunnel up. What is not named stays.
func (s *Server) handleTunnelPut(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Port     int    `json:"port"`
		Endpoint string `json:"endpoint"` // host, or host:port
	}
	if err := decodeJSON(r, &body, 4*1024); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	ctx := r.Context()
	ts, err := getTunnel(ctx, s.store)
	if err != nil {
		s.writeFailure(w, err)
		return
	}
	if ts == nil {
		ts = &tunnelSettings{Port: tunnel.DefaultPort}
		if ts.PrivateKey, _, err = tunnel.NewKey(); err == nil {
			ts.Params, err = tunnel.NewParams()
		}
		if err != nil {
			s.writeFailure(w, err)
			return
		}
	}
	if body.Port < 0 || body.Port > 65535 {
		writeErr(w, http.StatusBadRequest, "port must be 1..65535")
		return
	}
	host, port, _ := net.SplitHostPort(ts.Endpoint)
	if body.Port != 0 {
		ts.Port, port = body.Port, strconv.Itoa(body.Port)
	}
	if port == "" {
		port = strconv.Itoa(ts.Port)
	}
	if body.Endpoint != "" {
		host = body.Endpoint
		if h, p, err := net.SplitHostPort(body.Endpoint); err == nil {
			if n, err := strconv.Atoi(p); err != nil || n < 1 || n > 65535 {
				writeErr(w, http.StatusBadRequest, "the port in the endpoint must be 1..65535")
				return
			}
			host, port = h, p
		}
		host = strings.Trim(host, "[]")
		if _, err := caddy.ValidateDomain(host); err != nil && net.ParseIP(host) == nil {
			writeErr(w, http.StatusBadRequest, fmt.Sprintf("%q is neither an address nor a name", host))
			return
		}
	}
	if host == "" {
		ips := dns.PublicIPs(ctx)
		if len(ips) == 0 {
			writeErr(w, http.StatusBadRequest, "This server could not find out its own public address. Name it: --endpoint <address or name>")
			return
		}
		host = ips[0].String()
	}
	ts.Endpoint = net.JoinHostPort(host, port)
	raw, err := json.Marshal(ts)
	if err != nil {
		s.writeFailure(w, err)
		return
	}
	if !s.mutate(w, r, func(t *store.Store) error {
		if err := t.SetSetting(ctx, settingTunnel, string(raw)); err != nil {
			return err
		}
		return t.RecordAudit(ctx, actorFrom(r), "tunnel.set", "tunnel", ts.Endpoint, map[string]any{"port": ts.Port})
	}) {
		return
	}
	s.tunnelSoon()
	s.handleTunnelGet(w, r)
}

func (s *Server) handleTunnelDelete(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	if !s.mutate(w, r, func(t *store.Store) error {
		servers, err := t.ListServers(ctx)
		if err != nil {
			return err
		}
		if len(servers) > 0 {
			return &apiError{status: http.StatusConflict, detail: "Servers still use the tunnel: " + serverNames(servers) + ". Remove them first."}
		}
		if err := t.SetSetting(ctx, settingTunnel, ""); err != nil {
			return err
		}
		return t.RecordAudit(ctx, actorFrom(r), "tunnel.remove", "tunnel", "tunnel", nil)
	}) {
		return
	}
	s.tunnelSoon()
	w.WriteHeader(http.StatusNoContent)
}

func serverNames(servers []store.Server) string {
	names := make([]string, len(servers))
	for i, v := range servers {
		names[i] = v.Name
	}
	return strings.Join(names, ", ")
}

// ---------- API: servers ----------

const (
	serverConnected = "connected"
	serverOffline   = "offline"
	serverWaiting   = "waiting" // for its token to be used
	serverExpired   = "expired" // the token was not used in time
)

type serverView struct {
	store.Server
	State    string          `json:"state"`
	Version  string          `json:"version"`
	LastSeen *time.Time      `json:"last_seen,omitempty"`
	Projects []serverProject `json:"projects"`
}

type serverProject struct {
	Name     string `json:"name"`
	Upstream string `json:"upstream"`
	Error    string `json:"error,omitempty"` // why the last visit did not get through
}

func (s *Server) handleServersList(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	tv, err := s.tunnelView(ctx)
	if err != nil {
		s.writeFailure(w, err)
		return
	}
	servers, err := s.store.ListServers(ctx)
	if err != nil {
		s.writeFailure(w, err)
		return
	}
	projects, err := s.store.ListProjects(ctx)
	if err != nil {
		s.writeFailure(w, err)
		return
	}
	s.tunnel.mu.Lock()
	state := s.tunnel.state
	s.tunnel.mu.Unlock()
	if tv.Running { // as it is this moment: somebody looks for the reason of an error
		if now, err := tunnel.NewControl(s.cfg.TunnelDir).State(ctx); err == nil {
			state = now
		}
	}
	out := make([]serverView, len(servers))
	for i, v := range servers {
		sv := serverView{Server: v, State: serverOffline, Projects: []serverProject{}}
		peer, seen := state.Peers[v.Name]
		if seen && !peer.LastSeen.IsZero() {
			sv.Version, sv.LastSeen = peer.Version, &peer.LastSeen
		}
		switch {
		case v.PublicKey == "" && v.JoinExpires != nil && v.JoinExpires.After(time.Now()):
			sv.State = serverWaiting
		case v.PublicKey == "":
			sv.State = serverExpired
		case tv.Running && peer.Connected:
			sv.State = serverConnected
		}
		for _, p := range projects {
			if p.ServerID == v.ID {
				sv.Projects = append(sv.Projects, serverProject{p.Name, p.Upstream, state.Routes[filepath.Base(caddy.TunnelSocket("/", p.ID))]})
			}
		}
		out[i] = sv
	}
	writeJSON(w, http.StatusOK, map[string]any{"tunnel": tv, "servers": out})
}

func (s *Server) handleServerAdd(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Name string `json:"name"`
	}
	if err := decodeJSON(r, &body, 4*1024); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	name, err := caddy.ValidateGroup(body.Name)
	if err != nil {
		writeErr(w, http.StatusBadRequest, strings.Replace(err.Error(), "invalid group", "invalid server name", 1))
		return
	}
	s.giveToken(w, r, name, true)
}

// handleServerToken gives a known server a new token: it lost its key, or
// did not join in time. Its present key works until the token is used.
func (s *Server) handleServerToken(w http.ResponseWriter, r *http.Request) {
	s.giveToken(w, r, r.PathValue("name"), false)
}

func (s *Server) giveToken(w http.ResponseWriter, r *http.Request, name string, isNew bool) {
	ctx := r.Context()
	private, public, err := tunnel.NewKey()
	if err != nil {
		s.writeFailure(w, err)
		return
	}
	expires := time.Now().UTC().Add(joinLife).Truncate(time.Second)
	var token tunnel.Token
	if !s.mutate(w, r, func(t *store.Store) error {
		ts, err := getTunnel(ctx, t)
		if err != nil {
			return err
		}
		if ts == nil {
			return &apiError{status: http.StatusConflict, detail: "Other servers connect through the tunnel, which is not installed. Install it first: sudo aegis modules install tunnel", extra: map[string]any{"code": "no_tunnel"}}
		}
		_, err = t.GetServer(ctx, name)
		switch {
		case err == nil && isNew:
			return &apiError{status: http.StatusConflict, detail: fmt.Sprintf("There is a server %s already.", name)}
		case errors.Is(err, store.ErrNotFound) && !isNew:
			return serverNotFound(name)
		case err != nil && !errors.Is(err, store.ErrNotFound):
			return err
		}
		if err := t.SaveServerJoin(ctx, name, public, expires); err != nil {
			return err
		}
		v, err := t.GetServer(ctx, name)
		if err != nil {
			return err
		}
		if v.ID > tunnel.MaxServers {
			return &apiError{status: http.StatusConflict, detail: "There were too many servers here already."}
		}
		hubKey, err := tunnel.PublicKey(ts.PrivateKey)
		if err != nil {
			return err
		}
		token = tunnel.Token{Name: name, Endpoint: ts.Endpoint, HubKey: hubKey, Params: ts.Params, JoinKey: private,
			JoinAddr: tunnel.JoinAddr(v.ID), Addr: tunnel.ServerAddr(v.ID), Expires: expires}
		action := "server.token"
		if isNew {
			action = "server.add"
		}
		return t.RecordAudit(ctx, actorFrom(r), action, "server", name, nil)
	}) {
		return
	}
	s.tunnelSoon()
	writeJSON(w, http.StatusCreated, map[string]any{"name": name, "token": token.String(), "expires": expires,
		"command": "curl -fsSL https://github.com/noblephox/aegis/releases/latest/download/install-agent.sh | sudo bash -s -- " + token.String()})
}

func serverNotFound(name string) error {
	return &apiError{status: http.StatusNotFound, detail: fmt.Sprintf("Server %s not found.", name)}
}

func (s *Server) handleServerDelete(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	name := r.PathValue("name")
	if !s.mutate(w, r, func(t *store.Store) error {
		v, err := t.GetServer(ctx, name)
		if errors.Is(err, store.ErrNotFound) {
			return serverNotFound(name)
		} else if err != nil {
			return err
		}
		projects, err := t.ListProjects(ctx)
		if err != nil {
			return err
		}
		var used []string
		for _, p := range projects {
			if p.ServerID == v.ID {
				used = append(used, p.Name)
			}
		}
		if len(used) > 0 {
			return &apiError{status: http.StatusConflict, detail: fmt.Sprintf("Projects still run on %s: %s. Move or remove them first.", name, strings.Join(used, ", "))}
		}
		if err := t.DeleteServer(ctx, v.ID); err != nil {
			return err
		}
		return t.RecordAudit(ctx, actorFrom(r), "server.remove", "server", name, nil)
	}) {
		return
	}
	s.tunnelSoon()
	w.WriteHeader(http.StatusNoContent)
}
