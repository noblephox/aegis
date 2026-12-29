//! Logs: who changed what, and what the daemon did.

use ratatui::{
    layout::{Constraint, Layout, Rect},
    widgets::{Cell, Paragraph, Row, Wrap},
};
use ratcn::{ButtonVariant, ListItem, Table, Theme, runtime::DeclareCtx};

use crate::{model::LogEvent, time};

use super::{
    nav::{NavMap, nav_comp, nav_table_comp},
    state::{AppState, LogTab, Msg},
    style::*,
};

pub fn declare_logs(
    ctx: &mut DeclareCtx<'_, AppState, Msg>,
    nav: &NavMap,
    area: Rect,
    theme: &Theme,
) {
    let tight = area.width < 70 || area.height < 20;
    let [toolbar, table_area, policy_area] = Layout::vertical([
        Constraint::Length(1),
        Constraint::Min(6),
        Constraint::Length(if tight { 3 } else { 4 }),
    ])
    .margin(if tight { 0 } else { 1 })
    .spacing(if tight { 0 } else { 1 })
    .areas(area);

    let short = toolbar.width < 74;
    let [b1, _, b2, _, b3, _, b4, _, b5, _] = Layout::horizontal([
        Constraint::Length(if short { 9 } else { 14 }),
        Constraint::Length(1),
        Constraint::Length(if short { 10 } else { 17 }),
        Constraint::Length(2),
        Constraint::Length(8),
        Constraint::Length(1),
        Constraint::Length(8),
        Constraint::Length(1),
        Constraint::Length(12),
        Constraint::Min(0),
    ])
    .areas(toolbar);

    let is_audit = ctx.state().log_tab == LogTab::Audit;
    nav_comp(
        ctx,
        nav,
        2,
        "log_audit_tab",
        styled_button(
            match (is_audit, short) {
                (true, false) => "● Audit Log",
                (false, false) => "Audit Log",
                (true, true) => "● Audit",
                (false, true) => "Audit",
            },
            if is_audit {
                ButtonVariant::Default
            } else {
                ButtonVariant::Secondary
            },
        )
        .on_press(|| Msg::SwitchLogTab(LogTab::Audit)),
        b1,
    );
    nav_comp(
        ctx,
        nav,
        2,
        "log_events_tab",
        styled_button(
            match (is_audit, short) {
                (false, false) => "● Daemon Events",
                (true, false) => "Daemon Events",
                (false, true) => "● Events",
                (true, true) => "Events",
            },
            if !is_audit {
                ButtonVariant::Default
            } else {
                ButtonVariant::Secondary
            },
        )
        .on_press(|| Msg::SwitchLogTab(LogTab::Events)),
        b2,
    );
    nav_comp(
        ctx,
        nav,
        2,
        "log_prune",
        styled_button("Prune", ButtonVariant::Destructive).on_press(|| Msg::PruneLogs),
        b4,
    );
    nav_comp(
        ctx,
        nav,
        2,
        "log_policy",
        styled_button("Policy", ButtonVariant::Secondary).on_press(|| Msg::LogPolicy),
        b3,
    );
    if is_audit && ctx.state().store.audit_more {
        let label = if ctx.state().loading_older {
            "Loading…"
        } else {
            "Load older"
        };
        nav_comp(
            ctx,
            nav,
            2,
            "log_older",
            styled_button(label, ButtonVariant::Secondary).on_press(|| Msg::LoadOlderAudit),
            b5,
        );
    }

    if is_audit {
        let items: Vec<ListItem<u64>> = ctx
            .state()
            .store
            .audit
            .iter()
            .map(|a| ListItem::new(a.id, a.action.clone()))
            .collect();
        let row_count = items.len();
        let focused = ctx.state().focus.contains_path(["audit_table"]);
        let ultra_narrow = table_area.width < 74;
        let narrow = table_area.width < 92;
        let table = if ultra_narrow {
            let (time_w, action_w) = (11u16, 15u16);
            let target_w = table_area
                .width
                .saturating_sub(time_w + action_w + 4)
                .max(12) as usize;
            styled_table(
                Table::new(
                    items,
                    [
                        Constraint::Length(time_w),
                        Constraint::Length(action_w),
                        Constraint::Min(12),
                    ],
                )
                .block(card_block("Audit Log (Enter opens)", theme, focused))
                .header(["TIME", "ACTION", "TARGET"])
                .item_focus(|s: &AppState| s.log_cursor, |c, _| Msg::LogCursor(c))
                .selection(|_: &AppState| None, Msg::LogInspect)
                .paint_item(move |s, item| {
                    if let Some(a) = s.store.audit.iter().find(|a| a.id == *item.value) {
                        Row::new([
                            Cell::from(trunc_cell(&short_time(&a.timestamp), time_w as usize)),
                            Cell::from(trunc_cell(&a.action, action_w as usize)),
                            Cell::from(trunc_cell(&a.target(), target_w)),
                        ])
                    } else {
                        Row::new(["", "", ""])
                    }
                }),
            )
        } else {
            let (time_w, actor_w, action_w, target_w, det_min) = if narrow {
                (16u16, 7u16, 15u16, 20u16, 10u16)
            } else {
                (20u16, 8u16, 18u16, 28u16, 12u16)
            };
            // Exact DETAILS width = table_area.width - 2(borders) - 4(gaps) - fixed_cols
            let details_w = table_area
                .width
                .saturating_sub(time_w + actor_w + action_w + target_w + 6)
                .max(det_min) as usize;
            styled_table(
                Table::new(
                    items,
                    [
                        Constraint::Length(time_w),
                        Constraint::Length(actor_w),
                        Constraint::Length(action_w),
                        Constraint::Length(target_w),
                        Constraint::Min(det_min),
                    ],
                )
                .block(card_block(
                    "Audit Log (Enter/Click opens full entry)",
                    theme,
                    focused,
                ))
                .header(["TIME", "ACTOR", "ACTION", "TARGET", "DETAILS"])
                .item_focus(|s: &AppState| s.log_cursor, |c, _| Msg::LogCursor(c))
                .selection(|_: &AppState| None, Msg::LogInspect)
                .paint_item(move |s, item| {
                    if let Some(a) = s.store.audit.iter().find(|a| a.id == *item.value) {
                        Row::new([
                            Cell::from(trunc_cell(&time::minute(&a.timestamp), time_w as usize)),
                            Cell::from(trunc_cell(&a.actor, actor_w as usize)),
                            Cell::from(trunc_cell(&a.action, action_w as usize)),
                            Cell::from(trunc_cell(&a.target(), target_w as usize)),
                            Cell::from(trunc_cell(&a.details().join("; "), details_w)),
                        ])
                    } else {
                        Row::new(["", "", "", "", ""])
                    }
                }),
            )
        };
        nav_table_comp(
            ctx,
            nav,
            (3, 3),
            "audit_table",
            table,
            table_area,
            row_count,
        );
    } else {
        let items: Vec<ListItem<u64>> = ctx
            .state()
            .store
            .events
            .iter()
            .map(|e| ListItem::new(e.id, e.event.clone()))
            .collect();
        let row_count = items.len();
        let focused = ctx.state().focus.contains_path(["events_table"]);
        let ultra_narrow = table_area.width < 78;
        let table = if ultra_narrow {
            let (lvl_w, ev_w) = (5u16, 18u16);
            let det_w = table_area.width.saturating_sub(lvl_w + ev_w + 4).max(12) as usize;
            styled_table(
                Table::new(
                    items,
                    [
                        Constraint::Length(lvl_w),
                        Constraint::Length(ev_w),
                        Constraint::Min(12),
                    ],
                )
                .block(card_block("Daemon Events (Enter opens)", theme, focused))
                .header(["LVL", "EVENT", "DETAIL"])
                .item_focus(|s: &AppState| s.log_cursor, |c, _| Msg::LogCursor(c))
                .selection(|_: &AppState| None, Msg::LogInspect)
                .paint_item(move |s, item| {
                    if let Some(e) = s.store.events.iter().find(|e| e.id == *item.value) {
                        Row::new([
                            Cell::from(trunc_cell(&e.level, lvl_w as usize)),
                            Cell::from(trunc_cell(&e.event, ev_w as usize)),
                            Cell::from(trunc_cell(&about(e), det_w)),
                        ])
                    } else {
                        Row::new(["", "", ""])
                    }
                }),
            )
        } else {
            // Exact DETAIL width = table_area.width - 2(borders) - 4(gaps) - (20+6+20+12) = width - 64
            let detail_w = table_area.width.saturating_sub(64).max(14) as usize;
            styled_table(
                Table::new(
                    items,
                    [
                        Constraint::Length(20),
                        Constraint::Length(6),
                        Constraint::Length(20),
                        Constraint::Length(12),
                        Constraint::Min(14),
                    ],
                )
                .block(card_block(
                    "Daemon & Auth Events (Enter/Click opens full entry)",
                    theme,
                    focused,
                ))
                .header(["TIME", "LEVEL", "EVENT", "ACTOR", "DETAIL"])
                .item_focus(|s: &AppState| s.log_cursor, |c, _| Msg::LogCursor(c))
                .selection(|_: &AppState| None, Msg::LogInspect)
                .paint_item(move |s, item| {
                    if let Some(e) = s.store.events.iter().find(|e| e.id == *item.value) {
                        Row::new([
                            Cell::from(time::minute(&e.timestamp)),
                            Cell::from(e.level.clone()),
                            Cell::from(trunc_cell(&e.event, 20)),
                            Cell::from(trunc_cell(&e.actor, 12)),
                            Cell::from(trunc_cell(&about(e), detail_w)),
                        ])
                    } else {
                        Row::new(["", "", "", "", ""])
                    }
                }),
            )
        };
        nav_table_comp(
            ctx,
            nav,
            (3, 3),
            "events_table",
            table,
            table_area,
            row_count,
        );
    }

    let empty = if is_audit {
        ctx.state().store.audit.is_empty()
    } else {
        ctx.state().store.events.is_empty()
    };
    if empty && table_area.height > 3 {
        ctx.paint_widget(
            Paragraph::new("Nothing here yet."),
            Rect::new(
                table_area.x + 2,
                table_area.y + 2,
                table_area.width.saturating_sub(4),
                1,
            ),
        );
    }

    let logs = &ctx.state().store.logs;
    let p = &logs.policy;
    let days = |n: i64| match n {
        0 => "no end".to_string(),
        n => format!("{n}d"),
    };
    let policy_str = if policy_area.width < 100 {
        format!(
            "Audit {}/{}MB · Logs {}/{}MB · Access: {}",
            days(p.audit_ttl_days),
            p.audit_max_mb,
            days(p.log_ttl_days),
            p.log_max_total_mb,
            if p.caddy_access_logs { "on" } else { "off" }
        )
    } else {
        format!(
            "Audit: {}, max {} MB (now {} entries, {})  ·  Caddy access logs: {} (now {})\nDaemon and Caddy log files: {}, {} MB each, {} MB in all (daemon now {})",
            days(p.audit_ttl_days),
            p.audit_max_mb,
            logs.audit_stats.count,
            size(logs.audit_stats.bytes),
            if p.caddy_access_logs { "on" } else { "off" },
            size(logs.caddy_logs.bytes),
            days(p.log_ttl_days),
            p.log_max_size_mb,
            p.log_max_total_mb,
            size(logs.daemon_logs.bytes),
        )
    };
    ctx.paint_widget(
        Paragraph::new(policy_str)
            .wrap(Wrap { trim: true })
            .block(card_block("Retention Policy", theme, false)),
        policy_area,
    );
}

fn about(e: &LogEvent) -> String {
    let parts = [&e.host, &e.method, &e.ip, &e.detail];
    let parts: Vec<&str> = parts
        .into_iter()
        .map(String::as_str)
        .filter(|p| !p.is_empty())
        .collect();
    parts.join(" · ")
}

fn size(bytes: i64) -> String {
    match bytes {
        b if b >= 1024 * 1024 => format!("{:.1} MB", b as f64 / 1_048_576.0),
        b if b >= 1024 => format!("{} KB", b / 1024),
        b => format!("{b} B"),
    }
}

/// `12-28 01:02`, for narrow tables.
fn short_time(at: &str) -> String {
    let full = time::minute(at);
    full.get(5..16).map_or(full.clone(), String::from)
}
