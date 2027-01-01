//! The forms: what they ask, and what is sent for what was entered. The
//! daemon checks every value; here is only what it cannot know.

use std::path::Path;

use ratcn::{ButtonVariant, InputState};
use serde_json::{Map, Value, json};

use crate::{
    api::Action,
    files::typed_path,
    model::{
        Address, Addresses, Domain, Group, LogPolicy, Module, PathRule, Project, Sso, Store,
        Tunnel, User,
    },
    time,
};

use super::state::{Confirm, ModuleCommand, Msg, Then, versioned};

#[derive(Clone)]
pub struct Input {
    pub id: &'static str,
    pub title: String,
    pub placeholder: String,
    pub value: InputState,
    pub secret: bool,
}

#[derive(Clone)]
pub struct Check {
    pub id: &'static str,
    pub label: &'static str,
    pub on: bool,
}

/// A button that goes through its options, one with every press.
#[derive(Clone)]
pub struct Picker {
    pub id: &'static str,
    /// What is chosen here, before the option.
    pub label: &'static str,
    /// What is shown and what it means.
    pub options: Vec<(String, String)>,
    pub at: usize,
}

impl Picker {
    fn new(
        id: &'static str,
        label: &'static str,
        options: Vec<(String, String)>,
        value: &str,
    ) -> Self {
        let at = options.iter().position(|(_, v)| v == value).unwrap_or(0);
        Self {
            id,
            label,
            options,
            at,
        }
    }

    pub fn next(&mut self) {
        self.at = (self.at + 1) % self.options.len().max(1);
    }

    pub fn value(&self) -> &str {
        self.options.get(self.at).map_or("", |(_, v)| v)
    }

    pub fn text(&self) -> String {
        let shown = self.options.get(self.at).map_or("", |(l, _)| l);
        format!("{}‹ {shown} ›", self.label)
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Row {
    Input(usize),
    /// Two inputs side by side.
    Pair(usize, usize),
    /// The pickers, on one line.
    Line,
    Checks,
}

impl Row {
    pub fn height(self) -> u16 {
        match self {
            Self::Line | Self::Checks => 1,
            _ => 3,
        }
    }
}

#[derive(Clone)]
pub enum Kind {
    NewProject,
    EditProject {
        project: Box<Project>,
        panel: bool,
    },
    /// `None` adds one.
    Domain(Option<Box<Domain>>),
    Addresses(Addresses),
    AddServer,
    NewUser,
    EditUser(Box<User>),
    IssueCert {
        user: String,
        replace: bool,
    },
    IssueToken {
        user: String,
        replace: bool,
    },
    SetPassword {
        user: String,
    },
    NewGroup,
    EditGroup(String),
    ExportCa,
    SsoSettings(Box<Sso>),
    LogPolicy(LogPolicy),
    InstallPanel {
        host: String,
    },
    InstallSso {
        host: String,
    },
    InstallTunnel {
        was: Box<Tunnel>,
        servers: Vec<String>,
    },
    Backup,
}

#[derive(Clone)]
pub struct Form {
    pub kind: Kind,
    pub title: String,
    pub inputs: Vec<Input>,
    pub checks: Vec<Check>,
    pub pickers: Vec<Picker>,
    /// The primary domain, and all of them, in forms that ask for domains.
    base: String,
    known: Vec<String>,
    pub rows: Vec<Row>,
    /// The chosen groups, in forms that have them.
    pub groups: Option<Vec<String>>,
    pub group_page: usize,
    /// A sentence under the fields.
    pub hint: String,
    pub error: Option<String>,
    pub submit: &'static str,
    pub submit_variant: ButtonVariant,
    /// More buttons, before the one that submits.
    pub extra: Vec<(&'static str, &'static str, ButtonVariant, Msg)>,
}

pub enum Submit {
    Go(Then),
    Confirm(Confirm),
    Nothing,
}

type Checked<T> = Result<T, String>;

impl Form {
    fn new(kind: Kind, title: impl Into<String>, submit: &'static str) -> Self {
        Self {
            kind,
            title: title.into(),
            inputs: Vec::new(),
            checks: Vec::new(),
            pickers: Vec::new(),
            base: String::new(),
            known: Vec::new(),
            rows: Vec::new(),
            groups: None,
            group_page: 0,
            hint: String::new(),
            error: None,
            submit,
            submit_variant: ButtonVariant::Default,
            extra: Vec::new(),
        }
    }

    fn add(&mut self, id: &'static str, title: &str, placeholder: &str, value: &str) -> usize {
        self.inputs.push(Input {
            id,
            title: title.to_string(),
            placeholder: placeholder.to_string(),
            value: InputState::new(value),
            secret: false,
        });
        self.inputs.len() - 1
    }

    fn input(mut self, id: &'static str, title: &str, placeholder: &str, value: &str) -> Self {
        let i = self.add(id, title, placeholder, value);
        self.rows.push(Row::Input(i));
        self
    }

    /// An input beside the one before it.
    fn beside(mut self, id: &'static str, title: &str, placeholder: &str, value: &str) -> Self {
        let i = self.add(id, title, placeholder, value);
        if let Some(row @ Row::Input(_)) = self.rows.last_mut() {
            *row = Row::Pair(i - 1, i);
        } else {
            self.rows.push(Row::Input(i));
        }
        self
    }

    /// Where Caddy serves a project: any number of names.
    fn ask_domains(mut self, id: &'static str, now: &[String], store: &Store) -> Self {
        self.known = store.domain_names();
        self.base = self.known.first().cloned().unwrap_or_default();
        let example = format!("app.{}", self.base);
        self.input(
            id,
            "Domains (any number, or none)",
            &example,
            &now.join(" "),
        )
    }

    /// Where the app runs. There is nothing to choose without other servers.
    fn server(mut self, id: &'static str, store: &Store, now: &str) -> Self {
        let mut names: Vec<&str> = store.servers.servers.iter().map(|s| &*s.name).collect();
        if !now.is_empty() && !names.contains(&now) {
            names.push(now);
        }
        if !names.is_empty() {
            let mut options = vec![("this machine".to_string(), String::new())];
            options.extend(names.iter().map(|n| (n.to_string(), n.to_string())));
            self.pickers.push(Picker::new(id, "Runs on ", options, now));
            self.rows.push(Row::Line);
        }
        self
    }

    fn secret(mut self) -> Self {
        if let Some(i) = self.inputs.last_mut() {
            i.secret = true;
        }
        self
    }

    fn checks(
        mut self,
        checks: impl IntoIterator<Item = (&'static str, &'static str, bool)>,
    ) -> Self {
        self.checks = checks
            .into_iter()
            .map(|(id, label, on)| Check { id, label, on })
            .collect();
        self.rows.push(Row::Checks);
        self
    }

    fn groups(mut self, chosen: Vec<String>) -> Self {
        self.groups = Some(chosen);
        self
    }

    fn hint(mut self, hint: impl Into<String>) -> Self {
        self.hint = hint.into();
        self
    }

    /// Submitting takes something away that works now.
    fn replacing(mut self, yes: bool, submit: &'static str) -> Self {
        if yes {
            self.submit = submit;
            self.submit_variant = ButtonVariant::Destructive;
        }
        self
    }

    pub fn first_id(&self) -> &'static str {
        self.inputs
            .first()
            .map(|i| i.id)
            .or_else(|| self.pickers.first().map(|p| p.id))
            .or_else(|| self.checks.first().map(|c| c.id))
            .unwrap_or("save")
    }

    /// Where Enter goes from an input.
    pub fn after_input(&self, id: &str) -> &'static str {
        let at = self.inputs.iter().position(|i| i.id == id);
        at.and_then(|i| self.inputs.get(i + 1))
            .map(|i| i.id)
            .or_else(|| self.checks.first().map(|c| c.id))
            .unwrap_or("save")
    }

    /// The public switch makes the other checks and the groups meaningless.
    pub fn is_public(&self) -> bool {
        self.checks.iter().any(|c| c.id.ends_with("_pub") && c.on)
    }

    fn picked(&self, suffix: &str) -> &str {
        let found = self.pickers.iter().find(|p| p.id.ends_with(suffix));
        found.map_or("", Picker::value)
    }

    /// The server that the app is to run on; empty is this machine.
    pub fn server_picked(&self) -> &str {
        self.picked("_server")
    }

    pub fn input_title(&self, i: usize) -> String {
        let input = &self.inputs[i];
        if input.id.ends_with("_up") && !self.server_picked().is_empty() {
            return format!("Address on {}", self.server_picked());
        }
        input.title.clone()
    }

    /// The domains that are typed in, sorted. One word is a name under the
    /// primary domain.
    fn domains(&self) -> Vec<String> {
        let typed = self.inputs.iter().find(|i| i.id.ends_with("_domains"));
        let typed = typed.map_or("", |i| i.value.value());
        let mut out: Vec<String> = words(typed)
            .map(|d| full_host(d.trim_end_matches('.'), &self.base))
            .filter(|d| !d.is_empty())
            .collect();
        out.sort();
        out.dedup();
        out
    }

    /// What the present values come to.
    pub fn live_hint(&self) -> String {
        let made = match &self.kind {
            Kind::NewProject | Kind::EditProject { .. } => {
                let now = match self.domains().join(", ") {
                    none if none.is_empty() => "No domains: Caddy does not serve it.".to_string(),
                    list => format!("Served at {list}"),
                };
                format!("{now}\nDomains of this server: {}", self.known.join(", "))
            }
            Kind::Domain(_) if self.is_on("dm_cf") => {
                "The token needs the permission Zone / DNS / Edit for this domain. Aegis makes records: one for every name. DNS certificates: without port 80.".to_string()
            }
            _ => String::new(),
        };
        if made.is_empty() {
            self.hint.clone()
        } else if self.hint.is_empty() || matches!(self.kind, Kind::Domain(_)) {
            made
        } else {
            format!("{made}\n{}", self.hint)
        }
    }

    fn text(&self, id: &str) -> &str {
        self.inputs
            .iter()
            .find(|i| i.id == id)
            .map_or("", |i| i.value.value())
    }

    fn trimmed(&self, id: &str) -> String {
        self.text(id).trim().to_string()
    }

    fn is_on(&self, id: &str) -> bool {
        self.checks.iter().any(|c| c.id == id && c.on)
    }

    fn number(&self, id: &str, what: &str, range: std::ops::RangeInclusive<i64>) -> Checked<i64> {
        self.text(id)
            .trim()
            .parse::<i64>()
            .ok()
            .filter(|n| range.contains(n))
            .ok_or_else(|| {
                format!(
                    "{what} must be a number from {} to {}",
                    range.start(),
                    range.end()
                )
            })
    }

    fn chosen_groups(&self) -> Vec<String> {
        self.groups.clone().unwrap_or_default()
    }
}

// ---------- The forms ----------

fn auth_checks(
    ids: [&'static str; 4],
    on: [bool; 4],
    portal: bool,
) -> Vec<(&'static str, &'static str, bool)> {
    let sso = if portal { "SSO" } else { "SSO (Basic)" };
    ids.into_iter()
        .zip(["Public", "mTLS", sso, "Token"])
        .zip(on)
        .map(|((id, label), on)| (id, label, on))
        .collect()
}

pub fn new_project(store: &Store) -> Form {
    Form::new(Kind::NewProject, "New Project", "Create Project")
        .input("np_name", "Name", "Grafana", "")
        .beside("np_up", "Upstream", "127.0.0.1:3000", "127.0.0.1:")
        .ask_domains("np_domains", &[], store)
        .server("np_server", store, "")
        .checks(auth_checks(
            ["np_pub", "np_mtls", "np_sso", "np_tok"],
            [false, false, true, false],
            store.status.sso.is_active(),
        ))
        .groups(store.default_groups(true))
}

pub fn edit_project(p: Project, store: &Store) -> Form {
    let title = format!("Edit Project — {}", p.name);
    let on = [p.is_public(), p.mtls, p.sso, p.token];
    let paths = p.rules_text();
    let hint = if p.groups_match == "all" && p.groups.len() > 1 {
        "Users need all of these groups. Changing groups or sign-in makes one of them enough."
    } else {
        ""
    };
    Form::new(
        Kind::EditProject {
            project: Box::new(p.clone()),
            panel: store.is_panel(&p),
        },
        title,
        "Save",
    )
    .input("ep_name", "Name", "Grafana", &p.name)
    .beside("ep_up", "Upstream", "127.0.0.1:3000", &p.upstream)
    .ask_domains("ep_domains", &p.domains, store)
    .server("ep_server", store, &p.server)
    .input(
        "ep_paths",
        "Path rules, in order",
        "/admin/* sudo,ops; /healthz (anyone)",
        &paths,
    )
    .beside("ep_note", "Note", "", &p.note)
    .checks(auth_checks(
        ["ep_pub", "ep_mtls", "ep_sso", "ep_tok"],
        on,
        true,
    ))
    .groups(p.groups)
    .hint(hint)
}

pub fn domain(d: Option<&Domain>, store: &Store) -> Form {
    let ips = store.domains.iter().flat_map(|l| &l.server_ips);
    let ips = ips.cloned().collect::<Vec<_>>().join(" or ");
    let here = if ips.is_empty() {
        "this server's public address".to_string()
    } else {
        ips
    };
    let kept = d.is_some_and(Domain::is_cloudflare);
    let title = d.map_or("Add Domain".to_string(), |d| format!("DNS of {}", d.name));
    let mut f = Form::new(
        Kind::Domain(d.cloned().map(Box::new)),
        title,
        if d.is_some() { "Save" } else { "Add Domain" },
    );
    if d.is_none() {
        f = f.input("dm_name", "Domain", "example.org", "");
    }
    f.checks([
        ("dm_cf", "At Cloudflare", kept),
        (
            "dm_auto",
            "Aegis makes records",
            d.is_none_or(|d| !kept || d.auto_dns),
        ),
        (
            "dm_cert",
            "DNS certificates",
            d.is_some_and(Domain::certs_at_cloudflare),
        ),
    ])
    .input(
        "dm_token",
        if kept {
            "Cloudflare API token (empty: the present one)"
        } else {
            "Cloudflare API token"
        },
        "",
        "",
    )
    .secret()
    .hint(format!(
        "With Cloudflare, Aegis can make the DNS records, and get certificates without port 80. Without: point each name, or *.<domain>, to {here}."
    ))
}

pub fn addresses(store: &Store) -> Form {
    let now = store.domains.as_ref().map(|l| l.addresses.clone());
    let now = now.unwrap_or_default();
    Form::new(
        Kind::Addresses(now.clone()),
        "Addresses of this server",
        "Save",
    )
    .input("ad_4", "IPv4", "auto", &now.ipv4.text())
    .beside("ad_6", "IPv6", "auto", &now.ipv6.text())
    .hint("auto: Aegis finds it. off: it is not used. Or type the address.")
}

pub fn add_server() -> Form {
    Form::new(Kind::AddServer, "Add Server", "Make Command")
        .input("as_name", "Name", "home", "")
        .hint("You get one command to run on that server. It needs no public address and no open port.")
}

pub fn new_user(store: &Store) -> Form {
    Form::new(Kind::NewUser, "New User", "Create User")
        .input("nu_name", "Username", "dave", "")
        .input("nu_note", "Note (optional)", "On-call engineer", "")
        .groups(store.default_groups(false))
        .hint("Groups decide which projects the user can open.")
}

pub fn edit_user(u: User) -> Form {
    Form::new(
        Kind::EditUser(Box::new(u.clone())),
        format!("Edit User — {}", u.username),
        "Save",
    )
    .input("eu_note", "Note", "", &u.note)
    .groups(u.groups)
    .hint("Groups decide which projects the user can open.")
}

/// `name.ext`, or `name-2.ext` and so on when that is taken.
fn free_name(name: &str, ext: &str) -> String {
    std::iter::once(format!("{name}{ext}"))
        .chain((2..100).map(|n| format!("{name}-{n}{ext}")))
        .find(|p| !Path::new(p).exists())
        .unwrap_or_default()
}

pub fn issue_cert(user: &str, replace: bool) -> Form {
    // A folder with an older bundle in it would be refused.
    let place = free_name(&format!("./{user}"), "");
    let what =
        "Writes the certificate, its key and a .p12 with a password. The key exists only there.";
    Form::new(
        Kind::IssueCert {
            user: user.to_string(),
            replace,
        },
        format!("Client certificate — {user}"),
        "Issue",
    )
    .input("ic_place", "Folder, or a .p12 file", "./alice", &place)
    .input("ic_days", "Valid for days", "90", "90")
    .replacing(replace, "Replace")
    .hint(if replace {
        format!("The present certificate stops working at once. {what}")
    } else {
        what.to_string()
    })
}

pub fn issue_token(user: &str, replace: bool) -> Form {
    Form::new(
        Kind::IssueToken {
            user: user.to_string(),
            replace,
        },
        format!("API token — {user}"),
        "Issue",
    )
    .input("it_days", "Valid for days (0 = no end)", "0", "0")
    .replacing(replace, "Replace")
    .hint(if replace {
        "The present token stops working at once, also in scripts and jobs."
    } else {
        "The token is shown once, right after this."
    })
}

pub fn set_password(u: &User) -> Form {
    let replace = u.sso.is_some();
    Form::new(
        Kind::SetPassword {
            user: u.username.clone(),
        },
        format!("SSO password — {}", u.username),
        "Set Password",
    )
    .input("sp_input", "New password (8 characters or more)", "", "")
    .secret()
    .input("sp_again", "Repeat it", "", "")
    .secret()
    .replacing(replace, "Replace")
    .hint(if replace {
        format!(
            "The present password stops working at once, and {} session(s) are signed out.",
            u.sessions
        )
    } else {
        String::new()
    })
}

pub fn new_group() -> Form {
    Form::new(Kind::NewGroup, "New Group", "Create Group")
        .input("ng_name", "Group name", "analytics", "")
        .input("ng_desc", "Description", "BI dashboards & queries", "")
        .checks(group_checks(["ng_users", "ng_projects"], [false, false]))
}

fn group_checks(ids: [&'static str; 2], on: [bool; 2]) -> [(&'static str, &'static str, bool); 2] {
    [
        (ids[0], "Add to every new user", on[0]),
        (ids[1], "Add to every new project", on[1]),
    ]
}

pub fn edit_group(g: &Group) -> Form {
    Form::new(
        Kind::EditGroup(g.name.clone()),
        format!("Edit Group — {}", g.name),
        "Save",
    )
    .input("eg_desc", "Description", "", &g.description)
    .checks(group_checks(
        ["eg_users", "eg_projects"],
        [g.default_users, g.default_projects],
    ))
}

pub fn export_ca() -> Form {
    let mut f = Form::new(Kind::ExportCa, "Export the CA certificate", "Save File")
        .input("ca_path", "File", "./ca.pem", "./ca.pem")
        .hint("The certificate is public. The CA's key never leaves the daemon.");
    f.extra.push((
        "ca_copy",
        "Copy",
        ButtonVariant::Secondary,
        Msg::Act(Action::CopyCa),
    ));
    f
}

pub fn sso_settings(s: &Sso) -> Form {
    let mut f = Form::new(Kind::SsoSettings(Box::new(s.clone())), "SSO portal", "Save")
        .input("ss_host", "Host", "auth.example.com", &s.host)
        .input(
            "ss_port",
            "Port on 127.0.0.1",
            "3200",
            &s.portal_port.to_string(),
        )
        .beside("ss_ttl", "Sessions last", "168h", &span(s.session_ttl_sec))
        .hint("The portal app reads its port from its .env. Modules > Settings changes both.");
    f.extra.push((
        "ss_env",
        "Show .env",
        ButtonVariant::Secondary,
        Msg::Act(Action::SsoEnv),
    ));
    f.extra.push((
        "ss_off",
        "Turn off",
        ButtonVariant::Destructive,
        Msg::SsoOff,
    ));
    f
}

pub fn log_policy(p: &LogPolicy) -> Form {
    let n = |v: i64| v.to_string();
    Form::new(Kind::LogPolicy(p.clone()), "Retention policy", "Save")
        .input(
            "lp_attl",
            "Audit: days (0 = no end)",
            "90",
            &n(p.audit_ttl_days),
        )
        .beside("lp_amax", "Audit: MB", "50", &n(p.audit_max_mb))
        .input("lp_lttl", "Log files: days", "30", &n(p.log_ttl_days))
        .beside("lp_lmax", "Log files: MB each", "25", &n(p.log_max_size_mb))
        .input(
            "lp_ltot",
            "Log files: MB in all",
            "200",
            &n(p.log_max_total_mb),
        )
        .checks([("lp_acc", "Caddy access logs", p.caddy_access_logs)])
}

pub fn backup(domain: &str, now: i64) -> Form {
    let name = format!("./aegis-backup-{domain}-{}", time::date_of(now));
    let name = free_name(&name, ".enc");
    Form::new(Kind::Backup, "Encrypted backup", "Create Backup")
        .input("bk_path", "File", "", &name)
        .input("bk_pass", "Passphrase", "", "")
        .secret()
        .input("bk_again", "Repeat it", "", "")
        .secret()
        .hint("Holds the database and the CA key. Without the passphrase it cannot be opened.")
}

/// The form for installing a module, or for changing an installed one.
pub fn install_module(id: &str, m: Option<&Module>, store: &Store) -> Option<Form> {
    let installed = m.is_some_and(Module::is_installed);
    let host = m.map(|m| m.host.clone()).filter(|_| installed);
    let host = host.unwrap_or_default();
    let sub = |default: &str| {
        if host.is_empty() {
            return default.to_string();
        }
        let base = format!(".{}", store.status.domain);
        host.strip_suffix(&base).unwrap_or(&host).to_string()
    };
    let port = |default: u16| {
        m.map_or(0, |m| m.port)
            .max(if installed { 1 } else { default })
    };
    let (title, submit) = if installed {
        ("settings", "Save & Start")
    } else {
        ("installation", "Install")
    };
    match id {
        "tunnel" => {
            let t = &store.servers.tunnel;
            let shown = if t.port > 0 { t.port } else { 51821 };
            Some(
                Form::new(
                    Kind::InstallTunnel {
                        was: Box::new(t.clone()),
                        servers: store.servers.servers.iter().map(|s| s.name.clone()).collect(),
                    },
                    format!("Tunnel — {title}"),
                    submit,
                )
                .input("mi_port", "UDP port", "51821", &shown.to_string())
                .input(
                    "mi_end",
                    "Address that other servers dial",
                    "empty: the public address of this server",
                    &t.endpoint,
                )
                .input(
                    "mi_ssh",
                    "TCP port for SSH to those servers",
                    "empty: no SSH through this server",
                    &ssh_port(t),
                )
                .hint("Open the first port for UDP and the SSH port for TCP in the firewall, also in that of your provider."),
            )
        }
        "panel" => {
            let mut f = Form::new(
                Kind::InstallPanel { host: host.clone() },
                format!("Web panel — {title}"),
                submit,
            )
            .input("mi_sub", "Subdomain", "aegis", &sub("aegis"))
            .beside(
                "mi_port",
                "Port on 127.0.0.1",
                "3100",
                &port(3100).to_string(),
            );
            if installed {
                f = f
                    .input("mi_group", "Only this group (empty: as it is)", "", "")
                    .hint("Runs the installation again with these settings.");
            } else {
                f = f
                    .input("mi_group", "Group that may use it", "sudo", "sudo")
                    .hint("Runs in Docker. Its users sign in with a client certificate.");
            }
            Some(f)
        }
        "sso" => {
            let ttl = store.status.sso.session_ttl_sec;
            let ttl = if ttl > 0 { ttl } else { 168 * 3600 };
            Some(
                Form::new(
                    Kind::InstallSso { host: host.clone() },
                    format!("SSO portal — {title}"),
                    submit,
                )
                .input("mi_sub", "Subdomain", "auth", &sub("auth"))
                .beside(
                    "mi_port",
                    "Port on 127.0.0.1",
                    "3200",
                    &port(3200).to_string(),
                )
                .input(
                    "mi_ttl",
                    "Sessions last (such as 12h or 7d)",
                    "168h",
                    &span(ttl),
                )
                .hint(if installed {
                    "Runs the installation again with these settings."
                } else {
                    "Runs in Docker. One sign-in page for all projects that use SSO."
                }),
            )
        }
        _ => None,
    }
}

/// `168h`, `30m`.
pub fn span(secs: i64) -> String {
    if secs % 3600 == 0 {
        format!("{}h", secs / 3600)
    } else if secs % 60 == 0 {
        format!("{}m", secs / 60)
    } else {
        format!("{secs}s")
    }
}

fn parse_span(raw: &str) -> Checked<i64> {
    let raw = raw.trim().to_ascii_lowercase();
    let digits = raw.trim_end_matches(|c: char| c.is_ascii_alphabetic());
    let unit = match raw[digits.len()..].trim() {
        "d" => 86_400,
        "h" => 3600,
        "m" => 60,
        "s" => 1,
        _ => 0,
    };
    digits
        .trim()
        .parse::<i64>()
        .ok()
        .and_then(|n| n.checked_mul(unit))
        .filter(|s| (300..=90 * 86_400).contains(s))
        .ok_or_else(|| "Sessions last from 5m to 90d; write it like 12h or 7d".to_string())
}

/// The parts of a list typed with spaces or commas.
fn words(typed: &str) -> impl Iterator<Item = &str> {
    typed.split([' ', ',']).filter(|w| !w.is_empty())
}

/// The full host of what was typed; a single label is a subdomain.
fn full_host(typed: &str, domain: &str) -> String {
    let typed = typed.trim().to_lowercase();
    if typed.contains('.') || typed.is_empty() {
        typed
    } else {
        format!("{typed}.{domain}")
    }
}

// ---------- Sending them ----------

fn go(action: Action) -> Submit {
    Submit::Go(Then::Act(action))
}

fn ask(title: String, description: String, label: &str, action: Action) -> Submit {
    Submit::Confirm(Confirm {
        title,
        description,
        action_label: label.to_string(),
        then: Then::Act(action),
        back: None,
    })
}

const NO_METHOD: &str = "Choose at least one way to sign in, or Public";

pub fn submit(f: &Form, store: &Store) -> Checked<Submit> {
    match &f.kind {
        Kind::NewProject => create_project(f),
        Kind::EditProject { project, panel } => save_project(f, project, *panel),
        Kind::Domain(old) => save_domain(f, old.as_deref()),
        Kind::Addresses(old) => {
            let typed = |id| match f.trimmed(id).to_lowercase() {
                t if t.is_empty() => "auto".to_string(),
                t => t,
            };
            let (v4, v6) = (typed("ad_4"), typed("ad_6"));
            if v4 == old.ipv4.text() && v6 == old.ipv6.text() {
                return Ok(Submit::Nothing);
            }
            let changed = |new: String, old: &Address| (new != old.text()).then_some(new);
            Ok(go(Action::SaveAddresses {
                v4: changed(v4, &old.ipv4),
                v6: changed(v6, &old.ipv6),
            }))
        }
        Kind::AddServer => {
            let name = f.trimmed("as_name").to_lowercase();
            if name.is_empty() {
                return Err("Enter a name".to_string());
            }
            Ok(go(Action::ServerToken { name, again: false }))
        }
        Kind::NewUser => {
            let name = f.trimmed("nu_name").to_lowercase();
            if name.is_empty() {
                return Err("Enter a username".to_string());
            }
            Ok(go(Action::CreateUser {
                name,
                note: f.trimmed("nu_note"),
                groups: f.chosen_groups(),
            }))
        }
        Kind::EditUser(u) => {
            let mut changes = Map::new();
            let (note, groups) = (f.trimmed("eu_note"), f.chosen_groups());
            if note != u.note {
                changes.insert("note".into(), json!(note));
            }
            let lost = missing(&u.groups, &groups);
            if !lost.is_empty() || !missing(&groups, &u.groups).is_empty() {
                changes.insert("groups".into(), json!(groups));
            }
            if changes.is_empty() {
                return Ok(Submit::Nothing);
            }
            let action = Action::EditUser {
                name: u.username.clone(),
                changes: versioned(changes, u.version),
            };
            if groups.is_empty() && !lost.is_empty() {
                return Ok(ask(
                    format!("Take all groups from {}?", u.username),
                    format!(
                        "Without a group {} cannot open any protected project; access ends at once.",
                        u.username
                    ),
                    "Take all groups",
                    action,
                ));
            }
            Ok(go(action))
        }
        Kind::IssueCert { user, replace } => {
            let place = typed_path(f.text("ic_place"));
            if place.as_os_str().is_empty() {
                return Err("Enter a folder for the files".to_string());
            }
            Ok(go(Action::IssueCert {
                user: user.clone(),
                replace: *replace,
                days: days(f, "ic_days", 1)?,
                place,
            }))
        }
        Kind::IssueToken { user, replace } => Ok(go(Action::IssueToken {
            user: user.clone(),
            replace: *replace,
            days: days(f, "it_days", 0)?,
        })),
        Kind::SetPassword { user } => {
            let password = f.text("sp_input").to_string();
            if password.chars().count() < 8 {
                return Err("The password must have 8 characters or more".to_string());
            }
            if password != f.text("sp_again") {
                return Err("The two passwords are not the same".to_string());
            }
            Ok(go(Action::SetPassword {
                user: user.clone(),
                password,
            }))
        }
        Kind::NewGroup => {
            let name = f.trimmed("ng_name").to_lowercase();
            if name.is_empty() {
                return Err("Enter a group name".to_string());
            }
            Ok(go(Action::CreateGroup {
                name,
                description: f.trimmed("ng_desc"),
                defaults: [f.is_on("ng_users"), f.is_on("ng_projects")],
            }))
        }
        Kind::EditGroup(name) => Ok(go(Action::EditGroup {
            name: name.clone(),
            description: f.trimmed("eg_desc"),
            defaults: [f.is_on("eg_users"), f.is_on("eg_projects")],
        })),
        Kind::ExportCa => Ok(go(Action::ExportCa {
            path: typed_path(f.text("ca_path")),
        })),
        Kind::SsoSettings(old) => save_sso(f, old, store),
        Kind::LogPolicy(old) => save_log_policy(f, old),
        Kind::InstallPanel { host } => {
            let mut more = Vec::new();
            let group = f.trimmed("mi_group");
            if !group.is_empty() {
                more.extend(["--group".to_string(), group]);
            }
            install(f, "panel", "Web panel", host, more, store)
        }
        Kind::InstallSso { host } => {
            let ttl = format!("{}s", parse_span(f.text("mi_ttl"))?);
            let more = vec!["--ttl".to_string(), ttl];
            install(f, "sso", "SSO portal", host, more, store)
        }
        Kind::InstallTunnel { was, servers } => install_tunnel(f, was, servers),
        Kind::Backup => {
            let passphrase = f.text("bk_pass").to_string();
            if passphrase.is_empty() {
                return Err("Enter a passphrase".to_string());
            }
            if passphrase != f.text("bk_again") {
                return Err("The two passphrases are not the same".to_string());
            }
            Ok(go(Action::Backup {
                path: typed_path(f.text("bk_path")),
                passphrase,
            }))
        }
    }
}

fn days(f: &Form, id: &str, least: i64) -> Checked<u32> {
    let n = f.number(id, "Days", least..=3650)?;
    u32::try_from(n).map_err(|e| e.to_string())
}

/// What is in `a` and not in `b`.
fn missing(a: &[String], b: &[String]) -> Vec<String> {
    a.iter().filter(|x| !b.contains(x)).cloned().collect()
}

fn create_project(f: &Form) -> Checked<Submit> {
    let name = f.trimmed("np_name");
    if name.is_empty() {
        return Err("Enter a name".to_string());
    }
    let upstream = f.trimmed("np_up");
    if upstream.is_empty() {
        return Err("Enter an upstream, such as 127.0.0.1:3000".to_string());
    }
    let server = f.server_picked();
    let public = f.is_public();
    let on = |id| !public && f.is_on(id);
    let (mtls, sso, token) = (on("np_mtls"), on("np_sso"), on("np_tok"));
    if !(public || mtls || sso || token) {
        return Err(NO_METHOD.to_string());
    }
    let groups = if public { vec![] } else { f.chosen_groups() };
    let nobody = !public && groups.is_empty();
    let action = Action::CreateProject(json!({
        "name": name,
        "domains": f.domains(),
        "server": server,
        "upstream": upstream,
        "auth_mode": if public { "public" } else { "protected" },
        "mtls_enabled": mtls,
        "sso_enabled": sso,
        "token_enabled": token,
        "groups": groups,
    }));
    if nobody {
        return Ok(ask(
            format!("Create {name} without a group?"),
            "Nobody can open it until the project has a group.".to_string(),
            "Create without a group",
            action,
        ));
    }
    Ok(go(action))
}

fn save_project(f: &Form, old: &Project, panel: bool) -> Checked<Submit> {
    let mut changes = Map::new();
    let mut lost = Vec::new(); // what stops working
    let mut set = |key: &str, new: Value, old: Value| {
        if new != old {
            changes.insert(key.to_string(), new);
        }
    };
    let (name, domains) = (f.trimmed("ep_name"), f.domains());
    set("name", json!(name), json!(old.name));
    set("domains", json!(domains), json!(old.domains));
    set("server", json!(f.server_picked()), json!(old.server));
    set("upstream", json!(f.trimmed("ep_up")), json!(old.upstream));
    set("note", json!(f.trimmed("ep_note")), json!(old.note));
    for gone in missing(&old.domains, &domains) {
        lost.push(format!("https://{gone} stops working."));
    }
    let public = f.is_public();
    if public && !old.is_public() {
        set("auth_mode", json!("public"), Value::Null);
        lost.push("Anybody on the internet can open it without signing in.".to_string());
        let rules = match old.rules.len() {
            0 => String::new(),
            1 => "path rule, ".to_string(),
            n => format!("{n} path rules, "),
        };
        lost.push(format!(
            "Its {rules}groups and sign-in methods are deleted."
        ));
        if panel {
            lost.push("This is the web panel: anybody could then manage this server.".to_string());
        }
    }
    if !public {
        let now = [f.is_on("ep_mtls"), f.is_on("ep_sso"), f.is_on("ep_tok")];
        if now == [false; 3] {
            return Err(NO_METHOD.to_string());
        }
        set("auth_mode", json!("protected"), json!(old.auth_mode));
        let methods = [
            ("mtls_enabled", old.mtls, "client certificate"),
            ("sso_enabled", old.sso, "SSO"),
            ("token_enabled", old.token, "API token"),
        ];
        for ((key, was, word), on) in methods.into_iter().zip(now) {
            set(key, json!(on), json!(was));
            if was && !on {
                lost.push(format!("Signing in with {word} is refused."));
            }
        }
        let mut rules = PathRule::parse_all(f.text("ep_paths"))?;
        let mut rest = "groups";
        if let Some(i) = rules.iter().position(|r| r.path == "*") {
            if i + 1 != rules.len() || !rules[i].is_open() {
                return Err("* can only be last, as \"* (anyone)\"".to_string());
            }
            rules.pop();
            rest = "anyone";
        }
        let was_rest = if old.rest_is_open() {
            "anyone"
        } else {
            "groups"
        };
        if rest == "anyone" && was_rest != rest {
            lost.push("Anybody can open every path without a rule.".to_string());
        }
        set("rules", json!(rules), json!(old.rules));
        set("rest_access", json!(rest), json!(was_rest));
        let groups = f.chosen_groups();
        let gone = missing(&old.groups, &groups);
        if !gone.is_empty() || !missing(&groups, &old.groups).is_empty() {
            set("groups", json!(groups), Value::Null);
        }
        if rest == "groups" && groups.is_empty() && (old.is_public() || !gone.is_empty()) {
            lost.push("Without a group nobody can open it.".to_string());
        } else if !gone.is_empty() {
            lost.push(format!(
                "Users who come in only through {} are refused.",
                gone.join(", ")
            ));
        }
    }
    if changes.is_empty() {
        return Ok(Submit::Nothing);
    }
    let action = Action::EditProject {
        id: old.id,
        changes: versioned(changes, old.version),
    };
    if lost.is_empty() {
        return Ok(go(action));
    }
    let (title, label) = if public && !old.is_public() {
        (format!("Make {name} public?"), "Make public")
    } else {
        (format!("Save {}?", old.name), "Save")
    };
    Ok(ask(
        title,
        format!("From now on: {}", lost.join(" ")),
        label,
        action,
    ))
}

fn save_domain(f: &Form, old: Option<&Domain>) -> Checked<Submit> {
    let name = old.map_or_else(|| f.trimmed("dm_name").to_lowercase(), |d| d.name.clone());
    if name.is_empty() {
        return Err("Enter a domain, like example.org".to_string());
    }
    let cloudflare = f.is_on("dm_cf");
    let was = old.is_some_and(Domain::is_cloudflare);
    let token = Some(f.trimmed("dm_token")).filter(|t| cloudflare && !t.is_empty());
    if cloudflare && !was && token.is_none() {
        return Err("Enter the API token".to_string());
    }
    let settings = [
        cloudflare && f.is_on("dm_auto"),
        cloudflare && f.is_on("dm_cert"),
    ];
    let same = old.is_some_and(|d| !was || settings == [d.auto_dns, d.certs_at_cloudflare()]);
    if old.is_some() && was == cloudflare && token.is_none() && same {
        return Ok(Submit::Nothing);
    }
    let action = Action::SaveDomain {
        name: name.clone(),
        cloudflare,
        token,
        settings,
        new: old.is_none(),
    };
    if was && !cloudflare {
        return Ok(ask(
            format!("Make the records of {name} yourself?"),
            "Aegis forgets the token and no longer touches the records. Those that are there stay. New addresses, and a new address of this server, then need your hand.".to_string(),
            "Forget the token",
            action,
        ));
    }
    Ok(go(action))
}

/// The port for SSH as the form shows it: on unless somebody turned it off.
fn ssh_port(t: &Tunnel) -> String {
    match (t.enabled, t.ssh.enabled) {
        (false, _) => "2222".to_string(),
        (true, true) => t.ssh.port.to_string(),
        (true, false) => String::new(),
    }
}

fn install_tunnel(f: &Form, was: &Tunnel, servers: &[String]) -> Checked<Submit> {
    let port = f.number("mi_port", "The port", 1..=65535)?;
    let endpoint = f.trimmed("mi_end");
    if endpoint.starts_with('-') || endpoint.contains(char::is_whitespace) {
        return Err("Enter an address or a name, like 203.0.113.5".to_string());
    }
    let mut args: Vec<String> = ["modules", "install", "tunnel", "--port"]
        .map(String::from)
        .to_vec();
    args.push(port.to_string());
    // With another port, an endpoint as it was would keep the former one.
    let moved = port != i64::from(was.port);
    let kept = endpoint == was.endpoint;
    if !endpoint.is_empty() && !(kept && moved) {
        args.extend(["--endpoint".to_string(), endpoint]);
    }
    let ssh = f.trimmed("mi_ssh");
    if ssh != ssh_port(was) {
        if ssh.is_empty() {
            args.push("--ssh=false".to_string());
        } else {
            let port = f.number("mi_ssh", "The SSH port", 1..=65535)?;
            args.extend([
                "--ssh".to_string(),
                "--ssh-port".to_string(),
                port.to_string(),
            ]);
        }
    }
    let then = Then::Module(ModuleCommand {
        title: "Install Tunnel".to_string(),
        args,
    });
    if !was.enabled || servers.is_empty() || (kept && !moved) {
        return Ok(Submit::Go(then));
    }
    Ok(Submit::Confirm(Confirm {
        title: "Move the tunnel?".to_string(),
        description: format!(
            "The servers that have joined still dial {}. If that no longer leads here, the projects on them stop working until each gets a new token: {}.",
            was.endpoint,
            servers.join(", ")
        ),
        action_label: "Move".to_string(),
        then,
        back: None,
    }))
}

fn save_sso(f: &Form, old: &Sso, store: &Store) -> Checked<Submit> {
    let host = full_host(f.text("ss_host"), &store.status.domain);
    if host.is_empty() {
        return Err("Enter a host".to_string());
    }
    let port = f.number("ss_port", "The port", 1..=65535)?;
    let ttl = parse_span(f.text("ss_ttl"))?;
    if host == old.host && port == i64::from(old.portal_port) && ttl == old.session_ttl_sec {
        return Ok(Submit::Nothing);
    }
    let action = Action::SaveSso(json!({
        "host": host, "portal_port": port, "session_ttl_sec": ttl,
    }));
    if host == old.host && port == i64::from(old.portal_port) {
        return Ok(go(action));
    }
    if host == old.host {
        return Ok(ask(
            "Move the SSO portal to another port?".to_string(),
            format!(
                "Nobody can sign in until the portal itself listens on {port}. To move both at once, close this and run: sudo aegis modules install sso --port {port}"
            ),
            "Change the port only",
            action,
        ));
    }
    Ok(ask(
        "Move the SSO portal?".to_string(),
        format!(
            "https://{} stops working at once; the sign-in page is then at https://{host}. That name must point to this server.",
            old.host
        ),
        "Move",
        action,
    ))
}

fn save_log_policy(f: &Form, old: &LogPolicy) -> Checked<Submit> {
    let new = LogPolicy {
        audit_ttl_days: f.number("lp_attl", "Audit days", 0..=3650)?,
        audit_max_mb: f.number("lp_amax", "Audit MB", 1..=10240)?,
        log_ttl_days: f.number("lp_lttl", "Log days", 1..=3650)?,
        log_max_size_mb: f.number("lp_lmax", "MB of each log file", 1..=1024)?,
        log_max_total_mb: f.number("lp_ltot", "MB of all log files", 1..=51200)?,
        caddy_access_logs: f.is_on("lp_acc"),
    };
    if new == *old {
        return Ok(Submit::Nothing);
    }
    let age = |days: i64| if days == 0 { i64::MAX } else { days };
    let shorter = age(new.audit_ttl_days) < age(old.audit_ttl_days)
        || new.audit_max_mb < old.audit_max_mb
        || new.log_ttl_days < old.log_ttl_days
        || new.log_max_total_mb < old.log_max_total_mb;
    let action = Action::SaveLogPolicy(json!({
        "audit_ttl_days": new.audit_ttl_days,
        "audit_max_mb": new.audit_max_mb,
        "log_ttl_days": new.log_ttl_days,
        "log_max_size_mb": new.log_max_size_mb,
        "log_max_total_mb": new.log_max_total_mb,
        "caddy_access_logs": new.caddy_access_logs,
    }));
    if shorter {
        return Ok(ask(
            "Keep less of the logs?".to_string(),
            "What the new limits no longer cover is deleted and cannot be brought back."
                .to_string(),
            "Keep less",
            action,
        ));
    }
    Ok(go(action))
}

fn install(
    f: &Form,
    id: &str,
    name: &str,
    old_host: &str,
    more: Vec<String>,
    store: &Store,
) -> Checked<Submit> {
    let sub = f.trimmed("mi_sub").to_lowercase();
    if sub.is_empty() || sub.starts_with('-') || more.iter().skip(1).any(|v| v.starts_with('-')) {
        return Err("Enter a subdomain and valid settings".to_string());
    }
    let port = f.number("mi_port", "The port", 1..=65535)?;
    let mut args: Vec<String> = ["modules", "install", id, "--subdomain", &sub, "--port"]
        .map(String::from)
        .to_vec();
    args.push(port.to_string());
    args.extend(more);
    let then = Then::Module(ModuleCommand {
        title: format!("Install {name}"),
        args,
    });
    let host = full_host(&sub, &store.status.domain);
    if old_host.is_empty() || old_host == host {
        return Ok(Submit::Go(then));
    }
    Ok(Submit::Confirm(Confirm {
        title: format!("Move the {name}?"),
        description: format!(
            "https://{old_host} stops working; it is then at https://{host}. That name must point to this server."
        ),
        action_label: "Move".to_string(),
        then,
        back: None,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store() -> Store {
        let mut s = Store::default();
        s.status.domain = "example.com".into();
        s
    }

    fn fill(f: &mut Form, id: &str, v: &str) {
        f.inputs.iter_mut().find(|i| i.id == id).unwrap().value = InputState::new(v);
    }

    fn check(f: &mut Form, id: &str, on: bool) {
        f.checks.iter_mut().find(|c| c.id == id).unwrap().on = on;
    }

    fn sent(s: Submit) -> (Value, Option<String>) {
        let (then, text) = match s {
            Submit::Go(t) => (t, None),
            Submit::Confirm(c) => (c.then, Some(c.description)),
            Submit::Nothing => return (Value::Null, None),
        };
        let v = match then {
            Then::Act(
                Action::CreateProject(v)
                | Action::EditProject { changes: v, .. }
                | Action::EditUser { changes: v, .. }
                | Action::SaveSso(v)
                | Action::SaveLogPolicy(v),
            ) => v,
            Then::Module(c) => json!(c.args),
            _ => json!("other"),
        };
        (v, text)
    }

    #[test]
    fn path_rules_are_read_as_they_are_written() {
        let text = "/healthz (anyone); /admin/* ops,sudo; /old (nobody)";
        let rules = PathRule::parse_all(text).unwrap();
        let p = Project {
            rules: rules.clone(),
            ..Project::default()
        };
        assert_eq!(p.rules_text(), text);
        assert!(rules[0].is_open() && !rules[2].is_open() && rules[2].groups.is_empty());
        assert!(PathRule::parse_all("/admin/*").is_err());
        assert!(PathRule::parse_all(" ; ").unwrap().is_empty());
    }

    #[test]
    fn new_project_completes_its_domain_and_warns_without_groups() {
        let s = store();
        let mut f = new_project(&s);
        assert!(submit(&f, &s).is_err());
        fill(&mut f, "np_name", "My Cool App!");
        fill(&mut f, "np_up", "127.0.0.1:3000");
        let (v, warning) = sent(submit(&f, &s).unwrap());
        assert_eq!(v["domains"], json!([]));
        assert_eq!(v["server"], "");
        assert!(warning.unwrap().contains("Nobody can open"));
        f.groups = Some(vec!["ops".into()]);
        fill(&mut f, "np_domains", "Cool");
        let (v, warning) = sent(submit(&f, &s).unwrap());
        assert_eq!(
            (v["domains"][0].as_str(), warning),
            (Some("cool.example.com"), None)
        );
        check(&mut f, "np_sso", false);
        assert!(submit(&f, &s).is_err());
        check(&mut f, "np_pub", true);
        let (v, _) = sent(submit(&f, &s).unwrap());
        assert_eq!(
            (&v["auth_mode"], &v["groups"]),
            (&json!("public"), &json!([]))
        );
    }

    fn two_domains() -> Store {
        let mut s = store();
        let d = |name: &str, primary, dns: &str| Domain {
            name: name.into(),
            primary,
            dns: dns.into(),
            cloudflare: None,
            hosts: vec![],
            ..Domain::default()
        };
        s.domains = Some(crate::model::DomainList {
            domains: vec![
                d("example.com", true, "manual"),
                d("example.org", false, "cloudflare"),
            ],
            ..Default::default()
        });
        s.servers.servers.push(crate::model::Server {
            name: "home".into(),
            state: "connected".into(),
            ..Default::default()
        });
        s
    }

    #[test]
    fn any_number_of_domains_and_another_server() {
        let s = two_domains();
        let p = Project {
            name: "App".into(),
            domains: vec!["app.example.com".into(), "example.org".into()],
            upstream: "127.0.0.1:3000".into(),
            auth_mode: "protected".into(),
            sso: true,
            groups: vec!["ops".into()],
            version: 2,
            ..Project::default()
        };
        let mut f = edit_project(p, &s);
        assert!(matches!(submit(&f, &s), Ok(Submit::Nothing)));
        // The order means nothing.
        fill(&mut f, "ep_domains", "example.org app.example.com");
        assert!(matches!(submit(&f, &s), Ok(Submit::Nothing)));

        fill(
            &mut f,
            "ep_domains",
            "New.example.org., app,app.example.com",
        );
        f.pickers[0].next();
        assert_eq!(f.input_title(1), "Address on home");
        let hint = f.live_hint();
        assert!(
            hint.contains("Served at app.example.com, new.example.org"),
            "{hint}"
        );
        assert!(hint.contains("example.com, example.org"), "{hint}");
        let (v, text) = sent(submit(&f, &s).unwrap());
        assert_eq!(
            v,
            json!({"version": 2, "server": "home", "domains": ["app.example.com", "new.example.org"]})
        );
        let text = text.unwrap();
        assert!(text.contains("https://example.org stops"), "{text}");
        assert!(!text.contains("app.example.com stops"), "{text}");

        // None at all is fine too.
        fill(&mut f, "ep_domains", " , ");
        assert!(f.live_hint().contains("No domains"));
        let (v, _) = sent(submit(&f, &s).unwrap());
        assert_eq!(v["domains"], json!([]));
    }

    #[test]
    fn domains_and_their_tokens() {
        let s = two_domains();
        let action = |f: &Form| match submit(f, &s) {
            Ok(Submit::Go(Then::Act(a))) => a,
            _ => panic!("not sent"),
        };
        let mut f = domain(None, &s);
        assert!(submit(&f, &s).is_err());
        fill(&mut f, "dm_name", "New.example");
        let save = |cloudflare, token: Option<&str>, name: &str| Action::SaveDomain {
            name: name.into(),
            cloudflare,
            token: token.map(String::from),
            settings: [cloudflare, false],
            new: true,
        };
        assert!(action(&f) == save(false, None, "new.example"));
        check(&mut f, "dm_cf", true);
        assert!(submit(&f, &s).err().unwrap().contains("token"));
        fill(&mut f, "dm_token", " secret ");
        assert!(action(&f) == save(true, Some("secret"), "new.example"));

        // One that is at Cloudflare: an empty token is the present one.
        let org = &s.domains.as_ref().unwrap().domains[1];
        let mut f = domain(Some(org), &s);
        assert!(matches!(submit(&f, &s), Ok(Submit::Nothing)));
        check(&mut f, "dm_cert", true);
        assert!(matches!(
            action(&f),
            Action::SaveDomain {
                settings: [false, true],
                token: None,
                ..
            }
        ));
        check(&mut f, "dm_cf", false);
        let (_, text) = sent(submit(&f, &s).unwrap());
        assert!(text.unwrap().contains("forgets the token"));
    }

    #[test]
    fn the_tunnel() {
        let mut s = two_domains();
        let args = |f: &Form, s: &Store| sent(submit(f, s).unwrap());
        let mut f = install_module("tunnel", None, &s).unwrap();
        fill(&mut f, "mi_ssh", "");
        assert!(args(&f, &s).0.to_string().contains("--ssh=false"));
        fill(&mut f, "mi_ssh", "2222");
        assert_eq!(
            args(&f, &s),
            (
                json!(["modules", "install", "tunnel", "--port", "51821"]),
                None
            )
        );
        s.servers.tunnel = Tunnel {
            enabled: true,
            port: 51821,
            endpoint: "203.0.113.5:51821".into(),
            ..Tunnel::default()
        };
        let mut f = install_module("tunnel", None, &s).unwrap();
        assert!(args(&f, &s).1.is_none()); // the same again
        fill(&mut f, "mi_ssh", "2200");
        let (v, _) = args(&f, &s);
        assert!(v.to_string().ends_with(r#""--ssh","--ssh-port","2200"]"#));
        fill(&mut f, "mi_ssh", "");
        fill(&mut f, "mi_port", "443");
        let (v, text) = args(&f, &s);
        assert_eq!(v, json!(["modules", "install", "tunnel", "--port", "443"]));
        assert!(text.unwrap().contains("home"));
        fill(&mut f, "mi_end", "--yes");
        assert!(submit(&f, &s).is_err());
    }

    #[test]
    fn edit_sends_only_what_changed_and_says_what_stops() {
        let s = store();
        let p = Project {
            name: "Grafana".into(),
            id: 4,
            domains: vec!["grafana.example.com".into()],
            upstream: "127.0.0.1:3000".into(),
            auth_mode: "protected".into(),
            mtls: true,
            sso: true,
            groups: vec!["dev".into(), "ops".into()],
            version: 7,
            ..Project::default()
        };
        let mut f = edit_project(p.clone(), &s);
        assert!(matches!(submit(&f, &s), Ok(Submit::Nothing)));
        fill(&mut f, "ep_note", "hi");
        assert_eq!(
            sent(submit(&f, &s).unwrap()),
            (json!({"note": "hi", "version": 7}), None)
        );
        check(&mut f, "ep_mtls", false);
        f.groups = Some(vec!["ops".into()]);
        fill(&mut f, "ep_domains", "g");
        let (v, text) = sent(submit(&f, &s).unwrap());
        assert_eq!(
            v,
            json!({"note": "hi", "version": 7, "domains": ["g.example.com"], "mtls_enabled": false, "groups": ["ops"]})
        );
        let text = text.unwrap();
        for part in [
            "https://grafana.example.com stops",
            "client certificate",
            "only through dev",
        ] {
            assert!(text.contains(part), "{text}");
        }
        let mut s = s;
        s.status.panel_project_id = p.id;
        let mut f = edit_project(p, &s);
        check(&mut f, "ep_pub", true);
        let (v, text) = sent(submit(&f, &s).unwrap());
        assert_eq!(v, json!({"auth_mode": "public", "version": 7}));
        let text = text.unwrap();
        assert!(text.contains("anybody could then manage"));
        assert!(text.contains("sign-in methods are deleted"));
    }

    #[test]
    fn passwords_are_asked_twice() {
        let s = store();
        let mut f = set_password(&User::default());
        fill(&mut f, "sp_input", "correct horse");
        assert!(submit(&f, &s).err().unwrap().contains("not the same"));
        fill(&mut f, "sp_again", "correct horse");
        assert!(matches!(submit(&f, &s), Ok(Submit::Go(_))));
        fill(&mut f, "sp_input", "short");
        assert!(submit(&f, &s).err().unwrap().contains("8 characters"));
    }

    #[test]
    fn session_lengths() {
        assert_eq!(parse_span("7d"), Ok(604_800));
        assert_eq!(parse_span(" 168h "), Ok(604_800));
        assert_eq!(span(604_800), "168h");
        assert_eq!(span(5400), "90m");
        for wrong in [
            "",
            "h",
            "12",
            "1m",
            "91d",
            "1.5h",
            "é",
            "12é",
            "9223372036854775807d",
        ] {
            assert!(parse_span(wrong).is_err(), "{wrong}");
        }
    }

    #[test]
    fn less_logs_need_a_yes() {
        let s = store();
        let p = LogPolicy {
            audit_max_mb: 50,
            log_ttl_days: 30,
            log_max_size_mb: 25,
            log_max_total_mb: 200,
            ..LogPolicy::default()
        };
        let mut f = log_policy(&p);
        fill(&mut f, "lp_ltot", "300");
        assert!(matches!(submit(&f, &s), Ok(Submit::Go(_))));
        fill(&mut f, "lp_attl", "90"); // 0 had no end
        assert!(matches!(submit(&f, &s), Ok(Submit::Confirm(_))));
        fill(&mut f, "lp_attl", "x");
        assert!(submit(&f, &s).is_err());
    }

    #[test]
    fn module_commands() {
        let mut s = store();
        s.status.sso.session_ttl_sec = 604_800;
        let f = install_module("panel", None, &s).unwrap();
        assert_eq!(
            sent(submit(&f, &s).unwrap()).0,
            json!([
                "modules",
                "install",
                "panel",
                "--subdomain",
                "aegis",
                "--port",
                "3100",
                "--group",
                "sudo"
            ])
        );
        let m = Module {
            id: "sso".into(),
            state: "stopped".into(),
            host: "login.example.com".into(),
            port: 3300,
            ..Module::default()
        };
        let mut f = install_module("sso", Some(&m), &s).unwrap();
        let (v, text) = sent(submit(&f, &s).unwrap());
        assert_eq!(
            v,
            json!([
                "modules",
                "install",
                "sso",
                "--subdomain",
                "login",
                "--port",
                "3300",
                "--ttl",
                "604800s"
            ])
        );
        assert!(text.is_none());
        fill(&mut f, "mi_sub", "auth");
        assert!(
            sent(submit(&f, &s).unwrap())
                .1
                .unwrap()
                .contains("login.example.com stops")
        );
        fill(&mut f, "mi_sub", "--yes");
        assert!(submit(&f, &s).is_err());
        assert!(install_module("other", None, &s).is_none());
    }
}
