//! Domains: the domains of this server, the names that
//! projects use under them, and whether those lead here.

use ratatui::{
    layout::{Constraint, Layout, Rect},
    style::Style,
    text::Line,
    widgets::{Cell, Paragraph, Row, Wrap},
};
use ratcn::{ButtonVariant, ListItem, Table, Theme, runtime::DeclareCtx};

use super::{
    nav::{NavMap, nav_comp, nav_table_comp},
    state::{AppState, Msg},
    style::*,
};

const OTHERS: &str = "other names";

pub fn declare_domains(
    ctx: &mut DeclareCtx<'_, AppState, Msg>,
    nav: &NavMap,
    area: Rect,
    theme: &Theme,
) {
    let tight = area.width < 70 || area.height < 24;
    let gap = u16::from(!tight);
    let known = ctx.state().domain_rows().len() as u16;
    // Border, header and all domains, but not more than the names need.
    let top_h = (known + 3).clamp(7, if tight { 7 } else { area.height / 2 });
    let [toolbar, top, hosts] = Layout::vertical([
        Constraint::Length(1),
        Constraint::Length(top_h),
        Constraint::Min(5),
    ])
    .margin(gap)
    .spacing(gap)
    .areas(area);

    let checking = ctx.state().domains_loading || ctx.state().check_domains;
    let [add, _, check, _, addresses, _] = Layout::horizontal([
        Constraint::Length(14),
        Constraint::Length(1),
        Constraint::Length(13),
        Constraint::Length(1),
        Constraint::Length(13),
        Constraint::Min(0),
    ])
    .areas(toolbar);
    nav_comp(
        ctx,
        nav,
        2,
        "dom_add",
        styled_button("+ Add Domain", ButtonVariant::Default).on_press(|| Msg::AddDomain),
        add,
    );
    nav_comp(
        ctx,
        nav,
        2,
        "dom_check",
        styled_button(
            if checking { "Checking…" } else { "Check Now" },
            ButtonVariant::Secondary,
        )
        .on_press(|| Msg::CheckDomains),
        check,
    );
    nav_comp(
        ctx,
        nav,
        2,
        "dom_addresses",
        styled_button("Addresses", ButtonVariant::Secondary).on_press(|| Msg::EditAddresses),
        addresses,
    );

    let [left, right] =
        Layout::horizontal([Constraint::Percentage(48), Constraint::Percentage(52)])
            .spacing(1)
            .areas(top);
    declare_list(ctx, nav, left, theme);
    declare_detail(ctx, nav, right, theme);
    declare_hosts(ctx, nav, hosts, theme);
}

fn declare_list(ctx: &mut DeclareCtx<'_, AppState, Msg>, nav: &NavMap, area: Rect, theme: &Theme) {
    let st = ctx.state();
    let focused = st.focus.contains_path(["dom_table"]);
    let rows = st.domain_rows();
    let count = rows.len();
    let items: Vec<ListItem<String>> = rows
        .into_iter()
        .map(|n| ListItem::new(n.clone(), n))
        .collect();
    let wide = area.width >= 46;
    let (dns_w, state_w) = (if wide { 11u16 } else { 0 }, if wide { 13u16 } else { 7 });
    let name_w = usize::from(area.width.saturating_sub(dns_w + state_w + 6)).max(8);
    let mut widths = vec![Constraint::Min(10)];
    let mut header = vec!["DOMAIN"];
    if wide {
        widths.push(Constraint::Length(dns_w));
        header.push("DNS");
    }
    widths.push(Constraint::Length(state_w));
    header.push(if wide { "IN USE" } else { "USED" });
    let title = if area.width < 40 {
        "Domains"
    } else {
        "Domains (Enter selects)"
    };
    let table = styled_table(
        Table::new(items, widths)
            .block(card_block(title, theme, focused))
            .header(header)
            .item_focus(
                |s: &AppState| s.dom_cursor.clone(),
                |c, _| Msg::DomainCursor(c),
            )
            .selection(|s: &AppState| s.dom_selected.clone(), Msg::DomainSelect)
            .paint_item(move |s, item| {
                let Some(l) = &s.store.domains else {
                    return Row::new([""]);
                };
                let mark = if item.selected { "● " } else { "  " };
                let domain = l.domains.iter().find(|d| d.name == *item.value);
                let (name, dns, hosts) = match domain {
                    Some(d) => (
                        d.name.as_str(),
                        if d.is_cloudflare() {
                            "Cloudflare"
                        } else {
                            "manual"
                        },
                        &d.hosts,
                    ),
                    None => (OTHERS, "manual", &l.other_hosts),
                };
                let bad = hosts.iter().filter(|h| h.is_problem()).count();
                let state = match (bad, wide) {
                    (0, _) => hosts.len().to_string(),
                    (n, true) => format!("{} · {n} to fix", hosts.len()),
                    (n, false) => format!("{} · {n}!", hosts.len()),
                };
                let mut cells = vec![Cell::from(format!("{mark}{}", trunc_cell(name, name_w)))];
                if wide {
                    cells.push(Cell::from(dns));
                }
                cells.push(Cell::from(state));
                Row::new(cells)
            }),
    );
    nav_table_comp(ctx, nav, (3, 3), "dom_table", table, area, count);
    if count == 0 {
        let text = match &ctx.state().domains_error {
            Some(e) => e.clone(),
            None => "Looking at the DNS…".to_string(),
        };
        note(ctx, area, &text, theme);
    }
}

fn note(ctx: &mut DeclareCtx<'_, AppState, Msg>, area: Rect, text: &str, theme: &Theme) {
    ctx.paint_widget(
        Paragraph::new(text.to_string())
            .style(Style::default().fg(theme.muted_foreground))
            .wrap(Wrap { trim: true }),
        Rect::new(
            area.x + 2,
            area.y + 2,
            area.width.saturating_sub(4),
            area.height.saturating_sub(3),
        ),
    );
}

fn declare_detail(
    ctx: &mut DeclareCtx<'_, AppState, Msg>,
    nav: &NavMap,
    area: Rect,
    theme: &Theme,
) {
    let st = ctx.state();
    let focused = st.focus.contains_path(["dom_edit"]) || st.focus.contains_path(["dom_remove"]);
    let domain = st.selected_domain().cloned();
    let ips = st.store.domains.as_ref().map(|l| l.server_ips.join(", "));
    let ips = ips.filter(|s| !s.is_empty());
    let ips = ips.unwrap_or_else(|| "this server (its public address is not known)".to_string());
    let title = domain.as_ref().map_or(OTHERS, |d| d.name.as_str());
    let title = trunc_cell(title, usize::from(area.width.saturating_sub(4)));
    ctx.paint_widget(card_block(&title, theme, focused), area);
    let inner = Rect::new(
        area.x + 2,
        area.y + 1,
        area.width.saturating_sub(4),
        area.height.saturating_sub(2),
    );
    let [text, buttons] =
        Layout::vertical([Constraint::Min(1), Constraint::Length(1)]).areas(inner);
    let muted = Style::default().fg(theme.muted_foreground);
    let mut lines: Vec<Line<'static>> = Vec::new();
    match &domain {
        Some(d) if d.is_cloudflare() => {
            match d.cloudflare.as_ref().filter(|t| t.state != "ok") {
                Some(t) => lines.push(Line::styled(
                    t.detail.clone(),
                    Style::default().fg(solve_readable_fg(theme.destructive, theme.surface, theme)),
                )),
                None if d.auto_dns => {
                    lines.push(Line::raw("Aegis keeps the records at Cloudflare."))
                }
                None => lines.push(Line::raw("At Cloudflare; you make the records.")),
            }
            if let Some(c) = &d.certificate {
                let more = if c.detail.is_empty() { "" } else { ": " };
                lines.push(Line::raw(format!(
                    "Certificate through Cloudflare {}{more}{}",
                    c.state, c.detail
                )));
            }
            lines.push(Line::styled(format!("They lead to {ips}"), muted));
        }
        Some(_) => lines.push(Line::raw(format!(
            "You make the records. Point names to {ips}"
        ))),
        None => lines.push(Line::raw(format!(
            "Names under none of the domains here. Point them to {ips}"
        ))),
    }
    if domain.as_ref().is_some_and(|d| d.primary) {
        lines.push(Line::styled("Primary: it always stays.", muted));
    }
    ctx.paint_widget(Paragraph::new(lines).wrap(Wrap { trim: true }), text);

    let Some(d) = domain else {
        return;
    };
    let [edit, _, remove, _] = Layout::horizontal([
        Constraint::Length(12),
        Constraint::Length(1),
        Constraint::Length(8),
        Constraint::Min(0),
    ])
    .areas(buttons);
    nav_comp(
        ctx,
        nav,
        3,
        "dom_edit",
        styled_button("Edit Domain", ButtonVariant::Secondary).on_press(|| Msg::EditDomain),
        edit,
    );
    if !d.primary {
        nav_comp(
            ctx,
            nav,
            3,
            "dom_remove",
            styled_button("Remove", ButtonVariant::Destructive).on_press(|| Msg::RemoveDomain),
            remove,
        );
    }
}

fn declare_hosts(ctx: &mut DeclareCtx<'_, AppState, Msg>, nav: &NavMap, area: Rect, theme: &Theme) {
    let st = ctx.state();
    let focused = st.focus.contains_path(["host_table"]);
    let items: Vec<ListItem<String>> = st
        .shown_hosts()
        .iter()
        .map(|h| ListItem::new(h.host.clone(), h.host.clone()))
        .collect();
    let count = items.len();
    let wide = area.width >= 90;
    // NAME, STATE, PROJECT, WHAT TO DO; borders and gaps take the rest.
    let widths: [u16; 4] = if wide {
        let rest = area.width.saturating_sub(5 + 8 + 14);
        [rest * 2 / 5, 8, 14, rest - rest * 2 / 5]
    } else {
        let rest = area.width.saturating_sub(4 + 8);
        [rest * 3 / 5, 8, rest - rest * 3 / 5, 0]
    };
    let cols: Vec<Constraint> = widths
        .iter()
        .filter(|w| **w > 0)
        .map(|w| Constraint::Length(*w))
        .collect();
    let mut header = vec!["NAME", "STATE", "PROJECT"];
    if wide {
        header.push("WHAT TO DO");
    }
    let table = styled_table(
        Table::new(items, cols)
            .block(card_block(
                "Names in use (Enter shows what to do)",
                theme,
                focused,
            ))
            .header(header)
            .item_focus(
                |s: &AppState| s.host_cursor.clone(),
                |c, _| Msg::HostCursor(c),
            )
            .selection(|_: &AppState| None, Msg::HostInspect)
            .paint_item(move |s, item| {
                let hosts = s.shown_hosts();
                let Some(h) = hosts.iter().find(|h| h.host == *item.value) else {
                    return Row::new([""]);
                };
                let cut =
                    |text: &str, i: usize| Cell::from(trunc_cell(text, usize::from(widths[i])));
                let mark = if h.is_problem() { "! " } else { "" };
                let mut cells = vec![
                    cut(&format!("{mark}{}", h.host), 0),
                    cut(&h.state, 1),
                    cut(h.owner(), 2),
                ];
                if wide {
                    cells.push(cut(&h.detail, 3));
                }
                Row::new(cells)
            }),
    );
    nav_table_comp(ctx, nav, (4, 4), "host_table", table, area, count);
    if count == 0 && ctx.state().store.domains.is_some() {
        note(ctx, area, "No project uses it yet.", theme);
    }
}
