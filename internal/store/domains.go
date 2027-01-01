package store

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
)

// How the DNS records of a domain are made.
const (
	DNSManual     = "manual"     // the owner points the names here
	DNSCloudflare = "cloudflare" // Aegis keeps the records, with an API token
)

// Who gets the certificates of a domain.
const (
	CertificatesPort80     = "port80"     // Caddy, which shows through its own ports whose name it is
	CertificatesCloudflare = "cloudflare" // Aegis, which shows it with DNS records at Cloudflare
)

// Domain is a name that projects can have addresses under. The primary one,
// set by `aegis init`, also holds the SSO portal, and always stays.
type Domain struct {
	Name    string `json:"name"`
	Primary bool   `json:"primary"`
	DNS     string `json:"dns"`
	// The next two mean something only with DNSCloudflare; otherwise they are
	// true and CertificatesPort80.
	AutoDNS      bool   `json:"auto_dns"` // Aegis makes and removes the records of the names in use
	Certificates string `json:"certificates"`
	Token        string `json:"-"`
	ZoneID       string `json:"-"`
}

const settingInstanceID = "instance_id"

func (s *Store) migrateDomainsAndServers() error {
	if _, err := s.pool.Exec(`
CREATE TABLE IF NOT EXISTS domains (
	name       TEXT PRIMARY KEY,
	dns        TEXT NOT NULL DEFAULT 'manual',
	token      TEXT NOT NULL DEFAULT '',
	zone_id    TEXT NOT NULL DEFAULT '',
	created_at TEXT NOT NULL
);

-- The domains of the projects. projects.domain is only there for older
-- versions of Aegis; see legacyDomain.
CREATE TABLE IF NOT EXISTS project_hosts (
	host       TEXT PRIMARY KEY,
	project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS servers (
	id           INTEGER PRIMARY KEY AUTOINCREMENT,
	name         TEXT NOT NULL UNIQUE,
	public_key   TEXT NOT NULL DEFAULT '',
	join_key     TEXT NOT NULL DEFAULT '',
	join_expires TEXT NOT NULL DEFAULT '',
	created_at   TEXT NOT NULL
);
`); err != nil {
		return fmt.Errorf("add domains and servers: %w", err)
	}
	for _, c := range []struct{ table, column, kind string }{
		{"projects", "server_id", "INTEGER REFERENCES servers(id)"},
		{"servers", "ssh", "TEXT NOT NULL DEFAULT '127.0.0.1:22'"},
		{"sso_sessions", "parent_id", "INTEGER"},
		{"sso_sessions", "host", "TEXT NOT NULL DEFAULT ''"},
		{"domains", "auto_dns", "INTEGER NOT NULL DEFAULT 1"},
		{"domains", "certificates", "TEXT NOT NULL DEFAULT 'port80'"},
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
	if err := s.takeLegacyDomains(); err != nil {
		return fmt.Errorf("take over the domains of projects: %w", err)
	}
	return nil
}

// takeLegacyDomains follows what a version that knows only projects.domain
// has done: every project of a first update, and later the projects that were
// added or moved while that version was back.
func (s *Store) takeLegacyDomains() error {
	tx, err := s.pool.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	for _, q := range []string{
		`CREATE TEMP TABLE moved AS
			SELECT id, domain FROM projects p WHERE domain NOT LIKE 'none-%.invalid'
			AND NOT EXISTS (SELECT 1 FROM project_hosts h WHERE h.host = p.domain AND h.project_id = p.id)`,
		// The domain it had before is the one that legacyDomain gives.
		`DELETE FROM project_hosts WHERE host IN
			(SELECT MIN(host) FROM project_hosts WHERE project_id IN (SELECT id FROM moved) GROUP BY project_id)`,
		`INSERT INTO project_hosts(host, project_id) SELECT domain, id FROM moved WHERE true
			ON CONFLICT(host) DO UPDATE SET project_id = excluded.project_id`,
		// That version knew no servers: what it had was an app on this one.
		`UPDATE projects SET server_id = NULL WHERE id IN (SELECT id FROM moved)`,
		`DROP TABLE moved`,
	} {
		if _, err := tx.Exec(q); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// ListDomains starts with the primary one.
func (s *Store) ListDomains(ctx context.Context) ([]Domain, error) {
	primary, err := s.GetDomain(ctx)
	if err != nil {
		return nil, err
	}
	rows, err := s.db.QueryContext(ctx, `SELECT name, dns, auto_dns, certificates, token, zone_id FROM domains ORDER BY name`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	first := Domain{Name: primary, Primary: true, DNS: DNSManual, AutoDNS: true, Certificates: CertificatesPort80}
	var rest []Domain
	for rows.Next() {
		var d Domain
		if err := rows.Scan(&d.Name, &d.DNS, &d.AutoDNS, &d.Certificates, &d.Token, &d.ZoneID); err != nil {
			return nil, err
		}
		d.settle()
		if d.Name == primary {
			d.Primary = true
			first = d
		} else {
			rest = append(rest, d)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if primary == "" {
		return rest, nil
	}
	return append([]Domain{first}, rest...), nil
}

// settle sets what goes only with Cloudflare back where that is not used: an
// older version of Aegis may have changed dns alone.
func (d *Domain) settle() {
	if d.DNS != DNSCloudflare {
		d.AutoDNS, d.Certificates = true, CertificatesPort80
	}
	if d.Certificates == "" {
		d.Certificates = CertificatesPort80
	}
}

// SaveDomain adds a domain or changes how its DNS records and certificates are made.
func (s *Store) SaveDomain(ctx context.Context, d Domain) error {
	d.settle()
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO domains(name, dns, auto_dns, certificates, token, zone_id, created_at) VALUES(?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(name) DO UPDATE SET dns = excluded.dns, auto_dns = excluded.auto_dns, certificates = excluded.certificates,
			token = excluded.token, zone_id = excluded.zone_id`,
		d.Name, d.DNS, d.AutoDNS, d.Certificates, d.Token, d.ZoneID, time.Now().UTC().Format(time.RFC3339))
	if err == nil {
		s.notifyMutate()
	}
	return err
}

func (s *Store) DeleteDomain(ctx context.Context, name string) error {
	res, err := s.db.ExecContext(ctx, `DELETE FROM domains WHERE name = ?`, name)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	s.notifyMutate()
	return nil
}

// Under reports whether host is domain or a name below it.
func Under(host, domain string) bool {
	return domain != "" && (host == domain || strings.HasSuffix(host, "."+domain))
}

// DomainOf returns the domain that host belongs to, or nil. Domains never
// overlap, so there is at most one.
func DomainOf(domains []Domain, host string) *Domain {
	for i := range domains {
		if Under(host, domains[i].Name) {
			return &domains[i]
		}
	}
	return nil
}

// ---------- Addresses of this server ----------

// How the address of a family is found.
const (
	AddressAuto = "auto" // Aegis asks outside which one it is seen with
	AddressSet  = "set"  // somebody typed it
	AddressOff  = "off"  // names do not lead to one of this family
)

// AddressSetting is one family, IPv4 or IPv6.
type AddressSetting struct {
	Mode    string `json:"mode"`
	Address string `json:"address"` // the typed one
}

type AddressSettings struct {
	IPv4 AddressSetting `json:"ipv4"`
	IPv6 AddressSetting `json:"ipv6"`
}

const (
	settingAddresses  = "addresses"
	SettingPublicIPv6 = "public_ipv6" // the last one seen
)

func (s *Store) GetAddresses(ctx context.Context) (AddressSettings, error) {
	out := AddressSettings{AddressSetting{Mode: AddressAuto}, AddressSetting{Mode: AddressAuto}}
	raw, ok, err := s.GetSetting(ctx, settingAddresses)
	if err != nil || !ok || raw == "" {
		return out, err
	}
	return out, json.Unmarshal([]byte(raw), &out)
}

func (s *Store) SetAddresses(ctx context.Context, a AddressSettings) error {
	raw, err := json.Marshal(a)
	if err != nil {
		return err
	}
	return s.SetSetting(ctx, settingAddresses, string(raw))
}

// InstanceID tells this server's DNS records from those of another Aegis
// that uses the same zone.
func (s *Store) InstanceID(ctx context.Context) (string, error) {
	id, ok, err := s.GetSetting(ctx, settingInstanceID)
	if err != nil || ok && id != "" {
		return id, err
	}
	raw := make([]byte, 6)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	id = hex.EncodeToString(raw)
	return id, s.SetSetting(ctx, settingInstanceID, id)
}

// legacyDomain is what goes into projects.domain, which has to be unique and
// filled in: one of the domains, or a name that can not exist. A project on
// another server gets such a name too: an older version knows no servers, and
// would publish whatever has that port on this one.
func legacyDomain(in ProjectInput) string {
	if len(in.Domains) == 0 || in.Server != "" {
		return "none-" + strings.ToLower(rand.Text()) + ".invalid"
	}
	return slices.Min(in.Domains)
}

func saveProjectHosts(ctx context.Context, tx execer, id int64, hosts []string) error {
	if _, err := tx.ExecContext(ctx, `DELETE FROM project_hosts WHERE project_id = ?`, id); err != nil {
		return err
	}
	for _, h := range dedupeSort(hosts) {
		if _, err := tx.ExecContext(ctx, `INSERT INTO project_hosts(host, project_id) VALUES(?, ?)`, h, id); err != nil {
			if isUniqueConstraint(err) {
				return ErrConflict
			}
			return err
		}
	}
	return nil
}

// ---------- Servers ----------

// Server is another machine whose apps can be projects here, through the tunnel.
type Server struct {
	ID          int64      `json:"id"`
	Name        string     `json:"name"`
	PublicKey   string     `json:"-"` // "" until it has joined
	JoinKey     string     `json:"-"` // public key of the one-time join token
	JoinExpires *time.Time `json:"join_expires,omitempty"`
	SSH         string     `json:"ssh"` // where its SSH server is, for the jump host; "": not reachable
	CreatedAt   time.Time  `json:"created_at"`
}

func (s *Store) ListServers(ctx context.Context) ([]Server, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id, name, public_key, join_key, join_expires, ssh, created_at FROM servers ORDER BY name`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Server{}
	for rows.Next() {
		var v Server
		var expires, created string
		if err := rows.Scan(&v.ID, &v.Name, &v.PublicKey, &v.JoinKey, &expires, &v.SSH, &created); err != nil {
			return nil, err
		}
		v.CreatedAt, _ = time.Parse(time.RFC3339, created)
		if t, err := time.Parse(time.RFC3339, expires); err == nil {
			v.JoinExpires = &t
		}
		out = append(out, v)
	}
	return out, rows.Err()
}

func (s *Store) GetServer(ctx context.Context, name string) (*Server, error) {
	list, err := s.ListServers(ctx)
	if err != nil {
		return nil, err
	}
	if i := slices.IndexFunc(list, func(v Server) bool { return v.Name == name }); i >= 0 {
		return &list[i], nil
	}
	return nil, ErrNotFound
}

// SaveServerJoin adds the server, or gives an existing one a new join token.
// The former key goes on working until the new one is used.
func (s *Store) SaveServerJoin(ctx context.Context, name, joinKey string, expires time.Time) error {
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO servers(name, join_key, join_expires, created_at) VALUES(?, ?, ?, ?)
		ON CONFLICT(name) DO UPDATE SET join_key = excluded.join_key, join_expires = excluded.join_expires`,
		name, joinKey, expires.UTC().Format(time.RFC3339), time.Now().UTC().Format(time.RFC3339))
	return err
}

// JoinServer replaces a valid join token by the server's own key. It returns
// the server's name; a token works once.
func (s *Store) JoinServer(ctx context.Context, joinKey, publicKey string, now time.Time) (string, error) {
	if joinKey == "" || publicKey == "" {
		return "", ErrNotFound
	}
	var name string
	err := s.db.QueryRowContext(ctx, `
		UPDATE servers SET public_key = ?, join_key = '', join_expires = ''
		WHERE join_key = ? AND join_expires > ? RETURNING name`,
		publicKey, joinKey, now.UTC().Format(time.RFC3339)).Scan(&name)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrNotFound
	}
	return name, err
}

// SetServerSSH says where the SSH server of a server is; "" closes the way.
func (s *Store) SetServerSSH(ctx context.Context, id int64, target string) error {
	_, err := s.db.ExecContext(ctx, `UPDATE servers SET ssh = ? WHERE id = ?`, target, id)
	return err
}

func (s *Store) DeleteServer(ctx context.Context, id int64) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM servers WHERE id = ?`, id)
	return err
}

// ---------- Linked SSO sessions ----------

// CreateLinkedSSOSession is the session of a parent on another domain: it
// ends with the parent. It is good for host alone, because the way there leads
// through an address of that site, which the app behind it could read.
func (s *Store) CreateLinkedSSOSession(ctx context.Context, parent *SSOSession, host, tokenHash, userAgent, ip string) error {
	now := time.Now().UTC().Format(time.RFC3339)
	res, err := s.db.ExecContext(ctx, `
		INSERT INTO sso_sessions(user_id, token_hash, user_agent, ip, created_at, expires_at, last_seen_at, parent_id, host)
		SELECT user_id, ?, ?, ?, ?, expires_at, ?, id, ? FROM sso_sessions WHERE id = ? AND host = ''`,
		tokenHash, userAgent, ip, now, now, host, parent.ID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound // signed out meanwhile
	}
	return nil
}
