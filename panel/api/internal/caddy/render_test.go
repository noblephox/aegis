package caddy

import (
	"strings"
	"testing"

	"github.com/noblephox/aegis/panel/api/internal/store"
)

// assertNoSetAndDeleteCollision parses indented sub-blocks (reverse_proxy, forward_auth)
// and verifies that no block contains both `header_up -<Name>` and `header_up <Name> ...`.
// In Caddy v2, HeaderOps.ApplyTo executes Set before Delete, so pairing both in one block
// silently strips the header that was just set.
func assertNoSetAndDeleteCollision(t *testing.T, rendered string) {
	t.Helper()

	type blockState struct {
		set map[string]bool
		del map[string]bool
	}
	var cur *blockState

	for _, rawLine := range strings.Split(rendered, "\n") {
		line := strings.TrimSpace(rawLine)
		if strings.HasPrefix(line, "reverse_proxy ") || strings.HasPrefix(line, "forward_auth ") {
			if strings.HasSuffix(line, "{") {
				cur = &blockState{set: map[string]bool{}, del: map[string]bool{}}
			}
			continue
		}
		if cur == nil {
			continue
		}
		if line == "}" {
			for name := range cur.set {
				if cur.del[name] {
					t.Fatalf("Caddy block sets and deletes the same header %q (Caddy applies Delete after Set):\n%s", name, rendered)
				}
			}
			cur = nil
			continue
		}
		if !strings.HasPrefix(line, "header_up ") {
			continue
		}
		fields := strings.Fields(line)
		if len(fields) < 2 {
			continue
		}
		target := fields[1]
		if strings.HasPrefix(target, "-") {
			cur.del[strings.ToLower(strings.TrimPrefix(target, "-"))] = true
		} else {
			cur.set[strings.ToLower(strings.TrimPrefix(target, "+"))] = true
		}
	}
}

func TestRenderPanelSiteHeaders(t *testing.T) {
	out := RenderPanelSite(RenderOptions{
		PanelDomain:   "aegis.example.com",
		PanelGroups:   []string{"admin"},
		PanelUpstream: "127.0.0.1:18080",
		ProxySecret:   "super-secret-value",
	})

	assertNoSetAndDeleteCollision(t, out)

	for _, want := range []string{
		"header_up X-Auth-Username {http.aegis.user}",
		"header_up X-Auth-Groups {http.aegis.groups}",
		`header_up X-Proxy-Secret "super-secret-value"`,
	} {
		if !strings.Contains(out, want) {
			t.Fatalf("RenderPanelSite missing %q:\n%s", want, out)
		}
	}
	for _, forbidden := range []string{
		"header_up -X-Auth-Username",
		"header_up -X-Auth-Groups",
		"header_up -X-Proxy-Secret",
	} {
		if strings.Contains(out, forbidden) {
			t.Fatalf("RenderPanelSite must not contain %q:\n%s", forbidden, out)
		}
	}
}

func TestRenderProjectBlockHybridHeaders(t *testing.T) {
	out := RenderProjectBlock(store.Project{
		ID:            "prj_0123456789abcdef",
		Name:          "API",
		Domain:        "api.example.com",
		Upstream:      "127.0.0.1:9000",
		Enabled:       true,
		AuthMode:      "protected",
		MTLSEnabled:   true,
		MTLSGroups:    []string{"admin"},
		MTLSMatch:     "any",
		UsersEnabled:  true,
		TokensEnabled: true,
	}, RenderOptions{
		AuthUpstream:       "127.0.0.1:18081",
		InternalAuthSecret: "internal-secret",
		HeaderPrefix:       "X-Aegis",
	}, false)

	assertNoSetAndDeleteCollision(t, out)

	for _, want := range []string{
		"header_up X-Aegis-User {http.aegis.user}",
		"header_up X-Aegis-Groups {http.aegis.groups}",
		"header_up X-Aegis-Scope {http.aegis.scope}",
		"header_up X-Aegis-Serial {http.aegis.serial}",
		"header_up -Aegis-Token",
	} {
		if !strings.Contains(out, want) {
			t.Fatalf("RenderProjectBlock missing %q:\n%s", want, out)
		}
	}
	for _, forbidden := range []string{
		"header_up -X-Aegis-User",
		"header_up -X-Aegis-Groups",
		"header_up -X-Aegis-Scope",
		"header_up -X-Aegis-Serial",
	} {
		if strings.Contains(out, forbidden) {
			t.Fatalf("RenderProjectBlock must not contain %q:\n%s", forbidden, out)
		}
	}
}
