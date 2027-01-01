//! The daemon's management API: reading everything, and every change.

use std::path::PathBuf;

use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Value, json};

use crate::{
    files::{self, Bundle, Certificate},
    http::{Client, HttpError, escape},
    model::{
        self, Address, AuditEntry, CaKey, DomainList, ExternalSite, Group, LogEvent, LogStorage,
        Project, ServerList, Sso, Status, Store, User,
    },
    time,
};

const JSON_LIMIT: u64 = 16 * 1024 * 1024;
const BACKUP_LIMIT: u64 = 256 * 1024 * 1024;
const AUDIT_PAGE: usize = 200;
const EVENTS: usize = 300;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// The daemon does not run.
    Offline,
    /// Not root.
    NoAccess,
    /// Somebody else changed the same thing; nothing was saved.
    Changed,
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApiError {
    pub kind: Kind,
    /// The daemon's own words where it said something.
    pub detail: String,
}

impl ApiError {
    pub fn other(detail: impl Into<String>) -> Self {
        Self {
            kind: Kind::Other,
            detail: detail.into(),
        }
    }
}

type Result<T> = std::result::Result<T, ApiError>;

fn connection_error(c: &Client, err: &HttpError) -> ApiError {
    let socket = c.socket().display();
    let (kind, detail) = match err {
        HttpError::NoAccess => (
            Kind::NoAccess,
            format!("Permission denied on {socket}. Run this as root: sudo aegis-ui"),
        ),
        HttpError::NoDaemon => (
            Kind::Offline,
            format!(
                "The Aegis daemon does not answer at {socket}. Is it running? Check: systemctl status aegis"
            ),
        ),
        HttpError::Timeout => (
            Kind::Offline,
            format!(
                "The Aegis daemon at {socket} did not answer in time. A change may still have been saved: look before you try again."
            ),
        ),
        HttpError::Other(e) => (
            Kind::Offline,
            format!(
                "Lost the connection to the Aegis daemon at {socket}: {e}. A change may still have been saved: look before you try again."
            ),
        ),
    };
    ApiError { kind, detail }
}

struct Answer {
    body: Vec<u8>,
    caddy_waits: bool,
}

fn call(c: &Client, method: &str, path: &str, body: Option<&Value>, limit: u64) -> Result<Answer> {
    let raw = body.map(|b| b.to_string().into_bytes());
    let resp = c
        .send(method, path, raw.as_deref(), limit)
        .map_err(|e| connection_error(c, &e))?;
    if resp.status >= 400 {
        return Err(answer_error(resp.status, &resp.body));
    }
    Ok(Answer {
        caddy_waits: resp.header("X-Aegis-Caddy") == Some("waiting"),
        body: resp.body,
    })
}

fn answer_error(status: u16, body: &[u8]) -> ApiError {
    #[derive(Deserialize)]
    struct Body {
        detail: String,
        #[serde(default)]
        code: String,
    }
    let kind = |code: &str| match (status, code) {
        (403, _) => Kind::NoAccess,
        (_, "changed") => Kind::Changed,
        _ => Kind::Other,
    };
    match serde_json::from_slice::<Body>(body) {
        Ok(b) if !b.detail.is_empty() => ApiError {
            kind: kind(&b.code),
            detail: b.detail,
        },
        _ => ApiError {
            kind: kind(""),
            detail: format!(
                "The daemon answered HTTP {status}: {}",
                String::from_utf8_lossy(&body[..body.len().min(300)]).trim()
            ),
        },
    }
}

fn decode<T: DeserializeOwned>(raw: &[u8]) -> Result<T> {
    serde_json::from_slice(raw).map_err(|e| {
        ApiError::other(format!(
            "The daemon's answer could not be read ({e}). Are aegis and aegis-ui of the same version?"
        ))
    })
}

fn get<T: DeserializeOwned>(c: &Client, path: &str) -> Result<T> {
    decode(&call(c, "GET", path, None, JSON_LIMIT)?.body)
}

/// A page of the audit log, newest first: the first one, or the one before
/// entry `before`. Also tells whether there are older entries.
pub fn audit_page(c: &Client, before: u64) -> Result<(Vec<AuditEntry>, bool)> {
    #[derive(Deserialize)]
    struct Audit {
        entries: Option<Vec<AuditEntry>>,
    }
    let mut path = format!("/api/v1/audit?limit={}", AUDIT_PAGE + 1);
    if before > 0 {
        path.push_str(&format!("&before={before}"));
    }
    let mut entries = get::<Audit>(c, &path)?.entries.unwrap_or_default();
    let more = entries.len() > AUDIT_PAGE;
    entries.truncate(AUDIT_PAGE);
    Ok((entries, more))
}

/// Slow: the daemon asks the DNS about every name in use. It does so anyway when
/// it last looked a while ago; `check` has it look again now.
pub fn domains(c: &Client, check: bool) -> Result<DomainList> {
    get(
        c,
        if check {
            "/api/v1/domains?check=1"
        } else {
            "/api/v1/domains"
        },
    )
}

pub fn servers(c: &Client) -> Result<ServerList> {
    get(c, "/api/v1/servers")
}

pub fn fetch(c: &Client) -> Result<Store> {
    #[derive(Deserialize)]
    struct Projects {
        managed: Option<Vec<Project>>,
        external: Option<Vec<ExternalSite>>,
    }
    #[derive(Deserialize)]
    struct Users {
        users: Option<Vec<User>>,
    }
    #[derive(Deserialize)]
    struct Groups {
        groups: Option<Vec<Group>>,
    }
    #[derive(Deserialize)]
    struct Ca {
        ca_keys: Option<Vec<CaKey>>,
        retiring_users: Option<Vec<String>>,
    }
    #[derive(Deserialize)]
    struct Events {
        events: Option<Vec<LogEvent>>,
    }
    let status: Status = get(c, "/api/v1/status")?;
    let projects: Projects = get(c, "/api/v1/projects")?;
    let servers = servers(c)?;
    let users: Users = get(c, "/api/v1/users")?;
    let groups: Groups = get(c, "/api/v1/groups")?;
    let ca: Ca = get(c, "/api/v1/ca")?;
    let events: Events = get(c, &format!("/api/v1/logs/events?limit={EVENTS}"))?;
    let logs: LogStorage = get(c, "/api/v1/logs/policy")?;
    let (audit, audit_more) = audit_page(c, 0)?;
    let mut events = events.events.unwrap_or_default();
    model::number_events(&mut events);
    Ok(Store {
        status,
        ca_keys: ca.ca_keys.unwrap_or_default(),
        retiring_users: ca.retiring_users.unwrap_or_default(),
        projects: projects.managed.unwrap_or_default(),
        external_sites: projects.external.unwrap_or_default(),
        servers,
        domains: None,
        users: users.users.unwrap_or_default(),
        groups: groups.groups.unwrap_or_default(),
        audit,
        audit_more,
        events,
        logs,
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CaRotation {
    Start,
    Finish,
    Immediate,
}

/// One change, or one secret to look up. No `Debug`: some hold passwords.
#[derive(Clone, PartialEq)]
pub enum Action {
    CreateProject(Value),
    EditProject {
        id: u64,
        changes: Value,
    },
    EnableProject {
        id: u64,
        name: String,
        on: bool,
    },
    DeleteProject {
        id: u64,
        name: String,
    },
    ProjectEnv {
        id: u64,
        name: String,
    },
    /// Adds a domain or changes how its DNS is made. Without a token the one
    /// that is there stays.
    SaveDomain {
        name: String,
        cloudflare: bool,
        token: Option<String>,
        /// Aegis makes the records; it gets the certificates through Cloudflare.
        settings: [bool; 2],
        /// Refused when the domain is there already.
        new: bool,
    },
    RemoveDomain {
        name: String,
    },
    /// "auto", "off" or an address, of each that changed.
    SaveAddresses {
        v4: Option<String>,
        v6: Option<String>,
    },
    /// A one-time token for a server, which is new unless `again`.
    ServerToken {
        name: String,
        again: bool,
    },
    /// Where the SSH server of a server is; empty closes the way.
    ServerSsh {
        name: String,
        target: &'static str,
    },
    RemoveServer {
        name: String,
    },
    CreateUser {
        name: String,
        note: String,
        groups: Vec<String>,
    },
    EditUser {
        name: String,
        changes: Value,
    },
    EnableUser {
        name: String,
        on: bool,
    },
    DeleteUser {
        name: String,
    },
    IssueCert {
        user: String,
        replace: bool,
        days: u32,
        place: PathBuf,
    },
    RevokeCert {
        user: String,
    },
    IssueToken {
        user: String,
        replace: bool,
        days: u32,
    },
    RevokeToken {
        user: String,
    },
    SetPassword {
        user: String,
        password: String,
    },
    RemovePassword {
        user: String,
    },
    SignOut {
        user: String,
    },
    CreateGroup {
        name: String,
        description: String,
        /// Whether each new user, and each new project, gets it.
        defaults: [bool; 2],
    },
    EditGroup {
        name: String,
        description: String,
        /// Whether each new user, and each new project, gets it.
        defaults: [bool; 2],
    },
    DeleteGroup {
        name: String,
        force: bool,
    },
    RotateCa(CaRotation),
    ExportCa {
        path: PathBuf,
    },
    CopyCa,
    SaveSso(Value),
    SsoOff,
    SsoEnv,
    SaveLogPolicy(Value),
    PruneLogs,
    Backup {
        path: PathBuf,
        passphrase: String,
    },
}

/// What a change made that should be selected in its list.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Select {
    Project(u64),
    User(String),
    Group(String),
    Domain(String),
    Server(String),
}

/// Something to read or copy, shown once.
#[derive(Clone, PartialEq, Eq)]
pub struct Shown {
    pub title: String,
    pub body: String,
    pub copy: Option<String>,
}

/// The command that connects another server. It holds a token that works once.
#[derive(Clone, PartialEq, Eq)]
pub struct JoinCommand {
    pub server: String,
    pub command: String,
    pub expires: String,
}

#[derive(Default)]
pub struct Outcome {
    pub toast: String,
    pub warn: bool,
    pub shown: Option<Shown>,
    pub join: Option<JoinCommand>,
    pub copy: Option<String>,
    pub select: Option<Select>,
    /// It is saved, but Caddy does not follow yet.
    pub caddy_waits: bool,
}

fn user_path(name: &str, rest: &str) -> String {
    format!("/api/v1/users/{}{rest}", escape(name))
}

/// What to say about domains whose DNS records are new.
fn soon(p: &Project) -> String {
    match p.new_domains.as_slice() {
        [] => String::new(),
        [d] => format!(". {d} works within a minute"),
        more => format!(". {} new domains work within a minute", more.len()),
    }
}

fn project_path(id: u64) -> String {
    format!("/api/v1/projects/{id}")
}

fn group_path(name: &str) -> String {
    format!("/api/v1/groups/{}", escape(name))
}

pub fn perform(c: &Client, action: Action) -> Result<Outcome> {
    #[derive(Deserialize)]
    struct OneProject {
        project: Project,
        #[serde(default)]
        notice: String,
    }
    #[derive(Deserialize)]
    struct OneUser {
        user: User,
    }
    let mut out = Outcome::default();
    let mut waits = false;
    let mut send = |method: &str, path: &str, body: Option<Value>| -> Result<Vec<u8>> {
        let a = call(c, method, path, body.as_ref(), JSON_LIMIT)?;
        waits = a.caddy_waits;
        Ok(a.body)
    };
    match action {
        Action::CreateProject(body) => {
            let r: OneProject = decode(&send("POST", "/api/v1/projects", Some(body))?)?;
            let p = r.project;
            out.toast = format!(
                "Added {}. Its app needs the lines in Show .env{}",
                p.name,
                soon(&p)
            );
            if p.loopback_warning {
                out.warn = true;
                out.shown = Some(Shown {
                    title: format!("Added — {}", p.name),
                    body: format!(
                        "The upstream {} is not a loopback address of this server. Whoever can reach it directly gets around the sign-in: let the app listen on 127.0.0.1 only.",
                        p.upstream
                    ),
                    copy: None,
                });
            }
            out.select = Some(Select::Project(p.id));
        }
        Action::EditProject { id, changes } => {
            let r: OneProject = decode(&send("PUT", &project_path(id), Some(changes))?)?;
            let p = r.project;
            out.toast = format!("Saved {} ({}){}", p.name, p.auth_summary(), soon(&p));
            if !r.notice.is_empty() {
                out.shown = Some(Shown {
                    title: format!("Saved — {}", p.name),
                    body: r.notice,
                    copy: None,
                });
            }
            out.select = Some(Select::Project(p.id));
        }
        Action::EnableProject { id, name, on } => {
            send("PUT", &project_path(id), Some(json!({ "enabled": on })))?;
            out.toast = format!("{} {name}", if on { "Enabled" } else { "Disabled" });
            out.warn = !on;
        }
        Action::DeleteProject { id, name } => {
            send("DELETE", &project_path(id), None)?;
            out.toast = format!("Removed project {name}");
        }
        Action::ProjectEnv { id, name } => {
            let path = format!("{}?reveal_secret=1", project_path(id));
            let r: OneProject = decode(&send("GET", &path, None)?)?;
            let env = r.project.env.join("\n");
            out.shown = Some(Shown {
                title: format!("App .env — {name}"),
                body: format!(
                    "Put these lines into the app's .env:\n\n{env}\n\nCaddy sends PROXY_SECRET as X-Proxy-Secret with every request."
                ),
                copy: Some(env),
            });
        }
        Action::SaveDomain {
            name,
            cloudflare,
            token,
            settings: [auto_dns, certs],
            new,
        } => {
            let mut body =
                json!({ "dns": if cloudflare { "cloudflare" } else { "manual" }, "new": new });
            if let Some(token) = token {
                body["token"] = token.into();
            }
            if cloudflare {
                body["auto_dns"] = auto_dns.into();
                body["certificates"] = if certs { "cloudflare" } else { "port80" }.into();
            }
            let path = format!("/api/v1/domains/{}", escape(&name));
            let list: DomainList = decode(&send("PUT", &path, Some(body))?)?;
            let bad = list.domains.iter().find(|d| d.name == name);
            let bad = bad.map_or(0, |d| d.hosts.iter().filter(|h| h.is_problem()).count());
            out.toast = match bad {
                0 => format!("Saved domain {name}"),
                n => format!("Saved domain {name}; {n} name(s) under it do not lead here"),
            };
            out.warn = bad > 0;
            out.select = Some(Select::Domain(name));
        }
        Action::SaveAddresses { v4, v6 } => {
            let mut body = json!({});
            for (key, new) in [("ipv4", v4), ("ipv6", v6)] {
                if let Some(new) = new {
                    body[key] = Address::body(&new);
                }
            }
            send("PUT", "/api/v1/addresses", Some(body))?;
            out.toast = "Saved the addresses".to_string();
        }
        Action::RemoveDomain { name } => {
            let path = format!("/api/v1/domains/{}", escape(&name));
            send("DELETE", &path, None)?;
            out.toast = format!("Removed domain {name}");
        }
        Action::ServerToken { name, again } => {
            #[derive(Deserialize)]
            struct Made {
                command: String,
                expires: String,
            }
            let r: Made = decode(&if again {
                let path = format!("/api/v1/servers/{}/token", escape(&name));
                send("POST", &path, None)?
            } else {
                send("POST", "/api/v1/servers", Some(json!({ "name": name })))?
            })?;
            out.select = Some(Select::Server(name.clone()));
            out.join = Some(JoinCommand {
                server: name,
                command: r.command,
                expires: r.expires,
            });
        }
        Action::ServerSsh { name, target } => {
            let path = format!("/api/v1/servers/{}", escape(&name));
            send("PATCH", &path, Some(json!({ "ssh": target })))?;
            out.toast = if target.is_empty() {
                format!("{name} cannot be reached with SSH any more")
            } else {
                format!("{name} can be reached with SSH")
            };
        }
        Action::RemoveServer { name } => {
            let path = format!("/api/v1/servers/{}", escape(&name));
            send("DELETE", &path, None)?;
            out.toast = format!("Removed server {name}");
        }
        Action::CreateUser { name, note, groups } => {
            let body = json!({ "username": name, "note": note, "groups": groups });
            let r: OneUser = decode(&send("POST", "/api/v1/users", Some(body))?)?;
            out.toast = format!("Created user {}", r.user.username);
            out.select = Some(Select::User(r.user.username));
        }
        Action::EditUser { name, changes } => {
            send("PUT", &user_path(&name, ""), Some(changes))?;
            out.toast = format!("Saved user {name}");
        }
        Action::EnableUser { name, on } => {
            send("PUT", &user_path(&name, ""), Some(json!({ "enabled": on })))?;
            out.toast = format!("{} user {name}", if on { "Enabled" } else { "Disabled" });
            out.warn = !on;
        }
        Action::DeleteUser { name } => {
            send("DELETE", &user_path(&name, ""), None)?;
            out.toast = format!("Deleted user {name}");
        }
        Action::IssueCert {
            user,
            replace,
            days,
            place,
        } => {
            #[derive(Deserialize)]
            struct Issued {
                serial: String,
                not_after: String,
                cert_pem: String,
                key_pem: String,
                ca_pem: String,
                p12_base64: String,
                #[serde(default)]
                p12_password: String,
            }
            let bundle = Bundle::prepare(place, &user).map_err(ApiError::other)?;
            let path = user_path(&user, if replace { "/mtls/rotate" } else { "/mtls" });
            let r: Issued = decode(&send("POST", &path, Some(json!({ "days": days })))?)?;
            let written = files::decode_base64(&r.p12_base64)
                .ok_or_else(|| "the .p12 in the answer is broken".to_string())
                .and_then(|p12| {
                    bundle.write(&Certificate {
                        cert_pem: &r.cert_pem,
                        key_pem: &r.key_pem,
                        ca_pem: &r.ca_pem,
                        p12: &p12,
                    })
                })
                .map_err(|e| {
                    ApiError::other(format!(
                        "The certificate was issued, but saving it failed: {e}. Its key is lost: replace the certificate to get a new one."
                    ))
                })?;
            out.shown = Some(Shown {
                title: format!("Client certificate — {user}"),
                body: format!(
                    ".p12 password (shown only now):\n{}\n\nExpires: {}\nSerial: {}\nFiles:\n{}",
                    r.p12_password,
                    time::date(&r.not_after),
                    r.serial,
                    written.join("\n")
                ),
                copy: Some(r.p12_password),
            });
        }
        Action::RevokeCert { user } => {
            send("DELETE", &user_path(&user, "/mtls"), None)?;
            out.toast = format!("Revoked the certificate of {user}");
        }
        Action::IssueToken {
            user,
            replace,
            days,
        } => {
            #[derive(Deserialize)]
            struct Issued {
                token: String,
                expires_at: Option<String>,
            }
            let path = user_path(&user, if replace { "/token/rotate" } else { "/token" });
            let r: Issued = decode(&send("POST", &path, Some(json!({ "expires_days": days })))?)?;
            out.shown = Some(Shown {
                title: format!("API token — {user}"),
                body: format!(
                    "Shown only now:\n\n{}\n\nExpires: {}\nSend it as Authorization: Bearer <token> or Aegis-Token: <token>",
                    r.token,
                    r.expires_at
                        .as_deref()
                        .map_or_else(|| "never".to_string(), time::date)
                ),
                copy: Some(r.token),
            });
        }
        Action::RevokeToken { user } => {
            send("DELETE", &user_path(&user, "/token"), None)?;
            out.toast = format!("Revoked the API token of {user}");
        }
        Action::SetPassword { user, password } => {
            let body = json!({ "password": password });
            send("PUT", &user_path(&user, "/sso"), Some(body))?;
            out.toast = format!("Set the SSO password of {user}");
        }
        Action::RemovePassword { user } => {
            send("DELETE", &user_path(&user, "/sso"), None)?;
            out.toast = format!("Removed the SSO password of {user}");
        }
        Action::SignOut { user } => {
            #[derive(Deserialize)]
            struct Done {
                revoked: i64,
            }
            let r: Done = decode(&send("DELETE", &user_path(&user, "/sessions"), None)?)?;
            out.toast = format!("Signed {user} out of {} session(s)", r.revoked);
        }
        Action::CreateGroup {
            name,
            description,
            defaults: [users, projects],
        } => {
            let body = json!({ "name": name, "description": description, "default_users": users, "default_projects": projects });
            send("POST", "/api/v1/groups", Some(body))?;
            out.toast = format!("Created group {name}");
            out.select = Some(Select::Group(name));
        }
        Action::EditGroup {
            name,
            description,
            defaults: [users, projects],
        } => {
            let body = json!({ "description": description, "default_users": users, "default_projects": projects });
            send("PUT", &group_path(&name), Some(body))?;
            out.toast = format!("Saved group {name}");
        }
        Action::DeleteGroup { name, force } => {
            let force = if force { "?force=1" } else { "" };
            send("DELETE", &format!("{}{force}", group_path(&name)), None)?;
            out.toast = format!("Deleted group {name}");
        }
        Action::RotateCa(mode) => {
            #[derive(Deserialize)]
            struct Done {
                stopped_users: Option<Vec<String>>,
            }
            let (word, toast) = match mode {
                CaRotation::Start => ("grace", "Both CAs are trusted now"),
                CaRotation::Finish => ("finish", "The old CA is no longer trusted"),
                CaRotation::Immediate => (
                    "immediate",
                    "Replaced the CA; all client certificates and SSO sessions are revoked",
                ),
            };
            let body = json!({ "mode": word });
            let r: Done = decode(&send("POST", "/api/v1/ca/rotate", Some(body))?)?;
            out.toast = toast.to_string();
            out.warn = mode == CaRotation::Immediate;
            let stopped = r.stopped_users.unwrap_or_default();
            if !stopped.is_empty() && mode != CaRotation::Start {
                out.shown = Some(Shown {
                    title: "New certificates needed".to_string(),
                    body: format!(
                        "{toast}.\n\nThese users need a new certificate: {}",
                        stopped.join(", ")
                    ),
                    copy: None,
                });
            }
        }
        Action::ExportCa { path } => {
            files::check_new(&path).map_err(ApiError::other)?;
            let pem = send("GET", "/api/v1/ca/cert", None)?;
            files::write_new(&path, &pem, 0o644).map_err(ApiError::other)?;
            out.toast = format!("Wrote {}", files::shown(&path));
        }
        Action::CopyCa => {
            let pem = send("GET", "/api/v1/ca/cert", None)?;
            out.copy = Some(String::from_utf8_lossy(&pem).into_owned());
            out.toast = "Copied the CA certificate to the clipboard".to_string();
        }
        Action::SaveSso(body) => {
            let r: Sso = decode(&send("PUT", "/api/v1/sso", Some(body))?)?;
            out.toast = if r.is_active() {
                format!("Saved. The SSO portal is at https://{}", r.host)
            } else {
                format!("Saved. {} is used as soon as it answers", r.host)
            };
        }
        Action::SsoOff => {
            send("DELETE", "/api/v1/sso", None)?;
            out.toast = "Turned off the SSO portal".to_string();
        }
        Action::SsoEnv => {
            let r: Sso = decode(&send("GET", "/api/v1/sso?reveal_secret=1", None)?)?;
            if r.env.is_empty() {
                return Err(ApiError::other(
                    "The SSO portal is turned off, so it has no .env.",
                ));
            }
            let env = r.env.join("\n");
            out.shown = Some(Shown {
                title: "SSO portal .env".to_string(),
                body: format!("The portal app needs these lines in its .env:\n\n{env}"),
                copy: Some(env),
            });
        }
        Action::SaveLogPolicy(body) => {
            send("PUT", "/api/v1/logs/policy", Some(body))?;
            out.toast = "Saved the retention policy".to_string();
        }
        Action::PruneLogs => {
            #[derive(Deserialize)]
            struct Done {
                audit_deleted: i64,
                files_removed: i64,
            }
            let r: Done = decode(&send("POST", "/api/v1/logs/prune", None)?)?;
            out.toast = format!(
                "Deleted {} audit entries and {} old log file(s)",
                r.audit_deleted, r.files_removed
            );
        }
        Action::Backup { path, passphrase } => {
            files::check_new(&path).map_err(ApiError::other)?;
            let body = json!({ "passphrase": passphrase });
            let blob = call(c, "POST", "/api/v1/backup", Some(&body), BACKUP_LIMIT)?.body;
            files::write_new(&path, &blob, 0o600).map_err(ApiError::other)?;
            out.toast = format!("Wrote the encrypted backup {}", files::shown(&path));
        }
    }
    out.caddy_waits = waits;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{config::TempDirGuard, http::tests::one_shot};
    use std::time::Duration;

    fn answer(status: &str, headers: &str, body: &str) -> Vec<u8> {
        format!(
            "HTTP/1.1 {status}\r\n{headers}Content-Length: {}\r\n\r\n{body}",
            body.len()
        )
        .into_bytes()
    }

    fn run(raw: Vec<u8>, action: Action) -> (Result<Outcome>, String) {
        let dir = TempDirGuard::new("aui-api");
        let (path, t) = one_shot(&dir.0, raw, Duration::ZERO);
        let r = perform(&Client::new(path), action);
        (r, t.join().unwrap())
    }

    #[test]
    fn errors_carry_the_daemons_words() {
        let e = answer_error(
            409,
            br#"{"detail":"Somebody else changed this user meanwhile.","code":"changed","user":{}}"#,
        );
        assert_eq!(e.kind, Kind::Changed);
        assert_eq!(e.detail, "Somebody else changed this user meanwhile.");
        let e = answer_error(403, br#"{"detail":"use sudo"}"#);
        assert_eq!(e.kind, Kind::NoAccess);
        let e = answer_error(500, b"<html>oops");
        assert_eq!(
            (e.kind, e.detail.as_str()),
            (Kind::Other, "The daemon answered HTTP 500: <html>oops")
        );
        let gone = perform(&Client::new("/nonexistent/aegis.sock"), Action::PruneLogs)
            .err()
            .unwrap();
        assert_eq!(gone.kind, Kind::Offline);
        assert!(gone.detail.contains("systemctl status aegis"));
    }

    #[test]
    fn a_change_that_caddy_has_not_taken_yet() {
        let (r, asked) = run(
            answer(
                "200 OK",
                "X-Aegis-Caddy: waiting\r\n",
                r#"{"project":{"id":1,"name":"a"}}"#,
            ),
            Action::EnableProject {
                id: 1,
                name: "a".into(),
                on: false,
            },
        );
        assert!(r.ok().unwrap().caddy_waits);
        assert!(asked.starts_with("PUT /api/v1/projects/1 HTTP/1.1"));
        assert!(asked.ends_with(r#"{"enabled":false}"#));
    }

    #[test]
    fn a_token_is_shown_and_not_in_the_toast() {
        let (r, asked) = run(
            answer(
                "201 Created",
                "",
                r#"{"token":"aeg_secret","prefix":"aeg","expires_at":null}"#,
            ),
            Action::IssueToken {
                user: "bot".into(),
                replace: true,
                days: 0,
            },
        );
        let out = r.ok().unwrap();
        assert!(out.toast.is_empty());
        assert_eq!(out.shown.unwrap().copy.as_deref(), Some("aeg_secret"));
        assert!(asked.starts_with("POST /api/v1/users/bot/token/rotate "));
    }

    #[test]
    fn no_certificate_is_asked_for_without_a_place_to_save_it() {
        let e = perform(
            &Client::new("/nonexistent/aegis.sock"),
            Action::IssueCert {
                user: "alice".into(),
                replace: false,
                days: 90,
                place: "/dev/null/x".into(),
            },
        )
        .err()
        .unwrap();
        assert_eq!(e.kind, Kind::Other); // not Offline: it never got that far
    }
}
