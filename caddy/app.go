package aegis

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/x509"
	"encoding/asn1"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"math/big"
	"os"
	"sync"
	"sync/atomic"
	"time"

	"github.com/caddyserver/caddy/v2"
	"github.com/caddyserver/caddy/v2/caddyconfig"
	"github.com/caddyserver/caddy/v2/caddyconfig/caddyfile"
	"github.com/caddyserver/caddy/v2/caddyconfig/httpcaddyfile"
	"go.uber.org/zap"
)

const (
	defaultReloadInterval = 5 * time.Second
	minReloadInterval     = 250 * time.Millisecond
	defaultHeaderPrefix   = "X-Aegis"
	maxPEMFileBytes       = 16 << 20 // 16 MiB safety cap for ca.pem and crl.pem
)

func init() {
	caddy.RegisterModule(App{})
	httpcaddyfile.RegisterGlobalOption("aegis", parseGlobalCaddyfile)
}

// App is the global Caddy app (`aegis`) that owns the scope's Root CA public
// certificate and manages hot-reloading of the signed X.509 v2 CRL.
type App struct {
	// Scope name expected in every client certificate's `aegisScope` extension.
	Scope string `json:"scope,omitempty"`

	// Path to the exported Scope Root CA public certificate (`ca.pem`).
	CACertPath string `json:"ca_cert,omitempty"`

	// Optional path to the exported signed X.509 v2 CRL (`crl.pem`).
	CRLPath string `json:"crl,omitempty"`

	// Polling interval for checking `crl` updates on disk (default: 5s).
	ReloadInterval caddy.Duration `json:"reload_interval,omitempty"`

	// When true, an expired CRL fails closed with 503 Service Unavailable.
	// When false (default), an expired CRL logs a warning and continues enforcing revocations.
	CRLEnforceExpiry bool `json:"crl_enforce_expiry,omitempty"`

	// Prefix for injected upstream HTTP headers (default: "X-Aegis").
	HeaderPrefix string `json:"header_prefix,omitempty"`

	logger *zap.Logger
	caCert *x509.Certificate
	caPool *x509.CertPool
	rt     *appRuntime
}

type appRuntime struct {
	crlState      atomic.Pointer[crlSnapshot]
	reloadMu      sync.Mutex
	lastCRLHash   [32]byte
	lastCRLInfo   os.FileInfo
	lastCRLMod    time.Time
	lastCRLSize   int64
	lastBadHash   [32]byte
	hasBadHash    bool
	lastStaleLog  atomic.Int64 // unix seconds for rate-limiting stale CRL warnings

	cancel context.CancelFunc
	wg     sync.WaitGroup
}

type revokedInfo struct {
	revokedAt  time.Time
	reasonCode int
}

type crlSnapshot struct {
	number     *big.Int
	thisUpdate time.Time
	nextUpdate time.Time
	revoked    map[string]revokedInfo
}

// CaddyModule implements caddy.Module.
func (App) CaddyModule() caddy.ModuleInfo {
	return caddy.ModuleInfo{
		ID:  "aegis",
		New: func() caddy.Module { return new(App) },
	}
}

// Provision implements caddy.Provisioner.
func (a *App) Provision(ctx caddy.Context) error {
	a.logger = ctx.Logger()
	a.rt = new(appRuntime)

	if err := ValidateScopeName(a.Scope); err != nil {
		return fmt.Errorf("aegis: invalid scope: %w", err)
	}
	if a.CACertPath == "" {
		return errors.New("aegis: ca_cert is required")
	}
	if a.CRLEnforceExpiry && a.CRLPath == "" {
		return errors.New("aegis: crl_enforce_expiry requires crl to be configured")
	}
	if a.HeaderPrefix == "" {
		a.HeaderPrefix = defaultHeaderPrefix
	}
	if err := ValidateHeaderPrefix(a.HeaderPrefix); err != nil {
		return fmt.Errorf("aegis: %w", err)
	}
	if a.ReloadInterval == 0 {
		a.ReloadInterval = caddy.Duration(defaultReloadInterval)
	}
	if time.Duration(a.ReloadInterval) < minReloadInterval {
		return fmt.Errorf("aegis: reload_interval must be at least %s", minReloadInterval)
	}

	caCert, err := loadCACertFile(a.CACertPath, a.CRLPath != "")
	if err != nil {
		return fmt.Errorf("aegis: loading ca_cert %q: %w", a.CACertPath, err)
	}
	now := time.Now()
	if now.Before(caCert.NotBefore) || now.After(caCert.NotAfter) {
		a.logger.Warn("aegis scope Root CA certificate is outside its validity window",
			zap.String("scope", a.Scope),
			zap.Time("not_before", caCert.NotBefore),
			zap.Time("not_after", caCert.NotAfter),
		)
	}

	pool := x509.NewCertPool()
	pool.AddCert(caCert)
	a.caCert = caCert
	a.caPool = pool

	if a.CRLPath != "" {
		if err := a.loadCRLInitial(); err != nil {
			return fmt.Errorf("aegis: loading crl %q: %w", a.CRLPath, err)
		}
	} else {
		a.logger.Warn("aegis configured without crl; certificate revocations will not be enforced",
			zap.String("scope", a.Scope),
		)
	}

	return nil
}

// Start implements caddy.App. Starts the background CRL reload watcher if CRLPath is configured.
func (a *App) Start() error {
	if a.CRLPath == "" {
		return nil
	}
	watchCtx, cancel := context.WithCancel(context.Background())
	a.rt.cancel = cancel
	a.rt.wg.Add(1)
	go a.watchCRL(watchCtx)
	return nil
}

// Stop implements caddy.App. Cleanly halts the CRL watcher goroutine.
func (a *App) Stop() error {
	if a.rt != nil && a.rt.cancel != nil {
		a.rt.cancel()
		a.rt.wg.Wait()
	}
	return nil
}

// CACert returns the loaded Scope Root CA public certificate.
func (a *App) CACert() *x509.Certificate {
	return a.caCert
}

// CertPool returns the x509.CertPool containing solely this scope's Root CA.
func (a *App) CertPool() *x509.CertPool {
	return a.caPool
}

// CRLCheckResult describes the outcome of checking a certificate serial against the active CRL.
type CRLCheckResult struct {
	Revoked    bool
	RevokedAt  time.Time
	ReasonCode int
	CRLExpired bool
}

// CheckRevoked checks `serial` against the currently active atomic CRL snapshot.
func (a *App) CheckRevoked(serial *big.Int, now time.Time) CRLCheckResult {
	if a.rt == nil {
		return CRLCheckResult{}
	}
	snap := a.rt.crlState.Load()
	if snap == nil {
		return CRLCheckResult{}
	}

	res := CRLCheckResult{}
	if now.After(snap.nextUpdate) {
		if a.CRLEnforceExpiry {
			res.CRLExpired = true
			return res
		}
		// Log stale CRL warning at most once per 5 minutes.
		nowUnix := now.Unix()
		prev := a.rt.lastStaleLog.Load()
		if nowUnix-prev >= 300 && a.rt.lastStaleLog.CompareAndSwap(prev, nowUnix) {
			a.logger.Warn("aegis CRL nextUpdate has passed; continuing to enforce known revocations",
				zap.String("scope", a.Scope),
				zap.Time("next_update", snap.nextUpdate),
				zap.String("crl_path", a.CRLPath),
			)
		}
	}

	key := CanonicalSerialKey(serial)
	if info, ok := snap.revoked[key]; ok {
		res.Revoked = true
		res.RevokedAt = info.revokedAt
		res.ReasonCode = info.reasonCode
	}
	return res
}

func (a *App) loadCRLInitial() error {
	info, data, err := readFileLimited(a.CRLPath, maxPEMFileBytes)
	if err != nil {
		return err
	}
	snap, err := parseAndVerifyCRL(data, a.caCert)
	if err != nil {
		return err
	}
	a.rt.crlState.Store(snap)
	a.rt.lastCRLHash = sha256.Sum256(data)
	a.rt.lastCRLInfo = info
	a.rt.lastCRLMod = info.ModTime()
	a.rt.lastCRLSize = info.Size()
	a.logger.Info("loaded aegis CRL",
		zap.String("scope", a.Scope),
		zap.String("crl_number", snap.number.String()),
		zap.Int("revoked_count", len(snap.revoked)),
		zap.Time("next_update", snap.nextUpdate),
	)
	return nil
}

func (a *App) watchCRL(ctx context.Context) {
	defer a.rt.wg.Done()
	ticker := time.NewTicker(time.Duration(a.ReloadInterval))
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			a.tryReloadCRL()
		}
	}
}

func (a *App) tryReloadCRL() {
	a.rt.reloadMu.Lock()
	defer a.rt.reloadMu.Unlock()

	info, err := os.Stat(a.CRLPath)
	if err != nil {
		a.logger.Error("failed to stat aegis CRL; keeping previous CRL",
			zap.String("scope", a.Scope),
			zap.String("crl_path", a.CRLPath),
			zap.Error(err),
		)
		return
	}

	// Fast path: skip reading if same inode, mtime, and size.
	// Atomic rename (`mv`) changes the inode, so `os.SameFile` detects replacements
	// even if mtime and size coincide on coarse-granularity filesystems.
	if a.rt.lastCRLInfo != nil &&
		os.SameFile(a.rt.lastCRLInfo, info) &&
		info.ModTime().Equal(a.rt.lastCRLMod) &&
		info.Size() == a.rt.lastCRLSize {
		return
	}

	info, data, err := readFileLimited(a.CRLPath, maxPEMFileBytes)
	if err != nil {
		a.logger.Error("failed to read aegis CRL; keeping previous CRL",
			zap.String("scope", a.Scope),
			zap.String("crl_path", a.CRLPath),
			zap.Error(err),
		)
		return
	}

	hash := sha256.Sum256(data)
	if hash == a.rt.lastCRLHash {
		a.rt.lastCRLInfo = info
		a.rt.lastCRLMod = info.ModTime()
		a.rt.lastCRLSize = info.Size()
		return
	}

	snap, err := parseAndVerifyCRL(data, a.caCert)
	if err != nil {
		if !a.rt.hasBadHash || a.rt.lastBadHash != hash {
			a.rt.lastBadHash = hash
			a.rt.hasBadHash = true
			a.logger.Error("rejected invalid aegis CRL during reload; keeping previous CRL",
				zap.String("scope", a.Scope),
				zap.String("crl_path", a.CRLPath),
				zap.Error(err),
			)
		}
		return
	}

	if prev := a.rt.crlState.Load(); prev != nil {
		cmp := snap.number.Cmp(prev.number)
		if cmp < 0 {
			if !a.rt.hasBadHash || a.rt.lastBadHash != hash {
				a.rt.lastBadHash = hash
				a.rt.hasBadHash = true
				a.logger.Error("rejected aegis CRL rollback (older cRLNumber); keeping previous CRL",
					zap.String("scope", a.Scope),
					zap.String("current_crl_number", prev.number.String()),
					zap.String("candidate_crl_number", snap.number.String()),
				)
			}
			return
		}
		if cmp == 0 && snap.thisUpdate.Before(prev.thisUpdate) {
			if !a.rt.hasBadHash || a.rt.lastBadHash != hash {
				a.rt.lastBadHash = hash
				a.rt.hasBadHash = true
				a.logger.Error("rejected aegis CRL timestamp rollback (older thisUpdate for same cRLNumber); keeping previous CRL",
					zap.String("scope", a.Scope),
					zap.String("crl_number", snap.number.String()),
					zap.Time("current_this_update", prev.thisUpdate),
					zap.Time("candidate_this_update", snap.thisUpdate),
				)
			}
			return
		}
	}

	a.rt.crlState.Store(snap)
	a.rt.lastCRLHash = hash
	a.rt.lastCRLInfo = info
	a.rt.lastCRLMod = info.ModTime()
	a.rt.lastCRLSize = info.Size()
	a.rt.hasBadHash = false
	a.logger.Info("reloaded aegis CRL",
		zap.String("scope", a.Scope),
		zap.String("crl_number", snap.number.String()),
		zap.Int("revoked_count", len(snap.revoked)),
		zap.Time("next_update", snap.nextUpdate),
	)
}

func readFileLimited(path string, maxBytes int64) (os.FileInfo, []byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, nil, err
	}
	defer func() { _ = f.Close() }()

	info, err := f.Stat()
	if err != nil {
		return nil, nil, err
	}
	if info.Size() > maxBytes {
		return nil, nil, fmt.Errorf("file %q exceeds maximum allowed size (%d bytes)", path, maxBytes)
	}
	data, err := io.ReadAll(io.LimitReader(f, maxBytes+1))
	if err != nil {
		return nil, nil, err
	}
	if int64(len(data)) > maxBytes {
		return nil, nil, fmt.Errorf("file %q exceeds maximum allowed size (%d bytes)", path, maxBytes)
	}
	return info, data, nil
}

func loadCACertFile(path string, requireCRLSign bool) (*x509.Certificate, error) {
	_, raw, err := readFileLimited(path, maxPEMFileBytes)
	if err != nil {
		return nil, err
	}
	block, rest := pem.Decode(raw)
	if block == nil || block.Type != "CERTIFICATE" {
		return nil, errors.New("expected PEM CERTIFICATE block")
	}
	if extra, _ := pem.Decode(rest); extra != nil {
		return nil, errors.New("ca_cert must contain exactly one Root CA certificate")
	}
	cert, err := x509.ParseCertificate(block.Bytes)
	if err != nil {
		return nil, fmt.Errorf("parsing X.509 certificate: %w", err)
	}
	if !cert.IsCA {
		return nil, errors.New("certificate in ca_cert does not have BasicConstraints CA:TRUE")
	}
	if cert.KeyUsage&x509.KeyUsageCertSign == 0 {
		return nil, errors.New("certificate in ca_cert lacks KeyUsage keyCertSign")
	}
	if requireCRLSign && cert.KeyUsage&x509.KeyUsageCRLSign == 0 {
		return nil, errors.New("certificate in ca_cert lacks KeyUsage cRLSign (required when crl is configured)")
	}
	return cert, nil
}

func parseAndVerifyCRL(raw []byte, caCert *x509.Certificate) (*crlSnapshot, error) {
	block, rest := pem.Decode(raw)
	if block == nil || block.Type != "X509 CRL" {
		return nil, errors.New("expected PEM X509 CRL block")
	}
	if extra, _ := pem.Decode(rest); extra != nil {
		return nil, errors.New("crl file must contain exactly one X509 CRL block")
	}
	crl, err := x509.ParseRevocationList(block.Bytes)
	if err != nil {
		return nil, fmt.Errorf("parsing CRL: %w", err)
	}
	if !bytes.Equal(crl.RawIssuer, caCert.RawSubject) {
		return nil, errors.New("CRL issuer does not match scope Root CA subject")
	}
	if err := crl.CheckSignatureFrom(caCert); err != nil {
		return nil, fmt.Errorf("CRL signature verification failed: %w", err)
	}
	if crl.Number == nil || crl.Number.Sign() <= 0 {
		return nil, errors.New("CRL is missing required positive cRLNumber extension")
	}
	if crl.NextUpdate.IsZero() {
		return nil, errors.New("CRL is missing required nextUpdate timestamp")
	}
	if crl.ThisUpdate.After(time.Now().Add(5 * time.Minute)) {
		return nil, errors.New("CRL thisUpdate is more than 5 minutes in the future")
	}
	if !crl.NextUpdate.After(crl.ThisUpdate) {
		return nil, errors.New("CRL nextUpdate must be after thisUpdate")
	}
	for _, ext := range crl.Extensions {
		if ext.Critical && !isKnownCRLExtension(ext.Id) {
			return nil, fmt.Errorf("CRL contains unsupported critical extension %s", ext.Id.String())
		}
	}

	revoked := make(map[string]revokedInfo, len(crl.RevokedCertificateEntries))
	for _, entry := range crl.RevokedCertificateEntries {
		for _, ext := range entry.Extensions {
			if ext.Critical {
				return nil, fmt.Errorf("CRL entry contains unsupported critical extension %s", ext.Id.String())
			}
		}
		revoked[CanonicalSerialKey(entry.SerialNumber)] = revokedInfo{
			revokedAt:  entry.RevocationTime,
			reasonCode: entry.ReasonCode,
		}
	}
	return &crlSnapshot{
		number:     new(big.Int).Set(crl.Number),
		thisUpdate: crl.ThisUpdate,
		nextUpdate: crl.NextUpdate,
		revoked:    revoked,
	}, nil
}

var (
	oidCRLNumber      = asn1.ObjectIdentifier{2, 5, 29, 20}
	oidAuthorityKeyID = asn1.ObjectIdentifier{2, 5, 29, 35}
)

func isKnownCRLExtension(oid asn1.ObjectIdentifier) bool {
	return oid.Equal(oidCRLNumber) || oid.Equal(oidAuthorityKeyID)
}

// parseGlobalCaddyfile parses the global Caddyfile option:
//
//	{
//	    aegis {
//	        scope prod
//	        ca_cert /etc/aegis/ca.pem
//	        crl /etc/aegis/crl.pem
//	        reload_interval 5s
//	        crl_enforce_expiry false
//	        header_prefix X-Aegis
//	    }
//	}
func parseGlobalCaddyfile(d *caddyfile.Dispenser, existingVal any) (any, error) {
	if existingVal != nil {
		return nil, d.Err("aegis global option may only be specified once")
	}

	app := new(App)
	for d.Next() {
		if d.NextArg() {
			return nil, d.ArgErr()
		}
		for nesting := d.Nesting(); d.NextBlock(nesting); {
			switch d.Val() {
			case "scope":
				if !d.NextArg() {
					return nil, d.ArgErr()
				}
				app.Scope = d.Val()
				if d.NextArg() {
					return nil, d.ArgErr()
				}
			case "ca_cert":
				if !d.NextArg() {
					return nil, d.ArgErr()
				}
				app.CACertPath = d.Val()
				if d.NextArg() {
					return nil, d.ArgErr()
				}
			case "crl":
				if !d.NextArg() {
					return nil, d.ArgErr()
				}
				app.CRLPath = d.Val()
				if d.NextArg() {
					return nil, d.ArgErr()
				}
			case "reload_interval":
				if !d.NextArg() {
					return nil, d.ArgErr()
				}
				dur, err := caddy.ParseDuration(d.Val())
				if err != nil {
					return nil, d.Errf("invalid reload_interval %q: %v", d.Val(), err)
				}
				app.ReloadInterval = caddy.Duration(dur)
				if d.NextArg() {
					return nil, d.ArgErr()
				}
			case "crl_enforce_expiry":
				if !d.NextArg() {
					app.CRLEnforceExpiry = true
				} else {
					switch d.Val() {
					case "true", "on", "1":
						app.CRLEnforceExpiry = true
					case "false", "off", "0":
						app.CRLEnforceExpiry = false
					default:
						return nil, d.Errf("invalid crl_enforce_expiry boolean %q", d.Val())
					}
					if d.NextArg() {
						return nil, d.ArgErr()
					}
				}
			case "header_prefix":
				if !d.NextArg() {
					return nil, d.ArgErr()
				}
				app.HeaderPrefix = d.Val()
				if d.NextArg() {
					return nil, d.ArgErr()
				}
			default:
				return nil, d.Errf("unrecognized aegis global subdirective %q", d.Val())
			}
		}
	}

	return httpcaddyfile.App{
		Name:  "aegis",
		Value: caddyconfig.JSON(app, nil),
	}, nil
}

// Interface guards.
var (
	_ caddy.App         = (*App)(nil)
	_ caddy.Provisioner = (*App)(nil)
)
