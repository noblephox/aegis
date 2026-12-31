package caddy

import (
	"fmt"
	"net"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"github.com/noblephox/aegis/internal/store"
)

const nameRule = "use up to 63 small letters, digits, dots, dashes and underscores, and start with a letter or digit"

var (
	domainRe    = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$`)
	subdomainRe = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$`)
	identRe     = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,62}$`)
	pathPatRe   = regexp.MustCompile(`^/[a-zA-Z0-9._~:/@!$&()+*,-]{0,200}$`)
)

// NormalizeDomain trims and lowercases a domain name.
func NormalizeDomain(s string) string {
	return strings.TrimSuffix(strings.ToLower(strings.TrimSpace(s)), ".")
}

// ValidateDomain enforces a strict lowercase FQDN with zero Caddyfile metacharacters.
func ValidateDomain(raw string) (string, error) {
	d := NormalizeDomain(raw)
	if len(d) < 3 || len(d) > 253 {
		return "", fmt.Errorf("domain must be 3..253 characters")
	}
	if !domainRe.MatchString(d) {
		return "", fmt.Errorf("invalid domain %q: use a full name like app.example.com", raw)
	}
	return d, nil
}

// ValidateUsername validates a unified Aegis username (rejects reserved "root").
func ValidateUsername(raw string) (string, error) {
	u := strings.ToLower(strings.TrimSpace(raw))
	if u == store.ReservedRootActor {
		return "", fmt.Errorf("username %q is reserved for root CLI", store.ReservedRootActor)
	}
	if !identRe.MatchString(u) {
		return "", fmt.Errorf("invalid username %q: "+nameRule, raw)
	}
	return u, nil
}

// ValidateGroup validates an Aegis group name.
func ValidateGroup(raw string) (string, error) {
	g := strings.ToLower(strings.TrimSpace(raw))
	if !identRe.MatchString(g) {
		return "", fmt.Errorf("invalid group %q: "+nameRule, raw)
	}
	return g, nil
}

// NormalizeGroups validates, deduplicates, and returns a clean slice of group names.
func NormalizeGroups(groups []string) ([]string, error) {
	seen := make(map[string]struct{}, len(groups))
	out := make([]string, 0, len(groups))
	for _, raw := range groups {
		if strings.TrimSpace(raw) == "" {
			continue
		}
		g, err := ValidateGroup(raw)
		if err != nil {
			return nil, err
		}
		if _, ok := seen[g]; ok {
			continue
		}
		seen[g] = struct{}{}
		out = append(out, g)
	}
	return out, nil
}

// ValidateDisplayName validates a human-readable project name.
func ValidateDisplayName(name string) (string, error) {
	trimmed := strings.TrimSpace(name)
	if len(trimmed) == 0 || len(trimmed) > 120 {
		return "", fmt.Errorf("name must be 1..120 characters")
	}
	for _, r := range trimmed {
		if r < 0x20 || r == 0x7f {
			return "", fmt.Errorf("name must not contain control characters")
		}
	}
	return trimmed, nil
}

// ValidatePublicPath validates a Caddy path matcher pattern like `/webhook/*` or `/healthz`.
func ValidatePublicPath(raw string) (string, error) {
	p := strings.TrimSpace(raw)
	if p == "" || !pathPatRe.MatchString(p) {
		return "", fmt.Errorf("invalid public path %q (it starts with / and has no spaces, quotes or braces)", raw)
	}
	if p == "/" || strings.Trim(p, "/*") == "" {
		return "", fmt.Errorf("public path %q would bypass auth for the entire site; use --auth public instead", p)
	}
	if strings.Contains(p, "..") {
		return "", fmt.Errorf("public path %q must not contain '..'", p)
	}
	if strings.Contains(p, "//") || strings.Contains(p+"/", "/./") {
		return "", fmt.Errorf("public path %q must not contain '//' or '/./'", p)
	}
	return p, nil
}

const maxRules = 100

// NormalizeRules validates path rules and keeps their order.
func NormalizeRules(rules []store.PathRule) ([]store.PathRule, error) {
	if len(rules) > maxRules {
		return nil, fmt.Errorf("a project can have up to %d path rules", maxRules)
	}
	seen := map[string]bool{}
	out := make([]store.PathRule, 0, len(rules))
	for _, r := range rules {
		var err error
		if r.Path, err = validateRulePath(r.Path); err != nil {
			return nil, err
		}
		if key := strings.ToLower(r.Path); seen[key] {
			return nil, fmt.Errorf("there are two rules for %s", r.Path)
		} else {
			seen[key] = true
		}
		switch r.Access {
		case store.AccessAnyone:
			if r.Path, err = ValidatePublicPath(r.Path); err != nil {
				return nil, err
			}
			r.Groups = []string{}
		case store.AccessGroups:
			// Caddy's "*" stops at a slash unless it is the last character.
			if strings.Contains(strings.TrimSuffix(r.Path, "*"), "*") {
				return nil, fmt.Errorf("path %q: in a rule for groups, * can only be at the end", r.Path)
			}
			if r.Groups, err = NormalizeGroups(r.Groups); err != nil {
				return nil, err
			}
			sort.Strings(r.Groups)
		default:
			return nil, fmt.Errorf("the access of %s must be groups or anyone", r.Path)
		}
		out = append(out, r)
	}
	return out, nil
}

func validateRulePath(raw string) (string, error) {
	p := strings.TrimSpace(raw)
	switch {
	case !pathPatRe.MatchString(p):
		return "", fmt.Errorf("invalid path %q: start with /, then use up to 200 letters, digits and . _ ~ - : @ ! $ & ( ) + , *", raw)
	case p != "/" && strings.Trim(p, "/*") == "":
		return "", fmt.Errorf("%q is everything: set who may open all other paths instead", p)
	case strings.Contains(p, "..") || strings.Contains(p, "//") || strings.Contains(p+"/", "/./"):
		return "", fmt.Errorf("path %q must not contain '..', '//' or '/./'", p)
	}
	return p, nil
}

// NormalizePublicPaths validates and deduplicates public path patterns.
func NormalizePublicPaths(paths []string) ([]string, error) {
	seen := make(map[string]struct{}, len(paths))
	out := make([]string, 0, len(paths))
	for _, raw := range paths {
		if strings.TrimSpace(raw) == "" {
			continue
		}
		p, err := ValidatePublicPath(raw)
		if err != nil {
			return nil, err
		}
		if _, ok := seen[p]; ok {
			continue
		}
		seen[p] = struct{}{}
		out = append(out, p)
	}
	return out, nil
}

// ValidateUpstream validates a reverse_proxy target (host:port or http(s)://host:port).
func ValidateUpstream(raw string) (string, error) {
	u := strings.TrimSpace(raw)
	if u == "" || len(u) > 255 {
		return "", fmt.Errorf("upstream must be 1..255 characters")
	}
	for _, r := range u {
		if r <= 0x20 || r == 0x7f || strings.ContainsRune(`"'{}#\;$`+"`", r) {
			return "", fmt.Errorf("upstream contains forbidden characters")
		}
	}

	scheme := ""
	hostPort := u
	if strings.Contains(u, "://") {
		parsed, err := url.Parse(u)
		if err != nil {
			return "", fmt.Errorf("invalid upstream URL: %w", err)
		}
		if parsed.Scheme != "http" && parsed.Scheme != "https" {
			return "", fmt.Errorf("upstream scheme must be http or https")
		}
		if parsed.User != nil || parsed.Path != "" || parsed.RawQuery != "" || parsed.Fragment != "" {
			return "", fmt.Errorf("upstream must be host:port or http(s)://host:port without path, query, or credentials")
		}
		scheme = parsed.Scheme
		hostPort = parsed.Host
	}

	host, portStr, err := net.SplitHostPort(hostPort)
	if err != nil {
		return "", fmt.Errorf("upstream must include an explicit host and port (e.g. 127.0.0.1:3000)")
	}
	port, err := strconv.Atoi(portStr)
	if err != nil || port < 1 || port > 65535 {
		return "", fmt.Errorf("upstream port must be 1..65535")
	}
	if host == "" {
		return "", fmt.Errorf("upstream host must not be empty")
	}
	if net.ParseIP(host) == nil && host != "localhost" {
		if !subdomainRe.MatchString(strings.ToLower(host)) {
			return "", fmt.Errorf("invalid upstream host %q", host)
		}
	}

	cleanHostPort := net.JoinHostPort(host, strconv.Itoa(port))
	if scheme != "" {
		return scheme + "://" + cleanHostPort, nil
	}
	return cleanHostPort, nil
}

// ValidateUpstreamSafe validates the upstream target and blocks cloud metadata, unspecified,
// multicast, link-local, and Aegis daemon internal loopback ports.
func ValidateUpstreamSafe(raw string, blockedLoopbackPorts ...int) (string, error) {
	clean, err := ValidateUpstream(raw)
	if err != nil {
		return "", err
	}
	host, port := splitUpstreamHostPort(clean)
	lowerHost := strings.TrimSuffix(strings.ToLower(host), ".")
	ip := net.ParseIP(host)

	if lowerHost == "metadata" || lowerHost == "metadata.google.internal" || lowerHost == "metadata.goog" || strings.HasSuffix(lowerHost, ".metadata.google.internal") {
		return "", fmt.Errorf("upstream targeting cloud metadata host %q is not allowed", host)
	}

	checkIP := func(candidate net.IP, label string) error {
		if candidate == nil {
			return nil
		}
		if candidate.IsUnspecified() || candidate.IsMulticast() || candidate.IsLinkLocalUnicast() || candidate.IsLinkLocalMulticast() {
			return fmt.Errorf("upstream targeting %s (%s) is not allowed", label, candidate.String())
		}
		if candidate.IsLoopback() {
			for _, blocked := range blockedLoopbackPorts {
				if blocked > 0 && port == blocked {
					return fmt.Errorf("upstream cannot target Aegis internal port %d", blocked)
				}
			}
		}
		return nil
	}

	if ip != nil {
		if err := checkIP(ip, host); err != nil {
			return "", err
		}
	} else if lowerHost == "localhost" {
		for _, blocked := range blockedLoopbackPorts {
			if blocked > 0 && port == blocked {
				return "", fmt.Errorf("upstream cannot target Aegis internal port %d", blocked)
			}
		}
	} else if resolved, err := net.LookupIP(lowerHost); err == nil {
		for _, rip := range resolved {
			if err := checkIP(rip, lowerHost); err != nil {
				return "", err
			}
		}
	}
	return clean, nil
}

// IsLoopbackUpstream reports whether the validated upstream targets loopback (127.0.0.0/8, ::1, localhost).
func IsLoopbackUpstream(upstream string) bool {
	host, _ := splitUpstreamHostPort(upstream)
	lower := strings.TrimSuffix(strings.ToLower(host), ".")
	if lower == "localhost" {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func splitUpstreamHostPort(clean string) (string, int) {
	hp := clean
	if idx := strings.Index(hp, "://"); idx >= 0 {
		hp = hp[idx+3:]
	}
	host, portStr, err := net.SplitHostPort(hp)
	if err != nil {
		return "", 0
	}
	port, _ := strconv.Atoi(portStr)
	return host, port
}
