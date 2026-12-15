package aegis

import (
	"crypto/x509"
	"fmt"

	"github.com/caddyserver/caddy/v2"
	"github.com/caddyserver/caddy/v2/caddyconfig/caddyfile"
	"github.com/caddyserver/caddy/v2/modules/caddytls"
)

func init() {
	caddy.RegisterModule(TrustPool{})
}

// TrustPool implements `tls.ca_pool.source.aegis`, providing the global Aegis
// scope's Root CA certificate directly to Caddy TLS `client_auth` policies.
//
// Caddyfile usage:
//
//	tls {
//	    client_auth {
//	        mode require_and_verify
//	        trust_pool aegis
//	    }
//	}
type TrustPool struct {
	pool  *x509.CertPool
	certs []*x509.Certificate
}

// CaddyModule implements caddy.Module.
func (TrustPool) CaddyModule() caddy.ModuleInfo {
	return caddy.ModuleInfo{
		ID:  "tls.ca_pool.source.aegis",
		New: func() caddy.Module { return new(TrustPool) },
	}
}

// Provision implements caddy.Provisioner.
func (tp *TrustPool) Provision(ctx caddy.Context) error {
	rawApp, err := ctx.AppIfConfigured("aegis")
	if err != nil {
		return fmt.Errorf("tls.ca_pool.source.aegis: global `aegis` block is required: %w", err)
	}
	app, ok := rawApp.(*App)
	if !ok {
		return fmt.Errorf("tls.ca_pool.source.aegis: unexpected aegis app type %T", rawApp)
	}
	tp.pool = app.CertPool()
	tp.certs = []*x509.Certificate{app.CACert()}
	return nil
}

// CertPool implements caddytls.CA.
func (tp *TrustPool) CertPool() *x509.CertPool {
	return tp.pool
}

// Certificates implements caddytls.CertificateProvider.
func (tp *TrustPool) Certificates() []*x509.Certificate {
	return tp.certs
}

// UnmarshalCaddyfile implements caddyfile.Unmarshaler.
func (tp *TrustPool) UnmarshalCaddyfile(d *caddyfile.Dispenser) error {
	for d.Next() {
		if d.NextArg() {
			return d.ArgErr()
		}
		if d.NextBlock(0) {
			return d.Errf("tls.ca_pool.source.aegis takes no subdirectives, got %q", d.Val())
		}
	}
	return nil
}

// Interface guards.
var (
	_ caddy.Provisioner            = (*TrustPool)(nil)
	_ caddytls.CA                  = (*TrustPool)(nil)
	_ caddytls.CertificateProvider = (*TrustPool)(nil)
	_ caddyfile.Unmarshaler        = (*TrustPool)(nil)
)
