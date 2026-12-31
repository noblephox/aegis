//! Overview: counts, what needs attention, the server and its CA.

use ratatui::{
    layout::{Constraint, Layout, Rect},
    style::{Modifier, Style},
    text::{Line, Span},
    widgets::{Paragraph, Wrap},
};
use ratcn::{ButtonVariant, Theme, runtime::DeclareCtx};

use crate::{
    model::{Server, ServerList, User, expired},
    time,
};

use super::{
    nav::{NavMap, nav_comp},
    state::{AppState, Msg},
    style::*,
};

pub fn declare_overview(
    ctx: &mut DeclareCtx<'_, AppState, Msg>,
    nav: &NavMap,
    area: Rect,
    theme: &Theme,
) {
    let st = ctx.state();
    let compact_h = area.height < 22;
    let [kpi_row, mid_row, ca_row] = Layout::vertical([
        Constraint::Length(if compact_h { 4 } else { 5 }),
        Constraint::Min(if compact_h { 6 } else { 9 }),
        Constraint::Length(if compact_h { 5 } else { 8 }),
    ])
    .margin(if compact_h { 0 } else { 1 })
    .areas(area);

    let kpis = Layout::horizontal([
        Constraint::Ratio(1, 4),
        Constraint::Ratio(1, 4),
        Constraint::Ratio(1, 4),
        Constraint::Ratio(1, 4),
    ])
    .spacing(1)
    .split(kpi_row);

    let protected = st.store.projects.iter().filter(|p| !p.is_public()).count();
    let public = st.store.projects.len() - protected;
    let count = |has: fn(&User) -> bool| st.store.users.iter().filter(|u| has(u)).count();
    let active_certs = count(|u| u.mtls.is_some());
    let active_toks = count(|u| u.token.is_some());
    let active_sso = count(|u| u.sso.is_some());
    let active_sess = st.store.sessions();
    let status = &st.store.status;
    let sso = &status.sso;

    let narrow_title = kpi_row.width < 70;
    let compact_sub = kpi_row.width < 100 || compact_h;
    let kpi_inner_w = (kpi_row.width.saturating_sub(3) / 4).saturating_sub(2) as usize;
    let cards = [
        (
            "Projects",
            format!("{}", st.store.projects.len()),
            if compact_sub {
                format!("{protected}p/{public}u/{}e", st.store.external_sites.len())
            } else {
                format!(
                    "{protected} prot · {public} pub · {} ext",
                    st.store.external_sites.len()
                )
            },
        ),
        (
            if narrow_title {
                "Users"
            } else {
                "Users & Groups"
            },
            format!("{}", st.store.users.len()),
            if compact_sub {
                format!("{} groups", st.store.groups.len())
            } else {
                format!("{} groups configured", st.store.groups.len())
            },
        ),
        (
            if narrow_title { "Creds" } else { "Credentials" },
            format!("{}", active_certs + active_toks + active_sso),
            if compact_sub {
                format!("{active_certs}m/{active_toks}t/{active_sso}s")
            } else {
                format!("{active_certs} mTLS · {active_toks} token · {active_sso} SSO")
            },
        ),
        (
            "SSO Mode",
            if sso.is_active() {
                format!("{active_sess} sess")
            } else {
                "Basic".to_string()
            },
            if sso.is_on() {
                if compact_sub {
                    trunc_cell(&sso.host, kpi_inner_w)
                } else if sso.is_active() {
                    format!("Portal: {}", sso.host)
                } else {
                    format!("Waiting for {}", sso.host)
                }
            } else if compact_sub {
                "Basic Auth".to_string()
            } else {
                "HTTP Basic Auth fallback".to_string()
            },
        ),
    ];
    let primary_fg = solve_readable_fg(theme.primary, theme.surface, theme);
    let warn_fg = solve_readable_fg(theme.warning, theme.surface, theme);
    let danger_fg = solve_readable_fg(theme.destructive, theme.surface, theme);

    for (idx, (title, val, sub)) in cards.into_iter().enumerate() {
        let content = vec![
            Line::styled(
                val,
                Style::default().fg(primary_fg).add_modifier(Modifier::BOLD),
            ),
            Line::styled(sub, Style::default().fg(theme.muted_foreground)),
        ];
        ctx.paint_widget(
            Paragraph::new(content)
                .wrap(Wrap { trim: true })
                .block(card_block(title, theme, false)),
            kpis[idx],
        );
    }

    let [services_col, attn_col] =
        Layout::horizontal([Constraint::Percentage(55), Constraint::Percentage(45)])
            .spacing(1)
            .areas(mid_row);

    let srv_focused =
        st.focus.contains_path(["ov_toggle_sso"]) || st.focus.contains_path(["ov_toggle_panel"]);
    ctx.paint_widget(card_block("Server", theme, srv_focused), services_col);
    let inner_srv = Rect::new(
        services_col.x + 2,
        services_col.y + 1,
        services_col.width.saturating_sub(4),
        services_col.height.saturating_sub(2),
    );
    let [srv_text, srv_btns] =
        Layout::vertical([Constraint::Min(4), Constraint::Length(1)]).areas(inner_srv);

    let sso_status = match sso.state.as_str() {
        "active" => format!("https://{} -> 127.0.0.1:{}", sso.host, sso.portal_port),
        "waiting" => format!("https://{} does not answer yet", sso.host),
        _ => "Not installed (browser's password prompt)".to_string(),
    };
    let panel_at = if status.panel_domain.is_empty() {
        "no domain".to_string()
    } else {
        format!("https://{}", status.panel_domain)
    };
    let panel_status = if status.panel_project_id == 0 {
        "Not installed".to_string()
    } else {
        let access = match (status.panel_auth.as_str(), status.panel_group.as_str()) {
            _ if !status.panel_enabled => "disabled".to_string(),
            ("public", _) => "public".to_string(),
            (_, "") => "no group: nobody gets in".to_string(),
            (auth, group) => format!("{auth}; group {group}"),
        };
        format!("{panel_at} ({access})")
    };
    let (caddy, caddy_fg) = if !status.caddy_reachable {
        ("Not reachable", danger_fg)
    } else if status.caddy_sync.state == "waiting" {
        ("Behind: sites follow older settings", warn_fg)
    } else {
        ("Connected, in step", primary_fg)
    };

    let compact_srv = srv_text.width < 36;
    let srv_lines = if compact_srv {
        let max_v = srv_text.width.saturating_sub(8) as usize;
        let sso_short = match sso.state.as_str() {
            "active" => format!("On ({})", sso.host),
            "waiting" => format!("Waiting ({})", sso.host),
            _ => "Basic Auth".to_string(),
        };
        let panel_short = if status.panel_project_id == 0 {
            "Not installed".to_string()
        } else if status.panel_enabled {
            format!("On ({})", panel_at.trim_start_matches("https://"))
        } else {
            format!("Off ({})", panel_at.trim_start_matches("https://"))
        };
        vec![
            Line::from(vec![
                Span::styled("Domain: ", Style::default().fg(theme.muted_foreground)),
                Span::raw(trunc_cell(&status.domain, max_v)),
            ]),
            Line::from(vec![
                Span::styled("Caddy:  ", Style::default().fg(theme.muted_foreground)),
                Span::styled(trunc_cell(caddy, max_v), Style::default().fg(caddy_fg)),
            ]),
            Line::from(vec![
                Span::styled("SSO:    ", Style::default().fg(theme.muted_foreground)),
                Span::raw(trunc_cell(&sso_short, max_v)),
            ]),
            Line::from(vec![
                Span::styled("Panel:  ", Style::default().fg(theme.muted_foreground)),
                Span::raw(trunc_cell(&panel_short, max_v)),
            ]),
        ]
    } else {
        vec![
            Line::from(vec![
                Span::styled(
                    "Domain:       ",
                    Style::default().fg(theme.muted_foreground),
                ),
                Span::raw(status.domain.clone()),
            ]),
            Line::from(vec![
                Span::styled(
                    "Caddy:        ",
                    Style::default().fg(theme.muted_foreground),
                ),
                Span::styled(caddy, Style::default().fg(caddy_fg)),
            ]),
            Line::from(vec![
                Span::styled(
                    "SSO Portal:   ",
                    Style::default().fg(theme.muted_foreground),
                ),
                Span::raw(sso_status),
            ]),
            Line::from(vec![
                Span::styled(
                    "Web Panel:    ",
                    Style::default().fg(theme.muted_foreground),
                ),
                Span::raw(panel_status),
            ]),
        ]
    };
    ctx.paint_widget(
        Paragraph::new(srv_lines).wrap(Wrap { trim: true }),
        srv_text,
    );

    let narrow_srv = srv_btns.width < 39;
    let [b1, _, b2, _] = Layout::horizontal([
        Constraint::Length(14),
        Constraint::Length(1),
        Constraint::Length(if narrow_srv { 15 } else { 19 }),
        Constraint::Min(0),
    ])
    .areas(srv_btns);
    let sso_btn_lbl = if sso.is_on() {
        "SSO Settings"
    } else {
        "Install SSO"
    };
    let has_panel = status.panel_project_id != 0;
    let panel_btn_lbl = match (has_panel, narrow_srv) {
        (true, true) => "Remove Panel",
        (true, false) => "Remove Web Panel",
        (false, true) => "Install Panel",
        (false, false) => "Install Web Panel",
    };
    nav_comp(
        ctx,
        nav,
        2,
        "ov_toggle_sso",
        styled_button(sso_btn_lbl, ButtonVariant::Secondary).on_press(|| Msg::SsoButton),
        b1,
    );
    nav_comp(
        ctx,
        nav,
        2,
        "ov_toggle_panel",
        styled_button(
            panel_btn_lbl,
            if has_panel {
                ButtonVariant::Destructive
            } else {
                ButtonVariant::Secondary
            },
        )
        .on_press(|| Msg::PanelButton),
        b2,
    );

    let mut alerts: Vec<Line<'static>> = attention(st)
        .into_iter()
        .map(|(level, text)| {
            let (mark, fg) = match level {
                Level::Danger => ("! ", danger_fg),
                Level::Warning => ("▲ ", warn_fg),
                Level::Note => ("• ", theme.muted_foreground),
            };
            Line::from(vec![
                Span::styled(mark, Style::default().fg(fg)),
                Span::raw(text),
            ])
        })
        .collect();
    let room = usize::from(attn_col.height.saturating_sub(2)).max(1);
    if alerts.len() > room {
        let more = alerts.len() - (room - 1);
        alerts.truncate(room - 1);
        alerts.push(Line::styled(
            format!("… and {more} more"),
            Style::default().fg(theme.muted_foreground),
        ));
    }
    if alerts.is_empty() {
        alerts.push(Line::styled(
            "✓ All clear: nothing expires soon, nobody is locked out.",
            Style::default().fg(primary_fg),
        ));
    }
    ctx.paint_widget(
        Paragraph::new(alerts)
            .wrap(Wrap { trim: true })
            .block(card_block("Needs Attention", theme, false)),
        attn_col,
    );

    // Root CA card
    let ca_focused = st.focus.contains_path(["ca_export"])
        || st.focus.contains_path(["ca_rotate"])
        || st.focus.contains_path(["ca_emerg"]);
    ctx.paint_widget(
        card_block("Server Root CA (ECDSA P-256)", theme, ca_focused),
        ca_row,
    );
    let inner_ca = Rect::new(
        ca_row.x + 2,
        ca_row.y + 1,
        ca_row.width.saturating_sub(4),
        ca_row.height.saturating_sub(2),
    );
    let [ca_text, ca_btns] =
        Layout::vertical([Constraint::Min(1), Constraint::Length(1)]).areas(inner_ca);
    let compact_ca = inner_ca.width < 68;
    let fp_len = if inner_ca.width < 82 { 14 } else { 20 };
    let ca_lines: Vec<Line<'static>> = st
        .store
        .ca_keys
        .iter()
        .map(|k| {
            let role_style = if k.role == "active" {
                Style::default().fg(primary_fg).add_modifier(Modifier::BOLD)
            } else {
                Style::default().fg(warn_fg)
            };
            let rest = if compact_ca {
                format!(
                    "{} fp {} exp {}",
                    trunc_cell(&k.serial, 9),
                    trunc_cell(&k.fingerprint, 9),
                    time::date(&k.not_after)
                )
            } else {
                format!(
                    "serial {}  fp {}  expires {}",
                    k.serial,
                    trunc_cell(&k.fingerprint, fp_len),
                    time::date(&k.not_after)
                )
            };
            Line::from(vec![
                Span::styled(format!("[{}] ", k.role), role_style),
                Span::raw(rest),
            ])
        })
        .collect();
    ctx.paint_widget(Paragraph::new(ca_lines).wrap(Wrap { trim: true }), ca_text);

    let has_retiring = st.store.ca_keys.iter().any(|k| k.role == "retiring");
    let [cb1, _, cb2, _, cb3, _] = Layout::horizontal([
        Constraint::Length(15),
        Constraint::Length(1),
        Constraint::Length(17),
        Constraint::Length(1),
        Constraint::Length(18),
        Constraint::Min(0),
    ])
    .areas(ca_btns);
    nav_comp(
        ctx,
        nav,
        3,
        "ca_export",
        styled_button("Export ca.pem", ButtonVariant::Secondary).on_press(|| Msg::CaExport),
        cb1,
    );
    // Single stable ChildId `"ca_rotate"` so focus is never stranded when toggling between
    // Graceful Rotate and Finish Rotation!
    if has_retiring {
        nav_comp(
            ctx,
            nav,
            3,
            "ca_rotate",
            styled_button("Finish Rotation", ButtonVariant::Destructive).on_press(|| Msg::CaRotate),
            cb2,
        );
    } else {
        nav_comp(
            ctx,
            nav,
            3,
            "ca_rotate",
            styled_button("Graceful Rotate", ButtonVariant::Secondary).on_press(|| Msg::CaRotate),
            cb2,
        );
    }
    nav_comp(
        ctx,
        nav,
        3,
        "ca_emerg",
        styled_button("Emergency Rotate", ButtonVariant::Destructive).on_press(|| Msg::CaEmergency),
        cb3,
    );
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Level {
    Danger,
    Warning,
    Note,
}

const SOON_DAYS: i64 = 14;

/// What somebody should look at, the most serious first.
fn attention(st: &AppState) -> Vec<(Level, String)> {
    let mut out = Vec::new();
    let status = &st.store.status;
    let now = time::now();
    // Something with a date: gone, or about to go.
    let mut dated = |what: String, at: &str, within: i64, lost: Level| {
        if expired(at) {
            out.push((lost, format!("{what} expired {}", time::date(at))));
        } else if let Some(t) = time::parse(at).filter(|t| *t - now < within * time::DAY) {
            let left = (t - now) / time::DAY;
            out.push((
                Level::Warning,
                format!("{what} expires {} ({left}d left)", time::date(at)),
            ));
        }
    };
    for k in &st.store.ca_keys {
        dated(
            format!("The {} CA", k.role),
            &k.not_after,
            90,
            Level::Danger,
        );
    }
    for u in st.store.users.iter().filter(|u| u.enabled) {
        let name = &u.username;
        if let Some(c) = &u.mtls {
            let what = format!("{name}'s certificate");
            dated(what, &c.not_after, SOON_DAYS, Level::Warning);
        }
        if let Some(at) = u.token.as_ref().and_then(|t| t.expires_at.as_ref()) {
            dated(format!("{name}'s token"), at, SOON_DAYS, Level::Warning);
        }
    }
    for d in st.store.domains.iter().flat_map(|l| &l.domains) {
        if let Some(c) = d
            .certificate
            .as_ref()
            .filter(|c| d.certs_at_cloudflare() && c.state == "failed")
        {
            out.push((
                Level::Danger,
                format!("{} gets no certificate: {}", d.name, c.detail),
            ));
        }
    }
    if !status.caddy_reachable {
        out.push((Level::Danger, "Caddy cannot be reached".to_string()));
    }
    if status.caddy_sync.state == "waiting" {
        out.push((
            Level::Danger,
            format!(
                "Caddy has not taken the last change: {}",
                status.caddy_sync.reason
            ),
        ));
    }
    if status.sso.is_active() && !status.sso.reason.is_empty() {
        out.push((
            Level::Danger,
            format!(
                "Nobody can sign in with SSO: {} Run: sudo aegis modules install sso",
                status.sso.reason
            ),
        ));
    }
    if status.sso.state == "waiting" {
        out.push((
            Level::Warning,
            format!("The SSO portal does not answer yet. {}", status.sso.reason),
        ));
    }
    if st.store.ca_keys.iter().any(|k| k.role == "retiring") {
        let text = match st.store.retiring_users.len() {
            0 => "CA rotation can be finished: nobody uses the old CA".to_string(),
            n => format!("CA rotation: {n} user(s) still need a new certificate"),
        };
        out.push((Level::Warning, text));
    }
    for p in &st.store.projects {
        if !p.enabled {
            out.push((Level::Note, format!("Project {} is disabled", p.name)));
        } else if p.domains.is_empty() {
            let text = format!("{} has no domains: Caddy does not serve it", p.name);
            out.push((Level::Note, text));
        } else if !p.is_public() && p.groups.is_empty() {
            let text = format!("{} has no group: nobody can open it", p.name);
            out.push((Level::Danger, text));
        } else if !p.anyone_can_sign_in(&st.store.users) {
            let text = format!(
                "Nobody in {} has a credential for {} ({})",
                p.groups.join(", "),
                p.name,
                p.auth_summary()
            );
            out.push((Level::Warning, text));
        }
    }
    let ServerList { tunnel, servers } = &st.store.servers;
    let used = |s: &&Server| !s.projects.is_empty();
    if !tunnel.error.is_empty() && !servers.is_empty() {
        out.push((Level::Danger, tunnel.error.clone()));
    } else {
        for s in servers
            .iter()
            .filter(used)
            .filter(|s| s.state != "connected")
        {
            let on: Vec<&str> = s.projects.iter().map(|p| p.name.as_str()).collect();
            out.push((
                Level::Danger,
                format!(
                    "Server {} is {}: {} cannot be reached",
                    s.name,
                    s.state,
                    on.join(", ")
                ),
            ));
        }
    }
    for s in servers.iter().filter(|s| s.state == "connected") {
        for p in s.projects.iter().filter(|p| !p.error.is_empty()) {
            out.push((
                Level::Warning,
                format!("{} on {}: {}", p.name, s.name, p.error),
            ));
        }
    }
    // From the last look at the DNS, which may be some minutes old.
    let hosts = st.store.domains.iter().flat_map(|l| l.hosts());
    let bad: Vec<_> = hosts.filter(|h| h.is_problem()).collect();
    if bad.len() > 2 {
        let text = format!("{} names do not lead here: see Domains", bad.len());
        out.push((Level::Danger, text));
    } else {
        for h in bad {
            let what = match h.state.as_str() {
                "missing" => "leads nowhere",
                "wrong" => "leads to another server",
                _ => "could not be set at Cloudflare",
            };
            out.push((Level::Danger, format!("{} {what}: see Domains", h.host)));
        }
    }
    for u in st.store.users.iter().filter(|u| !u.enabled) {
        out.push((Level::Note, format!("User {} is disabled", u.username)));
    }
    out.sort_by_key(|(level, _)| *level);
    out
}
