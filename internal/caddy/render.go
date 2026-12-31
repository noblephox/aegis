package caddy

import (
	"encoding/base64"
	"fmt"
	"net"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"

	"github.com/noblephox/aegis/internal/auth"
	"github.com/noblephox/aegis/internal/certs"
	"github.com/noblephox/aegis/internal/store"
)

// RenderParams carries server-wide runtime values needed to render stock Caddy v2 configs.
type RenderParams struct {
	ListenAddr     string // e.g. "127.0.0.1:18081"
	CAPemPath      string // e.g. "/var/lib/aegis/ca.pem"
	InternalSecret string // shared secret between Caddy and Aegis /internal/verify & SSO
	SSO            store.SSOConfig
	LogDir         string // e.g. "/var/log/aegis"
	LogPolicy      store.LogPolicy
	TunnelDir      string // where aegis-tunnel makes its sockets
	// Certificates that Aegis got itself. Caddy gets one for every other name.
	Certificates []certs.Certificate
}

// certificateFor is the one for host, or nil.
func (p RenderParams) certificateFor(host string) *certs.Certificate {
	for i := range p.Certificates {
		if p.Certificates[i].Covers(host) {
			return &p.Certificates[i]
		}
	}
	return nil
}

// Covers reports whether host has a certificate that Aegis got.
func (p RenderParams) Covers(host string) bool { return p.certificateFor(host) != nil }

// byCertificate splits names by the certificate they are served with. They
// can not share a site block then: tls binds all of its names to the files.
func (p RenderParams) byCertificate(names []string) [][]string {
	var out [][]string
	place := map[*certs.Certificate]int{}
	for _, n := range names {
		c := p.certificateFor(n)
		i, ok := place[c]
		if !ok {
			i, place[c] = len(out), len(out)
			out = append(out, nil)
		}
		out[i] = append(out[i], n)
	}
	return out
}

// tlsFiles is what tls gets for host: "" or " <certificate> <key>".
func (p RenderParams) tlsFiles(host string) string {
	c := p.certificateFor(host)
	if c == nil {
		return ""
	}
	return " " + c.CertPath + " " + c.KeyPath
}

// TunnelSocket leads to the upstream of a project on another server.
func TunnelSocket(dir string, projectID int64) string {
	return filepath.Join(dir, fmt.Sprintf("project-%d.sock", projectID))
}

// strippedHeaders are removed from every incoming request on every site
// Aegis manages, before anything else runs, so a client can never supply
// identity, the proxy secret or Aegis-internal headers itself. Stripping is
// its own request_header step: Caddy applies a block's deletes after its
// sets, so deleting and setting the same header in one block loses the value.
var strippedHeaders = append(append([]string{}, store.IdentityHeaders...),
	store.HeaderProxySecret, "X-Aegis-*")

// lookalikes are the same names with "_" for some "-". CGI, WSGI and PHP make
// one name of both, so an app could take the visitor's for the one of Aegis.
var lookalikes = lookalikesOf(strippedHeaders...)

func lookalikesOf(headers ...string) []string {
	var out []string
	for _, h := range headers {
		parts := strings.Split(h, "-")
		for mask := 1; mask < 1<<(len(parts)-1); mask++ {
			name := parts[0]
			for i, part := range parts[1:] {
				if mask&(1<<i) != 0 {
					name += "_" + part
				} else {
					name += "-" + part
				}
			}
			out = append(out, name)
		}
	}
	return out
}

// ownToken matches an Authorization that holds a token Aegis made: as Bearer,
// or in Basic as the user name or the password, so at the start or after ":".
var ownToken = func() string {
	inBasic := []string{"YWVnX"} // the start of base64("aeg_...")
	for before := range 3 {
		// How ":aeg_" reads in base64 depends on what is before it. The
		// characters that other bytes share are left out.
		enc := base64.RawStdEncoding.EncodeToString(append(make([]byte, before), ":aeg_"...))
		inBasic = append(inBasic, `[A-Za-z0-9+/]*`+regexp.QuoteMeta(enc[(before*8+5)/6:(before+5)*8/6]))
	}
	return `^\s*((?i:bearer)\s+aeg_|(?i:basic)\s+(` + strings.Join(inBasic, "|") + `))`
}()

func writeStrip(b *strings.Builder, indent string) {
	for _, h := range append(append([]string{}, strippedHeaders...), lookalikes...) {
		fmt.Fprintf(b, "%srequest_header -%s\n", indent, h)
	}
	// Proxies drop every header named in Connection. Without this a visitor
	// could make Caddy drop the headers Aegis adds later. No honest client
	// names one that starts with X- there.
	fmt.Fprintf(b, "%s@odd_connection header_regexp Connection `(?i)x-`\n", indent)
	fmt.Fprintf(b, "%srequest_header @odd_connection Connection close\n", indent)
}

// writeHSTS makes browsers skip plain http for a year, where a hostile network
// could answer with its own password prompt. "?" lets an app's own value win.
func writeHSTS(b *strings.Builder, indent string) {
	fmt.Fprintf(b, "%sheader ?Strict-Transport-Security max-age=31536000\n", indent)
}

// writeErrorsSnippet defines what people see when the app or the daemon is
// down, once per file; sites import it. It only handles errors of Caddy
// itself: an app's own error answers pass through.
func writeErrorsSnippet(b *strings.Builder, name string) {
	fmt.Fprintf(b, "\n(%s) {\n", name)
	b.WriteString("    handle_errors {\n")
	writeHSTS(b, "        ")
	b.WriteString("        @page {\n")
	b.WriteString("            header Accept *text/html*\n")
	b.WriteString("            not path /api /api/*\n")
	b.WriteString("            expression `{http.request.header.Sec-Fetch-Mode} in [\"\", \"navigate\"]`\n")
	b.WriteString("        }\n")
	b.WriteString("        header @page {\n")
	b.WriteString("            Content-Type \"text/html; charset=utf-8\"\n")
	fmt.Fprintf(b, "            Content-Security-Policy \"%s\"\n", auth.RefusalPolicy)
	b.WriteString("            X-Content-Type-Options nosniff\n")
	b.WriteString("            Cache-Control no-store\n")
	b.WriteString("        }\n")
	fmt.Fprintf(b, "        respond @page `%s` {err.status_code}\n", downPage)
	b.WriteString("    }\n}\n")
}

var downPage = auth.RefusalPage("This site is not answering",
	"Try again in a minute. If that does not help, tell the person who runs this server.")

// writeDaemonHeaders tells the daemon which site was asked for, and by whom.
// With trusted_proxies in the Caddyfile, Caddy passes on X-Forwarded-Host and
// X-Forwarded-For as they came, so a visitor could name another site there and
// be judged by its rules. {host} is the name Caddy itself went by.
func writeDaemonHeaders(b *strings.Builder, indent, internalSecret string) {
	fmt.Fprintf(b, "%sheader_up X-Aegis-Internal-Secret %s\n", indent, internalSecret)
	fmt.Fprintf(b, "%sheader_up X-Forwarded-Host {host}\n", indent)
	fmt.Fprintf(b, "%sheader_up X-Forwarded-Proto {scheme}\n", indent)
	fmt.Fprintf(b, "%sheader_up X-Forwarded-For {client_ip}\n", indent)
}

// writeDaemonProxy proxies to the aegis daemon with the internal secret.
func writeDaemonProxy(b *strings.Builder, indent, listenAddr, internalSecret string) {
	fmt.Fprintf(b, "%sreverse_proxy %s {\n", indent, listenAddr)
	writeDaemonHeaders(b, indent+"    ", internalSecret)
	fmt.Fprintf(b, "%s}\n", indent)
}

// writeStripSessionCookie removes the SSO session cookie, and only that one,
// from the request an app receives. The cookie is valid on every *.<domain>
// project, so an app that saw it could use it on the user's other apps. It
// belongs in the app-facing reverse_proxy: forward_auth still needs the cookie.
func writeStripSessionCookie(b *strings.Builder, indent string) {
	fmt.Fprintf(b, "%sheader_up Cookie `(^|;\\s*)(__Host-)?%s=[^;]*` \"\"\n", indent, auth.SessionCookieName)
	fmt.Fprintf(b, "%sheader_up Cookie `^;\\s*` \"\"\n", indent)
}

// writeAccessLog emits Caddy's native rolling JSON access log block when enabled.
func writeAccessLog(b *strings.Builder, indent string, params RenderParams) {
	if !params.LogPolicy.CaddyAccessLogs || strings.TrimSpace(params.LogDir) == "" {
		return
	}
	maxMB := params.LogPolicy.LogMaxSizeMB
	if maxMB < 1 {
		maxMB = store.DefaultLogMaxSizeMB
	}
	totalMB := params.LogPolicy.LogMaxTotalMB
	if totalMB < maxMB {
		totalMB = maxMB
	}
	ttlDays := params.LogPolicy.LogTTLDays
	if ttlDays < 1 {
		ttlDays = store.DefaultLogTTLDays
	}
	rollKeep := totalMB / maxMB
	if rollKeep < 1 {
		rollKeep = 1
	}
	logPath := filepath.Join(params.LogDir, "caddy", "access.log")
	fmt.Fprintf(b, "%slog {\n", indent)
	fmt.Fprintf(b, "%s    output file %s {\n", indent, logPath)
	fmt.Fprintf(b, "%s        roll_size %dMiB\n", indent, maxMB)
	fmt.Fprintf(b, "%s        roll_keep %d\n", indent, rollKeep)
	fmt.Fprintf(b, "%s        roll_keep_for %dh\n", indent, ttlDays*24)
	fmt.Fprintf(b, "%s    }\n", indent)
	// Caddy redacts Authorization and Cookie itself, but not Aegis-Token.
	fmt.Fprintf(b, "%s    format filter {\n", indent)
	fmt.Fprintf(b, "%s        request>headers>Aegis-Token delete\n", indent)
	fmt.Fprintf(b, "%s        wrap json\n", indent)
	fmt.Fprintf(b, "%s    }\n", indent)
	fmt.Fprintf(b, "%s}\n", indent)
}

// RenderSSOCaddy renders `/etc/caddy/aegis/00-sso.caddy` for the SSO portal (`auth.<domain>`).
//
// The login API (/_auth/login, /_auth/logout) goes to the daemon; every
// other path goes to the aegis-sso portal app on 127.0.0.1:<PortalPort>,
// after /internal/session adds the identity of a signed-in visitor (it never
// blocks). The management API and /internal/verify are not reachable here.
// Returns an empty comment block when SSO is disabled.
func RenderSSOCaddy(params RenderParams) string {
	var b strings.Builder
	b.WriteString("# Managed by Aegis v2 — do not edit manually.\n")
	if !params.SSO.Enabled || strings.TrimSpace(params.SSO.Host) == "" {
		b.WriteString("# SSO portal is currently disabled.\n")
		return b.String()
	}
	port := params.SSO.PortalPort
	if port <= 0 {
		port = store.DefaultSSOPortalPort
	}
	writeErrorsSnippet(&b, "aegis_portal_errors")
	b.WriteString("\n")
	fmt.Fprintf(&b, "%s {\n", params.SSO.Host)
	if files := params.tlsFiles(params.SSO.Host); files != "" {
		fmt.Fprintf(&b, "    tls%s\n", files)
	}
	writeAccessLog(&b, "    ", params)
	b.WriteString("    import aegis_portal_errors\n")
	writeHSTS(&b, "    ")
	writeStrip(&b, "    ")
	b.WriteString("\n    @auth_api path /_auth/login /_auth/logout /_auth/handoff\n")
	b.WriteString("    handle @auth_api {\n")
	writeDaemonProxy(&b, "        ", params.ListenAddr, params.InternalSecret)
	b.WriteString("    }\n\n")
	b.WriteString("    handle {\n")
	fmt.Fprintf(&b, "        forward_auth %s {\n", params.ListenAddr)
	b.WriteString("            uri /internal/session\n")
	writeDaemonHeaders(&b, "            ", params.InternalSecret)
	fmt.Fprintf(&b, "            copy_headers %s\n", strings.Join(store.IdentityHeaders, " "))
	b.WriteString("        }\n")
	fmt.Fprintf(&b, "        reverse_proxy 127.0.0.1:%d {\n", port)
	if params.SSO.PortalSecret != "" {
		fmt.Fprintf(&b, "            header_up %s %s\n", store.HeaderProxySecret, params.SSO.PortalSecret)
	}
	writeStripSessionCookie(&b, "            ")
	b.WriteString("            header_up -Aegis-Token\n")
	b.WriteString("        }\n")
	b.WriteString("    }\n")
	b.WriteString("}\n")
	return b.String()
}

// RenderProjectsCaddy renders `/etc/caddy/aegis/10-projects.caddy` for all enabled managed projects.
func RenderProjectsCaddy(projects []store.Project, params RenderParams) string {
	var b strings.Builder
	b.WriteString("# Managed by Aegis v2 — do not edit manually.\n")
	writeErrorsSnippet(&b, "aegis_errors")
	for _, p := range projects {
		if !p.Enabled || len(p.Domains) == 0 {
			continue
		}
		b.WriteString("\n")
		b.WriteString(RenderProjectBlock(p, params, false))
	}
	return b.String()
}

// RenderProjectPreview renders a single project's Caddyfile snippet with secrets redacted for display.
func RenderProjectPreview(p store.Project, params RenderParams) string {
	if len(p.Domains) == 0 {
		return "# Project: " + p.Name + "\n# No domains: Caddy does not serve it.\n"
	}
	return RenderProjectBlock(p, params, true)
}

// RenderProjectBlock renders the stock Caddy v2 site block of a managed project,
// or several: one for each certificate that its names are served with.
//
// Every app behind Aegis gets the same contract, whatever it is built with:
//   - X-Proxy-Secret: the project's secret, on every request, so the app can
//     tell a request came through Caddy and not from another local process.
//   - X-Forwarded-User, X-Forwarded-Groups, X-Auth-Method on authenticated
//     requests (protected projects, outside public paths).
//   - On SSO projects with the SSO portal enabled, POST /_auth/logout on the
//     app's own origin signs the user out; afterwards any page load is sent to
//     the SSO portal. Without it, SSO falls back to HTTP Basic Auth.
//   - On SSO projects a Basic Authorization header never reaches the app, on
//     public paths and with the SSO portal included: it can hold an SSO password.
//   - Authorization of any kind is removed after sign-in when Aegis reads it
//     itself: on token projects, and on SSO projects without the portal.
//   - Aegis-Token never reaches any app.
//   - The aegis_session cookie never reaches the app; its other cookies do.
func RenderProjectBlock(p store.Project, params RenderParams, redactSecrets bool) string {
	if parts := params.byCertificate(p.Domains); len(parts) > 1 {
		blocks := make([]string, len(parts))
		for i, names := range parts {
			p.Domains = names
			blocks[i] = RenderProjectBlock(p, params, redactSecrets)
		}
		return strings.Join(blocks, "\n")
	}
	certFiles := ""
	if len(p.Domains) > 0 {
		certFiles = params.tlsFiles(p.Domains[0])
	}

	internalSecret := params.InternalSecret
	proxySecret := p.ProxySecret
	if redactSecrets {
		internalSecret = "<internal-secret>"
		proxySecret = "<project-proxy-secret>"
	}

	var b strings.Builder
	fmt.Fprintf(&b, "# Project: %s\n", p.Name)
	fmt.Fprintf(&b, "%s {\n", strings.Join(p.Domains, ", "))
	writeAccessLog(&b, "    ", params)
	b.WriteString("    import aegis_errors\n")
	writeHSTS(&b, "    ")

	writeUpstream := func(indent string, stripAuthz bool) {
		if p.Server == "" {
			fmt.Fprintf(&b, "%sreverse_proxy %s {\n", indent, p.Upstream)
		} else {
			fmt.Fprintf(&b, "%sreverse_proxy unix/%s {\n", indent, TunnelSocket(params.TunnelDir, p.ID))
			if host, port := splitUpstreamHostPort(p.Upstream); strings.HasPrefix(p.Upstream, "https://") {
				// Caddy 2.11 would send the upstream's own name, which a socket hasn't.
				fmt.Fprintf(&b, "%s    header_up Host %s\n", indent, net.JoinHostPort(host, strconv.Itoa(port)))
				fmt.Fprintf(&b, "%s    transport http {\n%s        tls\n%s        tls_server_name %s\n%s    }\n", indent, indent, indent, host, indent)
			}
		}
		writeStripSessionCookie(&b, indent+"    ")
		fmt.Fprintf(&b, "%s    header_up -Aegis-Token\n", indent)
		if stripAuthz {
			fmt.Fprintf(&b, "%s    header_up -Authorization\n", indent)
		}
		if proxySecret != "" {
			fmt.Fprintf(&b, "%s    header_up %s %s\n", indent, store.HeaderProxySecret, proxySecret)
		}
		fmt.Fprintf(&b, "%s}\n", indent)
	}

	if certFiles != "" && (p.AuthMode == store.AuthModePublic || !p.MTLSEnabled) {
		fmt.Fprintf(&b, "    tls%s\n", certFiles)
	}

	if p.AuthMode == store.AuthModePublic {
		writeStrip(&b, "    ")
		b.WriteString("\n")
		writeUpstream("    ", false)
		b.WriteString("}\n")
		return b.String()
	}

	open, guarded := openPaths(p)

	// TLS client certificates: required at the handshake only when mTLS is the
	// sole method and the site has no public paths; otherwise verify_if_given
	// lets SSO, token, and public-path requests complete the TLS handshake so
	// Caddy routes them to public handlers or forward_auth.
	if p.MTLSEnabled {
		mode := "require_and_verify"
		if p.SSOEnabled || p.TokenEnabled || len(open) > 0 {
			mode = "verify_if_given"
		}
		fmt.Fprintf(&b, "    tls%s {\n", certFiles)
		b.WriteString("        client_auth {\n")
		fmt.Fprintf(&b, "            mode %s\n", mode)
		fmt.Fprintf(&b, "            trust_pool file %s\n", params.CAPemPath)
		b.WriteString("        }\n")
		b.WriteString("    }\n\n")
	}

	writeStrip(&b, "    ")
	b.WriteString("\n")

	ssoPortalActive := params.SSO.Enabled && strings.TrimSpace(params.SSO.Host) != ""
	if p.SSOEnabled && ssoPortalActive {
		b.WriteString("    @auth_api path /_auth/logout /_auth/callback\n")
		b.WriteString("    handle @auth_api {\n")
		writeDaemonProxy(&b, "        ", params.ListenAddr, internalSecret)
		b.WriteString("    }\n\n")
	}

	// A browser that once signed in by password prompt sends that password with
	// every request to the site, on public paths and after a portal is set up.
	if p.SSOEnabled {
		b.WriteString("    @basic_auth header_regexp Authorization `(?i)^\\s*basic`\n")
	}
	stripBasic := func() {
		if p.SSOEnabled {
			b.WriteString("        request_header @basic_auth -Authorization\n")
		}
	}

	// Some frameworks take the path from these instead.
	stripPathHeaders := func() {
		for _, h := range append([]string{"X-Original-URL", "X-Rewrite-URL"}, lookalikesOf("X-Original-URL", "X-Rewrite-URL")...) {
			fmt.Fprintf(&b, "        request_header -%s\n", h)
		}
	}

	for i, o := range open {
		name := "public_paths"
		if i > 0 {
			name = fmt.Sprintf("public_paths_%d", i+1)
		}
		fmt.Fprintf(&b, "    @%s {\n", name)
		if len(o.paths) > 0 {
			fmt.Fprintf(&b, "        path %s\n", strings.Join(o.paths, " "))
		}
		if len(o.except) > 0 {
			fmt.Fprintf(&b, "        not path %s\n", strings.Join(o.except, " "))
		}
		fmt.Fprintf(&b, "        not vars_regexp {http.request.uri} `%s`\n", auth.UnclearPath)
		b.WriteString("    }\n")
		fmt.Fprintf(&b, "    handle @%s {\n", name)
		stripBasic()
		if p.TokenEnabled {
			// Programs send their token to every address. Those that Aegis made
			// can be told from the app's own.
			fmt.Fprintf(&b, "        @aegis_token header_regexp Authorization `%s`\n", ownToken)
			b.WriteString("        request_header @aegis_token -Authorization\n")
		}
		stripPathHeaders()
		writeUpstream("        ", false)
		b.WriteString("    }\n\n")
	}

	stripAuthz := p.TokenEnabled || (p.SSOEnabled && !ssoPortalActive)
	b.WriteString("    handle {\n")
	if !stripAuthz {
		stripBasic() // before forward_auth: the daemon takes no Basic Auth here
	}
	if guarded {
		stripPathHeaders()
	}
	fmt.Fprintf(&b, "        forward_auth %s {\n", params.ListenAddr)
	b.WriteString("            uri /internal/verify\n")
	writeDaemonHeaders(&b, "            ", internalSecret)
	if p.MTLSEnabled {
		b.WriteString("            header_up X-Aegis-Client-Fingerprint {http.request.tls.client.fingerprint}\n")
	}
	fmt.Fprintf(&b, "            copy_headers %s\n", strings.Join(store.IdentityHeaders, " "))
	b.WriteString("        }\n")
	writeUpstream("        ", stripAuthz)
	b.WriteString("    }\n")
	b.WriteString("}\n")
	return b.String()
}

// openPath is what Caddy lets through without asking the daemon.
type openPath struct {
	paths  []string // none: everything
	except []string // of rules that count before it
}

// openPaths finds what anyone may open. guarded says that some paths have rules
// of their own, so the app must take the path from the address alone.
func openPaths(p store.Project) (open []openPath, guarded bool) {
	var before []string
	for _, r := range p.Rules {
		if r.Access != store.AccessAnyone {
			before = append(before, auth.RulePatterns(r)...)
			continue
		}
		if n := len(open); n > 0 && len(open[n-1].except) == len(before) {
			open[n-1].paths = append(open[n-1].paths, r.Path)
		} else {
			open = append(open, openPath{[]string{r.Path}, slices.Clone(before)})
		}
	}
	if p.RestAccess == store.AccessAnyone {
		open = append(open, openPath{except: append(slices.Clone(before), "/_auth/logout", "/_auth/callback")})
	}
	for _, o := range open {
		sort.Strings(o.paths)
	}
	return open, len(before) > 0
}

// EnvLines returns the environment an app behind this project needs: its
// proxy secret, plus the Ashy auth mode (which other apps can ignore).
// Protected projects use Ashy's "headers" mode for every method: whether a
// request may sign out is told per request by X-Auth-Method.
func EnvLines(p store.Project, includeSecret bool) []string {
	secret := p.ProxySecret
	if !includeSecret {
		secret = "<hidden: aegis projects env " + p.Name + ">"
	}
	mode := "headers"
	if p.AuthMode == store.AuthModePublic {
		mode = "public"
	}
	return []string{"AUTH_MODE=" + mode, "PROXY_SECRET=" + secret}
}
