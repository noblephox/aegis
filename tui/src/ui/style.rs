//! Colors and small widgets shared by every screen.

use ratatui::{
    style::{Color, Modifier, Style},
    text::{Line, Span},
    widgets::Block,
};
use ratcn::{
    Button, ButtonSize, ButtonStyle, ButtonVariant, Checkbox, CheckboxStyle, Input, InputStyle,
    Table, TableStyle, Theme,
    color::{FIELD_HOVER_SHIFT, away_from, blendable, contrast, dim},
};

use super::state::Msg;

// ---------- Unified Cursor / Hover Styles ----------
// Visual contract across keyboard cursor AND mouse hover:
// - Rest: quiet variant surfaces (`primary` for active/committed items, `secondary`/`surface` for
//   standard controls, soft danger-tinted red for destructive buttons so they never look focused
//   at rest).
// - Cursor / Hover (identical whether steered by keyboard arrows OR mouse hover!):
//   vivid `theme.accent` fill (or full-saturation `theme.destructive` fill for destructive buttons)
//   + WCAG-verified contrast foreground. Cursor alone NEVER triggers an action; Enter/Space or
//   Mouse Click confirms.

pub fn solve_readable_fg(base: Color, bg: Color, theme: &Theme) -> Color {
    let target_dir = away_from(bg);
    for amt in (0..=100).step_by(5) {
        let cand = dim(base, target_dir, amt);
        if contrast(cand, bg).unwrap_or(0.0) >= 4.5 {
            return cand;
        }
    }
    contrast_fg(bg, theme)
}

pub fn styled_button(label: impl Into<String>, variant: ButtonVariant) -> Button<Msg> {
    Button::new(label)
        .variant(variant)
        .size(ButtonSize::Small)
        .style(move |theme: &Theme| {
            let mut st = ButtonStyle::from_theme(theme, variant);
            match variant {
                ButtonVariant::Destructive => {
                    // Quiet danger-tinted surface at rest (WCAG >= 4.5:1 across all themes) ->
                    // pops to full-saturation vivid `theme.destructive` fill on cursor/hover!
                    let backdrop = blendable(theme.background, theme.surface);
                    let rest_bg = dim(theme.destructive, backdrop, 76);
                    let rest_fg = solve_readable_fg(theme.destructive, rest_bg, theme);
                    let active_fg = contrast_fg(theme.destructive, theme);
                    st.background = rest_bg;
                    st.foreground = rest_fg;
                    st.focused_background = theme.destructive;
                    st.focused_foreground = active_fg;
                    st.hovered_background = theme.destructive;
                    st.hovered_foreground = active_fg;
                    // Keep disabled destructive noticeably quieter than enabled rest!
                    st.disabled_background = dim(theme.destructive, backdrop, 88);
                    st.disabled_foreground = theme.muted_foreground;
                }
                _ => {
                    let cursor_fg = contrast_fg(theme.accent, theme);
                    st.focused_background = theme.accent;
                    st.focused_foreground = cursor_fg;
                    st.hovered_background = theme.accent;
                    st.hovered_foreground = cursor_fg;
                }
            }
            st
        })
}

pub fn styled_checkbox<S, M>(cb: Checkbox<S, M>, is_cursor: bool) -> Checkbox<S, M> {
    cb.checked_marker("[x]")
        .unchecked_marker("[ ]")
        .style(move |theme: &Theme| {
            let mut st = CheckboxStyle::from_theme(theme);
            let cursor_fg = contrast_fg(theme.accent, theme);
            st.focused_background = theme.accent;
            st.focused_foreground = cursor_fg;
            st.hovered_background = theme.accent;
            st.hovered_foreground = cursor_fg;
            if is_cursor {
                // Keep [x]/[ ] markers crisp on `theme.accent` across every theme.
                st.checked_marker_color = cursor_fg;
                st.unchecked_marker_color = cursor_fg;
            }
            st
        })
}

pub fn trunc_cell(s: &str, max_width: usize) -> String {
    if max_width == 0 {
        return String::new();
    }
    if Span::raw(s).width() <= max_width {
        return s.to_string();
    }
    if max_width == 1 {
        return "…".to_string();
    }
    let limit = max_width - 1;
    let mut out = String::new();
    let mut used = 0usize;
    for ch in s.chars() {
        let mut buf = [0u8; 4];
        let cw = Span::raw(&*ch.encode_utf8(&mut buf)).width();
        if used + cw > limit {
            break;
        }
        out.push(ch);
        used += cw;
    }
    out.push('…');
    out
}

pub fn styled_table<T, S, M>(table: Table<T, S, M>) -> Table<T, S, M> {
    table.style(|theme: &Theme| {
        let mut st = TableStyle::from_theme(theme);
        let cursor_fg = contrast_fg(theme.accent, theme);
        // Equalize focused and hovered table backdrops for 100% keyboard/mouse parity.
        st.hovered_background = st.focused_background;
        st.focused_row_background = theme.accent;
        st.focused_foreground = cursor_fg;
        st.selected_focused_background = theme.accent;
        st.selected_focused_foreground = cursor_fg;
        st.selected_foreground =
            if contrast(theme.primary, st.focused_background).unwrap_or(0.0) >= 4.5 {
                theme.primary
            } else {
                theme.foreground
            };
        st
    })
}

pub fn styled_input<S, M>(input: Input<S, M>, is_cursor: bool) -> Input<S, M> {
    input.style(move |theme: &Theme| {
        let mut st = InputStyle::from_theme(theme);
        let away = away_from(theme.background);
        let lifted = dim(theme.field, away, FIELD_HOVER_SHIFT);
        st.focused_background = lifted;
        st.hovered_background = lifted;
        st.cursor_background = theme.accent;
        st.cursor_foreground = contrast_fg(theme.accent, theme);
        if is_cursor {
            st.border = theme.accent;
        }
        st
    })
}

pub fn contrast_fg(bg: Color, _theme: &Theme) -> Color {
    // Compare exact WCAG contrast against pure black vs pure white (guaranteed >= 4.58:1 on RGB).
    let black = Color::Rgb(0, 0, 0);
    let white = Color::Rgb(255, 255, 255);
    if contrast(bg, black).unwrap_or(0.0) >= contrast(bg, white).unwrap_or(0.0) {
        black
    } else {
        white
    }
}

// ---------- Vertical Layers + Horizontal Rows Navigation Registry ----------
pub fn card_block(title: &str, theme: &Theme, focused: bool) -> Block<'static> {
    let title_fg = if focused {
        solve_readable_fg(theme.accent, theme.surface, theme)
    } else {
        theme.foreground
    };
    Block::bordered()
        .title(Line::styled(
            format!(" {title} "),
            Style::default().fg(title_fg).add_modifier(Modifier::BOLD),
        ))
        .border_style(Style::default().fg(if focused { theme.ring } else { theme.border }))
        .style(Style::default().bg(theme.surface).fg(theme.foreground))
}
