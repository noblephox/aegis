//! Users: their groups and credentials.

use ratatui::{
    layout::{Constraint, Layout, Rect},
    widgets::{Cell, Paragraph, Row, Wrap},
};
use ratcn::{ButtonVariant, ListItem, Table, Theme, runtime::DeclareCtx};

use crate::model::expired;

use super::{
    nav::{NavMap, nav_comp, nav_table_comp},
    state::{AppState, Msg, ends},
    style::*,
};

pub fn declare_users(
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

    // Layer 2: Collection-level action only; user actions live inside the Detail Card!
    let [b1, _] = Layout::horizontal([Constraint::Length(14), Constraint::Min(0)]).areas(toolbar);
    nav_comp(
        ctx,
        nav,
        2,
        "usr_new",
        styled_button("+ New User", ButtonVariant::Default).on_press(|| Msg::NewUser),
        b1,
    );

    let [left, right] =
        Layout::horizontal([Constraint::Percentage(48), Constraint::Percentage(52)])
            .spacing(1)
            .areas(split);

    let items: Vec<ListItem<u64>> = ctx
        .state()
        .store
        .users
        .iter()
        .map(|u| ListItem::new(u.id, u.username.clone()))
        .collect();

    let row_count = items.len();
    let table_focused = ctx.state().focus.contains_path(["usr_table"]);
    let ultra_narrow = left.width < 37;
    let narrow_tbl = left.width < 52;
    let tbl_title = if left.width < 36 {
        "Users"
    } else {
        "Users (Enter selects · → actions)"
    };
    let table = if ultra_narrow {
        let cred_w = 8u16;
        let name_w = left.width.saturating_sub(cred_w + 5).max(8) as usize;
        styled_table(
            Table::new(items, [Constraint::Min(10), Constraint::Length(cred_w)])
                .block(card_block(tbl_title, theme, table_focused))
                .header(["USERNAME", "CREDS"])
                .item_focus(|s: &AppState| s.user_cursor, |c, _| Msg::UserCursor(c))
                .selection(|s: &AppState| s.user_selected, Msg::UserSelect)
                .paint_item(move |s, item| {
                    if let Some(u) = s.store.users.iter().find(|u| u.id == *item.value) {
                        let mark = if item.selected { "● " } else { "  " };
                        Row::new([
                            Cell::from(format!("{mark}{}", trunc_cell(&u.username, name_w))),
                            Cell::from(trunc_cell(&u.creds_summary(), cred_w as usize)),
                        ])
                    } else {
                        Row::new(["", ""])
                    }
                }),
        )
    } else {
        let (grp_w, cred_w, state_w, name_min) = if narrow_tbl {
            (8u16, 8u16, 5u16, 11u16)
        } else {
            (12u16, 14u16, 6u16, 14u16)
        };
        let cred_hdr = if narrow_tbl { "CREDS" } else { "CREDENTIALS" };
        let name_w = left
            .width
            .saturating_sub(grp_w + cred_w + state_w + 7)
            .max(name_min.saturating_sub(2)) as usize;
        styled_table(
            Table::new(
                items,
                [
                    Constraint::Min(name_min),
                    Constraint::Length(grp_w),
                    Constraint::Length(cred_w),
                    Constraint::Length(state_w),
                ],
            )
            .block(card_block(tbl_title, theme, table_focused))
            .header(["USERNAME", "GROUPS", cred_hdr, "STATE"])
            .item_focus(|s: &AppState| s.user_cursor, |c, _| Msg::UserCursor(c))
            .selection(|s: &AppState| s.user_selected, Msg::UserSelect)
            .paint_item(move |s, item| {
                if let Some(u) = s.store.users.iter().find(|u| u.id == *item.value) {
                    let mark = if item.selected { "● " } else { "  " };
                    Row::new([
                        Cell::from(format!("{mark}{}", trunc_cell(&u.username, name_w))),
                        Cell::from(if u.groups.is_empty() {
                            "-".to_string()
                        } else {
                            trunc_cell(&u.groups.join(","), grp_w as usize)
                        }),
                        Cell::from(trunc_cell(&u.creds_summary(), cred_w as usize)),
                        Cell::from(if u.enabled { "on" } else { "off" }),
                    ])
                } else {
                    Row::new(["", "", "", ""])
                }
            }),
        )
    };
    nav_table_comp(ctx, nav, (3, 5), "usr_table", table, left, row_count);

    let sel = ctx.state().selected_user().cloned();
    let has_sel = sel.is_some();
    let is_enabled = sel.as_ref().is_none_or(|u| u.enabled);
    let has_mtls = sel.as_ref().is_some_and(|u| u.mtls.is_some());
    let has_tok = sel.as_ref().is_some_and(|u| u.token.is_some());
    let has_pass = sel.as_ref().is_some_and(|u| u.sso.is_some());
    let has_sessions = sel.as_ref().is_some_and(|u| u.sessions > 0);

    let detail_focused = ctx.state().focus.contains_path(["usr_mtls"])
        || ctx.state().focus.contains_path(["usr_tok"])
        || ctx.state().focus.contains_path(["usr_sso"])
        || ctx.state().focus.contains_path(["usr_edit"])
        || ctx.state().focus.contains_path(["usr_toggle"])
        || ctx.state().focus.contains_path(["usr_logout"])
        || ctx.state().focus.contains_path(["usr_del"]);
    ctx.paint_widget(
        card_block("User Detail & Credentials", theme, detail_focused),
        right,
    );
    let inner_r = Rect::new(
        right.x + 2,
        right.y + 1,
        right.width.saturating_sub(4),
        right.height.saturating_sub(2),
    );
    let gap = u16::from(inner_r.height >= 15);
    let [det_area, _, act_row1, _, act_row2, _, act_row3] = Layout::vertical([
        Constraint::Min(6),
        Constraint::Length(1),
        Constraint::Length(1),
        Constraint::Length(gap),
        Constraint::Length(1),
        Constraint::Length(gap),
        Constraint::Length(1),
    ])
    .areas(inner_r);

    let compact_det = det_area.height < 13;
    let detail = if let Some(u) = sel {
        let state = |at: Option<&str>| {
            if at.is_some_and(expired) {
                "Expired"
            } else {
                "Active"
            }
        };
        let mtls_str = u.mtls.as_ref().map_or_else(
            || "Not issued".to_string(),
            |c| {
                let serial = trunc_cell(&c.serial, 10);
                let at = Some(c.not_after.as_str());
                format!("{} · {serial} · {}", state(at), ends(at))
            },
        );
        let tok_str = u.token.as_ref().map_or_else(
            || "Not issued".to_string(),
            |t| {
                let at = t.expires_at.as_deref();
                format!("{} · {}_•••• · {}", state(at), t.prefix, ends(at))
            },
        );
        let sso_str = if u.sso.is_none() {
            "Not set".to_string()
        } else if ctx.state().store.status.sso.is_active() {
            format!("Active · {} session(s)", u.sessions)
        } else {
            "Active · browser's password prompt".to_string()
        };
        let groups_str = if u.groups.is_empty() {
            "none (cannot access protected projects)".to_string()
        } else {
            u.groups.join(", ")
        };
        let note_str = if u.note.is_empty() { "-" } else { &u.note };
        if compact_det {
            format!(
                "User:   {} ({})\nGroups: {groups_str}\nNote:   {note_str}\nmTLS:   {mtls_str}\nToken:  {tok_str}\nSSO:    {sso_str}",
                u.username,
                if u.enabled { "enabled" } else { "disabled" },
            )
        } else {
            format!(
                "Username: {}\nStatus:   {}\nGroups:   {groups_str}\nNote:     {note_str}\n\n[mTLS Client Cert]\n  {mtls_str}\n\n[API Token]\n  {tok_str}\n\n[SSO Password]\n  {sso_str}",
                u.username,
                if u.enabled { "enabled" } else { "disabled" },
            )
        }
    } else if ctx.state().store.users.is_empty() {
        "No users yet. Press + New User to add one.".to_string()
    } else {
        "Select a user to inspect credentials.".to_string()
    };
    ctx.paint_widget(Paragraph::new(detail).wrap(Wrap { trim: true }), det_area);

    // Row 1 (Layer 3): credentials (3 responsive tiers: 60-col, 80-col, 120-col!)
    let (mtls_lbl, tok_lbl, sso_lbl, w1, w2, w3) = if inner_r.width < 33 {
        ("mTLS", "Token", "SSO", 6u16, 7u16, 5u16)
    } else if inner_r.width < 45 {
        ("mTLS", "Token", "Password", 8u16, 9u16, 10u16)
    } else {
        (
            if has_mtls {
                "mTLS Cert…"
            } else {
                "Issue mTLS"
            },
            if has_tok {
                "API Token…"
            } else {
                "Issue Token"
            },
            if has_pass {
                "Password…"
            } else {
                "Set Password"
            },
            13u16,
            14u16,
            15u16,
        )
    };
    let [ua1, _, ua2, _, ua3, _] = Layout::horizontal([
        Constraint::Length(w1),
        Constraint::Length(1),
        Constraint::Length(w2),
        Constraint::Length(1),
        Constraint::Length(w3),
        Constraint::Min(0),
    ])
    .areas(act_row1);
    nav_comp(
        ctx,
        nav,
        3,
        "usr_mtls",
        styled_button(mtls_lbl, ButtonVariant::Secondary)
            .disabled(!has_sel)
            .on_press(|| Msg::Certificate),
        ua1,
    );
    nav_comp(
        ctx,
        nav,
        3,
        "usr_tok",
        styled_button(tok_lbl, ButtonVariant::Secondary)
            .disabled(!has_sel)
            .on_press(|| Msg::Token),
        ua2,
    );
    nav_comp(
        ctx,
        nav,
        3,
        "usr_sso",
        styled_button(sso_lbl, ButtonVariant::Secondary)
            .disabled(!has_sel)
            .on_press(|| Msg::Password),
        ua3,
    );

    // Row 2 (Layer 4): the user; row 3 (Layer 5): taking access away.
    let [ub1, _, ub2, _] = Layout::horizontal([
        Constraint::Length(if inner_r.width < 33 { 8 } else { 11 }),
        Constraint::Length(1),
        Constraint::Length(10),
        Constraint::Min(0),
    ])
    .areas(act_row2);
    nav_comp(
        ctx,
        nav,
        4,
        "usr_edit",
        styled_button(
            if inner_r.width < 33 {
                "Edit"
            } else {
                "Edit User"
            },
            ButtonVariant::Secondary,
        )
        .disabled(!has_sel)
        .on_press(|| Msg::EditUser),
        ub1,
    );
    if has_sessions {
        nav_comp(
            ctx,
            nav,
            4,
            "usr_logout",
            styled_button("Sign out", ButtonVariant::Destructive).on_press(|| Msg::SignOut),
            ub2,
        );
    }
    let [uc1, _, uc2, _] = Layout::horizontal([
        Constraint::Length(9),
        Constraint::Length(1),
        Constraint::Length(8),
        Constraint::Min(0),
    ])
    .areas(act_row3);
    nav_comp(
        ctx,
        nav,
        5,
        "usr_toggle",
        styled_button(
            if is_enabled { "Disable" } else { "Enable" },
            if is_enabled {
                ButtonVariant::Destructive
            } else {
                ButtonVariant::Secondary
            },
        )
        .disabled(!has_sel)
        .on_press(|| Msg::ToggleUser),
        uc1,
    );
    nav_comp(
        ctx,
        nav,
        5,
        "usr_del",
        styled_button("Delete", ButtonVariant::Destructive)
            .disabled(!has_sel)
            .on_press(|| Msg::DeleteUser),
        uc2,
    );
}
