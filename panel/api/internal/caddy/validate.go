package caddy

import (
	"fmt"
	"net"
	"net/url"
	"regexp"
	"strconv"
	"strings"
)

var (
	// Strict RFC 1035 / 1123 lowercase FQDN labels (no wildcards, no ports, no whitespace, no Caddyfile metachars).
	domainRe = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$`)

	// Subdomain label(s), e.g. "aegis" or "admin.aegis".
	subdomainRe = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$`)

	// Matches Rust CLI / caddy-aegis group name rule: ^[a-z0-9][a-z0-9._-]{0,63}$
	groupRe = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,63}$`)

	// Matches Rust CLI / caddy-aegis username/login rule: ^[a-zA-Z0-9][a-zA-Z0-9._@-]{0,127}$
	loginRe = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._@-]{0,127}$`)
)

// NormalizeDomain trims and lowercases a domain name.
func NormalizeDomain(s string) string {
	return strings.TrimSuffix(strings.ToLower(strings.TrimSpace(s)), ".")
}

// ValidateDomain enforces a strict FQDN with zero Caddyfile metacharacters.
func ValidateDomain(raw string) (string, error) {
	d := NormalizeDomain(raw)
	if len(d) < 3 || len(d) > 253 {
		return "", fmt.Errorf("domain must be 3..253 characters")
	}
	if !domainRe.MatchString(d) {
		return "", fmt.Errorf("invalid domain %q (must be a lowercase FQDN like app.example.com)", raw)
	}
	return d, nil
}

// ValidateSubdomain validates a non-empty subdomain prefix like "aegis".
func ValidateSubdomain(raw string) (string, error) {
	s := strings.Trim(strings.ToLower(strings.TrimSpace(raw)), ".")
	if s == "" || len(s) > 128 || !subdomainRe.MatchString(s) {
		return "", fmt.Errorf("invalid subdomain %q", raw)
	}
	return s, nil
}

// ValidateGroup validates an Aegis group name.
func ValidateGroup(g string) error {
	if !groupRe.MatchString(g) {
		return fmt.Errorf("invalid group %q (must match ^[a-z0-9][a-z0-9._-]{0,63}$)", g)
	}
	return nil
}

// NormalizeGroups validates, deduplicates, and returns a clean slice of group names.
func NormalizeGroups(groups []string) ([]string, error) {
	seen := make(map[string]struct{}, len(groups))
	out := make([]string, 0, len(groups))
	for _, raw := range groups {
		g := strings.TrimSpace(raw)
		if g == "" {
			continue
		}
		if err := ValidateGroup(g); err != nil {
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

// ValidateLogin validates a panel user login.
func ValidateLogin(login string) error {
	if !loginRe.MatchString(login) {
		return fmt.Errorf("invalid login %q (must start with alphanumeric and contain only letters, digits, '.', '_', '@', '-')", login)
	}
	return nil
}

// ValidateDisplayName validates a human-readable display name (project, user, or token).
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

// ValidateUpstream validates a reverse_proxy target such as:
//   - "127.0.0.1:10110"
//   - "localhost:8080"
//   - "[::1]:8080"
//   - "http://127.0.0.1:10110"
//   - "https://10.0.0.5:8443"
//
// Rejects paths, queries, fragments, credentials, whitespace, quotes, braces,
// and any characters that could inject Caddyfile directives.
func ValidateUpstream(raw string) (string, error) {
	u := strings.TrimSpace(raw)
	if u == "" || len(u) > 255 {
		return "", fmt.Errorf("upstream must be 1..255 characters")
	}
	// Reject any whitespace, control chars, or Caddyfile delimiters outright.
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
		return "", fmt.Errorf("upstream must include an explicit host and port (e.g. 127.0.0.1:10110)")
	}
	port, err := strconv.Atoi(portStr)
	if err != nil || port < 1 || port > 65535 {
		return "", fmt.Errorf("upstream port must be 1..65535")
	}
	if host == "" {
		return "", fmt.Errorf("upstream host must not be empty")
	}

	// Host must be a valid IP literal, "localhost", or strict hostname/service name.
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

// ValidateUpstreamSafe validates the upstream target and blocks self-exposure of
// Aegis Panel internal ports as well as unspecified, multicast, link-local, and cloud metadata targets.
func ValidateUpstreamSafe(raw string, blockedLoopbackPorts ...int) (string, error) {
	clean, err := ValidateUpstream(raw)
	if err != nil {
		return "", err
	}
	hostPort := clean
	if idx := strings.Index(hostPort, "://"); idx >= 0 {
		hostPort = hostPort[idx+3:]
	}
	host, portStr, err := net.SplitHostPort(hostPort)
	if err != nil {
		return "", err
	}
	port, _ := strconv.Atoi(portStr)
	lowerHost := strings.TrimSuffix(strings.ToLower(host), ".")
	ip := net.ParseIP(host)

	// Reject known cloud metadata hostnames outright.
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
					return fmt.Errorf("upstream cannot target Aegis Panel internal port %d", blocked)
				}
			}
		}
		return nil
	}

	if ip != nil {
		if err := checkIP(ip, host); err != nil {
			return "", err
		}
	} else {
		if lowerHost == "localhost" {
			for _, blocked := range blockedLoopbackPorts {
				if blocked > 0 && port == blocked {
					return "", fmt.Errorf("upstream cannot target Aegis Panel internal port %d", blocked)
				}
			}
		} else {
			// Best-effort DNS check for hostnames resolving to link-local / metadata / blocked loopback ports.
			if resolved, err := net.LookupIP(lowerHost); err == nil {
				for _, rip := range resolved {
					if err := checkIP(rip, lowerHost); err != nil {
						return "", err
					}
				}
			}
		}
	}
	return clean, nil
}
