//! The whole screen, driven by real key and mouse events. The daemon is
//! played by `Update`s; what the app asks of it is in the outbox.

use super::*;
use crate::{
    api::{self, Action, ApiError, JoinCommand, Outcome, Shown},
    config::{self, TempDirGuard},
    model::{
        AuditEntry, CaKey, Cert, Domain, DomainList, DomainToken, ExternalSite, Group, HostState,
        Module, Password, Project, Server, ServerProject, Store, Token, User,
    },
    worker::{Job, Update},
};
use nav::NavNode;
use ratatui::{Terminal, backend::TestBackend};
use ratcn::{
    TableCursor,
    color::{blendable, contrast, dim},
    runtime::{KeyEvent, ScrollDirection},
};
use state::{ActiveModal, Confirm};

const NOW: Duration = Duration::from_secs(1);

fn user(id: u64, name: &str, groups: &[&str]) -> User {
    User {
        id,
        username: name.into(),
        enabled: true,
        groups: groups.iter().map(ToString::to_string).collect(),
        version: 1,
        ..User::default()
    }
}

fn project(id: u64, name: &str, groups: &[&str]) -> Project {
    Project {
        id,
        name: name.into(),
        domains: vec![format!("{name}.example.com")],
        upstream: format!("127.0.0.1:300{id}"),
        enabled: true,
        auth_mode: "protected".into(),
        mtls: true,
        sso: id > 1,
        groups: groups.iter().map(ToString::to_string).collect(),
        version: 1,
        caddyfile_preview: format!("{name}.example.com {{\n\treverse_proxy\n}}\n"),
        ..Project::default()
    }
}

fn sample() -> Store {
    let mut s = Store::default();
    s.status.version = "v2.2.2".into();
    s.status.domain = "example.com".into();
    s.status.caddy_reachable = true;
    s.status.panel_project_id = 1;
    s.status.panel_domain = "aegis.example.com".into();
    s.status.panel_enabled = true;
    s.status.sso.state = "off".into();
    s.ca_keys = vec![CaKey {
        role: "active".into(),
        serial: "7a4f19c082be4d31".into(),
        fingerprint: "e3b0c44298fc1c149afbf4c8996fb924".into(),
        not_after: "2099-12-18T00:00:00Z".into(),
    }];
    s.groups = ["sudo", "ops", "dev", "billing"]
        .map(|n| Group {
            name: n.into(),
            description: format!("The {n} group"),
            created_at: "2026-12-01T00:00:00Z".into(),
            ..Group::default()
        })
        .to_vec();
    let mut alice = user(1, "alice", &["ops", "sudo"]);
    alice.mtls = Some(Cert {
        serial: "10a94c3e88f1b204".into(),
        not_after: "2020-01-01T00:00:00Z".into(),
    });
    alice.sso = Some(Password::default());
    alice.sessions = 2;
    let mut bot = user(2, "billing-bot", &["billing"]);
    bot.token = Some(Token {
        prefix: "aeg_4f8b031d".into(),
        expires_at: None,
    });
    s.users = vec![alice, bot, user(3, "carol", &["dev"])];
    s.projects = vec![
        project(1, "aegis", &["sudo"]),
        project(2, "grafana", &["ops"]),
        project(3, "vault", &["ops", "sudo"]),
    ];
    s.external_sites = ["blog", "docs"]
        .map(|n| ExternalSite {
            domain: format!("{n}.example.com"),
            upstreams: vec!["127.0.0.1:8080".into()],
        })
        .to_vec();
    s.audit = (1..=5)
        .rev()
        .map(|id| AuditEntry {
            id,
            timestamp: "2026-12-21T23:42:00Z".into(),
            actor: "root".into(),
            action: "project.update".into(),
            target_type: "project".into(),
            target_id: "grafana.example.com".into(),
            details_json: r#"{"enabled":{"from":true,"to":false}}"#.into(),
        })
        .collect();
    s
}

fn domains() -> DomainList {
    let host = |host: &str, project: &str, state: &str, detail: &str| HostState {
        host: host.into(),
        project: project.into(),
        state: state.into(),
        detail: detail.into(),
        ssh: false,
    };
    DomainList {
        domains: vec![
            Domain {
                name: "example.com".into(),
                primary: true,
                dns: "manual".into(),
                cloudflare: None,
                hosts: vec![
                    host("aegis.example.com", "aegis", "ok", ""),
                    host(
                        "vault.example.com",
                        "vault",
                        "missing",
                        "Make an A record for vault.example.com with 203.0.113.5",
                    ),
                ],
                ..Domain::default()
            },
            Domain {
                name: "example.org".into(),
                dns: "cloudflare".into(),
                cloudflare: Some(DomainToken {
                    state: "refused".into(),
                    detail: "Cloudflare does not accept the token.".into(),
                }),
                ..Domain::default()
            },
        ],
        other_hosts: vec![host(
            "x.other.net",
            "grafana",
            "wrong",
            "It leads elsewhere",
        )],
        server_ips: vec!["203.0.113.5".into()],
        ..DomainList::default()
    }
}

fn server(name: &str, state: &str) -> Server {
    Server {
        name: name.into(),
        state: state.into(),
        ..Server::default()
    }
}

fn modules() -> Vec<Module> {
    let m = |id: &str, name: &str, state: &str| Module {
        id: id.into(),
        name: name.into(),
        state: state.into(),
        ..Module::default()
    };
    vec![
        m("core", "Aegis", "running"),
        m("panel", "Web panel", "running"),
        m("sso", "SSO portal", "not_installed"),
        m("tunnel", "Tunnel", "not_installed"),
    ]
}

struct App {
    term: Terminal<TestBackend>,
    ratcn: Ratcn<AppState, Msg>,
    nav: NavMap,
    st: AppState,
    theme: Theme,
    _dir: TempDirGuard,
}

impl App {
    fn empty(w: u16, h: u16) -> Self {
        let dir = TempDirGuard::new("aui-ui");
        let mut app = Self {
            term: Terminal::new(TestBackend::new(w, h)).unwrap(),
            ratcn: new_ratcn(),
            nav: NavMap::default(),
            st: AppState::new(ThemeChoice::Preset(0), dir.0.clone()),
            theme: Theme::default_dark(),
            _dir: dir,
        };
        app.draw();
        app
    }

    fn new(w: u16, h: u16) -> Self {
        let mut app = Self::empty(w, h);
        app.fetched(sample());
        app.st.apply(Update::Modules(Ok(modules())), NOW);
        app.st.apply(Update::Domains(Ok(domains())), NOW);
        app.draw();
        app
    }

    fn fetched(&mut self, s: Store) {
        self.st.apply(Update::Store(Ok(Box::new(s))), NOW);
        self.draw();
    }

    fn draw(&mut self) {
        let Self {
            term,
            ratcn,
            nav,
            st,
            theme,
            ..
        } = self;
        nav.clear();
        term.draw(|frame| {
            let area = frame.area();
            ratcn.render(frame, area, st, theme, |ctx| declare_app(ctx, nav, theme));
        })
        .unwrap();
        rescue_focus(ratcn, st);
    }

    fn event(&mut self, ev: Event) {
        self.draw();
        handle_input_event(&mut self.ratcn, &self.nav, &mut self.st, ev, NOW);
        self.draw();
    }

    fn key(&mut self, code: KeyCode) {
        self.event(Event::Key(KeyEvent {
            code,
            modifiers: Modifiers::NONE,
        }));
    }

    fn keys(&mut self, codes: &[KeyCode]) {
        for c in codes {
            self.key(*c);
        }
    }

    fn type_text(&mut self, text: &str) {
        for c in text.chars() {
            self.key(KeyCode::Char(c));
        }
    }

    fn mouse(&mut self, kind: MouseKind, at: (u16, u16)) {
        self.event(Event::Mouse(MouseEvent {
            kind,
            column: at.0,
            row: at.1,
            modifiers: Modifiers::NONE,
        }));
    }

    fn msg(&mut self, msg: Msg) {
        self.st.update(msg, NOW);
        self.draw();
    }

    fn on(&self, id: &str) -> bool {
        self.st.focus.path().last().map(|c| c.as_str()) == Some(id)
    }

    fn node(&self, id: &str) -> Option<NavNode> {
        let nodes = self.nav.nodes.borrow();
        nodes
            .iter()
            .find(|n| n.path.last().map(|c| c.as_str()) == Some(id))
            .cloned()
    }

    fn rect(&self, id: &str) -> Rect {
        self.node(id).unwrap_or_else(|| panic!("no {id}")).rect
    }

    fn accented(&self, r: Rect) -> bool {
        let buf = self.term.backend().buffer();
        r.positions().any(|p| buf[p].bg == self.theme.accent)
    }

    fn text(&self) -> String {
        let buf = self.term.backend().buffer();
        let w = usize::from(buf.area.width);
        let cells: Vec<&str> = buf.content.iter().map(|c| c.symbol()).collect();
        cells
            .chunks(w)
            .map(|row| row.concat() + "\n")
            .collect::<String>()
    }

    /// The change that was sent, if any.
    fn sent(&mut self) -> Option<Action> {
        self.st.outbox.drain(..).find_map(|j| match j {
            Job::Act(a) => Some(a),
            _ => None,
        })
    }

    fn confirm_text(&self) -> Option<&str> {
        match &self.st.modal {
            Some(ActiveModal::Confirm(Confirm { description, .. })) => Some(description),
            _ => None,
        }
    }

    fn failed(&mut self, kind: Kind, detail: &str) {
        let e = ApiError {
            kind,
            detail: detail.into(),
        };
        self.st.apply(Update::Acted(Err(e)), NOW);
        self.draw();
    }
}

#[test]
fn contrast_and_destructive_wcag_all_presets() {
    for theme in Theme::presets() {
        let ok = |a, b| contrast(a, b).unwrap_or(0.0) >= 4.5;
        assert!(ok(theme.accent, contrast_fg(theme.accent, theme)));
        let on_destructive = contrast_fg(theme.destructive, theme);
        assert!(ok(theme.destructive, on_destructive));
        // Resting destructive button MUST also pass WCAG 4.5:1 on every preset!
        let backdrop = blendable(theme.background, theme.surface);
        let rest_bg = dim(theme.destructive, backdrop, 76);
        let rest_fg = style::solve_readable_fg(theme.destructive, rest_bg, theme);
        assert!(ok(rest_fg, rest_bg), "{}", theme.name);
        let title = style::solve_readable_fg(theme.accent, theme.surface, theme);
        assert!(ok(title, theme.surface), "{}", theme.name);
    }
}

#[test]
fn every_screen_at_every_size_with_and_without_data() {
    for (w, h) in [
        (40u16, 12u16),
        (60, 20),
        (74, 24),
        (75, 24),
        (80, 24),
        (80, 26),
        (100, 27),
        (100, 28),
        (100, 30),
        (120, 36),
        (220, 60),
    ] {
        for store in [sample(), Store::default()] {
            let empty = store.users.is_empty();
            let mut app = App::empty(w, h);
            app.fetched(store);
            if !empty {
                app.st.apply(Update::Modules(Ok(modules())), NOW);
                app.st.apply(Update::Domains(Ok(domains())), NOW);
                app.st.store.servers.servers = vec![server("home", "offline")];
            }
            for screen in Screen::ALL {
                app.msg(Msg::SelectScreen(screen));
                if w < 60 {
                    continue; // too small for all controls, but it must not crash
                }
                let nodes = app.nav.nodes.borrow();
                assert_eq!(nodes.iter().filter(|n| n.layer == 1).count(), 8);
                for n in nodes.iter() {
                    assert!(
                        n.rect.bottom() < h || n.layer <= 1,
                        "{:?} over the footer at {w}x{h}",
                        n.path
                    );
                    assert!(n.rect.right() <= w, "{:?} at {w}x{h}", n.path);
                }
                // Controls beside each other never overlap.
                for (i, a) in nodes.iter().enumerate() {
                    for b in nodes.iter().skip(i + 1) {
                        assert!(
                            !a.rect.intersects(b.rect),
                            "{:?} over {:?} at {w}x{h}",
                            a.path,
                            b.path
                        );
                    }
                }
                drop(nodes);
                let must: &[&str] = match screen {
                    Screen::Overview => {
                        &["ov_toggle_sso", "ov_toggle_panel", "ca_rotate", "ca_emerg"]
                    }
                    Screen::Projects => &["proj_new", "proj_edit", "proj_env", "proj_del"],
                    Screen::Users => &["usr_mtls", "usr_tok", "usr_sso", "usr_edit", "usr_del"],
                    Screen::Groups => &["grp_edit", "grp_del"],
                    Screen::Logs => &["log_policy", "log_prune"],
                    Screen::Domains => &["dom_add", "dom_check", "dom_table", "host_table"],
                    Screen::Servers => &["srv_tunnel", "srv_table"],
                    Screen::Modules => &["mod_backup"],
                };
                for id in must {
                    assert!(app.node(id).is_some(), "no {id} at {w}x{h}");
                }
            }
        }
    }
}

#[test]
fn the_daemon_comes_and_goes() {
    let mut app = App::empty(100, 30);
    assert!(app.text().contains("Loading…"));
    app.st.tick(NOW);
    assert!(matches!(app.st.outbox[..], [Job::Refresh]));
    let offline = |app: &mut App, detail: &str| {
        let e = ApiError {
            kind: Kind::Offline,
            detail: detail.into(),
        };
        app.st.apply(Update::Store(Err(e)), NOW);
        app.draw();
    };
    offline(&mut app, "Is it running? systemctl status aegis");
    assert!(app.text().contains("No connection to Aegis"));
    assert!(app.text().contains("systemctl status aegis"));
    // It is asked again after a while, and at once with r.
    app.st.outbox.clear();
    app.st.tick(NOW * 2);
    assert!(app.st.outbox.is_empty());
    app.key(KeyCode::Char('r'));
    app.st.tick(NOW * 2);
    assert!(matches!(app.st.outbox[..], [Job::Refresh]));
    app.fetched(sample());
    assert!(app.text().contains("grafana") || app.text().contains("example.com"));

    // Gone again: the data stays, marked as old.
    offline(&mut app, "gone");
    app.key(KeyCode::Char('2'));
    let text = app.text();
    assert!(text.contains("Old data. gone") && text.contains("grafana"));
    app.fetched(sample());
    assert!(!app.text().contains("Old data"));
}

#[test]
fn keys_move_the_cursor_and_enter_confirms() {
    use KeyCode::{Down, Enter, Esc, Left, Right, Up};
    let mut app = App::new(120, 36);

    // 1. Tabs: Left/Right moves the cursor ONLY.
    assert!(app.on("tab_0"));
    app.key(Left);
    assert!(app.on("tab_0")); // edge of the row
    app.key(Right);
    assert!(app.on("tab_1"));
    assert_eq!(app.st.screen, Screen::Overview);
    app.key(Enter);
    assert_eq!(app.st.screen, Screen::Projects);

    // 2. Overview: rows stay apart, and destructive buttons ask first.
    app.msg(Msg::SelectScreen(Screen::Overview));
    app.key(Down);
    assert!(app.on("ov_toggle_sso"));
    app.keys(&[Right, Right]);
    assert!(app.on("ov_toggle_panel"));
    app.key(Enter);
    assert_eq!(app.st.screen, Screen::Modules);
    assert!(app.on("cancel"));
    app.key(Right);
    assert!(app.on("confirm"));
    app.key(Left);
    assert!(app.on("cancel"));
    app.key(Enter);
    assert!(!app.ratcn.modal_is_open());
    assert!(app.st.module_run.is_none());

    // 3. Projects: toolbar, table, then right into the actions of the card.
    app.msg(Msg::SelectScreen(Screen::Projects));
    app.key(Down);
    assert!(app.on("proj_new"));
    app.key(Up);
    assert!(app.on("tab_1")); // the active tab, not the first
    app.key(Up);
    assert!(app.on("hdr_reload") || app.on("hdr_theme") || app.on("hdr_quit"));
    app.keys(&[Down, Down, Down]);
    assert!(app.on("proj_table"));
    app.key(Down);
    assert_eq!(app.st.proj_selected, Some(1)); // the cursor alone selects nothing
    app.key(Enter);
    assert_eq!(app.st.proj_selected, Some(2));
    app.key(Right);
    assert!(app.on("proj_edit"));
    app.key(Down);
    assert!(app.on("proj_toggle"));
    app.key(Right);
    assert!(app.on("proj_del"));
    app.keys(&[Left, Left]);
    assert!(app.on("proj_table"));

    // 4. Logs: an entry opens in full.
    app.msg(Msg::SelectScreen(Screen::Logs));
    app.st.focus = FocusState::intent(["log_audit_tab"]);
    app.draw();
    app.key(Up);
    assert!(app.on("tab_7"));
    app.keys(&[Down, Down]);
    assert!(app.on("audit_table"));
    app.key(Enter);
    assert!(app.text().contains("enabled: yes -> no"));
    app.key(Esc);
    assert!(!app.ratcn.modal_is_open());
}

#[test]
fn a_new_project_from_the_first_key_to_the_list() {
    use KeyCode::{Down, Enter, Right};
    let mut app = App::new(120, 36);
    app.msg(Msg::SelectScreen(Screen::Projects));
    app.keys(&[Down, Enter]);
    assert!(app.on("np_name"));
    app.type_text("wiki");
    app.key(Enter);
    assert!(app.on("np_up"));
    app.type_text("4000");
    app.key(Enter);
    assert!(app.on("np_domains"));
    assert!(app.text().contains("No domains"));
    app.type_text("wiki, w.example.org");
    assert!(
        app.text()
            .contains("Served at w.example.org, wiki.example.com")
    );
    app.key(Enter);
    assert!(app.on("np_pub"));
    app.key(Right);
    assert!(app.on("np_mtls"));
    app.key(Down);
    assert!(app.st.focus.path()[1].as_str().starts_with("grp_"));
    app.key(KeyCode::Char(' '));
    app.key(Down); // the second row of groups
    assert!(app.on("grp_billing"));
    app.key(Down);
    while !app.on("save") {
        app.key(Right);
    }
    app.key(Enter);
    let Some(Action::CreateProject(body)) = app.sent() else {
        panic!("nothing was sent");
    };
    assert_eq!(
        body["domains"],
        serde_json::json!(["w.example.org", "wiki.example.com"])
    );
    assert_eq!(body["upstream"], "127.0.0.1:4000");
    assert_eq!(body["groups"].as_array().unwrap().len(), 1);

    // While it is under way the form stays, and nothing is sent twice.
    assert!(app.text().contains("Working…"));
    app.keys(&[Enter, KeyCode::Esc]);
    assert!(app.sent().is_none() && app.ratcn.modal_is_open());

    // Refused: the form is back with the daemon's words and what was typed.
    app.failed(Kind::Other, "domain is already registered");
    assert!(app.text().contains("domain is already registered"));
    assert!(app.text().contains("127.0.0.1:4000"));
    app.key(Enter);
    assert!(app.sent().is_some());

    // Taken: it is selected as soon as the list has it.
    app.st.apply(
        Update::Acted(Ok(Outcome {
            toast: "Added".into(),
            select: Some(api::Select::Project(9)),
            ..Outcome::default()
        })),
        NOW,
    );
    assert!(app.st.modal.is_none());
    let mut s = sample();
    s.projects.push(project(9, "wiki", &["sudo"]));
    app.fetched(s);
    assert_eq!(app.st.proj_selected, Some(9));
}

#[test]
fn risky_edits_ask_and_go_back_to_the_form() {
    let mut app = App::new(120, 36);
    app.msg(Msg::ProjectSelect(1));
    app.msg(Msg::EditProject);
    app.st.focus = FocusState::intent([MODAL_ID, "ep_pub"]);
    app.draw();
    app.key(KeyCode::Char(' '));
    app.msg(Msg::ModalSubmit);
    let text = app.confirm_text().unwrap().to_string();
    assert!(
        text.contains("anybody could then manage this server"),
        "{text}"
    );
    assert!(app.on("cancel"));
    app.key(KeyCode::Esc);
    let Some(ActiveModal::Form(f)) = &app.st.modal else {
        panic!("the form is gone");
    };
    assert!(f.is_public());

    // Somebody else was faster: the form is of no use any more.
    app.msg(Msg::ModalSubmit);
    app.msg(Msg::ModalSubmit);
    assert!(matches!(app.sent(), Some(Action::EditProject { .. })));
    app.failed(
        Kind::Changed,
        "Somebody else changed this project meanwhile.",
    );
    assert!(matches!(&app.st.modal, Some(ActiveModal::Shown(_))));
    assert!(app.text().contains("Somebody else changed"));
}

#[test]
fn confirmations_say_what_stops_working() {
    let mut app = App::new(120, 36);
    app.msg(Msg::UserSelect(1));
    let cases: [(Msg, &[&str]); 7] = [
        (Msg::ToggleUser, &["alice", "2 SSO session(s)"]),
        (Msg::DeleteUser, &["mtls!,sso", "2 SSO session(s)"]),
        (Msg::RevokeCertificate, &["refused at once"]),
        (Msg::CaEmergency, &["alice"]),
        (
            Msg::DeleteProject,
            &["https://aegis.example.com", "web panel"],
        ),
        (
            Msg::ToggleProject,
            &["https://aegis.example.com", "web panel"],
        ),
        (
            Msg::DeleteGroup,
            &["alice", "Nobody can open aegis ", "web panel"],
        ),
    ];
    for (msg, parts) in cases {
        app.msg(msg);
        let text = app.confirm_text().expect("no confirmation").to_string();
        for p in parts {
            assert!(text.contains(p), "{p:?} is not in {text:?}");
        }
        assert!(app.on("cancel"));
        assert!(app.sent().is_none());
        app.key(KeyCode::Esc);
        assert!(!app.ratcn.modal_is_open());
    }
    // Finishing a CA rotation names who still needs a certificate.
    let mut s = sample();
    s.ca_keys[0].role = "retiring".into();
    s.retiring_users = vec!["alice".into()];
    app.fetched(s);
    app.msg(Msg::CaRotate);
    assert!(app.confirm_text().unwrap().contains("alice"));
}

#[test]
fn a_secret_shows_once() {
    let mut app = App::new(120, 36);
    app.msg(Msg::UserSelect(2));
    app.msg(Msg::Token); // there is one: revoke or replace?
    assert!(matches!(app.st.modal, Some(ActiveModal::Choice { .. })));
    app.msg(Msg::IssueToken);
    app.msg(Msg::ModalSubmit);
    assert!(
        app.sent()
            == Some(Action::IssueToken {
                user: "billing-bot".into(),
                replace: true,
                days: 0
            })
    );
    let secret = "aeg_4f8b031d_0123456789012345678901234567890123456789";
    app.st.apply(
        Update::Acted(Ok(Outcome {
            shown: Some(Shown {
                title: "API token".into(),
                body: format!("Shown only now:\n\n{secret}"),
                copy: Some(secret.into()),
            }),
            ..Outcome::default()
        })),
        NOW,
    );
    app.draw();
    assert!(app.on("copy") && app.text().contains(secret));
    app.key(KeyCode::Enter);
    assert_eq!(app.st.pending_clipboard.take().as_deref(), Some(secret));
    app.key(KeyCode::Esc);
    assert!(app.st.modal.is_none() && !app.text().contains(secret));

    // A password is never on the screen.
    app.msg(Msg::Password);
    app.type_text("hunter2hunter2");
    assert!(!app.text().contains("hunter2"));
}

#[test]
fn modules_run_as_commands_with_their_progress() {
    let mut app = App::new(120, 36);
    app.msg(Msg::SelectScreen(Screen::Modules));
    assert!(app.node("mod_install").is_none()); // core has no actions
    app.msg(Msg::ModuleSelect("tunnel".into()));
    assert!(app.node("mod_install").is_some());
    app.msg(Msg::ModuleSelect("sso".into()));
    assert!(app.node("mod_install").is_some() && app.node("mod_remove").is_none());
    app.msg(Msg::ModuleSelect("panel".into()));
    app.msg(Msg::RemoveModule);
    assert!(
        app.confirm_text()
            .unwrap()
            .contains("https://aegis.example.com stops")
    );
    app.st.outbox.clear();
    app.msg(Msg::ModalSubmit);
    let [Job::RunModule(args)] = &app.st.outbox[..] else {
        panic!("no command");
    };
    assert_eq!(args[..], ["modules", "remove", "panel", "--yes"]);
    app.st
        .apply(Update::ModuleLine("==> Stopping Web panel...".into()), NOW);
    app.draw();
    assert!(app.text().contains("Stopping Web panel"));
    // Out of the way, but still running: no second one, and quitting asks.
    app.key(KeyCode::Esc);
    app.msg(Msg::UpdateModule);
    assert_eq!(
        app.st.module_run.as_ref().unwrap().title,
        "Remove Web panel"
    );
    assert!(app.node("mod_progress").is_some());
    app.key(KeyCode::Char('q'));
    assert!(!app.st.should_quit && app.confirm_text().unwrap().contains("half done"));
    app.key(KeyCode::Esc);
    app.msg(Msg::ShowProgress);
    app.st
        .apply(Update::ModuleDone(Err("no docker here".into())), NOW);
    app.draw();
    assert!(app.text().contains("It failed: no docker here"));
    app.key(KeyCode::Enter);
    app.key(KeyCode::Char('q'));
    assert!(app.st.should_quit);
}

#[test]
fn fetches_that_began_before_a_change_do_not_count() {
    let mut app = App::new(100, 30);
    app.st.tick(Duration::from_secs(60)); // a fetch begins
    app.msg(Msg::UserSelect(3));
    app.msg(Msg::DeleteUser);
    app.msg(Msg::ModalSubmit);
    assert!(app.sent().is_some());
    let mut after = sample();
    after.users.pop();
    app.st.apply(Update::Acted(Ok(Outcome::default())), NOW);
    app.fetched(after.clone()); // of the old fetch; whatever it says is dropped
    assert_eq!(app.st.store.users.len(), 3);
    app.st.tick(NOW);
    assert!(app.st.outbox.iter().any(|j| matches!(j, Job::Refresh)));
    app.fetched(after);
    // The deleted user was selected; the first one is now.
    assert_eq!(app.st.user_selected, Some(1));
    assert_eq!(app.st.user_cursor, Some(TableCursor::Row(1)));
}

#[test]
fn focus_moves_off_controls_that_are_gone() {
    let mut app = App::new(100, 30);
    app.msg(Msg::SelectScreen(Screen::Users));
    app.st.focus = FocusState::intent(["usr_logout"]);
    app.draw();
    assert!(app.on("usr_logout"));
    let mut s = sample();
    s.users[0].sessions = 0;
    app.fetched(s);
    app.draw();
    assert!(app.on("usr_table"));
    app.fetched(Store::default());
    app.draw();
    assert!(app.on("usr_table") || app.on("usr_new"));
    app.key(KeyCode::Up);
    assert!(app.on("usr_new") || app.on("tab_2"));
}

#[test]
fn hover_and_drag_leave_a_single_accent() {
    let left = MouseButton::Left;
    let mut app = App::new(120, 36);
    app.msg(Msg::SelectScreen(Screen::Users));
    let (tab3, tab4) = (app.rect("tab_3"), app.rect("tab_4"));
    let at = |r: Rect| (r.x + 1, r.y);

    // Hovering moves the cursor without switching screens.
    app.mouse(MouseKind::Moved, at(tab3));
    assert!(app.on("tab_3"));
    assert_eq!(app.st.screen, Screen::Users);
    // Case 1: press on one tab, release on another.
    app.mouse(MouseKind::Down(left), at(tab3));
    app.mouse(MouseKind::Moved, at(tab4));
    app.mouse(MouseKind::Drag(left), at(tab4));
    assert!(app.on("tab_3"));
    app.mouse(MouseKind::Up(left), at(tab4));
    assert!(app.on("tab_3") && app.accented(tab3) && !app.accented(tab4));
    // Case 2: right click.
    app.mouse(MouseKind::Down(MouseButton::Right), at(tab4));
    app.mouse(MouseKind::Up(MouseButton::Right), at(tab4));
    assert!(app.st.mouse_drag == MouseDrag::None);
    assert!(app.on("tab_3") && !app.accented(tab4));
    // Case 2b: a drag that starts on nothing, 2c: one without a start.
    app.mouse(MouseKind::Down(left), (119, 35));
    app.mouse(MouseKind::Drag(left), at(tab4));
    assert!(app.accented(tab3) && !app.accented(tab4));
    app.mouse(MouseKind::Up(left), at(tab4));
    app.mouse(MouseKind::Drag(left), at(tab4));
    assert!(app.on("tab_3") && !app.accented(tab4));

    // Case 3: scrolling over a table that has no focus.
    app.msg(Msg::SelectScreen(Screen::Projects));
    app.st.focus = FocusState::intent(["proj_new"]);
    app.draw();
    let (new, table) = (app.rect("proj_new"), app.rect("proj_table"));
    app.mouse(
        MouseKind::Scroll(ScrollDirection::Down),
        (table.x + 2, table.y + 2),
    );
    assert!(app.on("proj_new") && app.accented(new) && !app.accented(table));

    // Case 4: a dialog closes under the pointer.
    app.msg(Msg::NewProject);
    let cancel = app.rect("cancel");
    app.mouse(MouseKind::Down(left), at(cancel));
    app.mouse(MouseKind::Up(left), at(cancel));
    assert!(!app.ratcn.modal_is_open());
    assert!(app.on("proj_new") && app.accented(new) && !app.accented(table));

    // Rows are hit, headers and the space below are not.
    app.msg(Msg::SelectScreen(Screen::Modules));
    let node = app.node("ext_table").unwrap();
    assert_eq!(node.hit_rect.y, node.rect.y + 2);
    assert_eq!(node.hit_rect.height, 2);
    app.mouse(MouseKind::Moved, (node.rect.x + 2, node.hit_rect.y + 1));
    assert!(app.on("ext_table"));
}

#[test]
fn every_form_fits_a_small_screen() {
    let forms = [
        Msg::NewProject,
        Msg::EditProject,
        Msg::NewUser,
        Msg::EditUser,
        Msg::IssueCertificate,
        Msg::IssueToken,
        Msg::SetPassword,
        Msg::NewGroup,
        Msg::EditGroup,
        Msg::CaExport,
        Msg::SsoButton,
        Msg::LogPolicy,
        Msg::Backup,
        Msg::AddDomain,
        Msg::EditDomain,
        Msg::EditAddresses,
        Msg::AddServer,
        Msg::InstallTunnel,
    ];
    for (w, h) in [(60u16, 20u16), (80, 24), (120, 36)] {
        for (error, sso) in [(false, "off"), (true, "active")] {
            for open in &forms {
                let mut app = App::new(w, h);
                let mut s = sample();
                s.status.sso.state = sso.into();
                for i in 1..=7 {
                    let name = format!("extra{i}");
                    s.groups.push(Group {
                        name,
                        ..Group::default()
                    });
                }
                s.servers.servers = vec![server("home", "connected")];
                app.fetched(s);
                app.msg(open.clone());
                let Some(ActiveModal::Form(f)) = &mut app.st.modal else {
                    panic!("no form");
                };
                if error {
                    f.error = Some("Something is wrong with this. ".repeat(6));
                }
                let (title, ids) = (f.title.clone(), {
                    let inputs = f.inputs.iter().map(|i| i.id);
                    let checks = f.checks.iter().map(|c| c.id);
                    let extra = f.extra.iter().map(|e| e.0);
                    let picks = f.pickers.iter().map(|p| p.id);
                    let ids: Vec<&str> = inputs
                        .chain(picks)
                        .chain(checks)
                        .chain(extra)
                        .chain(["cancel", "save"])
                        .collect();
                    ids
                });
                let has_groups = f.groups.is_some();
                app.draw();
                let mut rects: Vec<Rect> = Vec::new();
                for id in ids {
                    let r = app
                        .node(id)
                        .unwrap_or_else(|| panic!("no {id} in {title} at {w}x{h}"))
                        .rect;
                    assert!(r.right() < w && r.bottom() < h, "{id} at {w}x{h}: {r:?}");
                    assert!(rects.iter().all(|o| !o.intersects(r)), "{id} in {title}");
                    rects.push(r);
                }
                if error {
                    assert!(app.text().contains("Something is wrong"), "{title} {w}x{h}");
                }
                if has_groups {
                    // Every group can be reached.
                    let mut seen = std::collections::HashSet::new();
                    for _ in 0..6 {
                        let nodes = app.nav.nodes.borrow().clone();
                        for n in nodes {
                            let id = n.path.last().unwrap().as_str().to_string();
                            if id.starts_with("grp_") && n.path.len() == 2 {
                                assert!(rects.iter().all(|r| !r.intersects(n.rect)), "{id}");
                                seen.insert(id);
                            }
                        }
                        app.msg(Msg::FormNextGroups);
                    }
                    assert_eq!(seen.len(), 11, "{title} at {w}x{h}");
                }
            }
        }
    }
}

#[test]
fn arrows_leave_an_input_only_at_its_edge() {
    let mut app = App::new(120, 36);
    app.msg(Msg::EditProject);
    assert!(app.on("ep_name"));
    app.key(KeyCode::Right); // the caret starts at the end
    assert!(app.on("ep_up"));
    app.key(KeyCode::Left);
    assert!(app.on("ep_up")); // moved the caret
    app.key(KeyCode::Home);
    app.key(KeyCode::Left);
    assert!(app.on("ep_name"));
}

#[test]
fn the_theme_is_saved() {
    let mut app = App::new(80, 24);
    app.key(KeyCode::Char('t'));
    assert_eq!(config::load_theme(&app._dir.0), app.st.theme_choice);
}

#[test]
fn cells_are_cut_with_an_ellipsis() {
    let cut = trunc_cell("Web panel & full server operators", 16);
    assert_eq!(cut, "Web panel & ful…");
    assert_eq!(trunc_cell("short", 16), "short");
}

#[test]
fn domains_say_what_to_do() {
    use KeyCode::{Down, Enter, Esc};
    for (w, h) in [(60, 20), (120, 36)] {
        let mut app = App::new(w, h);
        app.key(KeyCode::Char('5'));
        assert_eq!(app.st.screen, Screen::Domains);
        assert!(app.text().contains("example.org") && app.text().contains("203.0.113.5"));
        assert!(app.node("dom_remove").is_none()); // the primary one stays
        app.st.focus = FocusState::intent(["host_table"]);
        app.draw();
        app.key(Enter); // problems come first
        let text = app.text();
        assert!(
            text.contains("Make an A record for vault.example.com"),
            "{text}"
        );
        app.key(Esc);

        // Removing: not while a project uses it.
        app.msg(Msg::DomainSelect("example.org".into()));
        assert!(app.node("dom_remove").is_some());
        assert!(app.text().contains("does not accept"), "{}", app.text());
        app.msg(Msg::RemoveDomain);
        assert!(app.confirm_text().unwrap().contains("Cloudflare token"));
        app.key(Esc);
        let mut s = sample();
        s.projects[1].domains = vec!["grafana.example.com".into(), "g.example.org".into()];
        app.fetched(s);
        app.msg(Msg::RemoveDomain);
        assert!(app.confirm_text().is_none());
        let Some(ActiveModal::Shown(said)) = &app.st.modal else {
            panic!("nothing said");
        };
        assert!(said.body.contains("g.example.org (grafana)"));
        app.key(Esc);

        // Typing a token means Cloudflare; the token is never on the screen.
        app.msg(Msg::AddDomain);
        app.type_text("new.example");
        app.keys(&[Down, Down]);
        assert!(app.on("dm_token"));
        app.type_text("cf-secret");
        assert!(!app.text().contains("cf-secret"));
        app.msg(Msg::ModalSubmit);
        assert!(matches!(
            app.sent(),
            Some(Action::SaveDomain { cloudflare: true, token: Some(t), .. }) if t == "cf-secret"
        ));
    }
}

#[test]
fn the_dns_is_asked_in_the_background_and_on_request() {
    let mut app = App::empty(100, 30);
    app.fetched(sample());
    let asked = |app: &mut App, now: u64| {
        app.st.tick(Duration::from_secs(now));
        app.st.outbox.drain(..).find_map(|j| match j {
            Job::Domains { check } => Some(check),
            _ => None,
        })
    };
    assert_eq!(asked(&mut app, 1), Some(false));
    assert_eq!(asked(&mut app, 2), None); // one at a time
    app.st.apply(Update::Domains(Ok(domains())), NOW);
    assert_eq!(asked(&mut app, 60), None);
    assert!(app.st.store.domains.is_some());
    app.fetched(sample()); // they outlive the next fetch of the rest
    assert!(app.st.store.domains.is_some());
    // What does not lead here is on the Overview.
    assert!(app.text().contains("vault.example.com leads nowhere"));
    app.key(KeyCode::Char('5'));
    app.key(KeyCode::Char('r'));
    assert_eq!(asked(&mut app, 61), Some(true));
    app.st.apply(Update::Domains(Ok(domains())), NOW);
    // A project with a new address.
    let mut s = sample();
    s.projects[0].domains = vec!["aegis.example.com".into(), "a.example.org".into()];
    app.fetched(s);
    assert_eq!(asked(&mut app, 62), Some(false));
}

#[test]
fn a_removed_domain_leaves_the_list() {
    let mut app = App::new(100, 30);
    app.key(KeyCode::Char('5'));
    app.st.check_domains = true;
    app.st.tick(NOW); // a look at the DNS begins
    app.msg(Msg::DomainSelect("example.org".into()));
    app.msg(Msg::RemoveDomain);
    app.msg(Msg::ModalSubmit);
    assert!(matches!(app.sent(), Some(Action::RemoveDomain { .. })));
    app.st.apply(Update::Acted(Ok(Outcome::default())), NOW);
    app.st.apply(Update::Domains(Ok(domains())), NOW); // it still has the domain
    app.st.tick(NOW);
    let again = |j: &Job| matches!(j, Job::Domains { check: false });
    assert!(app.st.outbox.iter().any(again));
}

#[test]
fn a_server_joins() {
    for (w, h) in [(60, 20), (120, 36)] {
        let mut app = App::new(w, h);
        app.key(KeyCode::Char('6'));
        assert!(app.node("srv_add").is_none()); // the tunnel comes first
        app.msg(Msg::InstallTunnel);
        assert_eq!(app.st.screen, Screen::Modules);
        assert!(app.on("mi_port"));
        app.key(KeyCode::Esc);

        let mut s = sample();
        s.servers.tunnel.enabled = true;
        s.servers.tunnel.running = true;
        app.fetched(s.clone());
        app.key(KeyCode::Char('6'));
        app.msg(Msg::AddServer);
        app.type_text("home");
        app.msg(Msg::ModalSubmit);
        assert!(
            app.sent()
                == Some(Action::ServerToken {
                    name: "home".into(),
                    again: false
                })
        );
        let command = format!(
            "curl -fsSL https://x/i.sh | sudo bash -s -- aegis-join-{}",
            "Ab3_".repeat(150)
        );
        app.st.apply(
            Update::Acted(Ok(Outcome {
                join: Some(JoinCommand {
                    server: "home".into(),
                    command: command.clone(),
                    expires: "2099-01-01T12:00:00Z".into(),
                }),
                select: Some(api::Select::Server("home".into())),
                ..Outcome::default()
            })),
            NOW,
        );
        app.draw();
        // The whole command is there, from the first column on.
        let text = app.text();
        let shown: Vec<&str> = text.lines().map(str::trim_end).collect();
        let first = shown.iter().position(|l| l.starts_with("curl")).unwrap();
        let mut whole = String::new();
        for l in &shown[first..] {
            whole.push_str(l.trim_end_matches('\\'));
            if !l.ends_with('\\') {
                break;
            }
        }
        assert_eq!(whole, command);
        assert!(text.contains("Waiting for home") && text.contains("2099-01-01 12:00"));
        assert!(app.on("join_copy"));
        app.key(KeyCode::Enter);
        assert_eq!(app.st.pending_clipboard.take(), Some(command));
        app.key(KeyCode::Char('1')); // no way out by accident
        assert!(app.st.join.is_some());

        // Connected as before is not yet joined with this command.
        let mut before = server("home", "connected");
        before.join_expires = Some("2099-01-01T12:00:00Z".into());
        app.st.store.servers.servers = vec![before];
        app.draw();
        assert!(app.text().contains("Waiting for home"));

        // It joins while we look.
        app.st.tick(NOW);
        assert!(app.st.outbox.iter().any(|j| matches!(j, Job::Servers)));
        s.servers.servers = vec![server("home", "connected")];
        app.st.apply(Update::Servers(Ok(s.servers.clone())), NOW);
        app.draw();
        assert!(app.text().contains("home is connected"));
        app.key(KeyCode::Esc);
        assert!(app.st.join.is_none() && !app.text().contains("aegis-join"));
        app.fetched(s);
        assert_eq!(app.st.srv_selected.as_deref(), Some("home"));
        assert!(app.text().contains("Connected"));
    }
}

#[test]
fn a_server_in_use_stays() {
    let mut app = App::new(120, 36);
    let mut s = sample();
    s.servers.tunnel.enabled = true;
    let mut home = server("home", "offline");
    home.projects.push(ServerProject {
        name: "Wiki".into(),
        upstream: "127.0.0.1:80".into(),
        error: "connection refused".into(),
    });
    s.servers.servers = vec![home, server("lab", "waiting")];
    app.fetched(s);
    assert!(app.text().contains("Server home is offline"));
    app.key(KeyCode::Char('6'));
    app.msg(Msg::ServerSelect("home".into()));
    assert!(app.text().contains("connection refused"));
    app.msg(Msg::RemoveServer);
    assert!(app.confirm_text().is_none() && app.text().contains("Move or remove them first"));
    app.key(KeyCode::Esc);
    app.msg(Msg::ServerToken);
    assert!(
        app.confirm_text()
            .unwrap()
            .contains("until the new command is used")
    );
    app.key(KeyCode::Esc);
    app.msg(Msg::ServerSelect("lab".into()));
    app.msg(Msg::RemoveServer);
    app.msg(Msg::ModalSubmit);
    assert!(app.sent() == Some(Action::RemoveServer { name: "lab".into() }));
}
