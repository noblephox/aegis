package api

import (
	"context"
	"fmt"
	"net/http"
	"net/netip"
	"slices"
	"strings"
	"time"

	"github.com/noblephox/aegis/internal/dns"
	"github.com/noblephox/aegis/internal/store"
)

// ---------- Addresses of this server ----------

const addressKept = 20 * time.Minute

// family is what is known about the IPv4 or the IPv6 address.
type family struct {
	last  netip.Addr // the last one seen from outside
	at    time.Time  // when that was, or when looking for it began
	check dns.State  // of the one in use
}

const (
	four = iota
	six
)

var lastSeen = [2]string{store.SettingPublicIPv4, store.SettingPublicIPv6}

func kindOf(ip netip.Addr) int {
	if ip.Is4() {
		return four
	}
	return six
}

// keepAddresses goes on with the last address of a family for a while when
// only the other one is found: otherwise one bad moment would delete half of
// all records, and shut out the visitors who have just that. sure says that
// what is missing is really not there. Held by b.run.
func (s *Server) keepAddresses(ctx context.Context, seen []netip.Addr) (found [2]netip.Addr, sure [2]bool) {
	for _, ip := range seen {
		found[kindOf(ip)] = ip
	}
	now := time.Now()
	for i := range found {
		f := &s.dns.families[i]
		if f.at.IsZero() { // after a reboot IPv4 may only be late
			f.at = now
			if last, _, err := s.store.GetSetting(ctx, lastSeen[i]); err == nil && last != "" {
				f.last, _ = netip.ParseAddr(last)
			}
		}
		switch {
		case len(seen) == 0: // the network is down, or nobody may be asked
			f.at = now
		case found[i].IsValid():
			if f.last != found[i] {
				_ = s.store.SetSetting(ctx, lastSeen[i], found[i].String())
			}
			f.last, f.at = found[i], now
		case now.Sub(f.at) < addressKept:
			found[i] = f.last
		default: // gone for good
			if f.last.IsValid() {
				f.last = netip.Addr{}
				_ = s.store.SetSetting(ctx, lastSeen[i], "")
			}
			sure[i] = true
		}
	}
	return found, sure
}

// inUse are the addresses that names should lead to, IPv4 first, and the
// record types whose address is not known right now.
func inUse(set store.AddressSettings, found [2]netip.Addr, sure [2]bool) (ips []netip.Addr, leave []string) {
	for i, f := range []store.AddressSetting{set.IPv4, set.IPv6} {
		ip := netip.Addr{}
		switch f.Mode {
		case store.AddressSet:
			ip, _ = netip.ParseAddr(f.Address)
		case store.AddressAuto:
			if ip = found[i]; !ip.IsValid() && !sure[i] {
				leave = append(leave, [2]string{"A", "AAAA"}[i])
			}
		}
		if ip.IsValid() {
			ips = append(ips, ip)
		}
	}
	if len(ips) == 0 { // records that lead nowhere new are better than none
		leave = []string{"A", "AAAA"}
	}
	return ips, leave
}

// addressesSeen are the ones found from outside, looked for if need be.
func (s *Server) addressesSeen(ctx context.Context) [2]netip.Addr {
	s.dns.mu.Lock()
	found := s.dns.found
	s.dns.mu.Unlock()
	if !found[four].IsValid() && !found[six].IsValid() {
		for _, ip := range s.askPublicIPs(ctx) {
			found[kindOf(ip)] = ip
		}
	}
	return found
}

// addressesNow are the ones in use, looked for if that has not happened yet.
func (s *Server) addressesNow(ctx context.Context) []netip.Addr {
	s.dns.mu.Lock()
	ips := s.dns.ips
	s.dns.mu.Unlock()
	if len(ips) > 0 {
		return ips
	}
	set, err := s.store.GetAddresses(ctx)
	if err != nil {
		return nil
	}
	ips, _ = inUse(set, s.addressesSeen(ctx), [2]bool{})
	return ips
}

// checkAddresses asks each address in use whether it leads here.
func (s *Server) checkAddresses(ctx context.Context, ips []netip.Addr, hosts []hostInUse) [2]dns.State {
	name := ""
	for _, h := range hosts {
		if !h.SSH && len(s.heldOf([]string{h.Host})) == 0 {
			name = h.Host
			break
		}
	}
	type answer struct {
		kind  int
		state dns.State
	}
	ch := make(chan answer, len(ips))
	for _, ip := range ips {
		go func() { ch <- answer{kindOf(ip), s.dns.leadsHere(ctx, ip, name)} }()
	}
	var out [2]dns.State
	for range ips {
		a := <-ch
		out[a.kind] = a.state
	}
	return out
}

type addressView struct {
	store.AddressSetting
	Found string    `json:"found"`
	Check dns.State `json:"check"`
}

type addressesView struct {
	IPv4 addressView `json:"ipv4"`
	IPv6 addressView `json:"ipv6"`
}

func (s *Server) knownAddresses(ctx context.Context) (addressesView, error) {
	set, err := s.store.GetAddresses(ctx)
	if err != nil {
		return addressesView{}, err
	}
	s.dns.mu.Lock()
	defer s.dns.mu.Unlock()
	view := func(i int, f store.AddressSetting) addressView {
		v := addressView{AddressSetting: f}
		if ip := s.dns.found[i]; ip.IsValid() {
			v.Found = ip.String()
		}
		v.Check = dns.State{State: dns.Unconfirmed}
		kind := [2]string{"IPv4", "IPv6"}[i]
		switch {
		case f.Mode == store.AddressOff:
			v.Check.Detail = "Not in use."
		case s.dns.at.IsZero() || s.dns.checkedFor[i] != f:
			v.Check.Detail = "Aegis has not looked yet."
		case s.dns.families[i].check.State != "":
			v.Check = s.dns.families[i].check
		default:
			v.Check.Detail = "This server is not seen with an " + kind + " address."
		}
		return v
	}
	return addressesView{view(four, set.IPv4), view(six, set.IPv6)}, nil
}

func (s *Server) handleAddressesGet(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	if err := s.lookIfOld(ctx, r.URL.Query().Get("check")); err != nil {
		s.writeFailure(w, err)
		return
	}
	s.writeAddresses(w, ctx)
}

func (s *Server) writeAddresses(w http.ResponseWriter, ctx context.Context) {
	view, err := s.knownAddresses(ctx)
	if err != nil {
		s.writeFailure(w, err)
		return
	}
	writeJSON(w, http.StatusOK, view)
}

func (s *Server) handleAddressesPut(w http.ResponseWriter, r *http.Request) {
	var body struct {
		IPv4 *store.AddressSetting `json:"ipv4"`
		IPv6 *store.AddressSetting `json:"ipv6"`
	}
	if err := decodeJSON(r, &body, 4*1024); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	for i, f := range []*store.AddressSetting{body.IPv4, body.IPv6} {
		if f == nil {
			continue
		}
		if !slices.Contains([]string{store.AddressAuto, store.AddressSet, store.AddressOff}, f.Mode) {
			writeErr(w, http.StatusBadRequest, "mode must be auto, set or off")
			return
		}
		if f.Mode != store.AddressSet {
			f.Address = ""
			continue
		}
		ip, err := dns.ParseAddress(strings.TrimSpace(f.Address), i == six)
		if err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		f.Address = ip.String()
	}
	ctx := r.Context()
	seen := s.addressesSeen(ctx)
	var before store.AddressSettings
	if !s.mutate(w, r, func(t *store.Store) error {
		var err error
		before, err = t.GetAddresses(ctx)
		if err != nil {
			return err
		}
		next := before
		if body.IPv4 != nil {
			next.IPv4 = *body.IPv4
		}
		if body.IPv6 != nil {
			next.IPv6 = *body.IPv6
		}
		if next.IPv4.Mode == store.AddressOff && next.IPv6.Mode == store.AddressOff {
			return &apiError{status: http.StatusBadRequest, detail: "One address has to stay in use, or no name would lead here. To make the DNS records yourself, set that at the domain."}
		}
		if next == before {
			return nil
		}
		had, _ := inUse(before, seen, [2]bool{})
		if left, _ := inUse(next, seen, [2]bool{}); len(had) > 0 && len(left) == 0 {
			kind := "IPv6"
			if next.IPv6.Mode == store.AddressOff {
				kind = "IPv4"
			}
			return &apiError{status: http.StatusBadRequest, detail: fmt.Sprintf("Aegis finds no %s address here, so no name would lead to this server.", kind)}
		}
		if err := t.SetAddresses(ctx, next); err != nil {
			return err
		}
		return t.RecordAudit(ctx, actorFrom(r), "addresses.set", "addresses", "addresses",
			diff(field{"ipv4", addressWords(before.IPv4), addressWords(next.IPv4)}, field{"ipv6", addressWords(before.IPv6), addressWords(next.IPv6)}))
	}) {
		return
	}
	s.forgetTyped(before)
	s.lookNow(ctx)
	s.writeAddresses(w, ctx)
}

func addressWords(a store.AddressSetting) string {
	switch a.Mode {
	case store.AddressSet:
		return a.Address
	case store.AddressOff:
		return "off"
	}
	return "automatic"
}

// forgetTyped has an address that somebody had typed not count as one that is
// only missing for a moment: its records go with it. The next look knows
// whether there is another.
func (s *Server) forgetTyped(before store.AddressSettings) {
	s.dns.run.Lock()
	defer s.dns.run.Unlock()
	for i, f := range []store.AddressSetting{before.IPv4, before.IPv6} {
		if f.Mode == store.AddressSet && !s.dns.families[i].last.IsValid() {
			s.dns.families[i].at = time.Now().Add(-addressKept)
		}
	}
}
