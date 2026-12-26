package caddy

import (
	"fmt"
	"path/filepath"
	"sort"
	"strings"

	"github.com/noblephox/aegis/internal/auth"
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
}

// strippedHeaders are removed from every incoming request on every site
// Aegis manages, before anything else runs, so a client can never supply
// identity, the proxy secret or Aegis-internal headers itself. Stripping is
// its own request_header step: Caddy applies a block's deletes after its
// sets, so deleting and setting the same header in one block loses the value.
var strippedHeaders = append(append([]string{}, store.IdentityHeaders...),
	store.HeaderProxySecret, "X-Aegis-*")

func writeStrip(b *strings.Builder, indent string) {
	for _, h := range strippedHeaders {
		fmt.Fprintf(b, "%srequest_header -%s\n", indent, h)
	}
}

// writeDaemonProxy proxies to the aegis daemon with the internal secret.
func writeDaemonProxy(b *strings.Builder, indent, listenAddr, internalSecret string) {
	fmt.Fprintf(b, "%sreverse_proxy %s {\n", indent, listenAddr)
	fmt.Fprintf(b, "%s    header_up X-Aegis-Internal-Secret %s\n", indent, internalSecret)
	fmt.Fprintf(b, "%s}\n", indent)
}

// writeStripSessionCookie removes the SSO session cookie, and only that one,
// from the request an app receives. The cookie is valid on every *.<domain>
// project, so an app that saw it could use it on the user's other apps. It
// belongs in the app-facing reverse_proxy: forward_auth still needs the cookie.
func writeStripSessionCookie(b *strings.Builder, indent string) {
	fmt.Fprintf(b, "%sheader_up Cookie `(^|;\\s*)%s=[^;]*` \"\"\n", indent, auth.SessionCookieName)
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
	b.WriteString("\n")
	fmt.Fprintf(&b, "%s {\n", params.SSO.Host)
	writeAccessLog(&b, "    ", params)
	writeStrip(&b, "    ")
	b.WriteString("\n    @auth_api path /_auth/login /_auth/logout\n")
	b.WriteString("    handle @auth_api {\n")
	writeDaemonProxy(&b, "        ", params.ListenAddr, params.InternalSecret)
	b.WriteString("    }\n\n")
	b.WriteString("    handle {\n")
	fmt.Fprintf(&b, "        forward_auth %s {\n", params.ListenAddr)
	b.WriteString("            uri /internal/session\n")
	fmt.Fprintf(&b, "            header_up X-Aegis-Internal-Secret %s\n", params.InternalSecret)
	fmt.Fprintf(&b, "            copy_headers %s\n", strings.Join(store.IdentityHeaders, " "))
	b.WriteString("        }\n")
	fmt.Fprintf(&b, "        reverse_proxy 127.0.0.1:%d {\n", port)
	if params.SSO.PortalSecret != "" {
		fmt.Fprintf(&b, "            header_up %s %s\n", store.HeaderProxySecret, params.SSO.PortalSecret)
	}
	writeStripSessionCookie(&b, "            ")
	b.WriteString("        }\n")
	b.WriteString("    }\n")
	b.WriteString("}\n")
	return b.String()
}

// RenderProjectsCaddy renders `/etc/caddy/aegis/10-projects.caddy` for all enabled managed projects.
func RenderProjectsCaddy(projects []store.Project, params RenderParams) string {
	var b strings.Builder
	b.WriteString("# Managed by Aegis v2 — do not edit manually.\n")
	for _, p := range projects {
		if !p.Enabled {
			continue
		}
		b.WriteString("\n")
		b.WriteString(RenderProjectBlock(p, params, false))
	}
	return b.String()
}

// RenderProjectPreview renders a single project's Caddyfile snippet with secrets redacted for display.
func RenderProjectPreview(p store.Project, params RenderParams) string {
	return RenderProjectBlock(p, params, true)
}

// RenderProjectBlock renders one stock Caddy v2 site block for a managed project.
//
// Every app behind Aegis gets the same contract, whatever it is built with:
//   - X-Proxy-Secret: the project's secret, on every request, so the app can
//     tell a request came through Caddy and not from another local process.
//   - X-Forwarded-User, X-Forwarded-Groups, X-Auth-Method on authenticated
//     requests (protected projects, outside public paths).
//   - On SSO projects with the SSO portal enabled, POST /_auth/logout on the
//     app's own origin signs the user out; afterwards any page load is sent to
//     the login portal. Without the portal, SSO falls back to HTTP Basic Auth
//     and Authorization is stripped before proxying so passwords never leak.
//   - On token projects the credential is consumed here: Aegis-Token and
//     Authorization never reach the app.
//   - The aegis_session cookie never reaches the app; its other cookies do.
func RenderProjectBlock(p store.Project, params RenderParams, redactSecrets bool) string {
	internalSecret := params.InternalSecret
	proxySecret := p.ProxySecret
	if redactSecrets {
		internalSecret = "<internal-secret>"
		proxySecret = "<project-proxy-secret>"
	}

	var b strings.Builder
	fmt.Fprintf(&b, "# Project: %s\n", p.Name)
	fmt.Fprintf(&b, "%s {\n", p.Domain)
	writeAccessLog(&b, "    ", params)

	writeUpstream := func(indent string, stripToken, stripAuthz bool) {
		fmt.Fprintf(&b, "%sreverse_proxy %s {\n", indent, p.Upstream)
		writeStripSessionCookie(&b, indent+"    ")
		if stripToken {
			fmt.Fprintf(&b, "%s    header_up -Aegis-Token\n", indent)
		}
		if stripAuthz {
			fmt.Fprintf(&b, "%s    header_up -Authorization\n", indent)
		}
		if proxySecret != "" {
			fmt.Fprintf(&b, "%s    header_up %s %s\n", indent, store.HeaderProxySecret, proxySecret)
		}
		fmt.Fprintf(&b, "%s}\n", indent)
	}

	if p.AuthMode == store.AuthModePublic {
		writeStrip(&b, "    ")
		b.WriteString("\n")
		writeUpstream("    ", false, false)
		b.WriteString("}\n")
		return b.String()
	}

	// TLS client certificates: required at the handshake only when mTLS is the
	// sole method and the site has no public paths; otherwise verify_if_given
	// lets SSO, token, and public-path requests complete the TLS handshake so
	// Caddy routes them to public handlers or forward_auth.
	if p.MTLSEnabled {
		mode := "require_and_verify"
		if p.SSOEnabled || p.TokenEnabled || len(p.PublicPaths) > 0 {
			mode = "verify_if_given"
		}
		b.WriteString("    tls {\n")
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
		b.WriteString("    handle /_auth/logout {\n")
		writeDaemonProxy(&b, "        ", params.ListenAddr, internalSecret)
		b.WriteString("    }\n\n")
	}

	if len(p.PublicPaths) > 0 {
		paths := append([]string{}, p.PublicPaths...)
		sort.Strings(paths)
		fmt.Fprintf(&b, "    @public_paths path %s\n", strings.Join(paths, " "))
		b.WriteString("    handle @public_paths {\n")
		writeUpstream("        ", false, false)
		b.WriteString("    }\n\n")
	}

	b.WriteString("    handle {\n")
	fmt.Fprintf(&b, "        forward_auth %s {\n", params.ListenAddr)
	b.WriteString("            uri /internal/verify\n")
	fmt.Fprintf(&b, "            header_up X-Aegis-Internal-Secret %s\n", internalSecret)
	if p.MTLSEnabled {
		b.WriteString("            header_up X-Aegis-Client-Fingerprint {http.request.tls.client.fingerprint}\n")
	}
	fmt.Fprintf(&b, "            copy_headers %s\n", strings.Join(store.IdentityHeaders, " "))
	b.WriteString("        }\n")
	stripAuthz := p.TokenEnabled || (p.SSOEnabled && !ssoPortalActive)
	writeUpstream("        ", p.TokenEnabled, stripAuthz)
	b.WriteString("    }\n")
	b.WriteString("}\n")
	return b.String()
}

// EnvLines returns the environment an app behind this project needs: its
// proxy secret, plus the Ashy auth mode (which other apps can ignore).
// Protected projects use Ashy's "headers" mode for every method: whether a
// request may sign out is told per request by X-Auth-Method.
func EnvLines(p store.Project, includeSecret bool) []string {
	secret := p.ProxySecret
	if !includeSecret {
		secret = "<hidden: aegis project env " + p.Domain + ">"
	}
	mode := "headers"
	if p.AuthMode == store.AuthModePublic {
		mode = "public"
	}
	return []string{"AUTH_MODE=" + mode, "PROXY_SECRET=" + secret}
}
