package store

import (
	"context"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"
)

const (
	AccessGroups = "groups"
	AccessAnyone = "anyone" // no sign-in

	EveryoneGroup = "everyone"

	settingEveryoneMade = "everyone_made"
)

// PathRule says who may open a path of a project. The first one that fits counts.
type PathRule struct {
	Path   string   `json:"path"`   // like /admin/* or /healthz
	Access string   `json:"access"` // "groups" | "anyone"
	Groups []string `json:"groups"` // one of them is enough; none: nobody
}

// publicPaths are those of all rules for anyone.
func publicPaths(rules []PathRule) []string {
	out := []string{}
	for _, r := range rules {
		if r.Access == AccessAnyone {
			out = append(out, r.Path)
		}
	}
	return dedupeSort(out)
}

// leadingPublic counts the rules for anyone that stand above every other rule.
// Only these go into project_public_paths, which older versions of Aegis read:
// they know no other rules, and would open the rest in spite of one above it.
func leadingPublic(rules []PathRule) int {
	if i := slices.IndexFunc(rules, func(r PathRule) bool { return r.Access != AccessAnyone }); i >= 0 {
		return i
	}
	return len(rules)
}

func (s *Store) migrateRulesAndDefaults() error {
	if _, err := s.pool.Exec(`
CREATE TABLE IF NOT EXISTS project_rules (
	project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
	position   INTEGER NOT NULL,
	pattern    TEXT NOT NULL,
	access     TEXT NOT NULL CHECK (access IN ('groups', 'anyone')),
	PRIMARY KEY (project_id, position)
);
CREATE TABLE IF NOT EXISTS project_rule_groups (
	project_id INTEGER NOT NULL,
	position   INTEGER NOT NULL,
	group_name TEXT NOT NULL,
	PRIMARY KEY (project_id, position, group_name),
	FOREIGN KEY (project_id, position) REFERENCES project_rules(project_id, position) ON DELETE CASCADE
);
`); err != nil {
		return fmt.Errorf("add path rules: %w", err)
	}
	for _, c := range []struct{ table, column, kind string }{
		{"projects", "rest_access", "TEXT NOT NULL DEFAULT 'groups'"},
		{"groups", "default_users", "INTEGER NOT NULL DEFAULT 0"},
		{"groups", "default_projects", "INTEGER NOT NULL DEFAULT 0"},
	} {
		var n int
		if err := s.pool.QueryRow(`SELECT COUNT(*) FROM pragma_table_info(?) WHERE name = ?`, c.table, c.column).Scan(&n); err != nil {
			return err
		}
		if n == 0 {
			if _, err := s.pool.Exec(`ALTER TABLE ` + c.table + ` ADD COLUMN ` + c.column + ` ` + c.kind); err != nil {
				return fmt.Errorf("add %s to %s: %w", c.column, c.table, err)
			}
		}
	}
	ctx := context.Background()
	return s.InTx(ctx, true, func(t *Store) error {
		// A version without rules deletes a group and leaves it in them.
		if _, err := t.db.ExecContext(ctx, `DELETE FROM project_rule_groups WHERE group_name NOT IN (SELECT name FROM groups)`); err != nil {
			return err
		}
		if err := t.takeLegacyPublicPaths(ctx); err != nil {
			return fmt.Errorf("take over public paths: %w", err)
		}
		return t.makeEveryone(ctx)
	})
}

// takeLegacyPublicPaths follows what a version without rules has done to the
// public paths: those of a first update, and later the edits made while it was back.
func (s *Store) takeLegacyPublicPaths(ctx context.Context) error {
	ids, err := queryStrings(ctx, s.db, `SELECT id FROM projects`)
	if err != nil {
		return err
	}
	for _, raw := range ids {
		id, _ := strconv.ParseInt(raw, 10, 64)
		legacy, err := queryStrings(ctx, s.db, `SELECT pattern FROM project_public_paths WHERE project_id = ? ORDER BY pattern`, id)
		if err != nil {
			return err
		}
		rules, err := listRules(ctx, s.db, id)
		if err != nil {
			return err
		}
		n := leadingPublic(rules)
		if slices.Equal(legacy, publicPaths(rules[:n])) {
			continue
		}
		// One path, one rule: the group that guards a path stays before anyone.
		next, rest := []PathRule{}, rules[n:]
		same := func(p string) func(PathRule) bool {
			return func(r PathRule) bool { return strings.EqualFold(r.Path, p) }
		}
		for _, p := range legacy {
			if i := slices.IndexFunc(rest, same(p)); i >= 0 {
				if rest[i].Access != AccessAnyone {
					continue
				}
				rest = slices.Delete(rest, i, i+1)
			}
			next = append(next, PathRule{Path: p, Access: AccessAnyone})
		}
		if err := saveRules(ctx, s.db, id, append(next, rest...)); err != nil {
			return err
		}
	}
	return nil
}

// makeEveryone adds the group that everybody is in, once. Projects that are here
// already stay as they are, so nothing opens. A group that somebody has made
// under this name is left alone.
func (s *Store) makeEveryone(ctx context.Context) error {
	if _, done, err := s.GetSetting(ctx, settingEveryoneMade); err != nil || done {
		return err
	}
	now := time.Now().UTC().Format(time.RFC3339)
	res, err := s.db.ExecContext(ctx, `
		INSERT OR IGNORE INTO groups(name, description, created_at, default_users, default_projects)
		VALUES(?, 'Added to new users and projects', ?, 1, 1)`, EveryoneGroup, now)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n > 0 {
		if _, err := s.db.ExecContext(ctx, `INSERT INTO user_groups(user_id, group_name) SELECT id, ? FROM users`, EveryoneGroup); err != nil {
			return err
		}
	}
	return s.SetSetting(ctx, settingEveryoneMade, "1")
}

// DefaultGroups are the groups that each new user, or project, gets.
func (s *Store) DefaultGroups(ctx context.Context, projects bool) ([]string, error) {
	column := "default_users"
	if projects {
		column = "default_projects"
	}
	return queryStrings(ctx, s.db, `SELECT name FROM groups WHERE `+column+` = 1 ORDER BY name`)
}

func ruleGroups(rules []PathRule) []string {
	var out []string
	for _, r := range rules {
		out = append(out, r.Groups...)
	}
	return out
}

func listRules(ctx context.Context, q querier, id int64) ([]PathRule, error) {
	rows, err := q.QueryContext(ctx, `
		SELECT r.position, r.pattern, r.access, COALESCE(g.group_name, '')
		FROM project_rules r LEFT JOIN project_rule_groups g ON g.project_id = r.project_id AND g.position = r.position
		WHERE r.project_id = ? ORDER BY r.position, g.group_name`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []PathRule{}
	last := -1
	for rows.Next() {
		var at int
		var r PathRule
		var group string
		if err := rows.Scan(&at, &r.Path, &r.Access, &group); err != nil {
			return nil, err
		}
		if at != last {
			r.Groups = []string{}
			out, last = append(out, r), at
		}
		if group != "" {
			out[len(out)-1].Groups = append(out[len(out)-1].Groups, group)
		}
	}
	return out, rows.Err()
}

func saveRules(ctx context.Context, tx execer, id int64, rules []PathRule) error {
	for _, table := range []string{"project_rule_groups", "project_rules", "project_public_paths"} {
		if _, err := tx.ExecContext(ctx, `DELETE FROM `+table+` WHERE project_id = ?`, id); err != nil {
			return err
		}
	}
	for i, r := range rules {
		if _, err := tx.ExecContext(ctx, `INSERT INTO project_rules(project_id, position, pattern, access) VALUES(?, ?, ?, ?)`, id, i, r.Path, r.Access); err != nil {
			return err
		}
		for _, g := range dedupeSort(r.Groups) {
			if _, err := tx.ExecContext(ctx, `INSERT INTO project_rule_groups(project_id, position, group_name) VALUES(?, ?, ?)`, id, i, g); err != nil {
				return err
			}
		}
	}
	for _, p := range publicPaths(rules[:leadingPublic(rules)]) {
		if _, err := tx.ExecContext(ctx, `INSERT INTO project_public_paths(project_id, pattern) VALUES(?, ?)`, id, p); err != nil {
			return err
		}
	}
	return nil
}
