package caddy

import (
	"fmt"
	"sort"
	"strings"

	"github.com/noblephox/aegis/panel/api/internal/store"
)

// RenderOptions supplies panel/host settings for Caddyfile generation.
type RenderOptions struct {
	PanelDomain        string
	PanelGroups        []string
	PanelUpstream      string // e.g. "127.0.0.1:18080"
	AuthUpstream       string // e.g. "127.0.0.1:18081"
	ProxySecret        string
	InternalAuthSecret string
	HeaderPrefix       string // e.g. "X-Aegis" (matches Caddy global aegis.header_prefix)
	TLSMode            string // "" or "internal"
}

// RenderPanelSite renders `00-panel.caddy`. Access is ALWAYS strict require_and_verify mTLS.
func RenderPanelSite(opts RenderOptions) string {
	var b strings.Builder
	b.WriteString("# Managed by Aegis Panel — do not edit manually.\n")
	b.WriteString(opts.PanelDomain)
	b.WriteString(" {\n")
	writeTLSBlock(&b, opts.TLSMode, "require_and_verify")
	if opts.TLSMode != "internal" {
		b.WriteString("\theader Strict-Transport-Security \"max-age=31536000; includeSubDomains\"\n")
	}
	if len(opts.PanelGroups) == 0 {
		b.WriteString("\taegis\n")
	} else {
		b.WriteString("\taegis ")
		b.WriteString(strings.Join(opts.PanelGroups, " "))
		b.WriteString("\n")
	}
	b.WriteString("\treverse_proxy ")
	b.WriteString(opts.PanelUpstream)
	b.WriteString(" {\n")
	b.WriteString("\t\theader_up -X-Auth-Username\n")
	b.WriteString("\t\theader_up -X-Auth-Groups\n")
	b.WriteString("\t\theader_up -X-Proxy-Secret\n")
	b.WriteString("\t\theader_up X-Auth-Username {http.aegis.user}\n")
	b.WriteString("\t\theader_up X-Auth-Groups {http.aegis.groups}\n")
	b.WriteString(fmt.Sprintf("\t\theader_up X-Proxy-Secret %q\n", opts.ProxySecret))
	b.WriteString("\t}\n")
	b.WriteString("}\n")
	return b.String()
}

// RenderProjectsFile renders `10-projects.caddy` for all enabled managed projects.
func RenderProjectsFile(projects []store.Project, opts RenderOptions) string {
	var b strings.Builder
	b.WriteString("# Managed by Aegis Panel — do not edit manually.\n")
	sorted := make([]store.Project, 0, len(projects))
	for _, p := range projects {
		if p.Enabled {
			sorted = append(sorted, p)
		}
	}
	sort.Slice(sorted, func(i, j int) bool {
		return sorted[i].Domain < sorted[j].Domain
	})
	for _, p := range sorted {
		b.WriteString("\n")
		b.WriteString(RenderProjectBlock(p, opts, false))
	}
	return b.String()
}

// RenderProjectBlock renders a single managed project's Caddyfile site block.
// When redactSecret is true (for UI preview), the internal secret is replaced with "<redacted>".
func RenderProjectBlock(p store.Project, opts RenderOptions, redactSecret bool) string {
	var b strings.Builder
	b.WriteString(fmt.Sprintf("# Project: %s (%s)\n", sanitizeComment(p.Name), p.ID))
	b.WriteString(p.Domain)
	b.WriteString(" {\n")

	if p.AuthMode == "public" {
		if opts.TLSMode == "internal" {
			b.WriteString("\ttls internal\n")
		}
		// Even on public projects, strip spoofed incoming X-Aegis-* headers/trailers/Connection tokens.
		b.WriteString("\taegis {\n\t\tmode optional\n\t}\n")
		b.WriteString("\treverse_proxy ")
		b.WriteString(p.Upstream)
		b.WriteString("\n}\n")
		return b.String()
	}

	// Pure mTLS-only project: 100% in-process in Caddy, zero runtime dependency on panel-api.
	if p.MTLSEnabled && !p.UsersEnabled && !p.TokensEnabled {
		writeTLSBlock(&b, opts.TLSMode, "require_and_verify")
		if len(p.MTLSGroups) == 0 {
			b.WriteString("\taegis\n")
		} else {
			b.WriteString("\taegis {\n")
			b.WriteString("\t\tgroups ")
			b.WriteString(strings.Join(p.MTLSGroups, " "))
			b.WriteString("\n")
			matchMode := p.MTLSMatch
			if matchMode != "all" {
				matchMode = "any"
			}
			b.WriteString("\t\tmatch ")
			b.WriteString(matchMode)
			b.WriteString("\n\t}\n")
		}
		b.WriteString("\treverse_proxy ")
		b.WriteString(p.Upstream)
		b.WriteString("\n}\n")
		return b.String()
	}

	// Users and/or Tokens (with optional hybrid mTLS).
	if p.MTLSEnabled {
		writeTLSBlock(&b, opts.TLSMode, "verify_if_given")
	} else if opts.TLSMode == "internal" {
		b.WriteString("\ttls internal\n")
	}

	// Always run `aegis { mode optional }` first to strip spoofed X-Aegis-* headers/trailers/Connection/Trailer
	// and verify any presented client certificate.
	b.WriteString("\taegis {\n\t\tmode optional\n\t}\n")

	secret := opts.InternalAuthSecret
	if redactSecret {
		secret = "<redacted>"
	}
	projectID := p.ID
	if projectID == "" {
		projectID = "<project-id>"
	}

	prefix := strings.TrimSpace(opts.HeaderPrefix)
	if prefix == "" {
		prefix = "X-Aegis"
	}

	b.WriteString("\tforward_auth ")
	b.WriteString(opts.AuthUpstream)
	b.WriteString(" {\n")
	b.WriteString(fmt.Sprintf("\t\turi /internal/verify?project=%s\n", projectID))
	b.WriteString(fmt.Sprintf("\t\theader_up X-Aegis-Internal-Secret %q\n", secret))
	b.WriteString("\t\theader_up X-Aegis-Client-IP {client_ip}\n")
	// Always overwrite internal mTLS identity headers from Caddy's trusted `{http.aegis.*}`
	// replacer placeholders so custom global `aegis.header_prefix` values can never be spoofed.
	b.WriteString("\t\theader_up -X-Aegis-User\n")
	b.WriteString("\t\theader_up -X-Aegis-Groups\n")
	b.WriteString("\t\theader_up -X-Aegis-Scope\n")
	b.WriteString("\t\theader_up -X-Aegis-Serial\n")
	b.WriteString("\t\theader_up X-Aegis-User {http.aegis.user}\n")
	b.WriteString("\t\theader_up X-Aegis-Groups {http.aegis.groups}\n")
	b.WriteString("\t\theader_up X-Aegis-Scope {http.aegis.scope}\n")
	b.WriteString("\t\theader_up X-Aegis-Serial {http.aegis.serial}\n")
	b.WriteString(fmt.Sprintf("\t\tcopy_headers %s-Auth-Method %s-User %s-Groups %s-Scope %s-Serial X-Aegis-Strip-Auth\n",
		prefix, prefix, prefix, prefix, prefix))
	b.WriteString("\t}\n")

	// Strip Authorization only when Aegis consumed it (Basic Auth or Bearer token);
	// mTLS and Aegis-Token requests keep their upstream Authorization header intact.
	b.WriteString("\t@aegis_strip_auth header X-Aegis-Strip-Auth 1\n")
	b.WriteString("\trequest_header @aegis_strip_auth -Authorization\n")
	b.WriteString("\trequest_header -X-Aegis-Strip-Auth\n")

	b.WriteString("\treverse_proxy ")
	b.WriteString(p.Upstream)
	b.WriteString(" {\n")
	b.WriteString("\t\theader_up -Aegis-Token\n")
	b.WriteString("\t}\n")
	b.WriteString("}\n")
	return b.String()
}

func writeTLSBlock(b *strings.Builder, tlsMode, clientAuthMode string) {
	if tlsMode == "internal" {
		b.WriteString("\ttls internal {\n")
	} else {
		b.WriteString("\ttls {\n")
	}
	b.WriteString("\t\tclient_auth {\n")
	b.WriteString("\t\t\tmode ")
	b.WriteString(clientAuthMode)
	b.WriteString("\n")
	b.WriteString("\t\t\ttrust_pool aegis\n")
	b.WriteString("\t\t}\n")
	b.WriteString("\t}\n")
}

func sanitizeComment(s string) string {
	s = strings.ReplaceAll(s, "\r", " ")
	s = strings.ReplaceAll(s, "\n", " ")
	return strings.TrimSpace(s)
}
