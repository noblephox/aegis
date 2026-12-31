package api

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"math/big"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/noblephox/aegis/internal/caddy"
	"github.com/noblephox/aegis/internal/certs"
	"github.com/noblephox/aegis/internal/dns"
	"github.com/noblephox/aegis/internal/store"
)

// cloudflareZone is example.org at a Cloudflare that takes every token but "bad".
type cloudflareZone struct {
	mu      sync.Mutex
	records []dns.Record
	n       int
	writes  int
	hidden  atomic.Bool // its name servers do not know new names yet
}

func (z *cloudflareZone) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	z.mu.Lock()
	defer z.mu.Unlock()
	answer := func(v any) {
		_ = json.NewEncoder(w).Encode(map[string]any{"success": true, "result": v})
	}
	id := filepath.Base(r.URL.Path)
	switch {
	case r.Header.Get("Authorization") == "Bearer bad":
		w.WriteHeader(403)
		fmt.Fprint(w, `{"success":false}`)
	case r.URL.Path == "/zones":
		if r.URL.Query().Get("name") == "example.org" {
			answer([]any{map[string]any{"id": "z", "name": "example.org", "status": "active"}})
		} else {
			answer([]any{})
		}
	case !strings.HasPrefix(r.URL.Path, "/zones/z/dns_records"):
		answer(map[string]any{})
	case r.Method == http.MethodGet:
		answer(z.records)
	case r.Method == http.MethodDelete:
		z.writes++
		z.records = slices.DeleteFunc(z.records, func(rec dns.Record) bool { return rec.ID == id })
		answer(nil)
	default:
		z.writes++
		var rec dns.Record
		_ = json.NewDecoder(r.Body).Decode(&rec)
		if r.Method == http.MethodPost {
			z.n++
			rec.ID = fmt.Sprint("r", z.n)
			z.records = append(z.records, rec)
		} else {
			rec.ID = id
			z.records[slices.IndexFunc(z.records, func(o dns.Record) bool { return o.ID == id })] = rec
		}
		answer(rec)
	}
}

func (z *cloudflareZone) list() string {
	z.mu.Lock()
	defer z.mu.Unlock()
	var out []string
	for _, r := range z.records {
		out = append(out, r.Name+" "+r.Type+" "+r.Content)
	}
	slices.Sort(out)
	return strings.Join(out, "; ")
}

func newZoneLab(t *testing.T) (*lab, *cloudflareZone) {
	l, z := newLab(t), &cloudflareZone{}
	srv := httptest.NewServer(z)
	t.Cleanup(srv.Close)
	l.Server.dns.cloudflare = srv.URL
	l.Server.dns.publicIPs = func(context.Context) []netip.Addr {
		return []netip.Addr{netip.MustParseAddr("1.2.3.4"), netip.MustParseAddr("2001:db8::1")}
	}
	l.Server.dns.leadsHere = func(_ context.Context, ip netip.Addr, name string) dns.State {
		if ip.String() == "5.6.7.8" {
			return dns.State{State: dns.Other, Detail: "x"}
		}
		return dns.State{State: dns.Here}
	}
	oldLive, oldLookup, oldProof := dns.IsLive, dns.Lookup, dns.ProofLive
	t.Cleanup(func() { dns.IsLive, dns.Lookup, dns.ProofLive = oldLive, oldLookup, oldProof })
	dns.ProofLive = func(_ context.Context, _, name string, values []string) (bool, bool) {
		for _, v := range values {
			if !strings.Contains(z.list(), name+` TXT "`+v+`"`) {
				return false, true
			}
		}
		return true, true
	}
	dns.IsLive = func(context.Context, string, string, []netip.Addr) bool { return !z.hidden.Load() }
	dns.Lookup = func(context.Context, string) ([]netip.Addr, error) {
		return []netip.Addr{netip.MustParseAddr("9.9.9.9")}, nil
	}
	return l, z
}

func TestAddresses(t *testing.T) {
	l, z := newZoneLab(t)
	get := func(answer map[string]any, family string) string {
		f := answer[family].(map[string]any)
		return fmt.Sprint(f["mode"], " ", f["address"], " ", f["found"], " ", f["check"].(map[string]any)["state"])
	}
	l.do(200, "PUT", "/domains/example.org", `{"dns":"cloudflare","token":"t"}`)
	l.do(201, "POST", "/projects", `{"name":"a","domains":["a.example.org"],"upstream":"127.0.0.1:1","auth_mode":"public"}`)
	got := l.do(200, "GET", "/addresses?check=1", "")
	if get(got, "ipv4") != "auto  1.2.3.4 here" || get(got, "ipv6") != "auto  2001:db8::1 here" {
		t.Fatal(got)
	}
	if s := z.list(); s != "a.example.org A 1.2.3.4; a.example.org AAAA 2001:db8::1" {
		t.Fatal(s)
	}
	for _, bad := range []string{`{"ipv4":{"mode":"set","address":"2001:db8::1"}}`, `{"ipv4":{"mode":"set"}}`, `{"ipv4":{"mode":"x"}}`,
		`{"ipv6":{"mode":"set","address":"::1"}}`, `{"ipv4":{"mode":"off"},"ipv6":{"mode":"off"}}`} {
		l.do(400, "PUT", "/addresses", bad)
	}
	got = l.do(200, "PUT", "/addresses", `{"ipv4":{"mode":"set","address":" 5.6.7.8 "},"ipv6":{"mode":"off"}}`)
	if get(got, "ipv4") != "set 5.6.7.8 1.2.3.4 other" || get(got, "ipv6") != "off  2001:db8::1 unconfirmed" {
		t.Fatal(got)
	}
	if s := z.list(); s != "a.example.org A 5.6.7.8" {
		t.Fatal(s)
	}
	l.do(400, "PUT", "/addresses", `{"ipv4":{"mode":"off"}}`)
	got = l.do(200, "PUT", "/addresses", `{"ipv6":{"mode":"auto"}}`) // the other one stays
	if get(got, "ipv4") != "set 5.6.7.8 1.2.3.4 other" {
		t.Fatal(got)
	}
	d := l.do(200, "GET", "/domains", "")
	if get(d["addresses"].(map[string]any), "ipv4") != "set 5.6.7.8 1.2.3.4 other" || fmt.Sprint(d["server_ips"]) != "[5.6.7.8 2001:db8::1]" {
		t.Fatal(d)
	}
	// IPv6 is not found once: its records stay, and new names get them later.
	l.Server.dns.publicIPs = func(context.Context) []netip.Addr { return nil }
	l.do(201, "POST", "/projects", `{"name":"b","domains":["b.example.org"],"upstream":"127.0.0.1:1","auth_mode":"public"}`)
	l.do(200, "GET", "/addresses?check=1", "")
	if s := z.list(); s != "a.example.org A 5.6.7.8; a.example.org AAAA 2001:db8::1; b.example.org A 5.6.7.8" {
		t.Fatal(s)
	}
	// A typed one goes with its records, when no other is found.
	l.Server.dns.publicIPs = func(context.Context) []netip.Addr { return []netip.Addr{netip.MustParseAddr("1.2.3.4")} }
	l.Server.dns.families[six] = family{}
	_ = l.store.SetSetting(context.Background(), store.SettingPublicIPv6, "")
	l.do(200, "PUT", "/addresses", `{"ipv6":{"mode":"set","address":"2001:db8::9"}}`)
	if s := z.list(); !strings.Contains(s, "AAAA 2001:db8::9") {
		t.Fatal(s)
	}
	l.do(200, "PUT", "/addresses", `{"ipv6":{"mode":"auto"}}`)
	if s := z.list(); strings.Contains(s, "AAAA") {
		t.Fatal(s)
	}
}

// The only address can't be turned off: every name would lose its records.
func TestLastAddressStays(t *testing.T) {
	l, z := newZoneLab(t)
	l.Server.dns.publicIPs = func(context.Context) []netip.Addr { return []netip.Addr{netip.MustParseAddr("1.2.3.4")} }
	l.do(200, "PUT", "/domains/example.org", `{"dns":"cloudflare","token":"t"}`)
	l.do(201, "POST", "/projects", `{"name":"a","domains":["a.example.org"],"upstream":"127.0.0.1:1","auth_mode":"public"}`)
	l.do(200, "GET", "/addresses?check=1", "")
	if r := l.do(400, "PUT", "/addresses", `{"ipv4":{"mode":"off"}}`); !strings.Contains(fmt.Sprint(r), "finds no IPv6 address") {
		t.Fatal(r)
	}
	l.do(200, "PUT", "/addresses", `{"ipv6":{"mode":"off"}}`)
	l.do(200, "PUT", "/addresses", `{"ipv4":{"mode":"off"},"ipv6":{"mode":"set","address":"2001:db8::5"}}`)
	l.do(400, "PUT", "/addresses", `{"ipv6":{"mode":"auto"}}`)
	if s := z.list(); s != "a.example.org AAAA 2001:db8::5" {
		t.Fatal(s)
	}
}

// A page that shows a domain which somebody else removed must not add it again.
func TestChangeOfRemovedDomain(t *testing.T) {
	l, _ := newZoneLab(t)
	l.do(200, "PUT", "/domains/example.org", `{"dns":"manual","new":true}`)
	l.do(409, "PUT", "/domains/example.org", `{"dns":"manual","new":true}`)
	l.do(200, "PUT", "/domains/example.org", `{"dns":"cloudflare","token":"t","new":false}`)
	// Only a new token: the rest stays.
	if d := l.do(200, "PUT", "/domains/example.org", `{"token":"t2"}`)["domains"].([]any); !strings.Contains(fmt.Sprint(d), "dns:cloudflare") {
		t.Fatal(d)
	}
	l.do(204, "DELETE", "/domains/example.org", "")
	l.do(404, "PUT", "/domains/example.org", `{"dns":"manual","new":false}`)
	l.do(404, "GET", "/domains/example.org", "")
}

func TestRecordsByHand(t *testing.T) {
	l, z := newZoneLab(t)
	l.do(200, "PUT", "/domains/example.org", `{"dns":"cloudflare","token":"t"}`)
	l.do(201, "POST", "/projects", `{"name":"a","domains":["a.example.org"],"upstream":"127.0.0.1:1","auth_mode":"public"}`)
	l.do(200, "GET", "/domains?check=1", "")
	made := z.list()
	l.do(200, "PUT", "/domains/example.org", `{"auto_dns":false}`) // says nothing of dns or the token
	writes := z.writes
	p := l.do(201, "POST", "/projects", `{"name":"b","domains":["b.example.org"],"upstream":"127.0.0.1:1","auth_mode":"public"}`)
	if held := fmt.Sprint(p["project"].(map[string]any)["new_domains"]); held != "[]" || !strings.Contains(l.projectsFile(), "b.example.org {") {
		t.Fatal("held although nobody makes its record", held)
	}
	d := l.do(200, "GET", "/domains/example.org?check=1", "")["domain"].(map[string]any)
	if d["dns"] != "cloudflare" || d["auto_dns"] != false || d["certificate"] != nil || d["certificates"] != "port80" {
		t.Fatal(d)
	}
	for _, h := range d["hosts"].([]any) {
		h := h.(map[string]any)
		if h["state"] != dns.Wrong || !strings.Contains(h["detail"].(string), h["host"].(string)+"  AAAA  2001:db8::1") {
			t.Fatal(h)
		}
	}
	l.do(204, "DELETE", "/projects/a", "")
	l.do(200, "GET", "/domains?check=1", "")
	if z.list() != made || z.writes != writes {
		t.Fatal(z.list())
	}
	// Back again: what Aegis made then is its own still.
	l.do(200, "PUT", "/domains/example.org", `{"auto_dns":true}`)
	if s := z.list(); s != "b.example.org A 1.2.3.4; b.example.org AAAA 2001:db8::1" {
		t.Fatal(s)
	}
	// By hand works with a token that does not.
	if err := l.store.SaveDomain(context.Background(), store.Domain{Name: "example.org", DNS: store.DNSCloudflare, AutoDNS: true, Token: "bad", ZoneID: "z"}); err != nil {
		t.Fatal(err)
	}
	l.do(400, "PUT", "/domains/example.org", `{"certificates":"cloudflare"}`)
	l.do(200, "PUT", "/domains/example.org", `{"auto_dns":false}`)
	l.do(400, "PUT", "/domains/example.net", `{"certificates":"cloudflare"}`)
	l.do(400, "PUT", "/domains/example.org", `{"certificates":"x"}`)
}

func TestCertificatesFromCloudflare(t *testing.T) {
	l, z := newZoneLab(t)
	ctx := context.Background()
	life, fail, asked := 90*24*time.Hour, error(nil), 0
	var names []string
	l.Server.certs.issue = func(ctx context.Context, want []string, publish func(context.Context, map[string][]string) error) ([]byte, []byte, error) {
		asked++
		names = want
		if err := publish(ctx, map[string][]string{"_acme-challenge.example.org": {"one", "two"}}); err != nil {
			t.Fatal(err)
		}
		if fail != nil {
			return nil, nil, fail
		}
		c, k := selfSigned(t, life, want...)
		return c, k, nil
	}
	view := func() map[string]any {
		return l.do(200, "GET", "/domains/example.org?check=0", "")["domain"].(map[string]any)["certificate"].(map[string]any)
	}
	const project = `{"name":"%s","domains":["%s"],"upstream":"127.0.0.1:1","mtls_enabled":true,"groups":["ops"]}`
	l.do(201, "POST", "/projects", fmt.Sprintf(project, "far", "far.example.com"))
	l.do(200, "PUT", "/domains/example.org", `{"dns":"cloudflare","token":"t","certificates":"cloudflare"}`)
	l.do(201, "POST", "/projects", fmt.Sprintf(project, "a", "a.example.org"))
	if v := view(); v["state"] != "waiting" || v["not_after"] != nil {
		t.Fatal(v)
	}
	// The first try fails: Caddy goes its own way.
	fail = errors.New("no luck")
	before := l.projectsFile()
	l.Server.certRound(ctx)
	if v := view(); v["state"] != "failed" || !strings.Contains(v["detail"].(string), "no luck. Aegis tries again in 15 minutes.") || l.projectsFile() != before {
		t.Fatal(v)
	}
	if strings.Contains(z.list(), "TXT") {
		t.Fatal("a proof is left", z.list())
	}
	fail = nil
	if l.Server.certRound(ctx); asked != 1 {
		t.Fatal("asked again at once")
	}
	// Turning it on anew asks at once.
	l.do(200, "PUT", "/domains/example.org", `{"certificates":"port80"}`)
	l.do(200, "PUT", "/domains/example.org", `{"certificates":"cloudflare"}`)
	// Caddy refuses: the certificate is kept, but not asked for again.
	before = l.projectsFile()
	l.refuse.Store(true)
	l.Server.certRound(ctx)
	l.refuse.Store(false)
	if v := view(); v["state"] != "failed" || l.projectsFile() != before || asked != 2 {
		t.Fatal(v, asked)
	}
	_ = l.Server.certs.files.Note("example.org", func(t *certs.Tries) { t.Next = time.Time{} })
	l.Server.certRound(ctx)
	v := view()
	c, ok := l.Server.certificateOf("example.org")
	line := "    tls " + c.CertPath + " " + c.KeyPath + " {\n        client_auth {"
	if f := l.projectsFile(); v["state"] != "ok" || !ok || asked != 2 || strings.Count(f, line) != 1 || strings.Count(f, "client_auth") != 2 {
		t.Fatalf("%v %v %d\n%s", v, ok, asked, f)
	}
	// A name that it covers is served at once, and a restart asks for nothing.
	z.hidden.Store(true)
	l.do(201, "POST", "/projects", fmt.Sprintf(project, "b", "b.example.org"))
	if !strings.Contains(l.projectsFile(), "b.example.org {") {
		t.Fatal(l.projectsFile())
	}
	l.Server.certs = newCertBoard(l.dir)
	l.Server.certs.issue = func(_ context.Context, want []string, _ func(context.Context, map[string][]string) error) ([]byte, []byte, error) {
		asked++
		names = want
		c, k := selfSigned(t, life, want...)
		return c, k, nil
	}
	if l.Server.certRound(ctx); asked != 2 || view()["state"] != "ok" {
		t.Fatal(asked)
	}
	// Projects with names on two domains get a block for each.
	l.do(200, "PUT", "/projects/far", `{"domains":["far.example.com","far.example.org","far.off.example.org"]}`)
	if f := l.projectsFile(); !strings.Contains(f, "\nfar.example.com {") || !strings.Contains(f, "\nfar.example.org {") {
		t.Fatal(f)
	}
	// One name is too deep for the wildcard.
	z.hidden.Store(false)
	waitFor(t, func() bool { return len(l.Server.heldOf([]string{"far.off.example.org"})) == 0 })
	l.Server.certRound(ctx)
	now, _ := l.Server.certificateOf("example.org")
	if asked != 3 || !slices.Equal(names, []string{"example.org", "*.example.org", "far.off.example.org"}) || now.ID() == c.ID() ||
		!strings.Contains(l.projectsFile(), "\nfar.example.org, far.off.example.org {") {
		t.Fatal(asked, names, l.projectsFile())
	}
	if _, err := os.Stat(c.CertPath); !os.IsNotExist(err) {
		t.Fatal("the former one is still there")
	}
	// Caddy cannot read it any more: its own certificates again.
	if !l.Server.dropCertificates(&caddy.RefusedError{Msg: "loading certificates: open " + now.KeyPath + ": permission denied"}) {
		t.Fatal("not dropped")
	}
	if err := l.Server.syncNow(ctx); err != nil || strings.Contains(l.projectsFile(), "/certs/") {
		t.Fatal(err, l.projectsFile())
	}
	// Without the domain nothing is left.
	for _, p := range []string{"a", "b", "far"} {
		l.do(204, "DELETE", "/projects/"+p, "")
	}
	l.do(204, "DELETE", "/domains/example.org", "")
	l.Server.certRound(ctx)
	if left, _ := os.ReadDir(l.Server.certs.files.Dir()); len(left) != 0 {
		t.Fatal(left)
	}
}

func selfSigned(t *testing.T, life time.Duration, names ...string) (certPEM, keyPEM []byte) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	serial, _ := rand.Int(rand.Reader, big.NewInt(1<<62))
	tpl := &x509.Certificate{SerialNumber: serial, DNSNames: names, NotBefore: time.Now(), NotAfter: time.Now().Add(life)}
	der, err := x509.CreateCertificate(rand.Reader, tpl, tpl, key.Public(), key)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := x509.MarshalECPrivateKey(key)
	return pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: raw})
}
