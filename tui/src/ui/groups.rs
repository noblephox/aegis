//! Groups: which users can open which projects.

use ratatui::{
    layout::{Constraint, Layout, Rect},
    widgets::{Cell, Paragraph, Row, Wrap},
};
use ratcn::{ButtonVariant, ListItem, Table, Theme, runtime::DeclareCtx};

use crate::time;

use super::{
    nav::{NavMap, nav_comp, nav_table_comp},
    state::{AppState, Msg},
    style::*,
};

pub fn declare_groups(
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

    // Layer 2: Collection-level action only; Delete Group sits inside Group Membership card!
    let [b1, _] = Layout::horizontal([Constraint::Length(14), Constraint::Min(0)]).areas(toolbar);
    nav_comp(
        ctx,
        nav,
        2,
        "grp_new",
        styled_button("+ New Group", ButtonVariant::Default).on_press(|| Msg::NewGroup),
        b1,
    );

    let [left, right] =
        Layout::horizontal([Constraint::Percentage(52), Constraint::Percentage(48)])
            .spacing(1)
            .areas(split);

    let items: Vec<ListItem<String>> = ctx
        .state()
        .store
        .groups
        .iter()
        .map(|g| ListItem::new(g.name.clone(), g.name.clone()))
        .collect();
    let row_count = items.len();
    let table_focused = ctx.state().focus.contains_path(["grp_table"]);
    let tbl_title = if left.width < 38 {
        "Groups"
    } else {
        "Groups (Enter selects · → actions)"
    };
    let table = if left.width < 40 {
        let name_w = left.width.saturating_sub(17).max(8) as usize;
        styled_table(
            Table::new(
                items,
                [
                    Constraint::Min(10),
                    Constraint::Length(5),
                    Constraint::Length(5),
                ],
            )
            .block(card_block(tbl_title, theme, table_focused))
            .header(["NAME", "USERS", "PROJS"])
            .item_focus(
                |s: &AppState| s.group_cursor.clone(),
                |c, _| Msg::GroupCursor(c),
            )
            .selection(|s: &AppState| s.group_selected.clone(), Msg::GroupSelect)
            .paint_item(move |s, item| {
                if let Some(g) = s.store.groups.iter().find(|g| g.name == *item.value) {
                    let mark = if item.selected { "● " } else { "  " };
                    Row::new([
                        Cell::from(format!("{mark}{}", trunc_cell(&g.name, name_w))),
                        Cell::from(s.store.group_users(&g.name).len().to_string()),
                        Cell::from(s.store.group_projects(&g.name).len().to_string()),
                    ])
                } else {
                    Row::new(["", "", ""])
                }
            }),
        )
    } else {
        // Exact DESCRIPTION width = left.width - 2(borders) - (13+5+5) - 3(gaps) = left.width - 28
        let desc_w = left.width.saturating_sub(28).max(10) as usize;
        styled_table(
            Table::new(
                items,
                [
                    Constraint::Length(13),
                    Constraint::Length(5),
                    Constraint::Length(5),
                    Constraint::Min(12),
                ],
            )
            .block(card_block(tbl_title, theme, table_focused))
            .header(["NAME", "USERS", "PROJS", "DESCRIPTION"])
            .item_focus(
                |s: &AppState| s.group_cursor.clone(),
                |c, _| Msg::GroupCursor(c),
            )
            .selection(|s: &AppState| s.group_selected.clone(), Msg::GroupSelect)
            .paint_item(move |s, item| {
                if let Some(g) = s.store.groups.iter().find(|g| g.name == *item.value) {
                    let mark = if item.selected { "● " } else { "  " };
                    Row::new([
                        Cell::from(format!("{mark}{}", trunc_cell(&g.name, 11))),
                        Cell::from(s.store.group_users(&g.name).len().to_string()),
                        Cell::from(s.store.group_projects(&g.name).len().to_string()),
                        Cell::from(trunc_cell(&g.description, desc_w)),
                    ])
                } else {
                    Row::new(["", "", "", ""])
                }
            }),
        )
    };
    nav_table_comp(ctx, nav, (3, 3), "grp_table", table, left, row_count);

    let has_sel = ctx.state().selected_group().is_some();
    let detail_focused = ctx.state().focus.contains_path(["grp_del"])
        || ctx.state().focus.contains_path(["grp_edit"]);
    ctx.paint_widget(card_block("Group Membership", theme, detail_focused), right);
    let inner_r = Rect::new(
        right.x + 2,
        right.y + 1,
        right.width.saturating_sub(4),
        right.height.saturating_sub(2),
    );
    let [det_area, _, act_row] = Layout::vertical([
        Constraint::Min(6),
        Constraint::Length(1),
        Constraint::Length(1),
    ])
    .areas(inner_r);

    let detail = if let Some(g) = ctx.state().selected_group() {
        let members = ctx.state().store.group_users(&g.name);
        let projs = ctx.state().store.group_projects(&g.name);
        let since = time::date(&g.created_at);
        let compact_det = det_area.height < 14;
        if compact_det {
            format!(
                "Group: {}\nDesc:  {}\nAdded to: {}\nSince: {}\nMembers ({}): {}\nProjects ({}): {}",
                g.name,
                if g.description.is_empty() {
                    "-"
                } else {
                    &g.description
                },
                g.added_to(),
                since,
                members.len(),
                if members.is_empty() {
                    "none".to_string()
                } else {
                    members.join(", ")
                },
                projs.len(),
                if projs.is_empty() {
                    "none".to_string()
                } else {
                    projs.join(", ")
                }
            )
        } else {
            format!(
                "Group:       {}\nDescription: {}\nAdded to:    {}\nCreated:     {}\n\nMembers ({}):\n  {}\n\nProjects ({}):\n  {}",
                g.name,
                if g.description.is_empty() {
                    "-"
                } else {
                    &g.description
                },
                g.added_to(),
                since,
                members.len(),
                if members.is_empty() {
                    "none".to_string()
                } else {
                    members.join(", ")
                },
                projs.len(),
                if projs.is_empty() {
                    "none".to_string()
                } else {
                    projs.join(", ")
                }
            )
        }
    } else if ctx.state().store.groups.is_empty() {
        "No groups yet. Press + New Group to add one.".to_string()
    } else {
        "Select a group.".to_string()
    };
    ctx.paint_widget(Paragraph::new(detail).wrap(Wrap { trim: true }), det_area);

    let narrow = inner_r.width < 28;
    let [eb, _, db, _] = Layout::horizontal([
        Constraint::Length(if narrow { 6 } else { 12 }),
        Constraint::Length(1),
        Constraint::Length(if narrow { 8 } else { 14 }),
        Constraint::Min(0),
    ])
    .areas(act_row);
    nav_comp(
        ctx,
        nav,
        3,
        "grp_edit",
        styled_button(
            if narrow { "Edit" } else { "Edit Group" },
            ButtonVariant::Secondary,
        )
        .disabled(!has_sel)
        .on_press(|| Msg::EditGroup),
        eb,
    );
    nav_comp(
        ctx,
        nav,
        3,
        "grp_del",
        styled_button(
            if narrow { "Delete" } else { "Delete Group" },
            ButtonVariant::Destructive,
        )
        .disabled(!has_sel)
        .on_press(|| Msg::DeleteGroup),
        db,
    );
}
