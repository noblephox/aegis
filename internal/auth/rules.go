package auth

import (
	"net/url"
	"path"
	"regexp"
	"strings"

	"github.com/noblephox/aegis/internal/store"
)

// UnclearPath matches a raw request path that an app may read differently from
// Caddy, which matches the decoded and cleaned one but passes on the raw one.
// Such a path never counts as public, and has to pass every rule. In order: no
// slash at the start (Caddy sees no path then, some apps add the slash); dot
// segments; doubled slashes; backslashes; path parameters (/a/..;/b); an encoded
// # % . / ; ? or \, or a control character; overlong UTF-8, another way to spell
// ASCII.
const UnclearPath = `(?i)^([^/]|$)|^[^?]*(/\.\.?(/|%20|\?|$)|//|\\|;|%2[35ef]|%3[bf]|%5c|%[01]|%7f|%c[01]|%e0%[89]|%f0%8)`

var unclearPath = regexp.MustCompile(UnclearPath)

// RulePatterns are the Caddy path patterns that a rule stands for. For groups,
// /admin and /admin/* are the same: the page and all below it. Either pattern
// alone would leave the other half to everybody else, and many apps show one
// page at /admin and at /admin/.
func RulePatterns(r store.PathRule) []string {
	bare, below := strings.CutSuffix(r.Path, "/*")
	if r.Access == store.AccessAnyone || r.Path == "/" || !below && strings.HasSuffix(r.Path, "*") {
		return []string{r.Path}
	}
	bare = strings.TrimSuffix(bare, "/")
	return []string{bare, bare + "/*"}
}

func ruleCovers(r store.PathRule, clean string) bool {
	for _, p := range RulePatterns(r) {
		if matchPath(strings.ToLower(p), clean) {
			return true
		}
	}
	return false
}

// matchPath is Caddy's path matcher, for a pattern in lower case that starts
// with a slash.
func matchPath(pattern, clean string) bool {
	if prefix, ok := strings.CutSuffix(pattern, "*"); ok && !strings.Contains(prefix, "*") {
		return strings.HasPrefix(clean, prefix)
	}
	ok, err := path.Match(pattern, clean)
	return ok && err == nil
}

// Gate is what a request has to pass: each of the group lists.
type Gate struct {
	all    [][]string
	strict bool // the first list is of a project whose groups are all needed
	// Rule is the path of the one rule that decides, "" when it is not one.
	Rule string
}

// GateFor finds the first rule for a request. uri is as the visitor sent it.
//
// Caddy lets the paths for anyone through by itself. One that ends up here all
// the same was read in two ways, so like an unclear one it has to pass
// everything.
func GateFor(p *store.Project, uri string) Gate {
	rest := Gate{all: [][]string{p.Groups}, strict: p.GroupsMatch == store.MatchAll}
	if len(p.Rules) == 0 && p.RestAccess != store.AccessAnyone {
		return rest
	}
	raw, _, _ := strings.Cut(uri, "?")
	clean, err := url.PathUnescape(raw)
	if strings.HasPrefix(raw, "/") && err == nil && !unclearPath.MatchString(uri) {
		clean = strings.ToLower(clean)
		for _, r := range p.Rules {
			if !ruleCovers(r, clean) {
				continue
			}
			if r.Access == store.AccessAnyone {
				return everything(p, rest)
			}
			return Gate{all: [][]string{r.Groups}, Rule: r.Path}
		}
		if p.RestAccess != store.AccessAnyone {
			return rest
		}
	}
	return everything(p, rest)
}

func everything(p *store.Project, rest Gate) Gate {
	g := Gate{}
	if p.RestAccess != store.AccessAnyone {
		g = rest
	}
	for _, r := range p.Rules {
		if r.Access != store.AccessAnyone {
			g.all = append(g.all, r.Groups)
		}
	}
	return g
}

// Admits reports whether u passes. Without any list nobody does.
func (g Gate) Admits(u *store.User) bool {
	if u == nil || !u.Enabled || len(g.all) == 0 {
		return false
	}
	for i, groups := range g.all {
		if !admits(u, groups, g.strict && i == 0) {
			return false
		}
	}
	return true
}

func admits(u *store.User, groups []string, all bool) bool {
	n := 0
	for _, g := range groups {
		if u.HasGroup(g) {
			n++
		}
	}
	return n > 0 && (!all || n == len(groups))
}

// IsAuthorized reports whether u may open what no rule of p names.
func IsAuthorized(u *store.User, p *store.Project) bool {
	return u != nil && p != nil && u.Enabled && p.RestAccess != store.AccessAnyone &&
		admits(u, p.Groups, p.GroupsMatch == store.MatchAll)
}

// OpensSome lists the parts of a protected p that u may open: "*" and the paths
// of rules for groups.
func OpensSome(u *store.User, p *store.Project) []string {
	var out []string
	if IsAuthorized(u, p) {
		out = append(out, "*")
	}
	if u == nil || !u.Enabled {
		return out
	}
	for _, r := range p.Rules {
		if r.Access != store.AccessAnyone && admits(u, r.Groups, false) {
			out = append(out, r.Path)
		}
	}
	return out
}
