package tunnel

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net"
	"net/netip"
	"os"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"github.com/noblephox/aegis/internal/ca"
)

// AgentState is the agent's file. Whoever can read it can pose as this server.
type AgentState struct {
	Token
	PrivateKey string   `json:"private_key"`
	Joined     bool     `json:"joined"`
	Allow      []string `json:"allow"` // what the main server may open here
}

// DefaultAllow is this machine only.
var DefaultAllow = []string{"127.0.0.0/8", "::1/128"}

func LoadAgent(path string) (*AgentState, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var st AgentState
	if err := json.Unmarshal(raw, &st); err != nil {
		return nil, fmt.Errorf("%s is damaged: %w", path, err)
	}
	return &st, nil
}

func (st *AgentState) Save(path string) error {
	raw, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	return ca.WriteFileAtomic(path, raw, 0o600)
}

// ParseAllow reads one rule: a network, an address, or an address with a port.
func ParseAllow(rule string) (netip.Prefix, uint16, error) {
	rule = strings.TrimSpace(rule)
	if p, err := netip.ParsePrefix(rule); err == nil {
		return p.Masked(), 0, nil
	}
	if a, err := netip.ParseAddr(rule); err == nil {
		return netip.PrefixFrom(a, a.BitLen()), 0, nil
	}
	if ap, err := netip.ParseAddrPort(rule); err == nil && ap.Port() != 0 {
		return netip.PrefixFrom(ap.Addr(), ap.Addr().BitLen()), ap.Port(), nil
	}
	return netip.Prefix{}, 0, fmt.Errorf("%q is not a network (192.168.1.0/24), an address, or an address with a port (192.168.1.5:8080)", rule)
}

func allowed(rules []string, to netip.AddrPort) bool {
	return slices.ContainsFunc(rules, func(rule string) bool {
		p, port, err := ParseAllow(rule)
		return err == nil && p.Contains(to.Addr().Unmap()) && (port == 0 || port == to.Port())
	})
}

// Agent runs on the other server.
type Agent struct {
	Path    string // of its AgentState
	Version string
	online  atomic.Bool
}

// Online reports whether the main server has asked for this one lately.
func (a *Agent) Online() bool { return a.online.Load() }

const (
	// The hub pings every few seconds. After a restart it no longer knows where
	// this server is, so when the pings stop the agent calls again; open
	// connections survive that. If it does not help, all is made anew: the
	// main server may have another address now.
	quiet    = 3 * pingEvery
	silence  = 60 * time.Second
	retryMax = 30 * time.Second
)

// Run joins if that is still to do, then serves until ctx ends.
func (a *Agent) Run(ctx context.Context) error {
	st, err := LoadAgent(a.Path)
	if err != nil {
		return err
	}
	for pause := time.Second; ; pause = min(2*pause, retryMax) {
		if st.Joined {
			err = a.serve(ctx, st)
		} else if err = a.Join(ctx, st); err == nil {
			log.Printf("aegis-agent: joined as %s", st.Name)
			pause = 0
			continue
		}
		if ctx.Err() != nil {
			return nil
		}
		if errors.Is(err, errSilent) { // it did work, or may at once
			pause = time.Second
		}
		log.Printf("aegis-agent: %v; trying again", err)
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(pause):
		}
	}
}

func (a *Agent) connect(ctx context.Context, st *AgentState, key string, addr netip.Addr) (*link, error) {
	host, port, err := net.SplitHostPort(st.Endpoint)
	if err != nil {
		return nil, err
	}
	// Looked up anew every time: the main server may have moved.
	ips, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
	if err != nil {
		return nil, fmt.Errorf("look up the main server: %w", err)
	}
	slices.SortStableFunc(ips, func(x, y netip.Addr) int { return y.Unmap().BitLen() - x.Unmap().BitLen() })
	ip := ips[0].Unmap()
	for _, c := range ips { // one that this machine has a way to
		if probe, err := net.Dial("udp", net.JoinHostPort(c.Unmap().String(), port)); err == nil {
			_ = probe.Close()
			ip = c.Unmap()
			break
		}
	}
	return newLink(addr, fmt.Sprintf("private_key=%s\n%spublic_key=%s\nendpoint=%s\npersistent_keepalive_interval=20\nallowed_ip=%s/32\n",
		key, st.Params.ipc(), st.HubKey, net.JoinHostPort(ip.String(), port), HubAddr), func(string, ...any) {})
}

// Join sends the key this server has made and saves that it is accepted. The
// answer can get lost, so the new key is tried too.
func (a *Agent) Join(ctx context.Context, st *AgentState) error {
	public, err := PublicKey(st.PrivateKey)
	if err != nil {
		return err
	}
	var first error
	for _, try := range []struct {
		key  string
		addr netip.Addr
	}{{st.JoinKey, st.JoinAddr}, {st.PrivateKey, st.Addr}} {
		err := func() error {
			l, err := a.connect(ctx, st, try.key, try.addr)
			if err != nil {
				return err
			}
			defer l.close()
			c, err := dial(ctx, l, netip.AddrPortFrom(HubAddr, joinPort))
			if err != nil {
				return fmt.Errorf("the main server does not answer at %s (UDP). Is that port open in its firewall, and the token not older than an hour?", st.Endpoint)
			}
			defer c.Close()
			_, _, err = request(c, joinWait+lineWait, "join "+public)
			return err
		}()
		if err == nil {
			st.Joined, st.JoinKey = true, ""
			return st.Save(a.Path)
		}
		if first == nil {
			first = err
		}
	}
	return first
}

var errSilent = errors.New("the main server is silent")

func (a *Agent) serve(ctx context.Context, st *AgentState) error {
	l, err := a.connect(ctx, st, st.PrivateKey, st.Addr)
	if err != nil {
		return err
	}
	defer l.close()
	defer a.online.Store(false)
	ln, err := l.net.listen(agentPort)
	if err != nil {
		return err
	}
	defer ln.Close()
	var heard atomic.Int64
	heard.Store(time.Now().UnixNano())
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			heard.Store(time.Now().UnixNano())
			if !a.online.Swap(true) {
				log.Printf("aegis-agent: connected to %s", st.Endpoint)
			}
			go a.answer(c)
		}
	}()
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-tick.C:
			switch since := time.Since(time.Unix(0, heard.Load())); {
			case since > silence:
				return errSilent
			case since > quiet:
				l.callAgain(st.HubKey) // sends one every 5 seconds at most
			}
		}
	}
}

func (a *Agent) answer(c net.Conn) {
	_ = c.SetDeadline(time.Now().Add(lineWait))
	r := bufio.NewReader(c)
	line, err := readLine(r)
	if err != nil {
		_ = c.Close()
		return
	}
	_ = c.SetDeadline(time.Time{})
	target, isOpen := strings.CutPrefix(line, "open ")
	var visitor netip.Addr // of SSH
	if rest, ok := strings.CutPrefix(line, "ssh "); ok {
		ip, to, _ := strings.Cut(rest, " ")
		visitor, err = netip.ParseAddr(ip)
		target, isOpen = to, err == nil
	}
	switch {
	case line == "ping":
		fmt.Fprintf(c, "ok %s\n", a.Version)
	case isOpen:
		app, err := a.open(target, visitor)
		if err != nil {
			fmt.Fprintf(c, "error %s\n", strings.ReplaceAll(err.Error(), "\n", " "))
			break
		}
		if _, err := fmt.Fprint(c, "ok\n"); err != nil {
			_ = app.Close()
			break
		}
		if visitor.IsValid() {
			log.Printf("aegis-agent: SSH from %s, here as %s", visitor, app.LocalAddr())
		}
		done := make(chan struct{})
		go a.watch(app, done)
		pipe(c, r, app, app)
		close(done)
		return
	default:
		fmt.Fprint(c, "error "+unknownRequest+"\n")
	}
	_ = c.SetDeadline(time.Now().Add(lineWait))
	_, _ = c.Read(make([]byte, 1)) // the other side closes when it has read
	_ = c.Close()
}

const ruleCheck = 2 * time.Second

// watch closes a connection to an app that is no longer allowed.
func (a *Agent) watch(app net.Conn, done <-chan struct{}) {
	to, err := netip.ParseAddrPort(app.RemoteAddr().String())
	if err != nil {
		return
	}
	to = netip.AddrPortFrom(to.Addr().Unmap(), to.Port())
	tick := time.NewTicker(ruleCheck)
	defer tick.Stop()
	for {
		select {
		case <-done:
			return
		case <-tick.C:
			if st, err := LoadAgent(a.Path); err == nil && !allowed(st.Allow, to) {
				_ = app.Close()
				return
			}
		}
	}
}

// open connects to target if a rule allows it. The rules are read each time,
// so a change needs no restart. visitor is who wants SSH, if that is it.
func (a *Agent) open(target string, visitor netip.Addr) (net.Conn, error) {
	st, err := LoadAgent(a.Path)
	if err != nil {
		return nil, errors.New("the agent cannot read its settings")
	}
	host, portText, err := net.SplitHostPort(target)
	if err != nil {
		return nil, fmt.Errorf("bad address %s", target)
	}
	port, err := strconv.ParseUint(portText, 10, 16)
	if err != nil {
		return nil, fmt.Errorf("bad port in %s", target)
	}
	ctx, cancel := context.WithTimeout(context.Background(), lineWait)
	defer cancel()
	ips, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
	if err != nil {
		return nil, fmt.Errorf("%s is not known there", host)
	}
	refused := true
	for _, ip := range ips {
		to := netip.AddrPortFrom(ip.Unmap(), uint16(port))
		if !allowed(st.Allow, to) {
			continue
		}
		refused = false
		var d net.Dialer
		if visitor.IsValid() && to.Addr().Is4() && to.Addr().IsLoopback() {
			d.LocalAddr = &net.TCPAddr{IP: standIn(visitor).AsSlice()}
			if c, err := d.DialContext(ctx, "tcp", to.String()); err == nil {
				return c, nil
			}
			d.LocalAddr = nil // only Linux has all of 127.0.0.0/8
		}
		if c, err := d.DialContext(ctx, "tcp", to.String()); err == nil {
			return c, nil
		}
	}
	if refused {
		return nil, fmt.Errorf("that server does not allow %s; allow it there: sudo aegis agent allow %s", target, target)
	}
	return nil, fmt.Errorf("nothing answers at %s there", target)
}

// standIn is the address of this machine that a visitor has for the SSH server
// here, always the same one. An SSH server and the likes of fail2ban lock out
// addresses that guess passwords: if all came from 127.0.0.1, one guesser would
// lock out everybody.
func standIn(visitor netip.Addr) netip.Addr {
	sum := sha256.Sum256([]byte(netOf(visitor).String()))
	return netip.AddrFrom4([4]byte{127, 64 + sum[0]%128, sum[1], 1 + sum[2]%254})
}
