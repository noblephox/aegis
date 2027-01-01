//! Servers: this machine, and others whose apps can be projects here.

use ratatui::{
    layout::{Constraint, Layout, Rect},
    style::{Modifier, Style},
    text::{Line, Span},
    widgets::{Cell, Clear, Paragraph, Row, Wrap},
};
use ratcn::{ButtonVariant, ListItem, Table, Theme, runtime::DeclareCtx};

use crate::{model::Server, time};

use super::{
    modals::wrap,
    nav::{NavMap, nav_comp, nav_table_comp},
    state::{AppState, Msg},
    style::*,
};

const HERE: &str = "this machine";

pub fn declare_servers(
    ctx: &mut DeclareCtx<'_, AppState, Msg>,
    nav: &NavMap,
    area: Rect,
    theme: &Theme,
) {
    let tight = area.width < 70 || area.height < 20;
    let gap = u16::from(!tight);
    let [toolbar, body] = Layout::vertical([Constraint::Length(1), Constraint::Min(8)])
        .margin(gap)
        .spacing(gap)
        .areas(area);
    let tunnel = ctx.state().store.servers.tunnel.clone();
    let [button, _, hint] = Layout::horizontal([
        Constraint::Length(16),
        Constraint::Length(1),
        Constraint::Min(0),
    ])
    .areas(toolbar);
    if tunnel.enabled {
        nav_comp(
            ctx,
            nav,
            2,
            "srv_add",
            styled_button("+ Add Server", ButtonVariant::Default).on_press(|| Msg::AddServer),
            button,
        );
        if !tunnel.error.is_empty() {
            let fg = solve_readable_fg(theme.destructive, theme.background, theme);
            let text = trunc_cell(&tunnel.error, usize::from(hint.width));
            ctx.paint_widget(Paragraph::new(text).style(Style::default().fg(fg)), hint);
        }
    } else {
        nav_comp(
            ctx,
            nav,
            2,
            "srv_tunnel",
            styled_button("Install Tunnel", ButtonVariant::Default).on_press(|| Msg::InstallTunnel),
            button,
        );
        ctx.paint_widget(
            Paragraph::new("to add other servers")
                .style(Style::default().fg(theme.muted_foreground)),
            hint,
        );
    }

    let [left, right] =
        Layout::horizontal([Constraint::Percentage(48), Constraint::Percentage(52)])
            .spacing(1)
            .areas(body);
    declare_list(ctx, nav, left, theme);
    declare_detail(ctx, nav, right, theme);
}

fn declare_list(ctx: &mut DeclareCtx<'_, AppState, Msg>, nav: &NavMap, area: Rect, theme: &Theme) {
    let st = ctx.state();
    let focused = st.focus.contains_path(["srv_table"]);
    let rows = st.server_rows();
    let count = rows.len();
    let items: Vec<ListItem<String>> = rows
        .into_iter()
        .map(|n| ListItem::new(n.clone(), n))
        .collect();
    let wide = area.width >= 42;
    let mut widths = vec![Constraint::Min(10), Constraint::Length(9)];
    let mut header = vec!["SERVER", "STATE"];
    let mut taken = 9 + 5;
    if wide {
        widths.push(Constraint::Length(8));
        header.push("PROJECTS");
        taken += 9;
    }
    let name_w = usize::from(area.width.saturating_sub(taken)).max(8);
    let title = if area.width < 40 {
        "Servers"
    } else {
        "Servers (Enter selects · → actions)"
    };
    let table = styled_table(
        Table::new(items, widths)
            .block(card_block(title, theme, focused))
            .header(header)
            .item_focus(
                |s: &AppState| s.srv_cursor.clone(),
                |c, _| Msg::ServerCursor(c),
            )
            .selection(|s: &AppState| s.srv_selected.clone(), Msg::ServerSelect)
            .paint_item(move |s, item| {
                let mark = if item.selected { "● " } else { "  " };
                let server = s
                    .store
                    .servers
                    .servers
                    .iter()
                    .find(|v| v.name == *item.value);
                let (name, state, projects) = match server {
                    Some(v) => (v.name.as_str(), v.state.as_str(), v.projects.len()),
                    None => (HERE, "here", local_projects(s).len()),
                };
                let mut cells = vec![
                    Cell::from(format!("{mark}{}", trunc_cell(name, name_w))),
                    Cell::from(state.to_string()),
                ];
                if wide {
                    cells.push(Cell::from(projects.to_string()));
                }
                Row::new(cells)
            }),
    );
    nav_table_comp(ctx, nav, (3, 3), "srv_table", table, area, count);
}

fn local_projects(s: &AppState) -> Vec<String> {
    s.store
        .projects
        .iter()
        .filter(|p| p.server.is_empty())
        .map(|p| format!("{} -> {}", p.name, p.upstream))
        .collect()
}

/// `12 s ago`, `5 min ago`, then the time itself.
fn ago(at: &str) -> String {
    match time::parse(at).map(|t| (time::now() - t).max(0)) {
        Some(s) if s < 60 => format!("{s} s ago"),
        Some(s) if s < 3600 => format!("{} min ago", s / 60),
        _ => time::minute(at),
    }
}

fn describe(v: &Server) -> (&'static str, String) {
    let until = v.join_expires.as_deref().map(time::minute);
    match v.state.as_str() {
        "connected" => ("Connected", String::new()),
        "waiting" => (
            "Waiting for its command to be run",
            format!("The command works until {}.", until.unwrap_or_default()),
        ),
        "expired" => (
            "Its command was not run in time",
            "Make a new one.".to_string(),
        ),
        _ => (
            "Offline",
            "Is it running, and online? On it: systemctl status aegis-agent".to_string(),
        ),
    }
}

fn declare_detail(
    ctx: &mut DeclareCtx<'_, AppState, Msg>,
    nav: &NavMap,
    area: Rect,
    theme: &Theme,
) {
    let st = ctx.state();
    let focused = ["srv_token", "srv_ssh", "srv_remove"]
        .iter()
        .any(|id| st.focus.contains_path([*id]));
    let ssh = st.store.servers.tunnel.ssh.clone();
    let server = st.selected_server().cloned();
    let title = server.as_ref().map_or(HERE, |v| v.name.as_str());
    ctx.paint_widget(card_block(title, theme, focused), area);
    let inner = Rect::new(
        area.x + 2,
        area.y + 1,
        area.width.saturating_sub(4),
        area.height.saturating_sub(2),
    );
    let [text, buttons] = Layout::vertical([
        Constraint::Min(1),
        Constraint::Length(u16::from(server.is_some())),
    ])
    .areas(inner);

    let muted = Style::default().fg(theme.muted_foreground);
    let danger = Style::default().fg(solve_readable_fg(theme.destructive, theme.surface, theme));
    let warn = Style::default().fg(solve_readable_fg(theme.warning, theme.surface, theme));
    let good = Style::default()
        .fg(solve_readable_fg(theme.primary, theme.surface, theme))
        .add_modifier(Modifier::BOLD);
    let mut lines: Vec<Line<'static>> = Vec::new();
    match &server {
        Some(v) => {
            let (word, help) = describe(v);
            let on = v.state == "connected";
            let style = match v.state.as_str() {
                "connected" => good,
                "waiting" => warn,
                _ => danger,
            };
            lines.push(Line::styled(word, style));
            if !help.is_empty() {
                lines.push(Line::raw(help));
            }
            if let (false, Some(at)) = (on, &v.last_seen) {
                lines.push(Line::styled(format!("Last seen: {}", ago(at)), muted));
            }
            if !v.version.is_empty() {
                lines.push(Line::styled(format!("Agent: {}", v.version), muted));
            }
            if ssh.enabled && v.ssh.is_empty() {
                lines.push(Line::styled("SSH: off", muted));
            } else if ssh.enabled {
                lines.push(Line::styled(ssh.command(&v.name), muted));
            }
            lines.push(Line::raw(""));
            if v.projects.is_empty() {
                lines.push(Line::raw(
                    "No projects yet. In a project's form, choose that it runs on this server.",
                ));
            } else {
                lines.push(Line::raw(format!("Projects ({}):", v.projects.len())));
            }
            for p in &v.projects {
                lines.push(Line::raw(format!("{} -> {}", p.name, p.upstream)));
                if !p.error.is_empty() {
                    lines.push(Line::styled(format!("  {}", p.error), danger));
                }
            }
        }
        None => {
            let status = &st.store.status;
            lines.push(Line::styled("The main server", good));
            lines.push(Line::raw(
                "It takes all visitors, also for the other servers.",
            ));
            let ips = st.store.domains.iter().flat_map(|l| l.server_ips.clone());
            let ips: Vec<String> = ips.collect();
            if !ips.is_empty() {
                lines.push(Line::styled(format!("Address: {}", ips.join(", ")), muted));
            }
            lines.push(Line::styled(
                format!("Aegis: {}", status.version.trim_start_matches('v')),
                muted,
            ));
            let t = &st.store.servers.tunnel;
            lines.push(if t.enabled {
                Line::styled(
                    format!(
                        "Tunnel: {} ({} UDP)",
                        if t.running { "running" } else { "not running" },
                        t.endpoint
                    ),
                    if t.running { muted } else { danger },
                )
            } else {
                Line::styled("Tunnel: not installed", muted)
            });
            if t.ssh.enabled {
                lines.push(if t.ssh.error.is_empty() {
                    Line::styled(
                        format!("SSH to servers: {} ({} TCP)", t.ssh.host, t.ssh.port),
                        muted,
                    )
                } else {
                    Line::styled(format!("SSH to servers: {}", t.ssh.error), danger)
                });
            }
            lines.push(Line::raw(""));
            let local = local_projects(st);
            lines.push(Line::raw(format!("Projects ({}):", local.len())));
            lines.extend(local.into_iter().map(Line::raw));
        }
    }
    ctx.paint_widget(Paragraph::new(lines).wrap(Wrap { trim: true }), text);

    let Some(server) = server else {
        return;
    };
    let room = if ssh.enabled { 9 } else { 0 };
    let [token, _, switch, _, remove, _] = Layout::horizontal([
        Constraint::Length(13),
        Constraint::Length(1),
        Constraint::Length(room),
        Constraint::Length(room.min(1)),
        Constraint::Length(8),
        Constraint::Min(0),
    ])
    .areas(buttons);
    nav_comp(
        ctx,
        nav,
        3,
        "srv_token",
        styled_button("New Command", ButtonVariant::Secondary).on_press(|| Msg::ServerToken),
        token,
    );
    if ssh.enabled {
        let label = if server.ssh.is_empty() {
            "SSH On"
        } else {
            "SSH Off"
        };
        nav_comp(
            ctx,
            nav,
            3,
            "srv_ssh",
            styled_button(label, ButtonVariant::Secondary).on_press(|| Msg::ServerSsh),
            switch,
        );
    }
    nav_comp(
        ctx,
        nav,
        3,
        "srv_remove",
        styled_button("Remove", ButtonVariant::Destructive).on_press(|| Msg::RemoveServer),
        remove,
    );
}

/// `command` in lines from the left edge to the right one. A backslash ends
/// all but the last, so what is selected with the mouse can be pasted into a
/// shell as it is.
pub fn shell_lines(command: &str, width: usize) -> Vec<String> {
    let chars: Vec<char> = command.chars().collect();
    let width = width.max(2);
    if chars.len() <= width {
        return vec![command.to_string()];
    }
    let mut out = Vec::new();
    let mut rest = &chars[..];
    while rest.len() > width {
        let (line, more) = rest.split_at(width - 1);
        out.push(line.iter().collect::<String>() + "\\");
        rest = more;
    }
    out.push(rest.iter().collect());
    out
}

/// The whole screen for the command that connects a server: nothing beside
/// it, so that it can be copied by hand too.
pub fn declare_join(
    ctx: &mut DeclareCtx<'_, AppState, Msg>,
    nav: &NavMap,
    area: Rect,
    theme: &Theme,
) {
    let st = ctx.state();
    let Some(join) = st.join.clone() else {
        return;
    };
    let base = Style::default().bg(theme.background).fg(theme.foreground);
    ctx.paint_widget(Clear, area);
    ctx.paint_widget(Paragraph::new("").style(base), area);

    let server = st
        .store
        .servers
        .servers
        .iter()
        .find(|v| v.name == join.server);
    // A server that gets a new command may still be connected the old way.
    let connected = server.is_some_and(|v| v.state == "connected" && v.join_expires.is_none());
    let width = usize::from(area.width);
    let (status, fg) = if connected {
        (
            format!("✓ {} is connected.", join.server),
            solve_readable_fg(theme.primary, theme.background, theme),
        )
    } else if server.is_some_and(|v| v.state == "expired") {
        (
            "The command was not run in time. Make a new one.".to_string(),
            solve_readable_fg(theme.destructive, theme.background, theme),
        )
    } else {
        (
            format!("Waiting for {}…", join.server),
            solve_readable_fg(theme.warning, theme.background, theme),
        )
    };
    let intro = wrap(
        &format!(
            "Run this on {}. It works once, until {}. To select it with the mouse hold Shift (Option on a Mac).",
            join.server,
            time::minute(&join.expires)
        ),
        width,
        4,
    );
    let command = shell_lines(&join.command, width);
    let need = 1 + intro.len() + command.len() + 2;
    let gap = u16::from(usize::from(area.height) >= need + 4);
    let [title, _, text, _, body, _, state, _, buttons, _] = Layout::vertical([
        Constraint::Length(1),
        Constraint::Length(gap),
        Constraint::Length(intro.len() as u16),
        Constraint::Length(gap),
        Constraint::Length(command.len() as u16),
        Constraint::Length(gap),
        Constraint::Length(1),
        Constraint::Length(gap),
        Constraint::Length(1),
        Constraint::Min(0),
    ])
    .areas(area);
    ctx.paint_widget(
        Paragraph::new(Line::from(vec![Span::styled(
            format!(" Connect {} ", join.server),
            Style::default()
                .fg(contrast_fg(theme.accent, theme))
                .bg(theme.accent)
                .add_modifier(Modifier::BOLD),
        )])),
        title,
    );
    ctx.paint_widget(Paragraph::new(intro.join("\n")).style(base), text);
    let fits = usize::from(body.height) >= command.len();
    let command = if fits {
        command.join("\n")
    } else {
        "The command does not fit on this screen. Copy it, or make the window larger.".to_string()
    };
    ctx.paint_widget(
        Paragraph::new(command)
            .wrap(Wrap { trim: false })
            .style(base.add_modifier(Modifier::BOLD)),
        body,
    );
    ctx.paint_widget(
        Paragraph::new(trunc_cell(&status, width)).style(base.fg(fg)),
        state,
    );
    let mut x = buttons.x;
    for (id, label, variant, msg) in [
        (
            "join_copy",
            "Copy (OSC 52)",
            ButtonVariant::Secondary,
            Msg::JoinCopy,
        ),
        ("join_done", "Done", ButtonVariant::Default, Msg::JoinClose),
    ] {
        let w = label.len() as u16 + 4;
        nav_comp(
            ctx,
            nav,
            0,
            id,
            styled_button(label, variant).on_press(move || msg.clone()),
            Rect::new(x, buttons.y, w, 1),
        );
        x += w + 1;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_command_in_lines_is_the_same_command() {
        let command = format!(
            "curl -fsSL https://x/i.sh | sudo bash -s -- {}",
            "aB3_-".repeat(100)
        );
        for width in [20, 58, 60, 120, 1000] {
            let lines = shell_lines(&command, width);
            assert!(lines.iter().all(|l| l.chars().count() <= width));
            // A shell joins a line that ends in a backslash with the next.
            assert_eq!(lines.join("\n").replace("\\\n", ""), command);
        }
    }
}
