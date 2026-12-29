package dns

import (
	"context"
	"net"
	"net/netip"
	"slices"
	"strings"
	"time"
)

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

// IsLive asks the name servers of the domain themselves, since any other may
// remember an older answer for a while. A stand-in in tests.
var IsLive = func(ctx context.Context, domain, host string, ips []netip.Addr) bool {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	var servers []*net.NS
	for name := domain; strings.Contains(name, ".") && len(servers) == 0; _, name, _ = strings.Cut(name, ".") {
		servers, _ = net.DefaultResolver.LookupNS(ctx, name+".")
	}
	for _, ns := range servers {
		r := net.Resolver{PreferGo: true, Dial: func(ctx context.Context, network, _ string) (net.Conn, error) {
			return (&net.Dialer{Timeout: 2 * time.Second}).DialContext(ctx, network, net.JoinHostPort(ns.Host, "53"))
		}}
		found, err := r.LookupNetIP(ctx, "ip", host+".")
		if err != nil || !slices.ContainsFunc(found, func(a netip.Addr) bool { return slices.Contains(ips, a.Unmap()) }) {
			return false
		}
	}
	return len(servers) > 0
}
