package store

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestStoreUnifiedIdentityAndConstraints(t *testing.T) {
	ctx := context.Background()
	st, err := Open(filepath.Join(t.TempDir(), "aegis.db"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer st.Close()

	mutations := 0
	st.SetOnMutate(func() { mutations++ })

	// Reserved root user cannot be created in DB.
	if _, err := st.CreateUser(ctx, "root", []string{"sudo"}, true, ""); err == nil {
		t.Fatal("expected error creating reserved 'root' user")
	}

	// Create CA key.
	now := time.Now().UTC()
	caKey, err := st.InsertCAKey(ctx, CARoleActive, "CERT1", "/tmp/ca1.key", "fp1", "01", now, now.Add(time.Hour))
	if err != nil {
		t.Fatalf("InsertCAKey: %v", err)
	}

	// Fresh database starts with the group for all.
	initialGroups, err := st.ListGroups(ctx)
	if err != nil || len(initialGroups) != 1 || initialGroups[0].Name != EveryoneGroup || !initialGroups[0].DefaultUsers || !initialGroups[0].DefaultProjects {
		t.Fatalf("initial groups %+v (%v)", initialGroups, err)
	}

	// Assigning an unknown group fails with ErrGroupNotFound.
	if _, err := st.CreateUser(ctx, "alice", []string{"ops"}, true, ""); !errors.Is(err, ErrGroupNotFound) {
		t.Fatalf("expected ErrGroupNotFound for unknown group, got %v", err)
	}

	// Create first-class groups first.
	if _, err := st.CreateGroup(ctx, "ops", "Operations"); err != nil {
		t.Fatalf("CreateGroup ops: %v", err)
	}
	if _, err := st.CreateGroup(ctx, "sudo", "Admins"); err != nil {
		t.Fatalf("CreateGroup sudo: %v", err)
	}

	// Create user with groups.
	u, err := st.CreateUser(ctx, "alice", []string{"ops", "sudo"}, true, "admin user")
	if err != nil {
		t.Fatalf("CreateUser: %v", err)
	}
	if !u.IsSudo() || len(u.Groups) != 2 {
		t.Fatalf("unexpected groups: %+v", u.Groups)
	}

	// Deleting a group in use is rejected without force, allowed with force.
	if err := st.DeleteGroup(ctx, "ops", false); !errors.Is(err, ErrGroupInUse) {
		t.Fatalf("expected ErrGroupInUse deleting assigned group, got %v", err)
	}
	if err := st.DeleteGroup(ctx, "ops", true); err != nil {
		t.Fatalf("force DeleteGroup ops: %v", err)
	}
	uReloaded, _ := st.GetUserByUsername(ctx, "alice")
	if len(uReloaded.Groups) != 1 || uReloaded.Groups[0] != "sudo" {
		t.Fatalf("expected ops removed from alice after force delete, got %+v", uReloaded.Groups)
	}

	// Users can also be created with zero groups.
	noGrp, err := st.CreateUser(ctx, "nobody", nil, true, "")
	if err != nil || len(noGrp.Groups) != 0 {
		t.Fatalf("CreateUser with zero groups: %v %+v", err, noGrp)
	}

	// 0..1 mTLS constraint: second insert without allowReplace fails with ErrConflict.
	if err := st.SetUserMTLS(ctx, u.ID, caKey.ID, "s1", "fp-a", "PEM1", now, now.Add(time.Hour), false); err != nil {
		t.Fatalf("SetUserMTLS #1: %v", err)
	}
	if err := st.SetUserMTLS(ctx, u.ID, caKey.ID, "s2", "fp-b", "PEM2", now, now.Add(time.Hour), false); !errors.Is(err, ErrConflict) {
		t.Fatalf("expected ErrConflict on duplicate mTLS without replace, got %v", err)
	}
	// Rotate replaces in place.
	if err := st.SetUserMTLS(ctx, u.ID, caKey.ID, "s2", "fp-b", "PEM2", now, now.Add(time.Hour), true); err != nil {
		t.Fatalf("SetUserMTLS rotate: %v", err)
	}
	if _, _, err := st.FindUserByMTLSFingerprint(ctx, "fp-a"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected old fingerprint fp-a to be gone, got %v", err)
	}
	found, _, err := st.FindUserByMTLSFingerprint(ctx, "fp-b")
	if err != nil || found.Username != "alice" {
		t.Fatalf("FindUserByMTLSFingerprint(fp-b): %v, %+v", err, found)
	}

	// 0..1 Token constraint.
	if err := st.SetUserToken(ctx, u.ID, "aeg_1234", "hash1", nil, false); err != nil {
		t.Fatalf("SetUserToken #1: %v", err)
	}
	if err := st.SetUserToken(ctx, u.ID, "aeg_5678", "hash2", nil, false); !errors.Is(err, ErrConflict) {
		t.Fatalf("expected ErrConflict on duplicate token, got %v", err)
	}

	// SSO + sessions + password rotation invalidates sessions.
	if err := st.SetUserSSO(ctx, u.ID, "argon2hash1"); err != nil {
		t.Fatalf("SetUserSSO: %v", err)
	}
	if _, err := st.CreateSSOSession(ctx, u.ID, "sesshash1", "Mozilla", "1.2.3.4", now.Add(time.Hour)); err != nil {
		t.Fatalf("CreateSSOSession: %v", err)
	}
	if err := st.SetUserSSO(ctx, u.ID, "argon2hash2"); err != nil {
		t.Fatalf("SetUserSSO rotate: %v", err)
	}
	if _, _, err := st.FindUserBySessionHash(ctx, "sesshash1", now); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected session revoked on password rotation, got %v", err)
	}

	// Planned CA rotation keeps old CA retiring, then finish cascades remaining certs.
	ca2, _, err := st.RotateCAStart(ctx, "CERT2", "/tmp/ca2.key", "fp2", "02", now, now.Add(2*time.Hour))
	if err != nil || ca2.Role != CARoleActive {
		t.Fatalf("RotateCAStart: %v, %+v", err, ca2)
	}
	keys, _ := st.ListCAKeys(ctx)
	if len(keys) != 2 {
		t.Fatalf("expected 2 CA keys during grace period, got %d", len(keys))
	}
	removed, err := st.RotateCAFinish(ctx)
	if err != nil || len(removed) != 1 {
		t.Fatalf("RotateCAFinish: %v, removed=%d", err, len(removed))
	}
	if _, _, err := st.FindUserByMTLSFingerprint(ctx, "fp-b"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected cert signed by retired CA to be cascaded, got %v", err)
	}

	if mutations == 0 {
		t.Fatal("expected mutation callback to have fired")
	}
}

func TestMigrateProxySecretsFromAshyColumns(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	// The projects table as it was when only "Ashy" projects had a secret.
	_, err = db.Exec(`CREATE TABLE projects (
		id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, domain TEXT NOT NULL UNIQUE,
		upstream TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, is_system_panel INTEGER NOT NULL DEFAULT 0,
		auth_mode TEXT NOT NULL, mtls_enabled INTEGER NOT NULL DEFAULT 0, sso_enabled INTEGER NOT NULL DEFAULT 0,
		token_enabled INTEGER NOT NULL DEFAULT 0, groups_match TEXT NOT NULL DEFAULT 'any',
		ashy_enabled INTEGER NOT NULL DEFAULT 0, ashy_proxy_secret TEXT NOT NULL DEFAULT '',
		note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
	INSERT INTO projects(name, domain, upstream, auth_mode, ashy_enabled, ashy_proxy_secret, created_at, updated_at)
		VALUES ('Ashy', 'a.example.com', '127.0.0.1:1', 'protected', 1, 'kept', 'x', 'x'),
		       ('Plain', 'b.example.com', '127.0.0.1:2', 'public', 0, '', 'x', 'x');`)
	if err != nil {
		t.Fatal(err)
	}
	_ = db.Close()

	st, err := Open(path)
	if err != nil {
		t.Fatalf("open old db: %v", err)
	}
	defer st.Close()
	ctx := context.Background()
	a, err := st.GetProjectByDomain(ctx, "a.example.com")
	if err != nil || a.ProxySecret != "kept" {
		t.Fatalf("existing secret not kept: %+v %v", a, err)
	}
	b, err := st.GetProjectByDomain(ctx, "b.example.com")
	if err != nil || len(b.ProxySecret) != 64 {
		t.Fatalf("missing secret not generated: %+v %v", b, err)
	}
	// Opening again changes nothing.
	_ = st.Close()
	st2, err := Open(path)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer st2.Close()
	b2, _ := st2.GetProjectByDomain(ctx, "b.example.com")
	if b2.ProxySecret != b.ProxySecret {
		t.Fatal("secret regenerated on reopen")
	}
}

func TestAuditRetentionTTLAndMaxSize(t *testing.T) {
	ctx := context.Background()
	st, err := Open(filepath.Join(t.TempDir(), "aegis.db"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer st.Close()

	now := time.Now().UTC()
	oldTS := now.Add(-100 * 24 * time.Hour).Format(time.RFC3339Nano)
	newTS := now.Add(-1 * time.Hour).Format(time.RFC3339Nano)

	if _, err := st.db.ExecContext(ctx, `
		INSERT INTO audit_log(timestamp, actor, action, target_type, target_id, details_json)
		VALUES (?, 'root', 'old.event', 'test', '1', '{}'),
		       (?, 'root', 'new.event', 'test', '2', '{}')`, oldTS, newTS); err != nil {
		t.Fatal(err)
	}

	deleted, err := st.PruneAudit(ctx, now, 30, 50)
	if err != nil || deleted != 1 {
		t.Fatalf("PruneAudit TTL: deleted=%d err=%v", deleted, err)
	}
	entries, err := st.ListAudit(ctx, "", 10)
	if err != nil || len(entries) != 1 || entries[0].Action != "new.event" {
		t.Fatalf("unexpected remaining audit entries: %+v (%v)", entries, err)
	}
	stats, err := st.AuditStats(ctx)
	if err != nil || stats.Count != 1 || stats.Bytes <= 0 {
		t.Fatalf("AuditStats: %+v (%v)", stats, err)
	}
}

func TestVersionsForOldDatabasesAndAuditPages(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "aegis.db")
	st, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.CreateGroup(ctx, "ops", ""); err != nil {
		t.Fatal(err)
	}
	if _, err := st.CreateUser(ctx, "bob", []string{"ops"}, true, ""); err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{`ALTER TABLE users DROP COLUMN version`, `ALTER TABLE projects DROP COLUMN version`} {
		if _, err := st.pool.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	_ = st.Close()
	if st, err = Open(path); err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	u, err := st.GetUserByUsername(ctx, "bob")
	if err != nil || u.Version != 1 {
		t.Fatalf("%+v %v", u, err)
	}
	if err := st.DeleteGroup(ctx, "ops", true); err != nil {
		t.Fatal(err)
	}
	if _, _, err := st.PatchUser(ctx, "bob", UserPatch{Version: &u.Version}); !errors.Is(err, ErrChanged) {
		t.Fatalf("losing a group is no change: %v", err)
	}

	for range 600 {
		if err := st.RecordAudit(ctx, "root", "x", "t", "", nil); err != nil {
			t.Fatal(err)
		}
	}
	page, err := st.ListAudit(ctx, "", 1000)
	if err != nil || len(page) != 500 {
		t.Fatalf("%d entries, %v", len(page), err)
	}
	rest, err := st.ListAuditBefore(ctx, AuditFilter{Actor: "root"}, page[499].ID, 500)
	if err != nil || len(rest) != 100 || rest[0].ID != page[499].ID-1 {
		t.Fatalf("%d older entries, %v", len(rest), err)
	}
}

func TestProjectDomainsAcrossVersions(t *testing.T) {
	path := filepath.Join(t.TempDir(), "aegis.db")
	open := func() *Store {
		t.Helper()
		st, err := Open(path)
		if err != nil {
			t.Fatal(err)
		}
		return st
	}
	ctx := context.Background()
	st := open()
	for name, domains := range map[string][]string{"old": {"old.example.com"}, "bare": nil, "bare2": {}, "two": {"b.example.com", "a.example.com"}} {
		if _, err := st.CreateProject(ctx, ProjectInput{Name: name, Domains: domains, Upstream: "127.0.0.1:1", AuthMode: AuthModePublic}); err != nil {
			t.Fatal(err)
		}
	}
	// As version 2.2 leaves it: one domain in the project itself.
	if _, err := st.pool.Exec(`DROP TABLE project_hosts`); err != nil {
		t.Fatal(err)
	}
	st.Close()
	for range 2 { // and it stays so
		st = open()
		for name, want := range map[string]string{"old": "old.example.com", "bare": "", "bare2": "", "two": "a.example.com"} {
			p, err := st.GetProjectByNameOrDomain(ctx, name)
			if err != nil || p.Domain != want || strings.Join(p.Domains, ",") != want {
				t.Fatalf("%s: %+v %v", name, p, err)
			}
		}
		st.Close()
	}
}

// Going back to a version that knows only projects.domain, and coming again.
func TestDomainsChangedByAnOlderVersion(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "aegis.db")
	st, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.SaveServerJoin(ctx, "nas", "k", time.Now().Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	add := func(in ProjectInput) {
		t.Helper()
		in.Upstream, in.AuthMode = "127.0.0.1:1", AuthModePublic
		if _, err := st.CreateProject(ctx, in); err != nil {
			t.Fatal(err)
		}
	}
	add(ProjectInput{Name: "moved", Domains: []string{"a.example.com", "z.example.com"}})
	add(ProjectInput{Name: "still", Domains: []string{"s.example.com", "t.example.com"}})
	add(ProjectInput{Name: "far", Domains: []string{"nas.example.com"}, Server: "nas"})
	var n int
	if err := st.pool.QueryRow(`SELECT COUNT(*) FROM projects WHERE domain = 'nas.example.com'`).Scan(&n); err != nil || n != 0 {
		t.Fatalf("an older version would publish the project of another server here: %d %v", n, err)
	}
	for _, q := range []string{
		`UPDATE projects SET domain = 'moved.example.com' WHERE name = 'moved'`,
		`INSERT INTO projects(name, domain, upstream, enabled, is_system_panel, auth_mode, mtls_enabled, sso_enabled, token_enabled, groups_match, proxy_secret, note, created_at, updated_at)
			SELECT 'new', 'a.example.com', upstream, enabled, 0, auth_mode, 0, 0, 0, groups_match, proxy_secret, note, created_at, updated_at FROM projects WHERE name = 'still'`,
	} {
		if _, err := st.pool.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	for range 2 {
		st.Close()
		if st, err = Open(path); err != nil {
			t.Fatal(err)
		}
		for name, want := range map[string]string{"moved": "moved.example.com,z.example.com", "still": "s.example.com,t.example.com", "far": "nas.example.com", "new": "a.example.com"} {
			p, err := st.GetProjectByNameOrDomain(ctx, name)
			if err != nil || strings.Join(p.Domains, ",") != want {
				t.Fatalf("%s: %+v %v", name, p, err)
			}
		}
	}
	st.Close()
}

func TestStartSSOSession(t *testing.T) {
	ctx := context.Background()
	st, err := Open(filepath.Join(t.TempDir(), "aegis.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(st.SetSetting(ctx, SettingDomain, "example.com"))
	on := SSOConfig{Enabled: true, Host: "auth.example.com"}
	must(st.SetSSOConfig(ctx, on))
	u, err := st.CreateUser(ctx, "alice", nil, true, "")
	must(err)
	must(st.SetUserSSO(ctx, u.ID, "h1"))
	end := time.Now().Add(time.Hour)
	start := func(hash, token string, former ...string) error {
		return st.StartSSOSession(ctx, u.ID, hash, token, "", "", end, former)
	}
	has := func(token string) bool {
		_, _, err := st.FindUserBySessionHash(ctx, token, time.Now())
		return err == nil
	}
	must(start("h1", "a"))
	must(start("h1", "b", "a", "unknown"))
	if has("a") || !has("b") {
		t.Fatal("the former session goes on")
	}
	refused := func(when, hash string) {
		t.Helper()
		if err := start(hash, "late", "b"); !errors.Is(err, ErrNotFound) || has("late") {
			t.Fatalf("%s: %v", when, err)
		}
	}
	refused("another password", "h2")
	refused("no password", "")
	if !has("b") {
		t.Fatal("a refused sign-in ended a session")
	}
	must(st.SetSSOConfig(ctx, SSOConfig{Host: "auth.example.com", State: SSOWaiting}))
	refused("portal off", "h1")
	must(st.SetSSOConfig(ctx, on))
	_, err = st.UpdateUser(ctx, "alice", nil, false, "")
	must(err)
	refused("user disabled", "h1")
}

func TestTokenDatesAndPrefixes(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "aegis.db")
	st, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	at := time.Now().UTC().Add(time.Hour).Truncate(time.Second)
	for name, prefix := range map[string]string{"made": "aeg_12345678", "chosen": "hunter22", "alike": "aeg_hunter22"} {
		u, err := st.CreateUser(ctx, name, nil, true, "")
		if err != nil {
			t.Fatal(err)
		}
		if err := st.SetUserToken(ctx, u.ID, prefix, "hash-"+name, &at, false); err != nil {
			t.Fatal(err)
		}
		if err := st.RecordAudit(ctx, "root", "user.token.issue", "user", name, map[string]any{"prefix": prefix}); err != nil {
			t.Fatal(err)
		}
	}
	st.Close()
	if st, err = Open(path); err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	for name, want := range map[string]string{"made": "aeg_12345678", "chosen": CustomTokenPrefix, "alike": CustomTokenPrefix} {
		if u, err := st.GetUserByUsername(ctx, name); err != nil || u.Token.Prefix != want {
			t.Fatalf("%s: %+v %v", name, u, err)
		}
	}
	entries, err := st.ListAuditBefore(ctx, AuditFilter{}, 0, 10)
	if err != nil || len(entries) != 3 {
		t.Fatalf("%d entries, %v", len(entries), err)
	}
	for _, e := range entries {
		if strings.Contains(e.DetailsJSON, "hunter") || (e.TargetID == "made") != strings.Contains(e.DetailsJSON, "aeg_12345678") {
			t.Errorf("%s: %s", e.TargetID, e.DetailsJSON)
		}
	}
	for _, c := range []struct {
		from, to time.Duration
		want     int
	}{{-time.Hour, -time.Second, 0}, {-time.Second, 0, 3}, {0, time.Hour, 0}} {
		if got, err := st.ExpiredBetween(ctx, at.Add(c.from), at.Add(c.to)); err != nil || len(got) != c.want {
			t.Fatalf("%v: %v %v", c, got, err)
		}
	}
	if _, err := st.pool.Exec(`UPDATE user_tokens SET expires_at = 'soon'`); err != nil {
		t.Fatal(err)
	}
	if u, _ := st.GetUserByUsername(ctx, "made"); u.Token.ExpiresAt == nil || u.Token.ExpiresAt.After(time.Now()) {
		t.Fatalf("an unreadable date counts as %v", u.Token.ExpiresAt)
	}
}
