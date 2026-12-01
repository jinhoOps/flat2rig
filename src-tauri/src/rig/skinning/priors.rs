//! What each cell prefers on its own, before any seam pulls on it.

use crate::core::{smoothstep01, PartRole, Point, NECK_SPAN_HH};

use super::context::SolverContext;
use super::grid::IslandGrid;
use super::{hair_sway_channel, hair_torso_prior_at, is_hair_role, is_torso_role, neck_weights_at};

const NO_SWAY: [f64; 3] = [0.0; 3];
const ON_HEAD: [f64; 3] = [1.0, 0.0, 0.0];
const ON_TORSO: [f64; 3] = [0.0, 0.0, 1.0];

/// Spring strengths of the interior priors (a seam spring is typically 2..24).
mod strength {
    pub const FACE: f64 = 100.0;
    pub const TORSO: f64 = 4.0;
    /// Around the collar the torso gives way to the neck seam.
    pub const TORSO_COLLAR: f64 = 0.40;
    pub const NECK: f64 = 0.08;
    /// Torso and neck never sway.
    pub const BODY_SWAY: f64 = 10.0;
    pub const HAIR_HEAD_LOCK: f64 = 12.0;
    pub const HAIR_BACK_UNDER_TORSO: f64 = 18.0;
    pub const HAIR_UNDER_TORSO: f64 = 14.0;
    pub const HAIR_FREE: f64 = 0.02;
    /// Hair that reaches nothing below follows the head.
    pub const HAIR_ON_HEAD: f64 = 1.0;
    pub const SWAY_TIP: f64 = 1.2;
    pub const SWAY_WEAK: f64 = 0.02;
    pub const OTHER: f64 = 0.6;
}
/// Tips start here on the root-to-tip coordinate; above this seam pull they stay with the seam.
const TIP_S: f64 = 0.40;
const TIP_SEAM_LIMIT: f64 = 0.60;

/// Preferred weights of a cell with its root-to-tip coordinate `s` and root ramp.
struct CellPrior {
    weights: [f64; 6],
    s: f64,
    s_root: f64,
}

/// Interior priors, head locks, scalp anchors, and tip freedom springs on every grid cell.
pub(super) fn apply_interior_priors(cx: &SolverContext, part_grids: &mut [Vec<IslandGrid>]) {
    for (p, grids) in part_grids.iter_mut().enumerate() {
        for (ii, grid) in grids.iter_mut().enumerate() {
            let bottom = cx.islands[p]
                .islands
                .get(ii)
                .map_or(0.0, |isl| isl.bbox_px[3] as f64);
            let touches_lower = grid.has_lower_seam
                || (bottom >= cx.torso_top_y - 0.05 * cx.hh && bottom > cx.lm.chin.y);
            for li in 0..grid.active.len() {
                if grid.active[li] {
                    apply_cell_prior(cx, p, grid, li, touches_lower);
                }
            }
        }
    }
}

fn apply_cell_prior(
    cx: &SolverContext,
    p: usize,
    grid: &mut IslandGrid,
    li: usize,
    touches_lower: bool,
) {
    let role = cx.roles[p];
    let (gx, gy) = grid.global(li);
    let pt = cx.cells.center(gx, gy);
    let under_torso = cx.torso_active[cx.cells.index(gx, gy)];
    let head_lock = cx.is_head_lock_at(role, gx, gy);
    let CellPrior {
        weights: pr,
        s,
        s_root,
    } = prior_for_cell(cx, p, pt, under_torso, head_lock, touches_lower);
    let rigid = [pr[0], pr[1], pr[2]];

    // Start value of the iteration.
    grid.w[li] = if is_hair_role(role) && !head_lock && touches_lower {
        let t_init = if under_torso {
            1.0
        } else {
            let eye_y = cx.lm.eye_l.y.min(cx.lm.eye_r.y);
            ((pt.y - eye_y) / (cx.torso_top_y - eye_y).max(1.0)).clamp(0.0, 1.0)
        };
        [1.0 - t_init, 0.0, t_init, pr[3], pr[4], pr[5]]
    } else {
        pr
    };

    if role == PartRole::Face {
        grid.add_rigid(li, strength::FACE, ON_HEAD);
        grid.add_sway(li, strength::FACE, NO_SWAY, false);
    } else if is_torso_role(role) {
        let (pu, pv) = cx.local(pt);
        let outside_collar = pv > cx.hf.chin_v + 0.50 * cx.hh || pu.abs() > 0.65 * cx.hf.eye_dist;
        let lam = if outside_collar {
            strength::TORSO
        } else {
            strength::TORSO_COLLAR
        };
        grid.add_rigid(li, lam, ON_TORSO);
        grid.add_sway(li, strength::BODY_SWAY, NO_SWAY, false);
    } else if role == PartRole::Neck {
        grid.add_rigid(li, strength::NECK, rigid);
        grid.add_sway(li, strength::BODY_SWAY, NO_SWAY, false);
    } else if is_hair_role(role) {
        if head_lock {
            grid.add_rigid(li, strength::HAIR_HEAD_LOCK, ON_HEAD);
        } else if !touches_lower {
            grid.add_rigid(li, strength::HAIR_ON_HEAD, ON_HEAD);
        } else if under_torso {
            let lam = if role == PartRole::HairBack {
                strength::HAIR_BACK_UNDER_TORSO
            } else {
                strength::HAIR_UNDER_TORSO
            };
            grid.add_rigid(li, lam, ON_TORSO);
        } else {
            grid.add_rigid(li, strength::HAIR_FREE, rigid);
        }

        // Tips sway freely unless a seam already holds them.
        let mut target = NO_SWAY;
        target[hair_sway_channel(role).unwrap_or(0)] = s_root;
        let lam = if s >= TIP_S && grid.seam_lam_s[li] < TIP_SEAM_LIMIT {
            strength::SWAY_TIP * smoothstep01(TIP_S, 0.70, s)
        } else {
            strength::SWAY_WEAK
        };
        grid.add_sway(li, lam, target, false);
    } else {
        // Hat / Accessory / Other
        grid.add_rigid(li, strength::OTHER, rigid);
        grid.add_sway(li, strength::OTHER, [pr[3], pr[4], pr[5]], false);
    }
}

fn prior_for_cell(
    cx: &SolverContext,
    p: usize,
    pt: Point,
    under_torso: bool,
    head_lock: bool,
    touches_lower: bool,
) -> CellPrior {
    let SolverContext { lm, hf, hh, .. } = cx;
    let hh = *hh;
    let s = cx.geodesic_s(p, pt);
    let s_root = smoothstep01(0.0, 0.25, s);
    let (_, pv) = cx.local(pt);
    let role = cx.roles[p];

    let weights = match role {
        PartRole::Face | PartRole::Eye | PartRole::Brow | PartRole::Mouth => {
            [1.0, 0.0, 0.0, 0.0, 0.0, 0.0]
        }
        PartRole::Hat => {
            let hat_sway = 0.18 * smoothstep01(lm.crown.y + 0.45 * hh, lm.chin.y + 0.2 * hh, pt.y);
            [1.0, 0.0, 0.0, hat_sway, 0.0, 0.0]
        }
        PartRole::Accessory => {
            let id = &cx.ids[p];
            let hangs = id.contains("hairpin") || id.contains("ribbon");
            [
                1.0,
                0.0,
                0.0,
                if hangs { 0.45 * s_root } else { 0.0 },
                0.0,
                0.0,
            ]
        }
        PartRole::Neck => {
            let nw = neck_weights_at(hf, hh, pv);
            [nw[0], nw[1], nw[2], 0.0, 0.0, 0.0]
        }
        PartRole::Body | PartRole::Clothes | PartRole::Hands => [0.0, 0.0, 1.0, 0.0, 0.0, 0.0],
        PartRole::HairFront | PartRole::HairSideL | PartRole::HairSideR | PartRole::HairBack => {
            let [mut wh, mut wn, mut wt] = if head_lock || !touches_lower {
                ON_HEAD
            } else {
                hair_follow(cx, role, pt, pv, under_torso)
            };
            let sr = (wh + wn + wt).max(1e-9);
            wh /= sr;
            wn /= sr;
            wt /= sr;
            let mut res = [wh, wn, wt, 0.0, 0.0, 0.0];
            res[3 + hair_sway_channel(role).unwrap_or(0)] = s_root;
            res
        }
        PartRole::Other => {
            let y1 = (cx.torso_top_y + 0.15 * hh).max(lm.chin.y + 0.45 * hh);
            let wt = if pt.y <= lm.mouth.y {
                0.0
            } else {
                smoothstep01(lm.mouth.y, y1, pt.y)
            };
            [1.0 - wt, 0.0, wt, 0.0, 0.0, 0.0]
        }
    };
    CellPrior { weights, s, s_root }
}

/// Head → torso ramp of hair that reaches the body; back hair behind the neck shares its weights.
fn hair_follow(
    cx: &SolverContext,
    role: PartRole,
    pt: Point,
    pv: f64,
    under_torso: bool,
) -> [f64; 3] {
    let (hf, hh) = (&cx.hf, cx.hh);
    let wt0 = hair_torso_prior_at(hf, cx.lm, pt, cx.torso_top_y);
    let mut h = 1.0 - wt0;
    let mut n = 0.0;
    let mut t = wt0;
    if role == PartRole::HairBack
        && !under_torso
        && pv >= hf.chin_v
        && pv <= hf.chin_v + hh * NECK_SPAN_HH
    {
        let abs_dx = (pt.x - hf.origin.x).abs();
        let share = 0.35 * (1.0 - smoothstep01(0.25 * hf.eye_dist, 0.45 * hf.eye_dist, abs_dx));
        if share > 0.0 {
            let nw = neck_weights_at(hf, hh, pv);
            h = (1.0 - share) * h + share * nw[0];
            n = share * nw[1];
            t = (1.0 - share) * t + share * nw[2];
            let sr = (h + n + t).max(1e-9);
            h /= sr;
            n /= sr;
            t /= sr;
        }
    }
    [h, n, t]
}
