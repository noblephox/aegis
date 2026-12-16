package aegis

import (
	"bytes"
	"crypto/x509"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/caddyserver/caddy/v2"
	"github.com/caddyserver/caddy/v2/caddyconfig/caddyfile"
	"github.com/caddyserver/caddy/v2/caddyconfig/httpcaddyfile"
	"github.com/caddyserver/caddy/v2/modules/caddyhttp"
	"go.uber.org/zap"
)

const (
	MatchAny = "any"
	MatchAll = "all"
)

func init() {
	caddy.RegisterModule(Handler{})
	httpcaddyfile.RegisterHandlerDirective("aegis", parseHandlerCaddyfile)
	httpcaddyfile.RegisterDirectiveOrder("aegis", httpcaddyfile.Before, "basic_auth")
}

// Handler is the `http.handlers.aegis` middleware that validates mTLS client
// certificates against the configured Aegis scope, enforces hot-reloaded CRLs,
// checks optional group/user policies, and injects verified identity headers.
type Handler struct {
	// Allowed group names. Empty means all valid certificates in the scope are
	// allowed (including certificates carrying no groups).
	Groups []string `json:"groups,omitempty"`

	// Group matching mode: "any" (default) or "all".
	Match string `json:"match,omitempty"`

	// Optional explicit username allowlist.
	Users []string `json:"users,omitempty"`

	// Optional, when true, strips all spoofed identity headers/trailers and verifies
	// any presented client certificate (injecting verified headers if valid), but
	// passes requests through without identity headers when no valid client cert is
	// presented. Intended for hybrid auth chains (e.g., paired with `forward_auth`).
	// Cannot be combined with `groups` or `users`.
	Optional bool `json:"optional,omitempty"`

	app      *App
	logger   *zap.Logger
	groupSet map[string]struct{}
	userSet  map[string]struct{}
	nowFunc  func() time.Time
}

// CaddyModule implements caddy.Module.
func (Handler) CaddyModule() caddy.ModuleInfo {
	return caddy.ModuleInfo{
		ID:  "http.handlers.aegis",
		New: func() caddy.Module { return new(Handler) },
	}
}

// Provision implements caddy.Provisioner.
func (h *Handler) Provision(ctx caddy.Context) error {
	h.logger = ctx.Logger()
	if h.nowFunc == nil {
		h.nowFunc = time.Now
	}

	rawApp, err := ctx.AppIfConfigured("aegis")
	if err != nil {
		return fmt.Errorf("aegis handler: global `aegis` block is required: %w", err)
	}
	app, ok := rawApp.(*App)
	if !ok {
		return fmt.Errorf("aegis handler: unexpected aegis app type %T", rawApp)
	}
	h.app = app

	if h.Match == "" {
		h.Match = MatchAny
	}
	if h.Match != MatchAny && h.Match != MatchAll {
		return fmt.Errorf("aegis handler: invalid match mode %q (expected \"any\" or \"all\")", h.Match)
	}

	if h.Optional {
		if len(h.Groups) > 0 {
			return fmt.Errorf("aegis handler: optional mode cannot be combined with groups")
		}
		if len(h.Users) > 0 {
			return fmt.Errorf("aegis handler: optional mode cannot be combined with users")
		}
		if h.Match != MatchAny {
			return fmt.Errorf("aegis handler: optional mode cannot be combined with match %q", h.Match)
		}
	}

	h.groupSet = make(map[string]struct{}, len(h.Groups))
	for _, g := range h.Groups {
		if err := ValidateGroupName(g); err != nil {
			return fmt.Errorf("aegis handler: invalid group %q: %w", g, err)
		}
		h.groupSet[g] = struct{}{}
	}

	h.userSet = make(map[string]struct{}, len(h.Users))
	for _, u := range h.Users {
		if err := ValidateUsername(u); err != nil {
			return fmt.Errorf("aegis handler: invalid username %q: %w", u, err)
		}
		h.userSet[u] = struct{}{}
	}

	return nil
}

// Validate implements caddy.Validator.
func (h *Handler) Validate() error {
	if h.app == nil {
		return fmt.Errorf("aegis handler: not provisioned")
	}
	return nil
}

// ServeHTTP implements caddyhttp.MiddlewareHandler.
func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request, next caddyhttp.Handler) error {
	prefix := h.app.HeaderPrefix
	// Step 1: Unconditionally strip any client-supplied Aegis headers (including `_`/`-`
	// normalization variants), trailers, and hop-by-hop `Connection` / `Trailer` tokens.
	// Also wrap `r.Body` so post-body HTTP/1.1 chunked and HTTP/2 trailers merged into
	// `r.Trailer` at `io.EOF` cannot smuggle `X-Aegis-*` values upstream.
	stripIdentityHeaders(r.Header, prefix)
	if r.Trailer != nil {
		stripIdentityHeaders(r.Trailer, prefix)
	}
	scrubHeaderTokenList(r.Header, "Connection", prefix)
	scrubHeaderTokenList(r.Header, "Trailer", prefix)
	if r.Body != nil && r.Body != http.NoBody {
		r.Body = &trailerStrippingBody{
			ReadCloser: r.Body,
			req:        r,
			prefix:     prefix,
		}
	}
	if repl, ok := r.Context().Value(caddy.ReplacerCtxKey).(*caddy.Replacer); ok && repl != nil {
		repl.Delete("http.aegis.user")
		repl.Delete("http.aegis.groups")
		repl.Delete("http.aegis.scope")
		repl.Delete("http.aegis.serial")
	}

	// Step 2: Require a TLS-verified peer client certificate (or pass through in optional mode).
	if r.TLS == nil || len(r.TLS.VerifiedChains) == 0 || len(r.TLS.VerifiedChains[0]) == 0 {
		if h.Optional {
			h.logger.Debug("aegis optional pass-through: no client certificate",
				zap.String("scope", h.app.Scope),
				zap.String("remote_addr", r.RemoteAddr),
			)
			return next.ServeHTTP(w, r)
		}
		h.logger.Info("aegis denied request",
			zap.String("reason", "missing_client_cert"),
			zap.String("scope", h.app.Scope),
			zap.String("remote_addr", r.RemoteAddr),
		)
		return writeDenied(w, http.StatusUnauthorized, "aegis: client certificate required")
	}

	leaf := r.TLS.VerifiedChains[0][0]
	caCert := h.app.CACert()
	now := h.nowFunc()

	// Step 3: Defense-in-depth certificate & CA checks (run cheap metadata, expiry,
	// and CRL checks before the ECDSA signature verify to minimize wasted CPU on
	// expired, revoked, or malformed certs).
	if now.Before(caCert.NotBefore) || now.After(caCert.NotAfter) {
		h.logger.Error("aegis denied request: scope Root CA outside validity window",
			zap.String("reason", "ca_expired"),
			zap.String("scope", h.app.Scope),
			zap.Time("ca_not_after", caCert.NotAfter),
		)
		return h.denyOrPassThrough(w, r, next, http.StatusServiceUnavailable, "aegis: scope CA unavailable")
	}
	if !bytes.Equal(leaf.RawIssuer, caCert.RawSubject) {
		h.logger.Warn("aegis denied request: leaf issuer DN does not match scope CA subject",
			zap.String("reason", "issuer_mismatch"),
			zap.String("scope", h.app.Scope),
		)
		return h.denyOrPassThrough(w, r, next, http.StatusForbidden, "aegis: access denied")
	}
	if leaf.IsCA {
		h.logger.Warn("aegis denied request: CA certificate presented as client cert",
			zap.String("reason", "is_ca"),
			zap.String("scope", h.app.Scope),
		)
		return h.denyOrPassThrough(w, r, next, http.StatusForbidden, "aegis: access denied")
	}
	if leaf.KeyUsage&x509.KeyUsageDigitalSignature == 0 {
		h.logger.Warn("aegis denied request: missing digitalSignature KeyUsage",
			zap.String("reason", "missing_key_usage"),
			zap.String("scope", h.app.Scope),
		)
		return h.denyOrPassThrough(w, r, next, http.StatusForbidden, "aegis: access denied")
	}
	if !slices.Contains(leaf.ExtKeyUsage, x509.ExtKeyUsageClientAuth) {
		h.logger.Warn("aegis denied request: missing clientAuth ExtKeyUsage",
			zap.String("reason", "missing_eku"),
			zap.String("scope", h.app.Scope),
		)
		return h.denyOrPassThrough(w, r, next, http.StatusForbidden, "aegis: access denied")
	}
	if len(leaf.UnhandledCriticalExtensions) > 0 {
		h.logger.Warn("aegis denied request: unhandled critical extensions",
			zap.String("reason", "unhandled_critical_ext"),
			zap.String("scope", h.app.Scope),
		)
		return h.denyOrPassThrough(w, r, next, http.StatusForbidden, "aegis: access denied")
	}
	if now.Before(leaf.NotBefore) || now.After(leaf.NotAfter) {
		h.logger.Info("aegis denied request: client certificate expired",
			zap.String("reason", "cert_expired"),
			zap.String("scope", h.app.Scope),
			zap.String("serial", FormatSerialHex(leaf.SerialNumber)),
			zap.Time("not_after", leaf.NotAfter),
		)
		return h.denyOrPassThrough(w, r, next, http.StatusUnauthorized, "aegis: client certificate expired")
	}

	// Step 4: Check hot-reloaded CRL (immediately cuts off active HTTP/2 & HTTP/3 sessions).
	crlRes := h.app.CheckRevoked(leaf.SerialNumber, now)
	if crlRes.CRLExpired {
		h.logger.Error("aegis denied request: CRL expired and crl_enforce_expiry is enabled",
			zap.String("reason", "crl_expired"),
			zap.String("scope", h.app.Scope),
		)
		return h.denyOrPassThrough(w, r, next, http.StatusServiceUnavailable, "aegis: revocation check unavailable")
	}
	if crlRes.Revoked {
		h.logger.Info("aegis denied request: client certificate revoked",
			zap.String("reason", "revoked"),
			zap.String("scope", h.app.Scope),
			zap.String("user", leaf.Subject.CommonName),
			zap.String("serial", FormatSerialHex(leaf.SerialNumber)),
			zap.Time("revoked_at", crlRes.RevokedAt),
			zap.Int("crl_reason_code", crlRes.ReasonCode),
		)
		return h.denyOrPassThrough(w, r, next, http.StatusForbidden, "aegis: access denied")
	}

	// Step 4b: Cryptographically verify leaf was directly signed by the scope Root CA.
	if err := leaf.CheckSignatureFrom(caCert); err != nil {
		h.logger.Warn("aegis denied request: leaf not directly signed by scope CA",
			zap.String("reason", "invalid_issuer"),
			zap.String("scope", h.app.Scope),
			zap.Error(err),
		)
		return h.denyOrPassThrough(w, r, next, http.StatusForbidden, "aegis: access denied")
	}

	// Step 5: Parse & verify Aegis X.509 claims.
	claims, err := ExtractClaims(leaf)
	if err != nil {
		h.logger.Warn("aegis denied request: invalid Aegis certificate claims",
			zap.String("reason", "invalid_claims"),
			zap.String("scope", h.app.Scope),
			zap.String("serial", FormatSerialHex(leaf.SerialNumber)),
			zap.Error(err),
		)
		return h.denyOrPassThrough(w, r, next, http.StatusForbidden, "aegis: access denied")
	}
	if claims.Scope != h.app.Scope {
		h.logger.Warn("aegis denied request: certificate scope mismatch",
			zap.String("reason", "wrong_scope"),
			zap.String("expected_scope", h.app.Scope),
			zap.String("cert_scope", claims.Scope),
			zap.String("user", claims.Username),
			zap.String("serial", claims.SerialHex),
		)
		return h.denyOrPassThrough(w, r, next, http.StatusForbidden, "aegis: access denied")
	}

	// Step 6: Evaluate user and group authorization policies.
	if len(h.userSet) > 0 {
		if _, ok := h.userSet[claims.Username]; !ok {
			h.logger.Info("aegis denied request: user not in allowlist",
				zap.String("reason", "user_denied"),
				zap.String("scope", claims.Scope),
				zap.String("user", claims.Username),
			)
			return writeDenied(w, http.StatusForbidden, "aegis: access denied")
		}
	}

	if len(h.groupSet) > 0 && !h.groupsAuthorized(claims.Groups) {
		h.logger.Info("aegis denied request: missing required group(s)",
			zap.String("reason", "missing_group"),
			zap.String("scope", claims.Scope),
			zap.String("user", claims.Username),
			zap.Strings("cert_groups", claims.Groups),
			zap.Strings("required_groups", h.Groups),
			zap.String("match", h.Match),
		)
		return writeDenied(w, http.StatusForbidden, "aegis: access denied")
	}

	// Step 7: Inject verified upstream headers and Caddy placeholders.
	groupsCSV := strings.Join(claims.Groups, ",")
	r.Header.Set(prefix+"-User", claims.Username)
	r.Header.Set(prefix+"-Groups", groupsCSV)
	r.Header.Set(prefix+"-Scope", claims.Scope)
	r.Header.Set(prefix+"-Serial", claims.SerialHex)

	if repl, ok := r.Context().Value(caddy.ReplacerCtxKey).(*caddy.Replacer); ok && repl != nil {
		repl.Set("http.aegis.user", claims.Username)
		repl.Set("http.aegis.groups", groupsCSV)
		repl.Set("http.aegis.scope", claims.Scope)
		repl.Set("http.aegis.serial", claims.SerialHex)
	}

	// Step 8: Continue to upstream handler.
	return next.ServeHTTP(w, r)
}

func isIdentityHeaderKey(key, lowerPrefixDash string) bool {
	normalized := strings.ReplaceAll(strings.ToLower(strings.TrimSpace(key)), "_", "-")
	return strings.HasPrefix(normalized, lowerPrefixDash)
}

func stripIdentityHeaders(h http.Header, prefix string) {
	lowerPrefixDash := strings.ToLower(prefix) + "-"
	for k := range h {
		if isIdentityHeaderKey(k, lowerPrefixDash) {
			delete(h, k)
		}
	}
}

// scrubHeaderTokenList removes any comma-separated tokens naming Aegis identity headers
// (case-insensitively with `_`/`-` normalized) from `targetHeader` (e.g. `Connection` or `Trailer`).
func scrubHeaderTokenList(h http.Header, targetHeader, prefix string) {
	lowerPrefixDash := strings.ToLower(prefix) + "-"
	for k, vals := range h {
		if !strings.EqualFold(k, targetHeader) {
			continue
		}
		keptLines := make([]string, 0, len(vals))
		for _, v := range vals {
			parts := strings.Split(v, ",")
			keptTokens := make([]string, 0, len(parts))
			for _, part := range parts {
				tok := strings.TrimSpace(part)
				if tok == "" || isIdentityHeaderKey(tok, lowerPrefixDash) {
					continue
				}
				keptTokens = append(keptTokens, tok)
			}
			if len(keptTokens) > 0 {
				keptLines = append(keptLines, strings.Join(keptTokens, ", "))
			}
		}
		if len(keptLines) == 0 {
			delete(h, k)
		} else {
			h[k] = keptLines
		}
	}
}

// trailerStrippingBody wraps an HTTP request body to strip Aegis identity keys from
// `r.Trailer` as soon as `net/http` merges trailing headers upon `io.EOF` (HTTP/1.1
// chunked trailers and HTTP/2 trailing HEADERS frames).
type trailerStrippingBody struct {
	io.ReadCloser
	req    *http.Request
	prefix string
}

func (b *trailerStrippingBody) Read(p []byte) (int, error) {
	n, err := b.ReadCloser.Read(p)
	if err == io.EOF && b.req.Trailer != nil {
		stripIdentityHeaders(b.req.Trailer, b.prefix)
	}
	return n, err
}

func (b *trailerStrippingBody) Close() error {
	err := b.ReadCloser.Close()
	if b.req.Trailer != nil {
		stripIdentityHeaders(b.req.Trailer, b.prefix)
	}
	return err
}

func (h *Handler) groupsAuthorized(certGroups []string) bool {
	if h.Match == MatchAll {
		certSet := make(map[string]struct{}, len(certGroups))
		for _, g := range certGroups {
			certSet[g] = struct{}{}
		}
		for req := range h.groupSet {
			if _, ok := certSet[req]; !ok {
				return false
			}
		}
		return true
	}

	// Default: MatchAny (at least one required group present).
	for _, g := range certGroups {
		if _, ok := h.groupSet[g]; ok {
			return true
		}
	}
	return false
}

func (h *Handler) denyOrPassThrough(w http.ResponseWriter, r *http.Request, next caddyhttp.Handler, status int, msg string) error {
	if h.Optional {
		return next.ServeHTTP(w, r)
	}
	return writeDenied(w, status, msg)
}

func writeDenied(w http.ResponseWriter, status int, msg string) error {
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_, _ = w.Write([]byte(msg + "\n"))
	return nil
}

func parseGroupTokens(d *caddyfile.Dispenser, args []string) ([]string, error) {
	out := make([]string, 0, len(args))
	for _, arg := range args {
		if arg == "" {
			return nil, d.Err("aegis: empty group token is not allowed")
		}
		for _, part := range strings.Split(arg, ",") {
			if part == "" {
				return nil, d.Errf("aegis: empty group segment in %q is not allowed", arg)
			}
			if err := ValidateGroupName(part); err != nil {
				return nil, d.Errf("aegis: invalid group %q: %v", part, err)
			}
			out = append(out, part)
		}
	}
	return out, nil
}

// UnmarshalCaddyfile implements caddyfile.Unmarshaler.
//
// Syntax:
//
//	aegis [group1 group2 ...] {
//	    mode required|optional
//	    groups group1 group2
//	    match any|all
//	    users alice bob
//	}
func (h *Handler) UnmarshalCaddyfile(d *caddyfile.Dispenser) error {
	for d.Next() {
		// Inline positional arguments are allowed group names (supports `{args[:]}` from snippets).
		// When `import aegis` passes zero args, RemainingArgs() is empty -> all groups allowed.
		if args := d.RemainingArgs(); len(args) > 0 {
			parsed, err := parseGroupTokens(d, args)
			if err != nil {
				return err
			}
			h.Groups = append(h.Groups, parsed...)
		}

		modeSeen := false
		for nesting := d.Nesting(); d.NextBlock(nesting); {
			switch d.Val() {
			case "mode":
				if modeSeen {
					return d.Err("aegis: duplicate mode directive")
				}
				modeSeen = true
				if !d.NextArg() {
					return d.ArgErr()
				}
				switch d.Val() {
				case "required":
					h.Optional = false
				case "optional":
					h.Optional = true
				default:
					return d.Errf("aegis: invalid mode %q (expected \"required\" or \"optional\")", d.Val())
				}
				if d.NextArg() {
					return d.ArgErr()
				}
			case "groups":
				args := d.RemainingArgs()
				if len(args) == 0 {
					return d.ArgErr()
				}
				parsed, err := parseGroupTokens(d, args)
				if err != nil {
					return err
				}
				h.Groups = append(h.Groups, parsed...)
			case "match":
				if !d.NextArg() {
					return d.ArgErr()
				}
				h.Match = d.Val()
				if d.NextArg() {
					return d.ArgErr()
				}
			case "users":
				args := d.RemainingArgs()
				if len(args) == 0 {
					return d.ArgErr()
				}
				for _, u := range args {
					if err := ValidateUsername(u); err != nil {
						return d.Errf("aegis: invalid username %q: %v", u, err)
					}
					h.Users = append(h.Users, u)
				}
			default:
				return d.Errf("unrecognized aegis subdirective %q", d.Val())
			}
		}
	}
	if h.Optional && (len(h.Groups) > 0 || len(h.Users) > 0) {
		return d.Err("aegis: mode optional cannot be combined with groups or users")
	}
	return nil
}

func parseHandlerCaddyfile(h httpcaddyfile.Helper) (caddyhttp.MiddlewareHandler, error) {
	var handler Handler
	if err := handler.UnmarshalCaddyfile(h.Dispenser); err != nil {
		return nil, err
	}
	return &handler, nil
}

// Interface guards.
var (
	_ caddy.Provisioner           = (*Handler)(nil)
	_ caddy.Validator             = (*Handler)(nil)
	_ caddyhttp.MiddlewareHandler = (*Handler)(nil)
	_ caddyfile.Unmarshaler       = (*Handler)(nil)
)
