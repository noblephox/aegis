package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"
)

// ---------- First-class Groups ----------

func requireGroupsExist(ctx context.Context, tx querier, groups []string) error {
	for _, g := range dedupeSort(groups) {
		var exists int
		err := tx.QueryRowContext(ctx, `SELECT 1 FROM groups WHERE name = ?`, g).Scan(&exists)
		if errors.Is(err, sql.ErrNoRows) {
			return fmt.Errorf("%w: %q. Create it first", ErrGroupNotFound, g)
		}
		if err != nil {
			return err
		}
	}
	return nil
}

// groupedProjects are the groups of each project, those in its path rules too.
const groupedProjects = `(SELECT project_id, group_name FROM project_groups UNION SELECT project_id, group_name FROM project_rule_groups)`

func (s *Store) ListGroups(ctx context.Context) ([]Group, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT g.name, g.description, g.created_at, g.default_users, g.default_projects,
			(SELECT COUNT(*) FROM user_groups ug WHERE ug.group_name = g.name),
			(SELECT COUNT(*) FROM `+groupedProjects+` pg WHERE pg.group_name = g.name)
		FROM groups g
		ORDER BY g.name ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Group{}
	for rows.Next() {
		var g Group
		var ca string
		if err := rows.Scan(&g.Name, &g.Description, &ca, &g.DefaultUsers, &g.DefaultProjects, &g.UserCount, &g.ProjectCount); err != nil {
			return nil, err
		}
		g.CreatedAt, _ = time.Parse(time.RFC3339, ca)
		out = append(out, g)
	}
	return out, rows.Err()
}

func (s *Store) GetGroup(ctx context.Context, name string) (*GroupDetail, error) {
	name = strings.ToLower(strings.TrimSpace(name))
	var g GroupDetail
	var ca string
	err := s.db.QueryRowContext(ctx, `
		SELECT name, description, created_at, default_users, default_projects FROM groups WHERE name = ?`, name).Scan(&g.Name, &g.Description, &ca, &g.DefaultUsers, &g.DefaultProjects)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	g.CreatedAt, _ = time.Parse(time.RFC3339, ca)

	urows, err := s.db.QueryContext(ctx, `
		SELECT u.username FROM user_groups ug
		JOIN users u ON u.id = ug.user_id
		WHERE ug.group_name = ?
		ORDER BY u.username ASC`, name)
	if err != nil {
		return nil, err
	}
	g.Users = []string{}
	for urows.Next() {
		var u string
		if err := urows.Scan(&u); err != nil {
			_ = urows.Close()
			return nil, err
		}
		g.Users = append(g.Users, u)
	}
	_ = urows.Close()

	prows, err := s.db.QueryContext(ctx, `
		SELECT p.name FROM `+groupedProjects+` pg
		JOIN projects p ON p.id = pg.project_id
		WHERE pg.group_name = ?
		ORDER BY p.name ASC`, name)
	if err != nil {
		return nil, err
	}
	g.Projects = []string{}
	for prows.Next() {
		var d string
		if err := prows.Scan(&d); err != nil {
			_ = prows.Close()
			return nil, err
		}
		g.Projects = append(g.Projects, d)
	}
	_ = prows.Close()

	g.UserCount = len(g.Users)
	g.ProjectCount = len(g.Projects)
	return &g, nil
}

func (s *Store) CreateGroup(ctx context.Context, name, description string) (*Group, error) {
	name = strings.ToLower(strings.TrimSpace(name))
	description = strings.TrimSpace(description)
	now := time.Now().UTC()
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO groups(name, description, created_at) VALUES(?, ?, ?)`,
		name, description, now.Format(time.RFC3339))
	if err != nil {
		if isUniqueConstraint(err) {
			return nil, ErrConflict
		}
		return nil, err
	}
	s.notifyMutate()
	return &Group{
		Name:        name,
		Description: description,
		CreatedAt:   now,
	}, nil
}

// EnsureGroup creates the group if it does not exist, returning the existing or new group.
func (s *Store) EnsureGroup(ctx context.Context, name, description string) (*Group, error) {
	g, err := s.CreateGroup(ctx, name, description)
	if err == nil {
		return g, nil
	}
	if !errors.Is(err, ErrConflict) {
		return nil, err
	}
	det, err := s.GetGroup(ctx, name)
	if err != nil {
		return nil, err
	}
	return &det.Group, nil
}

// SetGroupDefaults says whether new users and new projects get the group.
func (s *Store) SetGroupDefaults(ctx context.Context, name string, users, projects bool) error {
	res, err := s.db.ExecContext(ctx, `UPDATE groups SET default_users = ?, default_projects = ? WHERE name = ?`, boolInt(users), boolInt(projects), name)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	s.notifyMutate()
	return nil
}

func (s *Store) UpdateGroup(ctx context.Context, name, description string) (*Group, error) {
	name = strings.ToLower(strings.TrimSpace(name))
	description = strings.TrimSpace(description)
	res, err := s.db.ExecContext(ctx, `UPDATE groups SET description = ? WHERE name = ?`, description, name)
	if err != nil {
		return nil, err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return nil, ErrNotFound
	}
	det, err := s.GetGroup(ctx, name)
	if err != nil {
		return nil, err
	}
	return &det.Group, nil
}

// DeleteGroup removes a group. Unless force is true, deletion is rejected with
// ErrGroupInUse while any user or project references the group.
func (s *Store) DeleteGroup(ctx context.Context, name string, force bool) error {
	name = strings.ToLower(strings.TrimSpace(name))
	tx, err := s.begin(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	var exists int
	if err := tx.QueryRowContext(ctx, `SELECT 1 FROM groups WHERE name = ?`, name).Scan(&exists); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		return err
	}

	var userCount, projCount int
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM user_groups WHERE group_name = ?`, name).Scan(&userCount); err != nil {
		return err
	}
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM `+groupedProjects+` WHERE group_name = ?`, name).Scan(&projCount); err != nil {
		return err
	}
	if !force && (userCount > 0 || projCount > 0) {
		msg := fmt.Sprintf("group %q is assigned to %s and %s; take it away there first, or force the deletion",
			name, count(userCount, "user"), count(projCount, "project"))
		strict, err := queryStrings(ctx, tx, `
			SELECT p.name FROM projects p JOIN project_groups g ON g.project_id = p.id
			WHERE g.group_name = ? AND p.groups_match = 'all' ORDER BY p.name`, name)
		if err != nil {
			return err
		}
		if len(strict) > 0 {
			msg += ". People need all groups of " + strings.Join(strict, ", ") + ": without this one, more of them get in"
		}
		return fmt.Errorf("%w: %s", ErrGroupInUse, msg)
	}

	now := time.Now().UTC().Format(time.RFC3339)
	for _, q := range []string{
		`UPDATE users SET version = version + 1, updated_at = ? WHERE id IN (SELECT user_id FROM user_groups WHERE group_name = ?)`,
		`UPDATE projects SET version = version + 1, updated_at = ? WHERE id IN (SELECT project_id FROM ` + groupedProjects + ` WHERE group_name = ?)`,
	} {
		if _, err := tx.ExecContext(ctx, q, now, name); err != nil {
			return err
		}
	}

	if _, err := tx.ExecContext(ctx, `DELETE FROM user_groups WHERE group_name = ?`, name); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM project_groups WHERE group_name = ?`, name); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM project_rule_groups WHERE group_name = ?`, name); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM groups WHERE name = ?`, name); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	s.notifyMutate()
	return nil
}

func count(n int, what string) string {
	if n != 1 {
		what += "s"
	}
	return fmt.Sprintf("%d %s", n, what)
}

// ---------- Log Policy & Audit Retention ----------

func DefaultLogPolicy() LogPolicy {
	return LogPolicy{
		AuditTTLDays:    DefaultAuditTTLDays,
		AuditMaxMB:      DefaultAuditMaxMB,
		LogTTLDays:      DefaultLogTTLDays,
		LogMaxSizeMB:    DefaultLogMaxSizeMB,
		LogMaxTotalMB:   DefaultLogMaxTotalMB,
		CaddyAccessLogs: true,
	}
}

func (s *Store) GetLogPolicy(ctx context.Context) (LogPolicy, error) {
	p := DefaultLogPolicy()
	if v, ok, err := s.GetSetting(ctx, SettingAuditTTLDays); err != nil {
		return p, err
	} else if ok {
		if n, err := strconv.Atoi(v); err == nil && n >= 0 {
			p.AuditTTLDays = n
		}
	}
	if v, ok, err := s.GetSetting(ctx, SettingAuditMaxMB); err != nil {
		return p, err
	} else if ok {
		if n, err := strconv.Atoi(v); err == nil && n >= 1 {
			p.AuditMaxMB = n
		}
	}
	if v, ok, err := s.GetSetting(ctx, SettingLogTTLDays); err != nil {
		return p, err
	} else if ok {
		if n, err := strconv.Atoi(v); err == nil && n >= 1 {
			p.LogTTLDays = n
		}
	}
	if v, ok, err := s.GetSetting(ctx, SettingLogMaxSizeMB); err != nil {
		return p, err
	} else if ok {
		if n, err := strconv.Atoi(v); err == nil && n >= 1 {
			p.LogMaxSizeMB = n
		}
	}
	if v, ok, err := s.GetSetting(ctx, SettingLogMaxTotalMB); err != nil {
		return p, err
	} else if ok {
		if n, err := strconv.Atoi(v); err == nil && n >= 1 {
			p.LogMaxTotalMB = n
		}
	}
	if v, ok, err := s.GetSetting(ctx, SettingCaddyAccessLogs); err != nil {
		return p, err
	} else if ok {
		p.CaddyAccessLogs = v == "1" || strings.EqualFold(v, "true")
	}
	if p.LogMaxTotalMB < p.LogMaxSizeMB {
		p.LogMaxTotalMB = p.LogMaxSizeMB
	}
	return p, nil
}

func (s *Store) SetLogPolicy(ctx context.Context, p LogPolicy) error {
	tx, err := s.begin(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	caddyVal := "0"
	if p.CaddyAccessLogs {
		caddyVal = "1"
	}
	pairs := [][2]string{
		{SettingAuditTTLDays, strconv.Itoa(p.AuditTTLDays)},
		{SettingAuditMaxMB, strconv.Itoa(p.AuditMaxMB)},
		{SettingLogTTLDays, strconv.Itoa(p.LogTTLDays)},
		{SettingLogMaxSizeMB, strconv.Itoa(p.LogMaxSizeMB)},
		{SettingLogMaxTotalMB, strconv.Itoa(p.LogMaxTotalMB)},
		{SettingCaddyAccessLogs, caddyVal},
	}
	for _, kv := range pairs {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO settings(key, value) VALUES(?, ?)
			ON CONFLICT(key) DO UPDATE SET value = excluded.value`, kv[0], kv[1]); err != nil {
			return err
		}
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	s.notifyMutate()
	return nil
}

func (s *Store) AuditStats(ctx context.Context) (AuditStats, error) {
	var st AuditStats
	var oldest sql.NullString
	err := s.db.QueryRowContext(ctx, `
		SELECT COUNT(*),
			COALESCE(SUM(length(timestamp) + length(actor) + length(action) + length(target_type) + length(target_id) + length(details_json) + 64), 0),
			MIN(timestamp)
		FROM audit_log`).Scan(&st.Count, &st.Bytes, &oldest)
	if err != nil {
		return st, err
	}
	if oldest.Valid && oldest.String != "" {
		if t, pErr := time.Parse(time.RFC3339Nano, oldest.String); pErr == nil {
			st.Oldest = &t
		}
	}
	return st, nil
}

// PruneAudit enforces both TTL (when ttlDays > 0) and max byte size (when maxMB > 0)
// on the SQLite audit_log table, returning total rows removed.
func (s *Store) PruneAudit(ctx context.Context, now time.Time, ttlDays, maxMB int) (int64, error) {
	var totalDeleted int64

	if ttlDays > 0 {
		cutoff := now.UTC().Add(-time.Duration(ttlDays) * 24 * time.Hour).Format(auditTimestampFormat)
		res, err := s.db.ExecContext(ctx, `DELETE FROM audit_log WHERE timestamp < ?`, cutoff)
		if err != nil {
			return 0, err
		}
		n, _ := res.RowsAffected()
		totalDeleted += n
	}

	if maxMB > 0 {
		maxBytes := int64(maxMB) * 1024 * 1024
		stats, err := s.AuditStats(ctx)
		if err != nil {
			return totalDeleted, err
		}
		if stats.Bytes > maxBytes {
			// Walk newest-to-oldest and keep rows that fit inside maxBytes.
			rows, err := s.db.QueryContext(ctx, `
				SELECT id, length(timestamp) + length(actor) + length(action) + length(target_type) + length(target_id) + length(details_json) + 64
				FROM audit_log ORDER BY id DESC`)
			if err != nil {
				return totalDeleted, err
			}
			var running int64
			var keepMinID int64 = -1
			for rows.Next() {
				var id, sz int64
				if err := rows.Scan(&id, &sz); err != nil {
					_ = rows.Close()
					return totalDeleted, err
				}
				if running+sz > maxBytes && keepMinID != -1 {
					break
				}
				running += sz
				keepMinID = id
			}
			if err := rows.Err(); err != nil {
				_ = rows.Close()
				return totalDeleted, err
			}
			_ = rows.Close()
			if keepMinID > 0 {
				res, err := s.db.ExecContext(ctx, `DELETE FROM audit_log WHERE id < ?`, keepMinID)
				if err != nil {
					return totalDeleted, err
				}
				n, _ := res.RowsAffected()
				totalDeleted += n
			}
		}
	}

	return totalDeleted, nil
}
