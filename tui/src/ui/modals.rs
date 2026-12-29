//! Drawing the dialogs.

use ratatui::{
    layout::{Constraint, Layout, Rect},
    style::{Color, Style},
    text::Span,
    widgets::{Paragraph, Wrap},
};
use ratcn::{
    ButtonVariant, Checkbox, Dialog, Input, Theme,
    runtime::{ChildId, DeclareCtx},
};

use super::{
    forms::{Form, Row},
    nav::{NavMap, nav_modal_comp},
    state::{ActiveModal, AppState, MODAL_ID, Msg},
    style::{solve_readable_fg, styled_button, styled_checkbox, styled_input, trunc_cell},
};

type Buttons = Vec<(&'static str, String, ButtonVariant, Msg)>;

/// Rows a dialog needs besides its content: border, padding, footer and gap.
const CHROME: u16 = 6;
const GROUPS_PER_ROW: usize = 3;
const MAX_GROUP_ROWS: usize = 3;

fn declare_modal_footer(
    dctx: &mut DeclareCtx<'_, AppState, Msg>,
    nav: &NavMap,
    layer: usize,
    buttons: Buttons,
) {
    let area = dctx.area();
    let width = |label: &str| (Span::raw(label).width() as u16 + 4).max(8);
    let total_w: u16 = buttons.iter().map(|(_, l, _, _)| width(l)).sum::<u16>()
        + buttons.len().saturating_sub(1) as u16;
    let mut x = area.x + area.width.saturating_sub(total_w);
    for (id, label, variant, msg) in buttons {
        let avail = area.right().saturating_sub(x);
        if avail < 4 {
            break;
        }
        let w = width(&label).min(avail);
        nav_modal_comp(
            dctx,
            nav,
            layer,
            id,
            styled_button(label, variant).on_press(move || msg.clone()),
            Rect::new(x, area.y, w, 1),
        );
        x = x.saturating_add(w + 1);
    }
}

/// `text` in lines of at most `width` cells, broken between words where that
/// is possible, and cut to `max` lines.
pub fn wrap(text: &str, width: usize, max: usize) -> Vec<String> {
    let width = width.max(1);
    let cells = |s: &str| Span::raw(s).width();
    let mut out: Vec<String> = Vec::new();
    for line in text.lines() {
        let mut cur = String::new();
        for word in line.split_inclusive(' ') {
            if !cur.is_empty() && cells(&cur) + cells(word.trim_end()) > width {
                out.push(std::mem::take(&mut cur));
            }
            for ch in word.chars().filter(|c| !c.is_control()) {
                let mut buf = [0; 4];
                if cells(&cur) + cells(ch.encode_utf8(&mut buf)) > width {
                    if ch == ' ' {
                        continue;
                    }
                    out.push(std::mem::take(&mut cur));
                }
                cur.push(ch);
            }
        }
        out.push(cur);
    }
    if out.len() > max {
        out.truncate(max);
        if let Some(last) = out.last_mut() {
            *last = trunc_cell(&format!("{last} ……"), width);
        }
    }
    out
}

/// A dialog with text in it, never higher than the screen.
fn text_dialog(
    title: String,
    text: &str,
    width: u16,
    area: Rect,
    color: Color,
) -> Dialog<AppState, Msg> {
    let width = width.min(area.width.saturating_sub(2));
    let lines = wrap(
        text,
        usize::from(width.saturating_sub(4)),
        usize::from(area.height.saturating_sub(CHROME).max(1)),
    );
    Dialog::new()
        .title(trunc_cell(&title, usize::from(width.saturating_sub(6))))
        .outer_width(width)
        .on_dismiss(|| Msg::ModalClose)
        .content(
            lines.len() as u16,
            move |dctx: &mut DeclareCtx<'_, AppState, Msg>| {
                let area = dctx.area();
                dctx.paint_widget(
                    Paragraph::new(lines.join("\n")).style(Style::default().fg(color)),
                    area,
                );
            },
        )
}

pub fn declare_modal(
    ctx: &mut DeclareCtx<'_, AppState, Msg>,
    nav: &NavMap,
    area: Rect,
    theme: &Theme,
) {
    let Some(modal) = ctx.state().modal.clone() else {
        return;
    };
    let busy = ctx.state().is_dialog_busy();
    let cancel = || {
        (
            "cancel",
            "Cancel".to_string(),
            ButtonVariant::Secondary,
            Msg::ModalClose,
        )
    };
    let nav_foot = nav.clone();
    let fg = theme.foreground;

    let dialog = match modal {
        ActiveModal::Form(form) => {
            let all: Vec<String> = ctx
                .state()
                .store
                .groups
                .iter()
                .map(|g| g.name.clone())
                .collect();
            // On a small screen a long error takes the room of the groups, for
            // as long as the cursor is still on the button that brought it.
            let focus = &ctx.state().focus;
            let on_save = focus.contains_path([MODAL_ID, "save"]);
            form_dialog(*form, all, busy, on_save, nav, area, theme)
        }
        ActiveModal::Shown(s) => {
            let mut buttons: Buttons = Vec::new();
            if s.copy.is_some() {
                buttons.push((
                    "copy",
                    "Copy (OSC 52)".to_string(),
                    ButtonVariant::Secondary,
                    Msg::CopyShown,
                ));
            }
            buttons.push((
                "done",
                "Done".to_string(),
                ButtonVariant::Default,
                Msg::ModalClose,
            ));
            // Wide enough for a 64 character secret on one line.
            text_dialog(s.title, &s.body, 84, area, fg).footer(1, move |fctx| {
                declare_modal_footer(fctx, &nav_foot, 0, buttons);
            })
        }
        ActiveModal::Choice {
            title,
            body,
            buttons,
        } => {
            let buttons = buttons
                .into_iter()
                .map(|b| (b.id, b.label.to_string(), b.variant, b.msg))
                .collect();
            text_dialog(title, &body, 58, area, fg).footer(1, move |fctx| {
                declare_modal_footer(fctx, &nav_foot, 0, buttons);
            })
        }
        ActiveModal::Confirm(c) => {
            let label = if busy {
                "Working…".to_string()
            } else {
                c.action_label
            };
            let buttons = vec![
                cancel(),
                (
                    "confirm",
                    label,
                    ButtonVariant::Destructive,
                    Msg::ModalSubmit,
                ),
            ];
            text_dialog(c.title, &c.description, 60, area, fg).footer(1, move |fctx| {
                declare_modal_footer(fctx, &nav_foot, 0, buttons);
            })
        }
        ActiveModal::Progress => {
            let Some(run) = &ctx.state().module_run else {
                return;
            };
            let width = 76u16.min(area.width.saturating_sub(2));
            let inner = usize::from(width.saturating_sub(4));
            let height = usize::from(area.height.saturating_sub(CHROME).clamp(3, 12));
            let (last, color) = match &run.result {
                None => (
                    "This can take a minute…".to_string(),
                    theme.muted_foreground,
                ),
                Some(Ok(())) => (
                    "Done.".to_string(),
                    solve_readable_fg(theme.primary, theme.surface, theme),
                ),
                Some(Err(e)) => (
                    format!("It failed: {e}"),
                    solve_readable_fg(theme.destructive, theme.surface, theme),
                ),
            };
            let last = wrap(&last, inner, height - 1);
            // The newest lines stay in view.
            let lines: Vec<String> = run
                .lines
                .iter()
                .flat_map(|l| wrap(l, inner, height))
                .collect();
            let room = height - last.len();
            let lines = lines[lines.len().saturating_sub(room)..].join("\n");
            let label = if run.is_running() { "Hide" } else { "Done" };
            Dialog::new()
                .title(run.title.clone())
                .outer_width(width)
                .on_dismiss(|| Msg::ModalClose)
                .content(
                    height as u16,
                    move |dctx: &mut DeclareCtx<'_, AppState, Msg>| {
                        let [body, end] = Layout::vertical([
                            Constraint::Min(0),
                            Constraint::Length(last.len() as u16),
                        ])
                        .areas(dctx.area());
                        dctx.paint_widget(
                            Paragraph::new(lines).style(Style::default().fg(fg)),
                            body,
                        );
                        dctx.paint_widget(
                            Paragraph::new(last.join("\n")).style(Style::default().fg(color)),
                            end,
                        );
                    },
                )
                .footer(1, move |fctx| {
                    let done = (
                        "done",
                        label.to_string(),
                        ButtonVariant::Default,
                        Msg::ModalClose,
                    );
                    declare_modal_footer(fctx, &nav_foot, 0, vec![done]);
                })
        }
    };

    ctx.modal(MODAL_ID, dialog, area);
}

fn form_dialog(
    form: Form,
    all_groups: Vec<String>,
    busy: bool,
    on_save: bool,
    nav: &NavMap,
    area: Rect,
    theme: &Theme,
) -> Dialog<AppState, Msg> {
    let width = 68u16.min(area.width.saturating_sub(2));
    let inner = usize::from(width.saturating_sub(4));
    let room = area.height.saturating_sub(CHROME);

    let fields_h: u16 = form.rows.iter().map(|r| r.height()).sum();
    let mut has_groups = form.groups.is_some() && !all_groups.is_empty();
    if let Some(e) = &form.error {
        let lines = wrap(e, inner, 5).len() as u16;
        has_groups &= !on_save || room >= fields_h + 2 + lines;
    }
    let want_rows = if has_groups {
        all_groups
            .len()
            .div_ceil(GROUPS_PER_ROW)
            .min(MAX_GROUP_ROWS)
    } else {
        0
    };
    let least_groups = if has_groups { 2 } else { 0 };
    let (text, color) = match &form.error {
        Some(e) => (
            e.clone(),
            solve_readable_fg(theme.destructive, theme.surface, theme),
        ),
        None if form.is_public() => (
            "Public: anybody can open it, without signing in.".to_string(),
            solve_readable_fg(theme.warning, theme.surface, theme),
        ),
        None => (form.live_hint(), theme.muted_foreground),
    };
    let text_room = room.saturating_sub(fields_h + least_groups);
    let text = if text_room == 0 {
        Vec::new()
    } else {
        wrap(&text, inner, usize::from(text_room.min(5)))
    };
    let text_h = text.len() as u16;
    let groups_h = if has_groups {
        (room.saturating_sub(fields_h + text_h)).clamp(2, 1 + want_rows as u16)
    } else {
        0
    };
    // A blank line before each part where the screen has room for it.
    let gaps = u16::from(has_groups) + u16::from(text_h > 0);
    let gap = u16::from(room >= fields_h + text_h + groups_h + gaps);
    let content_h = fields_h + text_h + groups_h + gaps * gap;

    let group_layer = form.rows.len();
    let group_rows = usize::from(groups_h.saturating_sub(1));
    let footer_layer = group_layer + 1 + group_rows;
    let mut buttons: Buttons = vec![(
        "cancel",
        "Cancel".to_string(),
        ButtonVariant::Secondary,
        Msg::ModalClose,
    )];
    for (id, label, variant, msg) in form.extra.clone() {
        buttons.push((id, label.to_string(), variant, msg));
    }
    let submit = if busy { "Working…" } else { form.submit };
    buttons.push((
        "save",
        submit.to_string(),
        form.submit_variant,
        Msg::ModalSubmit,
    ));

    let title = trunc_cell(&form.title, inner.saturating_sub(2));
    let (nav_body, nav_foot) = (nav.clone(), nav.clone());
    Dialog::new()
        .title(title)
        .outer_width(width)
        .on_dismiss(|| Msg::ModalClose)
        .content(
            content_h,
            move |dctx: &mut DeclareCtx<'_, AppState, Msg>| {
                let area = dctx.area();
                let mut y = area.y;
                for (layer, row) in form.rows.iter().enumerate() {
                    let line = Rect::new(area.x, y, area.width, 3);
                    match *row {
                        Row::Input(i) => declare_input(dctx, &nav_body, layer, &form, i, line),
                        Row::Pair(a, b) => {
                            let [left, right] =
                                Layout::horizontal([Constraint::Fill(1), Constraint::Fill(1)])
                                    .spacing(1)
                                    .areas(line);
                            declare_input(dctx, &nav_body, layer, &form, a, left);
                            declare_input(dctx, &nav_body, layer, &form, b, right);
                        }
                        Row::Line => {
                            let line = Rect { height: 1, ..line };
                            declare_line(dctx, &nav_body, layer, &form, line);
                        }
                        Row::Checks => {
                            let line = Rect { height: 1, ..line };
                            declare_checks(dctx, &nav_body, layer, &form, line);
                        }
                    }
                    y += row.height();
                }
                if text_h > 0 {
                    y += gap;
                    dctx.paint_widget(
                        Paragraph::new(text.join("\n"))
                            .wrap(Wrap { trim: false })
                            .style(Style::default().fg(color)),
                        Rect::new(area.x, y, area.width, text_h),
                    );
                    y += text_h;
                }
                if has_groups {
                    y += gap;
                    declare_groups(
                        dctx,
                        &nav_body,
                        group_layer,
                        &form,
                        &all_groups,
                        Rect::new(area.x, y, area.width, groups_h),
                    );
                }
            },
        )
        .footer(1, move |fctx| {
            declare_modal_footer(fctx, &nav_foot, footer_layer, buttons);
        })
}

fn declare_input(
    dctx: &mut DeclareCtx<'_, AppState, Msg>,
    nav: &NavMap,
    layer: usize,
    form: &Form,
    i: usize,
    area: Rect,
) {
    let field = &form.inputs[i];
    let focused = dctx.state().focus.contains_path([MODAL_ID, field.id]);
    let mut input = Input::new()
        .title(trunc_cell(
            &form.input_title(i),
            usize::from(area.width.saturating_sub(4)),
        ))
        .placeholder(field.placeholder.clone())
        .value(
            move |s: &AppState| match &s.modal {
                Some(ActiveModal::Form(f)) => &f.inputs[i].value,
                _ => unreachable!("the form is drawn only while it is open"),
            },
            move |v| Msg::FormInput(i, v),
        )
        .on_submit(|| Msg::ModalAdvanceField);
    if field.secret {
        input = input.mask_char('•');
    }
    nav_modal_comp(
        dctx,
        nav,
        layer,
        field.id,
        styled_input(input, focused),
        area,
    );
}

fn declare_picker(
    dctx: &mut DeclareCtx<'_, AppState, Msg>,
    nav: &NavMap,
    layer: usize,
    form: &Form,
    i: usize,
    area: Rect,
) -> u16 {
    let picker = &form.pickers[i];
    let text = trunc_cell(&picker.text(), usize::from(area.width.saturating_sub(2)));
    let w = (Span::raw(&text).width() as u16 + 2).min(area.width);
    nav_modal_comp(
        dctx,
        nav,
        layer,
        picker.id,
        styled_button(text, ButtonVariant::Secondary).on_press(move || Msg::FormPick(i)),
        Rect { width: w, ..area },
    );
    w
}

fn declare_line(
    dctx: &mut DeclareCtx<'_, AppState, Msg>,
    nav: &NavMap,
    layer: usize,
    form: &Form,
    area: Rect,
) {
    let mut x = area.x;
    for i in 0..form.pickers.len() {
        let left = area.right().saturating_sub(x);
        if left < 6 {
            break;
        }
        x += 1 + declare_picker(dctx, nav, layer, form, i, Rect::new(x, area.y, left, 1));
    }
}

fn declare_checks(
    dctx: &mut DeclareCtx<'_, AppState, Msg>,
    nav: &NavMap,
    layer: usize,
    form: &Form,
    area: Rect,
) {
    let mut x = area.x;
    for (i, check) in form.checks.iter().enumerate() {
        let w = (Span::raw(check.label).width() as u16 + 5).min(area.right().saturating_sub(x));
        let focused = dctx.state().focus.contains_path([MODAL_ID, check.id]);
        let off = form.is_public() && !check.id.ends_with("_pub");
        nav_modal_comp(
            dctx,
            nav,
            layer,
            check.id,
            styled_checkbox(
                Checkbox::new(check.label).disabled(off).checked(
                    move |s: &AppState| match &s.modal {
                        Some(ActiveModal::Form(f)) => f.checks[i].on,
                        _ => false,
                    },
                    move |on| Msg::FormCheck(i, on),
                ),
                focused,
            ),
            Rect::new(x, area.y, w, 1),
        );
        x += w + 1;
    }
}

/// The groups as checkboxes, page by page when there are many.
fn declare_groups(
    dctx: &mut DeclareCtx<'_, AppState, Msg>,
    nav: &NavMap,
    layer: usize,
    form: &Form,
    all: &[String],
    area: Rect,
) {
    let rows = usize::from(area.height.saturating_sub(1));
    let per_page = rows * GROUPS_PER_ROW;
    if per_page == 0 {
        return;
    }
    let pages = all.len().div_ceil(per_page);
    let page = form.group_page % pages;
    let chosen = form.groups.as_ref().map_or(0, Vec::len);
    let label = format!("Groups ({chosen} of {} chosen):", all.len());
    let line = Rect { height: 1, ..area };
    dctx.paint_widget(Paragraph::new(label), line);
    if pages > 1 {
        let text = format!("More ({}/{pages})", page + 1);
        let w = text.len() as u16 + 2;
        nav_modal_comp(
            dctx,
            nav,
            layer,
            "more_groups",
            styled_button(text, ButtonVariant::Secondary).on_press(|| Msg::FormNextGroups),
            Rect::new(line.right().saturating_sub(w), line.y, w, 1),
        );
    }
    let col_w = area.width / GROUPS_PER_ROW as u16;
    let off = form.is_public();
    let shown = all.iter().skip(page * per_page).take(per_page);
    for (i, g) in shown.enumerate() {
        let (row, col) = (i / GROUPS_PER_ROW, i % GROUPS_PER_ROW);
        let id = ChildId::from(format!("grp_{g}"));
        let focused = dctx
            .state()
            .focus
            .contains_path([ChildId::from(MODAL_ID), id.clone()]);
        let (read, write) = (g.clone(), g.clone());
        // "[x] " takes 4 cells, and one stays free before the next column.
        nav_modal_comp(
            dctx,
            nav,
            layer + 1 + row,
            id,
            styled_checkbox(
                Checkbox::new(trunc_cell(g, usize::from(col_w.saturating_sub(5))))
                    .disabled(off)
                    .checked(
                        move |s: &AppState| match &s.modal {
                            Some(ActiveModal::Form(f)) => {
                                f.groups.as_ref().is_some_and(|c| c.contains(&read))
                            }
                            _ => false,
                        },
                        move |on| Msg::FormGroup(write.clone(), on),
                    ),
                focused,
            ),
            Rect::new(
                area.x + col as u16 * col_w,
                area.y + 1 + row as u16,
                col_w.saturating_sub(1),
                1,
            ),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wraps_words_and_long_secrets() {
        assert_eq!(wrap("one two three", 7, 9), ["one two", "three"]);
        assert_eq!(wrap("a\n\nb", 5, 9), ["a", "", "b"]);
        assert_eq!(wrap("KEY=abcdefghij", 6, 9), ["KEY=ab", "cdefgh", "ij"]);
        assert_eq!(wrap("a b c d e f", 1, 2).len(), 2);
        assert_eq!(wrap("", 5, 9), Vec::<String>::new());
    }
}
