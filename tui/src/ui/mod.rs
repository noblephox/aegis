//! The screen: the event loop and what is around the tabs.

mod domains;
mod forms;
mod groups;
mod logs;
mod modals;
mod modules;
mod nav;
mod overview;
mod projects;
mod servers;
mod state;
mod style;
#[cfg(test)]
mod tests;
mod theme;
mod users;

use std::{
    io,
    path::PathBuf,
    time::{Duration, Instant},
};

use ratatui::{
    layout::{Constraint, Layout, Rect},
    style::{Modifier, Style},
    text::{Line, Span},
    widgets::{Block, Borders, Paragraph, Wrap},
};
use ratcn::{
    ButtonVariant, Theme, ToastPosition, ToasterWidget,
    runtime::{
        DeclareCtx, Event, EventResult, FocusState, KeyCode, Modifiers, MouseButton, MouseEvent,
        MouseKind, Ratcn, TabWrap,
    },
    terminal::{Session, SessionEvent, SessionOptions},
};

use crate::{api::Kind, worker::Worker};

use nav::{NavDir, NavMap, nav_comp};
use state::{AppState, MODAL_ID, MouseDrag, Msg};
use style::{card_block, contrast_fg, styled_button, trunc_cell};
use theme::Screen;
pub use theme::ThemeChoice;

fn try_spatial_move(
    ratcn: &Ratcn<AppState, Msg>,
    nav: &NavMap,
    state: &mut AppState,
    dir: NavDir,
) -> bool {
    let modal_only = ratcn.modal_is_open();
    let cur_path = state.focus.path();
    let active_tab_id = state.screen.tab_id();
    for target_path in nav.ranked_neighbors(cur_path, dir, modal_only, active_tab_id, |p| {
        ratcn.focus_path(p).is_some()
    }) {
        if let Some(next_focus) = ratcn.focus_path(&target_path) {
            state.focus = next_focus;
            return true;
        }
    }
    false
}

fn clear_ratcn_hover(ratcn: &mut Ratcn<AppState, Msg>, state: &AppState) {
    let _ = ratcn.handle_event(
        Event::Mouse(MouseEvent {
            kind: MouseKind::Exited,
            column: 0,
            row: 0,
            modifiers: Modifiers::NONE,
        }),
        state,
    );
}

/// Unified event router shared by the live event loop AND unit tests.
fn handle_input_event(
    ratcn: &mut Ratcn<AppState, Msg>,
    nav: &NavMap,
    state: &mut AppState,
    ev: Event,
    now: Duration,
) {
    let modal_before = state.modals.is_open(MODAL_ID);
    let focus_before = state.focus.clone();

    // 1. Mouse hover parity + 3-state drag protection:
    //    - Only Left presses on a focusable control enter `MouseDrag::Interactive` and reach `ratcn`.
    //    - Left presses on empty/disabled space enter `MouseDrag::Ignored` and are swallowed so `ratcn`
    //      never opens an empty-hover gesture that could resolve a second accent on drag/scroll.
    //    - Orphan `Drag(Left)` (without a prior `Interactive` press) and Right/Middle events are ignored.
    let mouse_ev = match &ev {
        Event::Mouse(m) => Some(*m),
        _ => None,
    };
    if let Some(m) = mouse_ev {
        match m.kind {
            MouseKind::Down(MouseButton::Left) => {
                let on_focusable = nav
                    .hit_test(m.column, m.row, ratcn.modal_is_open())
                    .and_then(|p| ratcn.focus_path(&p))
                    .is_some();
                if on_focusable {
                    state.mouse_drag = MouseDrag::Interactive;
                } else {
                    state.mouse_drag = MouseDrag::Ignored;
                    clear_ratcn_hover(ratcn, state);
                    return;
                }
            }
            MouseKind::Drag(MouseButton::Left) => {
                if state.mouse_drag != MouseDrag::Interactive {
                    return;
                }
            }
            MouseKind::Up(MouseButton::Left) => {
                if state.mouse_drag == MouseDrag::Ignored {
                    state.mouse_drag = MouseDrag::None;
                    clear_ratcn_hover(ratcn, state);
                    return;
                }
                state.mouse_drag = MouseDrag::None;
            }
            MouseKind::Exited => {
                state.mouse_drag = MouseDrag::None;
            }
            MouseKind::Down(_) | MouseKind::Up(_) | MouseKind::Drag(_) => return,
            MouseKind::Scroll(_) if state.mouse_drag != MouseDrag::None => return,
            MouseKind::Moved => match state.mouse_drag {
                MouseDrag::Ignored => return,
                MouseDrag::Interactive => {}
                MouseDrag::None => {
                    if let Some(hit_path) = nav.hit_test(m.column, m.row, ratcn.modal_is_open()) {
                        if let Some(next_focus) = ratcn.focus_path(&hit_path) {
                            if hit_path.as_slice() != state.focus.path() {
                                state.focus = next_focus;
                            }
                        } else {
                            clear_ratcn_hover(ratcn, state);
                            return;
                        }
                    } else {
                        clear_ratcn_hover(ratcn, state);
                        return;
                    }
                }
            },
            _ => {}
        }
    }

    // 2. Keyboard pre-routing (supports both Key and KeyRepeat for smooth arrow holding).
    let key_ev = match &ev {
        Event::Key(k) | Event::KeyRepeat(k) => Some(*k),
        _ => None,
    };
    if let Some(k) = key_ev {
        state.mouse_drag = MouseDrag::None;
        if k.modifiers.ctrl && k.code == KeyCode::Char('c') {
            state.update(Msg::ForceQuit, now);
            return;
        }
        clear_ratcn_hover(ratcn, state);

        if !k.modifiers.any()
            && let Some(dir) = NavDir::from_key(k.code)
        {
            if ratcn.modal_is_open() {
                let stays = state.caret_can_move(dir);
                if !stays {
                    try_spatial_move(ratcn, nav, state, dir);
                    return;
                }
            } else if state.control_at_boundary(dir) && try_spatial_move(ratcn, nav, state, dir) {
                return;
            }
        }
    }

    // 3. Normal `ratcn` component dispatch.
    let result = ratcn.handle_event(ev, state);
    match result {
        EventResult::Emit(msg) => state.update(msg, now),
        EventResult::Consumed => {}
        EventResult::Ignored => {
            if let Some(k) = key_ev
                && !k.modifiers.any()
            {
                if let Some(dir) = NavDir::from_key(k.code)
                    && try_spatial_move(ratcn, nav, state, dir)
                {
                    return;
                }
                if state.join.is_some() {
                    match k.code {
                        KeyCode::Esc => state.update(Msg::JoinClose, now),
                        KeyCode::Char('c') => state.update(Msg::JoinCopy, now),
                        _ => {}
                    }
                } else if !ratcn.modal_is_open() {
                    match k.code {
                        KeyCode::Char('q') => state.update(Msg::Quit, now),
                        KeyCode::Char('r') => state.update(Msg::Refresh, now),
                        KeyCode::Char('t') => state.update(Msg::CycleTheme, now),
                        KeyCode::Char(c) => {
                            let nth = c.to_digit(10).and_then(|n| n.checked_sub(1));
                            if let Some(s) = nth.and_then(|n| Screen::ALL.get(n as usize)) {
                                state.update(Msg::SelectScreen(*s), now);
                            }
                        }
                        _ => {}
                    }
                }
            }
        }
    }

    // 4. Post-mouse desync guard: on mouse Up or Scroll (while not dragging), if a modal opened or
    //    closed, focus shifted, or the stationary pointer is not over `state.focus`, clear
    //    `ratcn.pointer`/`ratcn.hover` so there can NEVER be a simultaneous double highlight!
    if let Some(m) = mouse_ev
        && state.mouse_drag == MouseDrag::None
        && matches!(m.kind, MouseKind::Up(_) | MouseKind::Scroll(_))
    {
        let modal_now = state.modals.is_open(MODAL_ID);
        let pointer_matches_focus = nav
            .hit_test(m.column, m.row, modal_now)
            .is_some_and(|p| p.as_slice() == state.focus.path());
        if modal_before != modal_now || state.focus != focus_before || !pointer_matches_focus {
            clear_ratcn_hover(ratcn, state);
        }
    }
}

fn new_ratcn() -> Ratcn<AppState, Msg> {
    Ratcn::new()
        .focus(|s: &AppState| &s.focus, Msg::FocusChanged)
        .modals(|s: &AppState| &s.modals)
        .tab_wrap(TabWrap::Wrap)
}

/// Fetched data can take away the control that has the focus.
fn rescue_focus(ratcn: &Ratcn<AppState, Msg>, state: &mut AppState) {
    if ratcn.modal_is_open() || ratcn.focus_path(state.focus.path()).is_some() {
        return;
    }
    let near: &[&str] = match state.focus.path().first().map(|id| id.as_str()) {
        Some(id) if id.starts_with("proj_") => &["proj_table", "proj_new"],
        Some(id) if id.starts_with("usr_") => &["usr_table", "usr_new"],
        Some(id) if id.starts_with("grp_") => &["grp_table", "grp_new"],
        Some(id) if id.starts_with("mod_") => &["mod_table"],
        Some(id) if id.starts_with("dom_") => &["dom_table", "dom_add"],
        Some(id) if id.starts_with("srv_") => &["srv_table"],
        Some(id) if id.starts_with("log_") => &["audit_table", "events_table"],
        _ => &[],
    };
    for id in near.iter().copied().chain([state.screen.tab_id()]) {
        let want = FocusState::intent([id]);
        if ratcn.focus_path(want.path()).is_some() {
            state.focus = want;
            return;
        }
    }
}

pub fn run(theme: ThemeChoice, config_dir: PathBuf, socket: PathBuf) -> io::Result<()> {
    let mut session = Session::open(SessionOptions::new().mouse().paste().adaptive())?;
    let _ = session.set_title("Aegis");

    let worker = Worker::new(socket);
    let mut state = AppState::new(theme, config_dir);
    let nav = NavMap::default();
    let mut ratcn = new_ratcn();
    let started = Instant::now();

    loop {
        let now = started.elapsed();
        while let Some(update) = worker.poll() {
            state.apply(update, now);
        }
        state.tick(now);
        for job in state.outbox.drain(..) {
            worker.start(job);
        }
        state.toasts.prune_expired(now);
        let theme = state.theme_choice.resolve(&session);

        nav.clear();
        session.terminal_mut().draw(|frame| {
            let area = frame.area();
            ratcn.render(frame, area, &state, &theme, |ctx| {
                declare_app(ctx, &nav, &theme);
            });
            frame.render_widget(
                ToasterWidget::new(&state.toasts, now)
                    .themed(&theme)
                    .position(ToastPosition::BottomRight),
                area,
            );
        })?;
        rescue_focus(&ratcn, &mut state);

        let _ = session.set_pointer_shape(ratcn.pointer_shape());

        if let Some(clip) = state.pending_clipboard.take() {
            let _ = session.set_clipboard(&clip);
        }

        if state.should_quit {
            break;
        }

        let wait = if state.is_waiting() { 40 } else { 200 };
        match session.next(Some(Duration::from_millis(wait)))? {
            Some(SessionEvent::Input(raw_ev)) => {
                if let Ok(ev) = Event::try_from(raw_ev) {
                    handle_input_event(&mut ratcn, &nav, &mut state, ev, started.elapsed());
                    if let Some(clip) = ratcn.take_clipboard() {
                        let _ = session.set_clipboard(&clip);
                    }
                }
            }
            Some(SessionEvent::ThemeChanged(_)) | None => {}
        }
    }

    Ok(())
}

// ---------- Around the tabs ----------

fn declare_app(ctx: &mut DeclareCtx<'_, AppState, Msg>, nav: &NavMap, theme: &Theme) {
    let area = ctx.area();
    ctx.paint_widget(
        Block::default().style(Style::default().bg(theme.background).fg(theme.foreground)),
        area,
    );

    let [header_area, tabs_area, body_area, footer_area] = Layout::vertical([
        Constraint::Length(2),
        Constraint::Length(1),
        Constraint::Min(10),
        Constraint::Length(1),
    ])
    .areas(area);

    if ctx.state().join.is_some() {
        servers::declare_join(ctx, nav, area, theme);
        if ctx.state().modals.is_open(MODAL_ID) {
            modals::declare_modal(ctx, nav, area, theme);
        }
        return;
    }

    declare_header(ctx, nav, header_area, theme);
    declare_tabs(ctx, nav, tabs_area);

    if ctx.state().loaded {
        match ctx.state().screen {
            Screen::Overview => overview::declare_overview(ctx, nav, body_area, theme),
            Screen::Projects => projects::declare_projects(ctx, nav, body_area, theme),
            Screen::Users => users::declare_users(ctx, nav, body_area, theme),
            Screen::Groups => groups::declare_groups(ctx, nav, body_area, theme),
            Screen::Logs => logs::declare_logs(ctx, nav, body_area, theme),
            Screen::Domains => domains::declare_domains(ctx, nav, body_area, theme),
            Screen::Servers => servers::declare_servers(ctx, nav, body_area, theme),
            Screen::Modules => modules::declare_modules(ctx, nav, body_area, theme),
        }
    } else {
        declare_no_data(ctx, body_area, theme);
    }

    declare_footer(ctx, footer_area, theme);

    if ctx.state().modals.is_open(MODAL_ID) {
        modals::declare_modal(ctx, nav, area, theme);
    }
}

/// The body before the first answer of the daemon.
fn declare_no_data(ctx: &mut DeclareCtx<'_, AppState, Msg>, area: Rect, theme: &Theme) {
    let (title, text) = match &ctx.state().fault {
        None => ("Aegis", "Loading…".to_string()),
        Some(e) => (
            match e.kind {
                Kind::NoAccess => "Root is needed",
                Kind::Offline => "No connection to Aegis",
                _ => "Aegis did not answer as expected",
            },
            format!(
                "{}\n\nThis screen fills by itself as soon as Aegis answers. r tries again now, q quits.",
                e.detail
            ),
        ),
    };
    let w = area.width.saturating_sub(4).min(76);
    let h = area.height.min(9);
    let card = Rect::new(
        area.x + (area.width - w) / 2,
        area.y + (area.height - h) / 2,
        w,
        h,
    );
    ctx.paint_widget(
        Paragraph::new(text)
            .wrap(Wrap { trim: true })
            .block(card_block(title, theme, false)),
        card,
    );
}

fn declare_header(
    ctx: &mut DeclareCtx<'_, AppState, Msg>,
    nav: &NavMap,
    area: Rect,
    theme: &Theme,
) {
    if area.height == 0 || area.width == 0 {
        return;
    }
    let st = ctx.state();
    // Paint surface backdrop + bottom divider across full header width first.
    ctx.paint_widget(
        Block::default()
            .borders(Borders::BOTTOM)
            .border_style(Style::default().fg(theme.border))
            .style(Style::default().bg(theme.surface)),
        area,
    );

    let top_row = Rect::new(area.x, area.y, area.width, 1);
    let narrow = area.width < 66;
    let right_w = if narrow { 36 } else { 42 };
    let [left, right] = Layout::horizontal([
        Constraint::Min(if narrow { 14 } else { 20 }),
        Constraint::Length(right_w),
    ])
    .areas(top_row);

    let title_line = Line::from(vec![
        Span::styled(
            " AEGIS ",
            Style::default()
                .fg(contrast_fg(theme.accent, theme))
                .bg(theme.accent)
                .add_modifier(Modifier::BOLD),
        ),
        Span::styled(
            format!(" {} ", st.store.status.domain),
            Style::default()
                .fg(theme.foreground)
                .add_modifier(Modifier::BOLD),
        ),
        Span::styled(
            if st.loaded {
                format!("· v{}", st.store.status.version.trim_start_matches('v'))
            } else {
                String::new()
            },
            Style::default().fg(theme.muted_foreground),
        ),
    ]);
    ctx.paint_widget(
        Paragraph::new(title_line).style(Style::default().bg(theme.surface)),
        left,
    );

    let refresh_label = if st.busy {
        "Working…"
    } else if st.asked_refresh {
        "Loading…"
    } else {
        "Refresh"
    };
    let theme_label = if narrow {
        st.theme_choice.label().to_string()
    } else {
        format!("Theme: {}", st.theme_choice.label())
    };
    let [reload_btn_area, _, theme_btn_area, _, quit_btn_area] = Layout::horizontal([
        Constraint::Length(14),
        Constraint::Length(1),
        Constraint::Min(12),
        Constraint::Length(1),
        Constraint::Length(6),
    ])
    .areas(right);

    nav_comp(
        ctx,
        nav,
        0,
        "hdr_reload",
        styled_button(refresh_label, ButtonVariant::Secondary).on_press(|| Msg::Refresh),
        reload_btn_area,
    );
    nav_comp(
        ctx,
        nav,
        0,
        "hdr_theme",
        styled_button(theme_label, ButtonVariant::Ghost).on_press(|| Msg::CycleTheme),
        theme_btn_area,
    );
    nav_comp(
        ctx,
        nav,
        0,
        "hdr_quit",
        styled_button("Quit", ButtonVariant::Ghost).on_press(|| Msg::Quit),
        quit_btn_area,
    );
}

fn declare_tabs(ctx: &mut DeclareCtx<'_, AppState, Msg>, nav: &NavMap, area: Rect) {
    if area.height == 0 || area.width == 0 {
        return;
    }
    // Layer 1: one button per tab for 100% keyboard cursor <-> mouse hover parity.
    // Constant per-tab width eliminates horizontal jitter; short labels fit all tabs at 60 cols!
    let active = ctx.state().screen;
    let full = area.width >= 110;
    let pad = if full { 2 } else { u16::from(area.width >= 72) };
    let mut x = area.x;
    for screen in Screen::ALL {
        let avail = area.right().saturating_sub(x);
        if avail < 4 {
            break;
        }
        let is_active = screen == active;
        let mark = if is_active { "●" } else { " " };
        let label = if full {
            format!("{mark} {}", screen.label())
        } else {
            format!("{mark}{}", screen.short())
        };
        let w = (Span::raw(&label).width() as u16 + pad).min(avail);
        let variant = if is_active {
            ButtonVariant::Default
        } else {
            ButtonVariant::Secondary
        };
        nav_comp(
            ctx,
            nav,
            1,
            screen.tab_id(),
            styled_button(label, variant).on_press(move || Msg::SelectScreen(screen)),
            Rect::new(x, area.y, w, 1),
        );
        x = x.saturating_add(w.saturating_add(1));
    }
}

fn declare_footer(ctx: &mut DeclareCtx<'_, AppState, Msg>, area: Rect, theme: &Theme) {
    if area.height == 0 || area.width == 0 {
        return;
    }
    let st = ctx.state();
    if let (Some(fault), true) = (&st.fault, st.loaded) {
        let bg = theme.destructive;
        let text = trunc_cell(
            &format!(" Old data. {}", fault.detail),
            usize::from(area.width),
        );
        let style = Style::default().bg(bg).fg(contrast_fg(bg, theme));
        ctx.paint_widget(Paragraph::new(text).style(style), area);
        return;
    }
    let hint = if st.modals.is_open(MODAL_ID) {
        if area.width >= 78 {
            " ↑↓ rows · ←→ in a row · Tab next · Enter/Space/Click activate · Esc close"
        } else {
            " ↑↓←→ Tab · Enter/Space/Click · Esc close"
        }
    } else if area.width >= 102 {
        " ↑↓ layers · ←→ row · Enter/Space/Click confirm · 1-8 screens · r refresh · t theme · q quit"
    } else if area.width >= 72 {
        " ↑↓ layers · ←→ row · Enter/Click · 1-8 tabs · r refresh · t theme · q quit"
    } else {
        " ↑↓←→ · Enter · 1-8 tabs · r refresh · t theme · q quit"
    };
    let style = Style::default()
        .fg(theme.muted_foreground)
        .bg(theme.surface);
    ctx.paint_widget(Paragraph::new(Line::styled(hint, style)).style(style), area);
}
