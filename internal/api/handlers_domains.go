package api

import (
	"cmp"
	"context"
	"fmt"
	"net/http"
	"net/netip"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/noblephox/aegis/internal/caddy"
	"github.com/noblephox/aegis/internal/dns"
	"github.com/noblephox/aegis/internal/logging"
	"github.com/noblephox/aegis/internal/store"
)

// ---------- Where the names lead ----------

const (
	dnsEvery  = 5 * time.Minute // finds a new public address of this server
	dnsSettle = 500 * time.Millisecond
	dnsFresh  = 20 * time.Second
	dnsOld    = dnsEvery + time.Minute // too old to be shown while a new look runs
	dnsHold   = time.Minute            // the longest that Caddy waits for a new name
	dnsAnswer = 8 * time.Second        // the longest that a page waits for Cloudflare
	dnsRound  = 60 * time.Second       // the longest that a look at everything takes
	dnsWait   = 15 * time.Second       // the longest that a request waits for one
)

// dnsBoard is what is known about the names in use.
type dnsBoard struct {
	run    sync.Mutex // one round at a time
	mu     sync.Mutex
	ips    []netip.Addr
	ip4    netip.Addr // the last IPv4 address, seen at ip4At
	ip4At  time.Time
	states map[string]dns.State
	tokens map[string]dns.Access // of the domains at Cloudflare
	at     time.Time
	behind bool            // a look runs that nobody waits for
	held   map[string]bool // names that Caddy does not have yet
	asked  chan struct{}
	// for tests
	cloudflare string
	publicIPs  func(context.Context) []netip.Addr
}

// hostInUse is a name that Caddy serves for Aegis.
type hostInUse struct {
	Host    string `json:"host"`
	Project string `json:"project"` // "" is the SSO portal
	dns.State
}

func hostsInUse(ctx context.Context, t *store.Store) ([]hostInUse, error) {
	var out []hostInUse
	cfg, err := t.GetSSOConfig(ctx)
	if err != nil {
		return nil, err
	}
	if cfg.State != store.SSOOff {
		out = append(out, hostInUse{Host: cfg.Host})
	}
	projects, err := t.ListProjects(ctx)
	if err != nil {
		return nil, err
	}
	for _, p := range projects {
		if p.Enabled {
			for _, h := range p.Domains {
				out = append(out, hostInUse{Host: h, Project: p.Name})
			}
		}
	}
	return out, nil
}

// dnsSoon has the records follow a change.
func (s *Server) dnsSoon() {
	select {
	case s.dns.asked <- struct{}{}:
	default:
	}
}

// holdNew keeps names that a change adds at Cloudflare from Caddy until they
// are known there (known are those from before the change): it asks for a certificate as soon as it gets a name, and
// after a failure only again a minute later. The caller holds syncMu, and
// calls settle when the change is saved or has failed.
func (s *Server) holdNew(ctx context.Context, t *store.Store, known []hostInUse) (settle func(saved bool), adds bool, err error) {
	domains, err := t.ListDomains(ctx)
	if err != nil {
		return nil, false, err
	}
	next, err := hostsInUse(ctx, t)
	if err != nil {
		return nil, false, err
	}
	b := &s.dns
	added := map[string]string{} // name to domain
	b.mu.Lock()
	defer b.mu.Unlock()
	for _, n := range next {
		d := store.DomainOf(domains, n.Host)
		// The portal's own site is not held: setting it up waits for it anyway.
		if n.Project == "" || d == nil || d.DNS != store.DNSCloudflare || slices.ContainsFunc(known, func(k hostInUse) bool { return k.Host == n.Host }) {
			continue
		}
		added[n.Host] = d.Name
		if b.held == nil {
			b.held = map[string]bool{}
		}
		b.held[n.Host] = true
	}
	return func(saved bool) {
		for host, domain := range added {
			if saved {
				go s.release(host, domain)
			} else {
				s.unhold(host)
			}
		}
	}, len(added) > 0, nil
}

func (s *Server) release(host, domain string) {
	ctx, cancel := context.WithTimeout(context.Background(), dnsHold)
	defer cancel()
	s.dns.mu.Lock()
	ips := s.dns.ips
	s.dns.mu.Unlock()
	if len(ips) == 0 {
		ips = s.askPublicIPs(ctx)
	}
	dns.WaitLive(ctx, domain, host, ips)
	s.unhold(host)
	s.syncSoon()
}

func (s *Server) unhold(host string) {
	s.dns.mu.Lock()
	delete(s.dns.held, host)
	s.dns.mu.Unlock()
}

// heldOf are those of names that Caddy does not have yet.
func (s *Server) heldOf(names []string) []string {
	s.dns.mu.Lock()
	defer s.dns.mu.Unlock()
	out := []string{}
	for _, n := range names {
		if s.dns.held[n] {
			out = append(out, n)
		}
	}
	return out
}

func (s *Server) askPublicIPs(ctx context.Context) []netip.Addr {
	if s.dns.publicIPs != nil {
		return s.dns.publicIPs(ctx)
	}
	return dns.PublicIPs(ctx)
}

// RunDNS keeps the records of domains at Cloudflare right. Without such a
// domain it asks nobody anything.
func (s *Server) RunDNS(ctx context.Context) {
	timer := time.NewTimer(0)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-s.dns.asked:
			timer.Reset(dnsSettle)
		case <-timer.C:
			timer.Reset(dnsEvery)
			domains, err := s.store.ListDomains(ctx)
			if err != nil {
				continue
			}
			for _, d := range domains {
				if d.DNS == store.DNSCloudflare {
					s.refreshDNS(ctx)
					break
				}
			}
		}
	}
}

// lookNow looks at the DNS and waits for it, but not for long: the look goes
// on, and the next request has its result.
func (s *Server) lookNow(ctx context.Context) {
	done := make(chan struct{})
	go func() {
		defer close(done)
		round, cancel := context.WithTimeout(context.WithoutCancel(ctx), dnsRound)
		defer cancel()
		s.refreshDNS(round)
	}()
	select {
	case <-done:
	case <-ctx.Done():
	case <-time.After(dnsWait):
	}
}

// lookBehind has the next request know more, without keeping this one.
func (s *Server) lookBehind(ctx context.Context) {
	b := &s.dns
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.behind {
		return
	}
	b.behind = true
	go func() {
		round, cancel := context.WithTimeout(context.WithoutCancel(ctx), dnsRound)
		defer cancel()
		s.refreshDNS(round)
		b.mu.Lock()
		b.behind = false
		b.mu.Unlock()
	}()
}

func (s *Server) refreshDNS(ctx context.Context) {
	b := &s.dns
	b.run.Lock()
	defer b.run.Unlock()
	domains, err := s.store.ListDomains(ctx)
	if err != nil {
		return
	}
	hosts, err := hostsInUse(ctx, s.store)
	if err != nil {
		return
	}
	mark, err := s.store.InstanceID(ctx)
	if err != nil {
		return
	}
	ips := s.keepIPv4(ctx, s.askPublicIPs(ctx))

	var mu sync.Mutex
	var work sync.WaitGroup
	states, tokens := map[string]dns.State{}, map[string]dns.Access{}
	perDomain := map[string][]string{}
	look := func(host string, atCloudflare bool) {
		work.Go(func() {
			st := dns.Check(ctx, host, ips)
			if atCloudflare && st.State == dns.Missing {
				st.Detail = "" // Aegis makes the record; what is in the way is said with the token
			}
			mu.Lock()
			states[host] = st
			mu.Unlock()
		})
	}
	for _, h := range hosts {
		if d := store.DomainOf(domains, h.Host); d != nil && d.DNS == store.DNSCloudflare {
			perDomain[d.Name] = append(perDomain[d.Name], h.Host)
			continue
		}
		look(h.Host, false)
	}
	for _, d := range domains {
		if d.DNS != store.DNSCloudflare {
			continue
		}
		work.Go(func() {
			cf := dns.Cloudflare{Token: d.Token, Base: b.cloudflare}
			asking, cancel := context.WithTimeout(ctx, dnsAnswer)
			token, _ := dns.CheckToken(asking, cf, d.Name)
			cancel()
			mu.Lock()
			tokens[d.Name] = token
			mu.Unlock()
			if !token.Works() { // the records may still be right: see where the names lead
				for _, h := range perDomain[d.Name] {
					look(h, true)
				}
				return
			}
			found := dns.Sync(ctx, cf, d.ZoneID, d.Name, mark, perDomain[d.Name], ips)
			if token.State == dns.TokenPending { // nobody asks Cloudflare yet
				for _, h := range perDomain[d.Name] {
					look(h, true)
				}
				return
			}
			mu.Lock()
			defer mu.Unlock()
			for h, st := range found {
				states[h] = st
			}
		})
	}
	work.Wait()
	if ctx.Err() != nil {
		return
	}
	for _, h := range hosts { // looked up, whatever came of it
		if _, ok := states[h.Host]; !ok {
			states[h.Host] = dns.State{State: dns.Unknown}
		}
	}
	b.mu.Lock()
	for h, st := range states {
		if st.State == dns.Failed && b.states[h] != st {
			s.logger.Write(logging.Event{Level: "warn", Component: "dns", Event: "dns.failed", Host: h, Detail: st.Detail})
		}
	}
	for name, token := range tokens {
		if token.State != dns.TokenOK && b.tokens[name].State != token.State {
			s.logger.Write(logging.Event{Level: "warn", Component: "dns", Event: "dns.token", Host: name, Detail: token.Detail})
		}
	}
	b.ips, b.states, b.tokens, b.at = ips, states, tokens, time.Now()
	b.mu.Unlock()
}

// keepIPv4 goes on with the last IPv4 address for a while when only the IPv6
// one is found: otherwise one bad moment would turn every A record into an
// AAAA, and shut out all visitors without IPv6. Held by b.run.
func (s *Server) keepIPv4(ctx context.Context, ips []netip.Addr) []netip.Addr {
	b := &s.dns
	if !b.ip4.IsValid() && len(ips) > 0 && !ips[0].Is4() { // IPv4 may only be late after a reboot
		if last, _, err := s.store.GetSetting(ctx, store.SettingPublicIPv4); err == nil && last != "" {
			b.ip4, _ = netip.ParseAddr(last)
			b.ip4At = time.Now()
		}
	}
	switch {
	case len(ips) == 0:
	case ips[0].Is4():
		if b.ip4 != ips[0] {
			_ = s.store.SetSetting(ctx, store.SettingPublicIPv4, ips[0].String())
		}
		b.ip4, b.ip4At = ips[0], time.Now()
	case b.ip4.IsValid() && time.Since(b.ip4At) < ip4Kept:
		return append([]netip.Addr{b.ip4}, ips...)
	case b.ip4.IsValid(): // gone for good
		b.ip4 = netip.Addr{}
		_ = s.store.SetSetting(ctx, store.SettingPublicIPv4, "")
	}
	return ips
}

const ip4Kept = 20 * time.Minute

// ---------- API ----------

type domainView struct {
	store.Domain
	Token *dns.Access `json:"cloudflare,omitempty"`
	Hosts []hostInUse `json:"hosts"`
}

type domainsAnswer struct {
	Domains    []domainView `json:"domains"`
	OtherHosts []hostInUse  `json:"other_hosts"`
	ServerIPs  []string     `json:"server_ips"`
}

func (s *Server) handleDomainsList(w http.ResponseWriter, r *http.Request) {
	answer, err := s.knownDomains(r.Context(), r.URL.Query().Get("check"))
	if err != nil {
		s.writeFailure(w, err)
		return
	}
	writeJSON(w, http.StatusOK, answer)
}

// recordView is a DNS record as Cloudflare has it.
type recordView struct {
	Type     string `json:"type"`
	Name     string `json:"name"`
	Content  string `json:"content"`
	Priority *int   `json:"priority,omitempty"`
	Proxied  bool   `json:"proxied"`
	TTL      int    `json:"ttl"` // 1: Cloudflare chooses
	Comment  string `json:"comment,omitempty"`
	ByAegis  bool   `json:"by_aegis"` // made, and one day removed, by this server
}

// handleDomainGet is one domain with every DNS record that Cloudflare has for
// it, read now.
func (s *Server) handleDomainGet(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	name := caddy.NormalizeDomain(r.PathValue("name"))
	known, err := s.knownDomains(ctx, r.URL.Query().Get("check"))
	if err != nil {
		s.writeFailure(w, err)
		return
	}
	i := slices.IndexFunc(known.Domains, func(d domainView) bool { return d.Name == name })
	if i < 0 {
		writeErr(w, http.StatusNotFound, fmt.Sprintf("Domain %s not found.", name))
		return
	}
	d := known.Domains[i]
	records, problem := []recordView{}, ""
	if d.DNS == store.DNSCloudflare && (d.Token == nil || d.Token.Works()) {
		mark, err := s.store.InstanceID(ctx)
		if err != nil {
			s.writeFailure(w, err)
			return
		}
		asking, cancel := context.WithTimeout(ctx, dnsAnswer)
		defer cancel()
		all, err := dns.Cloudflare{Token: d.Domain.Token, Base: s.dns.cloudflare}.AllRecords(asking, d.ZoneID, nil)
		if err != nil {
			problem = err.Error()
		}
		for _, rec := range all {
			if !store.Under(rec.Name, d.Name) {
				continue
			}
			v := recordView{Type: rec.Type, Name: rec.Name, Content: rec.Content, Priority: rec.Priority, Proxied: rec.Proxied, TTL: rec.TTL, Comment: rec.Comment}
			if v.ByAegis = dns.MadeBy(rec, mark); v.ByAegis {
				v.Comment = ""
			}
			records = append(records, v)
		}
		slices.SortStableFunc(records, func(a, b recordView) int {
			return cmp.Or(strings.Compare(a.Name, b.Name), strings.Compare(a.Type, b.Type))
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"domain": d, "records": records, "records_error": problem, "server_ips": known.ServerIPs})
}

// knownDomains answers from what is known, after a look when that is old.
// check "1" always looks first, "0" never.
func (s *Server) knownDomains(ctx context.Context, check string) (*domainsAnswer, error) {
	s.dns.mu.Lock()
	age := time.Since(s.dns.at)
	known := s.dns.states
	s.dns.mu.Unlock()
	if check != "0" {
		inUse, err := hostsInUse(ctx, s.store)
		if err != nil {
			return nil, err
		}
		// A name that was just added is looked up at once.
		added := slices.ContainsFunc(inUse, func(h hostInUse) bool { _, ok := known[h.Host]; return !ok })
		if check == "1" || added || age > dnsOld {
			s.lookNow(ctx)
		} else if age > dnsFresh {
			s.lookBehind(ctx)
		}
	}
	domains, err := s.store.ListDomains(ctx)
	if err != nil {
		return nil, err
	}
	hosts, err := hostsInUse(ctx, s.store)
	if err != nil {
		return nil, err
	}
	projects, err := s.store.ListProjects(ctx)
	if err != nil {
		return nil, err
	}
	for _, p := range projects {
		if !p.Enabled {
			for _, h := range p.Domains {
				hosts = append(hosts, hostInUse{Host: h, Project: p.Name, State: dns.State{State: dns.Off}})
			}
		}
	}
	s.dns.mu.Lock()
	ips, states, tokens := s.dns.ips, s.dns.states, s.dns.tokens
	s.dns.mu.Unlock()
	views := make([]domainView, len(domains))
	for i, d := range domains {
		views[i] = domainView{Domain: d, Hosts: []hostInUse{}}
		if token, ok := tokens[d.Name]; ok && d.DNS == store.DNSCloudflare {
			views[i].Token = &token
		}
	}
	others := []hostInUse{}
	for _, h := range hosts {
		if h.State.State != dns.Off {
			h.State = states[h.Host]
		}
		if h.State.State == "" {
			h.State.State = dns.Unknown
		}
		if h.State.State != dns.Wrong && h.State.State != dns.Failed && len(s.heldOf([]string{h.Host})) > 0 {
			h.State = dns.State{State: dns.New, Detail: "Its record is new. Caddy serves it as soon as Cloudflare's name servers know it, within a minute."}
		}
		placed := false
		for i := range views {
			if store.Under(h.Host, views[i].Name) {
				views[i].Hosts, placed = append(views[i].Hosts, h), true
			}
		}
		if !placed {
			others = append(others, h)
		}
	}
	addresses := []string{}
	for _, ip := range ips {
		addresses = append(addresses, ip.String())
	}
	return &domainsAnswer{views, others, addresses}, nil
}

func (s *Server) handleDomainPut(w http.ResponseWriter, r *http.Request) {
	var body struct {
		DNS   string  `json:"dns"`
		Token *string `json:"token"` // left out: the one that is there
		New   bool    `json:"new"`   // refused when the domain is here already
	}
	if err := decodeJSON(r, &body, 8*1024); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	name, err := caddy.ValidateDomain(r.PathValue("name"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if body.DNS == "" {
		body.DNS = store.DNSManual
	}
	ctx := r.Context()
	domains, err := s.store.ListDomains(ctx)
	if err != nil {
		s.writeFailure(w, err)
		return
	}
	next, known := store.Domain{Name: name, DNS: body.DNS}, false
	for _, d := range domains {
		if d.Name == name {
			if body.New {
				writeErr(w, http.StatusConflict, fmt.Sprintf("%s is here already. Change its DNS instead.", name))
				return
			}
			known = true
			if body.Token == nil {
				next.Token = d.Token
			}
		} else if store.Under(name, d.Name) {
			writeErr(w, http.StatusConflict, fmt.Sprintf("%s already belongs to the domain %s. Projects can use it as it is.", name, d.Name))
			return
		} else if store.Under(d.Name, name) {
			writeErr(w, http.StatusConflict, fmt.Sprintf("%s contains %s, which is a domain here already. The two would share sign-in cookies.", name, d.Name))
			return
		}
	}
	switch body.DNS {
	case store.DNSManual:
		next.Token = ""
	case store.DNSCloudflare:
		if body.Token != nil {
			next.Token = strings.TrimSpace(*body.Token)
		}
		if next.Token == "" || strings.ContainsAny(next.Token, " \t\r\n") {
			writeErr(w, http.StatusBadRequest, "Cloudflare needs an API token with the permission Zone / DNS / Edit for this domain.")
			return
		}
		asking, cancel := context.WithTimeout(ctx, dnsAnswer)
		defer cancel()
		access, zone := dns.CheckToken(asking, dns.Cloudflare{Token: next.Token, Base: s.dns.cloudflare}, name)
		if !access.Works() || access.State == dns.TokenReadOnly {
			writeErr(w, http.StatusBadRequest, access.Detail)
			return
		}
		next.ZoneID = zone.ID
	default:
		writeErr(w, http.StatusBadRequest, "dns must be manual or cloudflare")
		return
	}
	if !s.mutate(w, r, func(t *store.Store) error {
		// Again: another one may have come while Cloudflare was asked.
		now, err := t.ListDomains(ctx)
		if err != nil {
			return err
		}
		for _, d := range now {
			if d.Name != name && (store.Under(name, d.Name) || store.Under(d.Name, name)) {
				return &apiError{status: http.StatusConflict, detail: fmt.Sprintf("%s was added meanwhile, and shares names with %s.", d.Name, name)}
			}
		}
		if err := t.SaveDomain(ctx, next); err != nil {
			return err
		}
		action := "domain.add"
		if known {
			action = "domain.update"
		}
		return t.RecordAudit(ctx, actorFrom(r), action, "domain", name, map[string]any{"dns": next.DNS})
	}) {
		return
	}
	s.lookNow(ctx)
	s.handleDomainsList(w, r)
}

func (s *Server) handleDomainDelete(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	name := caddy.NormalizeDomain(r.PathValue("name"))
	var gone store.Domain
	if !s.lockSync(w) { // no project may move to it meanwhile
		return
	}
	done := s.mutate(w, r, func(t *store.Store) error {
		domains, err := t.ListDomains(ctx)
		if err != nil {
			return err
		}
		for _, d := range domains {
			if d.Name == name {
				gone = d
			}
		}
		if gone.Name == "" {
			return &apiError{status: http.StatusNotFound, detail: fmt.Sprintf("Domain %s not found.", name)}
		}
		if gone.Primary {
			return &apiError{status: http.StatusConflict, detail: fmt.Sprintf("%s is the primary domain, which always stays.", name)}
		}
		projects, err := t.ListProjects(ctx)
		if err != nil {
			return err
		}
		var used []string
		for _, p := range projects {
			for _, h := range p.Domains {
				if store.Under(h, name) {
					used = append(used, h+" ("+p.Name+")")
				}
			}
		}
		if len(used) > 0 {
			return &apiError{status: http.StatusConflict, detail: fmt.Sprintf("Projects still use %s: %s. Take these off the projects first.", name, strings.Join(used, ", "))}
		}
		if err := t.DeleteDomain(ctx, name); err != nil {
			return err
		}
		return t.RecordAudit(ctx, actorFrom(r), "domain.remove", "domain", name, nil)
	})
	s.syncMu.Unlock()
	if !done {
		return
	}
	// Records of projects that left it just now may still be there.
	if gone.DNS == store.DNSCloudflare {
		mark, err := s.store.InstanceID(ctx)
		if err == nil {
			asking, cancel := context.WithTimeout(ctx, dnsAnswer)
			defer cancel()
			err = dns.Clear(asking, dns.Cloudflare{Token: gone.Token, Base: s.dns.cloudflare}, gone.ZoneID, gone.Name, mark)
		}
		if err != nil {
			s.logger.Write(logging.Event{Level: "warn", Component: "dns", Event: "dns.failed", Host: name, Detail: err.Error()})
			writeJSON(w, http.StatusOK, map[string]string{"warning": "The DNS records that Aegis made may still be at Cloudflare. Delete them there."})
			return
		}
	}
	w.WriteHeader(http.StatusNoContent)
}

// ---------- Domains of a project ----------

const maxDomains = 50

// mergeDomains puts the domains a request names in place of the present ones.
// The single domain of an older client stands for the first one it was shown.
func mergeDomains(now []string, body projectPayload) ([]string, error) {
	next := now
	if body.Domains.named {
		next = body.Domains.items
	} else if body.Domain != nil {
		shown, one := "", caddy.NormalizeDomain(*body.Domain)
		if len(now) > 0 {
			shown = now[0]
		}
		if one != shown {
			next = nil
			if len(now) > 0 {
				next = slices.Clone(now[1:])
			}
			if one != "" {
				next = append(next, one)
			}
		}
	}
	out := []string{}
	for _, raw := range next {
		d, err := caddy.ValidateDomain(raw)
		if err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	slices.Sort(out)
	if out = slices.Compact(out); len(out) > maxDomains {
		return nil, fmt.Errorf("a project can have up to %d domains", maxDomains)
	}
	return out, nil
}
