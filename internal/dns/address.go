package dns

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"time"
)

// What is known about an address of this server.
const (
	Here        = "here"        // it leads to this server
	Other       = "other"       // something else answers there
	Unconfirmed = "unconfirmed" // nobody can tell from here
)

var shared = netip.MustParsePrefix("100.64.0.0/10") // between a provider and its customers

// Private reports whether only a part of the internet can reach ip.
func Private(ip netip.Addr) bool { return ip.IsPrivate() || shared.Contains(ip) }

// ParseAddress reads an address that a person typed for this server.
func ParseAddress(s string, six bool) (netip.Addr, error) {
	kind, example := "IPv4", "203.0.113.5"
	if six {
		kind, example = "IPv6", "2001:db8::5"
	}
	ip, err := netip.ParseAddr(s)
	switch {
	case err != nil || ip.Is4() == six || ip.Is4In6() || ip.Zone() != "":
		return netip.Addr{}, fmt.Errorf("%q is not an %s address, like %s", s, kind, example)
	case !ip.IsGlobalUnicast() || ip.Is4() && ip.As4()[0] == 0:
		return netip.Addr{}, fmt.Errorf("%s cannot be the address of a server on the internet", ip)
	}
	return ip, nil
}

// interfaceAddrs is a stand-in in tests.
var interfaceAddrs = net.InterfaceAddrs

// LeadsHere finds out whether ip is this server's: it has the address itself,
// or whoever answers there shows the same certificate for the site name as the
// Caddy here. No answer means nothing: many networks do not let a machine
// reach itself from outside.
func LeadsHere(ctx context.Context, ip netip.Addr, name string) State {
	here := State{State: Here}
	if Private(ip) {
		here.Detail = "It is a private address: only machines in the same network reach this server there."
	}
	addrs, _ := interfaceAddrs()
	for _, a := range addrs {
		if n, ok := a.(*net.IPNet); ok {
			if own, ok := netip.AddrFromSlice(n.IP); ok && own.Unmap() == ip {
				return here
			}
		}
	}
	unsure := func(why string) State {
		if here.Detail != "" {
			why += " " + here.Detail
		}
		return State{Unconfirmed, why}
	}
	if name == "" {
		return unsure("There is no site yet that Aegis could ask for at this address.")
	}
	ctx, cancel := context.WithTimeout(ctx, 6*time.Second)
	defer cancel()
	for try := 0; ; try++ {
		own, err := certificateAt(ctx, localHTTPS, name)
		if err != nil {
			return unsure("It can't be checked yet: there is no certificate for " + name + ".")
		}
		seen, err := certificateAt(ctx, net.JoinHostPort(ip.String(), "443"), name)
		if err != nil {
			return unsure("Nothing answered there. Many networks do not let a server reach itself from outside, so this may still be right.")
		}
		if bytes.Equal(own, seen) {
			return here
		}
		if try > 0 { // twice: Caddy may have got a new one in between
			return State{Other, "Another server answers there: it shows a different certificate for " + name + "."}
		}
	}
}

// Answers reports whether anything takes connections at ip, port 443, asked from
// this machine. An address that Caddy does not listen at would lead visitors
// nowhere. (A firewall may still stop those from outside.)
func Answers(ctx context.Context, ip netip.Addr) bool {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	var d net.Dialer
	conn, err := d.DialContext(ctx, "tcp", net.JoinHostPort(ip.String(), "443"))
	if err != nil {
		return false
	}
	_ = conn.Close()
	return true
}

// localHTTPS is where Caddy serves on this machine. A stand-in in tests.
var localHTTPS = "127.0.0.1:443"

// certificateAt returns the certificate that address shows for the site name.
// Nothing is trusted or sent there.
var certificateAt = func(ctx context.Context, address, name string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	var leaf []byte
	d := tls.Dialer{Config: &tls.Config{ServerName: name, InsecureSkipVerify: true, // it is compared, not trusted
		VerifyPeerCertificate: func(raw [][]byte, _ [][]*x509.Certificate) error {
			if len(raw) > 0 {
				leaf = raw[0]
			}
			return errors.New("seen")
		}}}
	conn, err := d.DialContext(ctx, "tcp", address)
	if err == nil {
		_ = conn.Close()
	}
	if leaf != nil {
		return leaf, nil
	}
	if err == nil {
		err = errors.New("no certificate")
	}
	return nil, err
}
