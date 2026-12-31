package api

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/noblephox/aegis/internal/store"
)

func asJSON(v any) string { raw, _ := json.Marshal(v); return string(raw) }

func TestDefaultGroups(t *testing.T) {
	l := newLab(t)
	l.do(200, "PUT", "/groups/dev", `{"default_projects":true}`)
	if a := l.lastAudit(); a != `group.update {"default_projects":{"from":false,"to":true}}` {
		t.Fatal(a)
	}
	l.do(200, "PUT", "/groups/dev", `{"description":"Developers"}`)
	if g := l.do(200, "GET", "/groups/dev", "")["group"].(map[string]any); g["default_projects"] != true || g["default_users"] != false {
		t.Fatalf("%v", g)
	}
	user := func(name, groups string) string {
		return asJSON(l.do(201, "POST", "/users", `{"username":"`+name+`"`+groups+`}`)["user"].(map[string]any)["groups"])
	}
	if a, b := user("ann", ""), user("ben", `,"groups":[]`); a != `["everyone"]` || b != `[]` {
		t.Fatal(a, b)
	}
	p := l.do(201, "POST", "/projects", `{"name":"A","upstream":"127.0.0.1:3000","sso_enabled":true}`)["project"].(map[string]any)
	if g := asJSON(p["groups"]); g != `["dev","everyone"]` {
		t.Fatal(g)
	}
	p = l.do(201, "POST", "/projects", `{"name":"B","upstream":"127.0.0.1:3000","sso_enabled":true,"groups":[]}`)["project"].(map[string]any)
	if g := asJSON(p["groups"]); g != `[]` {
		t.Fatal(g)
	}
}

func TestPathRules(t *testing.T) {
	l := newLab(t)
	l.do(201, "POST", "/projects", `{"name":"A","domain":"a.example.com","upstream":"127.0.0.1:3000","token_enabled":true,"rules":[
		{"path":"/admin/*","access":"groups","groups":["ops","dev"]},{"path":"/hook","access":"anyone"}]}`)
	rules := func() string {
		return asJSON(ruleWords(mustRules(t, l.do(200, "GET", "/projects/A", "")["project"].(map[string]any)["rules"])))
	}
	if r := rules(); r != `["/admin/* dev,ops","/hook anyone"]` {
		t.Fatal(r)
	}
	// An older client saves what it knows, and adds a path.
	l.do(200, "PUT", "/projects/A", `{"public_paths":["/hook"],"note":"n"}`)
	l.do(200, "PUT", "/projects/A", `{"public_paths":["/hook","/new"]}`)
	if r := rules(); r != `["/new anyone","/admin/* dev,ops","/hook anyone"]` {
		t.Fatal(r)
	}
	forced := l.forced.Load()
	l.do(200, "PUT", "/projects/A", `{"rules":[{"path":"/hook","access":"anyone"},{"path":"/admin/*","access":"groups","groups":["ops","dev"]}]}`)
	if l.forced.Load() == forced {
		t.Fatal("open connections were not closed")
	}
	if a := l.lastAudit(); !strings.Contains(a, `"rules":{"from":["/new anyone","/admin/* dev,ops","/hook anyone"],"to":["/hook anyone","/admin/* dev,ops"]}`) {
		t.Fatal(a)
	}
	l.do(200, "PUT", "/projects/A", `{"rest_access":"anyone"}`)
	for _, bad := range []string{
		`{"rules":[]}`, // the rest is for anyone: nothing would be left to guard
		`{"rules":[{"path":"/x","access":"groups","groups":["nobody-made-it"]}]}`,
		`{"rules":[{"path":"/x"}]}`, `{"rest_access":"some"}`,
	} {
		l.do(400, "PUT", "/projects/A", bad)
	}
	l.do(200, "PUT", "/projects/A", `{"auth_mode":"public"}`)
	if r := rules(); r != `[]` {
		t.Fatal("a public project keeps rules", r)
	}
	l.do(200, "PUT", "/projects/A", `{"auth_mode":"protected","token_enabled":true}`)
	p, err := l.store.GetProjectByNameOrDomain(context.Background(), "A")
	if err != nil || l.store.SetPanelProjectID(context.Background(), p.ID) != nil {
		t.Fatal(err)
	}
	l.do(400, "PUT", "/projects/A", `{"rules":[{"path":"/x","access":"groups","groups":["ops"]}]}`)
}

func mustRules(t *testing.T, v any) []store.PathRule {
	t.Helper()
	var out []store.PathRule
	if err := json.Unmarshal([]byte(asJSON(v)), &out); err != nil {
		t.Fatal(err)
	}
	return out
}
