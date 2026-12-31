package auth

import (
	"testing"

	"github.com/noblephox/aegis/internal/store"
)

func TestGateTakesTheFirstRule(t *testing.T) {
	groups := func(path string, g ...string) store.PathRule {
		return store.PathRule{Path: path, Access: store.AccessGroups, Groups: g}
	}
	anyone := func(path string) store.PathRule { return store.PathRule{Path: path, Access: store.AccessAnyone} }
	p := &store.Project{Groups: []string{"everyone"}, Rules: []store.PathRule{
		groups("/api/admin/*", "ops"), groups("/api/*", "dev"), groups("/closed/*"), anyone("/hook/*"), groups("/hook/admin", "ops"), groups("/set", "ops"), groups("/pre*", "ops"),
	}}
	user := func(g ...string) *store.User { return &store.User{Enabled: true, Groups: g} }
	all, dev, ops, both := user("everyone"), user("everyone", "dev"), user("everyone", "ops"), user("everyone", "dev", "ops")
	for _, c := range []struct {
		uri                 string
		all, dev, ops, both bool
	}{
		{"/", true, true, true, true},
		{"/x?y=/api/admin/", true, true, true, true},
		{"/api", false, true, false, true},
		{"/api/x", false, true, false, true},
		{"/API/x", false, true, false, true},
		{"/%61pi/x", false, true, false, true},
		{"/apis", true, true, true, true},
		{"/api/admin", false, false, true, true},
		{"/api/admin/x?q", false, false, true, true},
		{"/closed", false, false, false, false},
		{"/set/", false, false, true, true},
		{"/set/a/b", false, false, true, true},
		{"/sets", true, true, true, true},
		{"/prefix/x", false, false, true, true},
		// Read in two ways: everything has to be passed, and /closed is for nobody.
		{"/hook/x", false, false, false, false},
		{"/x/../api/admin", false, false, false, false},
		{"//api/x", false, false, false, false},
		{"/x/..;/api", false, false, false, false},
		{"/api%2fadmin", false, false, false, false},
		{"/x%", false, false, false, false},
		{"", false, false, false, false},
		{"x:api/x", false, false, false, false},
	} {
		g := GateFor(p, c.uri)
		for i, u := range []*store.User{all, dev, ops, both} {
			if want := []bool{c.all, c.dev, c.ops, c.both}[i]; g.Admits(u) != want {
				t.Errorf("%q, %v: %v, want %v", c.uri, u.Groups, !want, want)
			}
		}
	}

	p = &store.Project{Groups: []string{"everyone"}, RestAccess: store.AccessAnyone, Rules: []store.PathRule{groups("/admin/*", "ops")}}
	for uri, want := range map[string][2]bool{"/admin": {false, true}, "/x/../admin": {false, true}, "/x": {false, true}} {
		if g := GateFor(p, uri); g.Admits(all) != want[0] || g.Admits(ops) != want[1] {
			t.Errorf("open rest, %q: %v %v", uri, g.Admits(all), g.Admits(ops))
		}
	}
	off := user("ops")
	off.Enabled = false
	if GateFor(p, "/admin").Admits(off) || GateFor(p, "/admin").Admits(nil) {
		t.Error("a disabled user or nobody was let in")
	}

	strict := &store.Project{Groups: []string{"dev", "ops"}, GroupsMatch: store.MatchAll, Rules: []store.PathRule{groups("/x", "dev", "none")}}
	if GateFor(strict, "/").Admits(dev) || !GateFor(strict, "/").Admits(both) || !GateFor(strict, "/x").Admits(dev) {
		t.Error("all groups are needed for the rest, one for a rule")
	}
}
