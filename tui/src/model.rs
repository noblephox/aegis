//! What the daemon tells, as its management API sends it.

use serde::{Deserialize, Deserializer, Serialize};

use crate::time;

/// Go sends an empty list as `null`.
fn or_default<'de, D: Deserializer<'de>, T: Default + Deserialize<'de>>(
    d: D,
) -> Result<T, D::Error> {
    Ok(Option::deserialize(d)?.unwrap_or_default())
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct Project {
    pub id: u64,
    pub name: String,
    /// Where Caddy serves it, sorted; none is fine.
    #[serde(deserialize_with = "or_default")]
    pub domains: Vec<String>,
    /// Where the upstream is; empty is this machine.
    pub server: String,
    pub upstream: String,
    pub enabled: bool,
    pub auth_mode: String,
    #[serde(rename = "mtls_enabled")]
    pub mtls: bool,
    #[serde(rename = "sso_enabled")]
    pub sso: bool,
    #[serde(rename = "token_enabled")]
    pub token: bool,
    #[serde(deserialize_with = "or_default")]
    pub groups: Vec<String>,
    pub groups_match: String,
    /// The first that fits a path counts.
    #[serde(deserialize_with = "or_default")]
    pub rules: Vec<PathRule>,
    /// Who opens what no rule names: "anyone", or else `groups`.
    pub rest_access: String,
    pub note: String,
    pub version: i64,
    pub caddyfile_preview: String,
    pub loopback_warning: bool,
    /// Caddy gets these within a minute: their DNS records are new.
    #[serde(deserialize_with = "or_default")]
    pub new_domains: Vec<String>,
    /// Only with the secret in it when that was asked for.
    #[serde(deserialize_with = "or_default")]
    pub env: Vec<String>,
}

/// Who may open a path.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(default)]
pub struct PathRule {
    pub path: String,
    pub access: String,
    #[serde(deserialize_with = "or_default")]
    pub groups: Vec<String>,
}

const ANYONE: &str = "(anyone)";
const NOBODY: &str = "(nobody)";

impl PathRule {
    pub fn is_open(&self) -> bool {
        self.access == "anyone"
    }

    fn who(&self) -> String {
        if self.is_open() {
            ANYONE.to_string()
        } else if self.groups.is_empty() {
            NOBODY.to_string()
        } else {
            self.groups.join(",")
        }
    }

    /// "/admin/* ops,sudo; /healthz (anyone)", in order.
    pub fn parse_all(text: &str) -> Result<Vec<PathRule>, String> {
        text.split(';')
            .map(str::trim)
            .filter(|t| !t.is_empty())
            .map(|t| {
                let (path, who) = t
                    .split_once(char::is_whitespace)
                    .ok_or_else(|| format!("Say who may open {t}: groups, {ANYONE} or {NOBODY}"))?;
                let who = who.trim();
                let groups = match who {
                    ANYONE | NOBODY => vec![],
                    _ => who
                        .split([',', ' '])
                        .filter(|g| !g.is_empty())
                        .map(String::from)
                        .collect(),
                };
                Ok(PathRule {
                    path: path.to_string(),
                    access: if who == ANYONE { "anyone" } else { "groups" }.to_string(),
                    groups,
                })
            })
            .collect()
    }
}

impl Project {
    pub fn rest_is_open(&self) -> bool {
        self.rest_access == "anyone"
    }

    /// Every rule as it can be typed; "*" only when anyone may open the rest.
    pub fn rules_text(&self) -> String {
        let mut all: Vec<String> = self
            .rules
            .iter()
            .map(|r| format!("{} {}", r.path, r.who()))
            .collect();
        if self.rest_is_open() {
            all.push(format!("* {ANYONE}"));
        }
        all.join("; ")
    }

    /// What stops working without it, as the start of a sentence or two.
    pub fn goes_down(&self) -> String {
        let all: Vec<String> = self
            .domains
            .iter()
            .map(|d| format!("https://{d}"))
            .collect();
        match all.len() {
            0 => String::new(),
            1 => format!("{} stops working at once. ", all[0]),
            _ => format!("{} stop working at once. ", all.join(", ")),
        }
    }

    pub fn is_public(&self) -> bool {
        self.auth_mode == "public"
    }

    pub fn auth_summary(&self) -> String {
        if self.is_public() {
            return "public".to_string();
        }
        let on: Vec<&str> = [
            ("mtls", self.mtls),
            ("sso", self.sso),
            ("token", self.token),
        ]
        .into_iter()
        .filter_map(|(name, on)| on.then_some(name))
        .collect();
        if on.is_empty() {
            "none (locked)".to_string()
        } else {
            on.join("+")
        }
    }

    /// Whether anybody at all has what it takes to sign in here: an allowed
    /// group and a credential of the right kind that is still valid.
    pub fn anyone_can_sign_in(&self, users: &[User]) -> bool {
        self.is_public()
            || self.rest_is_open()
            || users.iter().any(|u| {
                let has = |g: &String| u.groups.contains(g);
                let member = if self.groups_match == "all" {
                    !self.groups.is_empty() && self.groups.iter().all(has)
                } else {
                    self.groups.iter().any(has)
                };
                let credential = self.sso && u.sso.is_some()
                    || self.mtls && u.mtls.as_ref().is_some_and(|c| !expired(&c.not_after))
                    || self.token
                        && u.token
                            .as_ref()
                            .is_some_and(|t| !t.expires_at.as_deref().is_some_and(expired));
                u.enabled && member && credential
            })
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct ExternalSite {
    pub domain: String,
    #[serde(deserialize_with = "or_default")]
    pub upstreams: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct Cert {
    pub serial: String,
    pub not_after: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct Token {
    pub prefix: String,
    pub expires_at: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct Password {
    pub updated_at: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct User {
    pub id: u64,
    pub username: String,
    pub enabled: bool,
    #[serde(deserialize_with = "or_default")]
    pub groups: Vec<String>,
    pub note: String,
    pub mtls: Option<Cert>,
    pub token: Option<Token>,
    pub sso: Option<Password>,
    #[serde(rename = "active_sessions")]
    pub sessions: usize,
    pub version: i64,
}

/// Whether a credential's date has passed.
pub fn expired(at: &str) -> bool {
    time::parse(at).is_some_and(|t| t <= time::now())
}

impl User {
    /// `mtls,token`, with `!` after one that has expired.
    pub fn creds_summary(&self) -> String {
        let mark = |name: &str, at: Option<&str>| {
            format!("{name}{}", if at.is_some_and(expired) { "!" } else { "" })
        };
        let mut c = Vec::new();
        if let Some(m) = &self.mtls {
            c.push(mark("mtls", Some(&m.not_after)));
        }
        if let Some(t) = &self.token {
            c.push(mark("token", t.expires_at.as_deref()));
        }
        if self.sso.is_some() {
            c.push("sso".to_string());
        }
        if c.is_empty() {
            "-".to_string()
        } else {
            c.join(",")
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct Group {
    pub name: String,
    pub description: String,
    /// Whether each new user, or project, gets it.
    pub default_users: bool,
    pub default_projects: bool,
    pub created_at: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct CaKey {
    pub role: String,
    pub serial: String,
    pub fingerprint: String,
    pub not_after: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct Sso {
    /// `off`, `waiting` (for the portal app to answer) or `active`.
    pub state: String,
    pub reason: String,
    pub host: String,
    pub session_ttl_sec: i64,
    pub portal_port: u16,
    #[serde(deserialize_with = "or_default")]
    pub env: Vec<String>,
}

impl Sso {
    pub fn is_on(&self) -> bool {
        self.state != "off" && !self.state.is_empty()
    }
    pub fn is_active(&self) -> bool {
        self.state == "active"
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct CaddySync {
    pub state: String,
    pub reason: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct Status {
    pub version: String,
    pub domain: String,
    pub caddy_reachable: bool,
    pub caddy_sync: CaddySync,
    /// 0 while there is no web panel.
    pub panel_project_id: u64,
    /// Empty also when the panel has no domain.
    pub panel_domain: String,
    pub panel_enabled: bool,
    pub panel_auth: String,
    pub panel_group: String,
    pub sso: Sso,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct AuditEntry {
    pub id: u64,
    pub timestamp: String,
    pub actor: String,
    pub action: String,
    pub target_type: String,
    pub target_id: String,
    pub details_json: String,
}

impl AuditEntry {
    pub fn target(&self) -> String {
        format!("{}:{}", self.target_type, self.target_id)
    }

    /// What an edit changed as `upstream: a -> b`, other facts as `port: 3100`.
    pub fn details(&self) -> Vec<String> {
        let Ok(serde_json::Value::Object(map)) = serde_json::from_str(&self.details_json) else {
            return Vec::new();
        };
        map.iter()
            .filter_map(|(name, v)| {
                let label = name.replace('_', " ");
                if let (Some(from), Some(to)) = (v.get("from"), v.get("to")) {
                    return Some(format!("{label}: {} -> {}", plain(from), plain(to)));
                }
                let v = plain(v);
                (v != "none").then(|| format!("{label}: {v}"))
            })
            .collect()
    }
}

fn plain(v: &serde_json::Value) -> String {
    use serde_json::Value;
    match v {
        Value::Null => "none".to_string(),
        Value::Bool(b) => if *b { "yes" } else { "no" }.to_string(),
        Value::String(s) => {
            let words: Vec<&str> = s
                .split(|c: char| c.is_control() || c == ' ')
                .filter(|w| !w.is_empty())
                .collect();
            if words.is_empty() {
                "none".to_string()
            } else {
                words.join(" ")
            }
        }
        Value::Array(items) if items.is_empty() => "none".to_string(),
        Value::Array(items) => items.iter().map(plain).collect::<Vec<_>>().join(","),
        other => other.to_string(),
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Hash, Deserialize)]
#[serde(default)]
pub struct LogEvent {
    #[serde(skip)]
    pub id: u64,
    #[serde(rename = "ts")]
    pub timestamp: String,
    pub level: String,
    pub component: String,
    pub event: String,
    pub actor: String,
    pub host: String,
    pub method: String,
    pub ip: String,
    pub detail: String,
}

/// Gives every event a number that stays the same from one fetch to the next,
/// so that the cursor stays on its row.
pub fn number_events(events: &mut [LogEvent]) {
    use std::hash::{DefaultHasher, Hash, Hasher};
    let mut seen = std::collections::HashSet::new();
    // From the oldest on: new events do not renumber equal older ones.
    for e in events.iter_mut().rev() {
        e.id = 0;
        let mut h = DefaultHasher::new();
        e.hash(&mut h);
        let mut id = h.finish();
        while !seen.insert(id) {
            id = id.wrapping_add(1);
        }
        e.id = id;
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct LogPolicy {
    pub audit_ttl_days: i64,
    pub audit_max_mb: i64,
    pub log_ttl_days: i64,
    pub log_max_size_mb: i64,
    pub log_max_total_mb: i64,
    pub caddy_access_logs: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct Usage {
    pub count: i64,
    pub bytes: i64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct LogStorage {
    pub policy: LogPolicy,
    pub audit_stats: Usage,
    pub daemon_logs: Usage,
    pub caddy_logs: Usage,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct Module {
    pub id: String,
    pub name: String,
    pub description: String,
    pub state: String,
    pub version: String,
    pub host: String,
    pub port: u16,
    pub dir: String,
    pub detail: String,
}

impl Module {
    pub fn is_core(&self) -> bool {
        self.id == "core"
    }
    pub fn is_unavailable(&self) -> bool {
        self.state == "unavailable"
    }
    pub fn is_installed(&self) -> bool {
        !matches!(self.state.as_str(), "not_installed" | "unavailable" | "")
    }
}

#[derive(Debug, Deserialize)]
pub struct ModuleList {
    #[serde(deserialize_with = "or_default")]
    pub modules: Vec<Module>,
}

/// Whether `host` is `domain` or a name below it.
pub fn under(host: &str, domain: &str) -> bool {
    host.strip_suffix(domain)
        .is_some_and(|rest| rest.is_empty() || rest.ends_with('.'))
        && !domain.is_empty()
}

/// A name in use, and whether it leads to this server.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct HostState {
    pub host: String,
    /// Empty is the SSO portal, or with `ssh` the way to other servers.
    pub project: String,
    pub ssh: bool,
    /// `ok`, `missing`, `wrong`, `failed` or `unknown`.
    pub state: String,
    pub detail: String,
}

impl HostState {
    pub fn is_problem(&self) -> bool {
        matches!(self.state.as_str(), "missing" | "wrong" | "failed")
    }
    pub fn owner(&self) -> &str {
        if self.ssh {
            "SSH to servers"
        } else if self.project.is_empty() {
            "SSO portal"
        } else {
            &self.project
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct DomainToken {
    /// `ok`, or what is wrong with it.
    pub state: String,
    pub detail: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct Domain {
    pub name: String,
    pub primary: bool,
    /// `manual` or `cloudflare`.
    pub dns: String,
    /// What the Cloudflare token can do, once it was checked.
    pub cloudflare: Option<DomainToken>,
    /// Aegis writes the records, and gets the certificates, through Cloudflare.
    pub auto_dns: bool,
    /// `port80` or `cloudflare`.
    pub certificates: String,
    pub certificate: Option<DomainCertificate>,
    #[serde(deserialize_with = "or_default")]
    pub hosts: Vec<HostState>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct DomainCertificate {
    /// `ok`, `waiting` or `failed`.
    pub state: String,
    pub detail: String,
}

/// The IPv4 or IPv6 address of this server.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct Address {
    /// `auto`, `set` or `off`.
    pub mode: String,
    /// The one that was typed.
    pub address: String,
}

impl Address {
    /// As it can be typed: auto, off or the address.
    pub fn text(&self) -> String {
        if self.mode == "set" {
            self.address.clone()
        } else if self.mode.is_empty() {
            "auto".to_string()
        } else {
            self.mode.clone()
        }
    }

    pub fn body(text: &str) -> serde_json::Value {
        match text {
            "auto" | "" => serde_json::json!({ "mode": "auto" }),
            "off" => serde_json::json!({ "mode": "off" }),
            ip => serde_json::json!({ "mode": "set", "address": ip }),
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct Addresses {
    pub ipv4: Address,
    pub ipv6: Address,
}

impl Domain {
    pub fn certs_at_cloudflare(&self) -> bool {
        self.certificates == "cloudflare"
    }

    pub fn is_cloudflare(&self) -> bool {
        self.dns == "cloudflare"
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct DomainList {
    #[serde(deserialize_with = "or_default")]
    pub domains: Vec<Domain>,
    /// Names in use under none of the domains.
    #[serde(deserialize_with = "or_default")]
    pub other_hosts: Vec<HostState>,
    #[serde(deserialize_with = "or_default")]
    pub server_ips: Vec<String>,
    pub addresses: Addresses,
}

impl DomainList {
    pub fn hosts(&self) -> impl Iterator<Item = &HostState> {
        self.domains
            .iter()
            .flat_map(|d| &d.hosts)
            .chain(&self.other_hosts)
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct ServerProject {
    pub name: String,
    pub upstream: String,
    /// Why the last visit did not get through.
    pub error: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct Server {
    pub name: String,
    /// `connected`, `offline`, `waiting` (for its token to be used) or
    /// `expired` (the token was not used in time).
    pub state: String,
    pub version: String,
    pub last_seen: Option<String>,
    pub join_expires: Option<String>,
    /// Where its SSH server is; empty closes the way.
    pub ssh: String,
    #[serde(deserialize_with = "or_default")]
    pub projects: Vec<ServerProject>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct Tunnel {
    pub enabled: bool,
    pub running: bool,
    pub port: u16,
    pub endpoint: String,
    pub error: String,
    pub ssh: Ssh,
}

/// One port for SSH to all servers: each is `<server>.<host>` behind it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct Ssh {
    pub enabled: bool,
    pub port: u16,
    pub host: String,
    pub error: String,
}

impl Ssh {
    pub fn command(&self, server: &str) -> String {
        format!("ssh -J {0}:{1} <user>@{server}.{0}", self.host, self.port)
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct ServerList {
    pub tunnel: Tunnel,
    #[serde(deserialize_with = "or_default")]
    pub servers: Vec<Server>,
}

/// Everything the screens show, fetched together.
#[derive(Debug, Clone, Default)]
pub struct Store {
    pub status: Status,
    pub ca_keys: Vec<CaKey>,
    /// Users whose certificates the retiring CA signed.
    pub retiring_users: Vec<String>,
    pub projects: Vec<Project>,
    pub external_sites: Vec<ExternalSite>,
    pub servers: ServerList,
    /// Fetched on its own, since it is slow.
    pub domains: Option<DomainList>,
    pub users: Vec<User>,
    pub groups: Vec<Group>,
    pub audit: Vec<AuditEntry>,
    /// The daemon has entries older than the last one here.
    pub audit_more: bool,
    pub events: Vec<LogEvent>,
    pub logs: LogStorage,
}

impl Group {
    pub fn added_to(&self) -> &'static str {
        match (self.default_users, self.default_projects) {
            (true, true) => "every new user and project",
            (true, false) => "every new user",
            (false, true) => "every new project",
            _ => "nothing by itself",
        }
    }
}

impl Store {
    /// The groups that every new user, or project, gets.
    pub fn default_groups(&self, projects: bool) -> Vec<String> {
        self.groups
            .iter()
            .filter(|g| {
                if projects {
                    g.default_projects
                } else {
                    g.default_users
                }
            })
            .map(|g| g.name.clone())
            .collect()
    }

    pub fn group_users(&self, group: &str) -> Vec<&str> {
        self.users
            .iter()
            .filter(|u| u.groups.iter().any(|g| g == group))
            .map(|u| u.username.as_str())
            .collect()
    }

    pub fn group_projects(&self, group: &str) -> Vec<&str> {
        self.projects
            .iter()
            .filter(|p| {
                let ruled = p.rules.iter().flat_map(|r| &r.groups);
                p.groups.iter().chain(ruled).any(|g| g == group)
            })
            .map(|p| p.name.as_str())
            .collect()
    }

    /// The domains that projects can have names under, the primary first.
    pub fn domain_names(&self) -> Vec<String> {
        match &self.domains {
            Some(l) if !l.domains.is_empty() => l.domains.iter().map(|d| d.name.clone()).collect(),
            _ => vec![self.status.domain.clone()],
        }
    }

    pub fn is_panel(&self, p: &Project) -> bool {
        p.id != 0 && p.id == self.status.panel_project_id
    }

    pub fn sessions(&self) -> usize {
        self.users.iter().map(|u| u.sessions).sum()
    }

    /// Puts a freshly fetched first page of the audit log before the older
    /// pages that were loaded by hand.
    pub fn keep_older_audit(&mut self, old: &Self) {
        let (Some(last), Some(newest)) = (self.audit.last(), old.audit.first()) else {
            return;
        };
        let last = last.id;
        if !self.audit_more || newest.id < last || old.audit.len() <= self.audit.len() {
            return;
        }
        self.audit
            .extend(old.audit.iter().filter(|a| a.id < last).cloned());
        self.audit_more = old.audit_more;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_go_json() {
        let u: User = serde_json::from_str(
            r#"{"id":3,"username":"alice","enabled":true,"groups":null,"note":"",
               "mtls":{"user_id":3,"serial":"ab12","not_after":"2020-01-01T00:00:00Z"},
               "token":{"prefix":"aeg_1","issued_at":"2026-01-01T00:00:00Z"},
               "active_sessions":2,"version":4,"something_new":[1]}"#,
        )
        .unwrap();
        assert!(u.groups.is_empty());
        assert_eq!((u.sessions, u.version), (2, 4));
        assert_eq!(u.creds_summary(), "mtls!,token");

        let p: Project = serde_json::from_str(
            r#"{"id":1,"domain":"a.example.com","auth_mode":"protected","mtls_enabled":true,
               "sso_enabled":true,"token_enabled":false,"groups":["ops"],"public_paths":[]}"#,
        )
        .unwrap();
        assert_eq!(p.auth_summary(), "mtls+sso");
        assert!(!p.is_public());
    }

    #[test]
    fn audit_details_on_one_line_each() {
        let e = AuditEntry {
            details_json: r#"{"enabled":{"from":true,"to":false},"groups":["a","b"],"note":"x\u001b[31m\ny","port":3100,"empty":""}"#
                .to_string(),
            ..AuditEntry::default()
        };
        let mut got = e.details();
        got.sort();
        assert_eq!(
            got,
            [
                "enabled: yes -> no",
                "groups: a,b",
                "note: x [31m y",
                "port: 3100"
            ]
        );
    }

    #[test]
    fn event_numbers_survive_a_new_event() {
        let ev = |ts: &str| LogEvent {
            timestamp: ts.to_string(),
            ..LogEvent::default()
        };
        let mut a = vec![ev("2"), ev("1"), ev("1")];
        number_events(&mut a);
        let mut b = vec![ev("3"), ev("2"), ev("1"), ev("1")];
        number_events(&mut b);
        assert_eq!(a[0].id, b[1].id);
        assert_eq!((a[1].id, a[2].id), (b[2].id, b[3].id));
        assert_ne!(a[1].id, a[2].id);
    }

    #[test]
    fn names_below_a_domain() {
        assert!(under("app.example.com", "example.com"));
        assert!(under("example.com", "example.com"));
        assert!(!under("notexample.com", "example.com"));
        assert!(!under("example.com", ""));
    }

    #[test]
    fn older_audit_pages_stay() {
        let page = |ids: &[u64], more| Store {
            audit: ids
                .iter()
                .map(|&id| AuditEntry {
                    id,
                    ..AuditEntry::default()
                })
                .collect(),
            audit_more: more,
            ..Store::default()
        };
        let ids = |s: &Store| s.audit.iter().map(|a| a.id).collect::<Vec<_>>();
        let old = page(&[5, 4, 3, 2], false);
        let mut new = page(&[6, 5], true);
        new.keep_older_audit(&old);
        assert_eq!(ids(&new), [6, 5, 4, 3, 2]);
        assert!(!new.audit_more);
        // With a gap between them the old ones go.
        let mut new = page(&[12, 11], true);
        new.keep_older_audit(&old);
        assert_eq!(ids(&new), [12, 11]);
        assert!(new.audit_more);
    }

    #[test]
    fn a_site_needs_somebody_who_can_sign_in() {
        let site = |extra: &str| -> Project {
            serde_json::from_str(&format!(
                r#"{{"auth_mode":"protected","sso_enabled":true,"token_enabled":true,"groups":["ops"]{extra}}}"#
            ))
            .unwrap()
        };
        let user = |extra: &str| -> Vec<User> {
            vec![serde_json::from_str(&format!(r#"{{"enabled":true{extra}}}"#)).unwrap()]
        };
        let ops = r#","groups":["ops"]"#;
        assert!(!site("").anyone_can_sign_in(&[]));
        assert!(!site("").anyone_can_sign_in(&user(ops)));
        assert!(site("").anyone_can_sign_in(&user(&format!(r#"{ops},"sso":{{}}"#))));
        assert!(!site("").anyone_can_sign_in(&user(r#","groups":["dev"],"sso":{}"#)));
        let token = |at: &str| user(&format!(r#"{ops},"token":{{"expires_at":"{at}"}}"#));
        assert!(!site("").anyone_can_sign_in(&token("2020-01-01T00:00:00Z")));
        assert!(site("").anyone_can_sign_in(&token("2999-01-01T00:00:00Z")));
        assert!(!site("").anyone_can_sign_in(&user(&format!(
            r#"{ops},"mtls":{{"not_after":"2999-01-01T00:00:00Z"}}"#
        ))));
        let public: Project = serde_json::from_str(r#"{"auth_mode":"public"}"#).unwrap();
        assert!(public.anyone_can_sign_in(&[]));
    }
}
