package dns

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"slices"
	"strings"
	"time"
)

// States of a name.
const (
	OK       = "ok"      // it leads here
	Missing  = "missing" // it leads nowhere
	Wrong    = "wrong"   // it leads somewhere else
	Failed   = "failed"  // Cloudflare could not be told
	New      = "new"     // its record was made just now
	Off      = "off"     // its project is disabled, so nobody looked
	Unknown  = "unknown" // not known: this server's own address is not
	ownTTL   = 120       // seconds; short, so that a move is quick
	markWord = "managed by aegis "
)

// State is where a name leads.
type State struct {
	State  string `json:"state"`
	Detail string `json:"detail,omitempty"`
}

// PublicIPs asks Cloudflare which addresses this server is seen with. Either
// may be missing.
func PublicIPs(ctx context.Context) []netip.Addr {
	type found struct {
		i  int
		ip netip.Addr
	}
	ch := make(chan found, 2)
	for i, host := range []string{"1.1.1.1", "[2606:4700:4700::1111]"} {
		go func() {
			address := "https://" + host + "/cdn-cgi/trace"
			ip, err := seenAs(ctx, address)
			if err != nil && ctx.Err() == nil { // one lost packet is no answer
				ip, _ = seenAs(ctx, address)
			}
			ch <- found{i, ip}
		}()
	}
	var both [2]netip.Addr
	for range both {
		f := <-ch
		both[f.i] = f.ip
	}
	return slices.DeleteFunc(both[:], func(a netip.Addr) bool { return !a.IsValid() })
}

func seenAs(ctx context.Context, address string) (netip.Addr, error) {
	ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return netip.Addr{}, err
	}
	resp, err := client.Do(req)
	if err != nil {
		return netip.Addr{}, err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 4096))
	if err != nil {
		return netip.Addr{}, err
	}
	for line := range strings.Lines(string(raw)) {
		if v, ok := strings.CutPrefix(strings.TrimSpace(line), "ip="); ok {
			return netip.ParseAddr(v)
		}
	}
	return netip.Addr{}, errors.New("no address in the answer")
}

func recordFor(ip netip.Addr) string {
	if ip.Is4() {
		return "A"
	}
	return "AAAA"
}

// Hint names the records that a person has to make.
func Hint(host string, ips []netip.Addr) string {
	if len(ips) == 0 {
		return "Point it at this server's public address."
	}
	records := make([]string, len(ips))
	for i, ip := range ips {
		records[i] = fmt.Sprintf("%s  %s  %s", host, recordFor(ip), ip)
	}
	if len(records) == 1 {
		return "Make this DNS record: " + records[0]
	}
	return "Make these DNS records: " + strings.Join(records, " and ")
}

// Lookup is net.DefaultResolver.LookupNetIP, or a stand-in in tests.
var Lookup = func(ctx context.Context, host string) ([]netip.Addr, error) {
	r := net.DefaultResolver
	if nameServer != "" {
		r = askOnly(nameServer)
	}
	return r.LookupNetIP(ctx, "ip", host+".")
}

// Check looks a name up, as a visitor would.
func Check(ctx context.Context, host string, ips []netip.Addr) State {
	ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	found, err := Lookup(ctx, host)
	var dnsErr *net.DNSError
	switch {
	case errors.As(err, &dnsErr) && dnsErr.IsNotFound || err == nil && len(found) == 0:
		return State{Missing, Hint(host, ips)}
	case err != nil:
		return State{Unknown, "The name could not be looked up: " + err.Error()}
	case len(ips) == 0:
		return State{Unknown, "This server could not find out its own public address."}
	}
	var others []string
	for _, a := range found {
		if a = a.Unmap(); !slices.Contains(ips, a) {
			others = append(others, a.String())
		}
	}
	if len(others) > 0 {
		return State{Wrong, fmt.Sprintf("It leads to %s. %s", strings.Join(others, ", "), Hint(host, ips))}
	}
	return State{State: OK}
}

// MadeBy reports whether the Aegis with this mark made the record.
func MadeBy(r Record, mark string) bool { return r.Comment == markWord+mark }

// Sync makes the records of a zone lead here: hosts get one for each of ips,
// and records that Aegis made for other names or addresses go. Records it did
// not make are never touched. leave are the types ("A", "AAAA") whose address
// is not known right now: those records stay as they are. mark is different
// for every Aegis.
func Sync(ctx context.Context, cf Cloudflare, zone, domain, mark string, hosts []string, ips []netip.Addr, leave []string) map[string]State {
	out := map[string]State{}
	have, err := removeOthers(ctx, cf, zone, domain, mark, hosts)
	if err != nil {
		for _, h := range hosts {
			out[h] = State{Failed, err.Error()}
		}
		return out
	}
	for _, h := range hosts {
		out[h] = syncHost(ctx, cf, zone, h, markWord+mark, have[h], ips, leave)
	}
	return out
}

// Clear deletes every record that Aegis made for a domain.
func Clear(ctx context.Context, cf Cloudflare, zone, domain, mark string) error {
	all, err := cf.AllRecords(ctx, zone, nil)
	if err != nil {
		return err
	}
	return cf.deleteOwn(ctx, zone, domain, mark, all, func(Record) bool { return true })
}

func (c Cloudflare) deleteOwn(ctx context.Context, zone, domain, mark string, all []Record, which func(Record) bool) error {
	for _, r := range all {
		under := r.Name == domain || strings.HasSuffix(r.Name, "."+domain)
		if MadeBy(r, mark) && under && which(r) {
			if err := c.Delete(ctx, zone, r.ID); err != nil {
				return err
			}
		}
	}
	return nil
}

// removeOthers deletes the address records that Aegis made for other names
// than hosts, and returns all address records by name, read in one go.
func removeOthers(ctx context.Context, cf Cloudflare, zone, domain, mark string, hosts []string) (map[string][]Record, error) {
	all, err := cf.Records(ctx, zone, nil)
	if err != nil {
		return nil, err
	}
	byName := map[string][]Record{}
	for _, r := range all {
		byName[r.Name] = append(byName[r.Name], r)
	}
	return byName, cf.deleteOwn(ctx, zone, domain, mark, all, func(r Record) bool { return !slices.Contains(hosts, r.Name) })
}

func syncHost(ctx context.Context, cf Cloudflare, zone, host, comment string, have []Record, ips []netip.Addr, leave []string) State {
	own := map[string][]Record{} // by type
	here := map[string]bool{}    // types that somebody else's record covers
	theirs := []string{}
	for _, r := range have {
		if r.Comment == comment {
			own[r.Type] = append(own[r.Type], r)
			continue
		}
		ip, _ := netip.ParseAddr(r.Content)
		switch {
		case r.Proxied:
			theirs = append(theirs, r.Type+" "+r.Content+" (proxied by Cloudflare)")
		case slices.Contains(ips, ip):
			here[r.Type] = true
		case slices.Contains(leave, r.Type): // nobody can say now where it leads
		default:
			theirs = append(theirs, r.Type+" "+r.Content)
		}
	}
	var gone []Record
	wanted := slices.Clone(leave)
	for _, ip := range ips {
		want := Record{Type: recordFor(ip), Name: host, Content: ip.String(), TTL: ownTTL, Comment: comment}
		wanted = append(wanted, want.Type)
		if len(theirs) > 0 {
			continue
		}
		mine := own[want.Type]
		switch {
		case here[want.Type]:
			gone = append(gone, mine...)
			continue
		case len(mine) > 0:
			want.ID = mine[0].ID
			gone = append(gone, mine[1:]...)
			if mine[0].Content == want.Content && !mine[0].Proxied {
				continue
			}
		}
		if err := cf.Save(ctx, zone, want); err != nil {
			return State{Failed, err.Error()}
		}
	}
	for kind, records := range own {
		if !slices.Contains(wanted, kind) { // this server does not use such an address
			gone = append(gone, records...)
		}
	}
	for _, r := range gone {
		if err := cf.Delete(ctx, zone, r.ID); err != nil {
			return State{Failed, err.Error()}
		}
	}
	switch {
	case len(ips) == 0:
		return State{Unknown, "This server could not find out its own public address."}
	case len(theirs) > 0:
		return State{Wrong, "It has a record that Aegis did not make: " + strings.Join(theirs, ", ") + ". Delete that one at Cloudflare, and Aegis makes the right one."}
	}
	return State{State: OK}
}
