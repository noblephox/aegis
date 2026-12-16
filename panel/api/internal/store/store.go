package store

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"time"

	_ "modernc.org/sqlite"
)

var (
	ErrNotFound = errors.New("not found")
	ErrConflict = errors.New("already exists")
)

// Project represents a panel-managed Caddy site + access policy.
type Project struct {
	ID            string   `json:"id"`
	Name          string   `json:"name"`
	Domain        string   `json:"domain"`
	Upstream      string   `json:"upstream"`
	Enabled       bool     `json:"enabled"`
	AuthMode      string   `json:"auth_mode"` // "public" | "protected"
	MTLSEnabled   bool     `json:"mtls_enabled"`
	MTLSGroups    []string `json:"mtls_groups"`
	MTLSMatch     string   `json:"mtls_match"` // "any" | "all"
	UsersEnabled  bool     `json:"users_enabled"`
	TokensEnabled bool     `json:"tokens_enabled"`
	UserIDs       []string `json:"user_ids"`
	TokenIDs      []string `json:"token_ids"`
	Note          string   `json:"note"`
	CreatedAt     string   `json:"created_at"`
	UpdatedAt     string   `json:"updated_at"`
}

// User represents a panel login+password credential (HTTP Basic Auth).
type User struct {
	ID           string  `json:"id"`
	Name         string  `json:"name"`
	Login        string  `json:"login"`
	PasswordHash string  `json:"-"`
	PasswordEnc  string  `json:"-"`
	HasSecret    bool    `json:"has_secret"`
	Enabled      bool    `json:"enabled"`
	Note         string  `json:"note"`
	ProjectCount int     `json:"project_count"`
	LastAuthAt   *string `json:"last_auth_at"`
	CreatedAt    string  `json:"created_at"`
	UpdatedAt    string  `json:"updated_at"`
}

// Token represents a panel API/Bearer token credential.
type Token struct {
	ID           string  `json:"id"`
	Name         string  `json:"name"`
	Prefix       string  `json:"prefix"`
	TokenHash    string  `json:"-"`
	TokenEnc     string  `json:"-"`
	HasSecret    bool    `json:"has_secret"`
	Enabled      bool    `json:"enabled"`
	ExpiresAt    *string `json:"expires_at"`
	Note         string  `json:"note"`
	ProjectCount int     `json:"project_count"`
	LastUsedAt   *string `json:"last_used_at"`
	CreatedAt    string  `json:"created_at"`
	UpdatedAt    string  `json:"updated_at"`
}

// Store wraps SQLite persistence with separate reader and writer pools so
// WAL-mode reads (such as /internal/verify) never block behind writers.
type Store struct {
	db  *sql.DB // single-connection writer pool
	rdb *sql.DB // concurrent read-only WAL pool
}

type queryer interface {
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
}

// Open opens (or creates) the SQLite database at path with WAL mode and foreign keys enabled.
func Open(path string) (*Store, error) {
	writeDSN := fmt.Sprintf("file:%s?_pragma=journal_mode(WAL)&_pragma=foreign_keys(ON)&_pragma=busy_timeout(5000)&_pragma=synchronous(NORMAL)&_txlock=immediate", path)
	db, err := sql.Open("sqlite", writeDSN)
	if err != nil {
		return nil, fmt.Errorf("open sqlite %q: %w", path, err)
	}
	// Single serialized writer pool with IMMEDIATE transactions avoids SQLITE_BUSY upgrade races.
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)

	if err := db.Ping(); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("ping sqlite %q: %w", path, err)
	}
	_ = os.Chmod(path, 0o600)

	s := &Store{db: db}
	if err := s.migrate(context.Background()); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("migrate sqlite: %w", err)
	}

	readDSN := fmt.Sprintf("file:%s?_pragma=query_only(ON)&_pragma=busy_timeout(5000)&mode=ro", path)
	rdb, err := sql.Open("sqlite", readDSN)
	if err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("open sqlite reader %q: %w", path, err)
	}
	rdb.SetMaxOpenConns(8)
	rdb.SetMaxIdleConns(4)
	if err := rdb.Ping(); err != nil {
		_ = rdb.Close()
		_ = db.Close()
		return nil, fmt.Errorf("ping sqlite reader %q: %w", path, err)
	}
	s.rdb = rdb
	return s, nil
}

// Close closes the underlying SQLite reader and writer connections.
func (s *Store) Close() error {
	var err1, err2 error
	if s.rdb != nil {
		err1 = s.rdb.Close()
	}
	if s.db != nil {
		err2 = s.db.Close()
	}
	if err1 != nil {
		return err1
	}
	return err2
}

func (s *Store) migrate(ctx context.Context) error {
	const schema = `
CREATE TABLE IF NOT EXISTS projects (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	domain TEXT NOT NULL UNIQUE,
	upstream TEXT NOT NULL,
	enabled INTEGER NOT NULL DEFAULT 1,
	auth_mode TEXT NOT NULL DEFAULT 'protected',
	mtls_enabled INTEGER NOT NULL DEFAULT 1,
	mtls_groups_json TEXT NOT NULL DEFAULT '[]',
	mtls_match TEXT NOT NULL DEFAULT 'any',
	users_enabled INTEGER NOT NULL DEFAULT 0,
	tokens_enabled INTEGER NOT NULL DEFAULT 0,
	note TEXT NOT NULL DEFAULT '',
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	login TEXT NOT NULL UNIQUE,
	password_hash TEXT NOT NULL,
	password_enc TEXT NOT NULL DEFAULT '',
	enabled INTEGER NOT NULL DEFAULT 1,
	note TEXT NOT NULL DEFAULT '',
	last_auth_at TEXT,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tokens (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	prefix TEXT NOT NULL,
	token_hash TEXT NOT NULL UNIQUE,
	token_enc TEXT NOT NULL DEFAULT '',
	enabled INTEGER NOT NULL DEFAULT 1,
	expires_at TEXT,
	note TEXT NOT NULL DEFAULT '',
	last_used_at TEXT,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS project_users (
	project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
	user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	PRIMARY KEY (project_id, user_id)
);

CREATE TABLE IF NOT EXISTS project_tokens (
	project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
	token_id TEXT NOT NULL REFERENCES tokens(id) ON DELETE CASCADE,
	PRIMARY KEY (project_id, token_id)
);
`
	if _, err := s.db.ExecContext(ctx, schema); err != nil {
		return err
	}
	if err := s.ensureColumn(ctx, "users", "password_enc", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	if err := s.ensureColumn(ctx, "tokens", "token_enc", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	return nil
}

func (s *Store) ensureColumn(ctx context.Context, table, column, def string) error {
	rows, err := s.db.QueryContext(ctx, fmt.Sprintf("PRAGMA table_info(%s)", table))
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var cid int
		var name, colType string
		var notNull, pk int
		var dflt sql.NullString
		if err := rows.Scan(&cid, &name, &colType, &notNull, &dflt, &pk); err != nil {
			return err
		}
		if name == column {
			return nil
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	_, err = s.db.ExecContext(ctx, fmt.Sprintf("ALTER TABLE %s ADD COLUMN %s %s", table, column, def))
	return err
}

// Tx wraps an active SQLite transaction.
type Tx struct {
	tx *sql.Tx
}

// RunInTx runs fn inside an atomic SQLite transaction. If fn returns an error, the transaction rolls back.
func (s *Store) RunInTx(ctx context.Context, fn func(*Tx) error) error {
	sqlTx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	tx := &Tx{tx: sqlTx}
	if err := fn(tx); err != nil {
		_ = sqlTx.Rollback()
		return err
	}
	return sqlTx.Commit()
}

// NewID generates a random prefixed record identifier (e.g. usr_..., tok_..., prj_...).
func NewID(prefix string) (string, error) {
	b := make([]byte, 8)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return prefix + "_" + hex.EncodeToString(b), nil
}

func nowRFC3339() string {
	return time.Now().UTC().Format(time.RFC3339)
}

func boolToInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

func isUniqueConstraintErr(err error) bool {
	if err == nil {
		return false
	}
	return strings.Contains(strings.ToLower(err.Error()), "unique constraint")
}

// --- Projects ---

func (s *Store) ListProjects(ctx context.Context) ([]Project, error) {
	return listProjectsQ(ctx, s.rdb)
}

func (t *Tx) ListProjects(ctx context.Context) ([]Project, error) {
	return listProjectsQ(ctx, t.tx)
}

func listProjectsQ(ctx context.Context, q queryer) ([]Project, error) {
	rows, err := q.QueryContext(ctx, `
		SELECT id, name, domain, upstream, enabled, auth_mode,
		       mtls_enabled, mtls_groups_json, mtls_match,
		       users_enabled, tokens_enabled, note, created_at, updated_at
		FROM projects
		ORDER BY domain ASC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	projects := make([]Project, 0)
	for rows.Next() {
		p, err := scanProject(rows)
		if err != nil {
			return nil, err
		}
		projects = append(projects, p)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	for i := range projects {
		uIDs, err := projectUserIDsQ(ctx, q, projects[i].ID)
		if err != nil {
			return nil, err
		}
		tIDs, err := projectTokenIDsQ(ctx, q, projects[i].ID)
		if err != nil {
			return nil, err
		}
		projects[i].UserIDs = uIDs
		projects[i].TokenIDs = tIDs
	}
	return projects, nil
}

func (s *Store) GetProject(ctx context.Context, id string) (Project, error) {
	return getProjectQ(ctx, s.rdb, id)
}

func (t *Tx) GetProject(ctx context.Context, id string) (Project, error) {
	return getProjectQ(ctx, t.tx, id)
}

func getProjectQ(ctx context.Context, q queryer, id string) (Project, error) {
	row := q.QueryRowContext(ctx, `
		SELECT id, name, domain, upstream, enabled, auth_mode,
		       mtls_enabled, mtls_groups_json, mtls_match,
		       users_enabled, tokens_enabled, note, created_at, updated_at
		FROM projects WHERE id = ?
	`, id)
	p, err := scanProjectRow(row)
	if errors.Is(err, sql.ErrNoRows) {
		return Project{}, ErrNotFound
	}
	if err != nil {
		return Project{}, err
	}
	p.UserIDs, err = projectUserIDsQ(ctx, q, p.ID)
	if err != nil {
		return Project{}, err
	}
	p.TokenIDs, err = projectTokenIDsQ(ctx, q, p.ID)
	if err != nil {
		return Project{}, err
	}
	return p, nil
}

func (s *Store) GetProjectByDomain(ctx context.Context, domain string) (Project, error) {
	row := s.rdb.QueryRowContext(ctx, `
		SELECT id, name, domain, upstream, enabled, auth_mode,
		       mtls_enabled, mtls_groups_json, mtls_match,
		       users_enabled, tokens_enabled, note, created_at, updated_at
		FROM projects WHERE domain = ?
	`, domain)
	p, err := scanProjectRow(row)
	if errors.Is(err, sql.ErrNoRows) {
		return Project{}, ErrNotFound
	}
	if err != nil {
		return Project{}, err
	}
	p.UserIDs, err = projectUserIDsQ(ctx, s.rdb, p.ID)
	if err != nil {
		return Project{}, err
	}
	p.TokenIDs, err = projectTokenIDsQ(ctx, s.rdb, p.ID)
	if err != nil {
		return Project{}, err
	}
	return p, nil
}

func (t *Tx) CreateProject(ctx context.Context, p Project) (Project, error) {
	id, err := NewID("prj")
	if err != nil {
		return Project{}, err
	}
	now := nowRFC3339()
	p.ID = id
	p.CreatedAt = now
	p.UpdatedAt = now
	if p.MTLSGroups == nil {
		p.MTLSGroups = []string{}
	}
	groupsJSON, err := json.Marshal(p.MTLSGroups)
	if err != nil {
		return Project{}, err
	}

	_, err = t.tx.ExecContext(ctx, `
		INSERT INTO projects (
			id, name, domain, upstream, enabled, auth_mode,
			mtls_enabled, mtls_groups_json, mtls_match,
			users_enabled, tokens_enabled, note, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, p.ID, p.Name, p.Domain, p.Upstream, boolToInt(p.Enabled), p.AuthMode,
		boolToInt(p.MTLSEnabled), string(groupsJSON), p.MTLSMatch,
		boolToInt(p.UsersEnabled), boolToInt(p.TokensEnabled), p.Note, p.CreatedAt, p.UpdatedAt)
	if err != nil {
		if isUniqueConstraintErr(err) {
			return Project{}, fmt.Errorf("domain %q: %w", p.Domain, ErrConflict)
		}
		return Project{}, err
	}

	if err := replaceProjectLinks(ctx, t.tx, p.ID, p.UserIDs, p.TokenIDs); err != nil {
		return Project{}, err
	}
	if p.UserIDs == nil {
		p.UserIDs = []string{}
	}
	if p.TokenIDs == nil {
		p.TokenIDs = []string{}
	}
	return p, nil
}

func (t *Tx) UpdateProject(ctx context.Context, p Project) (Project, error) {
	existing, err := t.GetProject(ctx, p.ID)
	if err != nil {
		return Project{}, err
	}
	p.CreatedAt = existing.CreatedAt
	p.UpdatedAt = nowRFC3339()
	if p.MTLSGroups == nil {
		p.MTLSGroups = []string{}
	}
	groupsJSON, err := json.Marshal(p.MTLSGroups)
	if err != nil {
		return Project{}, err
	}

	_, err = t.tx.ExecContext(ctx, `
		UPDATE projects
		SET name = ?, domain = ?, upstream = ?, enabled = ?, auth_mode = ?,
		    mtls_enabled = ?, mtls_groups_json = ?, mtls_match = ?,
		    users_enabled = ?, tokens_enabled = ?, note = ?, updated_at = ?
		WHERE id = ?
	`, p.Name, p.Domain, p.Upstream, boolToInt(p.Enabled), p.AuthMode,
		boolToInt(p.MTLSEnabled), string(groupsJSON), p.MTLSMatch,
		boolToInt(p.UsersEnabled), boolToInt(p.TokensEnabled), p.Note, p.UpdatedAt, p.ID)
	if err != nil {
		if isUniqueConstraintErr(err) {
			return Project{}, fmt.Errorf("domain %q: %w", p.Domain, ErrConflict)
		}
		return Project{}, err
	}

	if err := replaceProjectLinks(ctx, t.tx, p.ID, p.UserIDs, p.TokenIDs); err != nil {
		return Project{}, err
	}
	if p.UserIDs == nil {
		p.UserIDs = []string{}
	}
	if p.TokenIDs == nil {
		p.TokenIDs = []string{}
	}
	return p, nil
}

func (t *Tx) DeleteProject(ctx context.Context, id string) (Project, error) {
	existing, err := t.GetProject(ctx, id)
	if err != nil {
		return Project{}, err
	}
	if _, err := t.tx.ExecContext(ctx, `DELETE FROM projects WHERE id = ?`, id); err != nil {
		return Project{}, err
	}
	return existing, nil
}

// RestoreProject upserts a previously captured Project snapshot (used as a
// compensating rollback if an external Caddy reload fails after commit).
func (t *Tx) RestoreProject(ctx context.Context, p Project) error {
	if p.MTLSGroups == nil {
		p.MTLSGroups = []string{}
	}
	groupsJSON, err := json.Marshal(p.MTLSGroups)
	if err != nil {
		return err
	}
	_, err = t.tx.ExecContext(ctx, `
		INSERT INTO projects (
			id, name, domain, upstream, enabled, auth_mode,
			mtls_enabled, mtls_groups_json, mtls_match,
			users_enabled, tokens_enabled, note, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			name = excluded.name,
			domain = excluded.domain,
			upstream = excluded.upstream,
			enabled = excluded.enabled,
			auth_mode = excluded.auth_mode,
			mtls_enabled = excluded.mtls_enabled,
			mtls_groups_json = excluded.mtls_groups_json,
			mtls_match = excluded.mtls_match,
			users_enabled = excluded.users_enabled,
			tokens_enabled = excluded.tokens_enabled,
			note = excluded.note,
			created_at = excluded.created_at,
			updated_at = excluded.updated_at
	`, p.ID, p.Name, p.Domain, p.Upstream, boolToInt(p.Enabled), p.AuthMode,
		boolToInt(p.MTLSEnabled), string(groupsJSON), p.MTLSMatch,
		boolToInt(p.UsersEnabled), boolToInt(p.TokensEnabled), p.Note, p.CreatedAt, p.UpdatedAt)
	if err != nil {
		return err
	}
	return replaceProjectLinks(ctx, t.tx, p.ID, p.UserIDs, p.TokenIDs)
}

func replaceProjectLinks(ctx context.Context, q queryer, projectID string, userIDs, tokenIDs []string) error {
	if _, err := q.ExecContext(ctx, `DELETE FROM project_users WHERE project_id = ?`, projectID); err != nil {
		return err
	}
	if _, err := q.ExecContext(ctx, `DELETE FROM project_tokens WHERE project_id = ?`, projectID); err != nil {
		return err
	}
	seenU := make(map[string]struct{}, len(userIDs))
	for _, uid := range userIDs {
		if _, dup := seenU[uid]; dup {
			continue
		}
		seenU[uid] = struct{}{}
		if _, err := q.ExecContext(ctx, `INSERT INTO project_users (project_id, user_id) VALUES (?, ?)`, projectID, uid); err != nil {
			return fmt.Errorf("assign user %q: %w", uid, err)
		}
	}
	seenT := make(map[string]struct{}, len(tokenIDs))
	for _, tid := range tokenIDs {
		if _, dup := seenT[tid]; dup {
			continue
		}
		seenT[tid] = struct{}{}
		if _, err := q.ExecContext(ctx, `INSERT INTO project_tokens (project_id, token_id) VALUES (?, ?)`, projectID, tid); err != nil {
			return fmt.Errorf("assign token %q: %w", tid, err)
		}
	}
	return nil
}

func projectUserIDsQ(ctx context.Context, q queryer, projectID string) ([]string, error) {
	rows, err := q.QueryContext(ctx, `SELECT user_id FROM project_users WHERE project_id = ? ORDER BY user_id`, projectID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]string, 0)
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}

func projectTokenIDsQ(ctx context.Context, q queryer, projectID string) ([]string, error) {
	rows, err := q.QueryContext(ctx, `SELECT token_id FROM project_tokens WHERE project_id = ? ORDER BY token_id`, projectID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]string, 0)
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}

type rowScanner interface {
	Scan(dest ...any) error
}

func scanProject(rows *sql.Rows) (Project, error) {
	return scanProjectRow(rows)
}

func scanProjectRow(row rowScanner) (Project, error) {
	var p Project
	var enabled, mtls, users, tokens int
	var groupsJSON string
	if err := row.Scan(
		&p.ID, &p.Name, &p.Domain, &p.Upstream, &enabled, &p.AuthMode,
		&mtls, &groupsJSON, &p.MTLSMatch,
		&users, &tokens, &p.Note, &p.CreatedAt, &p.UpdatedAt,
	); err != nil {
		return Project{}, err
	}
	p.Enabled = enabled != 0
	p.MTLSEnabled = mtls != 0
	p.UsersEnabled = users != 0
	p.TokensEnabled = tokens != 0
	if err := json.Unmarshal([]byte(groupsJSON), &p.MTLSGroups); err != nil || p.MTLSGroups == nil {
		p.MTLSGroups = []string{}
	}
	return p, nil
}

// --- Users ---

func (s *Store) ListUsers(ctx context.Context) ([]User, error) {
	rows, err := s.rdb.QueryContext(ctx, `
		SELECT u.id, u.name, u.login, u.password_hash, u.password_enc, u.enabled, u.note,
		       u.last_auth_at, u.created_at, u.updated_at,
		       COUNT(pu.project_id) AS project_count
		FROM users u
		LEFT JOIN project_users pu ON pu.user_id = u.id
		GROUP BY u.id
		ORDER BY u.login ASC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	users := make([]User, 0)
	for rows.Next() {
		u, err := scanUserWithCount(rows)
		if err != nil {
			return nil, err
		}
		users = append(users, u)
	}
	return users, rows.Err()
}

func (s *Store) GetUser(ctx context.Context, id string) (User, error) {
	row := s.rdb.QueryRowContext(ctx, `
		SELECT u.id, u.name, u.login, u.password_hash, u.password_enc, u.enabled, u.note,
		       u.last_auth_at, u.created_at, u.updated_at,
		       COUNT(pu.project_id) AS project_count
		FROM users u
		LEFT JOIN project_users pu ON pu.user_id = u.id
		WHERE u.id = ?
		GROUP BY u.id
	`, id)
	u, err := scanUserWithCount(row)
	if errors.Is(err, sql.ErrNoRows) {
		return User{}, ErrNotFound
	}
	return u, err
}

// GetAssignedUserByLogin returns an enabled user if and only if they are assigned to projectID.
func (s *Store) GetAssignedUserByLogin(ctx context.Context, projectID, login string) (User, error) {
	row := s.rdb.QueryRowContext(ctx, `
		SELECT u.id, u.name, u.login, u.password_hash, u.password_enc, u.enabled, u.note,
		       u.last_auth_at, u.created_at, u.updated_at, 1
		FROM users u
		INNER JOIN project_users pu ON pu.user_id = u.id
		WHERE pu.project_id = ? AND u.login = ? AND u.enabled = 1
	`, projectID, login)
	u, err := scanUserWithCount(row)
	if errors.Is(err, sql.ErrNoRows) {
		return User{}, ErrNotFound
	}
	return u, err
}

func (s *Store) CreateUser(ctx context.Context, id, name, login, passwordHash, passwordEnc, note string, enabled bool) (User, error) {
	if id == "" {
		var err error
		id, err = NewID("usr")
		if err != nil {
			return User{}, err
		}
	}
	now := nowRFC3339()
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO users (id, name, login, password_hash, password_enc, enabled, note, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, id, name, login, passwordHash, passwordEnc, boolToInt(enabled), note, now, now)
	if err != nil {
		if isUniqueConstraintErr(err) {
			return User{}, fmt.Errorf("login %q: %w", login, ErrConflict)
		}
		return User{}, err
	}
	return s.GetUser(ctx, id)
}

func (s *Store) UpdateUser(ctx context.Context, id, name, login, note string, enabled bool, newPasswordHash, newPasswordEnc *string) (User, error) {
	now := nowRFC3339()
	var res sql.Result
	var err error
	if newPasswordHash != nil {
		enc := ""
		if newPasswordEnc != nil {
			enc = *newPasswordEnc
		}
		res, err = s.db.ExecContext(ctx, `
			UPDATE users SET name = ?, login = ?, password_hash = ?, password_enc = ?, enabled = ?, note = ?, updated_at = ?
			WHERE id = ?
		`, name, login, *newPasswordHash, enc, boolToInt(enabled), note, now, id)
	} else {
		res, err = s.db.ExecContext(ctx, `
			UPDATE users SET name = ?, login = ?, enabled = ?, note = ?, updated_at = ?
			WHERE id = ?
		`, name, login, boolToInt(enabled), note, now, id)
	}
	if err != nil {
		if isUniqueConstraintErr(err) {
			return User{}, fmt.Errorf("login %q: %w", login, ErrConflict)
		}
		return User{}, err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return User{}, ErrNotFound
	}
	return s.GetUser(ctx, id)
}

func (s *Store) DeleteUser(ctx context.Context, id string) (User, error) {
	u, err := s.GetUser(ctx, id)
	if err != nil {
		return User{}, err
	}
	if _, err := s.db.ExecContext(ctx, `DELETE FROM users WHERE id = ?`, id); err != nil {
		return User{}, err
	}
	return u, nil
}

func (s *Store) TouchUserAuth(ctx context.Context, id string) {
	_, _ = s.db.ExecContext(ctx, `UPDATE users SET last_auth_at = ? WHERE id = ?`, nowRFC3339(), id)
}

func scanUserWithCount(row rowScanner) (User, error) {
	var u User
	var enabled int
	var lastAuth sql.NullString
	if err := row.Scan(
		&u.ID, &u.Name, &u.Login, &u.PasswordHash, &u.PasswordEnc, &enabled, &u.Note,
		&lastAuth, &u.CreatedAt, &u.UpdatedAt, &u.ProjectCount,
	); err != nil {
		return User{}, err
	}
	u.Enabled = enabled != 0
	u.HasSecret = u.PasswordEnc != ""
	if lastAuth.Valid {
		v := lastAuth.String
		u.LastAuthAt = &v
	}
	return u, nil
}

// --- Tokens ---

func (s *Store) ListTokens(ctx context.Context) ([]Token, error) {
	rows, err := s.rdb.QueryContext(ctx, `
		SELECT t.id, t.name, t.prefix, t.token_hash, t.token_enc, t.enabled, t.expires_at, t.note,
		       t.last_used_at, t.created_at, t.updated_at,
		       COUNT(pt.project_id) AS project_count
		FROM tokens t
		LEFT JOIN project_tokens pt ON pt.token_id = t.id
		GROUP BY t.id
		ORDER BY t.created_at DESC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	tokens := make([]Token, 0)
	for rows.Next() {
		tok, err := scanTokenWithCount(rows)
		if err != nil {
			return nil, err
		}
		tokens = append(tokens, tok)
	}
	return tokens, rows.Err()
}

func (s *Store) GetToken(ctx context.Context, id string) (Token, error) {
	row := s.rdb.QueryRowContext(ctx, `
		SELECT t.id, t.name, t.prefix, t.token_hash, t.token_enc, t.enabled, t.expires_at, t.note,
		       t.last_used_at, t.created_at, t.updated_at,
		       COUNT(pt.project_id) AS project_count
		FROM tokens t
		LEFT JOIN project_tokens pt ON pt.token_id = t.id
		WHERE t.id = ?
		GROUP BY t.id
	`, id)
	tok, err := scanTokenWithCount(row)
	if errors.Is(err, sql.ErrNoRows) {
		return Token{}, ErrNotFound
	}
	return tok, err
}

// ListAssignedTokensForProject returns all enabled tokens assigned to projectID.
func (s *Store) ListAssignedTokensForProject(ctx context.Context, projectID string) ([]Token, error) {
	rows, err := s.rdb.QueryContext(ctx, `
		SELECT t.id, t.name, t.prefix, t.token_hash, t.token_enc, t.enabled, t.expires_at, t.note,
		       t.last_used_at, t.created_at, t.updated_at, 1
		FROM tokens t
		INNER JOIN project_tokens pt ON pt.token_id = t.id
		WHERE pt.project_id = ? AND t.enabled = 1
	`, projectID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]Token, 0)
	for rows.Next() {
		tok, err := scanTokenWithCount(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, tok)
	}
	return out, rows.Err()
}

func (s *Store) CreateToken(ctx context.Context, id, name, prefix, tokenHash, tokenEnc, note string, expiresAt *string) (Token, error) {
	if id == "" {
		var err error
		id, err = NewID("tok")
		if err != nil {
			return Token{}, err
		}
	}
	now := nowRFC3339()
	var exp sql.NullString
	if expiresAt != nil && *expiresAt != "" {
		exp = sql.NullString{String: *expiresAt, Valid: true}
	}
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO tokens (id, name, prefix, token_hash, token_enc, enabled, expires_at, note, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?)
	`, id, name, prefix, tokenHash, tokenEnc, exp, note, now, now)
	if err != nil {
		if isUniqueConstraintErr(err) {
			return Token{}, fmt.Errorf("duplicate token value: %w", ErrConflict)
		}
		return Token{}, err
	}
	return s.GetToken(ctx, id)
}

func (s *Store) UpdateToken(ctx context.Context, id, name, note string, enabled bool, expiresAt *string) (Token, error) {
	now := nowRFC3339()
	var exp sql.NullString
	if expiresAt != nil && *expiresAt != "" {
		exp = sql.NullString{String: *expiresAt, Valid: true}
	}
	res, err := s.db.ExecContext(ctx, `
		UPDATE tokens SET name = ?, enabled = ?, expires_at = ?, note = ?, updated_at = ?
		WHERE id = ?
	`, name, boolToInt(enabled), exp, note, now, id)
	if err != nil {
		return Token{}, err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return Token{}, ErrNotFound
	}
	return s.GetToken(ctx, id)
}

func (s *Store) DeleteToken(ctx context.Context, id string) (Token, error) {
	tok, err := s.GetToken(ctx, id)
	if err != nil {
		return Token{}, err
	}
	if _, err := s.db.ExecContext(ctx, `DELETE FROM tokens WHERE id = ?`, id); err != nil {
		return Token{}, err
	}
	return tok, nil
}

func (s *Store) TouchTokenUsed(ctx context.Context, id string) {
	_, _ = s.db.ExecContext(ctx, `UPDATE tokens SET last_used_at = ? WHERE id = ?`, nowRFC3339(), id)
}

func scanTokenWithCount(row rowScanner) (Token, error) {
	var t Token
	var enabled int
	var exp, lastUsed sql.NullString
	if err := row.Scan(
		&t.ID, &t.Name, &t.Prefix, &t.TokenHash, &t.TokenEnc, &enabled, &exp, &t.Note,
		&lastUsed, &t.CreatedAt, &t.UpdatedAt, &t.ProjectCount,
	); err != nil {
		return Token{}, err
	}
	t.Enabled = enabled != 0
	t.HasSecret = t.TokenEnc != ""
	if exp.Valid {
		v := exp.String
		t.ExpiresAt = &v
	}
	if lastUsed.Valid {
		v := lastUsed.String
		t.LastUsedAt = &v
	}
	return t, nil
}
