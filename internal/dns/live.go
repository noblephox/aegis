package dns

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"slices"
	"strings"
	"time"
)

// nameServer answers for every domain in a build for trying things out
// ("127.0.0.1:8053", set like cloudflareAPI). Empty: the real ones.
var nameServer = ""

func askOnly(address string) *net.Resolver {
	return &net.Resolver{PreferGo: true, Dial: func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{Timeout: 2 * time.Second}).DialContext(ctx, network, address)
	}}
}

// authorities are the name servers of the domain themselves, since any other
// may remember an older answer for a while.
func authorities(ctx context.Context, domain string) []*net.Resolver {
	if nameServer != "" {
		return []*net.Resolver{askOnly(nameServer)}
	}
	var servers []*net.NS
	for name := domain; strings.Contains(name, ".") && len(servers) == 0; _, name, _ = strings.Cut(name, ".") {
		servers, _ = net.DefaultResolver.LookupNS(ctx, name+".")
	}
	out := make([]*net.Resolver, len(servers))
	for i, ns := range servers {
		out[i] = askOnly(net.JoinHostPort(ns.Host, "53"))
	}
	return out
}

// WaitLive returns once every name server of the domain answers for host with
// one of ips, or ctx ends. At Cloudflare that takes 5 to 30 seconds after the
// record was made. Before that a certificate authority may still be told that
// there is no such name, or be sent to where a wildcard record leads.
func WaitLive(ctx context.Context, domain, host string, ips []netip.Addr) {
	for !IsLive(ctx, domain, host, ips) {
		select {
		case <-ctx.Done():
			return
		case <-time.After(time.Second):
		}
	}
}

// IsLive asks the name servers of the domain. A stand-in in tests.
var IsLive = func(ctx context.Context, domain, host string, ips []netip.Addr) bool {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	servers := authorities(ctx, domain)
	for _, r := range servers {
		found, err := r.LookupNetIP(ctx, "ip", host+".")
		if err != nil || !slices.ContainsFunc(found, func(a netip.Addr) bool { return slices.Contains(ips, a.Unmap()) }) {
			return false
		}
	}
	return len(servers) > 0
}

// WaitProof returns once every name server of the domain has the TXT values
// of name. If ctx ends before that, it fails when they answered and have not
// got them. When none could be asked, as in a network that keeps such
// questions in, nobody knows, and the certificate authority may as well look.
func WaitProof(ctx context.Context, domain, name string, values []string) error {
	answered := false
	for {
		live, ok := ProofLive(ctx, domain, name, values)
		if live {
			return nil
		}
		answered = answered || ok
		select {
		case <-ctx.Done():
			if answered {
				return fmt.Errorf("the name servers of %s do not have the record %s that Aegis made at Cloudflare. Does the domain use Cloudflare's name servers?", domain, name)
			}
			return nil
		case <-time.After(time.Second):
		}
	}
}

// ProofLive asks the name servers of the domain. A stand-in in tests.
var ProofLive = func(ctx context.Context, domain, name string, values []string) (live, answered bool) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	servers := authorities(ctx, domain)
	live = len(servers) > 0
	for _, r := range servers {
		found, err := r.LookupTXT(ctx, name+".")
		var no *net.DNSError
		answered = answered || err == nil || errors.As(err, &no) && no.IsNotFound
		for _, v := range values {
			live = live && slices.Contains(found, v)
		}
	}
	if live && nameServer == "" { // each of them is many machines around the world
		time.Sleep(proofSettle)
	}
	return live, answered
}

const proofSettle = 5 * time.Second
