package store

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	_ "modernc.org/sqlite"
)

var (
	ErrNotFound      = errors.New("not found")
	ErrConflict      = errors.New("already exists")
	ErrGroupNotFound = errors.New("group not found")
	ErrGroupInUse    = errors.New("group is in use")
	ErrChanged       = errors.New("changed meanwhile")
	ErrAmbiguous     = errors.New("name is not unique")
)

const (
	SettingDomain          = "domain"
	SettingSSOEnabled      = "sso_enabled"
	SettingSSOWaiting      = "sso_portal_waiting" // set up, but the portal has not answered yet
	SettingSSOHost         = "sso_host"
	SettingSSOSessionTTL   = "sso_session_ttl_sec"
	SettingSSOPortalPort   = "sso_portal_port"
	SettingSSOPortalKey    = "sso_portal_secret"
	SettingPanelGroup      = "panel_group"
	SettingPanelProjectID  = "panel_project_id"
	SettingPublicIPv4      = "public_ipv4" // the last one seen
	SettingInternalSecret  = "internal_secret"
	SettingBackendToken    = "backend_token"
	SettingAuditTTLDays    = "audit_ttl_days"
	SettingAuditMaxMB      = "audit_max_mb"
	SettingLogTTLDays      = "log_ttl_days"
	SettingLogMaxSizeMB    = "log_max_size_mb"
	SettingLogMaxTotalMB   = "log_max_total_mb"
	SettingCaddyAccessLogs = "caddy_access_logs"

	DefaultSSOSessionTTL = 7 * 24 * 3600 // 7 days
	DefaultAuditTTLDays  = 90
	DefaultAuditMaxMB    = 50
	DefaultLogTTLDays    = 30
	DefaultLogMaxSizeMB  = 25
	DefaultLogMaxTotalMB = 200
)

// Store manages Aegis v2 persistent SQLite state.
type Store struct {
	pool     *sql.DB
	db       execer // the pool, or the open transaction inside InTx
	dbPath   string
	mu       sync.Mutex
	onMutate func()
}

// auditTimestampFormat uses fixed-width nanoseconds so SQLite text comparisons
// (`timestamp < ?`, `MIN(timestamp)`) match chronological order exactly.
const auditTimestampFormat = "2006-01-02T15:04:05.000000000Z"

type querier interface {
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

type execer interface {
	querier
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
}

type txn interface {
	execer
	Commit() error
	Rollback() error
}

// innerTx is a method's own transaction inside InTx: only InTx ends it.
type innerTx struct{ *sql.Tx }

func (innerTx) Commit() error   { return nil }
func (innerTx) Rollback() error { return nil }

func (s *Store) begin(ctx context.Context, opts *sql.TxOptions) (txn, error) {
	if tx, ok := s.db.(*sql.Tx); ok {
		return innerTx{tx}, nil
	}
	return s.pool.BeginTx(ctx, opts)
}

// InTx runs fn with a store on which every read and write is part of one
// transaction, and commits it if fn succeeds. With commit false it is undone
// again: that shows what a change would lead to. There is one connection, so
// fn must use t and never s.
func (s *Store) InTx(ctx context.Context, commit bool, fn func(t *Store) error) error {
	if _, ok := s.db.(*sql.Tx); ok {
		return fn(s)
	}
	tx, err := s.pool.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	mutated := false
	t := &Store{pool: s.pool, db: tx, dbPath: s.dbPath, onMutate: func() { mutated = true }}
	if err := fn(t); err != nil || !commit {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	if mutated {
		s.notifyMutate()
	}
	return nil
}

// Open opens (or creates) the SQLite database at path with WAL mode and foreign keys enforced.
func Open(path string) (*Store, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, fmt.Errorf("create db dir: %w", err)
	}
	if path != ":memory:" && !strings.HasPrefix(path, "file:") {
		f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o600)
		if err != nil {
			return nil, fmt.Errorf("create db file: %w", err)
		}
		_ = f.Close()
		_ = os.Chmod(path, 0o600)
	}
	dsn := fmt.Sprintf("file:%s?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=foreign_keys(ON)&_pragma=synchronous(NORMAL)", path)
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("open sqlite: %w", err)
	}
	// Single writer pool avoids SQLITE_BUSY under concurrent mutations.
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)
	if err := db.Ping(); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("ping sqlite: %w", err)
	}
	for _, p := range []string{path, path + "-wal", path + "-shm"} {
		_ = os.Chmod(p, 0o600)
	}

	s := &Store{pool: db, db: db, dbPath: path}
	if err := s.migrate(); err != nil {
		_ = db.Close()
		return nil, err
	}
	for _, p := range []string{path, path + "-wal", path + "-shm"} {
		_ = os.Chmod(p, 0o600)
	}
	return s, nil
}

// SetOnMutate registers a callback invoked after any state mutation (used to flush verify caches).
func (s *Store) SetOnMutate(fn func()) {
	s.mu.Lock()
	s.onMutate = fn
	s.mu.Unlock()
}

func (s *Store) notifyMutate() {
	s.mu.Lock()
	fn := s.onMutate
	s.mu.Unlock()
	if fn != nil {
		fn()
	}
}

func (s *Store) Close() error {
	return s.pool.Close()
}

func (s *Store) DBPath() string {
	return s.dbPath
}

// VacuumInto writes a consistent snapshot of the SQLite DB to dstPath for encrypted backups.
func (s *Store) VacuumInto(ctx context.Context, dstPath string) error {
	escaped := strings.ReplaceAll(dstPath, "'", "''")
	_, err := s.db.ExecContext(ctx, fmt.Sprintf("VACUUM INTO '%s'", escaped))
	return err
}

// Check reads the whole database and reports damage.
func (s *Store) Check(ctx context.Context) error {
	var result string
	if err := s.db.QueryRowContext(ctx, `PRAGMA integrity_check(1)`).Scan(&result); err != nil {
		return err
	}
	if result != "ok" {
		return fmt.Errorf("damaged: %s", result)
	}
	return nil
}

// SingleFile moves everything into the main file, so that it can be moved
// around without its -wal.
func (s *Store) SingleFile(ctx context.Context) error {
	var mode string
	if err := s.db.QueryRowContext(ctx, `PRAGMA journal_mode = DELETE`).Scan(&mode); err != nil {
		return err
	}
	if mode != "delete" {
		return fmt.Errorf("journal mode is still %s", mode)
	}
	return nil
}

func (s *Store) migrate() error {
	schema := `
CREATE TABLE IF NOT EXISTS settings (
	key   TEXT PRIMARY KEY,
	value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ca_keys (
	id          INTEGER PRIMARY KEY AUTOINCREMENT,
	role        TEXT NOT NULL CHECK (role IN ('active', 'retiring')),
	cert_pem    TEXT NOT NULL,
	key_path    TEXT NOT NULL,
	fingerprint TEXT NOT NULL UNIQUE,
	serial      TEXT NOT NULL,
	not_before  TEXT NOT NULL,
	not_after   TEXT NOT NULL,
	created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS groups (
	name        TEXT PRIMARY KEY,
	description TEXT NOT NULL DEFAULT '',
	created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
	id         INTEGER PRIMARY KEY AUTOINCREMENT,
	username   TEXT NOT NULL UNIQUE CHECK (username != 'root'),
	enabled    INTEGER NOT NULL DEFAULT 1,
	note       TEXT NOT NULL DEFAULT '',
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_groups (
	user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	group_name TEXT NOT NULL,
	PRIMARY KEY (user_id, group_name)
);
CREATE INDEX IF NOT EXISTS idx_user_groups_group ON user_groups(group_name);

CREATE TABLE IF NOT EXISTS user_mtls (
	user_id      INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
	ca_id        INTEGER NOT NULL REFERENCES ca_keys(id) ON DELETE CASCADE,
	serial       TEXT NOT NULL,
	fingerprint  TEXT NOT NULL UNIQUE,
	cert_pem     TEXT NOT NULL,
	not_before   TEXT NOT NULL,
	not_after    TEXT NOT NULL,
	issued_at    TEXT NOT NULL,
	last_used_at TEXT
);

CREATE TABLE IF NOT EXISTS user_tokens (
	user_id      INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
	prefix       TEXT NOT NULL,
	token_hash   TEXT NOT NULL UNIQUE,
	expires_at   TEXT,
	issued_at    TEXT NOT NULL,
	last_used_at TEXT
);

CREATE TABLE IF NOT EXISTS user_sso (
	user_id       INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
	password_hash TEXT NOT NULL,
	updated_at    TEXT NOT NULL,
	last_auth_at  TEXT
);

CREATE TABLE IF NOT EXISTS sso_sessions (
	id           INTEGER PRIMARY KEY AUTOINCREMENT,
	user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	token_hash   TEXT NOT NULL UNIQUE,
	user_agent   TEXT NOT NULL DEFAULT '',
	ip           TEXT NOT NULL DEFAULT '',
	created_at   TEXT NOT NULL,
	expires_at   TEXT NOT NULL,
	last_seen_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sso_sessions_user ON sso_sessions(user_id);

CREATE TABLE IF NOT EXISTS projects (
	id                INTEGER PRIMARY KEY AUTOINCREMENT,
	name              TEXT NOT NULL,
	domain            TEXT NOT NULL UNIQUE,
	upstream          TEXT NOT NULL,
	enabled           INTEGER NOT NULL DEFAULT 1,
	is_system_panel   INTEGER NOT NULL DEFAULT 0,
	auth_mode         TEXT NOT NULL CHECK (auth_mode IN ('public', 'protected')),
	mtls_enabled      INTEGER NOT NULL DEFAULT 0,
	sso_enabled       INTEGER NOT NULL DEFAULT 0,
	token_enabled     INTEGER NOT NULL DEFAULT 0,
	groups_match      TEXT NOT NULL DEFAULT 'any' CHECK (groups_match IN ('any', 'all')),
	proxy_secret      TEXT NOT NULL DEFAULT '',
	note              TEXT NOT NULL DEFAULT '',
	created_at        TEXT NOT NULL,
	updated_at        TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS project_groups (
	project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
	group_name TEXT NOT NULL,
	PRIMARY KEY (project_id, group_name)
);

CREATE TABLE IF NOT EXISTS project_public_paths (
	project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
	pattern    TEXT NOT NULL,
	PRIMARY KEY (project_id, pattern)
);

CREATE TABLE IF NOT EXISTS audit_log (
	id           INTEGER PRIMARY KEY AUTOINCREMENT,
	timestamp    TEXT NOT NULL,
	actor        TEXT NOT NULL,
	action       TEXT NOT NULL,
	target_type  TEXT NOT NULL,
	target_id    TEXT NOT NULL,
	details_json TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_audit_log_ts ON audit_log(timestamp DESC);
`
	if _, err := s.pool.Exec(schema); err != nil {
		return fmt.Errorf("migrate sqlite schema: %w", err)
	}
	if err := s.migrateProxySecrets(); err != nil {
		return err
	}
	if err := s.migrateGroupsAndPanel(); err != nil {
		return err
	}
	if err := s.migrateVersions(); err != nil {
		return err
	}
	return s.migrateDomainsAndServers()
}

// migrateVersions adds the counter that tells two edits of one user or
// project apart.
func (s *Store) migrateVersions() error {
	for _, table := range []string{"users", "projects"} {
		var n int
		if err := s.pool.QueryRow(`SELECT COUNT(*) FROM pragma_table_info(?) WHERE name = 'version'`, table).Scan(&n); err != nil {
			return fmt.Errorf("inspect %s table: %w", table, err)
		}
		if n > 0 {
			continue
		}
		if _, err := s.pool.Exec(`ALTER TABLE ` + table + ` ADD COLUMN version INTEGER NOT NULL DEFAULT 1`); err != nil {
			return fmt.Errorf("add version to %s: %w", table, err)
		}
	}
	return nil
}

// migrateGroupsAndPanel backfills the first-class groups table from any
// existing user_groups / project_groups rows (leaving fresh databases empty)
// and moves legacy is_system_panel references into settings(panel_project_id).
func (s *Store) migrateGroupsAndPanel() error {
	now := time.Now().UTC().Format(time.RFC3339)
	if _, err := s.pool.Exec(`
		INSERT OR IGNORE INTO groups(name, description, created_at)
		SELECT DISTINCT group_name, '', ? FROM user_groups
		UNION
		SELECT DISTINCT group_name, '', ? FROM project_groups`, now, now); err != nil {
		return fmt.Errorf("backfill groups table: %w", err)
	}
	var existingPanelSetting string
	err := s.pool.QueryRow(`SELECT value FROM settings WHERE key = ?`, SettingPanelProjectID).Scan(&existingPanelSetting)
	if errors.Is(err, sql.ErrNoRows) {
		var panelID int64
		if qErr := s.pool.QueryRow(`SELECT id FROM projects WHERE is_system_panel = 1 LIMIT 1`).Scan(&panelID); qErr == nil && panelID > 0 {
			_, _ = s.pool.Exec(`INSERT OR IGNORE INTO settings(key, value) VALUES(?, ?)`, SettingPanelProjectID, strconv.FormatInt(panelID, 10))
		}
	}
	// The first characters of a token that somebody chose are part of a secret.
	// Those that Aegis makes start with aeg_ and eight hex digits.
	const made = `'aeg_[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]'`
	for _, q := range []string{
		`UPDATE user_tokens SET prefix = ?1 WHERE prefix != ?1 AND prefix NOT GLOB ` + made,
		`UPDATE audit_log SET details_json = json_set(details_json, '$.prefix', ?1)
			WHERE action IN ('user.token.issue', 'user.token.rotate') AND json_valid(details_json)
			AND json_extract(details_json, '$.prefix') != ?1 AND json_extract(details_json, '$.prefix') NOT GLOB ` + made,
	} {
		if _, err := s.pool.Exec(q, CustomTokenPrefix); err != nil {
			return fmt.Errorf("hide the start of custom tokens: %w", err)
		}
	}
	return nil
}

// CustomTokenPrefix is shown in place of the start of a token that somebody chose.
const CustomTokenPrefix = "custom"

// migrateProxySecrets upgrades databases from before every project had a
// proxy secret (it used to exist only for "Ashy" projects): the column is
// renamed, the Ashy flag dropped, and projects without a secret get one.
func (s *Store) migrateProxySecrets() error {
	cols := map[string]bool{}
	rows, err := s.pool.Query(`PRAGMA table_info(projects)`)
	if err != nil {
		return fmt.Errorf("inspect projects table: %w", err)
	}
	for rows.Next() {
		var (
			cid, notNull, pk int
			name, typ        string
			dflt             sql.NullString
		)
		if err := rows.Scan(&cid, &name, &typ, &notNull, &dflt, &pk); err != nil {
			_ = rows.Close()
			return err
		}
		cols[name] = true
	}
	_ = rows.Close()
	if cols["ashy_proxy_secret"] && !cols["proxy_secret"] {
		if _, err := s.pool.Exec(`ALTER TABLE projects RENAME COLUMN ashy_proxy_secret TO proxy_secret`); err != nil {
			return fmt.Errorf("rename proxy secret column: %w", err)
		}
	}
	if cols["ashy_enabled"] {
		if _, err := s.pool.Exec(`ALTER TABLE projects DROP COLUMN ashy_enabled`); err != nil {
			return fmt.Errorf("drop ashy_enabled column: %w", err)
		}
	}
	missing, err := s.pool.Query(`SELECT id FROM projects WHERE proxy_secret = ''`)
	if err != nil {
		return err
	}
	var ids []int64
	for missing.Next() {
		var id int64
		if err := missing.Scan(&id); err != nil {
			_ = missing.Close()
			return err
		}
		ids = append(ids, id)
	}
	_ = missing.Close()
	for _, id := range ids {
		secret, err := NewProxySecret()
		if err != nil {
			return err
		}
		if _, err := s.pool.Exec(`UPDATE projects SET proxy_secret = ? WHERE id = ?`, secret, id); err != nil {
			return err
		}
	}
	return nil
}

// NewProxySecret returns a fresh per-project secret that Caddy sends to the
// upstream as X-Proxy-Secret.
func NewProxySecret() (string, error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

// ---------- Settings ----------

func (s *Store) GetSetting(ctx context.Context, key string) (string, bool, error) {
	var val string
	err := s.db.QueryRowContext(ctx, `SELECT value FROM settings WHERE key = ?`, key).Scan(&val)
	if errors.Is(err, sql.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	return val, true, nil
}

func (s *Store) SetSetting(ctx context.Context, key, value string) error {
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO settings(key, value) VALUES(?, ?)
		ON CONFLICT(key) DO UPDATE SET value = excluded.value`, key, value)
	if err == nil {
		s.notifyMutate()
	}
	return err
}

func (s *Store) GetDomain(ctx context.Context) (string, error) {
	v, _, err := s.GetSetting(ctx, SettingDomain)
	return v, err
}

func (s *Store) GetSSOConfig(ctx context.Context) (SSOConfig, error) {
	domain, err := s.GetDomain(ctx)
	if err != nil {
		return SSOConfig{}, err
	}
	enStr, _, err := s.GetSetting(ctx, SettingSSOEnabled)
	if err != nil {
		return SSOConfig{}, err
	}
	waiting, _, err := s.GetSetting(ctx, SettingSSOWaiting)
	if err != nil {
		return SSOConfig{}, err
	}
	host, _, err := s.GetSetting(ctx, SettingSSOHost)
	if err != nil {
		return SSOConfig{}, err
	}
	ttlStr, _, err := s.GetSetting(ctx, SettingSSOSessionTTL)
	if err != nil {
		return SSOConfig{}, err
	}
	portStr, _, err := s.GetSetting(ctx, SettingSSOPortalPort)
	if err != nil {
		return SSOConfig{}, err
	}
	portalSecret, _, err := s.GetSetting(ctx, SettingSSOPortalKey)
	if err != nil {
		return SSOConfig{}, err
	}
	portalPort := DefaultSSOPortalPort
	if p, pErr := strconv.Atoi(portStr); pErr == nil && p > 0 {
		portalPort = p
	}
	ttl := DefaultSSOSessionTTL
	if ttlStr != "" {
		if parsed, pErr := strconv.Atoi(ttlStr); pErr == nil && parsed >= 300 {
			ttl = parsed
		}
	}
	cookieDomain := ""
	if domain != "" {
		cookieDomain = "." + domain
	}
	state := SSOOff
	switch {
	case enStr == "1" || enStr == "true":
		state = SSOActive
	case waiting == "1":
		state = SSOWaiting
	}
	return SSOConfig{
		Enabled:       state == SSOActive,
		State:         state,
		Host:          host,
		CookieDomain:  cookieDomain,
		SessionTTLSec: ttl,
		PortalPort:    portalPort,
		PortalSecret:  portalSecret,
	}, nil
}

// SetSSOConfig stores the SSO portal settings (CookieDomain is derived from
// the server domain and ignored here).
func (s *Store) SetSSOConfig(ctx context.Context, cfg SSOConfig) error {
	tx, err := s.begin(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	enVal, waitVal := "0", "0"
	if cfg.Enabled {
		enVal = "1"
	} else if cfg.State == SSOWaiting {
		waitVal = "1"
	}
	ttlSec := cfg.SessionTTLSec
	if ttlSec <= 0 {
		ttlSec = DefaultSSOSessionTTL
	}
	port := cfg.PortalPort
	if port <= 0 {
		port = DefaultSSOPortalPort
	}
	host := cfg.Host
	pairs := [][2]string{
		{SettingSSOEnabled, enVal},
		{SettingSSOWaiting, waitVal},
		{SettingSSOHost, host},
		{SettingSSOSessionTTL, strconv.Itoa(ttlSec)},
		{SettingSSOPortalPort, strconv.Itoa(port)},
		{SettingSSOPortalKey, cfg.PortalSecret},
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

// ---------- CA Keys ----------

func (s *Store) InsertCAKey(ctx context.Context, role, certPEM, keyPath, fingerprint, serial string, notBefore, notAfter time.Time) (*CAKey, error) {
	now := time.Now().UTC()
	res, err := s.db.ExecContext(ctx, `
		INSERT INTO ca_keys(role, cert_pem, key_path, fingerprint, serial, not_before, not_after, created_at)
		VALUES(?, ?, ?, ?, ?, ?, ?, ?)`,
		role, certPEM, keyPath, fingerprint, serial,
		notBefore.UTC().Format(time.RFC3339),
		notAfter.UTC().Format(time.RFC3339),
		now.Format(time.RFC3339),
	)
	if err != nil {
		return nil, err
	}
	id, _ := res.LastInsertId()
	s.notifyMutate()
	return &CAKey{
		ID:          id,
		Role:        role,
		CertPEM:     certPEM,
		KeyPath:     keyPath,
		Fingerprint: fingerprint,
		Serial:      serial,
		NotBefore:   notBefore.UTC(),
		NotAfter:    notAfter.UTC(),
		CreatedAt:   now,
	}, nil
}

func (s *Store) SetCAKeyPath(ctx context.Context, id int64, path string) error {
	_, err := s.db.ExecContext(ctx, `UPDATE ca_keys SET key_path = ? WHERE id = ?`, path, id)
	return err
}

func (s *Store) ListCAKeys(ctx context.Context) ([]CAKey, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, role, cert_pem, key_path, fingerprint, serial, not_before, not_after, created_at
		FROM ca_keys ORDER BY CASE role WHEN 'active' THEN 0 ELSE 1 END, id DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []CAKey
	for rows.Next() {
		var k CAKey
		var nb, na, ca string
		if err := rows.Scan(&k.ID, &k.Role, &k.CertPEM, &k.KeyPath, &k.Fingerprint, &k.Serial, &nb, &na, &ca); err != nil {
			return nil, err
		}
		k.NotBefore, _ = time.Parse(time.RFC3339, nb)
		k.NotAfter, _ = time.Parse(time.RFC3339, na)
		k.CreatedAt, _ = time.Parse(time.RFC3339, ca)
		out = append(out, k)
	}
	return out, rows.Err()
}

// CABundle is the content of ca.pem: every CA that is still trusted.
func CABundle(keys []CAKey) []byte {
	var b []byte
	for _, k := range keys {
		b = append(append(b, strings.TrimSpace(k.CertPEM)...), '\n')
	}
	return b
}

func (s *Store) GetActiveCA(ctx context.Context) (*CAKey, error) {
	keys, err := s.ListCAKeys(ctx)
	if err != nil {
		return nil, err
	}
	for i := range keys {
		if keys[i].Role == CARoleActive {
			return &keys[i], nil
		}
	}
	return nil, ErrNotFound
}

// RotateCAStart demotes existing active CA to retiring and inserts the new active CA.
// Any older retiring CAs (if a previous rotation wasn't finished) are returned for cleanup.
func (s *Store) RotateCAStart(ctx context.Context, certPEM, keyPath, fingerprint, serial string, notBefore, notAfter time.Time) (*CAKey, []CAKey, error) {
	tx, err := s.begin(ctx, nil)
	if err != nil {
		return nil, nil, err
	}
	defer func() { _ = tx.Rollback() }()

	// Collect any already-retiring CAs that will be evicted.
	var removed []CAKey
	rows, err := tx.QueryContext(ctx, `SELECT id, role, cert_pem, key_path, fingerprint, serial, not_before, not_after, created_at FROM ca_keys WHERE role = 'retiring'`)
	if err != nil {
		return nil, nil, err
	}
	for rows.Next() {
		var k CAKey
		var nb, na, ca string
		if err := rows.Scan(&k.ID, &k.Role, &k.CertPEM, &k.KeyPath, &k.Fingerprint, &k.Serial, &nb, &na, &ca); err != nil {
			_ = rows.Close()
			return nil, nil, err
		}
		k.NotBefore, _ = time.Parse(time.RFC3339, nb)
		k.NotAfter, _ = time.Parse(time.RFC3339, na)
		k.CreatedAt, _ = time.Parse(time.RFC3339, ca)
		removed = append(removed, k)
	}
	err = rows.Err()
	_ = rows.Close()
	if err != nil { // one that is missing here would keep its key
		return nil, nil, err
	}

	if _, err := tx.ExecContext(ctx, `DELETE FROM ca_keys WHERE role = 'retiring'`); err != nil {
		return nil, nil, err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE ca_keys SET role = 'retiring' WHERE role = 'active'`); err != nil {
		return nil, nil, err
	}
	now := time.Now().UTC()
	res, err := tx.ExecContext(ctx, `
		INSERT INTO ca_keys(role, cert_pem, key_path, fingerprint, serial, not_before, not_after, created_at)
		VALUES('active', ?, ?, ?, ?, ?, ?, ?)`,
		certPEM, keyPath, fingerprint, serial,
		notBefore.UTC().Format(time.RFC3339),
		notAfter.UTC().Format(time.RFC3339),
		now.Format(time.RFC3339),
	)
	if err != nil {
		return nil, nil, err
	}
	id, _ := res.LastInsertId()
	if err := tx.Commit(); err != nil {
		return nil, nil, err
	}
	s.notifyMutate()
	return &CAKey{
		ID:          id,
		Role:        CARoleActive,
		CertPEM:     certPEM,
		KeyPath:     keyPath,
		Fingerprint: fingerprint,
		Serial:      serial,
		NotBefore:   notBefore.UTC(),
		NotAfter:    notAfter.UTC(),
		CreatedAt:   now,
	}, removed, nil
}

// RotateCAFinish deletes all retiring CAs (cascading any remaining client certs signed by them).
func (s *Store) RotateCAFinish(ctx context.Context) ([]CAKey, error) {
	tx, err := s.begin(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	var removed []CAKey
	rows, err := tx.QueryContext(ctx, `SELECT id, role, cert_pem, key_path, fingerprint, serial, not_before, not_after, created_at FROM ca_keys WHERE role = 'retiring'`)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var k CAKey
		var nb, na, ca string
		if err := rows.Scan(&k.ID, &k.Role, &k.CertPEM, &k.KeyPath, &k.Fingerprint, &k.Serial, &nb, &na, &ca); err != nil {
			_ = rows.Close()
			return nil, err
		}
		removed = append(removed, k)
	}
	err = rows.Err()
	_ = rows.Close()
	if err != nil { // one that is missing here would keep its key
		return nil, err
	}

	if _, err := tx.ExecContext(ctx, `DELETE FROM ca_keys WHERE role = 'retiring'`); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	s.notifyMutate()
	return removed, nil
}

// RotateCAImmediate deletes all previous CAs (cascading all mTLS certs), revokes all SSO sessions,
// and installs the new active CA.
func (s *Store) RotateCAImmediate(ctx context.Context, certPEM, keyPath, fingerprint, serial string, notBefore, notAfter time.Time) (*CAKey, []CAKey, error) {
	tx, err := s.begin(ctx, nil)
	if err != nil {
		return nil, nil, err
	}
	defer func() { _ = tx.Rollback() }()

	var removed []CAKey
	rows, err := tx.QueryContext(ctx, `SELECT id, role, cert_pem, key_path, fingerprint, serial, not_before, not_after, created_at FROM ca_keys`)
	if err != nil {
		return nil, nil, err
	}
	for rows.Next() {
		var k CAKey
		var nb, na, ca string
		if err := rows.Scan(&k.ID, &k.Role, &k.CertPEM, &k.KeyPath, &k.Fingerprint, &k.Serial, &nb, &na, &ca); err != nil {
			_ = rows.Close()
			return nil, nil, err
		}
		removed = append(removed, k)
	}
	err = rows.Err()
	_ = rows.Close()
	if err != nil { // one that is missing here would keep its key
		return nil, nil, err
	}

	if _, err := tx.ExecContext(ctx, `DELETE FROM ca_keys`); err != nil {
		return nil, nil, err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM sso_sessions`); err != nil {
		return nil, nil, err
	}
	now := time.Now().UTC()
	res, err := tx.ExecContext(ctx, `
		INSERT INTO ca_keys(role, cert_pem, key_path, fingerprint, serial, not_before, not_after, created_at)
		VALUES('active', ?, ?, ?, ?, ?, ?, ?)`,
		certPEM, keyPath, fingerprint, serial,
		notBefore.UTC().Format(time.RFC3339),
		notAfter.UTC().Format(time.RFC3339),
		now.Format(time.RFC3339),
	)
	if err != nil {
		return nil, nil, err
	}
	id, _ := res.LastInsertId()
	if err := tx.Commit(); err != nil {
		return nil, nil, err
	}
	s.notifyMutate()
	return &CAKey{
		ID:          id,
		Role:        CARoleActive,
		CertPEM:     certPEM,
		KeyPath:     keyPath,
		Fingerprint: fingerprint,
		Serial:      serial,
		NotBefore:   notBefore.UTC(),
		NotAfter:    notAfter.UTC(),
		CreatedAt:   now,
	}, removed, nil
}

// ---------- Users & Groups ----------

func (s *Store) CreateUser(ctx context.Context, username string, groups []string, enabled bool, note string) (*User, error) {
	if username == ReservedRootActor {
		return nil, errors.New("username 'root' is reserved")
	}
	tx, err := s.begin(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	if err := requireGroupsExist(ctx, tx, groups); err != nil {
		return nil, err
	}
	now := time.Now().UTC().Format(time.RFC3339)
	en := 0
	if enabled {
		en = 1
	}
	res, err := tx.ExecContext(ctx, `
		INSERT INTO users(username, enabled, note, created_at, updated_at)
		VALUES(?, ?, ?, ?, ?)`, username, en, note, now, now)
	if err != nil {
		if isUniqueConstraint(err) {
			return nil, ErrConflict
		}
		return nil, err
	}
	id, _ := res.LastInsertId()
	for _, g := range dedupeSort(groups) {
		if _, err := tx.ExecContext(ctx, `INSERT INTO user_groups(user_id, group_name) VALUES(?, ?)`, id, g); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	s.notifyMutate()
	return s.GetUserByUsername(ctx, username)
}

// UserPatch names the fields of a user to change; nil leaves a field alone.
type UserPatch struct {
	Groups  *[]string
	Enabled *bool
	Note    *string
	Version *int64 // refuse with ErrChanged if the user is no longer at it
}

func (s *Store) UpdateUser(ctx context.Context, username string, groups []string, enabled bool, note string) (*User, error) {
	_, u, err := s.PatchUser(ctx, username, UserPatch{Groups: &groups, Enabled: &enabled, Note: &note})
	return u, err
}

// PatchUser changes the named fields and returns the user before and after.
// With ErrChanged, before is the present state.
func (s *Store) PatchUser(ctx context.Context, username string, p UserPatch) (before, after *User, err error) {
	err = s.InTx(ctx, true, func(t *Store) error {
		var err error
		if before, err = t.GetUserByUsername(ctx, username); err != nil {
			return err
		}
		if p.Version != nil && *p.Version != before.Version {
			return ErrChanged
		}
		next := *before
		if p.Groups != nil {
			next.Groups = dedupeSort(*p.Groups)
			if err := requireGroupsExist(ctx, t.db, next.Groups); err != nil {
				return err
			}
		}
		if p.Enabled != nil {
			next.Enabled = *p.Enabled
		}
		if p.Note != nil {
			next.Note = *p.Note
		}
		if next.Enabled == before.Enabled && next.Note == before.Note && slices.Equal(next.Groups, before.Groups) {
			after = before
			return nil
		}
		if _, err := t.db.ExecContext(ctx, `UPDATE users SET enabled = ?, note = ?, version = version + 1, updated_at = ? WHERE id = ?`,
			boolInt(next.Enabled), next.Note, time.Now().UTC().Format(time.RFC3339), before.ID); err != nil {
			return err
		}
		if _, err := t.db.ExecContext(ctx, `DELETE FROM user_groups WHERE user_id = ?`, before.ID); err != nil {
			return err
		}
		for _, g := range next.Groups {
			if _, err := t.db.ExecContext(ctx, `INSERT INTO user_groups(user_id, group_name) VALUES(?, ?)`, before.ID, g); err != nil {
				return err
			}
		}
		if !next.Enabled {
			if _, err := t.db.ExecContext(ctx, `DELETE FROM sso_sessions WHERE user_id = ?`, before.ID); err != nil {
				return err
			}
		}
		t.notifyMutate()
		after, err = t.GetUserByUsername(ctx, username)
		return err
	})
	return before, after, err
}

func (s *Store) DeleteUser(ctx context.Context, username string) error {
	res, err := s.db.ExecContext(ctx, `DELETE FROM users WHERE username = ?`, username)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrNotFound
	}
	s.notifyMutate()
	return nil
}

func (s *Store) GetUserByUsername(ctx context.Context, username string) (*User, error) {
	tx, err := s.begin(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	var u User
	var en int
	var ca, ua string
	err = tx.QueryRowContext(ctx, `
		SELECT id, username, enabled, note, version, created_at, updated_at
		FROM users WHERE username = ?`, username).Scan(&u.ID, &u.Username, &en, &u.Note, &u.Version, &ca, &ua)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	u.Enabled = en == 1
	u.CreatedAt, _ = time.Parse(time.RFC3339, ca)
	u.UpdatedAt, _ = time.Parse(time.RFC3339, ua)
	if err := s.hydrateUserQ(ctx, tx, &u); err != nil {
		return nil, err
	}
	return &u, nil
}

func (s *Store) GetUserByID(ctx context.Context, id int64) (*User, error) {
	return s.getUserByIDQ(ctx, s.db, id)
}

func (s *Store) getUserByIDQ(ctx context.Context, q querier, id int64) (*User, error) {
	var u User
	var en int
	var ca, ua string
	err := q.QueryRowContext(ctx, `
		SELECT id, username, enabled, note, version, created_at, updated_at
		FROM users WHERE id = ?`, id).Scan(&u.ID, &u.Username, &en, &u.Note, &u.Version, &ca, &ua)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	u.Enabled = en == 1
	u.CreatedAt, _ = time.Parse(time.RFC3339, ca)
	u.UpdatedAt, _ = time.Parse(time.RFC3339, ua)
	if err := s.hydrateUserQ(ctx, q, &u); err != nil {
		return nil, err
	}
	return &u, nil
}

func (s *Store) ListUsers(ctx context.Context) ([]User, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, username, enabled, note, version, created_at, updated_at
		FROM users ORDER BY username ASC`)
	if err != nil {
		return nil, err
	}
	var users []User
	for rows.Next() {
		var u User
		var en int
		var ca, ua string
		if err := rows.Scan(&u.ID, &u.Username, &en, &u.Note, &u.Version, &ca, &ua); err != nil {
			_ = rows.Close()
			return nil, err
		}
		u.Enabled = en == 1
		u.CreatedAt, _ = time.Parse(time.RFC3339, ca)
		u.UpdatedAt, _ = time.Parse(time.RFC3339, ua)
		users = append(users, u)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return nil, err
	}
	_ = rows.Close()

	for i := range users {
		if err := s.hydrateUser(ctx, &users[i]); err != nil {
			return nil, err
		}
	}
	if users == nil {
		users = []User{}
	}
	return users, nil
}

func (s *Store) hydrateUser(ctx context.Context, u *User) error {
	return s.hydrateUserQ(ctx, s.db, u)
}

func (s *Store) hydrateUserQ(ctx context.Context, q querier, u *User) error {
	// Groups
	rows, err := q.QueryContext(ctx, `SELECT group_name FROM user_groups WHERE user_id = ? ORDER BY group_name ASC`, u.ID)
	if err != nil {
		return err
	}
	u.Groups = []string{}
	for rows.Next() {
		var g string
		if err := rows.Scan(&g); err != nil {
			_ = rows.Close()
			return err
		}
		u.Groups = append(u.Groups, g)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return err
	}
	_ = rows.Close()

	// mTLS (0..1)
	var m UserMTLS
	var nb, na, ia string
	var lu sql.NullString
	err = q.QueryRowContext(ctx, `
		SELECT user_id, ca_id, serial, fingerprint, cert_pem, not_before, not_after, issued_at, last_used_at
		FROM user_mtls WHERE user_id = ?`, u.ID).Scan(&m.UserID, &m.CAID, &m.Serial, &m.Fingerprint, &m.CertPEM, &nb, &na, &ia, &lu)
	if err == nil {
		m.NotBefore, _ = time.Parse(time.RFC3339, nb)
		m.NotAfter, _ = time.Parse(time.RFC3339, na)
		m.IssuedAt, _ = time.Parse(time.RFC3339, ia)
		if lu.Valid && lu.String != "" {
			if t, pErr := time.Parse(time.RFC3339, lu.String); pErr == nil {
				m.LastUsedAt = &t
			}
		}
		u.MTLS = &m
	} else if !errors.Is(err, sql.ErrNoRows) {
		return err
	}

	// Token (0..1)
	var tok UserToken
	var exp, tlu sql.NullString
	var tia string
	err = q.QueryRowContext(ctx, `
		SELECT user_id, prefix, token_hash, expires_at, issued_at, last_used_at
		FROM user_tokens WHERE user_id = ?`, u.ID).Scan(&tok.UserID, &tok.Prefix, &tok.TokenHash, &exp, &tia, &tlu)
	if err == nil {
		tok.IssuedAt, _ = time.Parse(time.RFC3339, tia)
		if exp.Valid && exp.String != "" {
			t, _ := time.Parse(time.RFC3339, exp.String) // unreadable: long expired
			tok.ExpiresAt = &t
		}
		if tlu.Valid && tlu.String != "" {
			if t, pErr := time.Parse(time.RFC3339, tlu.String); pErr == nil {
				tok.LastUsedAt = &t
			}
		}
		u.Token = &tok
	} else if !errors.Is(err, sql.ErrNoRows) {
		return err
	}

	// SSO (0..1)
	var sso UserSSO
	var sua string
	var sla sql.NullString
	err = q.QueryRowContext(ctx, `
		SELECT user_id, password_hash, updated_at, last_auth_at
		FROM user_sso WHERE user_id = ?`, u.ID).Scan(&sso.UserID, &sso.PasswordHash, &sua, &sla)
	if err == nil {
		sso.UpdatedAt, _ = time.Parse(time.RFC3339, sua)
		if sla.Valid && sla.String != "" {
			if t, pErr := time.Parse(time.RFC3339, sla.String); pErr == nil {
				sso.LastAuthAt = &t
			}
		}
		u.SSO = &sso
	} else if !errors.Is(err, sql.ErrNoRows) {
		return err
	}

	// Active SSO session count
	now := time.Now().UTC().Format(time.RFC3339)
	_ = q.QueryRowContext(ctx, `SELECT COUNT(*) FROM sso_sessions WHERE user_id = ? AND expires_at > ? AND parent_id IS NULL`, u.ID, now).Scan(&u.Sessions)
	return nil
}

// ---------- User Credentials (0..1 of each) ----------

func (s *Store) SetUserMTLS(ctx context.Context, userID, caID int64, serial, fingerprint, certPEM string, notBefore, notAfter time.Time, allowReplace bool) error {
	now := time.Now().UTC().Format(time.RFC3339)
	var err error
	if allowReplace {
		_, err = s.db.ExecContext(ctx, `
			INSERT INTO user_mtls(user_id, ca_id, serial, fingerprint, cert_pem, not_before, not_after, issued_at)
			VALUES(?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(user_id) DO UPDATE SET
				ca_id = excluded.ca_id,
				serial = excluded.serial,
				fingerprint = excluded.fingerprint,
				cert_pem = excluded.cert_pem,
				not_before = excluded.not_before,
				not_after = excluded.not_after,
				issued_at = excluded.issued_at,
				last_used_at = NULL`,
			userID, caID, serial, fingerprint, certPEM,
			notBefore.UTC().Format(time.RFC3339),
			notAfter.UTC().Format(time.RFC3339),
			now,
		)
	} else {
		_, err = s.db.ExecContext(ctx, `
			INSERT INTO user_mtls(user_id, ca_id, serial, fingerprint, cert_pem, not_before, not_after, issued_at)
			VALUES(?, ?, ?, ?, ?, ?, ?, ?)`,
			userID, caID, serial, fingerprint, certPEM,
			notBefore.UTC().Format(time.RFC3339),
			notAfter.UTC().Format(time.RFC3339),
			now,
		)
	}
	if err != nil {
		if isUniqueConstraint(err) {
			return ErrConflict
		}
		return err
	}
	s.notifyMutate()
	return nil
}

func (s *Store) DeleteUserMTLS(ctx context.Context, userID int64) error {
	res, err := s.db.ExecContext(ctx, `DELETE FROM user_mtls WHERE user_id = ?`, userID)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrNotFound
	}
	s.notifyMutate()
	return nil
}

func (s *Store) FindUserByMTLSFingerprint(ctx context.Context, fingerprint string) (*User, *UserMTLS, error) {
	fp := strings.ToLower(fingerprint)
	tx, err := s.begin(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, nil, err
	}
	defer func() { _ = tx.Rollback() }()

	var userID int64
	err = tx.QueryRowContext(ctx, `SELECT user_id FROM user_mtls WHERE fingerprint = ?`, fp).Scan(&userID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil, ErrNotFound
	}
	if err != nil {
		return nil, nil, err
	}
	u, err := s.getUserByIDQ(ctx, tx, userID)
	if err != nil {
		return nil, nil, err
	}
	if u.MTLS == nil || strings.ToLower(u.MTLS.Fingerprint) != fp {
		return nil, nil, ErrNotFound
	}
	return u, u.MTLS, nil
}

func (s *Store) TouchUserMTLS(ctx context.Context, userID int64, now time.Time) {
	_, _ = s.db.ExecContext(ctx, `UPDATE user_mtls SET last_used_at = ? WHERE user_id = ?`, now.UTC().Format(time.RFC3339), userID)
}

func (s *Store) SetUserToken(ctx context.Context, userID int64, prefix, tokenHash string, expiresAt *time.Time, allowReplace bool) error {
	now := time.Now().UTC().Format(time.RFC3339)
	var expVal any
	if expiresAt != nil {
		expVal = expiresAt.UTC().Format(time.RFC3339)
	}
	var err error
	if allowReplace {
		_, err = s.db.ExecContext(ctx, `
			INSERT INTO user_tokens(user_id, prefix, token_hash, expires_at, issued_at)
			VALUES(?, ?, ?, ?, ?)
			ON CONFLICT(user_id) DO UPDATE SET
				prefix = excluded.prefix,
				token_hash = excluded.token_hash,
				expires_at = excluded.expires_at,
				issued_at = excluded.issued_at,
				last_used_at = NULL`,
			userID, prefix, tokenHash, expVal, now,
		)
	} else {
		_, err = s.db.ExecContext(ctx, `
			INSERT INTO user_tokens(user_id, prefix, token_hash, expires_at, issued_at)
			VALUES(?, ?, ?, ?, ?)`,
			userID, prefix, tokenHash, expVal, now,
		)
	}
	if err != nil {
		if isUniqueConstraint(err) {
			return ErrConflict
		}
		return err
	}
	s.notifyMutate()
	return nil
}

func (s *Store) DeleteUserToken(ctx context.Context, userID int64) error {
	res, err := s.db.ExecContext(ctx, `DELETE FROM user_tokens WHERE user_id = ?`, userID)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrNotFound
	}
	s.notifyMutate()
	return nil
}

func (s *Store) FindUserByTokenHash(ctx context.Context, tokenHash string) (*User, *UserToken, error) {
	tx, err := s.begin(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, nil, err
	}
	defer func() { _ = tx.Rollback() }()

	var userID int64
	err = tx.QueryRowContext(ctx, `SELECT user_id FROM user_tokens WHERE token_hash = ?`, tokenHash).Scan(&userID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil, ErrNotFound
	}
	if err != nil {
		return nil, nil, err
	}
	u, err := s.getUserByIDQ(ctx, tx, userID)
	if err != nil {
		return nil, nil, err
	}
	if u.Token == nil || u.Token.TokenHash != tokenHash {
		return nil, nil, ErrNotFound
	}
	return u, u.Token, nil
}

func (s *Store) TouchUserToken(ctx context.Context, userID int64, now time.Time) {
	_, _ = s.db.ExecContext(ctx, `UPDATE user_tokens SET last_used_at = ? WHERE user_id = ?`, now.UTC().Format(time.RFC3339), userID)
}

func (s *Store) SetUserSSO(ctx context.Context, userID int64, passwordHash string) error {
	tx, err := s.begin(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	now := time.Now().UTC().Format(time.RFC3339)
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO user_sso(user_id, password_hash, updated_at)
		VALUES(?, ?, ?)
		ON CONFLICT(user_id) DO UPDATE SET
			password_hash = excluded.password_hash,
			updated_at = excluded.updated_at`,
		userID, passwordHash, now,
	); err != nil {
		return err
	}
	// Rotating or setting password invalidates any prior SSO sessions.
	if _, err := tx.ExecContext(ctx, `DELETE FROM sso_sessions WHERE user_id = ?`, userID); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	s.notifyMutate()
	return nil
}

func (s *Store) DeleteUserSSO(ctx context.Context, userID int64) error {
	tx, err := s.begin(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	res, err := tx.ExecContext(ctx, `DELETE FROM user_sso WHERE user_id = ?`, userID)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrNotFound
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM sso_sessions WHERE user_id = ?`, userID); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	s.notifyMutate()
	return nil
}

func (s *Store) TouchUserSSO(ctx context.Context, userID int64, now time.Time) {
	_, _ = s.db.ExecContext(ctx, `UPDATE user_sso SET last_auth_at = ? WHERE user_id = ?`, now.UTC().Format(time.RFC3339), userID)
}

// ---------- SSO Sessions ----------

func (s *Store) CreateSSOSession(ctx context.Context, userID int64, tokenHash, userAgent, ip string, expiresAt time.Time) (*SSOSession, error) {
	now := time.Now().UTC()
	res, err := s.db.ExecContext(ctx, `
		INSERT INTO sso_sessions(user_id, token_hash, user_agent, ip, created_at, expires_at, last_seen_at)
		VALUES(?, ?, ?, ?, ?, ?, ?)`,
		userID, tokenHash, userAgent, ip,
		now.Format(time.RFC3339),
		expiresAt.UTC().Format(time.RFC3339),
		now.Format(time.RFC3339),
	)
	if err != nil {
		return nil, err
	}
	id, _ := res.LastInsertId()
	return &SSOSession{
		ID:         id,
		UserID:     userID,
		TokenHash:  tokenHash,
		UserAgent:  userAgent,
		IP:         ip,
		CreatedAt:  now,
		ExpiresAt:  expiresAt.UTC(),
		LastSeenAt: now,
	}, nil
}

func (s *Store) FindUserBySessionHash(ctx context.Context, tokenHash string, now time.Time) (*User, *SSOSession, error) {
	tx, err := s.begin(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, nil, err
	}

	var sess SSOSession
	var ca, ea, ls string
	err = tx.QueryRowContext(ctx, `
		SELECT id, user_id, token_hash, user_agent, ip, created_at, expires_at, last_seen_at, host
		FROM sso_sessions WHERE token_hash = ?`, tokenHash).Scan(
		&sess.ID, &sess.UserID, &sess.TokenHash, &sess.UserAgent, &sess.IP, &ca, &ea, &ls, &sess.Host,
	)
	if errors.Is(err, sql.ErrNoRows) {
		_ = tx.Rollback()
		return nil, nil, ErrNotFound
	}
	if err != nil {
		_ = tx.Rollback()
		return nil, nil, err
	}
	sess.CreatedAt, _ = time.Parse(time.RFC3339, ca)
	sess.ExpiresAt, _ = time.Parse(time.RFC3339, ea)
	sess.LastSeenAt, _ = time.Parse(time.RFC3339, ls)
	if !sess.ExpiresAt.After(now.UTC()) {
		_ = tx.Rollback()
		_, _ = s.db.ExecContext(ctx, `DELETE FROM sso_sessions WHERE id = ?`, sess.ID)
		return nil, nil, ErrNotFound
	}
	u, err := s.getUserByIDQ(ctx, tx, sess.UserID)
	_ = tx.Rollback()
	if err != nil {
		return nil, nil, err
	}
	if u.SSO == nil {
		return nil, nil, ErrNotFound
	}
	return u, &sess, nil
}

func (s *Store) TouchSSOSession(ctx context.Context, sessionID int64, now time.Time) {
	_, _ = s.db.ExecContext(ctx, `UPDATE sso_sessions SET last_seen_at = ? WHERE id = ?`, now.UTC().Format(time.RFC3339), sessionID)
}

// StartSSOSession creates the session of somebody whose password was just
// checked against passwordHash, and ends the ones of former. It gives
// ErrNotFound when the password, the user or the portal has changed since
// then: what ended their sessions must not miss this one.
func (s *Store) StartSSOSession(ctx context.Context, userID int64, passwordHash, tokenHash, userAgent, ip string, expiresAt time.Time, former []string) error {
	return s.InTx(ctx, true, func(t *Store) error {
		var valid bool
		if err := t.db.QueryRowContext(ctx, `
			SELECT EXISTS (SELECT 1 FROM users u JOIN user_sso p ON p.user_id = u.id
				WHERE u.id = ? AND u.enabled = 1 AND p.password_hash = ? AND p.password_hash != '')
			AND EXISTS (SELECT 1 FROM settings WHERE key = ? AND value IN ('1', 'true'))`,
			userID, passwordHash, SettingSSOEnabled).Scan(&valid); err != nil {
			return err
		}
		if !valid {
			return ErrNotFound
		}
		if err := t.DeleteSSOSessionsByHash(ctx, former); err != nil {
			return err
		}
		_, err := t.CreateSSOSession(ctx, userID, tokenHash, userAgent, ip, expiresAt)
		return err
	})
}

// DeleteSSOSessionsByHash ends sessions, each with those linked to it.
func (s *Store) DeleteSSOSessionsByHash(ctx context.Context, tokenHashes []string) error {
	if len(tokenHashes) == 0 {
		return nil
	}
	list, err := json.Marshal(tokenHashes)
	if err != nil {
		return err
	}
	res, err := s.db.ExecContext(ctx, `
		WITH root(id) AS (SELECT COALESCE(parent_id, id) FROM sso_sessions WHERE token_hash IN (SELECT value FROM json_each(?)))
		DELETE FROM sso_sessions WHERE id IN (SELECT id FROM root) OR parent_id IN (SELECT id FROM root)`, string(list))
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n > 0 {
		s.notifyMutate()
	}
	return nil
}

// ExpiredBetween lists the enabled users whose certificate or token ran out
// after from and not after to: "mtls" or "token" by user name.
func (s *Store) ExpiredBetween(ctx context.Context, from, to time.Time) (map[string][]string, error) {
	a, b := from.UTC().Format(time.RFC3339), to.UTC().Format(time.RFC3339)
	rows, err := s.db.QueryContext(ctx, `
		SELECT u.username, 'mtls' FROM users u JOIN user_mtls m ON m.user_id = u.id WHERE u.enabled = 1 AND m.not_after > ? AND m.not_after <= ?
		UNION ALL
		SELECT u.username, 'token' FROM users u JOIN user_tokens k ON k.user_id = u.id WHERE u.enabled = 1 AND k.expires_at > ? AND k.expires_at <= ?`,
		a, b, a, b)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string][]string{}
	for rows.Next() {
		var name, method string
		if err := rows.Scan(&name, &method); err != nil {
			return nil, err
		}
		out[name] = append(out[name], method)
	}
	return out, rows.Err()
}

func (s *Store) DeleteUserSSOSessions(ctx context.Context, userID int64) (int64, error) {
	res, err := s.db.ExecContext(ctx, `DELETE FROM sso_sessions WHERE user_id = ?`, userID)
	if err != nil {
		return 0, err
	}
	n, _ := res.RowsAffected()
	s.notifyMutate()
	return n, nil
}

// DeleteAllSSOSessions revokes every active SSO session (e.g. when turning off the SSO portal).
func (s *Store) DeleteAllSSOSessions(ctx context.Context) (int64, error) {
	res, err := s.db.ExecContext(ctx, `DELETE FROM sso_sessions`)
	if err != nil {
		return 0, err
	}
	n, _ := res.RowsAffected()
	s.notifyMutate()
	return n, nil
}

func (s *Store) ListUserSSOSessions(ctx context.Context, userID int64) ([]SSOSession, error) {
	now := time.Now().UTC().Format(time.RFC3339)
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, user_id, user_agent, ip, created_at, expires_at, last_seen_at
		FROM sso_sessions WHERE user_id = ? AND expires_at > ? AND parent_id IS NULL ORDER BY last_seen_at DESC`, userID, now)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []SSOSession{}
	for rows.Next() {
		var sess SSOSession
		var ca, ea, ls string
		if err := rows.Scan(&sess.ID, &sess.UserID, &sess.UserAgent, &sess.IP, &ca, &ea, &ls); err != nil {
			return nil, err
		}
		sess.CreatedAt, _ = time.Parse(time.RFC3339, ca)
		sess.ExpiresAt, _ = time.Parse(time.RFC3339, ea)
		sess.LastSeenAt, _ = time.Parse(time.RFC3339, ls)
		out = append(out, sess)
	}
	return out, rows.Err()
}

func (s *Store) PruneExpiredSessions(ctx context.Context, now time.Time) {
	_, _ = s.db.ExecContext(ctx, `DELETE FROM sso_sessions WHERE expires_at <= ?`, now.UTC().Format(time.RFC3339))
}

// ---------- Projects ----------

func (s *Store) CreateProject(ctx context.Context, in ProjectInput) (*Project, error) {
	tx, err := s.begin(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	if err := requireGroupsExist(ctx, tx, in.Groups); err != nil {
		return nil, err
	}
	if in.GroupsMatch == "" {
		in.GroupsMatch = MatchAny
	}
	now := time.Now().UTC().Format(time.RFC3339)
	res, err := tx.ExecContext(ctx, `
		INSERT INTO projects(
			name, domain, upstream, enabled, is_system_panel,
			auth_mode, mtls_enabled, sso_enabled, token_enabled,
			groups_match, proxy_secret, note, created_at, updated_at, server_id
		) VALUES(?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT id FROM servers WHERE name = ?))`,
		in.Name, legacyDomain(in), in.Upstream, boolInt(in.Enabled),
		in.AuthMode, boolInt(in.MTLSEnabled), boolInt(in.SSOEnabled), boolInt(in.TokenEnabled),
		in.GroupsMatch, in.ProxySecret, in.Note, now, now, in.Server,
	)
	if err != nil {
		if isUniqueConstraint(err) {
			return nil, ErrConflict
		}
		return nil, err
	}
	id, _ := res.LastInsertId()
	if err := saveProjectHosts(ctx, tx, id, in.Domains); err != nil {
		return nil, err
	}
	for _, g := range dedupeSort(in.Groups) {
		if _, err := tx.ExecContext(ctx, `INSERT INTO project_groups(project_id, group_name) VALUES(?, ?)`, id, g); err != nil {
			return nil, err
		}
	}
	for _, p := range dedupeSort(in.PublicPaths) {
		if _, err := tx.ExecContext(ctx, `INSERT INTO project_public_paths(project_id, pattern) VALUES(?, ?)`, id, p); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	s.notifyMutate()
	return s.GetProjectByID(ctx, id)
}

func (s *Store) UpdateProject(ctx context.Context, id int64, in ProjectInput) (*Project, error) {
	tx, err := s.begin(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	if err := requireGroupsExist(ctx, tx, in.Groups); err != nil {
		return nil, err
	}
	if in.GroupsMatch == "" {
		in.GroupsMatch = MatchAny
	}
	now := time.Now().UTC().Format(time.RFC3339)
	res, err := tx.ExecContext(ctx, `
		UPDATE projects SET
			name = ?, domain = ?, upstream = ?, enabled = ?, is_system_panel = 0,
			auth_mode = ?, mtls_enabled = ?, sso_enabled = ?, token_enabled = ?,
			groups_match = ?, proxy_secret = ?, note = ?, version = version + 1, updated_at = ?,
			server_id = (SELECT id FROM servers WHERE name = ?)
		WHERE id = ?`,
		in.Name, legacyDomain(in), in.Upstream, boolInt(in.Enabled),
		in.AuthMode, boolInt(in.MTLSEnabled), boolInt(in.SSOEnabled), boolInt(in.TokenEnabled),
		in.GroupsMatch, in.ProxySecret, in.Note, now, in.Server, id,
	)
	if err != nil {
		if isUniqueConstraint(err) {
			return nil, ErrConflict
		}
		return nil, err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return nil, ErrNotFound
	}
	if err := saveProjectHosts(ctx, tx, id, in.Domains); err != nil {
		return nil, err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM project_groups WHERE project_id = ?`, id); err != nil {
		return nil, err
	}
	for _, g := range dedupeSort(in.Groups) {
		if _, err := tx.ExecContext(ctx, `INSERT INTO project_groups(project_id, group_name) VALUES(?, ?)`, id, g); err != nil {
			return nil, err
		}
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM project_public_paths WHERE project_id = ?`, id); err != nil {
		return nil, err
	}
	for _, p := range dedupeSort(in.PublicPaths) {
		if _, err := tx.ExecContext(ctx, `INSERT INTO project_public_paths(project_id, pattern) VALUES(?, ?)`, id, p); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	s.notifyMutate()
	return s.GetProjectByID(ctx, id)
}

func (s *Store) DeleteProject(ctx context.Context, id int64) error {
	res, err := s.db.ExecContext(ctx, `DELETE FROM projects WHERE id = ?`, id)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrNotFound
	}
	if cur, ok, _ := s.GetSetting(ctx, SettingPanelProjectID); ok && cur == strconv.FormatInt(id, 10) {
		_, _ = s.db.ExecContext(ctx, `DELETE FROM settings WHERE key = ?`, SettingPanelProjectID)
	}
	s.notifyMutate()
	return nil
}

func (s *Store) GetProjectByID(ctx context.Context, id int64) (*Project, error) {
	return s.getProjectWhere(ctx, `WHERE id = ?`, id)
}

func (s *Store) GetProjectByDomain(ctx context.Context, domain string) (*Project, error) {
	return s.getProjectWhere(ctx, `WHERE id = (SELECT project_id FROM project_hosts WHERE host = ?)`, strings.ToLower(strings.TrimSpace(domain)))
}

func (s *Store) GetProjectByNameOrDomain(ctx context.Context, key string) (*Project, error) {
	k := strings.TrimSpace(key)
	if id, err := strconv.ParseInt(k, 10, 64); err == nil && id > 0 {
		if p, err := s.GetProjectByID(ctx, id); err == nil {
			return p, nil
		}
	}
	if p, err := s.GetProjectByDomain(ctx, k); err == nil {
		return p, nil
	}
	ids, err := queryStrings(ctx, s.db, `SELECT id FROM projects WHERE lower(name) = lower(?) ORDER BY id`, k)
	if err != nil {
		return nil, err
	}
	switch len(ids) {
	case 0:
		return nil, ErrNotFound
	case 1:
		id, _ := strconv.ParseInt(ids[0], 10, 64)
		return s.GetProjectByID(ctx, id)
	}
	return nil, fmt.Errorf("%w: %d projects are called %q. Use a domain or the ID: %s", ErrAmbiguous, len(ids), k, strings.Join(ids, ", "))
}

// ProjectNameTaken reports whether another project than id has this name.
func (s *Store) ProjectNameTaken(ctx context.Context, name string, id int64) (bool, error) {
	var n int
	err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM projects WHERE lower(name) = lower(?) AND id != ?`, name, id).Scan(&n)
	return n > 0, err
}

// UsersWithCertsOf lists who still has a valid certificate from a CA in role.
func (s *Store) UsersWithCertsOf(ctx context.Context, role string) ([]string, error) {
	return queryStrings(ctx, s.db, `
		SELECT u.username FROM user_mtls m
		JOIN users u ON u.id = m.user_id
		JOIN ca_keys c ON c.id = m.ca_id
		WHERE c.role = ? AND m.not_after > ? ORDER BY u.username`, role, time.Now().UTC().Format(time.RFC3339))
}

func queryStrings(ctx context.Context, q querier, query string, args ...any) ([]string, error) {
	rows, err := q.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []string{}
	for rows.Next() {
		var v string
		if err := rows.Scan(&v); err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, rows.Err()
}

func (s *Store) GetPanelProject(ctx context.Context) (*Project, error) {
	idStr, ok, err := s.GetSetting(ctx, SettingPanelProjectID)
	if err != nil {
		return nil, err
	}
	if !ok || strings.TrimSpace(idStr) == "" {
		return nil, ErrNotFound
	}
	id, err := strconv.ParseInt(strings.TrimSpace(idStr), 10, 64)
	if err != nil || id <= 0 {
		return nil, ErrNotFound
	}
	return s.GetProjectByID(ctx, id)
}

func (s *Store) SetPanelProjectID(ctx context.Context, id int64) error {
	if id <= 0 {
		_, err := s.db.ExecContext(ctx, `DELETE FROM settings WHERE key = ?`, SettingPanelProjectID)
		if err == nil {
			s.notifyMutate()
		}
		return err
	}
	return s.SetSetting(ctx, SettingPanelProjectID, strconv.FormatInt(id, 10))
}

func (s *Store) getProjectWhere(ctx context.Context, where string, args ...any) (*Project, error) {
	tx, err := s.begin(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	var p Project
	var en, mtls, sso, tok int
	var ca, ua string
	err = tx.QueryRowContext(ctx, `
		SELECT id, name, upstream, enabled,
			auth_mode, mtls_enabled, sso_enabled, token_enabled,
			groups_match, proxy_secret, note, version, created_at, updated_at,
			COALESCE(server_id, 0), COALESCE((SELECT name FROM servers WHERE id = server_id), '')
		FROM projects `+where, args...).Scan(
		&p.ID, &p.Name, &p.Upstream, &en,
		&p.AuthMode, &mtls, &sso, &tok,
		&p.GroupsMatch, &p.ProxySecret, &p.Note, &p.Version, &ca, &ua, &p.ServerID, &p.Server,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	p.Enabled = en == 1
	p.MTLSEnabled = mtls == 1
	p.SSOEnabled = sso == 1
	p.TokenEnabled = tok == 1
	p.CreatedAt, _ = time.Parse(time.RFC3339, ca)
	p.UpdatedAt, _ = time.Parse(time.RFC3339, ua)
	if err := s.hydrateProjectQ(ctx, tx, &p); err != nil {
		return nil, err
	}
	return &p, nil
}

func (s *Store) ListProjects(ctx context.Context) ([]Project, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, name, upstream, enabled,
			auth_mode, mtls_enabled, sso_enabled, token_enabled,
			groups_match, proxy_secret, note, version, created_at, updated_at,
			COALESCE(server_id, 0), COALESCE((SELECT name FROM servers WHERE id = server_id), '')
		FROM projects ORDER BY lower(name), id`)
	if err != nil {
		return nil, err
	}
	var out []Project
	for rows.Next() {
		var p Project
		var en, mtls, sso, tok int
		var ca, ua string
		if err := rows.Scan(
			&p.ID, &p.Name, &p.Upstream, &en,
			&p.AuthMode, &mtls, &sso, &tok,
			&p.GroupsMatch, &p.ProxySecret, &p.Note, &p.Version, &ca, &ua, &p.ServerID, &p.Server,
		); err != nil {
			_ = rows.Close()
			return nil, err
		}
		p.Enabled = en == 1
		p.MTLSEnabled = mtls == 1
		p.SSOEnabled = sso == 1
		p.TokenEnabled = tok == 1
		p.CreatedAt, _ = time.Parse(time.RFC3339, ca)
		p.UpdatedAt, _ = time.Parse(time.RFC3339, ua)
		out = append(out, p)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return nil, err
	}
	_ = rows.Close()

	for i := range out {
		if err := s.hydrateProject(ctx, &out[i]); err != nil {
			return nil, err
		}
	}
	if out == nil {
		out = []Project{}
	}
	return out, nil
}

func (s *Store) hydrateProject(ctx context.Context, p *Project) error {
	return s.hydrateProjectQ(ctx, s.db, p)
}

func (s *Store) hydrateProjectQ(ctx context.Context, q querier, p *Project) error {
	hosts, err := queryStrings(ctx, q, `SELECT host FROM project_hosts WHERE project_id = ? ORDER BY host`, p.ID)
	if err != nil {
		return err
	}
	if p.Domains = hosts; len(hosts) > 0 {
		p.Domain = hosts[0]
	}
	rows, err := q.QueryContext(ctx, `SELECT group_name FROM project_groups WHERE project_id = ? ORDER BY group_name ASC`, p.ID)
	if err != nil {
		return err
	}
	p.Groups = []string{}
	for rows.Next() {
		var g string
		if err := rows.Scan(&g); err != nil {
			_ = rows.Close()
			return err
		}
		p.Groups = append(p.Groups, g)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return err
	}
	_ = rows.Close()

	prows, err := q.QueryContext(ctx, `SELECT pattern FROM project_public_paths WHERE project_id = ? ORDER BY pattern ASC`, p.ID)
	if err != nil {
		return err
	}
	p.PublicPaths = []string{}
	for prows.Next() {
		var pat string
		if err := prows.Scan(&pat); err != nil {
			_ = prows.Close()
			return err
		}
		p.PublicPaths = append(p.PublicPaths, pat)
	}
	if err := prows.Err(); err != nil {
		_ = prows.Close()
		return err
	}
	_ = prows.Close()
	return nil
}

// ---------- Audit Log ----------

func (s *Store) RecordAudit(ctx context.Context, actor, action, targetType, targetID string, details any) error {
	var detailsJSON string
	if details != nil {
		if b, err := json.Marshal(details); err == nil {
			detailsJSON = string(b)
		}
	}
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO audit_log(timestamp, actor, action, target_type, target_id, details_json)
		VALUES(?, ?, ?, ?, ?, ?)`,
		time.Now().UTC().Format(auditTimestampFormat), actor, action, targetType, targetID, detailsJSON,
	)
	return err
}

func (s *Store) ListAudit(ctx context.Context, actor string, limit int) ([]AuditEntry, error) {
	return s.ListAuditBefore(ctx, AuditFilter{Actor: actor}, 0, limit)
}

// AuditFilter picks entries; an empty field picks all.
type AuditFilter struct {
	Actor      string
	TargetType string // together with TargetID, which has to match exactly
	TargetID   string
}

// ListAuditBefore returns the newest entries first (100 unless limit says
// otherwise, 500 at most); before > 0 goes on below that entry's id.
func (s *Store) ListAuditBefore(ctx context.Context, f AuditFilter, before int64, limit int) ([]AuditEntry, error) {
	if limit <= 0 {
		limit = 100
	}
	if before <= 0 {
		before = math.MaxInt64
	}
	actor := strings.TrimSpace(f.Actor)
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, timestamp, actor, action, target_type, target_id, details_json
		FROM audit_log WHERE id < ? AND (? = '' OR actor = ?) AND (? = '' OR (target_type = ? AND target_id = ?)) ORDER BY id DESC LIMIT ?`,
		before, actor, actor, f.TargetType, f.TargetType, f.TargetID, min(limit, 500))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []AuditEntry{}
	for rows.Next() {
		var e AuditEntry
		var ts string
		if err := rows.Scan(&e.ID, &ts, &e.Actor, &e.Action, &e.TargetType, &e.TargetID, &e.DetailsJSON); err != nil {
			return nil, err
		}
		e.Timestamp, _ = time.Parse(time.RFC3339Nano, ts)
		out = append(out, e)
	}
	return out, rows.Err()
}

// ---------- Helpers ----------

func boolInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

func dedupeSort(items []string) []string {
	seen := make(map[string]struct{}, len(items))
	out := make([]string, 0, len(items))
	for _, s := range items {
		t := strings.TrimSpace(s)
		if t == "" {
			continue
		}
		if _, ok := seen[t]; ok {
			continue
		}
		seen[t] = struct{}{}
		out = append(out, t)
	}
	sort.Strings(out)
	return out
}

func isUniqueConstraint(err error) bool {
	if err == nil {
		return false
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "unique constraint") || strings.Contains(msg, "primary key")
}

// GetPanelGroup returns the group whose members may use the web panel
// (default "sudo"; sudo members are always allowed).
func (s *Store) GetPanelGroup(ctx context.Context) (string, error) {
	g, ok, err := s.GetSetting(ctx, SettingPanelGroup)
	if err != nil {
		return "", err
	}
	if !ok || strings.TrimSpace(g) == "" {
		return ReservedSudoGroup, nil
	}
	return g, nil
}
