//! Modules: the optional parts of Aegis, the sites Aegis does not manage, and
//! backups.

use ratatui::{
    layout::{Constraint, Layout, Rect},
    style::{Modifier, Style},
    text::{Line, Span},
    widgets::{Cell, Paragraph, Row, Wrap},
};
use ratcn::{ButtonVariant, ListItem, Table, Theme, runtime::DeclareCtx};

use super::{
    nav::{NavMap, nav_comp, nav_table_comp},
    state::{AppState, ModuleRun, Msg},
    style::*,
};

pub fn state_word(state: &str) -> String {
    match state {
        "not_installed" => "not installed".to_string(),
        "" => "-".to_string(),
        s => s.replace('_', " "),
    }
}

pub fn declare_modules(
    ctx: &mut DeclareCtx<'_, AppState, Msg>,
    nav: &NavMap,
    area: Rect,
    theme: &Theme,
) {
    let tight = area.height < 24;
    let [cards_area, ext_area, backup_area] = Layout::vertical([
        Constraint::Fill(3),
        Constraint::Fill(if tight { 2 } else { 3 }),
        Constraint::Length(3),
    ])
    .margin(u16::from(!tight))
    .areas(area);
    // Four modules, a header and a border.
    let [cards_area, ext_area] = if tight {
        let all = cards_area.union(ext_area);
        Layout::vertical([Constraint::Length(8), Constraint::Min(4)]).areas(all)
    } else {
        [cards_area, ext_area]
    };

    let [left, right] =
        Layout::horizontal([Constraint::Percentage(44), Constraint::Percentage(56)])
            .spacing(1)
            .areas(cards_area);
    declare_list(ctx, nav, left, theme);
    declare_detail(ctx, nav, right, theme);
    declare_external(ctx, nav, ext_area, theme);
    declare_backup(ctx, nav, backup_area, theme);
}

fn declare_list(ctx: &mut DeclareCtx<'_, AppState, Msg>, nav: &NavMap, area: Rect, theme: &Theme) {
    let st = ctx.state();
    let focused = st.focus.contains_path(["mod_table"]);
    let title = if st.modules_loading && st.modules.is_empty() {
        "Modules (loading…)"
    } else if area.width < 40 {
        "Modules"
    } else {
        "Modules (Enter selects · → actions)"
    };
    let items: Vec<ListItem<String>> = st
        .modules
        .iter()
        .map(|m| ListItem::new(m.id.clone(), m.name.clone()))
        .collect();
    let rows = items.len();
    let narrow = area.width < 34;
    let state_w = if narrow { 8u16 } else { 13 };
    let version_w = if area.width < 46 { 0 } else { 10 };
    let name_w = usize::from(area.width.saturating_sub(state_w + version_w + 6)).max(8);
    let mut widths = vec![Constraint::Min(8), Constraint::Length(state_w)];
    let mut header = vec!["MODULE", "STATE"];
    if version_w > 0 {
        widths.push(Constraint::Length(version_w));
        header.push("VERSION");
    }
    let table = styled_table(
        Table::new(items, widths)
            .block(card_block(title, theme, focused))
            .header(header)
            .item_focus(
                |s: &AppState| s.mod_cursor.clone(),
                |c, _| Msg::ModuleCursor(c),
            )
            .selection(|s: &AppState| s.mod_selected.clone(), Msg::ModuleSelect)
            .paint_item(move |s, item| {
                let Some(m) = s.modules.iter().find(|m| m.id == *item.value) else {
                    return Row::new([""]);
                };
                let mark = if item.selected { "● " } else { "  " };
                let mut cells = vec![
                    Cell::from(format!("{mark}{}", trunc_cell(&m.name, name_w))),
                    Cell::from(match m.state.as_str() {
                        "not_installed" if narrow => "none".to_string(),
                        "unavailable" if narrow => "n/a".to_string(),
                        state => state_word(state),
                    }),
                ];
                if version_w > 0 {
                    cells.push(Cell::from(trunc_cell(&m.version, usize::from(version_w))));
                }
                Row::new(cells)
            }),
    );
    nav_table_comp(ctx, nav, (2, 3), "mod_table", table, area, rows);
}

fn declare_detail(
    ctx: &mut DeclareCtx<'_, AppState, Msg>,
    nav: &NavMap,
    area: Rect,
    theme: &Theme,
) {
    let st = ctx.state();
    let focused = ["mod_install", "mod_update", "mod_remove", "mod_progress"]
        .iter()
        .any(|id| st.focus.contains_path([*id]));
    let module = st.selected_module().cloned();
    let title = module.as_ref().map_or("Module", |m| m.name.as_str());
    ctx.paint_widget(card_block(title, theme, focused), area);
    let inner = Rect::new(
        area.x + 2,
        area.y + 1,
        area.width.saturating_sub(4),
        area.height.saturating_sub(2),
    );
    let [text_area, buttons] =
        Layout::vertical([Constraint::Min(1), Constraint::Length(1)]).areas(inner);

    let muted = Style::default().fg(theme.muted_foreground);
    let danger = Style::default().fg(solve_readable_fg(theme.destructive, theme.surface, theme));
    let mut lines: Vec<Line<'static>> = Vec::new();
    if let Some(e) = &st.modules_error {
        lines.push(Line::styled(e.clone(), danger));
    }
    if let Some(m) = &module {
        let state = Span::styled(
            state_word(&m.state),
            Style::default().add_modifier(Modifier::BOLD),
        );
        let mut first = vec![state];
        if !m.version.is_empty() {
            first.push(Span::raw(format!(" · {}", m.version)));
        }
        if m.port > 0 {
            first.push(Span::raw(if m.id == "tunnel" {
                format!(" · UDP port {}", m.port)
            } else {
                format!(" · 127.0.0.1:{}", m.port)
            }));
        }
        lines.push(Line::from(first));
        if !m.host.is_empty() {
            let web = if m.id == "tunnel" { "" } else { "https://" };
            lines.push(Line::raw(format!("{web}{}", m.host)));
        }
        if !m.detail.is_empty() {
            lines.push(Line::raw(m.detail.clone()));
        }
        lines.push(Line::styled(m.description.clone(), muted));
        if !m.dir.is_empty() {
            lines.push(Line::styled(format!("Files: {}", m.dir), muted));
        }
        if m.is_core() {
            lines.push(Line::styled("Always there; needs no module.", muted));
        }
    } else if st.modules_error.is_none() {
        lines.push(Line::styled("Loading…", muted));
    }
    let running = st.module_run.as_ref().is_some_and(ModuleRun::is_running);
    let run_title = st.module_run.as_ref().map(|r| r.title.clone());
    if running {
        let text = format!("{} is under way.", run_title.unwrap_or_default());
        lines.insert(0, Line::raw(text));
    }
    ctx.paint_widget(Paragraph::new(lines).wrap(Wrap { trim: true }), text_area);

    let mut list: Vec<(&'static str, &'static str, ButtonVariant, Msg)> = Vec::new();
    if running {
        list.push((
            "mod_progress",
            "Show Progress",
            ButtonVariant::Default,
            Msg::ShowProgress,
        ));
    } else if let Some(m) = module.filter(|m| !m.is_core() && !m.is_unavailable()) {
        if m.is_installed() {
            let label = if m.state == "stopped" {
                "Start…"
            } else {
                "Settings"
            };
            list.push((
                "mod_install",
                label,
                ButtonVariant::Secondary,
                Msg::InstallModule,
            ));
            if m.id != "tunnel" {
                list.push((
                    "mod_update",
                    "Update",
                    ButtonVariant::Secondary,
                    Msg::UpdateModule,
                ));
            }
            list.push((
                "mod_remove",
                "Remove",
                ButtonVariant::Destructive,
                Msg::RemoveModule,
            ));
        } else {
            list.push((
                "mod_install",
                "Install",
                ButtonVariant::Default,
                Msg::InstallModule,
            ));
        }
    }
    let mut x = buttons.x;
    for (id, label, variant, msg) in list {
        let pad = if buttons.width < 32 { 2 } else { 4 };
        let w = (label.len() as u16 + pad).min(buttons.right().saturating_sub(x));
        nav_comp(
            ctx,
            nav,
            3, // below the tabs comes the list, not its buttons
            id,
            styled_button(label, variant).on_press(move || msg.clone()),
            Rect::new(x, buttons.y, w, buttons.height),
        );
        x = x.saturating_add(w + 1);
    }
}

/// Sites of the Caddyfile that are no projects. Aegis only reads them.
fn declare_external(
    ctx: &mut DeclareCtx<'_, AppState, Msg>,
    nav: &NavMap,
    area: Rect,
    theme: &Theme,
) {
    let st = ctx.state();
    let focused = st.focus.contains_path(["ext_table"]);
    let count = st.store.external_sites.len();
    let title = if area.width < 70 {
        format!("External Sites ({count})")
    } else {
        format!("External Sites — other sites in your Caddyfile, not protected by Aegis ({count})")
    };
    let block = card_block(&title, theme, focused);
    if count == 0 {
        let text = if st.store.status.caddy_reachable {
            "None: Caddy serves only what Aegis manages."
        } else {
            "Not known while Caddy cannot be reached."
        };
        ctx.paint_widget(
            Paragraph::new(text)
                .style(Style::default().fg(theme.muted_foreground))
                .wrap(Wrap { trim: true })
                .block(block),
            area,
        );
        return;
    }
    let items: Vec<ListItem<String>> = st
        .store
        .external_sites
        .iter()
        .map(|e| ListItem::new(e.domain.clone(), e.domain.clone()))
        .collect();
    let half = usize::from(area.width / 2).saturating_sub(3);
    let table = styled_table(
        Table::new(
            items,
            [Constraint::Percentage(50), Constraint::Percentage(50)],
        )
        .block(block)
        .header(["DOMAIN", "UPSTREAM"])
        .item_focus(
            |s: &AppState| s.ext_cursor.clone(),
            |c, _| Msg::ExtSiteCursor(c),
        )
        .paint_item(move |s, item| {
            let site = s
                .store
                .external_sites
                .iter()
                .find(|e| e.domain == *item.value);
            let Some(e) = site else {
                return Row::new(["", ""]);
            };
            Row::new([
                Cell::from(trunc_cell(&e.domain, half)),
                Cell::from(trunc_cell(&e.upstreams.join(", "), half)),
            ])
        }),
    );
    nav_table_comp(ctx, nav, (4, 4), "ext_table", table, area, count);
}

fn declare_backup(
    ctx: &mut DeclareCtx<'_, AppState, Msg>,
    nav: &NavMap,
    area: Rect,
    theme: &Theme,
) {
    let focused = ctx.state().focus.contains_path(["mod_backup"]);
    ctx.paint_widget(card_block("Encrypted Backup", theme, focused), area);
    let inner = Rect::new(
        area.x + 2,
        area.y + 1,
        area.width.saturating_sub(4),
        area.height.saturating_sub(2),
    );
    let [text, button] = Layout::horizontal([Constraint::Min(10), Constraint::Length(17)])
        .spacing(1)
        .areas(inner);
    let words = if text.width < 60 {
        "Database and CA keys"
    } else {
        "The database and the CA keys in one file, encrypted with a passphrase."
    };
    ctx.paint_widget(Paragraph::new(words), text);
    nav_comp(
        ctx,
        nav,
        5,
        "mod_backup",
        styled_button("Create Backup", ButtonVariant::Secondary).on_press(|| Msg::Backup),
        button,
    );
}
