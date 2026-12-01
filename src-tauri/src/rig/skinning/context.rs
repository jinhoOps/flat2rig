//! Read-only facts every solver stage shares: grid, head zones, torso/face coverage and limits.

use glam::DVec2;

use crate::core::{
    infer_part_role, is_local_facial_part, smoothstep01, HeadFrame, Landmarks, Mesh, PartRole,
    Point, SkinFrameContext,
};
use crate::rig::islands::{
    compute_hair_geodesic, uses_hair_geodesic, IslandGeodesic, PartIsland, PartIslands,
};

use super::limits::LipschitzLimits;
use super::{barrier_extreme_poses, is_hair_role, is_torso_role, is_upper_occluding_hair};

/// Longest side of the solver grid, in cells.
const SOLVER_GRID_CELLS: usize = 256;
/// Torso islands smaller than this are specks and do not set the collar line.
const MIN_TORSO_ISLAND_PX: usize = 16;

/// The global solver grid over the canvas.
#[derive(Clone, Copy)]
pub(super) struct SolverCells {
    pub step: usize,
    pub gw: usize,
    pub gh: usize,
    /// Canvas size in pixels.
    pub w: usize,
    pub h: usize,
}

impl SolverCells {
    fn for_canvas(w: usize, h: usize) -> Self {
        let step = w.max(h).div_ceil(SOLVER_GRID_CELLS).max(1);
        Self {
            step,
            gw: w.div_ceil(step),
            gh: h.div_ceil(step),
            w,
            h,
        }
    }

    #[inline]
    pub(super) fn len(&self) -> usize {
        self.gw * self.gh
    }

    #[inline]
    pub(super) fn index(&self, gx: usize, gy: usize) -> usize {
        gy * self.gw + gx
    }

    #[inline]
    pub(super) fn center(&self, gx: usize, gy: usize) -> Point {
        Point {
            x: (gx as f64 + 0.5) * self.step as f64,
            y: (gy as f64 + 0.5) * self.step as f64,
        }
    }

    /// Cell that contains a pixel position, clamped to the grid.
    #[inline]
    pub(super) fn cell_of(&self, p: Point) -> (usize, usize) {
        let at = |v: f64, n: usize| {
            ((v / self.step as f64).floor() as isize).clamp(0, n as isize - 1) as usize
        };
        (at(p.x, self.gw), at(p.y, self.gh))
    }

    /// Global cell `(gx + dx, gy + dy)` if it is on the grid.
    #[inline]
    pub(super) fn offset(
        &self,
        gx: usize,
        gy: usize,
        dx: isize,
        dy: isize,
    ) -> Option<(usize, usize)> {
        let nx = gx as isize + dx;
        let ny = gy as isize + dy;
        (nx >= 0 && ny >= 0 && nx < self.gw as isize && ny < self.gh as isize)
            .then_some((nx as usize, ny as usize))
    }

    /// Cells covered by an island; its centroid cell when the island misses every label sample.
    pub(super) fn island_cells(&self, pi: &PartIslands, isl: &PartIsland) -> Vec<(usize, usize)> {
        let mut out = Vec::new();
        if pi.gw > 0 && pi.gh > 0 {
            let p_step = pi.step.max(1);
            let py0 = isl.bbox_px[1] / p_step;
            let py1 = (isl.bbox_px[3] / p_step).min(pi.gh - 1);
            let px0 = isl.bbox_px[0] / p_step;
            let px1 = (isl.bbox_px[2] / p_step).min(pi.gw - 1);
            for py in py0..=py1 {
                let gy = ((py * p_step) / self.step).min(self.gh - 1);
                for px in px0..=px1 {
                    if pi.grid_labels[py * pi.gw + px] == isl.island_id + 1 {
                        out.push((((px * p_step) / self.step).min(self.gw - 1), gy));
                    }
                }
            }
        }
        if out.is_empty() {
            let at = |v: f64, size: usize, n: usize| {
                ((v.floor() as isize).clamp(0, size as isize - 1) as usize / self.step).min(n - 1)
            };
            out.push((
                at(isl.centroid.x, self.w, self.gw),
                at(isl.centroid.y, self.h, self.gh),
            ));
        }
        out
    }
}

/// Torso coverage and how neck and torso share the collar.
struct TorsoZone {
    active: Vec<bool>,
    top_y: f64,
    beta_torso: f64,
}

pub(super) struct SolverContext<'a> {
    pub ids: &'a [String],
    pub roles: Vec<PartRole>,
    pub islands: &'a [PartIslands],
    /// Parts that take weights: not a local facial part and with a mesh.
    pub solved: Vec<bool>,
    pub lm: &'a Landmarks,
    pub hf: HeadFrame,
    pub hh: f64,
    pub cells: SolverCells,
    pub eye_mid_v: f64,
    pub mouth_v: f64,
    eye_core_v_limit: f64,
    hair_back_lock_v: f64,
    /// Face coverage grown by one cell, so bangs along the jawline follow the B2 face column.
    face_dilated: Vec<bool>,
    pub torso_active: Vec<bool>,
    pub torso_top_y: f64,
    /// Collar sharing, weighted inversely by mass.
    pub beta_torso: f64,
    pub beta_neck: f64,
    pub geodesics: Vec<Option<IslandGeodesic>>,
    pub barrier_ctxs: Vec<SkinFrameContext>,
    pub ctx_has_sway: Vec<bool>,
    pub limits: LipschitzLimits,
}

impl<'a> SolverContext<'a> {
    pub(super) fn new(
        ids: &'a [String],
        islands: &'a [PartIslands],
        meshes: &[Mesh],
        lm: &'a Landmarks,
        w: usize,
        h: usize,
    ) -> Self {
        let cells = SolverCells::for_canvas(w, h);
        let hf = HeadFrame::from_landmarks(lm, w, h);
        let hh = hf.hh.max(1.0);
        let roles: Vec<PartRole> = ids.iter().map(|id| infer_part_role(id, None)).collect();
        let v_of = |p: Point| hf.to_local(DVec2::new(p.x, p.y)).1;
        let eye_mid_v = 0.5 * (v_of(lm.eye_l) + v_of(lm.eye_r));
        let mouth_v = v_of(lm.mouth);

        let barrier_poses = barrier_extreme_poses();
        let ctx_has_sway = barrier_poses
            .iter()
            .map(|p| p.hair.abs() > 1e-6 || p.hair_side.abs() > 1e-6 || p.hair_back.abs() > 1e-6)
            .collect();
        let barrier_ctxs: Vec<SkinFrameContext> = barrier_poses
            .iter()
            .map(|p| SkinFrameContext::new(lm, p))
            .collect();
        let limits = LipschitzLimits::from_poses(&cells, &barrier_ctxs);

        let torso = torso_zone(&roles, islands, lm, hh, &cells);
        let face_dilated = dilated_face(&roles, islands, &cells);

        let face_idx = ids
            .iter()
            .position(|id| id == "face")
            .or_else(|| roles.iter().position(|&r| r == PartRole::Face));
        let face_active = face_idx.map(|idx| islands[idx].active_grid());
        let geodesics = ids
            .iter()
            .zip(islands)
            .map(|(id, pi)| {
                uses_hair_geodesic(id)
                    .then(|| compute_hair_geodesic(pi, face_active.as_deref(), lm))
            })
            .collect();

        Self {
            ids,
            solved: ids
                .iter()
                .zip(meshes)
                .map(|(id, m)| !is_local_facial_part(id) && !m.vertices.is_empty())
                .collect(),
            roles,
            islands,
            lm,
            hh,
            cells,
            eye_mid_v,
            mouth_v,
            eye_core_v_limit: eye_mid_v + 0.40 * (mouth_v - eye_mid_v),
            hair_back_lock_v: eye_mid_v - 0.15 * hh,
            hf,
            face_dilated,
            torso_active: torso.active,
            torso_top_y: torso.top_y,
            beta_torso: torso.beta_torso,
            beta_neck: 1.0 - torso.beta_torso,
            geodesics,
            barrier_ctxs,
            ctx_has_sway,
            limits,
        }
    }

    #[inline]
    pub(super) fn local(&self, p: Point) -> (f64, f64) {
        self.hf.to_local(DVec2::new(p.x, p.y))
    }

    /// Root-to-tip coordinate of a hair part at a pixel (`0` without a geodesic).
    #[inline]
    pub(super) fn geodesic_s(&self, part: usize, p: Point) -> f64 {
        self.geodesics[part]
            .as_ref()
            .map_or(0.0, |g| g.s_at(p.x, p.y) as f64)
    }

    /// Eye and brow zone of occluding hair: rigidly pinned to the head.
    pub(super) fn is_eye_core(&self, role: PartRole, pu: f64, pv: f64, on_face: bool) -> bool {
        if !is_upper_occluding_hair(role) {
            return false;
        }
        let (eye, mouth, ed) = (self.eye_mid_v, self.mouth_v, self.hf.eye_dist);
        match role {
            PartRole::HairFront => {
                (pv <= self.eye_core_v_limit && pu.abs() <= 0.88 * ed) || (pv <= mouth && on_face)
            }
            PartRole::HairSideL | PartRole::HairSideR => {
                let inner_v = eye + 0.32 * (mouth - eye);
                let outer_v = eye + 0.18 * (mouth - eye);
                (pv <= inner_v && pu.abs() <= 0.86 * ed) || (pv <= outer_v && pu.abs() <= 0.92 * ed)
            }
            _ => false,
        }
    }

    /// `is_eye_core` at a pixel position of cell `(gx, gy)`.
    pub(super) fn is_eye_core_at(&self, role: PartRole, p: Point, gx: usize, gy: usize) -> bool {
        let (pu, pv) = self.local(p);
        self.is_eye_core(role, pu, pv, self.face_dilated[self.cells.index(gx, gy)])
    }

    /// Hair cells that stay on the head whatever their seams ask for.
    pub(super) fn is_head_lock_at(&self, role: PartRole, gx: usize, gy: usize) -> bool {
        if !is_hair_role(role) {
            return false;
        }
        let (pu, pv) = self.local(self.cells.center(gx, gy));
        let on_face = self.face_dilated[self.cells.index(gx, gy)];
        let eye_core = self.is_eye_core(role, pu, pv, on_face);
        let outer_t = smoothstep01(0.75 * self.hf.eye_dist, 1.05 * self.hf.eye_dist, pu.abs());
        let v_lock_floor = self.mouth_v + (self.eye_mid_v - self.mouth_v) * outer_t;
        match role {
            PartRole::HairFront => {
                eye_core || pv <= v_lock_floor || (pv <= self.hf.chin_v + 0.05 * self.hh && on_face)
            }
            PartRole::HairSideL | PartRole::HairSideR => {
                eye_core || pv <= self.eye_mid_v - 0.15 * self.hh
            }
            PartRole::HairBack => pv <= self.hair_back_lock_v,
            _ => false,
        }
    }
}

fn stamp(cells: &SolverCells, pi: &PartIslands, isl: &PartIsland, out: &mut [bool]) {
    if pi.gw == 0 || pi.gh == 0 {
        return;
    }
    for (gx, gy) in cells.island_cells(pi, isl) {
        out[cells.index(gx, gy)] = true;
    }
}

fn torso_zone(
    roles: &[PartRole],
    islands: &[PartIslands],
    lm: &Landmarks,
    hh: f64,
    cells: &SolverCells,
) -> TorsoZone {
    let mut active = vec![false; cells.len()];
    let mut top_y = lm.chin.y + 0.45 * hh;
    let area_of = |want: fn(PartRole) -> bool| -> usize {
        roles
            .iter()
            .zip(islands)
            .filter(|(r, _)| want(**r))
            .flat_map(|(_, pi)| &pi.islands)
            .map(|isl| isl.pixel_count)
            .sum()
    };
    let torso_px = area_of(is_torso_role);
    let neck_px = area_of(|r| r == PartRole::Neck);

    let is_body = |isl: &PartIsland| {
        isl.pixel_count >= MIN_TORSO_ISLAND_PX && (isl.bbox_px[3] as f64) >= lm.mouth.y
    };
    let torso_islands = || {
        roles
            .iter()
            .zip(islands)
            .filter(|(r, _)| is_torso_role(**r))
            .flat_map(|(_, pi)| pi.islands.iter().map(move |isl| (pi, isl)))
    };
    // Specks only count when there is nothing else.
    let any_body = torso_islands().any(|(_, isl)| is_body(isl));
    for (pi, isl) in torso_islands() {
        if !any_body || is_body(isl) {
            top_y = top_y.min((isl.bbox_px[1] as f64).max(lm.mouth.y));
            stamp(cells, pi, isl, &mut active);
        }
    }

    let total = neck_px + torso_px;
    let beta_torso = if total > 0 {
        (neck_px as f64 / total as f64).clamp(0.15, 0.35)
    } else {
        0.25
    };
    TorsoZone {
        active,
        top_y,
        beta_torso,
    }
}

fn dilated_face(roles: &[PartRole], islands: &[PartIslands], cells: &SolverCells) -> Vec<bool> {
    let mut face = vec![false; cells.len()];
    for (role, pi) in roles.iter().zip(islands) {
        if *role == PartRole::Face {
            for isl in &pi.islands {
                stamp(cells, pi, isl, &mut face);
            }
        }
    }
    let mut grown = face.clone();
    for gy in 0..cells.gh {
        for gx in 0..cells.gw {
            if !face[cells.index(gx, gy)] {
                continue;
            }
            for (dx, dy) in [(-1, 0), (1, 0), (0, -1), (0, 1)] {
                if let Some((nx, ny)) = cells.offset(gx, gy, dx, dy) {
                    grown[cells.index(nx, ny)] = true;
                }
            }
        }
    }
    grown
}
