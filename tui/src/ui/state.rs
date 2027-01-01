//! What the app knows and how every message changes it. Nothing here waits:
//! work goes to the outbox and comes back through `apply`.

use std::{path::PathBuf, time::Duration};

use ratcn::{
    ButtonVariant, InputState, TableCursor, Toast, ToasterState,
    runtime::{FocusState, ModalState},
};
use serde_json::json;

use crate::{
    api::{Action, ApiError, CaRotation, JoinCommand, Kind, Outcome, Select, Shown},
    config,
    model::{Domain, Group, HostState, Module, Project, Server, Store, User, under},
    time,
    worker::{Job, Update},
};

use super::{
    forms::{self, Form, Submit},
    nav::NavDir,
    theme::{Screen, ThemeChoice},
};

pub const MODAL_ID: &str = "active_modal";

const REFRESH_EVERY: Duration = Duration::from_secs(10);
const RETRY_EVERY: Duration = Duration::from_secs(4);
const MODULES_EVERY: Duration = Duration::from_secs(30);
/// A portal that was just started is about to take over.
const MODULES_WAITING: Duration = Duration::from_secs(5);

/// The DNS is asked about every name in use, so not too often.
const DOMAINS_EVERY: Duration = Duration::from_secs(300);
const DOMAINS_SHOWN: Duration = Duration::from_secs(30);
const SERVERS_SHOWN: Duration = Duration::from_secs(2);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LogTab {
    Audit,
    Events,
}

/// What a confirmation is for.
#[derive(Clone, PartialEq)]
pub enum Then {
    Act(Action),
    Module(ModuleCommand),
    Quit,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModuleCommand {
    pub title: String,
    pub args: Vec<String>,
}

#[derive(Clone)]
pub struct ChoiceButton {
    pub id: &'static str,
    pub label: &'static str,
    pub variant: ButtonVariant,
    pub msg: Msg,
}

#[derive(Clone)]
pub struct Confirm {
    pub title: String,
    pub description: String,
    pub action_label: String,
    pub then: Then,
    /// The form to go back to.
    pub back: Option<Box<Form>>,
}

#[derive(Clone)]
pub enum ActiveModal {
    Form(Box<Form>),
    Shown(Shown),
    Choice {
        title: String,
        body: String,
        buttons: Vec<ChoiceButton>,
    },
    Confirm(Confirm),
    /// The output of the module command that runs or ran last.
    Progress,
}

pub struct ModuleRun {
    pub title: String,
    pub lines: Vec<String>,
    pub result: Option<Result<(), String>>,
}

impl ModuleRun {
    pub fn is_running(&self) -> bool {
        self.result.is_none()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum MouseDrag {
    #[default]
    None,
    /// Primary press started on a focusable control (gesture active in `ratcn`).
    Interactive,
    /// Primary press started on empty/non-interactive/disabled space (swallowed; never sent to `ratcn`).
    Ignored,
}

#[derive(Clone)]
pub enum Msg {
    FocusChanged(FocusState),
    SelectScreen(Screen),
    Refresh,
    CycleTheme,
    Quit,
    /// Ctrl-C: the second one always quits.
    ForceQuit,

    // Table cursor & selection (cursor alone NEVER changes selection!)
    ProjectCursor(TableCursor<u64>),
    ProjectSelect(u64),
    UserCursor(TableCursor<u64>),
    UserSelect(u64),
    GroupCursor(TableCursor<String>),
    GroupSelect(String),
    LogCursor(TableCursor<u64>),
    LogInspect(u64),
    SwitchLogTab(LogTab),
    LoadOlderAudit,
    ExtSiteCursor(TableCursor<String>),
    ModuleCursor(TableCursor<String>),
    ModuleSelect(String),
    DomainCursor(TableCursor<String>),
    DomainSelect(String),
    HostCursor(TableCursor<String>),
    HostInspect(String),
    ServerCursor(TableCursor<String>),
    ServerSelect(String),

    // Overview
    SsoButton,
    PanelButton,
    CaRotate,
    CaEmergency,
    CaExport,

    // Projects
    NewProject,
    EditProject,
    ToggleProject,
    ProjectEnv,
    DeleteProject,

    // Domains and servers
    AddDomain,
    EditDomain,
    EditAddresses,
    RemoveDomain,
    CheckDomains,
    AddServer,
    InstallTunnel,
    ServerToken,
    ServerSsh,
    RemoveServer,
    JoinCopy,
    JoinClose,

    // Users
    NewUser,
    EditUser,
    ToggleUser,
    Certificate,
    IssueCertificate,
    RevokeCertificate,
    Token,
    IssueToken,
    RevokeToken,
    Password,
    SetPassword,
    RemovePassword,
    SignOut,
    DeleteUser,

    // Groups
    NewGroup,
    EditGroup,
    DeleteGroup,

    // Logs
    LogPolicy,
    PruneLogs,

    // Modules
    InstallModule,
    UpdateModule,
    RemoveModule,
    ShowProgress,
    Backup,

    // Dialogs
    ModalClose,
    ModalSubmit,
    ModalAdvanceField,
    CopyShown,
    Act(Action),
    SsoOff,
    FormInput(usize, InputState),
    FormCheck(usize, bool),
    FormGroup(String, bool),
    FormNextGroups,
    FormPick(usize),
}

pub struct AppState {
    pub store: Store,
    /// The daemon has answered at least once.
    pub loaded: bool,
    /// Why the last fetch failed.
    pub fault: Option<ApiError>,
    pub modules: Vec<Module>,
    pub modules_error: Option<String>,
    pub modules_loading: bool,
    pub module_run: Option<ModuleRun>,

    /// A change is under way.
    pub busy: bool,
    /// The change was started from the dialog that is open.
    busy_dialog: bool,
    refreshing: bool,
    /// Something changed after the fetch under way began.
    fetch_is_old: bool,
    /// Drop the older audit pages with the next fetch.
    forget_audit: bool,
    /// Show that a fetch is under way: somebody asked for it.
    pub asked_refresh: bool,
    pub loading_older: bool,
    pub domains_loading: bool,
    /// Somebody asked for the DNS to be looked at again.
    pub check_domains: bool,
    pub domains_error: Option<String>,
    /// Something changed after the look under way began.
    domains_old: bool,
    servers_loading: bool,
    next_refresh: Duration,
    next_modules: Duration,
    next_domains: Duration,
    next_servers: Duration,
    select_next: Option<Select>,
    pub outbox: Vec<Job>,

    config_dir: PathBuf,
    pub screen: Screen,
    pub theme_choice: ThemeChoice,
    pub focus: FocusState,
    pub modals: ModalState,
    pub modal: Option<ActiveModal>,
    pub toasts: ToasterState<'static>,
    pub pending_clipboard: Option<String>,
    pub should_quit: bool,
    quit_asked: bool,
    pub mouse_drag: MouseDrag,

    pub proj_cursor: Option<TableCursor<u64>>,
    pub proj_selected: Option<u64>,
    pub user_cursor: Option<TableCursor<u64>>,
    pub user_selected: Option<u64>,
    pub group_cursor: Option<TableCursor<String>>,
    pub group_selected: Option<String>,
    pub log_tab: LogTab,
    pub log_cursor: Option<TableCursor<u64>>,
    pub ext_cursor: Option<TableCursor<String>>,
    pub mod_cursor: Option<TableCursor<String>>,
    pub mod_selected: Option<String>,
    /// Domains by name; empty stands for the names under none of them.
    pub dom_cursor: Option<TableCursor<String>>,
    pub dom_selected: Option<String>,
    pub host_cursor: Option<TableCursor<String>>,
    /// Servers by name; empty is this machine.
    pub srv_cursor: Option<TableCursor<String>>,
    pub srv_selected: Option<String>,
    /// Shown instead of everything else, until it is closed.
    pub join: Option<JoinCommand>,
}

/// Keeps cursor and selection on rows that still exist.
fn keep_on_rows<K: Clone + PartialEq>(
    cursor: &mut Option<TableCursor<K>>,
    selected: Option<&mut Option<K>>,
    rows: &[K],
) {
    let first = rows.first().cloned();
    let mut fallback = first.clone();
    if let Some(sel) = selected {
        if !sel.as_ref().is_some_and(|s| rows.contains(s)) {
            *sel = first;
        }
        fallback.clone_from(sel);
    }
    let on_row = match cursor {
        Some(TableCursor::Row(id)) => rows.contains(id),
        Some(TableCursor::Header) => !rows.is_empty(),
        None => false,
    };
    if !on_row {
        *cursor = fallback.map(TableCursor::Row);
    }
}

fn at_edge<K: PartialEq>(cursor: Option<&TableCursor<K>>, rows: &[K], dir: NavDir) -> bool {
    match (dir, cursor) {
        (NavDir::Up, None | Some(TableCursor::Header)) => true,
        (NavDir::Up, Some(TableCursor::Row(id))) => rows.first() == Some(id) || !rows.contains(id),
        (NavDir::Down, Some(TableCursor::Row(id))) => rows.last() == Some(id) || rows.is_empty(),
        (NavDir::Down, _) => rows.is_empty(),
        _ => false,
    }
}

fn names(list: &[&str]) -> String {
    const MOST: usize = 6;
    let mut s = list[..list.len().min(MOST)].join(", ");
    if list.len() > MOST {
        s.push_str(&format!(" and {} more", list.len() - MOST));
    }
    s
}

impl AppState {
    pub fn new(theme_choice: ThemeChoice, config_dir: PathBuf) -> Self {
        Self {
            store: Store::default(),
            loaded: false,
            fault: None,
            modules: Vec::new(),
            modules_error: None,
            modules_loading: false,
            module_run: None,
            busy: false,
            busy_dialog: false,
            refreshing: false,
            fetch_is_old: false,
            forget_audit: false,
            asked_refresh: false,
            loading_older: false,
            domains_loading: false,
            check_domains: false,
            domains_error: None,
            domains_old: false,
            servers_loading: false,
            next_refresh: Duration::ZERO,
            next_modules: Duration::ZERO,
            next_domains: Duration::ZERO,
            next_servers: Duration::ZERO,
            select_next: None,
            outbox: Vec::new(),
            config_dir,
            screen: Screen::Overview,
            theme_choice,
            focus: FocusState::intent([Screen::Overview.tab_id()]),
            modals: ModalState::default(),
            modal: None,
            toasts: ToasterState::default(),
            pending_clipboard: None,
            should_quit: false,
            quit_asked: false,
            mouse_drag: MouseDrag::None,
            proj_cursor: None,
            proj_selected: None,
            user_cursor: None,
            user_selected: None,
            group_cursor: None,
            group_selected: None,
            log_tab: LogTab::Audit,
            log_cursor: None,
            ext_cursor: None,
            mod_cursor: None,
            mod_selected: None,
            dom_cursor: None,
            dom_selected: None,
            host_cursor: None,
            srv_cursor: Some(TableCursor::Row(String::new())),
            srv_selected: Some(String::new()),
            join: None,
        }
    }

    // ---------- Work in the background ----------

    pub fn is_waiting(&self) -> bool {
        self.busy
            || self.refreshing
            || self.modules_loading
            || self.loading_older
            || self.domains_loading
            || self.servers_loading
            || self.module_run.as_ref().is_some_and(ModuleRun::is_running)
    }

    /// Starts what is due.
    pub fn tick(&mut self, now: Duration) {
        self.tick_domains_and_servers(now);
        if !self.refreshing && !self.busy && now >= self.next_refresh {
            self.refreshing = true;
            self.outbox.push(Job::Refresh);
        }
        let wanted = self.screen == Screen::Modules || self.next_modules.is_zero();
        if wanted
            && !self.modules_loading
            && self.loaded
            && self.fault.is_none()
            && now >= self.next_modules
            && !self.module_run.as_ref().is_some_and(ModuleRun::is_running)
        {
            self.modules_loading = true;
            self.outbox.push(Job::Modules);
        }
    }

    /// The rest of `tick`: what only some screens need all the time.
    fn tick_domains_and_servers(&mut self, now: Duration) {
        if !self.loaded || self.fault.is_some() {
            return;
        }
        if !self.domains_loading && (now >= self.next_domains || self.check_domains) {
            self.domains_loading = true;
            self.outbox.push(Job::Domains {
                check: std::mem::take(&mut self.check_domains),
            });
        }
        let shown = self.screen == Screen::Servers;
        if shown && !self.servers_loading && now >= self.next_servers {
            self.servers_loading = true;
            self.outbox.push(Job::Servers);
        }
    }

    fn refresh_soon(&mut self) {
        self.next_refresh = Duration::ZERO;
        self.fetch_is_old = self.refreshing;
    }

    pub fn apply(&mut self, update: Update, now: Duration) {
        match update {
            Update::Store(Ok(new)) => {
                self.refreshing = false;
                self.fault = None;
                if std::mem::take(&mut self.fetch_is_old) && self.loaded {
                    return; // tick() fetches again at once
                }
                self.next_refresh = now + REFRESH_EVERY;
                self.asked_refresh = false;
                self.take_store(*new);
            }
            Update::Store(Err(e)) => {
                self.refreshing = false;
                self.fetch_is_old = false;
                self.asked_refresh = false;
                self.next_refresh = now + RETRY_EVERY;
                self.fault = Some(e);
            }
            Update::Modules(result) => {
                self.modules_loading = false;
                let waiting = self.store.status.sso.state == "waiting";
                self.next_modules = now
                    + if waiting {
                        MODULES_WAITING
                    } else {
                        MODULES_EVERY
                    };
                match result {
                    Ok(list) => {
                        self.modules = list;
                        self.modules_error = None;
                    }
                    Err(e) => self.modules_error = Some(e),
                }
                let rows: Vec<String> = self.modules.iter().map(|m| m.id.clone()).collect();
                keep_on_rows(&mut self.mod_cursor, Some(&mut self.mod_selected), &rows);
            }
            Update::Domains(result) => {
                self.domains_loading = false;
                let shown = self.screen == Screen::Domains;
                self.next_domains = now
                    + if shown || result.is_err() {
                        DOMAINS_SHOWN
                    } else {
                        DOMAINS_EVERY
                    };
                if std::mem::take(&mut self.domains_old) {
                    self.next_domains = Duration::ZERO;
                }
                match result {
                    Ok(list) => {
                        self.store.domains = Some(list);
                        self.domains_error = None;
                        self.keep_domain_rows();
                    }
                    Err(e) => self.domains_error = Some(e.detail),
                }
            }
            Update::Servers(result) => {
                self.servers_loading = false;
                self.next_servers = now + SERVERS_SHOWN;
                // What is wrong shows with the next fetch of everything.
                if let Ok(list) = result {
                    self.store.servers = list;
                    self.keep_server_rows();
                }
            }
            Update::OlderAudit(result) => {
                self.loading_older = false;
                match result {
                    Ok((entries, more)) => {
                        let last = self.store.audit.last().map_or(u64::MAX, |a| a.id);
                        self.store
                            .audit
                            .extend(entries.into_iter().filter(|a| a.id < last));
                        self.store.audit_more = more;
                    }
                    Err(e) => self.toasts.push(Toast::error(e.detail), now),
                }
            }
            Update::Acted(result) => {
                self.busy = false;
                self.refresh_soon();
                match result {
                    Ok(outcome) => self.acted(outcome, now),
                    Err(e) => self.act_failed(e, now),
                }
            }
            Update::ModuleLine(line) => {
                if let Some(run) = &mut self.module_run {
                    run.lines.push(line);
                }
            }
            Update::ModuleDone(result) => {
                let shown = matches!(self.modal, Some(ActiveModal::Progress));
                if let Some(run) = &mut self.module_run {
                    if !shown {
                        self.toasts.push(
                            match &result {
                                Ok(()) => Toast::success(format!("{}: done", run.title)),
                                Err(e) => Toast::error(format!("{}: {e}", run.title)),
                            },
                            now,
                        );
                    }
                    // The reason is shown below the lines.
                    let is_error = |l: &String| l.to_ascii_lowercase().starts_with("error:");
                    if let (Err(_), Some(i)) = (&result, run.lines.iter().rposition(is_error)) {
                        run.lines.truncate(i);
                    }
                    run.result = Some(result);
                }
                if shown {
                    self.focus = FocusState::intent([MODAL_ID, "done"]);
                }
                self.next_modules = Duration::ZERO;
                self.refresh_soon();
            }
        }
    }

    pub fn take_store(&mut self, mut new: Store) {
        if !std::mem::take(&mut self.forget_audit) {
            new.keep_older_audit(&self.store);
        }
        new.domains = self.store.domains.take();
        // A new domain may lead nowhere yet.
        let hosts = |s: &Store| -> Vec<(bool, Vec<String>)> {
            s.projects
                .iter()
                .map(|p| (p.enabled, p.domains.clone()))
                .collect()
        };
        if self.loaded
            && (hosts(&self.store) != hosts(&new)
                || self.store.status.sso.host != new.status.sso.host)
        {
            self.next_domains = Duration::ZERO;
        }
        if self.store.servers.tunnel.enabled != new.servers.tunnel.enabled {
            self.next_modules = Duration::ZERO;
        }
        let (old, now) = (&self.store.status, &new.status);
        if (
            &old.sso.state,
            &old.panel_domain,
            old.panel_project_id,
            old.panel_enabled,
        ) != (
            &now.sso.state,
            &now.panel_domain,
            now.panel_project_id,
            now.panel_enabled,
        ) {
            self.next_modules = Duration::ZERO;
        }
        self.store = new;
        self.loaded = true;
        let s = &self.store;
        match self.select_next.take() {
            Some(Select::Project(id)) => {
                if let Some(p) = s.projects.iter().find(|p| p.id == id) {
                    self.proj_selected = Some(p.id);
                    self.proj_cursor = Some(TableCursor::Row(p.id));
                }
            }
            Some(Select::User(name)) => {
                if let Some(u) = s.users.iter().find(|u| u.username == name) {
                    self.user_selected = Some(u.id);
                    self.user_cursor = Some(TableCursor::Row(u.id));
                }
            }
            Some(Select::Group(name)) => {
                self.group_selected = Some(name.clone());
                self.group_cursor = Some(TableCursor::Row(name));
            }
            Some(Select::Domain(name)) => {
                self.dom_selected = Some(name.clone());
                self.dom_cursor = Some(TableCursor::Row(name.clone()));
                self.select_next = Some(Select::Domain(name)); // comes with its own fetch
            }
            Some(Select::Server(name)) => {
                self.srv_selected = Some(name.clone());
                self.srv_cursor = Some(TableCursor::Row(name));
            }
            None => {}
        }
        self.keep_server_rows();
        let rows = self.project_rows();
        keep_on_rows(&mut self.proj_cursor, Some(&mut self.proj_selected), &rows);
        let rows = self.user_rows();
        keep_on_rows(&mut self.user_cursor, Some(&mut self.user_selected), &rows);
        let rows = self.group_rows();
        keep_on_rows(
            &mut self.group_cursor,
            Some(&mut self.group_selected),
            &rows,
        );
        let rows = self.log_rows();
        keep_on_rows(&mut self.log_cursor, None, &rows);
        let rows = self.ext_rows();
        keep_on_rows(&mut self.ext_cursor, None, &rows);
    }

    /// A dialog that was opened while the change was under way.
    fn other_dialog(&self) -> bool {
        self.modal.is_some() && !self.busy_dialog
    }

    fn keep_domain_rows(&mut self) {
        let rows = self.domain_rows();
        if let Some(Select::Domain(name)) = &self.select_next
            && rows.contains(name)
        {
            self.dom_selected = Some(name.clone());
            self.dom_cursor = Some(TableCursor::Row(name.clone()));
            self.select_next = None;
        }
        keep_on_rows(&mut self.dom_cursor, Some(&mut self.dom_selected), &rows);
        let rows = self.host_rows();
        keep_on_rows(&mut self.host_cursor, None, &rows);
    }

    fn keep_server_rows(&mut self) {
        let rows = self.server_rows();
        keep_on_rows(&mut self.srv_cursor, Some(&mut self.srv_selected), &rows);
    }

    fn acted(&mut self, o: Outcome, now: Duration) {
        let other = self.other_dialog();
        if !other {
            self.close_modal();
        }
        self.forget_audit = true;
        if self.screen == Screen::Domains {
            self.next_domains = Duration::ZERO;
            self.domains_old = self.domains_loading;
        }
        self.select_next = o.select;
        self.next_servers = Duration::ZERO;
        if let Some(join) = o.join {
            self.screen = Screen::Servers;
            self.join = Some(join);
            self.focus = FocusState::intent(["join_copy"]);
        }
        if let Some(text) = o.copy {
            self.pending_clipboard = Some(text);
        }
        if o.caddy_waits {
            self.toasts.push(
                Toast::warning(
                    "Saved, but Caddy has not taken it yet, so the sites do not follow. Aegis keeps trying; see Overview",
                )
                .duration(Duration::from_secs(8)),
                now,
            );
        } else if !o.toast.is_empty() {
            let toast = if o.warn {
                Toast::warning(o.toast)
            } else {
                Toast::success(o.toast)
            };
            self.toasts.push(toast, now);
        }
        // Secrets that are shown only once always come from a dialog.
        if let Some(shown) = o.shown.filter(|_| !other) {
            self.open_modal(ActiveModal::Shown(shown));
        }
    }

    fn act_failed(&mut self, e: ApiError, now: Duration) {
        if self.other_dialog() {
            self.toasts.push(
                Toast::error(e.detail).duration(Duration::from_secs(10)),
                now,
            );
            return;
        }
        let form = match self.modal.take() {
            Some(ActiveModal::Form(f)) => Some(f),
            Some(ActiveModal::Confirm(c)) => c.back,
            _ => None,
        };
        self.modals.close(&mut self.focus);
        // A form for a state that is gone could never be saved.
        match form.filter(|_| e.kind != Kind::Changed) {
            Some(mut f) => {
                f.error = Some(e.detail);
                self.open_modal(ActiveModal::Form(f));
                self.focus = FocusState::intent([MODAL_ID, "save"]);
            }
            None => self.open_modal(ActiveModal::Shown(Shown {
                title: "That did not work".to_string(),
                body: e.detail,
                copy: None,
            })),
        }
    }

    fn start(&mut self, action: Action, now: Duration) {
        if self.busy {
            self.toasts.push(
                Toast::info("The last change is still under way").duration(Duration::from_secs(2)),
                now,
            );
            return;
        }
        self.busy = true;
        self.busy_dialog = self.modal.is_some();
        self.outbox.push(Job::Act(action));
    }

    fn start_module(&mut self, cmd: ModuleCommand) {
        self.close_modal();
        self.module_run = Some(ModuleRun {
            title: cmd.title,
            lines: Vec::new(),
            result: None,
        });
        self.outbox.push(Job::RunModule(cmd.args));
        self.open_modal(ActiveModal::Progress);
    }

    // ---------- Focus and tables ----------

    /// Whether Left/Right moves the caret of a focused input. At its edge the
    /// arrow leaves the input, for the one beside it.
    pub fn caret_can_move(&self, dir: NavDir) -> bool {
        let (Some(ActiveModal::Form(f)), [_, id]) = (&self.modal, self.focus.path()) else {
            return false;
        };
        f.inputs
            .iter()
            .find(|i| i.id == id.as_str())
            .is_some_and(|i| match dir {
                NavDir::Left => i.value.cursor() > 0,
                NavDir::Right => i.value.cursor() < i.value.value().chars().count(),
                _ => false,
            })
    }

    fn project_rows(&self) -> Vec<u64> {
        self.store.projects.iter().map(|p| p.id).collect()
    }
    fn user_rows(&self) -> Vec<u64> {
        self.store.users.iter().map(|u| u.id).collect()
    }
    fn group_rows(&self) -> Vec<String> {
        self.store.groups.iter().map(|g| g.name.clone()).collect()
    }
    fn log_rows(&self) -> Vec<u64> {
        match self.log_tab {
            LogTab::Audit => self.store.audit.iter().map(|a| a.id).collect(),
            LogTab::Events => self.store.events.iter().map(|e| e.id).collect(),
        }
    }
    pub fn domain_rows(&self) -> Vec<String> {
        let Some(l) = &self.store.domains else {
            return Vec::new();
        };
        let mut rows: Vec<String> = l.domains.iter().map(|d| d.name.clone()).collect();
        if !l.other_hosts.is_empty() {
            rows.push(String::new());
        }
        rows
    }
    /// The names under the selected domain, those with a problem first.
    pub fn shown_hosts(&self) -> Vec<&HostState> {
        let (Some(l), Some(name)) = (&self.store.domains, &self.dom_selected) else {
            return Vec::new();
        };
        let list = match l.domains.iter().find(|d| d.name == *name) {
            Some(d) => &d.hosts,
            None => &l.other_hosts,
        };
        let mut out: Vec<&HostState> = list.iter().collect();
        out.sort_by_key(|h| !h.is_problem());
        out
    }
    fn host_rows(&self) -> Vec<String> {
        self.shown_hosts().iter().map(|h| h.host.clone()).collect()
    }
    pub fn server_rows(&self) -> Vec<String> {
        std::iter::once(String::new())
            .chain(self.store.servers.servers.iter().map(|s| s.name.clone()))
            .collect()
    }
    fn ext_rows(&self) -> Vec<String> {
        self.store
            .external_sites
            .iter()
            .map(|e| e.domain.clone())
            .collect()
    }

    /// True if a focused Table is at its top/bottom boundary for `dir`, so Up/Down can smoothly
    /// escape into the adjacent vertical layer instead of sticking.
    pub fn control_at_boundary(&self, dir: NavDir) -> bool {
        let Some(first) = self.focus.path().first() else {
            return false;
        };
        match first.as_str() {
            "proj_table" => at_edge(self.proj_cursor.as_ref(), &self.project_rows(), dir),
            "usr_table" => at_edge(self.user_cursor.as_ref(), &self.user_rows(), dir),
            "grp_table" => at_edge(self.group_cursor.as_ref(), &self.group_rows(), dir),
            "audit_table" | "events_table" => {
                at_edge(self.log_cursor.as_ref(), &self.log_rows(), dir)
            }
            "dom_table" => at_edge(self.dom_cursor.as_ref(), &self.domain_rows(), dir),
            "host_table" => at_edge(self.host_cursor.as_ref(), &self.host_rows(), dir),
            "srv_table" => at_edge(self.srv_cursor.as_ref(), &self.server_rows(), dir),
            "ext_table" => at_edge(self.ext_cursor.as_ref(), &self.ext_rows(), dir),
            "mod_table" => {
                let rows: Vec<String> = self.modules.iter().map(|m| m.id.clone()).collect();
                at_edge(self.mod_cursor.as_ref(), &rows, dir)
            }
            _ => false,
        }
    }

    pub fn selected_domain(&self) -> Option<&Domain> {
        let name = self.dom_selected.as_deref()?;
        let l = self.store.domains.as_ref()?;
        l.domains.iter().find(|d| d.name == name)
    }

    pub fn selected_server(&self) -> Option<&Server> {
        let name = self.srv_selected.as_deref()?;
        self.store.servers.servers.iter().find(|s| s.name == name)
    }

    pub fn selected_project(&self) -> Option<&Project> {
        let id = self.proj_selected?;
        self.store.projects.iter().find(|p| p.id == id)
    }

    pub fn selected_user(&self) -> Option<&User> {
        let id = self.user_selected?;
        self.store.users.iter().find(|u| u.id == id)
    }

    pub fn selected_group(&self) -> Option<&Group> {
        let name = self.group_selected.as_deref()?;
        self.store.groups.iter().find(|g| g.name == name)
    }

    pub fn selected_module(&self) -> Option<&Module> {
        let id = self.mod_selected.as_deref()?;
        self.modules.iter().find(|m| m.id == id)
    }

    // ---------- Dialogs ----------

    pub fn open_modal(&mut self, m: ActiveModal) {
        let first_id: &'static str = match &m {
            ActiveModal::Form(f) => f.first_id(),
            ActiveModal::Shown(s) if s.copy.is_some() => "copy",
            ActiveModal::Shown(_) | ActiveModal::Progress => "done",
            // Safe default: ALWAYS focus "cancel" first on every destructive confirmation!
            ActiveModal::Confirm(_) | ActiveModal::Choice { .. } => "cancel",
        };
        if self.modal.is_some() {
            self.close_modal();
        }
        self.modal = Some(m);
        let _ = self.modals.open(MODAL_ID, &mut self.focus);
        self.focus = FocusState::intent([MODAL_ID, first_id]);
    }

    fn open_form(&mut self, f: Form) {
        self.open_modal(ActiveModal::Form(Box::new(f)));
    }

    fn show(&mut self, title: &str, body: String) {
        self.open_modal(ActiveModal::Shown(Shown {
            title: title.to_string(),
            body,
            copy: None,
        }));
    }

    fn confirm(&mut self, title: String, description: String, label: &str, action: Action) {
        self.open_modal(ActiveModal::Confirm(Confirm {
            title,
            description,
            action_label: label.to_string(),
            then: Then::Act(action),
            back: None,
        }));
    }

    fn choose(&mut self, title: String, body: String, buttons: [(&'static str, Msg); 2]) {
        let [(remove, remove_msg), (replace, replace_msg)] = buttons;
        self.open_modal(ActiveModal::Choice {
            title,
            body,
            buttons: vec![
                ChoiceButton {
                    id: "cancel",
                    label: "Cancel",
                    variant: ButtonVariant::Secondary,
                    msg: Msg::ModalClose,
                },
                ChoiceButton {
                    id: "remove",
                    label: remove,
                    variant: ButtonVariant::Destructive,
                    msg: remove_msg,
                },
                ChoiceButton {
                    id: "replace",
                    label: replace,
                    variant: ButtonVariant::Default,
                    msg: replace_msg,
                },
            ],
        });
    }

    pub fn close_modal(&mut self) {
        self.modal = None;
        self.modals.close(&mut self.focus);
    }

    fn form_mut(&mut self) -> Option<&mut Form> {
        match &mut self.modal {
            Some(ActiveModal::Form(f)) if !(self.busy && self.busy_dialog) => Some(f),
            _ => None,
        }
    }

    // ---------- Messages ----------

    pub fn update(&mut self, msg: Msg, now: Duration) {
        match msg {
            Msg::FocusChanged(f) => self.focus = f,
            Msg::SelectScreen(s) => {
                self.screen = s;
                match s {
                    // What is known shows at once, and is looked at again.
                    Screen::Domains => {
                        self.next_domains = self.next_domains.min(now + DOMAINS_SHOWN);
                    }
                    Screen::Servers => self.next_servers = Duration::ZERO,
                    _ => {}
                }
                if s == Screen::Logs {
                    self.log_cursor = self.log_rows().first().copied().map(TableCursor::Row);
                }
                self.focus = FocusState::intent([s.tab_id()]);
            }
            Msg::Refresh => {
                self.asked_refresh = true;
                self.next_refresh = Duration::ZERO;
                self.next_modules = Duration::ZERO;
                self.next_servers = Duration::ZERO;
                self.check_domains = self.screen == Screen::Domains;
            }
            Msg::CycleTheme => self.cycle_theme(now),
            Msg::Quit | Msg::ForceQuit => {
                let running = self.module_run.as_ref().filter(|r| r.is_running());
                if self.quit_asked || !(self.busy || running.is_some()) {
                    self.should_quit = true;
                } else if let Some(run) = running {
                    let description = format!(
                        "{} is still running. Quitting now may leave it half done.",
                        run.title
                    );
                    self.quit_asked = matches!(msg, Msg::ForceQuit);
                    self.open_modal(ActiveModal::Confirm(Confirm {
                        title: "Quit?".to_string(),
                        description,
                        action_label: "Quit".to_string(),
                        then: Then::Quit,
                        back: None,
                    }));
                } else {
                    self.quit_asked = true;
                    self.toasts.push(
                        Toast::warning("A change is under way. Press again to quit all the same"),
                        now,
                    );
                }
            }

            Msg::ProjectCursor(c) => self.proj_cursor = Some(c),
            Msg::ProjectSelect(id) => {
                self.proj_selected = Some(id);
                self.proj_cursor = Some(TableCursor::Row(id));
            }
            Msg::UserCursor(c) => self.user_cursor = Some(c),
            Msg::UserSelect(id) => {
                self.user_selected = Some(id);
                self.user_cursor = Some(TableCursor::Row(id));
            }
            Msg::GroupCursor(c) => self.group_cursor = Some(c),
            Msg::GroupSelect(name) => {
                self.group_selected = Some(name.clone());
                self.group_cursor = Some(TableCursor::Row(name));
            }
            Msg::LogCursor(c) => self.log_cursor = Some(c),
            Msg::LogInspect(id) => self.inspect_log(id),
            Msg::SwitchLogTab(t) => {
                self.log_tab = t;
                self.log_cursor = self.log_rows().first().copied().map(TableCursor::Row);
            }
            Msg::LoadOlderAudit => {
                if let (false, true, Some(last)) = (
                    self.loading_older,
                    self.store.audit_more,
                    self.store.audit.last(),
                ) {
                    self.loading_older = true;
                    self.outbox.push(Job::OlderAudit { before: last.id });
                }
            }
            Msg::ExtSiteCursor(c) => self.ext_cursor = Some(c),
            Msg::ModuleCursor(c) => self.mod_cursor = Some(c),
            Msg::ModuleSelect(id) => {
                self.mod_selected = Some(id.clone());
                self.mod_cursor = Some(TableCursor::Row(id));
            }

            Msg::DomainCursor(c) => self.dom_cursor = Some(c),
            Msg::DomainSelect(name) => {
                self.dom_selected = Some(name.clone());
                self.dom_cursor = Some(TableCursor::Row(name));
                self.host_cursor = None;
                self.keep_domain_rows();
            }
            Msg::HostCursor(c) => self.host_cursor = Some(c),
            Msg::HostInspect(host) => self.inspect_host(&host),
            Msg::ServerCursor(c) => self.srv_cursor = Some(c),
            Msg::ServerSelect(name) => {
                self.srv_selected = Some(name.clone());
                self.srv_cursor = Some(TableCursor::Row(name));
            }

            Msg::AddDomain => self.open_form(forms::domain(None, &self.store)),
            Msg::EditDomain => {
                if let Some(d) = self.selected_domain().cloned() {
                    self.open_form(forms::domain(Some(&d), &self.store));
                }
            }
            Msg::EditAddresses => self.open_form(forms::addresses(&self.store)),
            Msg::CheckDomains => self.check_domains = true,
            Msg::RemoveDomain => self.remove_domain(),
            Msg::AddServer => self.open_form(forms::add_server()),
            Msg::InstallTunnel => {
                self.go_to_module("tunnel", now);
                self.open_module_form("tunnel", now);
            }
            Msg::ServerToken => self.new_server_token(now),
            Msg::ServerSsh => self.switch_server_ssh(now),
            Msg::RemoveServer => self.remove_server(),
            Msg::JoinCopy => {
                if let Some(j) = &self.join {
                    self.pending_clipboard = Some(j.command.clone());
                    self.toasts
                        .push(Toast::info("Copied to clipboard (OSC 52)"), now);
                }
            }
            Msg::JoinClose => {
                self.join = None;
                self.focus = FocusState::intent(["srv_table"]);
            }
            Msg::SsoButton => {
                if self.store.status.sso.is_on() {
                    self.open_form(forms::sso_settings(&self.store.status.sso));
                } else {
                    self.go_to_module("sso", now);
                    self.open_module_form("sso", now);
                }
            }
            Msg::PanelButton => {
                self.go_to_module("panel", now);
                if self.store.status.panel_project_id == 0 {
                    self.open_module_form("panel", now);
                } else {
                    self.confirm_module_removal("panel", now);
                }
            }
            Msg::CaRotate => self.rotate_ca(),
            Msg::CaEmergency => {
                let certs = self.store.users.iter().filter(|u| u.mtls.is_some());
                let certs: Vec<&str> = certs.map(|u| u.username.as_str()).collect();
                let who = if certs.is_empty() {
                    "Nobody has a client certificate now.".to_string()
                } else {
                    format!(
                        "These users' certificates stop working at once: {}.",
                        names(&certs)
                    )
                };
                let description = format!(
                    "For a CA key that somebody may have stolen. {who} All {} SSO session(s) are signed out too.",
                    self.store.sessions()
                );
                self.confirm(
                    "Replace the CA at once?".to_string(),
                    description,
                    "Replace now",
                    Action::RotateCa(CaRotation::Immediate),
                );
            }
            Msg::CaExport => self.open_form(forms::export_ca()),

            Msg::NewProject => self.open_form(forms::new_project(&self.store)),
            Msg::EditProject => {
                if let Some(p) = self.selected_project().cloned() {
                    self.open_form(forms::edit_project(p, &self.store));
                }
            }
            Msg::ToggleProject => self.toggle_project(now),
            Msg::ProjectEnv => {
                if let Some(p) = self.selected_project().cloned() {
                    let (id, name) = (p.id, p.name);
                    self.start(Action::ProjectEnv { id, name }, now);
                }
            }
            Msg::DeleteProject => {
                if let Some(p) = self.selected_project().cloned() {
                    let panel = if self.store.is_panel(&p) {
                        " This is the web panel: nobody can use it until it is installed again."
                    } else {
                        ""
                    };
                    self.confirm(
                        format!("Remove project {}?", p.name),
                        format!(
                            "{}Its settings and secret are deleted.{panel}",
                            p.goes_down()
                        ),
                        "Remove project",
                        Action::DeleteProject {
                            id: p.id,
                            name: p.name,
                        },
                    );
                }
            }

            Msg::NewUser => self.open_form(forms::new_user(&self.store)),
            Msg::EditUser => {
                if let Some(u) = self.selected_user().cloned() {
                    self.open_form(forms::edit_user(u));
                }
            }
            Msg::ToggleUser
            | Msg::Certificate
            | Msg::IssueCertificate
            | Msg::RevokeCertificate
            | Msg::Token
            | Msg::IssueToken
            | Msg::RevokeToken
            | Msg::Password
            | Msg::SetPassword
            | Msg::RemovePassword
            | Msg::SignOut
            | Msg::DeleteUser => {
                if let Some(u) = self.selected_user().cloned() {
                    self.update_user(&msg, u, now);
                }
            }

            Msg::NewGroup => self.open_form(forms::new_group()),
            Msg::EditGroup => {
                if let Some(g) = self.selected_group().cloned() {
                    self.open_form(forms::edit_group(&g));
                }
            }
            Msg::DeleteGroup => self.delete_group(),

            Msg::LogPolicy => self.open_form(forms::log_policy(&self.store.logs.policy)),
            Msg::PruneLogs => {
                let p = &self.store.logs.policy;
                let audit_age = if p.audit_ttl_days > 0 {
                    format!("older than {} days or ", p.audit_ttl_days)
                } else {
                    String::new()
                };
                let description = format!(
                    "Deletes audit entries {audit_age}over {} MB, and log files older than {} days or over {} MB in all. They cannot be brought back.",
                    p.audit_max_mb, p.log_ttl_days, p.log_max_total_mb
                );
                self.confirm(
                    "Delete old log entries now?".to_string(),
                    description,
                    "Delete old entries",
                    Action::PruneLogs,
                );
            }

            Msg::InstallModule => {
                if let Some(id) = self.mod_selected.clone() {
                    self.open_module_form(&id, now);
                }
            }
            Msg::UpdateModule => {
                if self.module_is_free(now)
                    && let Some(m) = self.selected_module().cloned()
                {
                    self.start_module(ModuleCommand {
                        title: format!("Update {}", m.name),
                        args: vec!["modules".into(), "update".into(), m.id],
                    });
                }
            }
            Msg::RemoveModule => {
                if let Some(id) = self.mod_selected.clone() {
                    self.confirm_module_removal(&id, now);
                }
            }
            Msg::ShowProgress => {
                if self.module_run.is_some() {
                    self.open_modal(ActiveModal::Progress);
                }
            }
            Msg::Backup => {
                self.open_form(forms::backup(&self.store.status.domain, time::now()));
            }

            Msg::ModalClose => {
                if self.is_dialog_busy() {
                    return; // its answer belongs in this dialog
                }
                self.quit_asked = false;
                let back = match self.modal.take() {
                    Some(ActiveModal::Confirm(c)) => c.back,
                    _ => None,
                };
                self.modals.close(&mut self.focus);
                if let Some(form) = back {
                    self.open_modal(ActiveModal::Form(form));
                }
            }
            Msg::ModalSubmit => self.submit(now),
            Msg::ModalAdvanceField => {
                // Pressing Enter inside a modal Input moves cleanly to the next field/action.
                if let (Some(ActiveModal::Form(f)), [_, id]) = (&self.modal, self.focus.path()) {
                    let next = f.after_input(id.as_str());
                    self.focus = FocusState::intent([MODAL_ID, next]);
                }
            }
            Msg::CopyShown => {
                if let Some(ActiveModal::Shown(Shown {
                    copy: Some(text), ..
                })) = &self.modal
                {
                    self.pending_clipboard = Some(text.clone());
                    self.toasts
                        .push(Toast::info("Copied to clipboard (OSC 52)"), now);
                }
            }
            Msg::Act(action) => self.start(action, now),
            Msg::SsoOff => {
                let host = self.store.status.sso.host.clone();
                let description = format!(
                    "https://{host} stops working and all {} SSO session(s) are signed out. SSO projects ask for the password in the browser's own prompt instead. The portal app itself keeps running; Modules can remove it.",
                    self.store.sessions()
                );
                self.confirm(
                    "Turn off the SSO portal?".to_string(),
                    description,
                    "Turn off",
                    Action::SsoOff,
                );
            }
            Msg::FormInput(i, v) => {
                if let Some(input) = self.form_mut().and_then(|f| f.inputs.get_mut(i)) {
                    let token = input.id == "dm_token" && !v.value().is_empty();
                    input.value = v;
                    if token && let Some(f) = self.form_mut() {
                        f.checks[0].on = true; // it is for Cloudflare
                    }
                }
            }
            Msg::FormCheck(i, on) => {
                if let Some(check) = self.form_mut().and_then(|f| f.checks.get_mut(i)) {
                    check.on = on;
                }
            }
            Msg::FormGroup(name, on) => {
                if let Some(groups) = self.form_mut().and_then(|f| f.groups.as_mut()) {
                    groups.retain(|g| *g != name);
                    if on {
                        groups.push(name);
                        groups.sort();
                    }
                }
            }
            Msg::FormPick(i) => {
                if let Some(p) = self.form_mut().and_then(|f| f.pickers.get_mut(i)) {
                    p.next();
                }
            }
            Msg::FormNextGroups => {
                if let Some(f) = self.form_mut() {
                    f.group_page += 1;
                }
            }
        }
    }

    fn submit(&mut self, now: Duration) {
        if self.is_dialog_busy() {
            return;
        }
        match self.modal.clone() {
            Some(ActiveModal::Form(form)) => match forms::submit(&form, &self.store) {
                Err(e) => {
                    if let Some(f) = self.form_mut() {
                        f.error = Some(e);
                    }
                }
                Ok(Submit::Nothing) => {
                    self.close_modal();
                    self.toasts.push(Toast::info("Nothing was changed"), now);
                }
                Ok(Submit::Go(then)) => {
                    if let Some(f) = self.form_mut() {
                        f.error = None;
                    }
                    self.go(then, now);
                }
                Ok(Submit::Confirm(mut c)) => {
                    let mut form = form;
                    form.error = None;
                    c.back = Some(form);
                    self.open_modal(ActiveModal::Confirm(c));
                }
            },
            Some(ActiveModal::Confirm(c)) => self.go(c.then, now),
            _ => {}
        }
    }

    pub fn is_dialog_busy(&self) -> bool {
        self.busy && self.busy_dialog
    }

    fn go(&mut self, then: Then, now: Duration) {
        match then {
            Then::Act(action) => self.start(action, now),
            Then::Module(cmd) => {
                if self.module_is_free(now) {
                    self.start_module(cmd);
                }
            }
            Then::Quit => self.should_quit = true,
        }
    }

    fn cycle_theme(&mut self, now: Duration) {
        self.theme_choice = self.theme_choice.next();
        let label = self.theme_choice.label();
        let toast = match config::save_theme(&self.config_dir, self.theme_choice) {
            Ok(_) => Toast::info(format!("Theme: {label} (saved)")),
            Err(err) => Toast::warning(format!("Theme: {label} (could not save: {err})")),
        };
        self.toasts
            .push(toast.duration(Duration::from_secs(2)), now);
    }

    fn inspect_log(&mut self, id: u64) {
        self.log_cursor = Some(TableCursor::Row(id));
        let mut rows: Vec<(&str, String)> = Vec::new();
        let title;
        match self.log_tab {
            LogTab::Audit => {
                let Some(a) = self.store.audit.iter().find(|a| a.id == id) else {
                    return;
                };
                title = format!("Audit entry — {}", a.action);
                rows.push(("Time", time::minute(&a.timestamp)));
                rows.push(("Actor", a.actor.clone()));
                rows.push(("Action", a.action.clone()));
                rows.push(("Target", a.target()));
                rows.push(("Details", a.details().join("\n         ")));
            }
            LogTab::Events => {
                let Some(e) = self.store.events.iter().find(|e| e.id == id) else {
                    return;
                };
                title = format!("Event — {}", e.event);
                rows.push(("Time", e.timestamp.clone()));
                rows.push(("Level", e.level.clone()));
                rows.push(("Part", e.component.clone()));
                rows.push(("Event", e.event.clone()));
                rows.push(("Actor", e.actor.clone()));
                rows.push(("Host", e.host.clone()));
                rows.push(("Method", e.method.clone()));
                rows.push(("IP", e.ip.clone()));
                rows.push(("Detail", e.detail.clone()));
            }
        }
        let body = rows
            .into_iter()
            .filter(|(_, v)| !v.is_empty())
            .map(|(k, v)| format!("{:<9}{v}", format!("{k}:")))
            .collect::<Vec<_>>()
            .join("\n");
        self.open_modal(ActiveModal::Shown(Shown {
            title,
            copy: Some(body.clone()),
            body,
        }));
    }

    fn inspect_host(&mut self, host: &str) {
        self.host_cursor = Some(TableCursor::Row(host.to_string()));
        let found = self.shown_hosts().into_iter().find(|h| h.host == host);
        let Some(h) = found.cloned() else {
            return;
        };
        let word = match h.state.as_str() {
            "ok" => "It leads to this server.",
            "new" => "It works in a moment.",
            "off" => "Its project is disabled.",
            "missing" => "This name leads nowhere yet.",
            "wrong" => "This name leads somewhere else.",
            "failed" => "Cloudflare could not be told.",
            _ => "It is not known where this name leads.",
        };
        let mut body = format!("https://{}\nUsed by: {}\n\n{word}", h.host, h.owner());
        if !h.detail.is_empty() {
            body.push_str(&format!("\n{}", h.detail));
        }
        self.open_modal(ActiveModal::Shown(Shown {
            title: "Domain".to_string(),
            copy: Some(body.clone()),
            body,
        }));
    }

    fn remove_domain(&mut self) {
        let Some(d) = self.selected_domain().cloned() else {
            return;
        };
        let used: Vec<String> = self
            .store
            .projects
            .iter()
            .flat_map(|p| p.domains.iter().map(move |h| (h, &p.name)))
            .filter(|(h, _)| under(h, &d.name))
            .map(|(h, name)| format!("{h} ({name})"))
            .collect();
        if !used.is_empty() {
            let used: Vec<&str> = used.iter().map(String::as_str).collect();
            let text = format!(
                "Projects still use {}: {}.\n\nTake these off the projects first.",
                d.name,
                names(&used)
            );
            self.show("This domain is in use", text);
            return;
        }
        let dns = if d.is_cloudflare() {
            " Aegis also forgets its Cloudflare token and deletes the records it made."
        } else {
            ""
        };
        self.confirm(
            format!("Remove {}?", d.name),
            format!("No project uses it. SSO projects can no longer use names under it.{dns}"),
            "Remove domain",
            Action::RemoveDomain { name: d.name },
        );
    }

    fn new_server_token(&mut self, now: Duration) {
        let Some(v) = self.selected_server().cloned() else {
            return;
        };
        let action = Action::ServerToken {
            name: v.name.clone(),
            again: true,
        };
        let text = match v.state.as_str() {
            "expired" => return self.start(action, now),
            "waiting" => "The command that was made before no longer works.".to_string(),
            _ => format!(
                "For a server that was set up again. The present connection of {} works until the new command is used; then the machine that had it is out.",
                v.name
            ),
        };
        self.confirm(
            format!("New command for {}?", v.name),
            text,
            "Make command",
            action,
        );
    }

    fn switch_server_ssh(&mut self, now: Duration) {
        let Some(v) = self.selected_server().cloned() else {
            return;
        };
        if v.ssh.is_empty() {
            let action = Action::ServerSsh {
                name: v.name,
                target: "127.0.0.1:22",
            };
            return self.start(action, now);
        }
        self.confirm(
            format!("No SSH to {}?", v.name),
            "Nobody gets to its SSH server through Aegis any more, and open sessions end."
                .to_string(),
            "Turn off",
            Action::ServerSsh {
                name: v.name,
                target: "",
            },
        );
    }

    fn remove_server(&mut self) {
        let Some(v) = self.selected_server().cloned() else {
            return;
        };
        if !v.projects.is_empty() {
            let used: Vec<&str> = v.projects.iter().map(|p| p.name.as_str()).collect();
            let text = format!(
                "Projects still run on {}: {}.\n\nMove or remove them first.",
                v.name,
                names(&used)
            );
            self.show("This server is in use", text);
            return;
        }
        self.confirm(
            format!("Remove server {}?", v.name),
            "It is disconnected at once and cannot come back without a new command. The agent stays installed there until you remove it.".to_string(),
            "Remove server",
            Action::RemoveServer { name: v.name },
        );
    }

    fn rotate_ca(&mut self) {
        if !self.store.ca_keys.iter().any(|k| k.role == "retiring") {
            self.confirm(
                "Start a CA rotation?".to_string(),
                "Makes a new CA and keeps trusting the old one, so nothing stops working now. Then replace the client certificates one by one, and finish the rotation.".to_string(),
                "Start rotation",
                Action::RotateCa(CaRotation::Start),
            );
            return;
        }
        let who: Vec<&str> = self
            .store
            .retiring_users
            .iter()
            .map(String::as_str)
            .collect();
        let description = if who.is_empty() {
            "Stops trusting the old CA. Nobody uses a certificate signed by it any more."
                .to_string()
        } else {
            format!(
                "Stops trusting the old CA. These users' certificates stop working at once: {}.",
                names(&who)
            )
        };
        self.confirm(
            "Finish the CA rotation?".to_string(),
            description,
            "Finish rotation",
            Action::RotateCa(CaRotation::Finish),
        );
    }

    fn toggle_project(&mut self, now: Duration) {
        let Some(p) = self.selected_project().cloned() else {
            return;
        };
        let action = Action::EnableProject {
            id: p.id,
            name: p.name.clone(),
            on: !p.enabled,
        };
        if !p.enabled {
            self.start(action, now);
            return;
        }
        let panel = if self.store.is_panel(&p) {
            " This is the web panel: nobody can use it until it is enabled again here or with the aegis command."
        } else {
            ""
        };
        self.confirm(
            format!("Disable project {}?", p.name),
            format!("{}Its settings stay.{panel}", p.goes_down()),
            "Disable project",
            action,
        );
    }

    fn update_user(&mut self, msg: &Msg, u: User, now: Duration) {
        let name = u.username.clone();
        match msg {
            Msg::ToggleUser if !u.enabled => {
                self.start(Action::EnableUser { name, on: true }, now);
            }
            Msg::ToggleUser => self.confirm(
                format!("Disable user {name}?"),
                format!(
                    "{name} can no longer sign in anywhere: certificate, token and password stop working at once, and {} SSO session(s) are signed out. Enabling the user brings the credentials back.",
                    u.sessions
                ),
                "Disable user",
                Action::EnableUser { name, on: false },
            ),
            Msg::DeleteUser => self.confirm(
                format!("Delete user {name}?"),
                format!(
                    "Deletes {name} with all credentials ({}) and signs out {} SSO session(s). Whatever uses them stops working at once.",
                    u.creds_summary(),
                    u.sessions
                ),
                "Delete user",
                Action::DeleteUser { name },
            ),
            Msg::SignOut => self.confirm(
                format!("Sign out {name}?"),
                format!(
                    "Ends all {} SSO session(s) of {name}. They can sign in again with their password.",
                    u.sessions
                ),
                "Sign out",
                Action::SignOut { user: name },
            ),
            Msg::Certificate => match &u.mtls {
                None => self.open_form(forms::issue_cert(&name, false)),
                Some(c) => {
                    let body = format!(
                        "{name} has a client certificate, {}.\nSerial: {}",
                        ends(Some(&c.not_after)),
                        c.serial
                    );
                    self.choose(
                        "Client certificate".to_string(),
                        body,
                        [
                            ("Revoke", Msg::RevokeCertificate),
                            ("Replace…", Msg::IssueCertificate),
                        ],
                    );
                }
            },
            Msg::IssueCertificate => {
                self.open_form(forms::issue_cert(&name, u.mtls.is_some()));
            }
            Msg::RevokeCertificate => self.confirm(
                format!("Revoke the certificate of {name}?"),
                format!(
                    "Every device of {name} that signs in with this certificate is refused at once."
                ),
                "Revoke certificate",
                Action::RevokeCert { user: name },
            ),
            Msg::Token => match &u.token {
                None => self.open_form(forms::issue_token(&name, false)),
                Some(t) => {
                    let body = format!(
                        "{name} has the API token {}_••••, {}.",
                        t.prefix,
                        ends(t.expires_at.as_deref())
                    );
                    self.choose(
                        "API token".to_string(),
                        body,
                        [("Revoke", Msg::RevokeToken), ("Replace…", Msg::IssueToken)],
                    );
                }
            },
            Msg::IssueToken => self.open_form(forms::issue_token(&name, u.token.is_some())),
            Msg::RevokeToken => self.confirm(
                format!("Revoke the API token of {name}?"),
                "Scripts and jobs that use this token are refused at once.".to_string(),
                "Revoke token",
                Action::RevokeToken { user: name },
            ),
            Msg::Password => match &u.sso {
                None => self.open_form(forms::set_password(&u)),
                Some(p) => {
                    let body = format!(
                        "{name} has an SSO password, set on {}, and {} active session(s).",
                        time::date(&p.updated_at),
                        u.sessions
                    );
                    self.choose(
                        "SSO password".to_string(),
                        body,
                        [
                            ("Remove", Msg::RemovePassword),
                            ("Replace…", Msg::SetPassword),
                        ],
                    );
                }
            },
            Msg::SetPassword => self.open_form(forms::set_password(&u)),
            Msg::RemovePassword => self.confirm(
                format!("Remove the SSO password of {name}?"),
                format!(
                    "{name} can no longer sign in with a password, and {} SSO session(s) are signed out at once.",
                    u.sessions
                ),
                "Remove password",
                Action::RemovePassword { user: name },
            ),
            _ => {}
        }
    }

    fn delete_group(&mut self) {
        let Some(name) = self.selected_group().map(|g| g.name.clone()) else {
            return;
        };
        let users = self.store.group_users(&name);
        let projects = self.store.group_projects(&name);
        let used = !(users.is_empty() && projects.is_empty());
        let mut text = Vec::new();
        if !used {
            text.push("No user and no project uses this group.".to_string());
        }
        if !users.is_empty() {
            text.push(format!("It is taken away from {}.", names(&users)));
        }
        if !projects.is_empty() {
            text.push(format!(
                "Users who come in only through it are refused at once on {}.",
                names(&projects)
            ));
        }
        let locked: Vec<&Project> = self
            .store
            .projects
            .iter()
            .filter(|p| !p.is_public() && p.groups == [name.clone()])
            .collect();
        if !locked.is_empty() {
            let locked: Vec<&str> = locked.iter().map(|p| p.name.as_str()).collect();
            text.push(format!("Nobody can open {} any more.", names(&locked)));
        }
        if locked.iter().any(|p| self.store.is_panel(p)) {
            text.push("That includes the web panel.".to_string());
        }
        self.confirm(
            format!("Delete group {name}?"),
            text.join(" "),
            "Delete group",
            Action::DeleteGroup { name, force: used },
        );
    }

    // ---------- Modules ----------

    fn go_to_module(&mut self, id: &str, now: Duration) {
        self.update(Msg::SelectScreen(Screen::Modules), now);
        self.update(Msg::ModuleSelect(id.to_string()), now);
    }

    fn module_is_free(&mut self, now: Duration) -> bool {
        let Some(run) = self.module_run.as_ref().filter(|r| r.is_running()) else {
            return true;
        };
        let text = format!("{} is still running", run.title);
        self.toasts.push(Toast::info(text), now);
        false
    }

    fn open_module_form(&mut self, id: &str, now: Duration) {
        if !self.module_is_free(now) {
            return;
        }
        let module = self.modules.iter().find(|m| m.id == id);
        match forms::install_module(id, module, &self.store) {
            Some(f) => self.open_form(f),
            None => self.toasts.push(
                Toast::info(format!("Install it with: sudo aegis modules install {id}")),
                now,
            ),
        }
    }

    fn confirm_module_removal(&mut self, id: &str, now: Duration) {
        if !self.module_is_free(now) {
            return;
        }
        if id == "tunnel" && !self.store.servers.servers.is_empty() {
            let used = self.store.servers.servers.iter();
            let used: Vec<&str> = used.map(|s| s.name.as_str()).collect();
            let text = format!(
                "Servers are connected through it: {}.\n\nRemove them first, on the Servers screen.",
                names(&used)
            );
            self.show("The tunnel is in use", text);
            return;
        }
        let status = &self.store.status;
        let (name, description) = match id {
            "tunnel" => (
                "Tunnel".to_string(),
                "Its service is stopped. Other servers can no longer be added.".to_string(),
            ),
            "panel" => (
                "Web panel".to_string(),
                format!(
                    "{} stops working at once and its container is stopped. Users, projects and settings stay; manage them here or with the aegis command.",
                    if status.panel_domain.is_empty() {
                        "It".to_string()
                    } else {
                        format!("https://{}", status.panel_domain)
                    }
                ),
            ),
            "sso" => (
                "SSO portal".to_string(),
                format!(
                    "https://{} stops working, its container is stopped and all {} SSO session(s) are signed out. SSO projects ask for the password in the browser's own prompt instead.",
                    status.sso.host,
                    self.store.sessions()
                ),
            ),
            _ => {
                let m = self.modules.iter().find(|m| m.id == id);
                let name = m.map_or_else(|| id.to_string(), |m| m.name.clone());
                let text = format!("{name} stops working at once.");
                (name, text)
            }
        };
        let cmd = ModuleCommand {
            title: format!("Remove {name}"),
            args: ["modules", "remove", id, "--yes"]
                .map(String::from)
                .to_vec(),
        };
        self.open_modal(ActiveModal::Confirm(Confirm {
            title: format!("Remove {name}?"),
            description,
            action_label: "Remove".to_string(),
            then: Then::Module(cmd),
            back: None,
        }));
    }
}

/// `expires 2027-01-02`, `expired since ...` or `never expires`.
pub fn ends(at: Option<&str>) -> String {
    match at {
        None => "never expires".to_string(),
        Some(t) if crate::model::expired(t) => format!("expired since {}", time::date(t)),
        Some(t) => format!("expires {}", time::date(t)),
    }
}

/// The body of an edit: the changed fields and the version they are for.
pub fn versioned(
    mut changes: serde_json::Map<String, serde_json::Value>,
    version: i64,
) -> serde_json::Value {
    changes.insert("version".to_string(), json!(version));
    changes.into()
}
