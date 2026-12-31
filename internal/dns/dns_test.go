package dns

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"slices"
	"strings"
	"testing"
)

// fakeCloudflare holds one zone, example.org, for the token "good".
type fakeCloudflare struct {
	zone    map[string]any // more about the zone
	records []Record
	next    int
}

func (f *fakeCloudflare) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	answer := func(code int, result any, msg string) {
		w.WriteHeader(code)
		_ = json.NewEncoder(w).Encode(map[string]any{"success": code < 300, "result": result,
			"errors": []any{map[string]any{"message": msg}}, "result_info": map[string]any{"total_pages": 1}})
	}
	if r.Header.Get("Authorization") != "Bearer good" {
		answer(403, nil, "Authentication error")
		return
	}
	q := r.URL.Query()
	if r.URL.Path == "/zones" {
		zones := []any{}
		if q.Get("name") == "example.org" {
			z := map[string]any{"id": "z1", "name": "example.org", "status": "active", "account": map[string]string{"id": "a1"}}
			maps.Copy(z, f.zone)
			zones = append(zones, z)
		}
		answer(200, zones, "")
		return
	}
	if r.URL.Path == "/user/tokens/verify" { // as for the token of an account
		answer(401, nil, "Invalid API Token")
		return
	}
	if r.URL.Path == "/accounts/a1/tokens/verify" {
		answer(200, map[string]string{"status": "active", "expires_on": "2027-01-02T03:04:05Z"}, "")
		return
	}
	id := strings.TrimPrefix(strings.TrimPrefix(r.URL.Path, "/zones/z1/dns_records"), "/")
	var body Record
	_ = json.NewDecoder(r.Body).Decode(&body)
	switch r.Method {
	case http.MethodGet:
		out := []Record{}
		for _, rec := range f.records {
			if (q.Get("name") == "" || q.Get("name") == rec.Name) && (q.Get("comment.exact") == "" || q.Get("comment.exact") == rec.Comment) {
				out = append(out, rec)
			}
		}
		answer(200, out, "")
	case http.MethodPost:
		f.next++
		body.ID = fmt.Sprint("n", f.next)
		f.records = append(f.records, body)
		answer(200, body, "")
	case http.MethodPut:
		for i := range f.records {
			if f.records[i].ID == id {
				body.ID = id
				f.records[i] = body
			}
		}
		answer(200, body, "")
	case http.MethodDelete:
		f.records = slices.DeleteFunc(f.records, func(rec Record) bool { return rec.ID == id })
		answer(200, nil, "")
	}
}

func (f *fakeCloudflare) list() string {
	var out []string
	for _, r := range f.records {
		out = append(out, r.Name+" "+r.Type+" "+r.Content)
	}
	slices.Sort(out)
	return strings.Join(out, "; ")
}

func TestSyncTouchesOnlyItsOwn(t *testing.T) {
	f := &fakeCloudflare{records: []Record{
		{ID: "1", Type: "A", Name: "mail.example.org", Content: "9.9.9.9"},
		{ID: "2", Type: "A", Name: "taken.example.org", Content: "9.9.9.9"},
		{ID: "3", Type: "A", Name: "right.example.org", Content: "1.2.3.4"},
		{ID: "4", Type: "A", Name: "orange.example.org", Content: "1.2.3.4", Proxied: true},
		{ID: "5", Type: "A", Name: "old.example.org", Content: "1.2.3.4", Comment: "managed by aegis me"},
		{ID: "6", Type: "A", Name: "other.example.org", Content: "8.8.8.8", Comment: "managed by aegis somebody"},
		{ID: "7", Type: "A", Name: "moved.example.org", Content: "1.1.1.1", Comment: "managed by aegis me"},
		{ID: "8", Type: "TXT", Name: "app.example.org", Content: "hello"},
	}}
	srv := httptest.NewServer(f)
	defer srv.Close()
	cf := Cloudflare{Token: "good", Base: srv.URL}
	ctx := context.Background()
	found, err := cf.FindZone(ctx, "apps.example.org") // a name inside the zone
	if err != nil || found.ID != "z1" {
		t.Fatalf("zone %+v, %v", found, err)
	}
	zone := found.ID
	ips := []netip.Addr{netip.MustParseAddr("1.2.3.4")}
	hosts := []string{"app.example.org", "taken.example.org", "right.example.org", "orange.example.org", "moved.example.org"}
	got := Sync(ctx, cf, zone, "example.org", "me", hosts, ips, nil)
	want := map[string]string{"app.example.org": OK, "taken.example.org": Wrong, "right.example.org": OK, "orange.example.org": Wrong, "moved.example.org": OK}
	for h, state := range want {
		if got[h].State != state {
			t.Errorf("%s: %+v, want %s", h, got[h], state)
		}
	}
	if s := f.list(); s != "app.example.org A 1.2.3.4; app.example.org TXT hello; mail.example.org A 9.9.9.9; moved.example.org A 1.2.3.4; "+
		"orange.example.org A 1.2.3.4; other.example.org A 8.8.8.8; right.example.org A 1.2.3.4; taken.example.org A 9.9.9.9" {
		t.Fatal(s)
	}
	// Without its own address it changes nothing, and with a bad token it says so.
	before := f.list()
	if got := Sync(ctx, cf, zone, "example.org", "me", hosts, nil, []string{"A", "AAAA"}); got["app.example.org"].State != Unknown || f.list() != before {
		t.Fatalf("%+v", got)
	}
	if got := Sync(ctx, Cloudflare{Token: "bad", Base: srv.URL}, zone, "example.org", "me", hosts, ips, nil); got["app.example.org"].State != Failed {
		t.Fatalf("%+v", got)
	}
	if _, err := cf.FindZone(ctx, "example.net"); err == nil || !strings.Contains(err.Error(), "does not see") {
		t.Fatal(err)
	}
	// The server got another address: its records follow.
	Sync(ctx, cf, zone, "example.org", "me", []string{"app.example.org"}, []netip.Addr{netip.MustParseAddr("5.6.7.8")}, nil)
	if s := f.list(); !strings.Contains(s, "app.example.org A 5.6.7.8") || strings.Contains(s, "moved") {
		t.Fatal(s)
	}
}

func TestCheckToken(t *testing.T) {
	f := &fakeCloudflare{}
	srv := httptest.NewServer(f)
	check := func(token string, zone map[string]any) Access {
		f.zone = zone
		a, _ := CheckToken(context.Background(), Cloudflare{Token: token, Base: srv.URL}, "example.org")
		return a
	}
	edit := []string{"#dns_records:edit", "#dns_records:read"}
	if a := check("good", map[string]any{"permissions": edit}); a.State != TokenOK || a.Zone != "example.org" || a.ExpiresOn == nil || a.ExpiresOn.Year() != 2027 {
		t.Errorf("%+v", a)
	}
	if a := check("good", nil); a.State != TokenOK { // nothing said about what it may do
		t.Errorf("%+v", a)
	}
	if a := check("good", map[string]any{"permissions": edit[1:]}); a.State != TokenReadOnly || !a.Works() {
		t.Errorf("%+v", a)
	}
	if a := check("good", map[string]any{"status": "pending", "name_servers": []string{"tia.ns", "bob.ns"}}); a.State != TokenPending || !strings.Contains(a.Detail, "tia.ns, bob.ns") {
		t.Errorf("%+v", a)
	}
	if a := check("bad", nil); a.State != TokenRefused || a.Works() {
		t.Errorf("%+v", a)
	}
	srv.Close()
	if a := check("good", nil); a.State != TokenUnknown || a.Works() {
		t.Errorf("%+v", a)
	}
}

func TestCheck(t *testing.T) {
	old := Lookup
	defer func() { Lookup = old }()
	Lookup = func(_ context.Context, host string) ([]netip.Addr, error) {
		switch host {
		case "here":
			return []netip.Addr{netip.MustParseAddr("::ffff:1.2.3.4")}, nil
		case "away":
			return []netip.Addr{netip.MustParseAddr("9.9.9.9")}, nil
		}
		return nil, &net.DNSError{IsNotFound: true}
	}
	ips := []netip.Addr{netip.MustParseAddr("1.2.3.4")}
	for host, want := range map[string]string{"here": OK, "away": Wrong, "nowhere": Missing} {
		got := Check(context.Background(), host, ips)
		if got.State != want || want != OK && !strings.Contains(got.Detail, host+"  A  1.2.3.4") {
			t.Errorf("%s: %+v", host, got)
		}
	}
	if got := Check(context.Background(), "here", nil); got.State != Unknown {
		t.Errorf("%+v", got)
	}
}

func TestSyncBothFamilies(t *testing.T) {
	four, six := netip.MustParseAddr("1.2.3.4"), netip.MustParseAddr("2001:db8::1")
	f := &fakeCloudflare{records: []Record{
		{ID: "1", Type: "A", Name: "a.example.org", Content: "1.2.3.4", Comment: "managed by aegis me"}, // from before
		{ID: "2", Type: "AAAA", Name: "half.example.org", Content: "2001:db8::1"},
		{ID: "3", Type: "AAAA", Name: "taken.example.org", Content: "2001:db8::9"},
		{ID: "4", Type: "A", Name: "taken.example.org", Content: "1.2.3.4", Comment: "managed by aegis me"},
	}}
	srv := httptest.NewServer(f)
	defer srv.Close()
	cf, hosts := Cloudflare{Token: "good", Base: srv.URL}, []string{"a.example.org", "half.example.org", "taken.example.org"}
	const foreign = "half.example.org AAAA 2001:db8::1; taken.example.org A 1.2.3.4; taken.example.org AAAA 2001:db8::9"
	for _, step := range []struct {
		ips   []netip.Addr
		leave []string
		want  string
	}{
		{[]netip.Addr{four, six}, nil, "a.example.org A 1.2.3.4; a.example.org AAAA 2001:db8::1; half.example.org A 1.2.3.4; " + foreign},
		{[]netip.Addr{six}, []string{"A"}, "a.example.org A 1.2.3.4; a.example.org AAAA 2001:db8::1; half.example.org A 1.2.3.4; " + foreign},
		{nil, []string{"A", "AAAA"}, "a.example.org A 1.2.3.4; a.example.org AAAA 2001:db8::1; half.example.org A 1.2.3.4; " + foreign},
		{[]netip.Addr{six}, nil, "a.example.org AAAA 2001:db8::1; half.example.org AAAA 2001:db8::1; taken.example.org AAAA 2001:db8::9"},
	} {
		got := Sync(context.Background(), cf, "z1", "example.org", "me", hosts, step.ips, step.leave)
		if s := f.list(); s != step.want {
			t.Fatalf("%v:\n got %s\nwant %s", step.ips, s, step.want)
		}
		want := map[string]string{"a.example.org": OK, "half.example.org": OK, "taken.example.org": Wrong}
		for h, st := range got {
			if len(step.ips) == 0 {
				want[h] = Unknown
			}
			if st.State != want[h] {
				t.Errorf("%v %s: %+v", step.ips, h, st)
			}
		}
	}
	if h := Hint("a", []netip.Addr{four, six}); h != "Make these DNS records: a  A  1.2.3.4 and a  AAAA  2001:db8::1" {
		t.Fatal(h)
	}
}

func TestProofs(t *testing.T) {
	f := &fakeCloudflare{records: []Record{
		{ID: "1", Type: "TXT", Name: "_acme-challenge.example.org", Content: "theirs"},
		{ID: "2", Type: "A", Name: "a.example.org", Content: "1.2.3.4", Comment: "managed by aegis me"},
	}}
	srv := httptest.NewServer(f)
	defer srv.Close()
	cf, ctx := Cloudflare{Token: "good", Base: srv.URL}, context.Background()
	for _, v := range []string{"one", "two"} {
		if err := cf.AddProof(ctx, "z1", "_acme-challenge.example.org", v, "me"); err != nil {
			t.Fatal(err)
		}
	}
	if len(f.records) != 4 {
		t.Fatal(f.list())
	}
	if err := cf.ClearProofs(ctx, "z1", "example.org", "me"); err != nil || len(f.records) != 2 {
		t.Fatal(err, f.list())
	}
	_ = cf.AddProof(ctx, "z1", "_acme-challenge.example.org", "one", "me")
	if err := Clear(ctx, cf, "z1", "example.org", "me"); err != nil || f.list() != "_acme-challenge.example.org TXT theirs" {
		t.Fatal(err, f.list())
	}
}

func TestParseAddress(t *testing.T) {
	for in, six := range map[string]bool{"203.0.113.5": false, "10.0.0.5": false, "2001:db8::1": true, "fd00::1": true} {
		if _, err := ParseAddress(in, six); err != nil {
			t.Error(err)
		}
		if _, err := ParseAddress(in, !six); err == nil {
			t.Errorf("%s is of both families", in)
		}
	}
	for _, in := range []string{"", "x", "127.0.0.1", "0.0.0.0", "0.1.2.3", "255.255.255.255", "224.0.0.1", "169.254.1.1", "1.2.3.4:443"} {
		if _, err := ParseAddress(in, false); err == nil {
			t.Errorf("%q is accepted", in)
		}
	}
	for _, in := range []string{"::", "::1", "fe80::1", "fe80::1%eth0", "ff02::1", "::ffff:1.2.3.4"} {
		if _, err := ParseAddress(in, true); err == nil {
			t.Errorf("%q is accepted", in)
		}
	}
}

func TestLeadsHere(t *testing.T) {
	oldAddrs, oldAt := interfaceAddrs, certificateAt
	defer func() { interfaceAddrs, certificateAt = oldAddrs, oldAt }()
	interfaceAddrs = func() ([]net.Addr, error) {
		return []net.Addr{&net.IPNet{IP: net.ParseIP("10.0.0.5"), Mask: net.CIDRMask(24, 32)}, &net.IPNet{IP: net.ParseIP("1.2.3.4"), Mask: net.CIDRMask(24, 32)}}, nil
	}
	shows := map[string]string{localHTTPS: "ours", "5.5.5.5:443": "ours", "6.6.6.6:443": "theirs", "[2001:db8::1]:443": "ours"}
	certificateAt = func(_ context.Context, address, name string) ([]byte, error) {
		if c, ok := shows[address]; ok && name == "a.example.org" {
			return []byte(c), nil
		}
		return nil, fmt.Errorf("no answer")
	}
	for ip, want := range map[string]string{"1.2.3.4": Here, "10.0.0.5": Here, "5.5.5.5": Here, "6.6.6.6": Other, "7.7.7.7": Unconfirmed, "192.168.1.1": Unconfirmed, "2001:db8::1": Here} {
		got := LeadsHere(context.Background(), netip.MustParseAddr(ip), "a.example.org")
		if got.State != want || Private(netip.MustParseAddr(ip)) != strings.Contains(got.Detail, "private address") {
			t.Errorf("%s: %+v", ip, got)
		}
	}
	if got := LeadsHere(context.Background(), netip.MustParseAddr("6.6.6.6"), ""); got.State != Unconfirmed {
		t.Errorf("without a site: %+v", got)
	}
	delete(shows, localHTTPS)
	if got := LeadsHere(context.Background(), netip.MustParseAddr("6.6.6.6"), "a.example.org"); got.State != Unconfirmed {
		t.Errorf("without Caddy: %+v", got)
	}
}
