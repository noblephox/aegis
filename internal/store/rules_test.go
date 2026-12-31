package store

import (
	"context"
	"path/filepath"
	"reflect"
	"slices"
	"testing"
)

func TestRulesSurviveAnOlderVersion(t *testing.T) {
	ctx := context.Background()
	file := filepath.Join(t.TempDir(), "a.db")
	open := func() *Store {
		st, err := Open(file)
		if err != nil {
			t.Fatal(err)
		}
		return st
	}
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	st := open()
	_, err := st.CreateGroup(ctx, "ops", "")
	must(err)
	rules := []PathRule{
		{"/health", AccessAnyone, []string{}}, {"/admin/*", AccessGroups, []string{"everyone", "ops"}},
		{"/none", AccessGroups, []string{}}, {"/late", AccessAnyone, []string{}},
	}
	p, err := st.CreateProject(ctx, ProjectInput{Name: "x", Domains: []string{"x.example.com"}, Upstream: "127.0.0.1:1", AuthMode: AuthModeProtected, TokenEnabled: true, Rules: rules, RestAccess: AccessAnyone})
	must(err)
	if !reflect.DeepEqual(p.Rules, rules) || p.RestAccess != AccessAnyone || !slices.Equal(p.PublicPaths, []string{"/health", "/late"}) {
		t.Fatalf("%+v", p)
	}
	legacy := func() []string {
		out, err := queryStrings(ctx, st.db, `SELECT pattern FROM project_public_paths ORDER BY pattern`)
		must(err)
		return out
	}
	if got := legacy(); !slices.Equal(got, []string{"/health"}) {
		t.Fatalf("an older version would open %v", got)
	}
	// It adds paths, two of which have a rule here, and takes one away. It also
	// deletes a group without knowing the rules.
	_, err = st.CreateGroup(ctx, "gone", "")
	must(err)
	_, err = st.pool.Exec(`INSERT INTO project_rule_groups VALUES (?, 1, 'gone'); DELETE FROM groups WHERE name = 'gone'`, p.ID)
	must(err)
	_, err = st.pool.Exec(`DELETE FROM project_public_paths; INSERT INTO project_public_paths VALUES (?1, '/new'), (?1, '/late'), (?1, '/none')`, p.ID)
	must(err)
	must(st.Close())
	st = open()
	defer st.Close()
	p, err = st.GetProjectByID(ctx, p.ID)
	must(err)
	if want := append([]PathRule{{"/late", AccessAnyone, []string{}}, {"/new", AccessAnyone, []string{}}}, rules[1:3]...); !reflect.DeepEqual(p.Rules, want) {
		t.Fatalf("rules %+v", p.Rules)
	}

	g, err := st.GetGroup(ctx, "ops")
	must(err)
	if !slices.Equal(g.Projects, []string{"x"}) || st.DeleteGroup(ctx, "ops", false) == nil {
		t.Fatal("a group in a rule is in use")
	}
	must(st.DeleteGroup(ctx, "ops", true))
	p, err = st.GetProjectByID(ctx, p.ID)
	must(err)
	if !slices.Equal(p.Rules[2].Groups, []string{"everyone"}) {
		t.Fatalf("rules %+v", p.Rules)
	}
}

func TestEveryoneIsMadeOnce(t *testing.T) {
	ctx := context.Background()
	file := filepath.Join(t.TempDir(), "a.db")
	st, err := Open(file)
	if err != nil {
		t.Fatal(err)
	}
	// As it was before the update.
	for _, q := range []string{`DELETE FROM groups`, `DELETE FROM settings WHERE key = 'everyone_made'`,
		`INSERT INTO users(username, enabled, note, created_at, updated_at) VALUES ('alice', 1, '', '', '')`,
		`INSERT INTO projects(name, domain, upstream, auth_mode, created_at, updated_at) VALUES ('p', 'p.example.com', '127.0.0.1:1', 'protected', '', '')`} {
		if _, err := st.pool.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	again := func() {
		t.Helper()
		_ = st.Close()
		if st, err = Open(file); err != nil {
			t.Fatal(err)
		}
	}
	again()
	g, err := st.GetGroup(ctx, EveryoneGroup)
	if err != nil || !slices.Equal(g.Users, []string{"alice"}) || len(g.Projects) != 0 {
		t.Fatalf("%+v %v", g, err)
	}
	if err := st.DeleteGroup(ctx, EveryoneGroup, true); err != nil {
		t.Fatal(err)
	}
	again()
	defer st.Close()
	if _, err := st.GetGroup(ctx, EveryoneGroup); err == nil {
		t.Fatal("a deleted group came back")
	}
}
