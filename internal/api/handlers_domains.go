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
	"github.com/noblephox/aegis/internal/certs"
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
	ips    []netip.Addr // in use
	states map[string]dns.State
	tokens map[string]dns.Access // of the domains at Cloudflare
	at     time.Time
	behind bool            // a look runs that nobody waits for
	held   map[string]bool // names that Caddy does not have yet
	asked  chan struct{}

	families   [2]family               // IPv4 and IPv6; last and at are held by run, check by mu
	found      [2]netip.Addr           // seen from outside
	checkedFor [2]store.AddressSetting // what check in families was made for

	leadsHere func(ctx context.Context, ip netip.Addr, name string) dns.State
	answers   func(ctx context.Context, ip netip.Addr) bool
	// for tests
	cloudflare string
	publicIPs  func(context.Context) []netip.Addr
}

// hostInUse is a name that leads here: Caddy serves it, or it is the jump host.
type hostInUse struct {
	Host    string `json:"host"`
	Project string `json:"project"`       // "" is the SSO portal, or the jump host
	SSH     bool   `json:"ssh,omitempty"` // the jump host for SSH; it has no site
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
	jump, err := sshInUse(ctx, t)
	if err != nil {
		return nil, err
	}
	// It may share its name with a site: their ports differ.
	if jump != nil && !slices.ContainsFunc(out, func(h hostInUse) bool { return h.Host == jump.Host }) {
		out = append(out, hostInUse{Host: jump.Host, SSH: true})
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
// calls settle when the change is saved or has failed. A name that nobody
// makes a record for, or that has a certificate, need not wait.
func (s *Server) holdNew(ctx context.Context, t *store.Store, known []hostInUse) (settle func(saved bool), adds bool, err error) {
	domains, err := t.ListDomains(ctx)
	if err != nil {
		return nil, false, err
	}
	next, err := hostsInUse(ctx, t)
	if err != nil {
		return nil, false, err
	}
	have := caddy.RenderParams{Certificates: s.certificatesInUse(domains)}
	b := &s.dns
	added := map[string]string{} // name to domain
	b.mu.Lock()
	defer b.mu.Unlock()
	for _, n := range next {
		d := store.DomainOf(domains, n.Host)
		// The portal's own site is not held: setting it up waits for it anyway.
		if n.Project == "" || d == nil || d.DNS != store.DNSCloudflare || !d.AutoDNS || have.Covers(n.Host) || slices.ContainsFunc(known, func(k hostInUse) bool { return k.Host == n.Host }) {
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
	dns.WaitLive(ctx, domain, host, s.addressesNow(ctx))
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
	set, err := s.store.GetAddresses(ctx)
	if err != nil {
		return
	}
	found, sure := s.keepAddresses(ctx, s.askPublicIPs(ctx))
	usable, silent := found, false
	if set.IPv6.Mode == store.AddressAuto && found[six].IsValid() && !b.answers(ctx, found[six]) {
		// Nobody has asked for this address, so it has to work first. Records that
		// are there stay: Caddy may only be down.
		if first, _ := inUse(set, found, sure); len(first) > 1 {
			usable[six], sure[six], silent = netip.Addr{}, false, true
		}
	}
	ips, leave := inUse(set, usable, sure)
	ours, _ := inUse(set, found, sure) // names may lead to all of these

	var mu sync.Mutex
	var work sync.WaitGroup
	states, tokens := map[string]dns.State{}, map[string]dns.Access{}
	var checks [2]dns.State
	work.Go(func() { checks = s.checkAddresses(ctx, ips, hosts) })
	perDomain := map[string][]string{}
	look := func(host string, byAegis bool) {
		work.Go(func() {
			st := dns.Check(ctx, host, ours)
			if byAegis && st.State == dns.Missing {
				st.Detail = "" // Aegis makes the record; what is in the way is said with the token
			}
			mu.Lock()
			states[host] = st
			mu.Unlock()
		})
	}
	for _, h := range hosts {
		if d := store.DomainOf(domains, h.Host); d != nil && d.DNS == store.DNSCloudflare {
			if d.AutoDNS {
				perDomain[d.Name] = append(perDomain[d.Name], h.Host)
				continue
			}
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
			if !d.AutoDNS { // what Aegis made there stays; it is looked at above
				return
			}
			if !token.Works() { // the records may still be right: see where the names lead
				for _, h := range perDomain[d.Name] {
					look(h, true)
				}
				return
			}
			synced := dns.Sync(ctx, cf, d.ZoneID, d.Name, mark, perDomain[d.Name], ips, leave)
			if token.State == dns.TokenPending { // nobody asks Cloudflare yet
				for _, h := range perDomain[d.Name] {
					look(h, true)
				}
				return
			}
			mu.Lock()
			defer mu.Unlock()
			for h, st := range synced {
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
	b.found, b.checkedFor = found, [2]store.AddressSetting{set.IPv4, set.IPv6}
	for i := range checks {
		b.families[i].check = checks[i]
	}
	if silent {
		b.families[six].check = dns.State{State: dns.Unconfirmed, Detail: "Nothing answers here on port 443, so Aegis makes no AAAA records yet. Does Caddy listen on IPv6?"}
	}
	b.mu.Unlock()
}

// ---------- API ----------

type domainView struct {
	store.Domain
	Token       *dns.Access      `json:"cloudflare,omitempty"`
	Certificate *certificateView `json:"certificate"`
	Hosts       []hostInUse      `json:"hosts"`
}

type domainsAnswer struct {
	Domains    []domainView  `json:"domains"`
	OtherHosts []hostInUse   `json:"other_hosts"`
	ServerIPs  []string      `json:"server_ips"`
	Addresses  addressesView `json:"addresses"`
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
	writeJSON(w, http.StatusOK, map[string]any{"domain": d, "records": records, "records_error": problem, "server_ips": known.ServerIPs, "addresses": known.Addresses})
}

// lookIfOld looks at the DNS when what is known about it is old. check "1"
// always looks first, "0" never.
func (s *Server) lookIfOld(ctx context.Context, check string) error {
	if check == "0" {
		return nil
	}
	s.dns.mu.Lock()
	age := time.Since(s.dns.at)
	known := s.dns.states
	s.dns.mu.Unlock()
	hosts, err := hostsInUse(ctx, s.store)
	if err != nil {
		return err
	}
	// A name that was just added is looked up at once.
	added := slices.ContainsFunc(hosts, func(h hostInUse) bool { _, ok := known[h.Host]; return !ok })
	if check == "1" || added || age > dnsOld {
		s.lookNow(ctx)
	} else if age > dnsFresh {
		s.lookBehind(ctx)
	}
	return nil
}

// knownDomains answers from what is known, after lookIfOld.
func (s *Server) knownDomains(ctx context.Context, check string) (*domainsAnswer, error) {
	if err := s.lookIfOld(ctx, check); err != nil {
		return nil, err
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
	tries, active := s.certs.files.Tries(), []hostInUse{}
	for _, h := range hosts {
		if h.State.State != dns.Off && !h.SSH {
			active = append(active, h)
		}
	}
	for i, d := range domains {
		views[i] = domainView{Domain: d, Certificate: s.certificateView(d, active, tries), Hosts: []hostInUse{}}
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
	here, err := s.knownAddresses(ctx)
	if err != nil {
		return nil, err
	}
	return &domainsAnswer{views, others, addresses, here}, nil
}

func (s *Server) handleDomainPut(w http.ResponseWriter, r *http.Request) {
	var body struct {
		DNS   string  `json:"dns"`
		Token *string `json:"token"` // left out: the one that is there
		New   *bool   `json:"new"`   // true: refused when the domain is here already; false: when it is not
		// Left out: unchanged.
		AutoDNS      *bool   `json:"auto_dns"`
		Certificates *string `json:"certificates"`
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
	ctx := r.Context()
	domains, err := s.store.ListDomains(ctx)
	if err != nil {
		s.writeFailure(w, err)
		return
	}
	next, before, known := store.Domain{Name: name, DNS: body.DNS, AutoDNS: true}, store.Domain{}, false
	for _, d := range domains {
		if d.Name == name {
			if body.New != nil && *body.New {
				writeErr(w, http.StatusConflict, fmt.Sprintf("%s is here already. Change its DNS instead.", name))
				return
			}
			before, known = d, true
			next.AutoDNS, next.Certificates = d.AutoDNS, d.Certificates
			if body.Token == nil {
				next.Token = d.Token
			}
			if next.DNS == "" {
				next.DNS = d.DNS
			}
		} else if store.Under(name, d.Name) {
			writeErr(w, http.StatusConflict, fmt.Sprintf("%s already belongs to the domain %s. Projects can use it as it is.", name, d.Name))
			return
		} else if store.Under(d.Name, name) {
			writeErr(w, http.StatusConflict, fmt.Sprintf("%s contains %s, which is a domain here already. The two would share sign-in cookies.", name, d.Name))
			return
		}
	}
	gone := &apiError{status: http.StatusNotFound, detail: fmt.Sprintf("The domain %s is not here any more.", name)}
	changes := body.New != nil && !*body.New
	if changes && !known {
		s.writeFailure(w, gone)
		return
	}
	if next.DNS == "" {
		next.DNS = store.DNSManual
	}
	if body.AutoDNS != nil {
		next.AutoDNS = *body.AutoDNS
	}
	if body.Certificates != nil {
		next.Certificates = *body.Certificates
		if next.Certificates != store.CertificatesPort80 && next.Certificates != store.CertificatesCloudflare {
			writeErr(w, http.StatusBadRequest, "certificates must be port80 or cloudflare")
			return
		}
	}
	switch next.DNS {
	case store.DNSManual:
		if body.Certificates != nil && next.Certificates == store.CertificatesCloudflare {
			writeErr(w, http.StatusBadRequest, "Certificates through Cloudflare need a domain at Cloudflare, with an API token.")
			return
		}
		next.Token = ""
	case store.DNSCloudflare:
		if body.Token != nil {
			next.Token = strings.TrimSpace(*body.Token)
		}
		if next.Token == "" || strings.ContainsAny(next.Token, " \t\r\n") {
			writeErr(w, http.StatusBadRequest, "Cloudflare needs an API token with the permission Zone / DNS / Edit for this domain.")
			return
		}
		// Handing the records over to a person has to work with a token that
		// does not, too.
		if next.Token == before.Token && before.ZoneID != "" && !next.AutoDNS && next.Certificates != store.CertificatesCloudflare {
			next.ZoneID = before.ZoneID
			break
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
	save, unlock := s.mutate, func() {}
	if fromCloudflare(before) != fromCloudflare(next) { // Caddy has to change its files
		if !s.lockSync(w) {
			return
		}
		save, unlock = s.change, s.syncMu.Unlock
	}
	saved := save(w, r, func(t *store.Store) error {
		// Again: another one may have come while Cloudflare was asked.
		now, err := t.ListDomains(ctx)
		if err != nil {
			return err
		}
		if (changes || known) && !slices.ContainsFunc(now, func(d store.Domain) bool { return d.Name == name }) {
			return gone
		}
		for _, d := range now {
			if d.Name != name && (store.Under(name, d.Name) || store.Under(d.Name, name)) {
				return &apiError{status: http.StatusConflict, detail: fmt.Sprintf("%s was added meanwhile, and shares names with %s.", d.Name, name)}
			}
			if d.Name == name && !known && body.New != nil {
				return &apiError{status: http.StatusConflict, detail: fmt.Sprintf("%s was added meanwhile.", name)}
			}
			if d.Name == name && known && d != before {
				return &apiError{status: http.StatusConflict, detail: "Somebody else changed this domain meanwhile. Nothing was saved. Look at it as it is now, then try again."}
			}
		}
		if err := t.SaveDomain(ctx, next); err != nil {
			return err
		}
		action, details := "domain.add", map[string]any{"dns": next.DNS}
		if known {
			action = "domain.update"
		}
		if next.DNS == store.DNSCloudflare {
			details["auto_dns"], details["certificates"] = next.AutoDNS, cmp.Or(next.Certificates, store.CertificatesPort80)
		}
		return t.RecordAudit(ctx, actorFrom(r), action, "domain", name, details)
	})
	unlock()
	if !saved {
		return
	}
	if fromCloudflare(next) {
		if !fromCloudflare(before) || next.Token != before.Token { // what was in the way may be gone
			_ = s.certs.files.Note(name, (*certs.Tries).Forget)
		}
		s.certsSoon()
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
		if jump, err := sshInUse(ctx, t); err != nil {
			return err
		} else if jump != nil && store.Under(jump.Host, name) {
			return &apiError{status: http.StatusConflict, detail: fmt.Sprintf("SSH to other servers still uses %s. Give it another name first: sudo aegis modules install tunnel --ssh-host <name>", jump.Host)}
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
			cf := dns.Cloudflare{Token: gone.Token, Base: s.dns.cloudflare}
			if gone.AutoDNS {
				err = dns.Clear(asking, cf, gone.ZoneID, gone.Name, mark)
			} else { // its records are the owner's business, but not the proofs
				err = cf.ClearProofs(asking, gone.ZoneID, gone.Name, mark)
			}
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
