//! Projects: the sites behind Caddy and who may open them.

use ratatui::{
    layout::{Constraint, Layout, Rect},
    widgets::{Cell, Paragraph, Row, Wrap},
};
use ratcn::{ButtonVariant, ListItem, Table, Theme, runtime::DeclareCtx};

use crate::model::Project;

use super::{
    nav::{NavMap, nav_comp, nav_table_comp},
    state::{AppState, Msg},
    style::*,
};

pub fn declare_projects(
    ctx: &mut DeclareCtx<'_, AppState, Msg>,
    nav: &NavMap,
    area: Rect,
    theme: &Theme,
) {
    let tight = area.width < 70 || area.height < 20;
    let [toolbar, split] = Layout::vertical([Constraint::Length(1), Constraint::Min(8)])
        .margin(if tight { 0 } else { 1 })
        .spacing(if tight { 0 } else { 1 })
        .areas(area);

    // Layer 2: Collection-level action only; item actions live inside the Detail Card (press → from table!).
    let [tb1, _] = Layout::horizontal([Constraint::Length(17), Constraint::Min(0)]).areas(toolbar);
    nav_comp(
        ctx,
        nav,
        2,
        "proj_new",
        styled_button("+ New Project", ButtonVariant::Default).on_press(|| Msg::NewProject),
        tb1,
    );

    let [left, right] =
        Layout::horizontal([Constraint::Percentage(48), Constraint::Percentage(52)])
            .spacing(1)
            .areas(split);

    let items: Vec<ListItem<u64>> = ctx
        .state()
        .store
        .projects
        .iter()
        .map(|p| ListItem::new(p.id, p.name.clone()))
        .collect();

    let row_count = items.len();
    let table_focused = ctx.state().focus.contains_path(["proj_table"]);
    let ultra_narrow = left.width < 37;
    let narrow_tbl = left.width < 51;
    let tbl_title = if left.width < 34 {
        "Projects"
    } else if left.width < 48 {
        "Projects (Enter · → actions)"
    } else {
        "Managed Projects (Enter selects · → actions)"
    };
    let auth_w = if narrow_tbl { 8u16 } else { 12 };
    let name_w = if narrow_tbl { 12u16 } else { 16 };
    let mut widths = vec![Constraint::Length(name_w)];
    let mut header = vec!["NAME", "DOMAINS", "AUTH", "STATE"];
    if ultra_narrow {
        widths = vec![Constraint::Min(8), Constraint::Length(auth_w)];
        header = vec!["NAME", "AUTH"];
    } else {
        widths.extend([
            Constraint::Min(8),
            Constraint::Length(auth_w),
            Constraint::Length(5),
        ]);
    }
    let room = |taken: u16| usize::from(left.width.saturating_sub(taken).max(6));
    let dom_w = room(name_w + auth_w + 5 + 7);
    let name_w = if ultra_narrow {
        room(auth_w + 5)
    } else {
        usize::from(name_w)
    };
    let table = styled_table(
        Table::new(items, widths)
            .block(card_block(tbl_title, theme, table_focused))
            .header(header)
            .item_focus(|s: &AppState| s.proj_cursor, |c, _| Msg::ProjectCursor(c))
            .selection(|s: &AppState| s.proj_selected, Msg::ProjectSelect)
            .paint_item(move |s, item| {
                let Some(p) = s.store.projects.iter().find(|p| p.id == *item.value) else {
                    return Row::new([""]);
                };
                let mark = if item.selected { "● " } else { "  " };
                let name = trunc_cell(&p.name, name_w.saturating_sub(2));
                let auth = trunc_cell(&p.auth_summary(), usize::from(auth_w));
                let mut cells = vec![Cell::from(format!("{mark}{name}"))];
                if !ultra_narrow {
                    cells.push(Cell::from(domains_cell(p, dom_w)));
                }
                cells.push(Cell::from(auth));
                if !ultra_narrow {
                    cells.push(Cell::from(if p.enabled { "on" } else { "off" }));
                }
                Row::new(cells)
            }),
    );
    // The table spans the layers of the detail card's action rows so → enters them cleanly.
    nav_table_comp(ctx, nav, (3, 4), "proj_table", table, left, row_count);

    let sel_proj = ctx.state().selected_project().cloned();
    let has_sel = sel_proj.is_some();
    let sel_enabled = sel_proj.as_ref().is_none_or(|p| p.enabled);
    let detail_focused = ctx.state().focus.contains_path(["proj_edit"])
        || ctx.state().focus.contains_path(["proj_env"])
        || ctx.state().focus.contains_path(["proj_toggle"])
        || ctx.state().focus.contains_path(["proj_del"]);
    let det_title = if right.width < 36 {
        "Project Details"
    } else {
        "Project Details & Live Caddyfile"
    };
    ctx.paint_widget(card_block(det_title, theme, detail_focused), right);
    let inner_r = Rect::new(
        right.x + 2,
        right.y + 1,
        right.width.saturating_sub(4),
        right.height.saturating_sub(2),
    );
    let gap = u16::from(inner_r.height >= 14);
    let [det_text_area, _, act_row1, _, act_row2] = Layout::vertical([
        Constraint::Min(4),
        Constraint::Length(1),
        Constraint::Length(1),
        Constraint::Length(gap),
        Constraint::Length(1),
    ])
    .areas(inner_r);

    let detail_text = if let Some(p) = sel_proj {
        let sso = &ctx.state().store.status.sso;
        let sso_note = if !p.sso {
            "-".to_string()
        } else if sso.is_active() {
            format!("Sign-in page at https://{}", sso.host)
        } else {
            "The browser's password prompt (no SSO portal)".to_string()
        };
        let groups_str = if p.is_public() {
            "n/a (public)".to_string()
        } else if p.rest_is_open() {
            "anyone, except as the paths say".to_string()
        } else if p.groups.is_empty() {
            "none (nobody can open it)".to_string()
        } else if p.groups_match == "all" && p.groups.len() > 1 {
            format!("{} (all of them needed)", p.groups.join(", "))
        } else {
            p.groups.join(", ")
        };
        let mut rows = vec![
            format!("Name:     {}", p.name),
            format!(
                "State:    {}",
                if p.enabled { "enabled" } else { "disabled" }
            ),
            format!("Auth:     {}", p.auth_summary()),
            format!("SSO Mode: {sso_note}"),
            format!("Groups:   {groups_str}"),
        ];
        let upstream = if p.server.is_empty() {
            format!("Upstream: {}", p.upstream)
        } else {
            let known = &ctx.state().store.servers.servers;
            let server = known.iter().find(|s| s.name == p.server);
            let state = server.map_or("unknown", |s| s.state.as_str());
            format!("Upstream: {} on {} ({state})", p.upstream, p.server)
        };
        rows.insert(2, upstream);
        for (i, d) in p.domains.iter().enumerate() {
            let label = if i == 0 { "Domains:" } else { "" };
            rows.insert(2 + i, format!("{label:<9} https://{d}"));
        }
        if p.domains.is_empty() {
            rows.insert(2, "Domains:  none (Caddy does not serve it)".to_string());
        }
        // What the last look at the DNS found out.
        let bad = ctx.state().store.domains.iter().flat_map(|l| l.hosts());
        for h in bad.filter(|h| h.is_problem() && p.domains.contains(&h.host)) {
            rows.push(format!("DNS:      {} is {}; see Domains", h.host, h.state));
        }
        if !p.rules.is_empty() {
            rows.push(format!("Paths:    {}", p.rules_text()));
        }
        if !p.note.is_empty() {
            rows.push(format!("Note:     {}", p.note));
        }
        if p.loopback_warning {
            rows.push("Warning:  the upstream is not on loopback; reaching it directly gets around the sign-in".to_string());
        }
        rows.push(String::new());
        rows.push(if p.enabled {
            "--- Generated Caddyfile ---".to_string()
        } else {
            "--- Generated Caddyfile (disabled: not in Caddy) ---".to_string()
        });
        format!(
            "{}\n{}",
            rows.join("\n"),
            p.caddyfile_preview.replace('\t', "    ")
        )
    } else if ctx.state().store.projects.is_empty() {
        "No projects yet. Press + New Project to add one.".to_string()
    } else {
        "Select a project to inspect its policy and generated Caddyfile.".to_string()
    };
    ctx.paint_widget(
        Paragraph::new(detail_text).wrap(Wrap { trim: false }),
        det_text_area,
    );

    // Item-level actions right inside the detail card (Layer 3 & Layer 4)
    let narrow_act = inner_r.width < 31;
    let [pa1, _, pa2, _] = Layout::horizontal([
        Constraint::Length(if narrow_act { 8 } else { 14 }),
        Constraint::Length(1),
        Constraint::Length(if narrow_act { 11 } else { 13 }),
        Constraint::Min(0),
    ])
    .areas(act_row1);
    nav_comp(
        ctx,
        nav,
        3,
        "proj_edit",
        styled_button(
            if narrow_act { "Edit" } else { "Edit Project" },
            ButtonVariant::Secondary,
        )
        .disabled(!has_sel)
        .on_press(|| Msg::EditProject),
        pa1,
    );
    nav_comp(
        ctx,
        nav,
        3,
        "proj_env",
        styled_button("Show .env", ButtonVariant::Secondary)
            .disabled(!has_sel)
            .on_press(|| Msg::ProjectEnv),
        pa2,
    );

    let [pb1, _, pb2, _] = Layout::horizontal([
        Constraint::Length(if narrow_act { 10 } else { 14 }),
        Constraint::Length(1),
        Constraint::Length(if narrow_act { 9 } else { 12 }),
        Constraint::Min(0),
    ])
    .areas(act_row2);
    nav_comp(
        ctx,
        nav,
        4,
        "proj_toggle",
        styled_button(
            if sel_enabled { "Disable" } else { "Enable" },
            if sel_enabled {
                ButtonVariant::Destructive
            } else {
                ButtonVariant::Secondary
            },
        )
        .disabled(!has_sel)
        .on_press(|| Msg::ToggleProject),
        pb1,
    );
    nav_comp(
        ctx,
        nav,
        4,
        "proj_del",
        styled_button("Delete", ButtonVariant::Destructive)
            .disabled(!has_sel)
            .on_press(|| Msg::DeleteProject),
        pb2,
    );
}

/// The first domain and how many more there are.
fn domains_cell(p: &Project, width: usize) -> String {
    let end = match p.domains.len() {
        0 => return "none".to_string(),
        1 => String::new(),
        n => format!(" +{}", n - 1),
    };
    let room = width.saturating_sub(end.len());
    format!("{}{end}", trunc_cell(&p.domains[0], room))
}
