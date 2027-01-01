// Package tunnel connects other servers to this one, so that their apps can
// be projects here. Agents dial out to the hub on the main server, so they
// need neither a public address nor an open port.
//
// The wire is AmneziaWG: WireGuard whose packets do not look like it. Both
// ends run it inside the program (no kernel module, no network interface, no
// root), so nothing on either machine gets a route into the other. All that
// can pass is what this package lets through: the hub asks an agent to open
// one TCP connection, and the agent decides whether it does.
package tunnel

import (
	"bufio"
	"crypto/ecdh"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/netip"
	"strings"
	"sync"
	"time"

	"github.com/amnezia-vpn/amneziawg-go/v3/conn"
	"github.com/amnezia-vpn/amneziawg-go/v3/device"
)

const (
	mtu = 1280 // fits everywhere, with room for the wrapping

	agentPort = 1 // on an agent: "ping", "open <host:port>", "ssh <visitor> <host:port>"
	joinPort  = 2 // on the hub: "join <public key>"

	// DefaultPort is the UDP port of the hub unless told otherwise.
	DefaultPort = 51821
)

// HubAddr is the hub inside the tunnel. These addresses exist only there.
var HubAddr = netip.AddrFrom4([4]byte{10, 77, 0, 1})

// ServerAddr is the address of a server inside the tunnel, JoinAddr the one
// it has until it has joined.
func ServerAddr(id int64) netip.Addr { return numbered(77, id) }
func JoinAddr(id int64) netip.Addr   { return numbered(78, id) }

func numbered(net byte, id int64) netip.Addr {
	n := id + 1 // .0.1 is the hub
	return netip.AddrFrom4([4]byte{10, net, byte(n >> 8), byte(n)})
}

// MaxServers is how many ids numbered can tell apart.
const MaxServers = 65000

// Params is how packets are disguised. The same on both ends; every hub has
// its own.
type Params struct {
	Jc   int       `json:"jc"`
	Jmin int       `json:"jmin"`
	Jmax int       `json:"jmax"`
	S    int       `json:"s"`
	H    [4]string `json:"h"`
	Key  string    `json:"key"` // hides the headers
}

func NewParams() (Params, error) {
	var err error
	num := func(from, to int64) int64 {
		n, e := rand.Int(rand.Reader, big.NewInt(to-from+1))
		if e != nil {
			err = e
			return from
		}
		return from + n.Int64()
	}
	p := Params{Jc: int(num(4, 8)), Jmin: int(num(30, 60)), Jmax: int(num(120, 400)), S: int(num(16, 40))}
	for i := range p.H { // one quarter of the numbers each, so they never meet
		quarter := int64(1) << 30
		from := num(int64(i)*quarter+16, int64(i+1)*quarter-1<<24)
		p.H[i] = fmt.Sprintf("%d-%d", from, from+num(1<<16, 1<<23))
	}
	key := make([]byte, 32)
	if _, e := rand.Read(key); e != nil {
		err = e
	}
	p.Key = hex.EncodeToString(key)
	return p, err
}

func (p Params) ipc() string {
	return fmt.Sprintf("jc=%d\njmin=%d\njmax=%d\ns1=%d\ns2=%d\ns3=%d\ns4=%d\nh1=%s\nh2=%s\nh3=%s\nh4=%s\nheader_protection_key=%s\n",
		p.Jc, p.Jmin, p.Jmax, p.S, p.S, p.S, p.S, p.H[0], p.H[1], p.H[2], p.H[3], p.Key)
}

// NewKey makes a key pair, both in hex.
func NewKey() (private, public string, err error) {
	k, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		return "", "", err
	}
	return hex.EncodeToString(k.Bytes()), hex.EncodeToString(k.PublicKey().Bytes()), nil
}

// PublicKey is the public half of a private key, both in hex.
func PublicKey(private string) (string, error) {
	raw, err := hex.DecodeString(private)
	if err != nil {
		return "", err
	}
	k, err := ecdh.X25519().NewPrivateKey(raw)
	if err != nil {
		return "", err
	}
	return hex.EncodeToString(k.PublicKey().Bytes()), nil
}

func validKey(s string) bool {
	raw, err := hex.DecodeString(s)
	return err == nil && len(raw) == 32 && s == strings.ToLower(s)
}

// Token is what a new server needs to join. The key in it works once.
type Token struct {
	Name     string     `json:"n"`
	Endpoint string     `json:"e"` // host:port of the hub
	HubKey   string     `json:"k"`
	Params   Params     `json:"p"`
	JoinKey  string     `json:"j"` // private
	JoinAddr netip.Addr `json:"ja"`
	Addr     netip.Addr `json:"a"`
	Expires  time.Time  `json:"x"`
}

const tokenPrefix = "aegis-join-"

func (t Token) String() string {
	raw, _ := json.Marshal(t)
	return tokenPrefix + base64.RawURLEncoding.EncodeToString(raw)
}

func ParseToken(s string) (Token, error) {
	var t Token
	body, ok := strings.CutPrefix(strings.TrimSpace(s), tokenPrefix)
	raw, err := base64.RawURLEncoding.DecodeString(body)
	if !ok || err != nil || json.Unmarshal(raw, &t) != nil || !validKey(t.HubKey) || !validKey(t.JoinKey) || !t.Addr.IsValid() || !t.JoinAddr.IsValid() {
		return Token{}, errors.New("this is not a whole join token: copy all of it, from aegis-join- to its end")
	}
	return t, nil
}

// ---------- One end of the wire ----------

type link struct {
	dev *device.Device
	net *tcpStack
}

// newBind is replaced in tests, to lose packets.
var newBind = conn.NewDefaultBind

func newLink(addr netip.Addr, config string, logf func(string, ...any)) (*link, error) {
	stack, err := newTCPStack(addr)
	if err != nil {
		return nil, err
	}
	dev := device.NewDevice(stack, newBind(), &device.Logger{Verbosef: device.DiscardLogf, Errorf: logf})
	if err := dev.IpcSet(config); err != nil {
		dev.Close()
		return nil, err
	}
	if err := dev.Up(); err != nil {
		dev.Close()
		return nil, err
	}
	return &link{dev, stack}, nil
}

func (l *link) close() {
	if l != nil {
		l.dev.Close()
	}
}

// callAgain starts a new handshake with a peer.
func (l *link) callAgain(publicKey string) {
	var key device.NoisePublicKey
	if key.FromHex(publicKey) == nil {
		if p := l.dev.LookupPeer(key); p != nil {
			_ = p.SendHandshakeInitiation(false)
		}
	}
}

// ---------- Talking ----------

const (
	lineWait = 10 * time.Second
	// unknownRequest is what an older agent says.
	unknownRequest = "unknown request"
)

// request sends one line and reads the one that answers: "ok[ text]" or
// "error text". The connection is then free for whatever was agreed.
func request(c net.Conn, wait time.Duration, line string) (string, *bufio.Reader, error) {
	_ = c.SetDeadline(time.Now().Add(wait))
	if _, err := io.WriteString(c, line+"\n"); err != nil {
		return "", nil, err
	}
	r := bufio.NewReader(c)
	answer, err := readLine(r)
	if err != nil {
		return "", nil, err
	}
	_ = c.SetDeadline(time.Time{})
	if text, ok := strings.CutPrefix(answer, "error "); ok {
		return "", nil, errors.New(text)
	}
	text, ok := strings.CutPrefix(answer, "ok")
	if !ok {
		return "", nil, errors.New("unexpected answer")
	}
	return strings.TrimSpace(text), r, nil
}

func readLine(r *bufio.Reader) (string, error) {
	raw, err := r.ReadSlice('\n') // up to the size of the buffer
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(raw)), nil
}

type halfCloser interface{ CloseWrite() error }

// pipe copies both ways until both sides are done.
func pipe(a io.ReadWriteCloser, fromA io.Reader, b io.ReadWriteCloser, fromB io.Reader) {
	var wg sync.WaitGroup
	one := func(dst io.WriteCloser, src io.Reader) {
		_, err := io.Copy(dst, src)
		if hc, ok := dst.(halfCloser); ok && err == nil {
			_ = hc.CloseWrite()
			return
		}
		_ = a.Close()
		_ = b.Close()
	}
	wg.Go(func() { one(b, fromA) })
	wg.Go(func() { one(a, fromB) })
	wg.Wait()
	_ = a.Close()
	_ = b.Close()
}
