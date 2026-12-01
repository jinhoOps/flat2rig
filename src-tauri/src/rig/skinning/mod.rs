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
//!
//! Stages: [`limits`] how fast weights may change, [`context`] shared facts, [`grid`] the island solve,
//! [`seam_springs`] and [`priors`] what pulls on it, [`hair_contacts`] the second pass,
//! [`barrier`] the triangle check on the result.

mod barrier;
mod context;
mod grid;
mod hair_contacts;
mod limits;
mod priors;
mod seam_springs;
#[cfg(test)]
mod tests;

use std::time::Instant;

use serde::Serialize;

use crate::core::{
    art_mesh_for_part, art_mesh_for_part_islands, blend_skin_bases, infer_part_role, smoothstep01,
    HeadFrame, Landmarks, Mesh, PartRole, Point, Pose, SkinFrameContext, NECK_SPAN_HH,
};
use crate::rig::islands::{extract_part_islands, measure_seam_underlap_budget, PartIslands};
use crate::rig::seams::{annotate_seam_couplings, extract_seam_graph, pose_envelope, SeamGraph};

use barrier::enforce_jacobian_barrier;
use context::SolverContext;
use grid::IslandGrid;

/// Minimum allowed posed-to-rest triangle Jacobian determinant `det(J)` across extreme poses.
pub const MIN_JACOBIAN_DET: f64 = 0.25;
/// SOR iterations of the first pass.
const SOR_ITERATIONS: usize = 280;
/// Smoothing passes over the cells outside an island.
const EXTRAPOLATE_SMOOTH_PASSES: usize = 8;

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

    let collect_pass =
        |require_unpinned: bool, sum_free: &mut f64, sum_skin: &mut f64, cnt: &mut usize| {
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
    let mut report = SkinningReport {
        enabled: auto_glue_enabled(),
        parts_solved: 0,
        total_islands: part_islands.iter().map(|pi| pi.islands.len()).sum(),
        total_vertices: meshes.iter().map(|m| m.vertices.len()).sum(),
        total_triangles: meshes.iter().map(|m| m.triangles.len() / 3).sum(),
        min_det_j: 1.0,
        inverted_triangles: 0,
        min_tip_amplitude_retention: None,
        elapsed_ms: 0,
        parts: Vec::new(),
    };
    if !report.enabled || w == 0 || h == 0 {
        for m in meshes.iter_mut() {
            m.skin_weights = None;
        }
        report.elapsed_ms = t0.elapsed().as_millis();
        return report;
    }

    let cx = SolverContext::new(ids, part_islands, meshes, lm, w, h);
    let mut part_grids = IslandGrid::for_parts(&cx);
    let budget = measure_seam_underlap_budget(seam_graph, effective_masks, lm, w, h);
    let contacts = seam_springs::apply_seam_springs(&cx, &budget, &mut part_grids);
    priors::apply_interior_priors(&cx, &mut part_grids);
    for (p, grids) in part_grids.iter_mut().enumerate() {
        for grid in grids.iter_mut().filter(|g| !keeps_prior(cx.roles[p], g)) {
            grid.solve_sor_lipschitz(&cx.limits, &cx.cells, SOR_ITERATIONS);
        }
    }
    hair_contacts::refine_hair_contacts(&cx, &contacts, &mut part_grids);

    for (p, (mesh, grids)) in meshes.iter_mut().zip(&mut part_grids).enumerate() {
        let part = bake_part(&cx, p, mesh, grids);
        if part.solved {
            report.parts_solved += 1;
            report.min_det_j = report.min_det_j.min(part.min_det_j);
            report.inverted_triangles += part.inverted_triangles;
        }
        report.parts.push(part);
    }
    report.min_tip_amplitude_retention = report
        .parts
        .iter()
        .filter_map(|p| p.tip_amplitude_retention)
        .reduce(f64::min);
    report.elapsed_ms = t0.elapsed().as_millis();
    report
}

/// The face and torso islands without a seam are exactly their prior.
fn keeps_prior(role: PartRole, grid: &IslandGrid) -> bool {
    role == PartRole::Face || (is_torso_role(role) && grid.seam_anchors == 0)
}

/// Samples a part's grids onto its ArtMesh vertices and runs the Jacobian barrier.
fn bake_part(
    cx: &SolverContext,
    p: usize,
    mesh: &mut Mesh,
    grids: &mut [IslandGrid],
) -> PartSkinningSummary {
    let role = cx.roles[p];
    let n = mesh.vertices.len();
    let mut summary = PartSkinningSummary {
        id: cx.ids[p].clone(),
        role,
        islands: cx.islands[p].islands.len(),
        vertices: n,
        triangles: mesh.triangles.len() / 3,
        solved: cx.solved[p],
        min_det_j: 1.0,
        inverted_triangles: 0,
        tip_amplitude_retention: None,
        seam_anchors: 0,
        barrier_passes: 0,
    };
    if !summary.solved {
        mesh.skin_weights = None;
        return summary;
    }

    for grid in grids.iter_mut() {
        grid.extrapolate_outside(EXTRAPOLATE_SMOOTH_PASSES);
        if !keeps_prior(role, grid) {
            grid.smooth_filled_grid(&cx.limits, &cx.cells);
        }
    }
    summary.seam_anchors = grids.iter().map(|g| g.seam_anchors).sum();

    let mut weights = Vec::with_capacity(n);
    let mut seam_pull = Vec::with_capacity(n);
    let mut geo_s = Vec::with_capacity(n);
    let mut pinned = Vec::with_capacity(n);
    for (vi, &v) in mesh.vertices.iter().enumerate() {
        let island = mesh
            .vertex_islands
            .as_ref()
            .and_then(|arr| arr.get(vi).copied())
            .unwrap_or(0) as usize;
        let grid = &grids[island.min(grids.len().saturating_sub(1))];
        let (mut row, pull) = grid.sample_bilinear(v.x, v.y, cx.cells.step);
        clamp_and_renormalize(&mut row);
        weights.push(row);
        seam_pull.push(pull);
        geo_s.push(cx.geodesic_s(p, v));
        let (gx, gy) = cx.cells.cell_of(v);
        pinned.push(cx.is_eye_core_at(role, v, gx, gy));
    }

    (
        summary.min_det_j,
        summary.inverted_triangles,
        summary.barrier_passes,
    ) = enforce_jacobian_barrier(
        mesh,
        &mut weights,
        &pinned,
        &cx.barrier_ctxs,
        &cx.ctx_has_sway,
        cx.cells.w.max(cx.cells.h),
    );
    mesh.skin_weights = Some(weights.iter().flatten().map(|&v| v as f32).collect());
    summary.tip_amplitude_retention =
        measure_tip_retention(mesh, role, &weights, &geo_s, &seam_pull, cx.lm);
    summary
}
