//! Keyboard and mouse navigation: which control sits in which row.

use std::{cell::RefCell, rc::Rc};

use ratatui::layout::Rect;
use ratcn::runtime::{ChildId, Component, DeclareCtx, KeyCode};

use super::state::{AppState, MODAL_ID, Msg};

// Every interactive control belongs to an explicit vertical `layer` (row band).
// - Left / Right ONLY move horizontally within the SAME layer (never cross vertical rows!).
// - Up / Down ONLY step to the immediately adjacent focusable vertical layer above / below.

#[derive(Debug, Clone)]
pub struct NavNode {
    pub layer: usize,
    pub layer_end: usize,
    pub path: Vec<ChildId>,
    pub rect: Rect,
    pub hit_rect: Rect,
}

#[derive(Debug, Default, Clone)]
pub struct NavMap {
    pub nodes: Rc<RefCell<Vec<NavNode>>>,
}

impl NavMap {
    pub fn clear(&self) {
        self.nodes.borrow_mut().clear();
    }

    pub fn record(
        &self,
        layer: usize,
        layer_end: usize,
        path: Vec<ChildId>,
        rect: Rect,
        hit_rect: Rect,
    ) {
        if rect.width == 0 || rect.height == 0 {
            return;
        }
        self.nodes.borrow_mut().push(NavNode {
            layer,
            layer_end: layer_end.max(layer),
            path,
            rect,
            hit_rect,
        });
    }

    /// Hit-test a pointer coordinate against interactive controls in the active scope.
    pub fn hit_test(&self, col: u16, row: u16, modal_only: bool) -> Option<Vec<ChildId>> {
        let nodes = self.nodes.borrow();
        nodes
            .iter()
            .rev()
            .filter(|n| {
                if modal_only {
                    n.path.first().is_some_and(|id| id.as_str() == MODAL_ID)
                } else {
                    n.path.first().is_none_or(|id| id.as_str() != MODAL_ID)
                }
            })
            .find(|n| {
                col >= n.hit_rect.x
                    && col < n.hit_rect.x.saturating_add(n.hit_rect.width)
                    && row >= n.hit_rect.y
                    && row < n.hit_rect.y.saturating_add(n.hit_rect.height)
            })
            .map(|n| n.path.clone())
    }

    /// Return focusable neighbors in direction `dir`, respecting strict vertical-layer /
    /// horizontal-row separation:
    /// - Left/Right: strictly within overlapping layer ranges (never jump across unrelated rows).
    /// - Up/Down: strictly to the immediately adjacent non-empty focusable layer.
    ///   When stepping vertically into Layer 1 (Screen Tabs), always return cursor to `active_tab_id`!
    pub fn ranked_neighbors(
        &self,
        current_path: &[ChildId],
        dir: NavDir,
        modal_only: bool,
        active_tab_id: &str,
        mut is_focusable: impl FnMut(&[ChildId]) -> bool,
    ) -> Vec<Vec<ChildId>> {
        let nodes = self.nodes.borrow();
        let candidates: Vec<&NavNode> = nodes
            .iter()
            .filter(|n| {
                if modal_only {
                    n.path.first().is_some_and(|id| id.as_str() == MODAL_ID)
                } else {
                    n.path.first().is_none_or(|id| id.as_str() != MODAL_ID)
                }
            })
            .collect();

        let Some(cur) = candidates.iter().find(|n| n.path == current_path) else {
            // Parked/unrendered focus rescue (e.g. narrow terminal hid an active tab):
            // return a direct sensible target instead of pretending layer 0 is `cur`.
            if !modal_only
                && current_path
                    .first()
                    .is_some_and(|id| id.as_str().starts_with("tab_"))
            {
                let rescue_layer = match dir {
                    NavDir::Down => Some(2),
                    NavDir::Up => Some(0),
                    NavDir::Left | NavDir::Right => Some(1),
                };
                if let Some(rl) = rescue_layer {
                    let mut in_rl: Vec<&NavNode> = candidates
                        .iter()
                        .copied()
                        .filter(|c| c.layer == rl && is_focusable(&c.path))
                        .collect();
                    in_rl.sort_by_key(|c| c.rect.x);
                    if matches!(dir, NavDir::Left | NavDir::Right) {
                        in_rl.reverse();
                    }
                    if !in_rl.is_empty() {
                        return in_rl.into_iter().map(|c| c.path.clone()).collect();
                    }
                }
            }
            return candidates
                .iter()
                .filter(|n| is_focusable(&n.path))
                .map(|n| n.path.clone())
                .collect();
        };
        let cur_path = cur.path.as_slice();
        let cur_cx = f64::from(cur.rect.x) + f64::from(cur.rect.width) / 2.0;

        match dir {
            NavDir::Left | NavDir::Right => {
                // Strictly overlapping layer range only (e.g. same row, or tall table beside its
                // detail card action rows)!
                let mut same_row: Vec<(usize, u16, Vec<ChildId>)> = candidates
                    .iter()
                    .filter(|cand| {
                        cand.path.as_slice() != cur_path
                            && cand.layer <= cur.layer_end
                            && cur.layer <= cand.layer_end
                    })
                    .filter_map(|cand| {
                        let dist = match dir {
                            NavDir::Left if cand.rect.x < cur.rect.x => {
                                cur.rect.x.saturating_sub(cand.rect.x)
                            }
                            NavDir::Right if cand.rect.x > cur.rect.x => {
                                cand.rect.x.saturating_sub(cur.rect.x)
                            }
                            _ => return None,
                        };
                        // When stepping Right out of a multi-layer table (3..=4), prefer its top
                        // adjacent action row (layer 3) first.
                        let layer_pref = cand.layer.abs_diff(cur.layer);
                        Some((layer_pref, dist, cand.path.clone()))
                    })
                    .collect();
                same_row.sort_by_key(|(lp, d, _)| (*lp, *d));
                same_row.into_iter().map(|(_, _, p)| p).collect()
            }
            NavDir::Up | NavDir::Down => {
                // Find the immediately adjacent focusable vertical layer strictly above/below.
                let target_layer = match dir {
                    NavDir::Up => candidates
                        .iter()
                        .filter(|c| c.layer_end < cur.layer && is_focusable(&c.path))
                        .map(|c| c.layer_end)
                        .max(),
                    NavDir::Down => candidates
                        .iter()
                        .filter(|c| c.layer > cur.layer_end && is_focusable(&c.path))
                        .map(|c| c.layer)
                        .min(),
                    _ => None,
                };
                let Some(target_layer) = target_layer else {
                    return Vec::new();
                };

                // Stepping vertically into Layer 1 (Tabs bar) ALWAYS returns cursor to the
                // active screen's tab (where we dropped down from)!
                if !modal_only && target_layer == 1 {
                    let active_path = vec![ChildId::from(active_tab_id.to_string())];
                    if candidates.iter().any(|c| c.path == active_path) {
                        return vec![active_path];
                    }
                }

                // Down from a tab enters its screen at the left, wherever the tab is.
                let from_tabs = !modal_only && dir == NavDir::Down && cur.layer == 1;
                let mut in_layer: Vec<(f64, Vec<ChildId>)> = candidates
                    .iter()
                    .filter(|cand| {
                        cand.layer <= target_layer
                            && target_layer <= cand.layer_end
                            && match dir {
                                NavDir::Up => cand.layer_end < cur.layer,
                                NavDir::Down => cand.layer > cur.layer_end,
                                _ => false,
                            }
                    })
                    .map(|cand| {
                        let cx = f64::from(cand.rect.x) + f64::from(cand.rect.width) / 2.0;
                        let ov =
                            spans_overlap(cur.rect.x, cur.rect.width, cand.rect.x, cand.rect.width);
                        let dx = if from_tabs {
                            f64::from(cand.rect.x)
                        } else if ov && cur.rect.width >= cand.rect.width.saturating_mul(2) {
                            (f64::from(cand.rect.x) - f64::from(cur.rect.x)).abs()
                        } else {
                            (cx - cur_cx).abs()
                        };
                        (dx, cand.path.clone())
                    })
                    .collect();
                in_layer.sort_by(|a, b| a.0.total_cmp(&b.0));
                in_layer.into_iter().map(|(_, p)| p).collect()
            }
        }
    }
}

pub fn spans_overlap(a_start: u16, a_len: u16, b_start: u16, b_len: u16) -> bool {
    let a_end = a_start.saturating_add(a_len);
    let b_end = b_start.saturating_add(b_len);
    a_start < b_end && b_start < a_end
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NavDir {
    Up,
    Down,
    Left,
    Right,
}

impl NavDir {
    pub fn from_key(code: KeyCode) -> Option<Self> {
        match code {
            KeyCode::Up => Some(Self::Up),
            KeyCode::Down => Some(Self::Down),
            KeyCode::Left => Some(Self::Left),
            KeyCode::Right => Some(Self::Right),
            _ => None,
        }
    }
}

/// Declare a top-level component and register its vertical layer + 2D rect.
pub fn nav_comp<C: Component<AppState, Msg> + 'static>(
    ctx: &mut DeclareCtx<'_, AppState, Msg>,
    nav: &NavMap,
    layer: usize,
    id: impl Into<ChildId>,
    comp: C,
    area: Rect,
) {
    let id = id.into();
    nav.record(layer, layer, vec![id.clone()], area, area);
    ctx.component(id, comp, area);
}

/// Declare a top-level bordered Table spanning `layer_start..=layer_end` whose mouse hover hit-test is
/// restricted to its inner data rows (so brushing borders/headers doesn't hijack the cursor).
pub fn nav_table_comp<C: Component<AppState, Msg> + 'static>(
    ctx: &mut DeclareCtx<'_, AppState, Msg>,
    nav: &NavMap,
    (layer_start, layer_end): (usize, usize),
    id: impl Into<ChildId>,
    comp: C,
    area: Rect,
    row_count: usize,
) {
    let id = id.into();
    let max_body_rows = area.height.saturating_sub(3);
    let data_h = row_count.min(usize::from(max_body_rows)) as u16;
    let hit_rect = if data_h > 0 && area.width > 2 {
        Rect::new(area.x + 1, area.y + 2, area.width - 2, data_h)
    } else {
        Rect::ZERO
    };
    nav.record(layer_start, layer_end, vec![id.clone()], area, hit_rect);
    ctx.component(id, comp, area);
}

/// Declare a component inside the active modal and register its vertical layer + 2D rect.
pub fn nav_modal_comp<C: Component<AppState, Msg> + 'static>(
    ctx: &mut DeclareCtx<'_, AppState, Msg>,
    nav: &NavMap,
    layer: usize,
    id: impl Into<ChildId>,
    comp: C,
    area: Rect,
) {
    let id = id.into();
    nav.record(
        layer,
        layer,
        vec![ChildId::from(MODAL_ID), id.clone()],
        area,
        area,
    );
    ctx.component(id, comp, area);
}
