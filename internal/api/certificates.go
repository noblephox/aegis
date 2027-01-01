package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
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

// ---------- Certificates that Aegis gets itself ----------

const (
	certsEvery  = 10 * time.Minute
	certsSettle = 2 * time.Second // several new names share one certificate
	certsAsk    = 6 * time.Minute // the longest that asking for one takes
	certsLive   = 2 * time.Minute // the longest wait for a record to be seen
	certsClean  = 15 * time.Second
	certsNames  = 100 // Let's Encrypt puts no more into one
)

// certBoard is what is known about the certificates of domains that have
// store.CertificatesCloudflare.
type certBoard struct {
	files *certs.Files
	asked chan struct{}
	load  sync.Once
	mu    sync.Mutex
	have  map[string]certs.Certificate // the newest one that Caddy took, by domain
	busy  string                       // the domain that is asked for right now
	swept map[string]bool              // domains without proofs left by an earlier run
	// for tests
	issue func(ctx context.Context, names []string, publish func(context.Context, map[string][]string) error) (certPEM, keyPEM []byte, err error)
}

func newCertBoard(dataDir string) certBoard {
	files := certs.NewFiles(dataDir)
	_ = files.Share() // if not, Caddy says what it cannot read
	return certBoard{files: files, asked: make(chan struct{}, 1), swept: map[string]bool{}, issue: files.Issue}
}

// certsSoon has RunCertificates look at once.
func (s *Server) certsSoon() {
	select {
	case s.certs.asked <- struct{}{}:
	default:
	}
}

// certificateOf is the one that Caddy has, or can have, for a domain.
func (s *Server) certificateOf(domain string) (certs.Certificate, bool) {
	b := &s.certs
	b.load.Do(func() {
		b.mu.Lock()
		defer b.mu.Unlock()
		tries := b.files.Tries()
		b.have = map[string]certs.Certificate{}
		for _, c := range b.files.List() {
			if _, newer := b.have[c.Domain]; !newer && c.ID() != tries[c.Domain].Untried {
				b.have[c.Domain] = c
			}
		}
	})
	b.mu.Lock()
	defer b.mu.Unlock()
	c, ok := b.have[domain]
	return c, ok && c.Usable(time.Now())
}

func (s *Server) setCertificate(domain string, c *certs.Certificate) {
	s.certs.mu.Lock()
	defer s.certs.mu.Unlock()
	if c == nil {
		delete(s.certs.have, domain)
	} else {
		s.certs.have[domain] = *c
	}
}

func fromCloudflare(d store.Domain) bool {
	return d.DNS == store.DNSCloudflare && d.Certificates == store.CertificatesCloudflare
}

// certificatesInUse are those that Caddy's files name.
func (s *Server) certificatesInUse(domains []store.Domain) []certs.Certificate {
	var out []certs.Certificate
	for _, d := range domains {
		if fromCloudflare(d) {
			if c, ok := s.certificateOf(d.Name); ok {
				out = append(out, c)
			}
		}
	}
	return out
}

// namesFor are the names that the certificate of a domain should have: the
// wildcard does not cover those with two or more labels in front.
func namesFor(domain string, hosts []hostInUse) []string {
	names := []string{domain, "*." + domain}
	var deeper []string
	for _, h := range hosts {
		if rest, ok := strings.CutSuffix(h.Host, "."+domain); ok && strings.Contains(rest, ".") {
			deeper = append(deeper, h.Host)
		}
	}
	slices.Sort(deeper)
	names = append(names, slices.Compact(deeper)...)
	return names[:min(len(names), certsNames)] // Caddy gets the others itself
}

func coversAll(c certs.Certificate, names []string) bool {
	return !slices.ContainsFunc(names, func(n string) bool { return !slices.Contains(c.Names, n) })
}

// RunCertificates gets and renews the certificates.
func (s *Server) RunCertificates(ctx context.Context) {
	timer := time.NewTimer(0)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-s.certs.asked:
			timer.Reset(certsSettle)
		case <-timer.C:
			next := s.certRound(ctx)
			timer.Reset(min(certsEvery, max(time.Second, time.Until(next))))
		}
	}
}

// certRound does what is due and returns when the next thing is.
func (s *Server) certRound(ctx context.Context) time.Time {
	next := time.Now().Add(certsEvery)
	domains, err := s.store.ListDomains(ctx)
	if err != nil {
		return next
	}
	hosts, err := hostsInUse(ctx, s.store)
	if err != nil {
		return next
	}
	hosts = slices.DeleteFunc(hosts, func(h hostInUse) bool { return h.SSH }) // needs none
	mark, err := s.store.InstanceID(ctx)
	if err != nil {
		return next
	}
	due := func(at time.Time) {
		if at.Before(next) {
			next = at
		}
	}
	for _, d := range domains {
		if d.DNS == store.DNSCloudflare {
			s.sweep(ctx, d, mark)
		}
		if !fromCloudflare(d) || ctx.Err() != nil {
			continue
		}
		names, now := namesFor(d.Name, hosts), time.Now()
		have, usable := s.certificateOf(d.Name)
		if !usable && have.Domain != "" { // run out, or deleted: Caddy has to do without
			s.setCertificate(d.Name, nil)
			s.syncSoon()
		}
		if usable && coversAll(have, names) && now.Before(have.RenewAt()) {
			due(have.RenewAt())
			continue
		}
		tries := s.certs.files.Tries()[d.Name]
		// A name further down can stand in the way of all, as when it has its own
		// name servers: then get one for the domain itself, and try the rest later.
		if base := names[:2]; tries.Failures > 0 && len(names) > 2 && !(usable && coversAll(have, base) && now.Before(have.RenewAt())) {
			names = base
		}
		waiting, isWaiting := s.untried(d.Name, tries, names)
		after := tries.After(names)
		if isWaiting {
			after = tries.Next // Let's Encrypt has done its part
		}
		if now.Before(after) {
			due(after)
			continue
		}
		s.certs.mu.Lock()
		s.certs.busy = d.Name
		s.certs.mu.Unlock()
		if isWaiting {
			err = s.takeCertificate(ctx, waiting)
		} else {
			err = s.getCertificate(ctx, d, names, mark)
		}
		s.certs.mu.Lock()
		s.certs.busy = ""
		s.certs.mu.Unlock()
		if err != nil && ctx.Err() == nil {
			s.logger.Write(logging.Event{Level: "warn", Component: "certs", Event: "cert.failed", Host: d.Name, Detail: err.Error()})
		}
		if got, ok := s.certificateOf(d.Name); ok && err == nil {
			due(got.RenewAt())
		} else {
			due(s.certs.files.Tries()[d.Name].After(names))
		}
	}
	s.pruneCertificates(ctx)
	return next
}

// untried is a certificate that is there, but that Caddy did not take.
func (s *Server) untried(domain string, t certs.Tries, names []string) (certs.Certificate, bool) {
	if t.Untried == "" {
		return certs.Certificate{}, false
	}
	for _, c := range s.certs.files.List() {
		if c.ID() == t.Untried {
			return c, c.Domain == domain && c.Usable(time.Now()) && time.Now().Before(c.RenewAt()) && coversAll(c, names)
		}
	}
	return certs.Certificate{}, false
}

func (s *Server) getCertificate(ctx context.Context, d store.Domain, names []string, mark string) error {
	files := s.certs.files
	if err := files.Note(d.Name, func(t *certs.Tries) { t.Began(time.Now(), true) }); err != nil {
		return err // without a note there would be no end to asking
	}
	cf := dns.Cloudflare{Token: d.Token, Base: s.dns.cloudflare}
	s.certs.mu.Lock()
	delete(s.certs.swept, d.Name) // until the proofs of this try are gone again
	s.certs.mu.Unlock()
	asking, cancel := context.WithTimeout(ctx, certsAsk)
	defer cancel()
	certPEM, keyPEM, err := s.certs.issue(asking, names, func(ctx context.Context, txt map[string][]string) error {
		for name, values := range txt {
			for _, v := range values {
				if err := cf.AddProof(ctx, d.ZoneID, name, v, mark); err != nil {
					return err
				}
			}
		}
		live, cancel := context.WithTimeout(ctx, certsLive)
		defer cancel()
		for name, values := range txt {
			if err := dns.WaitProof(live, d.Name, name, values); err != nil {
				return err
			}
		}
		return nil
	})
	s.sweep(context.WithoutCancel(ctx), d, mark)
	var c certs.Certificate
	if err == nil {
		c, err = files.Save(d.Name, certPEM, keyPEM)
	}
	if err != nil {
		_ = files.Note(d.Name, func(t *certs.Tries) {
			if ctx.Err() != nil { // the daemon stops: nobody has failed
				t.Forget()
				t.Next = time.Now().Add(time.Minute)
				return
			}
			t.Failed(time.Now(), err)
		})
		return err
	}
	if err := files.Note(d.Name, func(t *certs.Tries) {
		t.Issued = append(t.Issued, certs.Issued{At: time.Now(), Names: strings.Join(names, " ")})
		t.Forget()
		t.Untried = c.ID()
	}); err != nil {
		return err
	}
	return s.takeCertificate(context.WithoutCancel(ctx), c)
}

// takeCertificate has Caddy use c. If Caddy refuses, everything goes on as
// before, and c is tried again later.
func (s *Server) takeCertificate(ctx context.Context, c certs.Certificate) error {
	s.syncMu.Lock()
	defer s.syncMu.Unlock()
	before, had := s.certificateOf(c.Domain)
	s.setCertificate(c.Domain, &c)
	want, err := s.want(ctx, s.store)
	if err == nil {
		want.Later = nil // those names were asked for when they came
		var applied *caddy.Applied
		if applied, err = s.syncer.Apply(ctx, want); err == nil {
			applied.Done()
		}
	}
	if s.syncer.State().State == caddy.StateWaiting {
		s.syncSoon()
	}
	if err != nil {
		if s.setCertificate(c.Domain, nil); had {
			s.setCertificate(c.Domain, &before)
		}
		err = fmt.Errorf("The certificate is there, but Caddy does not take it: %s", whyRefused(err))
		_ = s.certs.files.Note(c.Domain, func(t *certs.Tries) {
			t.Began(time.Now(), false)
			t.Failed(time.Now(), err)
		})
		return err
	}
	s.logger.Write(logging.Event{Level: "info", Component: "certs", Event: "cert.new", Host: c.Domain, Detail: "until " + c.NotAfter.UTC().Format("2 Jan 2006")})
	return s.certs.files.Note(c.Domain, func(t *certs.Tries) { t.Forget(); t.Untried = "" })
}

// dropCertificates takes those out of use that Caddy cannot read, as when its
// user has changed. It reports whether there were any: then Caddy may take
// the rest.
func (s *Server) dropCertificates(err error) bool {
	var refused *caddy.RefusedError
	if !errors.As(err, &refused) || !strings.Contains(refused.Msg, s.certs.files.Dir()) {
		return false
	}
	s.certs.mu.Lock()
	var bad []certs.Certificate
	for _, c := range s.certs.have {
		if strings.Contains(refused.Msg, filepath.Base(c.CertPath)) || strings.Contains(refused.Msg, filepath.Base(c.KeyPath)) {
			bad = append(bad, c)
		}
	}
	s.certs.mu.Unlock()
	for _, c := range bad {
		s.setCertificate(c.Domain, nil)
		_ = s.certs.files.Note(c.Domain, func(t *certs.Tries) {
			t.Untried = c.ID()
			t.Began(time.Now(), false)
			t.Failed(time.Now(), fmt.Errorf("Caddy does not take the certificate any more: %s", whyRefused(err)))
		})
	}
	return len(bad) > 0
}

// whyRefused is Caddy's own reason, without the way it got there.
func whyRefused(err error) string {
	var refused *caddy.RefusedError
	if !errors.As(err, &refused) {
		return err.Error()
	}
	var body struct{ Error string }
	msg := refused.Msg
	if json.Unmarshal([]byte(msg), &body) == nil && body.Error != "" {
		msg = body.Error
	}
	if _, why, ok := strings.Cut(msg, "loading certificates: "); ok {
		msg = why
		if strings.Contains(why, "permission denied") {
			msg += " (Caddy has to run with the group caddy)"
		}
	}
	return msg
}

// sweep removes proofs that are left at Cloudflare, once after every start
// and every try, and again until it works.
func (s *Server) sweep(ctx context.Context, d store.Domain, mark string) {
	s.certs.mu.Lock()
	done := s.certs.swept[d.Name]
	s.certs.mu.Unlock()
	if done {
		return
	}
	ctx, cancel := context.WithTimeout(ctx, certsClean)
	defer cancel()
	err := dns.Cloudflare{Token: d.Token, Base: s.dns.cloudflare}.ClearProofs(ctx, d.ZoneID, d.Name, mark)
	s.certs.mu.Lock()
	defer s.certs.mu.Unlock()
	s.certs.swept[d.Name] = err == nil
}

// pruneCertificates deletes the files that neither Caddy nor Aegis needs. The
// newest one of a domain stays as long as it is good, also when the domain
// uses port 80 now: asking anew after changing back would count at Let's
// Encrypt.
func (s *Server) pruneCertificates(ctx context.Context) {
	if !s.syncMu.TryLock() {
		return // next time
	}
	defer s.syncMu.Unlock()
	domains, err := s.store.ListDomains(ctx)
	if err != nil || s.syncer.State().State != caddy.StateInStep {
		return
	}
	keep := map[string]bool{}
	tries := s.certs.files.Tries()
	for _, d := range domains {
		if c, ok := s.certificateOf(d.Name); ok {
			keep[c.ID()] = true
		}
		keep[tries[d.Name].Untried] = true
	}
	s.certs.files.Prune(func(id string) bool { return keep[id] })
}

// ---------- API ----------

const (
	certOK      = "ok"
	certWaiting = "waiting"
	certFailed  = "failed"
)

type certificateView struct {
	State    string     `json:"state"`
	Detail   string     `json:"detail,omitempty"`
	NotAfter *time.Time `json:"not_after"`
}

func (s *Server) certificateView(d store.Domain, hosts []hostInUse, all map[string]certs.Tries) *certificateView {
	if !fromCloudflare(d) {
		return nil
	}
	c, ok := s.certificateOf(d.Name)
	tries, names := all[d.Name], namesFor(d.Name, hosts)
	s.certs.mu.Lock()
	busy := s.certs.busy == d.Name
	s.certs.mu.Unlock()
	now := time.Now()
	after, again := tries.After(names), ""
	if tries.Untried != "" { // Let's Encrypt has done its part
		after = tries.Next
	}
	if busy {
		again = "Aegis asks for it right now."
	} else if after.After(now) {
		again = "Aegis tries again in " + inWords(after.Sub(now)) + "."
	} else {
		again = "Aegis asks for it in a moment."
	}
	v := &certificateView{}
	problem := ""
	if tries.Detail != "" && !busy {
		problem = strings.TrimRight(tries.Detail, ".") + ". "
	}
	if !ok {
		v.State, v.Detail = certWaiting, again+" Until it is there, Caddy gets certificates itself, through port 80."
		if problem != "" {
			v.State, v.Detail = certFailed, problem+again+" Until then Caddy gets certificates itself, through port 80."
		}
		return v
	}
	until := c.NotAfter.UTC()
	v.State, v.NotAfter = certOK, &until
	switch {
	case !now.Before(c.RenewAt()):
		v.Detail = "It is due to be renewed. " + problem + again
		if problem != "" && c.NotAfter.Sub(now) < c.NotAfter.Sub(c.NotBefore)/6 { // half of the time for it is gone
			v.State = certFailed
		}
	case !coversAll(c, names):
		v.Detail = "Some names are not in it yet; Caddy gets certificates for those itself, through port 80. " + problem + again
	}
	return v
}

func inWords(d time.Duration) string {
	unit, n := "minute", int((d+time.Minute-1)/time.Minute)
	switch {
	case d >= 48*time.Hour:
		unit, n = "day", int(d/(24*time.Hour))
	case d >= 2*time.Hour:
		unit, n = "hour", int(d/time.Hour)
	}
	if n != 1 {
		unit += "s"
	}
	return fmt.Sprintf("%d %s", n, unit)
}
