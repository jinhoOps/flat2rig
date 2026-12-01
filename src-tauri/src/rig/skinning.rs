//! v0.3 6-Channel Harmonic Auto-Glue + 2D Euclidean-Lipschitz Grid Solver (`skinning.rs`).
//!
//! Solves pose-independent 6-channel vertex weights
//! `W[v] = [w_head, w_neck, w_torso, w_sway_front, w_sway_side, w_sway_back]`
//! per connected island on a 2D Euclidean grid with alternating Lipschitz gradient projection,
//! then bilinearly samples onto each part's island-partitioned ArtMesh vertices and runs a
//! strictly local per-triangle `det(J) >= 0.25` safety barrier:
//! - Rigid channels `[w_head, w_neck, w_torso]` satisfy `w_k >= 0`, `sum == 1.0`.
//! - Sway channels `[w_sway_front, w_sway_side, w_sway_back]` lie in `[0.0, 1.0]`.
//! - Soft Robin seam springs use measured `U(b)` coupling ratios `r(b)` from [`crate::rig::islands`],
//!   protect upper eye/brow/bangs zones in head-local coordinates, refine `Hair <-> Hair` seams
//!   bilaterally across two Gauss-Seidel passes, and preserve free tip amplitude (`s >= 0.40`).

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::time::Instant;

use glam::DVec2;
use serde::Serialize;

use crate::core::{
    art_mesh_for_part, art_mesh_for_part_islands, blend_skin_bases, infer_part_role, is_local_facial_part, smoothstep01, HeadFrame, Landmarks,
    Mesh, PartRole, Point, Pose, SkinFrameContext, NECK_SPAN_HH,
};
use crate::rig::islands::{
    compute_hair_geodesic, extract_part_islands, measure_seam_underlap_budget, uses_hair_geodesic, IslandGeodesic,
    PartIslands,
};
use crate::rig::seams::{
    annotate_seam_couplings, extract_seam_graph, pose_envelope, SeamGraph,
};

/// Minimum allowed posed-to-rest triangle Jacobian determinant `det(J)` across extreme poses.
pub const MIN_JACOBIAN_DET: f64 = 0.25;
/// Gaussian relaxation passes before the edge-gradient projection takes over.
const BARRIER_MAX_PASSES: usize = 20;
/// Rounds of the edge-gradient projection; the local limit shrinks by `PROJECTION_DECAY` each round,
/// so the weights around a failing triangle go to a constant, which every basis maps without folding.
const PROJECTION_MAX_ROUNDS: usize = 60;
const PROJECTION_DECAY: f64 = 0.85;
const PROJECTION_RINGS: usize = 3;
const PROJECTION_SWEEPS: usize = 24;
/// Triangles thinner than this (smallest altitude, px) are straightened instead of smoothed: no
/// weight gradient that a needle can survive is visible, and smoothing it flattens its surroundings.
const SLIVER_ALTITUDE_PX: f64 = 2.0;
const SLIVER_ROUNDS: usize = 16;
const LOCAL_MAX_PASSES: usize = 80;
const LOCAL_PULL: f64 = 0.15;
/// SOR over-relaxation factor on the 2D solver grid.
const SOR_OMEGA: f64 = 1.60;

thread_local! {
    static AUTO_GLUE: std::cell::Cell<bool> = const { std::cell::Cell::new(true) };
}

/// Whether `deform_mesh_vertex` and CLI evaluation use v0.3 6-channel Auto-Glue skinning (default `true`).
pub fn auto_glue_enabled() -> bool {
    AUTO_GLUE.with(|c| c.get())
}

/// Runs `f` with Auto-Glue skinning enabled or disabled on the current thread (used for `--no-auto-glue`
/// before/after comparisons). Restores the previous value via RAII drop guard.
pub fn with_auto_glue<R>(enabled: bool, f: impl FnOnce() -> R) -> R {
    let prev = AUTO_GLUE.with(|c| c.replace(enabled));
    struct Restore(bool);
    impl Drop for Restore {
        fn drop(&mut self) {
            AUTO_GLUE.with(|c| c.set(self.0));
        }
    }
    let _restore = Restore(prev);
    f()
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PartSkinningSummary {
    pub id: String,
    pub role: PartRole,
    pub islands: usize,
    pub vertices: usize,
    pub triangles: usize,
    pub solved: bool,
    pub min_det_j: f64,
    pub inverted_triangles: usize,
    pub tip_amplitude_retention: Option<f64>,
    pub seam_anchors: usize,
    pub barrier_passes: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkinningReport {
    pub enabled: bool,
    pub parts_solved: usize,
    pub total_islands: usize,
    pub total_vertices: usize,
    pub total_triangles: usize,
    pub min_det_j: f64,
    pub inverted_triangles: usize,
    pub min_tip_amplitude_retention: Option<f64>,
    pub elapsed_ms: u128,
    pub parts: Vec<PartSkinningSummary>,
}

/// Extreme poses checked by the triangle Jacobian barrier and `D_max` Lipschitz bound.
pub fn barrier_extreme_poses() -> Vec<Pose> {
    const NAMES: &[&str] = &[
        "angleX=-30",
        "angleX=30",
        "angleY=-30",
        "angleY=30",
        "angleZ=-30",
        "angleZ=30",
        "opp3:head+++/breath1",
        "opp3:head++-/breath1",
        "opp3:head+-+/breath1",
        "opp3:head+--/breath1",
        "opp3:head-++/breath1",
        "opp3:head-+-/breath1",
        "opp3:head--+/breath1",
        "opp3:head---/breath1",
        "same3:head+++/breath1",
        "same3:head+-+/breath1",
        "same3:head--+/breath1",
        "same3:head---/breath1",
        "hairSide=1",
        "hairSide=-1",
        "hairSign:+++",
        "hairSign:+-+",
        "hairSign:-+-",
        "headHairBody:head++/hair-",
        "headHairBody:head+-/hair-",
        "headHairBody:head-+/hair+",
        "headHairBody:head--/hair+",
    ];
    let env = &pose_envelope().poses;
    let mut poses: Vec<Pose> = NAMES
        .iter()
        .filter_map(|&name| env.iter().find(|p| p.name == name).map(|p| p.pose.clone()))
        .collect();
    // Explicitly include the non-facial extreme poses checked by `core::check_mesh_quality`
    // so `meshQuality.flippedAtExtremes == 0` holds across every skinned part.
    poses.extend([
        Pose {
            angle_x: -30.0,
            angle_y: -30.0,
            angle_z: -30.0,
            ..Pose::default()
        },
        Pose {
            angle_x: 30.0,
            angle_y: 30.0,
            angle_z: 30.0,
            ..Pose::default()
        },
        Pose {
            angle_x: -30.0,
            angle_y: 30.0,
            angle_z: 15.0,
            body_angle_x: -10.0,
            body_angle_z: -10.0,
            ..Pose::default()
        },
        Pose {
            angle_x: 30.0,
            angle_y: -30.0,
            angle_z: -15.0,
            body_angle_x: 10.0,
            body_angle_z: 10.0,
            ..Pose::default()
        },
        Pose {
            angle_x: 30.0,
            angle_y: -30.0,
            angle_z: 30.0,
            eye_l: 0.0,
            eye_r: 0.0,
            mouth: 1.0,
            mouth_form: 1.0,
            body_angle_x: 10.0,
            body_angle_y: -10.0,
            body_angle_z: 10.0,
            breath: 1.0,
            hair: -1.0,
            hair_side: -1.0,
            hair_back: -1.0,
            ..Pose::default()
        },
        Pose {
            angle_x: -30.0,
            angle_y: 30.0,
            angle_z: -30.0,
            eye_l: 0.0,
            eye_r: 0.0,
            mouth: 1.0,
            mouth_form: -1.0,
            body_angle_x: -10.0,
            body_angle_y: 10.0,
            body_angle_z: -10.0,
            breath: 0.0,
            hair: 1.0,
            hair_side: 1.0,
            hair_back: 1.0,
            ..Pose::default()
        },
    ]);
    poses
}

#[inline]
fn is_hair_role(role: PartRole) -> bool {
    matches!(
        role,
        PartRole::HairFront | PartRole::HairSideL | PartRole::HairSideR | PartRole::HairBack
    )
}

#[inline]
fn is_upper_occluding_hair(role: PartRole) -> bool {
    matches!(
        role,
        PartRole::HairFront | PartRole::HairSideL | PartRole::HairSideR
    )
}

#[inline]
fn is_torso_role(role: PartRole) -> bool {
    matches!(role, PartRole::Body | PartRole::Clothes | PartRole::Hands)
}

#[inline]
fn hair_sway_channel(role: PartRole) -> Option<usize> {
    match role {
        PartRole::HairFront => Some(0),
        PartRole::HairSideL | PartRole::HairSideR => Some(1),
        PartRole::HairBack => Some(2),
        _ => None,
    }
}

/// Smooth kinematic torso follow weight in `[0, 1]` for hair (`0` = head above mouth/eyes, `1` = torso).
#[inline]
fn hair_torso_prior_at(hf: &HeadFrame, lm: &Landmarks, pt: Point, torso_top_y: f64) -> f64 {
    if let Some((y0, y1)) = crate::core::hair_body_band(hf, lm, pt) {
        smoothstep01(y0, y1, pt.y)
    } else {
        let y1 = (torso_top_y + 0.15 * hf.hh).max(lm.chin.y + 0.45 * hf.hh);
        smoothstep01(lm.mouth.y, y1, pt.y)
    }
}

#[inline]
fn neck_weights_at(hf: &HeadFrame, hh: f64, pv: f64) -> [f64; 3] {
    let t = ((pv - hf.chin_v) / (hh * NECK_SPAN_HH).max(1.0)).clamp(0.0, 1.0);
    let w_h = 1.0 - smoothstep01(0.0, 0.55, t);
    let w_t = smoothstep01(0.45, 1.0, t);
    let w_n = (1.0 - w_h - w_t).max(0.0);
    let sum = (w_h + w_n + w_t).max(1e-9);
    [w_h / sum, w_n / sum, w_t / sum]
}

#[inline]
fn clamp_and_renormalize(w: &mut [f64; 6]) {
    let mut sum_r = 0.0;
    for wc in &mut w[..3] {
        if !wc.is_finite() || *wc < 0.0 {
            *wc = 0.0;
        }
        sum_r += *wc;
    }
    if sum_r > 1e-9 {
        let inv = 1.0 / sum_r;
        w[0] *= inv;
        w[1] *= inv;
        w[2] *= inv;
    } else {
        w[0] = 1.0;
        w[1] = 0.0;
        w[2] = 0.0;
    }
    for wc in &mut w[3..6] {
        *wc = if wc.is_finite() {
            wc.clamp(0.0, 1.0)
        } else {
            0.0
        };
    }
}

/// Forward+backward 8-connected Chamfer upper envelope enforcing
/// `vals[p] <= vals[q] + scale(p, q) * min(lim[p], lim[q])` on all active edges.
fn chamfer_upper_envelope(
    vals: &mut [f64],
    active: &[bool],
    lim: &[f64],
    dims: (usize, usize, usize, usize, usize),
    rounds: usize,
) {
    let (x0, y0, gw, gh, sgw) = dims;
    let d2 = std::f64::consts::SQRT_2;
    let relax = |vals: &mut [f64], li: usize, nb: usize, g_li: usize, g_nb: usize, s: f64| {
        if active[nb] {
            let cap = vals[nb] + s * lim[g_li].min(lim[g_nb]);
            if cap < vals[li] {
                vals[li] = cap;
            }
        }
    };
    for _ in 0..rounds {
        for ly in 0..gh {
            let g_row = (y0 + ly) * sgw + x0;
            let row = ly * gw;
            for lx in 0..gw {
                let li = row + lx;
                if !active[li] {
                    continue;
                }
                let g_li = g_row + lx;
                if lx > 0 {
                    relax(vals, li, li - 1, g_li, g_li - 1, 1.0);
                }
                if ly > 0 {
                    relax(vals, li, li - gw, g_li, g_li - sgw, 1.0);
                    if lx > 0 {
                        relax(vals, li, li - gw - 1, g_li, g_li - sgw - 1, d2);
                    }
                    if lx + 1 < gw {
                        relax(vals, li, li - gw + 1, g_li, g_li - sgw + 1, d2);
                    }
                }
            }
        }
        for ly in (0..gh).rev() {
            let g_row = (y0 + ly) * sgw + x0;
            let row = ly * gw;
            for lx in (0..gw).rev() {
                let li = row + lx;
                if !active[li] {
                    continue;
                }
                let g_li = g_row + lx;
                if lx + 1 < gw {
                    relax(vals, li, li + 1, g_li, g_li + 1, 1.0);
                }
                if ly + 1 < gh {
                    relax(vals, li, li + gw, g_li, g_li + sgw, 1.0);
                    if lx + 1 < gw {
                        relax(vals, li, li + gw + 1, g_li, g_li + sgw + 1, d2);
                    }
                    if lx > 0 {
                        relax(vals, li, li + gw - 1, g_li, g_li + sgw - 1, d2);
                    }
                }
            }
        }
    }
}

/// Forward+backward 8-connected Chamfer lower envelope enforcing
/// `vals[p] >= vals[q] - scale(p, q) * min(lim[p], lim[q])` on all active edges.
fn chamfer_lower_envelope(
    vals: &mut [f64],
    active: &[bool],
    lim: &[f64],
    dims: (usize, usize, usize, usize, usize),
    rounds: usize,
) {
    let (x0, y0, gw, gh, sgw) = dims;
    let d2 = std::f64::consts::SQRT_2;
    let relax = |vals: &mut [f64], li: usize, nb: usize, g_li: usize, g_nb: usize, s: f64| {
        if active[nb] {
            let floor = vals[nb] - s * lim[g_li].min(lim[g_nb]);
            if floor > vals[li] {
                vals[li] = floor;
            }
        }
    };
    for _ in 0..rounds {
        for ly in 0..gh {
            let g_row = (y0 + ly) * sgw + x0;
            let row = ly * gw;
            for lx in 0..gw {
                let li = row + lx;
                if !active[li] {
                    continue;
                }
                let g_li = g_row + lx;
                if lx > 0 {
                    relax(vals, li, li - 1, g_li, g_li - 1, 1.0);
                }
                if ly > 0 {
                    relax(vals, li, li - gw, g_li, g_li - sgw, 1.0);
                    if lx > 0 {
                        relax(vals, li, li - gw - 1, g_li, g_li - sgw - 1, d2);
                    }
                    if lx + 1 < gw {
                        relax(vals, li, li - gw + 1, g_li, g_li - sgw + 1, d2);
                    }
                }
            }
        }
        for ly in (0..gh).rev() {
            let g_row = (y0 + ly) * sgw + x0;
            let row = ly * gw;
            for lx in (0..gw).rev() {
                let li = row + lx;
                if !active[li] {
                    continue;
                }
                let g_li = g_row + lx;
                if lx + 1 < gw {
                    relax(vals, li, li + 1, g_li, g_li + 1, 1.0);
                }
                if ly + 1 < gh {
                    relax(vals, li, li + gw, g_li, g_li + sgw, 1.0);
                    if lx + 1 < gw {
                        relax(vals, li, li + gw + 1, g_li, g_li + sgw + 1, d2);
                    }
                    if lx > 0 {
                        relax(vals, li, li + gw - 1, g_li, g_li + sgw - 1, d2);
                    }
                }
            }
        }
    }
}

/// Forward+backward 8-connected directional Chamfer upper envelope with axis-aligned
/// limits `lim_x` and `lim_y`. Diagonal edges use `max(lim_x, lim_y)` so oblique
/// ramps never compound orthogonal displacement bounds.
fn chamfer_upper_envelope_aniso(
    vals: &mut [f64],
    active: &[bool],
    lim_x: &[f64],
    lim_y: &[f64],
    dims: (usize, usize, usize, usize, usize),
    rounds: usize,
) {
    let (x0, y0, gw, gh, sgw) = dims;
    let relax_x = |vals: &mut [f64], li: usize, nb: usize, g_li: usize, g_nb: usize| {
        if active[nb] {
            let cap = vals[nb] + lim_x[g_li].min(lim_x[g_nb]);
            if cap < vals[li] {
                vals[li] = cap;
            }
        }
    };
    let relax_y = |vals: &mut [f64], li: usize, nb: usize, g_li: usize, g_nb: usize| {
        if active[nb] {
            let cap = vals[nb] + lim_y[g_li].min(lim_y[g_nb]);
            if cap < vals[li] {
                vals[li] = cap;
            }
        }
    };
    let relax_d = |vals: &mut [f64], li: usize, nb: usize, g_li: usize, g_nb: usize| {
        if active[nb] {
            let step_cap = lim_x[g_li].min(lim_x[g_nb]).max(lim_y[g_li].min(lim_y[g_nb]));
            let cap = vals[nb] + step_cap;
            if cap < vals[li] {
                vals[li] = cap;
            }
        }
    };
    for _ in 0..rounds {
        for ly in 0..gh {
            let g_row = (y0 + ly) * sgw + x0;
            let row = ly * gw;
            for lx in 0..gw {
                let li = row + lx;
                if !active[li] {
                    continue;
                }
                let g_li = g_row + lx;
                if lx > 0 {
                    relax_x(vals, li, li - 1, g_li, g_li - 1);
                }
                if ly > 0 {
                    relax_y(vals, li, li - gw, g_li, g_li - sgw);
                    if lx > 0 {
                        relax_d(vals, li, li - gw - 1, g_li, g_li - sgw - 1);
                    }
                    if lx + 1 < gw {
                        relax_d(vals, li, li - gw + 1, g_li, g_li - sgw + 1);
                    }
                }
            }
        }
        for ly in (0..gh).rev() {
            let g_row = (y0 + ly) * sgw + x0;
            let row = ly * gw;
            for lx in (0..gw).rev() {
                let li = row + lx;
                if !active[li] {
                    continue;
                }
                let g_li = g_row + lx;
                if lx + 1 < gw {
                    relax_x(vals, li, li + 1, g_li, g_li + 1);
                }
                if ly + 1 < gh {
                    relax_y(vals, li, li + gw, g_li, g_li + sgw);
                    if lx + 1 < gw {
                        relax_d(vals, li, li + gw + 1, g_li, g_li + sgw + 1);
                    }
                    if lx > 0 {
                        relax_d(vals, li, li + gw - 1, g_li, g_li + sgw - 1);
                    }
                }
            }
        }
    }
}

/// Forward+backward 8-connected directional Chamfer lower envelope matching
/// [`chamfer_upper_envelope_aniso`].
fn chamfer_lower_envelope_aniso(
    vals: &mut [f64],
    active: &[bool],
    lim_x: &[f64],
    lim_y: &[f64],
    dims: (usize, usize, usize, usize, usize),
    rounds: usize,
) {
    let (x0, y0, gw, gh, sgw) = dims;
    let relax_x = |vals: &mut [f64], li: usize, nb: usize, g_li: usize, g_nb: usize| {
        if active[nb] {
            let floor = vals[nb] - lim_x[g_li].min(lim_x[g_nb]);
            if floor > vals[li] {
                vals[li] = floor;
            }
        }
    };
    let relax_y = |vals: &mut [f64], li: usize, nb: usize, g_li: usize, g_nb: usize| {
        if active[nb] {
            let floor = vals[nb] - lim_y[g_li].min(lim_y[g_nb]);
            if floor > vals[li] {
                vals[li] = floor;
            }
        }
    };
    let relax_d = |vals: &mut [f64], li: usize, nb: usize, g_li: usize, g_nb: usize| {
        if active[nb] {
            let step_cap = lim_x[g_li].min(lim_x[g_nb]).max(lim_y[g_li].min(lim_y[g_nb]));
            let floor = vals[nb] - step_cap;
            if floor > vals[li] {
                vals[li] = floor;
            }
        }
    };
    for _ in 0..rounds {
        for ly in 0..gh {
            let g_row = (y0 + ly) * sgw + x0;
            let row = ly * gw;
            for lx in 0..gw {
                let li = row + lx;
                if !active[li] {
                    continue;
                }
                let g_li = g_row + lx;
                if lx > 0 {
                    relax_x(vals, li, li - 1, g_li, g_li - 1);
                }
                if ly > 0 {
                    relax_y(vals, li, li - gw, g_li, g_li - sgw);
                    if lx > 0 {
                        relax_d(vals, li, li - gw - 1, g_li, g_li - sgw - 1);
                    }
                    if lx + 1 < gw {
                        relax_d(vals, li, li - gw + 1, g_li, g_li - sgw + 1);
                    }
                }
            }
        }
        for ly in (0..gh).rev() {
            let g_row = (y0 + ly) * sgw + x0;
            let row = ly * gw;
            for lx in (0..gw).rev() {
                let li = row + lx;
                if !active[li] {
                    continue;
                }
                let g_li = g_row + lx;
                if lx + 1 < gw {
                    relax_x(vals, li, li + 1, g_li, g_li + 1);
                }
                if ly + 1 < gh {
                    relax_y(vals, li, li + gw, g_li, g_li + sgw);
                    if lx + 1 < gw {
                        relax_d(vals, li, li + gw + 1, g_li, g_li + sgw + 1);
                    }
                    if lx > 0 {
                        relax_d(vals, li, li + gw - 1, g_li, g_li + sgw - 1);
                    }
                }
            }
        }
    }
}

/// Compact per-island 2D solver grid storing screened Laplacian springs, weights, and Lipschitz fields.
#[derive(Clone)]
struct IslandGrid {
    x0: usize,
    y0: usize,
    gw: usize,
    gh: usize,
    active: Vec<bool>,
    filled: Vec<bool>,
    pinned_rigid: Vec<bool>,
    lam_r: Vec<f64>,
    rhs_r: Vec<[f64; 3]>,
    lam_s: Vec<f64>,
    rhs_s: Vec<[f64; 3]>,
    seam_lam_s: Vec<f64>,
    w: Vec<[f64; 6]>,
    mean_w: [f64; 6],
    seam_anchors: usize,
    has_lower_seam: bool,
}

impl IslandGrid {
    fn new(x0: usize, y0: usize, gw: usize, gh: usize, active: Vec<bool>) -> Self {
        let n = gw * gh;
        let filled = active.clone();
        Self {
            x0,
            y0,
            gw,
            gh,
            active,
            filled,
            pinned_rigid: vec![false; n],
            lam_r: vec![0.0; n],
            rhs_r: vec![[0.0; 3]; n],
            lam_s: vec![0.0; n],
            rhs_s: vec![[0.0; 3]; n],
            seam_lam_s: vec![0.0; n],
            w: vec![[1.0, 0.0, 0.0, 0.0, 0.0, 0.0]; n],
            mean_w: [1.0, 0.0, 0.0, 0.0, 0.0, 0.0],
            seam_anchors: 0,
            has_lower_seam: false,
        }
    }

    #[inline]
    fn contains_global(&self, gx: usize, gy: usize) -> Option<usize> {
        if gx >= self.x0 && gy >= self.y0 {
            let lx = gx - self.x0;
            let ly = gy - self.y0;
            if lx < self.gw && ly < self.gh {
                return Some(ly * self.gw + lx);
            }
        }
        None
    }

    #[inline]
    fn active_at_global(&self, gx: usize, gy: usize) -> Option<usize> {
        self.contains_global(gx, gy)
            .filter(|&li| self.active[li])
    }

    fn nearest_active_local(&self, gx: usize, gy: usize, max_r: isize) -> Option<usize> {
        if let Some(li) = self.active_at_global(gx, gy) {
            return Some(li);
        }
        let mut best: Option<(isize, usize)> = None;
        for r in 1..=max_r {
            for dy in -r..=r {
                let ny = gy as isize + dy;
                if ny < self.y0 as isize || ny >= (self.y0 + self.gh) as isize {
                    continue;
                }
                for dx in -r..=r {
                    let nx = gx as isize + dx;
                    if nx < self.x0 as isize || nx >= (self.x0 + self.gw) as isize {
                        continue;
                    }
                    let lx = nx as usize - self.x0;
                    let ly = ny as usize - self.y0;
                    let li = ly * self.gw + lx;
                    if self.active[li] {
                        let d2 = dx * dx + dy * dy;
                        if best.is_none_or(|(bd2, _)| d2 < bd2) {
                            best = Some((d2, li));
                        }
                    }
                }
            }
            if best.is_some() {
                break;
            }
        }
        best.map(|(_, li)| li)
    }

    #[inline]
    fn add_rigid(&mut self, li: usize, lam: f64, target: [f64; 3]) {
        if lam <= 0.0 || !self.active[li] {
            return;
        }
        self.lam_r[li] += lam;
        for (dst, &src) in self.rhs_r[li].iter_mut().zip(&target) {
            *dst += lam * src;
        }
    }

    #[inline]
    fn add_sway(&mut self, li: usize, lam: f64, target: [f64; 3], from_seam: bool) {
        if lam <= 0.0 || !self.active[li] {
            return;
        }
        self.lam_s[li] += lam;
        if from_seam {
            self.seam_lam_s[li] += lam;
        }
        for (dst, &src) in self.rhs_s[li].iter_mut().zip(&target) {
            *dst += lam * src;
        }
    }

    fn lipschitz_project(
        &mut self,
        l_step_rig_x: &[f64],
        l_step_rig_y: &[f64],
        l_step_sway: &[f64],
        sgw: usize,
    ) {
        let dims = (self.x0, self.y0, self.gw, self.gh, sgw);
        let has_pin = self
            .active
            .iter()
            .zip(&self.pinned_rigid)
            .any(|(&a, &p)| a && p);

        // Rigid channels [2] (torso) and [1] (neck) via directional shockwave-free Chamfer envelopes.
        for c in [2usize, 1] {
            if has_pin {
                let mut vals: Vec<f64> = self
                    .w
                    .iter()
                    .enumerate()
                    .map(|(i, row)| if self.pinned_rigid[i] { 0.0 } else { row[c] })
                    .collect();
                chamfer_upper_envelope_aniso(
                    &mut vals,
                    &self.active,
                    l_step_rig_x,
                    l_step_rig_y,
                    dims,
                    4,
                );
                for (i, row) in self.w.iter_mut().enumerate() {
                    if self.active[i] {
                        row[c] = vals[i].clamp(0.0, 1.0);
                    }
                }
            } else {
                let mut upper: Vec<f64> = self.w.iter().map(|row| row[c]).collect();
                let mut lower = upper.clone();
                chamfer_upper_envelope_aniso(
                    &mut upper,
                    &self.active,
                    l_step_rig_x,
                    l_step_rig_y,
                    dims,
                    4,
                );
                chamfer_lower_envelope_aniso(
                    &mut lower,
                    &self.active,
                    l_step_rig_x,
                    l_step_rig_y,
                    dims,
                    4,
                );
                for (i, row) in self.w.iter_mut().enumerate() {
                    if self.active[i] {
                        row[c] = (0.5 * (upper[i] + lower[i])).clamp(0.0, 1.0);
                    }
                }
            }
        }

        // Reconstruct w[0] (head) consistently from smoothed rigid channels.
        for (i, row) in self.w.iter_mut().enumerate() {
            if !self.active[i] {
                continue;
            }
            let s12 = row[1] + row[2];
            if s12 > 1.0 {
                let inv = 1.0 / s12;
                row[1] *= inv;
                row[2] *= inv;
                row[0] = 0.0;
            } else {
                row[0] = (1.0 - s12).max(0.0);
            }
        }

        // Sway channels [3..6] via Kirszbraun-McShane Chamfer midpoint.
        for c in 3..6 {
            let mut upper: Vec<f64> = self.w.iter().map(|row| row[c]).collect();
            let mut lower = upper.clone();
            chamfer_upper_envelope(&mut upper, &self.active, l_step_sway, dims, 4);
            chamfer_lower_envelope(&mut lower, &self.active, l_step_sway, dims, 4);
            for (i, row) in self.w.iter_mut().enumerate() {
                if self.active[i] {
                    row[c] = (0.5 * (upper[i] + lower[i])).clamp(0.0, 1.0);
                }
            }
        }

        for (i, w) in self.w.iter_mut().enumerate() {
            if self.active[i] {
                clamp_and_renormalize(w);
            }
        }
    }

    /// Enforces global Lipschitz bounds over all `filled` cells (bridging narrow non-convex slits
    /// after extrapolation), applies 1 pass of 3x3 Gaussian smoothing, and re-enforces any
    /// rigid eye-core Lipschitz upper bound.
    fn smooth_filled_grid(
        &mut self,
        l_step_rig_x: &[f64],
        l_step_rig_y: &[f64],
        l_step_sway: &[f64],
        sgw: usize,
    ) {
        if self.gw <= 1 && self.gh <= 1 {
            return;
        }
        let dims = (self.x0, self.y0, self.gw, self.gh, sgw);
        let has_pin = self
            .active
            .iter()
            .zip(&self.pinned_rigid)
            .any(|(&a, &p)| a && p);

        // 1. Chamfer Lipschitz envelopes across all `filled` cells (2 rounds).
        for c in [2usize, 1] {
            if has_pin {
                let mut vals: Vec<f64> = self
                    .w
                    .iter()
                    .enumerate()
                    .map(|(i, row)| {
                        if self.active[i] && self.pinned_rigid[i] {
                            0.0
                        } else {
                            row[c]
                        }
                    })
                    .collect();
                chamfer_upper_envelope_aniso(
                    &mut vals,
                    &self.filled,
                    l_step_rig_x,
                    l_step_rig_y,
                    dims,
                    2,
                );
                for (i, row) in self.w.iter_mut().enumerate() {
                    if self.filled[i] {
                        row[c] = vals[i].clamp(0.0, 1.0);
                    }
                }
            } else {
                let mut upper: Vec<f64> = self.w.iter().map(|row| row[c]).collect();
                let mut lower = upper.clone();
                chamfer_upper_envelope_aniso(
                    &mut upper,
                    &self.filled,
                    l_step_rig_x,
                    l_step_rig_y,
                    dims,
                    2,
                );
                chamfer_lower_envelope_aniso(
                    &mut lower,
                    &self.filled,
                    l_step_rig_x,
                    l_step_rig_y,
                    dims,
                    2,
                );
                for (i, row) in self.w.iter_mut().enumerate() {
                    if self.filled[i] {
                        row[c] = (0.5 * (upper[i] + lower[i])).clamp(0.0, 1.0);
                    }
                }
            }
        }
        for (i, row) in self.w.iter_mut().enumerate() {
            if !self.filled[i] {
                continue;
            }
            let s12 = row[1] + row[2];
            if s12 > 1.0 {
                let inv = 1.0 / s12;
                row[1] *= inv;
                row[2] *= inv;
                row[0] = 0.0;
            } else {
                row[0] = (1.0 - s12).max(0.0);
            }
        }
        for c in 3..6 {
            let mut upper: Vec<f64> = self.w.iter().map(|row| row[c]).collect();
            let mut lower = upper.clone();
            chamfer_upper_envelope(&mut upper, &self.filled, l_step_sway, dims, 2);
            chamfer_lower_envelope(&mut lower, &self.filled, l_step_sway, dims, 2);
            for (i, row) in self.w.iter_mut().enumerate() {
                if self.filled[i] {
                    row[c] = (0.5 * (upper[i] + lower[i])).clamp(0.0, 1.0);
                }
            }
        }
        for (i, w) in self.w.iter_mut().enumerate() {
            if self.filled[i] {
                clamp_and_renormalize(w);
            }
        }

        // 2. One pass of separable-weight 3x3 Gaussian filter `[1,3,1] x [1,3,1]`.
        {
            let prev = self.w.clone();
            for ly in 0..self.gh {
                for lx in 0..self.gw {
                    let i = ly * self.gw + lx;
                    if !self.filled[i] {
                        continue;
                    }
                    let mut acc = [0.0f64; 6];
                    let mut wsum = 0.0f64;
                    for dy in -1..=1isize {
                        let ny = ly as isize + dy;
                        if ny < 0 || ny >= self.gh as isize {
                            continue;
                        }
                        let wy = if dy == 0 { 3.0 } else { 1.0 };
                        let nrow = ny as usize * self.gw;
                        for dx in -1..=1isize {
                            let nx = lx as isize + dx;
                            if nx < 0 || nx >= self.gw as isize {
                                continue;
                            }
                            let ni = nrow + nx as usize;
                            if !self.filled[ni] {
                                continue;
                            }
                            let kw = wy * if dx == 0 { 3.0 } else { 1.0 };
                            wsum += kw;
                            for (dst, &val) in acc.iter_mut().zip(&prev[ni]) {
                                *dst += kw * val;
                            }
                        }
                    }
                    if wsum > 1e-9 {
                        let inv = 1.0 / wsum;
                        let start_c = if self.active[i] && self.pinned_rigid[i] {
                            3
                        } else {
                            0
                        };
                        for (c, &val) in acc.iter().enumerate().skip(start_c) {
                            self.w[i][c] = val * inv;
                        }
                        clamp_and_renormalize(&mut self.w[i]);
                    }
                }
            }
        }

        // 3. Re-enforce pinned eye-core rigid Lipschitz upper envelope if any pins exist.
        if has_pin {
            for c in [2usize, 1] {
                let mut vals: Vec<f64> = self
                    .w
                    .iter()
                    .enumerate()
                    .map(|(i, row)| {
                        if self.active[i] && self.pinned_rigid[i] {
                            0.0
                        } else {
                            row[c]
                        }
                    })
                    .collect();
                chamfer_upper_envelope_aniso(&mut vals, &self.filled, l_step_rig_x, l_step_rig_y, dims, 2);
                for (i, row) in self.w.iter_mut().enumerate() {
                    if self.filled[i] {
                        row[c] = vals[i].clamp(0.0, 1.0);
                    }
                }
            }
            for (i, row) in self.w.iter_mut().enumerate() {
                if !self.filled[i] {
                    continue;
                }
                let s12 = row[1] + row[2];
                if s12 > 1.0 {
                    let inv = 1.0 / s12;
                    row[1] *= inv;
                    row[2] *= inv;
                    row[0] = 0.0;
                } else {
                    row[0] = (1.0 - s12).max(0.0);
                }
                clamp_and_renormalize(row);
            }
        }
    }

    fn solve_sor_lipschitz(
        &mut self,
        l_step_rig_x: &[f64],
        l_step_rig_y: &[f64],
        l_step_sway: &[f64],
        sgw: usize,
        iters: usize,
    ) {
        if self.gw == 0 || self.gh == 0 {
            return;
        }
        for it in 0..iters {
            for ly in 0..self.gh {
                let row = ly * self.gw;
                for lx in 0..self.gw {
                    let i = row + lx;
                    if !self.active[i] {
                        continue;
                    }
                    let mut deg = 0.0f64;
                    let mut sum = [0.0f64; 6];
                    if lx > 0 && self.active[i - 1] {
                        deg += 1.0;
                        for (s, &v) in sum.iter_mut().zip(&self.w[i - 1]) {
                            *s += v;
                        }
                    }
                    if lx + 1 < self.gw && self.active[i + 1] {
                        deg += 1.0;
                        for (s, &v) in sum.iter_mut().zip(&self.w[i + 1]) {
                            *s += v;
                        }
                    }
                    if ly > 0 && self.active[i - self.gw] {
                        deg += 1.0;
                        for (s, &v) in sum.iter_mut().zip(&self.w[i - self.gw]) {
                            *s += v;
                        }
                    }
                    if ly + 1 < self.gh && self.active[i + self.gw] {
                        deg += 1.0;
                        for (s, &v) in sum.iter_mut().zip(&self.w[i + self.gw]) {
                            *s += v;
                        }
                    }

                    if !self.pinned_rigid[i] {
                        let denom_r = deg + self.lam_r[i];
                        if denom_r > 1e-9 {
                            let inv = 1.0 / denom_r;
                            for (c, &sc) in sum[..3].iter().enumerate() {
                                let gs = (sc + self.rhs_r[i][c]) * inv;
                                self.w[i][c] =
                                    ((1.0 - SOR_OMEGA) * self.w[i][c] + SOR_OMEGA * gs).clamp(0.0, 1.0);
                            }
                        }
                    }
                    let denom_s = deg + self.lam_s[i];
                    if denom_s > 1e-9 {
                        let inv = 1.0 / denom_s;
                        for c in 0..3 {
                            let gs = (sum[3 + c] + self.rhs_s[i][c]) * inv;
                            self.w[i][3 + c] =
                                ((1.0 - SOR_OMEGA) * self.w[i][3 + c] + SOR_OMEGA * gs).clamp(0.0, 1.0);
                        }
                    }
                }
            }
            if (it + 1) % 40 == 0 {
                self.lipschitz_project(l_step_rig_x, l_step_rig_y, l_step_sway, sgw);
            }
        }
        self.lipschitz_project(l_step_rig_x, l_step_rig_y, l_step_sway, sgw);
        self.recompute_mean();
    }

    fn recompute_mean(&mut self) {
        let mut acc = [0.0f64; 6];
        let mut cnt = 0usize;
        for (i, w) in self.w.iter_mut().enumerate() {
            if self.active[i] {
                clamp_and_renormalize(w);
                cnt += 1;
                for c in 0..6 {
                    acc[c] += w[c];
                }
            }
        }
        if cnt > 0 {
            let inv = 1.0 / cnt as f64;
            for v in &mut acc {
                *v *= inv;
            }
            clamp_and_renormalize(&mut acc);
            self.mean_w = acc;
        }
    }

    /// Exact 2-pass Chamfer Voronoi nearest-active extrapolation across the full grid,
    /// followed by `smooth_iters` passes of `!active` Laplacian smoothing for B4 borders.
    fn extrapolate_outside(&mut self, smooth_iters: usize) {
        self.recompute_mean();
        self.filled = self.active.clone();
        if self.gw == 0 || self.gh == 0 {
            return;
        }
        let n = self.gw * self.gh;
        let mut dist = vec![f64::INFINITY; n];
        for (i, &act) in self.active.iter().enumerate() {
            if act {
                dist[i] = 0.0;
            }
        }
        let d2 = std::f64::consts::SQRT_2;
        for _ in 0..2 {
            for ly in 0..self.gh {
                let row = ly * self.gw;
                for lx in 0..self.gw {
                    let i = row + lx;
                    let mut check = |nb: usize, step: f64| {
                        let cand = dist[nb] + step;
                        if cand < dist[i] {
                            dist[i] = cand;
                            self.w[i] = self.w[nb];
                            self.seam_lam_s[i] = self.seam_lam_s[nb];
                            self.filled[i] = true;
                        }
                    };
                    if lx > 0 {
                        check(i - 1, 1.0);
                    }
                    if ly > 0 {
                        check(i - self.gw, 1.0);
                        if lx > 0 {
                            check(i - self.gw - 1, d2);
                        }
                        if lx + 1 < self.gw {
                            check(i - self.gw + 1, d2);
                        }
                    }
                }
            }
            for ly in (0..self.gh).rev() {
                let row = ly * self.gw;
                for lx in (0..self.gw).rev() {
                    let i = row + lx;
                    let mut check = |nb: usize, step: f64| {
                        let cand = dist[nb] + step;
                        if cand < dist[i] {
                            dist[i] = cand;
                            self.w[i] = self.w[nb];
                            self.seam_lam_s[i] = self.seam_lam_s[nb];
                            self.filled[i] = true;
                        }
                    };
                    if lx + 1 < self.gw {
                        check(i + 1, 1.0);
                    }
                    if ly + 1 < self.gh {
                        check(i + self.gw, 1.0);
                        if lx + 1 < self.gw {
                            check(i + self.gw + 1, d2);
                        }
                        if lx > 0 {
                            check(i + self.gw - 1, d2);
                        }
                    }
                }
            }
        }

        for _ in 0..smooth_iters {
            let prev_w = self.w.clone();
            let prev_s = self.seam_lam_s.clone();
            let prev_filled = self.filled.clone();
            for ly in 0..self.gh {
                let row = ly * self.gw;
                for lx in 0..self.gw {
                    let i = row + lx;
                    if self.active[i] {
                        continue;
                    }
                    let mut cnt = 0usize;
                    let mut sw = [0.0f64; 6];
                    let mut ss = 0.0f64;
                    if lx > 0 && prev_filled[i - 1] {
                        cnt += 1;
                        ss += prev_s[i - 1];
                        for c in 0..6 {
                            sw[c] += prev_w[i - 1][c];
                        }
                    }
                    if lx + 1 < self.gw && prev_filled[i + 1] {
                        cnt += 1;
                        ss += prev_s[i + 1];
                        for c in 0..6 {
                            sw[c] += prev_w[i + 1][c];
                        }
                    }
                    if ly > 0 && prev_filled[i - self.gw] {
                        cnt += 1;
                        ss += prev_s[i - self.gw];
                        for c in 0..6 {
                            sw[c] += prev_w[i - self.gw][c];
                        }
                    }
                    if ly + 1 < self.gh && prev_filled[i + self.gw] {
                        cnt += 1;
                        ss += prev_s[i + self.gw];
                        for c in 0..6 {
                            sw[c] += prev_w[i + self.gw][c];
                        }
                    }
                    if cnt > 0 {
                        let inv = 1.0 / cnt as f64;
                        for (dst, &val) in self.w[i].iter_mut().zip(&sw) {
                            *dst = val * inv;
                        }
                        clamp_and_renormalize(&mut self.w[i]);
                        self.seam_lam_s[i] = ss * inv;
                        self.filled[i] = true;
                    }
                }
            }
        }
        for (i, filled) in self.filled.iter_mut().enumerate() {
            if !*filled {
                self.w[i] = self.mean_w;
                *filled = true;
            }
        }
    }

    fn sample_bilinear(&self, x_px: f64, y_px: f64, s_step: usize) -> ([f64; 6], f64) {
        if self.gw == 0 || self.gh == 0 {
            return (self.mean_w, 0.0);
        }
        let fx = (x_px / s_step as f64) - 0.5 - self.x0 as f64;
        let fy = (y_px / s_step as f64) - 0.5 - self.y0 as f64;
        let ix0 = (fx.floor() as isize).clamp(0, self.gw as isize - 1) as usize;
        let iy0 = (fy.floor() as isize).clamp(0, self.gh as isize - 1) as usize;
        let ix1 = (ix0 + 1).min(self.gw - 1);
        let iy1 = (iy0 + 1).min(self.gh - 1);
        let tx = (fx - ix0 as f64).clamp(0.0, 1.0);
        let ty = (fy - iy0 as f64).clamp(0.0, 1.0);

        let corners = [
            (iy0 * self.gw + ix0, (1.0 - tx) * (1.0 - ty)),
            (iy0 * self.gw + ix1, tx * (1.0 - ty)),
            (iy1 * self.gw + ix0, (1.0 - tx) * ty),
            (iy1 * self.gw + ix1, tx * ty),
        ];
        let mut out = [0.0f64; 6];
        let mut slam = 0.0f64;
        let mut wsum = 0.0f64;
        for (idx, wt) in corners {
            if self.filled[idx] {
                wsum += wt;
                slam += wt * self.seam_lam_s[idx];
                for (dst, &val) in out.iter_mut().zip(&self.w[idx]) {
                    *dst += wt * val;
                }
            }
        }
        if wsum > 1e-9 {
            let inv = 1.0 / wsum;
            for v in &mut out {
                *v *= inv;
            }
            clamp_and_renormalize(&mut out);
            (out, slam * inv)
        } else {
            (self.mean_w, 0.0)
        }
    }
}

#[inline]
fn tri_signed_area2(a: Point, b: Point, c: Point) -> f64 {
    (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
}

/// Evaluates all triangle Jacobian determinants `det(J) = area(posed) / area(rest)` across `ctxs`
/// and returns `(min_det_j, inverted_triangles, bad_triangle_entries)` with `worst_has_sway`.
fn inspect_mesh_jacobians(
    mesh: &Mesh,
    weights: &[[f64; 6]],
    ctxs: &[SkinFrameContext],
    ctx_has_sway: &[bool],
) -> (f64, usize, Vec<(usize, f64, bool)>) {
    let tris = mesh.triangles.as_chunks::<3>().0;
    if tris.is_empty() || ctxs.is_empty() {
        return (1.0, 0, Vec::new());
    }
    let n = mesh.vertices.len();
    let mut rest_area = Vec::with_capacity(tris.len());
    for t in tris {
        rest_area.push(tri_signed_area2(
            mesh.vertices[t[0]],
            mesh.vertices[t[1]],
            mesh.vertices[t[2]],
        ));
    }

    let mut min_tri_det = vec![f64::INFINITY; tris.len()];
    let mut worst_has_sway = vec![false; tris.len()];
    let mut posed = vec![Point { x: 0.0, y: 0.0 }; n];

    for (ci, ctx) in ctxs.iter().enumerate() {
        let has_sway = ctx_has_sway.get(ci).copied().unwrap_or(true);
        for (vi, &v) in mesh.vertices.iter().enumerate() {
            let bases = ctx.eval_bases(v);
            let wf = [
                weights[vi][0] as f32,
                weights[vi][1] as f32,
                weights[vi][2] as f32,
                weights[vi][3] as f32,
                weights[vi][4] as f32,
                weights[vi][5] as f32,
            ];
            posed[vi] = blend_skin_bases(&bases, &wf);
        }
        for (ti, t) in tris.iter().enumerate() {
            let ra = rest_area[ti];
            if ra.abs() < 1e-5 {
                continue;
            }
            let pa = tri_signed_area2(posed[t[0]], posed[t[1]], posed[t[2]]);
            let det = pa / ra;
            if det < min_tri_det[ti] {
                min_tri_det[ti] = det;
                worst_has_sway[ti] = has_sway;
            }
        }
    }

    let mut global_min = 1.0f64;
    let mut inverted = 0usize;
    let mut bad = Vec::new();
    for (ti, &d) in min_tri_det.iter().enumerate() {
        if !d.is_finite() {
            continue;
        }
        global_min = global_min.min(d);
        if d <= 0.0 {
            inverted += 1;
        }
        if d < MIN_JACOBIAN_DET {
            bad.push((ti, d, worst_has_sway[ti]));
        }
    }
    (global_min, inverted, bad)
}

/// Strictly local, resolution-scaled 2D spatial Gaussian relaxation safety barrier enforcing
/// `det(J) >= 0.25` on any failing ArtMesh triangle without smoothing rigid-only passes into sway.
fn enforce_jacobian_barrier(
    mesh: &Mesh,
    weights: &mut [[f64; 6]],
    pinned_rigid: &[bool],
    ctxs: &[SkinFrameContext],
    ctx_has_sway: &[bool],
    canvas_extent: usize,
) -> (f64, usize, usize) {
    let scale = (canvas_extent as f64 / 1024.0).clamp(0.25, 2.0);
    let cell_px = (16.0 * scale).max(4.0);
    let n = mesh.vertices.len();
    let tris = mesh.triangles.as_chunks::<3>().0;
    if tris.is_empty() || n == 0 {
        return (1.0, 0, 0);
    }

    let vislands = mesh.vertex_islands.as_deref();
    let v_isl: Vec<u16> = (0..n)
        .map(|vi| vislands.and_then(|arr| arr.get(vi).copied()).unwrap_or(0))
        .collect();

    let mut spatial_cells: HashMap<(u16, i32, i32), Vec<usize>> = HashMap::new();
    for (vi, &v) in mesh.vertices.iter().enumerate() {
        let cx = (v.x / cell_px).floor() as i32;
        let cy = (v.y / cell_px).floor() as i32;
        spatial_cells.entry((v_isl[vi], cx, cy)).or_default().push(vi);
    }

    let tri_centroids: Vec<(Point, u16)> = tris
        .iter()
        .map(|t| {
            let p0 = mesh.vertices[t[0]];
            let p1 = mesh.vertices[t[1]];
            let p2 = mesh.vertices[t[2]];
            (
                Point {
                    x: (p0.x + p1.x + p2.x) / 3.0,
                    y: (p0.y + p1.y + p2.y) / 3.0,
                },
                v_isl[t[0]],
            )
        })
        .collect();

    let mut passes = 0usize;
    let (mut min_det, mut inverted, mut bad) =
        inspect_mesh_jacobians(mesh, weights, ctxs, ctx_has_sway);
    // Needles first: smoothing around one wipes the seam weights of a whole neighbourhood.
    for _ in 0..SLIVER_ROUNDS {
        let mut changed = false;
        for &(ti, _, _) in &bad {
            changed |= straighten_sliver(mesh, weights, &tris[ti], pinned_rigid);
        }
        if !changed {
            break;
        }
        (min_det, inverted, bad) = inspect_mesh_jacobians(mesh, weights, ctxs, ctx_has_sway);
    }
    // Then pull each failing triangle's own weights together, which spreads only as far as it must.
    while !bad.is_empty() && passes < LOCAL_MAX_PASSES {
        passes += 1;
        for &(ti, _, has_sway) in &bad {
            let t = tris[ti];
            let channels = if has_sway { 0..6 } else { 0..3 };
            for c in channels {
                let avg = (weights[t[0]][c] + weights[t[1]][c] + weights[t[2]][c]) / 3.0;
                for &v in &t {
                    if c >= 3 || !pinned_rigid[v] {
                        weights[v][c] += LOCAL_PULL * (avg - weights[v][c]);
                    }
                }
            }
        }
        for w in weights.iter_mut() {
            clamp_and_renormalize(w);
        }
        (min_det, inverted, bad) = inspect_mesh_jacobians(mesh, weights, ctxs, ctx_has_sway);
    }
    let local_passes = passes;
    while !bad.is_empty() && passes < local_passes + BARRIER_MAX_PASSES {
        passes += 1;

        let sigma = ((6.0 + (passes as f64) * 2.2) * scale).min(52.0 * scale);
        let patch_r = (2.4 * sigma).min(110.0 * scale);
        let kernel_r = (2.1 * sigma).min(96.0 * scale);
        let inv_2sig2 = 0.5 / (sigma * sigma);
        let patch_r2 = patch_r * patch_r;
        let kernel_r2 = kernel_r * kernel_r;
        let patch_cells = (patch_r / cell_px).ceil() as i32;
        let kernel_cells = (kernel_r / cell_px).ceil() as i32;

        let mut in_bad_rigid = vec![false; n];
        let mut in_bad_sway = vec![false; n];
        let mut affected_rigid = vec![false; n];
        let mut affected_sway = vec![false; n];
        for &(ti, _, has_sway) in &bad {
            let t = tris[ti];
            for &vi in &t {
                in_bad_rigid[vi] = true;
                affected_rigid[vi] = true;
                if has_sway {
                    in_bad_sway[vi] = true;
                    affected_sway[vi] = true;
                }
            }
            let (cent, t_isl) = tri_centroids[ti];
            let ccx = (cent.x / cell_px).floor() as i32;
            let ccy = (cent.y / cell_px).floor() as i32;
            for dy in -patch_cells..=patch_cells {
                for dx in -patch_cells..=patch_cells {
                    if let Some(bucket) = spatial_cells.get(&(t_isl, ccx + dx, ccy + dy)) {
                        for &vj in bucket {
                            let vp = mesh.vertices[vj];
                            let d2 = (vp.x - cent.x) * (vp.x - cent.x)
                                + (vp.y - cent.y) * (vp.y - cent.y);
                            if d2 <= patch_r2 {
                                affected_rigid[vj] = true;
                                if has_sway {
                                    affected_sway[vj] = true;
                                }
                            }
                        }
                    }
                }
            }
        }

        // 1. 2D spatial Gaussian smoothing in Euclidean `(x, y)` coordinates per island,
        //    updating rigid [0..3] and sway [3..6] independently.
        let prev = weights.to_vec();
        for vi in 0..n {
            if !affected_rigid[vi] && !affected_sway[vi] {
                continue;
            }
            let vp = mesh.vertices[vi];
            let isl = v_isl[vi];
            let vcx = (vp.x / cell_px).floor() as i32;
            let vcy = (vp.y / cell_px).floor() as i32;
            let mut gavg = [0.0f64; 6];
            let mut wsum = 0.0f64;
            for dy in -kernel_cells..=kernel_cells {
                for dx in -kernel_cells..=kernel_cells {
                    if let Some(bucket) = spatial_cells.get(&(isl, vcx + dx, vcy + dy)) {
                        for &vj in bucket {
                            let u = mesh.vertices[vj];
                            let d2 = (u.x - vp.x) * (u.x - vp.x) + (u.y - vp.y) * (u.y - vp.y);
                            if d2 <= kernel_r2 {
                                let g = (-d2 * inv_2sig2).exp();
                                wsum += g;
                                for (dst, &val) in gavg.iter_mut().zip(&prev[vj]) {
                                    *dst += g * val;
                                }
                            }
                        }
                    }
                }
            }
            if wsum > 1e-9 {
                let inv = 1.0 / wsum;
                let unpin = !pinned_rigid[vi];
                if affected_rigid[vi] && unpin {
                    let alpha_r = if in_bad_rigid[vi] {
                        (0.55 + 0.03 * passes as f64).min(0.90)
                    } else {
                        (0.40 + 0.025 * passes as f64).min(0.82)
                    };
                    for c in 0..3 {
                        weights[vi][c] = (1.0 - alpha_r) * prev[vi][c] + alpha_r * (gavg[c] * inv);
                    }
                    if in_bad_rigid[vi] && passes >= 18 && weights[vi][1] > 1e-4 {
                        let shift = 0.50 * weights[vi][1];
                        weights[vi][1] -= shift;
                        let ht = weights[vi][0] + weights[vi][2];
                        let f_head = if ht > 1e-9 { weights[vi][0] / ht } else { 1.0 };
                        weights[vi][0] += shift * f_head;
                        weights[vi][2] += shift * (1.0 - f_head);
                    }
                }
                if affected_sway[vi] {
                    let alpha_s = 0.65
                        * if in_bad_sway[vi] {
                            (0.55 + 0.03 * passes as f64).min(0.90)
                        } else {
                            (0.40 + 0.025 * passes as f64).min(0.82)
                        };
                    for c in 3..6 {
                        weights[vi][c] = (1.0 - alpha_s) * prev[vi][c] + alpha_s * (gavg[c] * inv);
                    }
                }
            }
        }

        // 2. Mild centroid pull (0.25) on failing triangles to settle tiny sliver clusters.
        let pull = 0.25f64;
        for &(ti, _, has_sway) in &bad {
            let t = tris[ti];
            let mut avg = [0.0f64; 6];
            for c in 0..6 {
                avg[c] = (weights[t[0]][c] + weights[t[1]][c] + weights[t[2]][c]) / 3.0;
            }
            for &vi in &t {
                if !pinned_rigid[vi] {
                    for c in 0..3 {
                        weights[vi][c] = weights[vi][c] * (1.0 - pull) + avg[c] * pull;
                    }
                }
                if has_sway {
                    for c in 3..6 {
                        weights[vi][c] = weights[vi][c] * (1.0 - pull) + avg[c] * pull;
                    }
                }
            }
        }
        for w in weights.iter_mut() {
            clamp_and_renormalize(w);
        }

        (min_det, inverted, bad) = inspect_mesh_jacobians(mesh, weights, ctxs, ctx_has_sway);
    }
    if !bad.is_empty() {
        let (m, i, rounds) = project_weight_gradients(mesh, weights, pinned_rigid, ctxs, ctx_has_sway);
        (min_det, inverted) = (m, i);
        passes += rounds;
    }
    (min_det, inverted, passes)
}

/// Scales the difference of one weight group (`rigid` = channels 0..3, else sway 3..6) across an
/// edge down to `limit`. Moving along the difference keeps the rigid channels a convex combination.
/// A pinned endpoint stays; its neighbour takes the whole correction.
fn project_edge(
    weights: &mut [[f64; 6]],
    a: usize,
    b: usize,
    rigid: bool,
    limit: f64,
    pinned: &[bool],
) {
    let range = if rigid { 0..3 } else { 3..6 };
    let dist = range
        .clone()
        .map(|c| (weights[a][c] - weights[b][c]).abs())
        .fold(0.0f64, f64::max);
    if dist <= limit {
        return;
    }
    let (fa, fb) = match (rigid && pinned[a], rigid && pinned[b]) {
        (true, true) => return,
        (true, false) => (0.0, 1.0),
        (false, true) => (1.0, 0.0),
        (false, false) => (0.5, 0.5),
    };
    let k = 1.0 - limit / dist;
    for c in range {
        let d = weights[a][c] - weights[b][c];
        weights[a][c] -= fa * k * d;
        weights[b][c] += fb * k * d;
    }
}

/// Makes the weights of a thin triangle linear along its longest edge, which leaves no gradient across
/// the thin direction. Returns false when the triangle is not a sliver or its middle vertex is pinned.
fn straighten_sliver(mesh: &Mesh, weights: &mut [[f64; 6]], t: &[usize; 3], pinned: &[bool]) -> bool {
    let d = |a: usize, b: usize| {
        let (p, q) = (mesh.vertices[a], mesh.vertices[b]);
        (p.x - q.x).hypot(p.y - q.y)
    };
    let sides = [(t[0], t[1], t[2]), (t[1], t[2], t[0]), (t[2], t[0], t[1])];
    let &(a, b, mid) = sides
        .iter()
        .max_by(|x, y| d(x.0, x.1).total_cmp(&d(y.0, y.1)))
        .expect("three sides");
    let base = d(a, b).max(1e-9);
    let (pa, pb, pm) = (mesh.vertices[a], mesh.vertices[b], mesh.vertices[mid]);
    if tri_signed_area2(pa, pb, pm).abs() / base >= SLIVER_ALTITUDE_PX || pinned[mid] {
        return false;
    }
    let u = (((pm.x - pa.x) * (pb.x - pa.x) + (pm.y - pa.y) * (pb.y - pa.y)) / (base * base))
        .clamp(0.0, 1.0);
    let (wa, wb) = (weights[a], weights[b]);
    for (dst, (&x, &y)) in weights[mid].iter_mut().zip(wa.iter().zip(&wb)) {
        *dst = (1.0 - u) * x + u * y;
    }
    true
}

/// Last barrier stage: bounds the per-edge weight gradient around failing triangles against the
/// local basis displacement and tightens that bound until no triangle is below the threshold.
fn project_weight_gradients(
    mesh: &Mesh,
    weights: &mut [[f64; 6]],
    pinned_rigid: &[bool],
    ctxs: &[SkinFrameContext],
    ctx_has_sway: &[bool],
) -> (f64, usize, usize) {
    let n = mesh.vertices.len();
    let tris = mesh.triangles.as_chunks::<3>().0;
    let mut edges: Vec<(usize, usize)> = tris
        .iter()
        .flat_map(|t| [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])])
        .map(|(a, b)| (a.min(b), a.max(b)))
        .collect();
    edges.sort_unstable();
    edges.dedup();
    let mut adj = vec![Vec::new(); n];
    for &(a, b) in &edges {
        adj[a].push(b);
        adj[b].push(a);
    }
    // Largest basis displacement each weight group can interpolate across, per vertex.
    let mut d_rig = vec![1.0f64; n];
    let mut d_sway = vec![1.0f64; n];
    for ctx in ctxs {
        for (vi, &v) in mesh.vertices.iter().enumerate() {
            let b = ctx.eval_bases(v);
            d_rig[vi] = d_rig[vi]
                .max((b.head - b.torso).length())
                .max((b.head - b.neck).length())
                .max((b.neck - b.torso).length());
            d_sway[vi] = d_sway[vi]
                .max(b.d_front.length())
                .max(b.d_side.length())
                .max(b.d_back.length());
        }
    }
    let len: Vec<f64> = edges
        .iter()
        .map(|&(a, b)| {
            let (p, q) = (mesh.vertices[a], mesh.vertices[b]);
            (p.x - q.x).hypot(p.y - q.y)
        })
        .collect();

    let mut scale = vec![1.0f64; n];
    let mut rounds = 0usize;
    let (mut min_det, mut inverted, mut bad) =
        inspect_mesh_jacobians(mesh, weights, ctxs, ctx_has_sway);
    while !bad.is_empty() && rounds < PROJECTION_MAX_ROUNDS {
        rounds += 1;
        let mut near = vec![false; n];
        let mut front: Vec<usize> = Vec::new();
        for &(ti, _, _) in &bad {
            // Slivers that keep failing (chains of needles) fall through to the gradient limit.
            if !straighten_sliver(mesh, weights, &tris[ti], pinned_rigid) || rounds.is_multiple_of(8) || rounds > 24 {
                front.extend(tris[ti]);
            }
        }
        for &v in &front {
            near[v] = true;
        }
        for _ in 0..PROJECTION_RINGS {
            let mut next = Vec::new();
            for &v in &front {
                for &u in &adj[v] {
                    if !near[u] {
                        near[u] = true;
                        next.push(u);
                    }
                }
            }
            front = next;
        }
        for (s, &hit) in scale.iter_mut().zip(&near) {
            if hit {
                *s *= PROJECTION_DECAY;
            }
        }
        for _ in 0..PROJECTION_SWEEPS {
            for (&(a, b), &l) in edges.iter().zip(&len) {
                let s = scale[a].min(scale[b]);
                if s >= 1.0 {
                    continue;
                }
                let lim = 0.5 * s * l;
                project_edge(weights, a, b, true, lim / d_rig[a].max(d_rig[b]), pinned_rigid);
                project_edge(weights, a, b, false, lim / d_sway[a].max(d_sway[b]), pinned_rigid);
            }
        }
        for w in weights.iter_mut() {
            clamp_and_renormalize(w);
        }
        (min_det, inverted, bad) = inspect_mesh_jacobians(mesh, weights, ctxs, ctx_has_sway);
    }
    if bad.is_empty() {
        return (min_det, inverted, rounds);
    }

    // Islands the projection could not settle go towards one constant rigid weight without sway,
    // which every basis maps without folding. Other islands are left alone.
    let island_of = |v: usize| {
        mesh.vertex_islands
            .as_deref()
            .and_then(|a| a.get(v).copied())
            .unwrap_or(0)
    };
    let failing: BTreeSet<u16> = bad.iter().map(|&(ti, _, _)| island_of(tris[ti][0])).collect();
    let members: Vec<Vec<usize>> = failing
        .iter()
        .map(|&isl| (0..n).filter(|&v| island_of(v) == isl).collect())
        .collect();
    let start = weights.to_vec();
    for t in [0.25, 0.5, 0.75, 1.0] {
        rounds += 1;
        for verts in &members {
            let mut target = [0.0f64; 6];
            if verts.iter().any(|&v| pinned_rigid[v]) {
                target[0] = 1.0;
            } else {
                for &v in verts {
                    for (dst, &w) in target[..3].iter_mut().zip(&start[v]) {
                        *dst += w / verts.len() as f64;
                    }
                }
            }
            for &v in verts {
                for c in 0..6 {
                    weights[v][c] = (1.0 - t) * start[v][c] + t * target[c];
                }
            }
        }
        (min_det, inverted, bad) = inspect_mesh_jacobians(mesh, weights, ctxs, ctx_has_sway);
        if bad.is_empty() {
            break;
        }
    }
    (min_det, inverted, rounds)
}

/// Computes tip sway amplitude retention ratio (`skinned / free`) on free hair tips (`s >= 0.65`)
/// under coherent wind (`Pose { hair: 1.0 }`).
fn measure_tip_retention(
    mesh: &Mesh,
    role: PartRole,
    weights: &[[f64; 6]],
    geo_s: &[f64],
    seam_lam_s: &[f64],
    lm: &Landmarks,
) -> Option<f64> {
    if !is_hair_role(role) || mesh.vertices.is_empty() {
        return None;
    }
    let pose = Pose {
        hair: 1.0,
        ..Pose::default()
    };
    let ctx = SkinFrameContext::new(lm, &pose);
    let mut sum_free = 0.0f64;
    let mut sum_skin = 0.0f64;
    let mut cnt = 0usize;

    let collect_pass = |require_unpinned: bool, sum_free: &mut f64, sum_skin: &mut f64, cnt: &mut usize| {
        for (vi, &v) in mesh.vertices.iter().enumerate() {
            if geo_s[vi] < 0.65 {
                continue;
            }
            if require_unpinned && seam_lam_s[vi] >= 0.5 {
                continue;
            }
            let bases = ctx.eval_bases(v);
            let free_p = match role {
                PartRole::HairFront => bases.head + bases.d_front,
                PartRole::HairSideL | PartRole::HairSideR => bases.head + bases.d_side,
                _ => bases.head + bases.d_back,
            };
            let free_disp = (free_p.x - v.x).hypot(free_p.y - v.y);
            if free_disp < 1.0 {
                continue;
            }
            let wf = [
                weights[vi][0] as f32,
                weights[vi][1] as f32,
                weights[vi][2] as f32,
                weights[vi][3] as f32,
                weights[vi][4] as f32,
                weights[vi][5] as f32,
            ];
            let sk_p = blend_skin_bases(&bases, &wf);
            let sk_disp = (sk_p.x - v.x).hypot(sk_p.y - v.y);
            *sum_free += free_disp;
            *sum_skin += sk_disp;
            *cnt += 1;
        }
    };

    collect_pass(true, &mut sum_free, &mut sum_skin, &mut cnt);
    if cnt == 0 {
        collect_pass(false, &mut sum_free, &mut sum_skin, &mut cnt);
    }
    if cnt == 0 || sum_free < 1.0 {
        None
    } else {
        Some((sum_skin / sum_free).clamp(0.0, 2.0))
    }
}

#[derive(Clone, Copy)]
struct HairSeamCellContact {
    up_p: usize,
    up_isl: usize,
    up_li: usize,
    lo_p: usize,
    lo_isl: usize,
    lo_li: usize,
    r_rig: f64,
    r_sway: f64,
}

#[allow(clippy::too_many_arguments)]
fn prior_for_cell(
    pt: Point,
    id: &str,
    role: PartRole,
    lm: &Landmarks,
    hf: &HeadFrame,
    hh: f64,
    torso_top_y: f64,
    geo: Option<&IslandGeodesic>,
    under_torso: bool,
    head_lock: bool,
    touches_lower: bool,
) -> ([f64; 6], f64, f64) {
    let s = geo.map_or(0.0, |g| g.s_at(pt.x, pt.y) as f64);
    let s_root = smoothstep01(0.0, 0.25, s);
    let (_, pv) = hf.to_local(DVec2::new(pt.x, pt.y));

    let w = match role {
        PartRole::Face | PartRole::Eye | PartRole::Brow | PartRole::Mouth => [1.0, 0.0, 0.0, 0.0, 0.0, 0.0],
        PartRole::Hat => {
            let hat_sway = 0.18 * smoothstep01(lm.crown.y + 0.45 * hh, lm.chin.y + 0.2 * hh, pt.y);
            [1.0, 0.0, 0.0, hat_sway, 0.0, 0.0]
        }
        PartRole::Accessory => {
            let acc_sway = if id.contains("hairpin") || id.contains("ribbon") {
                0.45 * s_root
            } else {
                0.0
            };
            [1.0, 0.0, 0.0, acc_sway, 0.0, 0.0]
        }
        PartRole::Neck => {
            let nw = neck_weights_at(hf, hh, pv);
            [nw[0], nw[1], nw[2], 0.0, 0.0, 0.0]
        }
        PartRole::Body | PartRole::Clothes | PartRole::Hands => [0.0, 0.0, 1.0, 0.0, 0.0, 0.0],
        PartRole::HairFront | PartRole::HairSideL | PartRole::HairSideR | PartRole::HairBack => {
            let ch = hair_sway_channel(role).unwrap_or(0);
            let [mut wh, mut wn, mut wt] = if head_lock || !touches_lower {
                [1.0, 0.0, 0.0]
            } else {
                let wt0 = hair_torso_prior_at(hf, lm, pt, torso_top_y);
                let mut h = 1.0 - wt0;
                let mut n = 0.0;
                let mut t = wt0;
                if role == PartRole::HairBack
                    && !under_torso
                    && pv >= hf.chin_v
                    && pv <= hf.chin_v + hh * NECK_SPAN_HH
                {
                    let abs_dx = (pt.x - hf.origin.x).abs();
                    let share =
                        0.35 * (1.0 - smoothstep01(0.25 * hf.eye_dist, 0.45 * hf.eye_dist, abs_dx));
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
            };
            let sr = (wh + wn + wt).max(1e-9);
            wh /= sr;
            wn /= sr;
            wt /= sr;
            let mut res = [wh, wn, wt, 0.0, 0.0, 0.0];
            res[3 + ch] = s_root;
            res
        }
        PartRole::Other => {
            let y1 = (torso_top_y + 0.15 * hh).max(lm.chin.y + 0.45 * hh);
            let wt = if pt.y <= lm.mouth.y {
                0.0
            } else {
                smoothstep01(lm.mouth.y, y1, pt.y)
            };
            [1.0 - wt, 0.0, wt, 0.0, 0.0, 0.0]
        }
    };
    (w, s, s_root)
}

/// Island-split ArtMeshes of every part with solved skin weights: the rig the app renders.
/// `ids` / masks are bottom-to-top in composite order and `lm` already carries its derived frames.
///
/// `auto_glue` is off for single-image separation: its hidden areas are sized for `core::deform`,
/// so those parts keep the plain meshes without weights and every evaluator falls back to it.
pub fn build_rig_meshes(
    ids: &[String],
    visible: &[Vec<u8>],
    effective: &[Vec<u8>],
    lm: &Landmarks,
    w: usize,
    h: usize,
    auto_glue: bool,
) -> Vec<Mesh> {
    if !auto_glue {
        return ids
            .iter()
            .zip(effective)
            .map(|(id, mask)| art_mesh_for_part(mask, w, h, 14, id, lm))
            .collect();
    }
    let roles: Vec<PartRole> = ids.iter().map(|id| infer_part_role(id, None)).collect();
    let mut graph = extract_seam_graph(ids, &roles, visible, w, h);
    annotate_seam_couplings(&mut graph, lm);
    let islands = extract_part_islands(ids, effective, w, h);
    let mut meshes: Vec<Mesh> = ids
        .iter()
        .zip(effective)
        .zip(&islands)
        .map(|((id, mask), isl)| art_mesh_for_part_islands(mask, w, h, 14, id, lm, Some(isl)))
        .collect();
    solve_rig_skinning(ids, effective, &islands, &graph, &mut meshes, lm, w, h);
    meshes
}

/// Solves 6-channel Auto-Glue skin weights for all non-facial ArtMeshes in-place.
#[allow(clippy::too_many_arguments)]
pub fn solve_rig_skinning(
    ids: &[String],
    effective_masks: &[Vec<u8>],
    part_islands: &[PartIslands],
    seam_graph: &SeamGraph,
    meshes: &mut [Mesh],
    lm: &Landmarks,
    w: usize,
    h: usize,
) -> SkinningReport {
    let t0 = Instant::now();
    let total_islands: usize = part_islands.iter().map(|pi| pi.islands.len()).sum();
    let total_vertices: usize = meshes.iter().map(|m| m.vertices.len()).sum();
    let total_triangles: usize = meshes.iter().map(|m| m.triangles.len() / 3).sum();

    if !auto_glue_enabled() || w == 0 || h == 0 {
        for m in meshes.iter_mut() {
            m.skin_weights = None;
        }
        return SkinningReport {
            enabled: auto_glue_enabled(),
            parts_solved: 0,
            total_islands,
            total_vertices,
            total_triangles,
            min_det_j: 1.0,
            inverted_triangles: 0,
            min_tip_amplitude_retention: None,
            elapsed_ms: t0.elapsed().as_millis(),
            parts: Vec::new(),
        };
    }

    let s_step = w.max(h).div_ceil(256).max(1);
    let sgw = w.div_ceil(s_step);
    let sgh = h.div_ceil(s_step);
    let n_grid = sgw * sgh;

    let hf = HeadFrame::from_landmarks(lm, w, h);
    let hh = hf.hh.max(1.0);
    let roles: Vec<PartRole> = ids.iter().map(|id| infer_part_role(id, None)).collect();
    let (_, eye_l_v) = hf.to_local(DVec2::new(lm.eye_l.x, lm.eye_l.y));
    let (_, eye_r_v) = hf.to_local(DVec2::new(lm.eye_r.x, lm.eye_r.y));
    let eye_mid_v = 0.5 * (eye_l_v + eye_r_v);
    let (_, mouth_v) = hf.to_local(DVec2::new(lm.mouth.x, lm.mouth.y));
    let eye_core_v_limit = eye_mid_v + 0.40 * (mouth_v - eye_mid_v);
    let hair_back_lock_v = eye_mid_v - 0.15 * hh;
    let is_eye_core = |role: PartRole, pu: f64, pv: f64, on_face: bool| -> bool {
        if !is_upper_occluding_hair(role) {
            return false;
        }
        match role {
            PartRole::HairFront => {
                (pv <= eye_core_v_limit && pu.abs() <= 0.88 * hf.eye_dist)
                    || (pv <= mouth_v && on_face)
            }
            PartRole::HairSideL | PartRole::HairSideR => {
                let inner_v = eye_mid_v + 0.32 * (mouth_v - eye_mid_v);
                let outer_v = eye_mid_v + 0.18 * (mouth_v - eye_mid_v);
                (pv <= inner_v && pu.abs() <= 0.86 * hf.eye_dist)
                    || (pv <= outer_v && pu.abs() <= 0.92 * hf.eye_dist)
            }
            _ => false,
        }
    };

    // 1. Precompute barrier pose contexts, cell D_max fields, and directional Lipschitz limits.
    let barrier_poses = barrier_extreme_poses();
    let ctx_has_sway: Vec<bool> = barrier_poses
        .iter()
        .map(|p| p.hair.abs() > 1e-6 || p.hair_side.abs() > 1e-6 || p.hair_back.abs() > 1e-6)
        .collect();
    let barrier_ctxs: Vec<SkinFrameContext> = barrier_poses
        .iter()
        .map(|p| SkinFrameContext::new(lm, p))
        .collect();
    let mut d_max_ht_x = vec![0.0f64; n_grid];
    let mut d_max_ht_y = vec![0.0f64; n_grid];
    let mut d_max_sway = vec![0.0f64; n_grid];
    for ctx in &barrier_ctxs {
        for gy in 0..sgh {
            let cy = (gy as f64 + 0.5) * s_step as f64;
            let row = gy * sgw;
            for gx in 0..sgw {
                let pt = Point {
                    x: (gx as f64 + 0.5) * s_step as f64,
                    y: cy,
                };
                let b = ctx.eval_bases(pt);
                let gi = row + gx;
                d_max_ht_x[gi] = d_max_ht_x[gi]
                    .max((b.head.x - b.torso.x).abs())
                    .max((b.head.x - b.neck.x).abs())
                    .max((b.neck.x - b.torso.x).abs());
                d_max_ht_y[gi] = d_max_ht_y[gi]
                    .max((b.head.y - b.torso.y).abs())
                    .max((b.head.y - b.neck.y).abs())
                    .max((b.neck.y - b.torso.y).abs());
                d_max_sway[gi] = d_max_sway[gi]
                    .max(b.d_front.length())
                    .max(b.d_side.length())
                    .max(b.d_back.length());
            }
        }
    }
    const ANISO_RATIO: f64 = 1.48;
    let l_step_rig_x: Vec<f64> = (0..n_grid)
        .map(|i| {
            let dx = d_max_ht_x[i].max(d_max_ht_y[i] / ANISO_RATIO).max(1.0);
            (0.56 * s_step as f64 / dx).clamp(1e-4, 0.082)
        })
        .collect();
    let l_step_rig_y: Vec<f64> = (0..n_grid)
        .map(|i| {
            let dy = d_max_ht_y[i].max(d_max_ht_x[i] / ANISO_RATIO).max(1.0);
            (0.56 * s_step as f64 / dy).clamp(1e-4, 0.082)
        })
        .collect();
    let l_step_sway: Vec<f64> = d_max_sway
        .iter()
        .map(|&d| (0.42 * s_step as f64 / d.max(1.0)).clamp(1e-4, 0.060))
        .collect();

    // 2. Build torso_active_grid and face_active_grid at solver grid resolution, filtering tiny specks.
    let mut torso_active_grid = vec![false; n_grid];
    let mut face_active_grid = vec![false; n_grid];
    let mut torso_top_y = lm.chin.y + 0.45 * hh;
    let mut torso_area_px = 0usize;
    let mut neck_area_px = 0usize;
    let mut found_torso_island = false;

    let stamp_island_on_grid = |pi: &PartIslands, isl_id: u16, out: &mut [bool]| {
        let Some(isl) = pi.islands.get(isl_id as usize) else {
            return;
        };
        let p_step = pi.step.max(1);
        if pi.gw == 0 || pi.gh == 0 {
            return;
        }
        let py0 = isl.bbox_px[1] / p_step;
        let py1 = (isl.bbox_px[3] / p_step).min(pi.gh - 1);
        let px0 = isl.bbox_px[0] / p_step;
        let px1 = (isl.bbox_px[2] / p_step).min(pi.gw - 1);
        let mut any = false;
        for py in py0..=py1 {
            let gy = ((py * p_step) / s_step).min(sgh - 1);
            for px in px0..=px1 {
                if pi.grid_labels[py * pi.gw + px] == isl_id + 1 {
                    let gx = ((px * p_step) / s_step).min(sgw - 1);
                    out[gy * sgw + gx] = true;
                    any = true;
                }
            }
        }
        if !any {
            let gx = ((isl.centroid.x.floor() as isize).clamp(0, w as isize - 1) as usize / s_step)
                .min(sgw - 1);
            let gy = ((isl.centroid.y.floor() as isize).clamp(0, h as isize - 1) as usize / s_step)
                .min(sgh - 1);
            out[gy * sgw + gx] = true;
        }
    };

    for (p, pi) in part_islands.iter().enumerate() {
        let area: usize = pi.islands.iter().map(|isl| isl.pixel_count).sum();
        if is_torso_role(roles[p]) {
            torso_area_px += area;
            for isl in &pi.islands {
                if isl.pixel_count >= 16 && (isl.bbox_px[3] as f64) >= lm.mouth.y {
                    found_torso_island = true;
                    torso_top_y = torso_top_y.min((isl.bbox_px[1] as f64).max(lm.mouth.y));
                    stamp_island_on_grid(pi, isl.island_id, &mut torso_active_grid);
                }
            }
        } else if roles[p] == PartRole::Neck {
            neck_area_px += area;
        } else if roles[p] == PartRole::Face {
            for isl in &pi.islands {
                stamp_island_on_grid(pi, isl.island_id, &mut face_active_grid);
            }
        }
    }
    if !found_torso_island {
        for (p, pi) in part_islands.iter().enumerate() {
            if is_torso_role(roles[p]) {
                for isl in &pi.islands {
                    torso_top_y = torso_top_y.min((isl.bbox_px[1] as f64).max(lm.mouth.y));
                    stamp_island_on_grid(pi, isl.island_id, &mut torso_active_grid);
                }
            }
        }
    }
    // Dilate face_active_grid by 1 solver cell (4-connected) so HairFront vertices along
    // jawline / cheek seams match B2 face-column coverage cleanly.
    let mut face_dilated_grid = face_active_grid.clone();
    for gy in 0..sgh {
        let row = gy * sgw;
        for gx in 0..sgw {
            if !face_active_grid[row + gx] {
                continue;
            }
            if gx > 0 {
                face_dilated_grid[row + gx - 1] = true;
            }
            if gx + 1 < sgw {
                face_dilated_grid[row + gx + 1] = true;
            }
            if gy > 0 {
                face_dilated_grid[row - sgw + gx] = true;
            }
            if gy + 1 < sgh {
                face_dilated_grid[row + sgw + gx] = true;
            }
        }
    }

    let beta_torso = if neck_area_px + torso_area_px > 0 {
        (neck_area_px as f64 / (neck_area_px + torso_area_px) as f64).clamp(0.15, 0.35)
    } else {
        0.25
    };
    let beta_neck = 1.0 - beta_torso;

    // Geodesic coordinates for hair / hat / ribbon / hairpin parts.
    let face_pi_idx = ids
        .iter()
        .position(|id| id == "face")
        .or_else(|| roles.iter().position(|&r| r == PartRole::Face));
    let face_active = face_pi_idx.map(|idx| part_islands[idx].active_grid());
    let geodesics: Vec<Option<IslandGeodesic>> = ids
        .iter()
        .enumerate()
        .map(|(p, id)| {
            if uses_hair_geodesic(id) {
                Some(compute_hair_geodesic(
                    &part_islands[p],
                    face_active.as_deref(),
                    lm,
                ))
            } else {
                None
            }
        })
        .collect();

    // 3. Build compact per-island 2D solver grids.
    let mut part_grids: Vec<Vec<IslandGrid>> = Vec::with_capacity(ids.len());
    for p in 0..ids.len() {
        if is_local_facial_part(&ids[p]) || meshes[p].vertices.is_empty() {
            part_grids.push(Vec::new());
            continue;
        }
        let pi = &part_islands[p];
        let mut grids_p = Vec::with_capacity(pi.islands.len().max(1));
        if pi.islands.is_empty() {
            let mut act = vec![true; 1];
            act[0] = true;
            grids_p.push(IslandGrid::new(0, 0, 1, 1, act));
        } else {
            let p_step = pi.step.max(1);
            for isl in &pi.islands {
                let gx0 = (isl.bbox_px[0] / s_step).saturating_sub(4);
                let gy0 = (isl.bbox_px[1] / s_step).saturating_sub(4);
                let gx1 = (isl.bbox_px[2] / s_step + 4).min(sgw - 1);
                let gy1 = (isl.bbox_px[3] / s_step + 4).min(sgh - 1);
                let gw = gx1 - gx0 + 1;
                let gh = gy1 - gy0 + 1;
                let mut act = vec![false; gw * gh];
                let mut any = false;
                if pi.gw > 0 && pi.gh > 0 {
                    let py0 = isl.bbox_px[1] / p_step;
                    let py1 = (isl.bbox_px[3] / p_step).min(pi.gh - 1);
                    let px0 = isl.bbox_px[0] / p_step;
                    let px1 = (isl.bbox_px[2] / p_step).min(pi.gw - 1);
                    for py in py0..=py1 {
                        let gy = ((py * p_step) / s_step).clamp(gy0, gy1);
                        for px in px0..=px1 {
                            if pi.grid_labels[py * pi.gw + px] == isl.island_id + 1 {
                                let gx = ((px * p_step) / s_step).clamp(gx0, gx1);
                                act[(gy - gy0) * gw + (gx - gx0)] = true;
                                any = true;
                            }
                        }
                    }
                }
                if !any {
                    let gx = ((isl.centroid.x.floor() as isize).clamp(0, w as isize - 1) as usize
                        / s_step)
                        .clamp(gx0, gx1);
                    let gy = ((isl.centroid.y.floor() as isize).clamp(0, h as isize - 1) as usize
                        / s_step)
                        .clamp(gy0, gy1);
                    act[(gy - gy0) * gw + (gx - gx0)] = true;
                }
                let mut g = IslandGrid::new(gx0, gy0, gw, gh, act);
                // Initialize eye/brow rigid pins and initial locked weights for hair roles.
                if is_hair_role(roles[p]) {
                    for ly in 0..gh {
                        let gy = gy0 + ly;
                        let cy = (gy as f64 + 0.5) * s_step as f64;
                        for lx in 0..gw {
                            let li = ly * gw + lx;
                            if !g.active[li] {
                                continue;
                            }
                            let gx = gx0 + lx;
                            let cx = (gx as f64 + 0.5) * s_step as f64;
                            let (pu, pv) = hf.to_local(DVec2::new(cx, cy));
                            let on_face = face_dilated_grid[gy * sgw + gx];
                            let eye_core = is_eye_core(roles[p], pu, pv, on_face);
                            let outer_t =
                                smoothstep01(0.75 * hf.eye_dist, 1.05 * hf.eye_dist, pu.abs());
                            let v_lock_floor = mouth_v + (eye_mid_v - mouth_v) * outer_t;
                            let head_lock = match roles[p] {
                                PartRole::HairFront => {
                                    eye_core
                                        || pv <= v_lock_floor
                                        || (pv <= hf.chin_v + 0.05 * hh && on_face)
                                }
                                PartRole::HairSideL | PartRole::HairSideR => {
                                    eye_core || pv <= eye_mid_v - 0.15 * hh
                                }
                                PartRole::HairBack => pv <= hair_back_lock_v,
                                _ => false,
                            };
                            g.pinned_rigid[li] = eye_core;
                            if head_lock {
                                g.w[li][0] = 1.0;
                                g.w[li][1] = 0.0;
                                g.w[li][2] = 0.0;
                            }
                        }
                    }
                }
                grids_p.push(g);
            }
        }
        part_grids.push(grids_p);
    }

    let is_head_lock_at = |role: PartRole, gx: usize, gy: usize| -> bool {
        if !is_hair_role(role) {
            return false;
        }
        let cx = (gx as f64 + 0.5) * s_step as f64;
        let cy = (gy as f64 + 0.5) * s_step as f64;
        let (pu, pv) = hf.to_local(DVec2::new(cx, cy));
        let on_face = face_dilated_grid[gy * sgw + gx];
        let eye_core = is_eye_core(role, pu, pv, on_face);
        let outer_t = smoothstep01(0.75 * hf.eye_dist, 1.05 * hf.eye_dist, pu.abs());
        let v_lock_floor = mouth_v + (eye_mid_v - mouth_v) * outer_t;
        match role {
            PartRole::HairFront => {
                eye_core || pv <= v_lock_floor || (pv <= hf.chin_v + 0.05 * hh && on_face)
            }
            PartRole::HairSideL | PartRole::HairSideR => eye_core || pv <= eye_mid_v - 0.15 * hh,
            PartRole::HairBack => pv <= hair_back_lock_v,
            _ => false,
        }
    };

    // 4. Underlap budget U(b) and deduplicated 2D solver-grid seam spring accumulation.
    let budget = measure_seam_underlap_budget(seam_graph, effective_masks, lm, w, h);
    let mut hair_contacts: Vec<HairSeamCellContact> = Vec::new();

    for entry in &budget.entries {
        let (up, lo) = (entry.upper, entry.lower);
        if is_local_facial_part(&ids[up]) || is_local_facial_part(&ids[lo]) {
            continue;
        }
        if part_grids[up].is_empty() || part_grids[lo].is_empty() {
            continue;
        }
        let (up_role, lo_role) = (entry.upper_role, entry.lower_role);

        // Deduplicate hits per (side, island, local_cell) within this seam: keeps max (wt, r_rig, r_sway).
        type SeamCellMap = BTreeMap<(usize, usize), (usize, usize, f64, f64, f64)>;
        let mut up_cells: SeamCellMap = BTreeMap::new();
        let mut lo_cells: SeamCellMap = BTreeMap::new();
        let mut hh_pairs: BTreeMap<(usize, usize, usize, usize), HairSeamCellContact> =
            BTreeMap::new();

        let record_hits = |map: &mut SeamCellMap,
                           grids: &[IslandGrid],
                           isl_guess: Option<u16>,
                           gx: usize,
                           gy: usize,
                           r_rig: f64,
                           r_sway: f64|
         -> Option<(usize, usize)> {
            let mut chosen_isl = isl_guess
                .map(|id| id as usize)
                .filter(|&id| id < grids.len());
            if let Some(ii) = chosen_isl {
                if grids[ii].nearest_active_local(gx, gy, 1).is_none() {
                    chosen_isl = (0..grids.len())
                        .find(|&k| grids[k].nearest_active_local(gx, gy, 1).is_some())
                        .or(Some(ii));
                }
            } else {
                chosen_isl =
                    (0..grids.len()).find(|&k| grids[k].nearest_active_local(gx, gy, 1).is_some());
            }
            let ii = chosen_isl?;
            let g = &grids[ii];
            let offsets: [(isize, isize, f64); 5] = [
                (0, 0, 1.0),
                (-1, 0, 0.5),
                (1, 0, 0.5),
                (0, -1, 0.5),
                (0, 1, 0.5),
            ];
            let mut center_li = None;
            for (dx, dy, wt) in offsets {
                let nx = gx as isize + dx;
                let ny = gy as isize + dy;
                if nx < 0 || ny < 0 || nx >= sgw as isize || ny >= sgh as isize {
                    continue;
                }
                let (ux, uy) = (nx as usize, ny as usize);
                if let Some(li) = g.active_at_global(ux, uy) {
                    if dx == 0 && dy == 0 {
                        center_li = Some(li);
                    }
                    let e = map.entry((ii, li)).or_insert((ux, uy, 0.0, 0.0, 0.0));
                    e.2 = e.2.max(wt);
                    e.3 = e.3.max(r_rig);
                    e.4 = e.4.max(r_sway);
                }
            }
            if center_li.is_none() {
                if let Some(li) = g.nearest_active_local(gx, gy, 1) {
                    let ly = li / g.gw;
                    let lx = li % g.gw;
                    let ux = g.x0 + lx;
                    let uy = g.y0 + ly;
                    center_li = Some(li);
                    let e = map.entry((ii, li)).or_insert((ux, uy, 0.0, 0.0, 0.0));
                    e.2 = e.2.max(1.0);
                    e.3 = e.3.max(r_rig);
                    e.4 = e.4.max(r_sway);
                }
            }
            center_li.map(|li| (ii, li))
        };

        for s in &entry.samples {
            let gx = ((s.point.x / s_step as f64).floor() as isize).clamp(0, sgw as isize - 1)
                as usize;
            let gy = ((s.point.y / s_step as f64).floor() as isize).clamp(0, sgh as isize - 1)
                as usize;
            let up_isl = part_islands[up].island_at(s.point.x, s.point.y);
            let lo_isl = part_islands[lo].island_at(s.point.x, s.point.y);
            let c_up = record_hits(
                &mut up_cells,
                &part_grids[up],
                up_isl,
                gx,
                gy,
                s.coupling_ratio,
                s.sway_coupling_ratio,
            );
            let c_lo = record_hits(
                &mut lo_cells,
                &part_grids[lo],
                lo_isl,
                gx,
                gy,
                s.coupling_ratio,
                s.sway_coupling_ratio,
            );
            if is_hair_role(up_role) && is_hair_role(lo_role) {
                if let (Some(cu), Some(cl)) = (hair_sway_channel(up_role), hair_sway_channel(lo_role)) {
                    if cu != cl {
                        if let (Some((u_i, u_l)), Some((l_i, l_l))) = (c_up, c_lo) {
                            let e = hh_pairs
                                .entry((u_i, u_l, l_i, l_l))
                                .or_insert(HairSeamCellContact {
                                    up_p: up,
                                    up_isl: u_i,
                                    up_li: u_l,
                                    lo_p: lo,
                                    lo_isl: l_i,
                                    lo_li: l_l,
                                    r_rig: 0.0,
                                    r_sway: 0.0,
                                });
                            e.r_rig = e.r_rig.max(s.coupling_ratio);
                            e.r_sway = e.r_sway.max(s.sway_coupling_ratio);
                        }
                    }
                }
            }
        }

        match (up_role, lo_role) {
            // Face <-> Neck
            (PartRole::Face, PartRole::Neck) | (PartRole::Neck, PartRole::Face) => {
                let (neck_idx, cells) = if lo_role == PartRole::Neck {
                    (lo, &lo_cells)
                } else {
                    (up, &up_cells)
                };
                for (&(ii, li), &(_, _, wt, r_rig, _)) in cells {
                    let lam = 6.0 * r_rig.max(0.6) * wt;
                    part_grids[neck_idx][ii].add_rigid(li, lam, [1.0, 0.0, 0.0]);
                    part_grids[neck_idx][ii].seam_anchors += 1;
                }
            }
            // Face <-> Hair (bangs & temples stay locked to head; lower back hair along jaw uses r_rig)
            (PartRole::Face, r) | (r, PartRole::Face) if is_hair_role(r) => {
                let (hair_idx, hair_role, cells) = if is_hair_role(up_role) {
                    (up, up_role, &up_cells)
                } else {
                    (lo, lo_role, &lo_cells)
                };
                for (&(ii, li), &(gx, gy, wt, r_rig, r_sway)) in cells {
                    let cx = (gx as f64 + 0.5) * s_step as f64;
                    let cy = (gy as f64 + 0.5) * s_step as f64;
                    let (_, pv) = hf.to_local(DVec2::new(cx, cy));
                    let (rig_k, eff_r) = match hair_role {
                        PartRole::HairFront => {
                            if pv <= mouth_v {
                                (16.0, r_rig.max(0.7))
                            } else {
                                (12.0, r_rig)
                            }
                        }
                        PartRole::HairSideL | PartRole::HairSideR => {
                            if pv <= eye_mid_v {
                                (14.0, r_rig.max(0.6))
                            } else {
                                let fade = 1.0 - smoothstep01(eye_mid_v, mouth_v, pv);
                                (8.0 * fade, r_rig)
                            }
                        }
                        PartRole::HairBack => {
                            if pv <= eye_mid_v + 0.55 * (mouth_v - eye_mid_v) {
                                (14.0, r_rig.max(0.55))
                            } else {
                                (12.0, r_rig)
                            }
                        }
                        _ => (12.0, r_rig),
                    };
                    part_grids[hair_idx][ii].add_rigid(
                        li,
                        rig_k * eff_r * wt,
                        [1.0, 0.0, 0.0],
                    );
                    part_grids[hair_idx][ii].add_sway(
                        li,
                        5.0 * r_sway * wt,
                        [0.0, 0.0, 0.0],
                        true,
                    );
                    part_grids[hair_idx][ii].seam_anchors += 1;
                }
            }
            // Torso <-> Neck (bilateral collar sharing weighted inversely by mass)
            (u, l)
                if (is_torso_role(u) && l == PartRole::Neck)
                    || (u == PartRole::Neck && is_torso_role(l)) =>
            {
                let (torso_idx, torso_cells, neck_idx, neck_cells) = if is_torso_role(u) {
                    (up, &up_cells, lo, &lo_cells)
                } else {
                    (lo, &lo_cells, up, &up_cells)
                };
                for (&(ii, li), &(gx, gy, wt, r_rig, _)) in neck_cells {
                    if r_rig <= 0.02 {
                        continue;
                    }
                    let cy = (gy as f64 + 0.5) * s_step as f64;
                    let cx = (gx as f64 + 0.5) * s_step as f64;
                    let (_, pv) = hf.to_local(DVec2::new(cx, cy));
                    let np = neck_weights_at(&hf, hh, pv);
                    let meet = [
                        beta_torso * np[0],
                        beta_torso * np[1],
                        beta_neck + beta_torso * np[2],
                    ];
                    part_grids[neck_idx][ii].add_rigid(li, 5.0 * r_rig * wt, meet);
                    part_grids[neck_idx][ii].seam_anchors += 1;
                    part_grids[neck_idx][ii].has_lower_seam = true;
                }
                for (&(ii, li), &(gx, gy, wt, r_rig, _)) in torso_cells {
                    if r_rig <= 0.02 {
                        continue;
                    }
                    let cx = (gx as f64 + 0.5) * s_step as f64;
                    let cy = (gy as f64 + 0.5) * s_step as f64;
                    let (pu, pv) = hf.to_local(DVec2::new(cx, cy));
                    if pv <= hf.chin_v + 0.50 * hh && pu.abs() <= 0.65 * hf.eye_dist {
                        let np = neck_weights_at(&hf, hh, pv);
                        let meet = [
                            beta_torso * np[0],
                            beta_torso * np[1],
                            beta_neck + beta_torso * np[2],
                        ];
                        part_grids[torso_idx][ii].add_rigid(li, 2.0 * r_rig * wt, meet);
                        part_grids[torso_idx][ii].seam_anchors += 1;
                    }
                }
            }
            // Torso <-> Hair
            (u, l)
                if (is_torso_role(u) && is_hair_role(l))
                    || (is_hair_role(u) && is_torso_role(l)) =>
            {
                let hair_is_upper = is_hair_role(u);
                let (hair_idx, hair_role, hair_cells) = if hair_is_upper {
                    (up, u, &up_cells)
                } else {
                    (lo, l, &lo_cells)
                };
                // Track best 2-cell ring sway stamp on occluded under_torso lower hair_back cells.
                let mut ring_sway_cells: BTreeMap<(usize, usize), (usize, usize, f64, f64)> =
                    BTreeMap::new();
                for (&(ii, li), &(gx, gy, wt, r_rig, r_sway)) in hair_cells {
                    if is_head_lock_at(hair_role, gx, gy) {
                        continue;
                    }
                    if r_rig > 0.02 {
                        part_grids[hair_idx][ii].add_rigid(
                            li,
                            24.0 * r_rig.max(0.65) * wt,
                            [0.0, 0.0, 1.0],
                        );
                        part_grids[hair_idx][ii].seam_anchors += 1;
                        part_grids[hair_idx][ii].has_lower_seam = true;
                    }
                    if r_sway > 0.05 {
                        if hair_is_upper {
                            let cx = (gx as f64 + 0.5) * s_step as f64;
                            let cy = (gy as f64 + 0.5) * s_step as f64;
                            let s_val = geodesics[hair_idx]
                                .as_ref()
                                .map_or(0.0, |g| g.s_at(cx, cy) as f64);
                            let taper = 1.0 - 0.80 * smoothstep01(0.40, 0.75, s_val);
                            part_grids[hair_idx][ii].add_sway(
                                li,
                                2.4 * r_sway * taper * wt,
                                [0.0, 0.0, 0.0],
                                true,
                            );
                        } else {
                            let eff_sway = r_sway.max(0.35);
                            part_grids[hair_idx][ii].add_sway(
                                li,
                                22.0 * eff_sway * wt,
                                [0.0, 0.0, 0.0],
                                true,
                            );
                            let g = &part_grids[hair_idx][ii];
                            for dy in -2..=2isize {
                                for dx in -2..=2isize {
                                    let d2 = dx * dx + dy * dy;
                                    if d2 == 0 || d2 > 4 {
                                        continue;
                                    }
                                    let nx = gx as isize + dx;
                                    let ny = gy as isize + dy;
                                    if nx < 0 || ny < 0 || nx >= sgw as isize || ny >= sgh as isize
                                    {
                                        continue;
                                    }
                                    let (ux, uy) = (nx as usize, ny as usize);
                                    if d2 > 1 && !torso_active_grid[uy * sgw + ux] {
                                        continue;
                                    }
                                    if let Some(nli) = g.active_at_global(ux, uy) {
                                        if !is_head_lock_at(hair_role, ux, uy) {
                                            let ring_wt = match d2 {
                                                1 => 0.75,
                                                2 => 0.55,
                                                _ => 0.40,
                                            };
                                            let e = ring_sway_cells
                                                .entry((ii, nli))
                                                .or_insert((ux, uy, 0.0, 0.0));
                                            e.2 = e.2.max(ring_wt);
                                            e.3 = e.3.max(eff_sway);
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                for ((ii, nli), (_, _, ring_wt, eff_sway)) in ring_sway_cells {
                    part_grids[hair_idx][ii].add_sway(
                        nli,
                        22.0 * eff_sway * ring_wt,
                        [0.0, 0.0, 0.0],
                        true,
                    );
                }
            }
            // Neck <-> Hair
            (u, l)
                if (u == PartRole::Neck && is_hair_role(l))
                    || (is_hair_role(u) && l == PartRole::Neck) =>
            {
                let (hair_idx, hair_role, hair_cells) = if is_hair_role(u) {
                    (up, u, &up_cells)
                } else {
                    (lo, l, &lo_cells)
                };
                for (&(ii, li), &(gx, gy, wt, r_rig, r_sway)) in hair_cells {
                    if is_head_lock_at(hair_role, gx, gy) {
                        continue;
                    }
                    if r_rig > 0.02 {
                        let cx = (gx as f64 + 0.5) * s_step as f64;
                        let cy = (gy as f64 + 0.5) * s_step as f64;
                        let pt = Point { x: cx, y: cy };
                        let (_, pv) = hf.to_local(DVec2::new(cx, cy));
                        let np = neck_weights_at(&hf, hh, pv);
                        let wt_torso = hair_torso_prior_at(&hf, lm, pt, torso_top_y);
                        let atten = 1.0 - 0.80 * smoothstep01(0.40, 0.90, wt_torso);
                        part_grids[hair_idx][ii].add_rigid(li, 4.5 * r_rig * wt * atten, np);
                        part_grids[hair_idx][ii].seam_anchors += 1;
                        part_grids[hair_idx][ii].has_lower_seam = true;
                    }
                    if r_sway > 0.05 {
                        part_grids[hair_idx][ii].add_sway(
                            li,
                            3.0 * r_sway * wt,
                            [0.0, 0.0, 0.0],
                            true,
                        );
                    }
                }
            }
            // Hair <-> Hair seams (Pass 1 bilateral sway sharing + store contacts for Pass 2)
            (u, l) if is_hair_role(u) && is_hair_role(l) => {
                if let (Some(cu), Some(cl)) = (hair_sway_channel(u), hair_sway_channel(l)) {
                    if cu != cl {
                        let involves_front = u == PartRole::HairFront || l == PartRole::HairFront;
                        let k_sway = if involves_front { 3.0 } else { 4.5 };
                        for (&(ii, li), &(gx, gy, wt, _, r_sway)) in &up_cells {
                            if r_sway > 0.05 {
                                let cx = (gx as f64 + 0.5) * s_step as f64;
                                let cy = (gy as f64 + 0.5) * s_step as f64;
                                let s = geodesics[up]
                                    .as_ref()
                                    .map_or(0.0, |g| g.s_at(cx, cy) as f64);
                                let s_root = smoothstep01(0.0, 0.25, s);
                                let s_taper = if involves_front {
                                    1.0 - 0.50 * smoothstep01(0.55, 0.85, s)
                                } else {
                                    1.0
                                };
                                let mut tgt = [0.0; 3];
                                tgt[cu] = 0.5 * s_root;
                                tgt[cl] = 0.5 * s_root;
                                part_grids[up][ii].add_sway(
                                    li,
                                    k_sway * r_sway * s_taper * wt,
                                    tgt,
                                    true,
                                );
                                part_grids[up][ii].seam_anchors += 1;
                            }
                        }
                        for (&(ii, li), &(gx, gy, wt, _, r_sway)) in &lo_cells {
                            if r_sway > 0.05 {
                                let cx = (gx as f64 + 0.5) * s_step as f64;
                                let cy = (gy as f64 + 0.5) * s_step as f64;
                                let s = geodesics[lo]
                                    .as_ref()
                                    .map_or(0.0, |g| g.s_at(cx, cy) as f64);
                                let s_root = smoothstep01(0.0, 0.25, s);
                                let s_taper = if involves_front {
                                    1.0 - 0.50 * smoothstep01(0.55, 0.85, s)
                                } else {
                                    1.0
                                };
                                let mut tgt = [0.0; 3];
                                tgt[cl] = 0.5 * s_root;
                                tgt[cu] = 0.5 * s_root;
                                part_grids[lo][ii].add_sway(
                                    li,
                                    k_sway * r_sway * s_taper * wt,
                                    tgt,
                                    true,
                                );
                                part_grids[lo][ii].seam_anchors += 1;
                            }
                        }
                        for c in hh_pairs.into_values() {
                            if c.r_rig > 0.02 || c.r_sway > 0.05 {
                                hair_contacts.push(c);
                            }
                        }
                    }
                }
            }
            _ => {}
        }
    }

    // 5. Interior priors, head locks, scalp anchors, and tip freedom springs on every IslandGrid cell.
    for p in 0..ids.len() {
        if is_local_facial_part(&ids[p]) || meshes[p].vertices.is_empty() {
            continue;
        }
        let role = roles[p];
        let pi = &part_islands[p];
        for (ii, grid) in part_grids[p].iter_mut().enumerate() {
            let isl_bbox_bot = pi
                .islands
                .get(ii)
                .map_or(0.0, |isl| isl.bbox_px[3] as f64);
            let touches_lower = grid.has_lower_seam
                || (isl_bbox_bot >= torso_top_y - 0.05 * hh && isl_bbox_bot > lm.chin.y);

            for ly in 0..grid.gh {
                let gy = grid.y0 + ly;
                let cy = (gy as f64 + 0.5) * s_step as f64;
                for lx in 0..grid.gw {
                    let li = ly * grid.gw + lx;
                    if !grid.active[li] {
                        continue;
                    }
                    let gx = grid.x0 + lx;
                    let cx = (gx as f64 + 0.5) * s_step as f64;
                    let pt = Point { x: cx, y: cy };
                    let under_torso = torso_active_grid[gy * sgw + gx];
                    let h_lock = is_head_lock_at(role, gx, gy);

                    let (pr, s, s_root) = prior_for_cell(
                        pt,
                        &ids[p],
                        role,
                        lm,
                        &hf,
                        hh,
                        torso_top_y,
                        geodesics[p].as_ref(),
                        under_torso,
                        h_lock,
                        touches_lower,
                    );
                    if is_hair_role(role) && !h_lock && touches_lower {
                        let t_init = if under_torso {
                            1.0
                        } else {
                            let eye_y = lm.eye_l.y.min(lm.eye_r.y);
                            ((cy - eye_y) / (torso_top_y - eye_y).max(1.0)).clamp(0.0, 1.0)
                        };
                        grid.w[li] = [1.0 - t_init, 0.0, t_init, pr[3], pr[4], pr[5]];
                    } else {
                        grid.w[li] = pr;
                    }

                    if role == PartRole::Face {
                        grid.add_rigid(li, 100.0, [1.0, 0.0, 0.0]);
                        grid.add_sway(li, 100.0, [0.0, 0.0, 0.0], false);
                    } else if is_torso_role(role) {
                        let (pu, pv) = hf.to_local(DVec2::new(cx, cy));
                        let outside_collar =
                            pv > hf.chin_v + 0.50 * hh || pu.abs() > 0.65 * hf.eye_dist;
                        let lam_r = if outside_collar { 4.0 } else { 0.40 };
                        grid.add_rigid(li, lam_r, [0.0, 0.0, 1.0]);
                        grid.add_sway(li, 10.0, [0.0, 0.0, 0.0], false);
                    } else if role == PartRole::Neck {
                        grid.add_rigid(li, 0.08, [pr[0], pr[1], pr[2]]);
                        grid.add_sway(li, 10.0, [0.0, 0.0, 0.0], false);
                    } else if is_hair_role(role) {
                        if h_lock {
                            grid.add_rigid(li, 12.0, [1.0, 0.0, 0.0]);
                        } else if touches_lower {
                            if under_torso {
                                let lam_u = if role == PartRole::HairBack { 18.0 } else { 14.0 };
                                grid.add_rigid(li, lam_u, [0.0, 0.0, 1.0]);
                            } else {
                                grid.add_rigid(li, 0.02, [pr[0], pr[1], pr[2]]);
                            }
                        } else {
                            grid.add_rigid(li, 1.0, [1.0, 0.0, 0.0]);
                        }

                        // Sway tip freedom on s >= 0.40 outside pinned torso seam.
                        let ch = hair_sway_channel(role).unwrap_or(0);
                        let mut sway_tgt = [0.0; 3];
                        sway_tgt[ch] = s_root;
                        let tip_lam = if s >= 0.40 && grid.seam_lam_s[li] < 0.60 {
                            1.2 * smoothstep01(0.40, 0.70, s)
                        } else {
                            0.02
                        };
                        grid.add_sway(li, tip_lam, sway_tgt, false);
                    } else {
                        // Hat / Accessory / Other
                        grid.add_rigid(li, 0.6, [pr[0], pr[1], pr[2]]);
                        grid.add_sway(li, 0.6, [pr[3], pr[4], pr[5]], false);
                    }
                }
            }
        }
    }

    // 6a. Pass 1 Grid Harmonic SOR + 2D Euclidean Lipschitz Solve.
    for (p, grids_p) in part_grids.iter_mut().enumerate() {
        if is_local_facial_part(&ids[p]) || meshes[p].vertices.is_empty() {
            continue;
        }
        let role = roles[p];
        for grid in grids_p.iter_mut() {
            if role == PartRole::Face || (is_torso_role(role) && grid.seam_anchors == 0) {
                continue;
            }
            grid.solve_sor_lipschitz(&l_step_rig_x, &l_step_rig_y, &l_step_sway, sgw, 280);
        }
    }

    // 6b. Pass 2 Bilateral Gauss-Seidel Refinement on Hair <-> Hair seam contacts (2 rounds).
    if !hair_contacts.is_empty() {
        let mut touched: Vec<Vec<bool>> = part_grids
            .iter()
            .map(|gs| vec![false; gs.len()])
            .collect();
        for c in &hair_contacts {
            touched[c.up_p][c.up_isl] = true;
            touched[c.lo_p][c.lo_isl] = true;
        }
        struct Pass1Springs {
            lam_r: Vec<f64>,
            rhs_r: Vec<[f64; 3]>,
            lam_s: Vec<f64>,
            rhs_s: Vec<[f64; 3]>,
        }
        let mut saved: BTreeMap<(usize, usize), Pass1Springs> = BTreeMap::new();
        for (p, grids_p) in part_grids.iter().enumerate() {
            for (ii, g) in grids_p.iter().enumerate() {
                if touched[p][ii] {
                    saved.insert(
                        (p, ii),
                        Pass1Springs {
                            lam_r: g.lam_r.clone(),
                            rhs_r: g.rhs_r.clone(),
                            lam_s: g.lam_s.clone(),
                            rhs_s: g.rhs_s.clone(),
                        },
                    );
                }
            }
        }
        for round in 0..2 {
            if round > 0 {
                for ((p, ii), sp) in &saved {
                    let g = &mut part_grids[*p][*ii];
                    g.lam_r.clone_from(&sp.lam_r);
                    g.rhs_r.clone_from(&sp.rhs_r);
                    g.lam_s.clone_from(&sp.lam_s);
                    g.rhs_s.clone_from(&sp.rhs_s);
                }
            }
            for c in &hair_contacts {
                let (up_gx, up_gy, ug_pinned, w_up) = {
                    let ug = &part_grids[c.up_p][c.up_isl];
                    (
                        ug.x0 + c.up_li % ug.gw,
                        ug.y0 + c.up_li / ug.gw,
                        ug.pinned_rigid[c.up_li],
                        ug.w[c.up_li],
                    )
                };
                let (lo_gx, lo_gy, lg_pinned, w_lo) = {
                    let lg = &part_grids[c.lo_p][c.lo_isl];
                    (
                        lg.x0 + c.lo_li % lg.gw,
                        lg.y0 + c.lo_li / lg.gw,
                        lg.pinned_rigid[c.lo_li],
                        lg.w[c.lo_li],
                    )
                };
                let up_locked = ug_pinned || is_head_lock_at(roles[c.up_p], up_gx, up_gy);
                let lo_locked = lg_pinned || is_head_lock_at(roles[c.lo_p], lo_gx, lo_gy);
                let mut m_rig = if up_locked && !lo_locked {
                    [w_up[0], w_up[1], w_up[2]]
                } else if lo_locked && !up_locked {
                    [w_lo[0], w_lo[1], w_lo[2]]
                } else {
                    [
                        0.5 * (w_up[0] + w_lo[0]),
                        0.5 * (w_up[1] + w_lo[1]),
                        0.5 * (w_up[2] + w_lo[2]),
                    ]
                };
                let sr = (m_rig[0] + m_rig[1] + m_rig[2]).max(1e-9);
                for v in &mut m_rig {
                    *v /= sr;
                }
                let m_sway = [
                    0.5 * (w_up[3] + w_lo[3]),
                    0.5 * (w_up[4] + w_lo[4]),
                    0.5 * (w_up[5] + w_lo[5]),
                ];
                let involves_front = roles[c.up_p] == PartRole::HairFront
                    || roles[c.lo_p] == PartRole::HairFront;
                let lam_r = if involves_front {
                    16.0 * c.r_rig.max(0.6)
                } else {
                    20.0 * c.r_rig.max(0.65)
                };
                let k_sway = if involves_front { 4.5 } else { 7.0 };

                {
                    let ug = &mut part_grids[c.up_p][c.up_isl];
                    let s_up = geodesics[c.up_p].as_ref().map_or(0.0, |g| {
                        g.s_at(
                            (up_gx as f64 + 0.5) * s_step as f64,
                            (up_gy as f64 + 0.5) * s_step as f64,
                        ) as f64
                    });
                    let taper_up = if involves_front {
                        1.0 - 0.50 * smoothstep01(0.55, 0.85, s_up)
                    } else {
                        1.0
                    };
                    if !up_locked {
                        ug.add_rigid(c.up_li, lam_r, m_rig);
                    }
                    if c.r_sway > 0.05 {
                        ug.add_sway(c.up_li, k_sway * c.r_sway * taper_up, m_sway, round == 0);
                    }
                }
                {
                    let lg = &mut part_grids[c.lo_p][c.lo_isl];
                    let s_lo = geodesics[c.lo_p].as_ref().map_or(0.0, |g| {
                        g.s_at(
                            (lo_gx as f64 + 0.5) * s_step as f64,
                            (lo_gy as f64 + 0.5) * s_step as f64,
                        ) as f64
                    });
                    let taper_lo = if involves_front {
                        1.0 - 0.50 * smoothstep01(0.55, 0.85, s_lo)
                    } else {
                        1.0
                    };
                    if !lo_locked {
                        lg.add_rigid(c.lo_li, lam_r, m_rig);
                    }
                    if c.r_sway > 0.05 {
                        lg.add_sway(c.lo_li, k_sway * c.r_sway * taper_lo, m_sway, round == 0);
                    }
                }
            }
            for (p, grids_p) in part_grids.iter_mut().enumerate() {
                for (ii, grid) in grids_p.iter_mut().enumerate() {
                    if touched[p][ii] {
                        grid.solve_sor_lipschitz(
                            &l_step_rig_x,
                            &l_step_rig_y,
                            &l_step_sway,
                            sgw,
                            80,
                        );
                    }
                }
            }
        }
    }

    // 7. Extrapolate outside island masks, bilinearly sample onto ArtMesh vertices, and run
    //    local per-triangle `det(J) >= 0.25` safety barrier.
    let mut part_summaries = Vec::with_capacity(ids.len());
    let mut parts_solved = 0usize;
    let mut global_min_det = 1.0f64;
    let mut global_inverted = 0usize;
    let mut tip_retentions: Vec<f64> = Vec::new();

    for p in 0..ids.len() {
        let id = &ids[p];
        let role = roles[p];
        let n = meshes[p].vertices.len();
        let n_tris = meshes[p].triangles.len() / 3;
        let n_isl = part_islands[p].islands.len();

        if is_local_facial_part(id) || n == 0 {
            meshes[p].skin_weights = None;
            part_summaries.push(PartSkinningSummary {
                id: id.clone(),
                role,
                islands: n_isl,
                vertices: n,
                triangles: n_tris,
                solved: false,
                min_det_j: 1.0,
                inverted_triangles: 0,
                tip_amplitude_retention: None,
                seam_anchors: 0,
                barrier_passes: 0,
            });
            continue;
        }

        for grid in &mut part_grids[p] {
            grid.extrapolate_outside(8);
            if role != PartRole::Face && !(is_torso_role(role) && grid.seam_anchors == 0) {
                grid.smooth_filled_grid(&l_step_rig_x, &l_step_rig_y, &l_step_sway, sgw);
            }
        }

        let seam_anchors: usize = part_grids[p].iter().map(|g| g.seam_anchors).sum();
        let mut w_mat = Vec::with_capacity(n);
        let mut seam_lam_s_v = Vec::with_capacity(n);
        let mut geo_s_v = Vec::with_capacity(n);
        let mut pinned_v = vec![false; n];

        for (vi, &v) in meshes[p].vertices.iter().enumerate() {
            let isl_id = meshes[p]
                .vertex_islands
                .as_ref()
                .and_then(|arr| arr.get(vi).copied())
                .unwrap_or(0) as usize;
            let g_idx = isl_id.min(part_grids[p].len().saturating_sub(1));
            let (mut sampled_w, slam) = part_grids[p][g_idx].sample_bilinear(v.x, v.y, s_step);
            if is_upper_occluding_hair(role) {
                let (pu, pv) = hf.to_local(DVec2::new(v.x, v.y));
                let gx = ((v.x / s_step as f64).floor() as isize).clamp(0, sgw as isize - 1) as usize;
                let gy = ((v.y / s_step as f64).floor() as isize).clamp(0, sgh as isize - 1) as usize;
                let on_face = face_dilated_grid[gy * sgw + gx];
                pinned_v[vi] = is_eye_core(role, pu, pv, on_face);
            }
            clamp_and_renormalize(&mut sampled_w);
            w_mat.push(sampled_w);
            seam_lam_s_v.push(slam);
            geo_s_v.push(
                geodesics[p]
                    .as_ref()
                    .map_or(0.0, |g| g.s_at(v.x, v.y) as f64),
            );
        }

        let (min_det_j, inverted_tris, barrier_passes) = enforce_jacobian_barrier(
            &meshes[p],
            &mut w_mat,
            &pinned_v,
            &barrier_ctxs,
            &ctx_has_sway,
            w.max(h),
        );

        let mut flat = Vec::with_capacity(n * 6);
        for row in &w_mat {
            for &val in row {
                flat.push(val as f32);
            }
        }
        meshes[p].skin_weights = Some(flat);

        let tip_ret =
            measure_tip_retention(&meshes[p], role, &w_mat, &geo_s_v, &seam_lam_s_v, lm);
        if let Some(tr) = tip_ret {
            tip_retentions.push(tr);
        }

        parts_solved += 1;
        global_min_det = global_min_det.min(min_det_j);
        global_inverted += inverted_tris;

        part_summaries.push(PartSkinningSummary {
            id: id.clone(),
            role,
            islands: n_isl,
            vertices: n,
            triangles: n_tris,
            solved: true,
            min_det_j,
            inverted_triangles: inverted_tris,
            tip_amplitude_retention: tip_ret,
            seam_anchors,
            barrier_passes,
        });
    }

    let min_tip_amplitude_retention = tip_retentions.into_iter().reduce(f64::min);

    SkinningReport {
        enabled: true,
        parts_solved,
        total_islands,
        total_vertices,
        total_triangles,
        min_det_j: global_min_det,
        inverted_triangles: global_inverted,
        min_tip_amplitude_retention,
        elapsed_ms: t0.elapsed().as_millis(),
        parts: part_summaries,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::{art_mesh_for_part_islands, deform_mesh_vertex};
    use crate::rig::islands::extract_part_islands;
    use crate::rig::seams::extract_seam_graph;

    fn lm_256() -> Landmarks {
        Landmarks::new(
            Point { x: 158.0, y: 100.0 },
            Point { x: 98.0, y: 100.0 },
            Point { x: 128.0, y: 146.0 },
            Point { x: 128.0, y: 196.0 },
            Point { x: 128.0, y: 36.0 },
        )
    }

    #[test]
    fn with_auto_glue_toggles_and_restores_thread_local_flag() {
        assert!(auto_glue_enabled());
        let inside = with_auto_glue(false, || {
            assert!(!auto_glue_enabled());
            42
        });
        assert_eq!(inside, 42);
        assert!(auto_glue_enabled());
    }

    #[test]
    fn build_rig_meshes_without_auto_glue_returns_plain_unweighted_meshes() {
        let (w, h) = (256usize, 256usize);
        let lm = lm_256();
        let ids: Vec<String> = ["hair_back", "face"].map(String::from).to_vec();
        // hair_back is two islands, which Auto-Glue meshes separately.
        let block = |x0: usize, x1: usize, y0: usize, y1: usize, m: &mut [u8]| {
            for y in y0..y1 {
                m[y * w + x0..y * w + x1].fill(255);
            }
        };
        let mut hair = vec![0u8; w * h];
        block(40, 90, 40, 220, &mut hair);
        block(166, 216, 40, 220, &mut hair);
        let mut face = vec![0u8; w * h];
        block(95, 161, 60, 196, &mut face);
        let masks = vec![hair, face];

        let plain = build_rig_meshes(&ids, &masks, &masks, &lm, w, h, false);
        for ((id, mask), mesh) in ids.iter().zip(&masks).zip(&plain) {
            assert!(mesh.skin_weights.is_none() && mesh.vertex_islands.is_none());
            let expected = art_mesh_for_part(mask, w, h, 14, id, &lm);
            assert_eq!(mesh.triangles, expected.triangles);
            let pose = Pose { angle_z: 30.0, hair: 1.0, ..Pose::default() };
            let xy = |p: Point| (p.x, p.y);
            assert_eq!(
                xy(deform_mesh_vertex(mesh, 0, id, &lm, &pose, None)),
                xy(crate::core::deform(mesh.vertices[0], id, &lm, &pose))
            );
        }
        let glued = build_rig_meshes(&ids, &masks, &masks, &lm, w, h, true);
        assert!(glued.iter().all(|m| m.skin_weights.is_some()));
    }

    #[test]
    fn solving_twice_gives_the_same_bits() {
        let (w, h) = (256usize, 256usize);
        let lm = lm_256();
        let ids: Vec<String> =
            ["hair_back", "neck", "clothes", "face", "hair_side_L", "hair_front"].map(String::from).to_vec();
        let rects = [
            (64, 192, 30, 230),
            (114, 142, 170, 215),
            (72, 184, 200, 248),
            (84, 172, 50, 190),
            (168, 196, 60, 228),
            (76, 172, 32, 96),
        ];
        let masks: Vec<Vec<u8>> = rects
            .iter()
            .map(|&(x0, x1, y0, y1)| {
                let mut m = vec![0u8; w * h];
                for y in y0..y1 {
                    m[y * w + x0..y * w + x1].fill(255);
                }
                m
            })
            .collect();
        let mut visible = masks.clone();
        for p in 0..masks.len() {
            for upper in &masks[p + 1..] {
                for (v, u) in visible[p].iter_mut().zip(upper) {
                    if *u > 0 {
                        *v = 0;
                    }
                }
            }
        }
        // Every map instance gets its own hash seed, so an unordered iteration shows up here.
        let first = build_rig_meshes(&ids, &visible, &masks, &lm, w, h, true);
        for _ in 0..3 {
            let again = build_rig_meshes(&ids, &visible, &masks, &lm, w, h, true);
            for (a, b) in first.iter().zip(&again) {
                assert_eq!(a.skin_weights, b.skin_weights);
            }
        }
    }

    #[test]
    fn solve_rig_skinning_glues_seams_protects_bangs_retains_tips_and_has_zero_inversions() {
        let (w, h) = (256usize, 256usize);
        let n = w * h;
        let lm = lm_256();
        let ids: Vec<String> = [
            "hair_back",
            "neck",
            "clothes",
            "face",
            "eyeL_iris",
            "hair_side_L",
            "hair_front",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();

        let mut masks = vec![vec![0u8; n]; ids.len()];
        for y in 0..h {
            for x in 0..w {
                let i = y * w + x;
                // hair_back: wide curtain behind head & shoulders
                if (64..=192).contains(&x) && (30..=230).contains(&y) {
                    masks[0][i] = 255;
                }
                // neck: column under chin
                if (114..=142).contains(&x) && (170..=215).contains(&y) {
                    masks[1][i] = 255;
                }
                // clothes: torso below y=200
                if (72..=184).contains(&x) && (200..=248).contains(&y) {
                    masks[2][i] = 255;
                }
                // face: oval around landmarks
                if ((x as f64 - 128.0) / 48.0).hypot((y as f64 - 120.0) / 72.0) <= 1.0 {
                    masks[3][i] = 255;
                }
                // eyeL_iris: local facial part (must NOT receive skin_weights)
                if ((x as f64 - 158.0) / 10.0).hypot((y as f64 - 100.0) / 10.0) <= 1.0 {
                    masks[4][i] = 255;
                }
                // hair_side_L: left curtain touching both hair_back, face, and clothes
                if (168..=196).contains(&x) && (60..=228).contains(&y) {
                    masks[5][i] = 255;
                }
                // hair_front: bangs over face + long right lock over clothes (Sutteang-like!)
                if ((84..=172).contains(&x) && (32..=96).contains(&y))
                    || ((76..=96).contains(&x) && (60..=226).contains(&y))
                {
                    masks[6][i] = 255;
                }
            }
        }

        // Visible masks = non-overlapping top-most owner for seam graph extraction.
        let mut vis = vec![vec![0u8; n]; ids.len()];
        for i in 0..n {
            if let Some(top) = (0..ids.len()).rfind(|&p| masks[p][i] > 0) {
                vis[top][i] = 255;
            }
        }
        let roles: Vec<PartRole> = ids.iter().map(|id| infer_part_role(id, None)).collect();
        let graph = extract_seam_graph(&ids, &roles, &vis, w, h);
        let pis = extract_part_islands(&ids, &masks, w, h);
        let mut meshes: Vec<Mesh> = ids
            .iter()
            .enumerate()
            .map(|(p, id)| art_mesh_for_part_islands(&masks[p], w, h, 14, id, &lm, Some(&pis[p])))
            .collect();

        let report = solve_rig_skinning(&ids, &masks, &pis, &graph, &mut meshes, &lm, w, h);
        assert!(report.enabled);
        assert_eq!(report.inverted_triangles, 0, "report={report:?}");
        assert!(
            report.min_det_j >= MIN_JACOBIAN_DET,
            "min_det_j={} < {}",
            report.min_det_j,
            MIN_JACOBIAN_DET
        );
        let min_tip = report.min_tip_amplitude_retention.unwrap_or(0.0);
        assert!(min_tip >= 0.70, "tip retention too low: {min_tip}");

        // eyeL_iris must NOT receive skin_weights.
        assert!(meshes[4].skin_weights.is_none());

        // Check rigid weight normalization across EVERY solved mesh (zero badSum anywhere).
        for (p, mesh) in meshes.iter().enumerate() {
            if is_local_facial_part(&ids[p]) {
                assert!(mesh.skin_weights.is_none());
                continue;
            }
            let sw = mesh.skin_weights.as_ref().expect("non-facial skin_weights");
            assert_eq!(sw.len(), mesh.vertices.len() * 6);
            for vi in 0..mesh.vertices.len() {
                let s = sw[vi * 6] + sw[vi * 6 + 1] + sw[vi * 6 + 2];
                assert!(
                    (s - 1.0).abs() < 1e-5,
                    "unnormalized rigid sum on {} v{vi}: {s}",
                    ids[p]
                );
                for c in 0..6 {
                    assert!((0.0..=1.0).contains(&sw[vi * 6 + c]));
                }
            }
        }

        // Check bangs protection on hair_front (p=6).
        let hf_mesh = &meshes[6];
        let hf_sw = hf_mesh.skin_weights.as_ref().expect("hair_front skin_weights");
        for vi in 0..hf_mesh.vertices.len() {
            let w0 = hf_sw[vi * 6];
            // Bangs over forehead (x in 105..155, y < 85) must stay locked to head (w_head > 0.90).
            let pt = hf_mesh.vertices[vi];
            if (105.0..=155.0).contains(&pt.x) && pt.y < 85.0 {
                assert!(
                    w0 > 0.90,
                    "bangs vertex ({}, {}) pulled off head: w_head={w0}",
                    pt.x,
                    pt.y
                );
            }
        }

        // Verify deform_mesh_vertex obeys with_auto_glue(false).
        let v_test = 0usize;
        let pose = Pose {
            angle_x: 30.0,
            body_angle_x: -10.0,
            hair_back: 1.0,
            ..Pose::default()
        };
        let p_auto = deform_mesh_vertex(&meshes[0], v_test, "hair_back", &lm, &pose, None);
        let p_off = with_auto_glue(false, || {
            deform_mesh_vertex(&meshes[0], v_test, "hair_back", &lm, &pose, None)
        });
        let p_ana =
            crate::core::deform_with_shapes(meshes[0].vertices[v_test], "hair_back", &lm, &pose, None);
        assert!((p_off.x - p_ana.x).abs() < 1e-12 && (p_off.y - p_ana.y).abs() < 1e-12);
        let _ = p_auto;
    }

    /// A pinned head row next to a full torso row (the cliff an eye-core pin makes on a tilted head)
    /// and a needle triangle must both end without a fold, and the pins must stay on the head.
    #[test]
    fn barrier_settles_a_pinned_weight_cliff_and_a_needle_without_moving_pins() {
        let lm = lm_256();
        let (cols, rows, cell) = (9usize, 13usize, 8.0f64);
        let mut vertices = Vec::new();
        for y in 0..rows {
            for x in 0..cols {
                vertices.push(Point { x: 60.0 + x as f64 * cell, y: 60.0 + y as f64 * cell });
            }
        }
        let mut triangles = Vec::new();
        for y in 0..rows - 1 {
            for x in 0..cols - 1 {
                let a = y * cols + x;
                triangles.extend([a, a + 1, a + cols, a + 1, a + cols + 1, a + cols]);
            }
        }
        // Needle on the right edge, its middle vertex carrying an unrelated weight.
        let edge = 6 * cols + cols - 1;
        let p = vertices[edge];
        vertices.push(Point { x: p.x + 0.2, y: p.y + 0.5 * cell });
        triangles.extend([edge, vertices.len() - 1, edge + cols]);
        let n = vertices.len();
        let mesh = Mesh {
            uv: vertices.clone(),
            vertices,
            triangles,
            skin_weights: None,
            vertex_islands: None,
        };
        let pinned: Vec<bool> = (0..n).map(|v| v < 6 * cols).collect();
        let mut weights: Vec<[f64; 6]> = (0..n)
            .map(|v| if pinned[v] { [1.0, 0.0, 0.0, 0.0, 0.0, 0.0] } else { [0.0, 0.0, 1.0, 0.0, 0.8, 0.0] })
            .collect();
        weights[n - 1] = [0.5, 0.5, 0.0, 0.9, 0.0, 0.0];
        let poses = barrier_extreme_poses();
        let ctxs: Vec<SkinFrameContext> = poses.iter().map(|p| SkinFrameContext::new(&lm, p)).collect();
        let sway = vec![true; ctxs.len()];
        assert!(inspect_mesh_jacobians(&mesh, &weights, &ctxs, &sway).1 > 0);

        let (min_det, inverted, _) =
            enforce_jacobian_barrier(&mesh, &mut weights, &pinned, &ctxs, &sway, 256);
        assert_eq!(inverted, 0);
        assert!(min_det >= MIN_JACOBIAN_DET, "minDet {min_det}");
        for (w, &pin) in weights.iter().zip(&pinned) {
            assert!((w[0] + w[1] + w[2] - 1.0).abs() < 1e-9);
            assert!(!pin || (w[0] - 1.0).abs() < 1e-9);
        }
    }

    #[test]
    fn tilted_head_rig_skinning_has_zero_inversions_and_normalized_weights() {
        let (w, h) = (256usize, 256usize);
        let n = w * h;
        // ~16 deg tilted landmarks mimicking st-sutteang-b5.
        let lm = Landmarks::new(
            Point { x: 168.0, y: 82.0 },
            Point { x: 116.0, y: 97.0 },
            Point { x: 150.0, y: 117.0 },
            Point { x: 156.0, y: 139.0 },
            Point { x: 125.0, y: 28.0 },
        );
        let ids: Vec<String> = ["hair_back", "neck", "clothes", "face", "hair_front"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        let mut masks = vec![vec![0u8; n]; ids.len()];
        for y in 0..h {
            for x in 0..w {
                let i = y * w + x;
                if (44..=212).contains(&x) && (22..=250).contains(&y) {
                    masks[0][i] = 255;
                }
                if (128..=172).contains(&x) && (124..=175).contains(&y) {
                    masks[1][i] = 255;
                }
                if (44..=220).contains(&x) && (126..=254).contains(&y) {
                    masks[2][i] = 255;
                }
                if ((x as f64 - 142.0) / 38.0).hypot((y as f64 - 92.0) / 52.0) <= 1.0 {
                    masks[3][i] = 255;
                }
                if ((x as f64 - 135.0) / 48.0).hypot((y as f64 - 62.0) / 36.0) <= 1.0
                    || ((78..=104).contains(&x) && (72..=248).contains(&y))
                {
                    masks[4][i] = 255;
                }
            }
        }
        let mut vis = vec![vec![0u8; n]; ids.len()];
        for i in 0..n {
            if let Some(top) = (0..ids.len()).rfind(|&p| masks[p][i] > 0) {
                vis[top][i] = 255;
            }
        }
        let roles: Vec<PartRole> = ids.iter().map(|id| infer_part_role(id, None)).collect();
        let graph = extract_seam_graph(&ids, &roles, &vis, w, h);
        let pis = extract_part_islands(&ids, &masks, w, h);
        let mut meshes: Vec<Mesh> = ids
            .iter()
            .enumerate()
            .map(|(p, id)| art_mesh_for_part_islands(&masks[p], w, h, 14, id, &lm, Some(&pis[p])))
            .collect();

        let report = solve_rig_skinning(&ids, &masks, &pis, &graph, &mut meshes, &lm, w, h);
        assert_eq!(report.inverted_triangles, 0, "tilted report={report:?}");
        assert!(
            report.min_det_j >= MIN_JACOBIAN_DET,
            "tilted min_det_j={} < {}",
            report.min_det_j,
            MIN_JACOBIAN_DET
        );
        for (p, mesh) in meshes.iter().enumerate() {
            let sw = mesh.skin_weights.as_ref().expect("skin_weights");
            for vi in 0..mesh.vertices.len() {
                let s = sw[vi * 6] + sw[vi * 6 + 1] + sw[vi * 6 + 2];
                assert!((s - 1.0).abs() < 1e-5, "{} v{vi} sum={s}", ids[p]);
            }
            let mq = crate::core::check_mesh_quality(mesh, &masks[p], w, h, &ids[p], &lm);
            assert_eq!(mq.flipped_at_extremes, 0, "mq={mq:?}");
        }
    }
}
