package store

import "time"

const (
	ReservedRootActor = "root"
	ReservedSudoGroup = "sudo"

	CARoleActive   = "active"
	CARoleRetiring = "retiring"

	AuthModePublic    = "public"
	AuthModeProtected = "protected"

	SSOOff     = "off"
	SSOWaiting = "waiting"
	SSOActive  = "active"

	MatchAny = "any"
	MatchAll = "all"
)

// CAKey represents a server Root CA record in SQLite.
type CAKey struct {
	ID          int64     `json:"id"`
	Role        string    `json:"role"` // "active" or "retiring"
	CertPEM     string    `json:"cert_pem"`
	KeyPath     string    `json:"-"`
	Fingerprint string    `json:"fingerprint"`
	Serial      string    `json:"serial"`
	NotBefore   time.Time `json:"not_before"`
	NotAfter    time.Time `json:"not_after"`
	CreatedAt   time.Time `json:"created_at"`
}

// UserMTLS represents the 0..1 active mTLS client certificate for a user.
type UserMTLS struct {
	UserID      int64      `json:"user_id"`
	CAID        int64      `json:"ca_id"`
	Serial      string     `json:"serial"`
	Fingerprint string     `json:"fingerprint"`
	CertPEM     string     `json:"cert_pem,omitempty"`
	NotBefore   time.Time  `json:"not_before"`
	NotAfter    time.Time  `json:"not_after"`
	IssuedAt    time.Time  `json:"issued_at"`
	LastUsedAt  *time.Time `json:"last_used_at,omitempty"`
}

// UserToken represents the 0..1 active API token for a user.
type UserToken struct {
	UserID     int64      `json:"user_id"`
	Prefix     string     `json:"prefix"`
	TokenHash  string     `json:"-"`
	ExpiresAt  *time.Time `json:"expires_at,omitempty"`
	IssuedAt   time.Time  `json:"issued_at"`
	LastUsedAt *time.Time `json:"last_used_at,omitempty"`
}

// UserSSO represents the 0..1 SSO login credential for a user.
type UserSSO struct {
	UserID       int64      `json:"user_id"`
	PasswordHash string     `json:"-"`
	UpdatedAt    time.Time  `json:"updated_at"`
	LastAuthAt   *time.Time `json:"last_auth_at,omitempty"`
}

// SSOSession represents an active browser session for a user.
type SSOSession struct {
	ID         int64     `json:"id"`
	UserID     int64     `json:"user_id"`
	TokenHash  string    `json:"-"`
	UserAgent  string    `json:"user_agent"`
	IP         string    `json:"ip"`
	CreatedAt  time.Time `json:"created_at"`
	ExpiresAt  time.Time `json:"expires_at"`
	LastSeenAt time.Time `json:"last_seen_at"`
	Host       string    `json:"-"` // the only site it is good for, or "": see CreateLinkedSSOSession
}

// User represents a unified Aegis identity with groups and 0..1 of each auth method.
type User struct {
	ID        int64      `json:"id"`
	Username  string     `json:"username"`
	Enabled   bool       `json:"enabled"`
	Groups    []string   `json:"groups"`
	Note      string     `json:"note"`
	MTLS      *UserMTLS  `json:"mtls,omitempty"`
	Token     *UserToken `json:"token,omitempty"`
	SSO       *UserSSO   `json:"sso,omitempty"`
	Sessions  int        `json:"active_sessions"`
	Version   int64      `json:"version"` // goes up with every edit
	CreatedAt time.Time  `json:"created_at"`
	UpdatedAt time.Time  `json:"updated_at"`
}

// HasGroup reports whether the user belongs to group.
func (u *User) HasGroup(group string) bool {
	for _, g := range u.Groups {
		if g == group {
			return true
		}
	}
	return false
}

// IsSudo reports whether the user carries the built-in sudo group.
func (u *User) IsSudo() bool {
	return u.HasGroup(ReservedSudoGroup)
}

// Group represents a first-class access-control group managed in Aegis.
type Group struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	// Whether each new user, or project, gets this group unless told otherwise.
	DefaultUsers    bool `json:"default_users"`
	DefaultProjects bool `json:"default_projects"`

	UserCount    int       `json:"user_count"`
	ProjectCount int       `json:"project_count"`
	CreatedAt    time.Time `json:"created_at"`
}

// GroupDetail includes a group and the users and projects currently assigned to it.
type GroupDetail struct {
	Group
	Users    []string `json:"users"`
	Projects []string `json:"projects"`
}

// LogPolicy configures storage retention for the SQLite audit log, rotating
// daemon/auth JSONL logs, and Caddy HTTP access logs.
type LogPolicy struct {
	AuditTTLDays    int  `json:"audit_ttl_days"`    // 0 = unlimited; default 90
	AuditMaxMB      int  `json:"audit_max_mb"`      // default 50
	LogTTLDays      int  `json:"log_ttl_days"`      // default 30
	LogMaxSizeMB    int  `json:"log_max_size_mb"`   // per rotated file; default 25
	LogMaxTotalMB   int  `json:"log_max_total_mb"`  // total cap per log stream; default 200
	CaddyAccessLogs bool `json:"caddy_access_logs"` // default true
}

// AuditStats reports the current footprint of the SQLite audit_log table.
type AuditStats struct {
	Count  int64      `json:"count"`
	Bytes  int64      `json:"bytes"`
	Oldest *time.Time `json:"oldest,omitempty"`
}

// Project represents a managed Caddy site and its access policy.
type Project struct {
	ID           int64      `json:"id"`
	Name         string     `json:"name"`
	Domain       string     `json:"domain"`  // for clients that know only one: the first of Domains, or ""
	Domains      []string   `json:"domains"` // what Caddy serves it at, sorted; none: it is not served
	Server       string     `json:"server"`  // where Upstream is; "" is this machine
	ServerID     int64      `json:"-"`
	Upstream     string     `json:"upstream"`
	Enabled      bool       `json:"enabled"`
	AuthMode     string     `json:"auth_mode"` // "public" | "protected"
	MTLSEnabled  bool       `json:"mtls_enabled"`
	SSOEnabled   bool       `json:"sso_enabled"`
	TokenEnabled bool       `json:"token_enabled"`
	Groups       []string   `json:"groups"`
	GroupsMatch  string     `json:"groups_match"` // "any" | "all"
	ProxySecret  string     `json:"-"`            // sent to the upstream as X-Proxy-Secret
	Rules        []PathRule `json:"rules"`        // the first that fits a path counts
	RestAccess   string     `json:"rest_access"`  // of what no rule names: "groups" (Groups) | "anyone"
	PublicPaths  []string   `json:"public_paths"` // for older clients: the rules for anyone
	Note         string     `json:"note"`
	Version      int64      `json:"version"` // goes up with every edit
	CreatedAt    time.Time  `json:"created_at"`
	UpdatedAt    time.Time  `json:"updated_at"`
}

// SSOConfig represents the SSO portal configuration stored in settings. The
// login page itself is a separate service (the aegis-sso app on
// 127.0.0.1:PortalPort); the daemon serves /_auth/login and /_auth/logout.
//
// A portal that was just set up is "waiting": everything goes on as without
// one until it answers for the first time, then it is active for good.
type SSOConfig struct {
	Enabled       bool   `json:"enabled"`          // State is active
	State         string `json:"state"`            // "off" | "waiting" | "active"
	Reason        string `json:"reason,omitempty"` // why it still waits; not stored
	Host          string `json:"host"`
	CookieDomain  string `json:"cookie_domain"`
	SessionTTLSec int    `json:"session_ttl_sec"`
	PortalPort    int    `json:"portal_port"`
	PortalSecret  string `json:"-"` // X-Proxy-Secret for the portal app
}

// DefaultSSOPortalPort is where the aegis-sso app listens unless told otherwise.
const DefaultSSOPortalPort = 3200

// AuditEntry represents a recorded administrative action.
type AuditEntry struct {
	ID          int64     `json:"id"`
	Timestamp   time.Time `json:"timestamp"`
	Actor       string    `json:"actor"` // "root" or <username>
	Action      string    `json:"action"`
	TargetType  string    `json:"target_type"`
	TargetID    string    `json:"target_id"`
	DetailsJSON string    `json:"details_json,omitempty"`
}

// ProjectInput is used to create or update a managed project.
type ProjectInput struct {
	Name         string
	Domains      []string // in any order; may be empty
	Server       string   // name; "" is this machine
	Upstream     string
	Enabled      bool
	AuthMode     string
	MTLSEnabled  bool
	SSOEnabled   bool
	TokenEnabled bool
	Groups       []string
	GroupsMatch  string
	ProxySecret  string
	Rules        []PathRule
	RestAccess   string // "" is "groups"
	Note         string
}

// Headers between Caddy and the apps behind it. The identity headers are
// set from /internal/verify on authenticated requests; Caddy strips every
// one of them from incoming requests first, so an app can trust them when
// X-Proxy-Secret matches its project's secret.
const (
	HeaderUser        = "X-Forwarded-User"   // username
	HeaderGroups      = "X-Forwarded-Groups" // comma-separated, sorted
	HeaderAuthMethod  = "X-Auth-Method"      // mtls | sso | basic | token
	HeaderProxySecret = "X-Proxy-Secret"     // the project's secret
)

// IdentityHeaders lists the headers /internal/verify returns to Caddy.
var IdentityHeaders = []string{HeaderUser, HeaderGroups, HeaderAuthMethod}
