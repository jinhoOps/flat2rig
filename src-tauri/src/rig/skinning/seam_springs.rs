//! Soft Robin springs that hold seams together: how strongly comes from the measured underlap budget
//! `r(b)` ([`crate::rig::islands`]), towards what from the two roles that meet.

use std::collections::BTreeMap;

use crate::core::{smoothstep01, PartRole, Point};
use crate::rig::islands::{SeamBudgetSample, SeamUnderlapBudget, SeamUnderlapEntry};

use super::context::SolverContext;
use super::grid::IslandGrid;
use super::hair_contacts::HairSeamCellContact;
use super::{hair_sway_channel, hair_torso_prior_at, is_hair_role, is_torso_role, neck_weights_at};

const NO_SWAY: [f64; 3] = [0.0; 3];
const ON_HEAD: [f64; 3] = [1.0, 0.0, 0.0];
const ON_TORSO: [f64; 3] = [0.0, 0.0, 1.0];
/// Coupling ratios at or below these need no spring.
pub(super) const MIN_RIG_RATIO: f64 = 0.02;
pub(super) const MIN_SWAY_RATIO: f64 = 0.05;

/// Spring strengths per seam kind.
mod strength {
    pub const FACE_NECK: f64 = 6.0;
    pub const FACE_HAIR_SWAY: f64 = 5.0;
    /// Bangs over / below the mouth line.
    pub const FACE_BANGS: f64 = 16.0;
    pub const FACE_BANGS_LOW: f64 = 12.0;
    /// Side hair above / fading below the eyes.
    pub const FACE_SIDE: f64 = 14.0;
    pub const FACE_SIDE_LOW: f64 = 8.0;
    pub const FACE_BACK: f64 = 14.0;
    pub const FACE_BACK_LOW: f64 = 12.0;
    pub const FACE_OTHER_HAIR: f64 = 12.0;
    pub const COLLAR_NECK: f64 = 5.0;
    pub const COLLAR_TORSO: f64 = 2.0;
    pub const TORSO_HAIR: f64 = 24.0;
    pub const TORSO_HAIR_SWAY_OVER: f64 = 2.4;
    pub const TORSO_HAIR_SWAY_UNDER: f64 = 22.0;
    pub const NECK_HAIR: f64 = 4.5;
    pub const NECK_HAIR_SWAY: f64 = 3.0;
    pub const HAIR_HAIR_SWAY: f64 = 4.5;
    pub const HAIR_BANGS_SWAY: f64 = 3.0;
}

/// Strongest hit of a seam on one grid cell.
#[derive(Clone, Copy)]
struct SeamCell {
    gx: usize,
    gy: usize,
    wt: f64,
    r_rig: f64,
    r_sway: f64,
}

impl SeamCell {
    fn raise(&mut self, wt: f64, r_rig: f64, r_sway: f64) {
        self.wt = self.wt.max(wt);
        self.r_rig = self.r_rig.max(r_rig);
        self.r_sway = self.r_sway.max(r_sway);
    }
}

/// Cells one side of a seam touches, by (island, local cell).
type SeamCells = BTreeMap<(usize, usize), SeamCell>;

/// One side of a seam.
struct SeamSide {
    part: usize,
    role: PartRole,
    cells: SeamCells,
}

/// Adds the springs of every seam and returns the hair-on-hair contacts for the second pass.
pub(super) fn apply_seam_springs(
    cx: &SolverContext,
    budget: &SeamUnderlapBudget,
    part_grids: &mut [Vec<IslandGrid>],
) -> Vec<HairSeamCellContact> {
    let mut contacts = Vec::new();
    for entry in &budget.entries {
        if part_grids[entry.upper].is_empty() || part_grids[entry.lower].is_empty() {
            continue;
        }
        let (upper, lower, pairs) = collect_seam_cells(cx, entry, part_grids);
        match (upper.role, lower.role) {
            (PartRole::Face, PartRole::Neck) | (PartRole::Neck, PartRole::Face) => {
                let neck = if lower.role == PartRole::Neck {
                    &lower
                } else {
                    &upper
                };
                glue_neck_to_face(neck, part_grids);
            }
            (PartRole::Face, r) | (r, PartRole::Face) if is_hair_role(r) => {
                let hair = if is_hair_role(upper.role) {
                    &upper
                } else {
                    &lower
                };
                glue_hair_to_face(cx, hair, part_grids);
            }
            (u, l) if is_torso_role(u) && l == PartRole::Neck => {
                glue_collar(cx, &upper, &lower, part_grids);
            }
            (u, l) if u == PartRole::Neck && is_torso_role(l) => {
                glue_collar(cx, &lower, &upper, part_grids);
            }
            (u, l) if is_hair_role(u) && is_torso_role(l) => {
                glue_hair_to_torso(cx, &upper, true, part_grids);
            }
            (u, l) if is_torso_role(u) && is_hair_role(l) => {
                glue_hair_to_torso(cx, &lower, false, part_grids);
            }
            (u, l) if is_hair_role(u) && l == PartRole::Neck => {
                glue_hair_to_neck(cx, &upper, part_grids);
            }
            (u, l) if u == PartRole::Neck && is_hair_role(l) => {
                glue_hair_to_neck(cx, &lower, part_grids);
            }
            (u, l) if is_hair_role(u) && is_hair_role(l) => {
                share_hair_sway(cx, &upper, &lower, part_grids);
                contacts.extend(
                    pairs
                        .into_iter()
                        .filter(|c| c.r_rig > MIN_RIG_RATIO || c.r_sway > MIN_SWAY_RATIO),
                );
            }
            _ => {}
        }
    }
    contacts
}

/// Marks the seam samples on both sides' grids (deduplicated per cell, keeping the maxima) and pairs
/// the touching cells of hair seams with different sway channels.
fn collect_seam_cells(
    cx: &SolverContext,
    entry: &SeamUnderlapEntry,
    part_grids: &[Vec<IslandGrid>],
) -> (SeamSide, SeamSide, Vec<HairSeamCellContact>) {
    let side = |part, role| SeamSide {
        part,
        role,
        cells: SeamCells::new(),
    };
    let mut upper = side(entry.upper, entry.upper_role);
    let mut lower = side(entry.lower, entry.lower_role);
    let pair_cells = is_hair_role(upper.role)
        && is_hair_role(lower.role)
        && hair_sway_channel(upper.role) != hair_sway_channel(lower.role);
    let mut pairs: BTreeMap<(usize, usize, usize, usize), HairSeamCellContact> = BTreeMap::new();

    for s in &entry.samples {
        let hit_up = record_hit(cx, &mut upper, &part_grids[entry.upper], s);
        let hit_lo = record_hit(cx, &mut lower, &part_grids[entry.lower], s);
        let (true, Some((up_isl, up_li)), Some((lo_isl, lo_li))) = (pair_cells, hit_up, hit_lo)
        else {
            continue;
        };
        let pair = pairs
            .entry((up_isl, up_li, lo_isl, lo_li))
            .or_insert(HairSeamCellContact {
                up_p: upper.part,
                up_isl,
                up_li,
                lo_p: lower.part,
                lo_isl,
                lo_li,
                r_rig: 0.0,
                r_sway: 0.0,
            });
        pair.r_rig = pair.r_rig.max(s.coupling_ratio);
        pair.r_sway = pair.r_sway.max(s.sway_coupling_ratio);
    }
    (upper, lower, pairs.into_values().collect())
}

/// Stamps one sample as a plus of cells and returns the (island, local cell) at its centre.
fn record_hit(
    cx: &SolverContext,
    side: &mut SeamSide,
    grids: &[IslandGrid],
    s: &SeamBudgetSample,
) -> Option<(usize, usize)> {
    const PLUS: [(isize, isize, f64); 5] = [
        (0, 0, 1.0),
        (-1, 0, 0.5),
        (1, 0, 0.5),
        (0, -1, 0.5),
        (0, 1, 0.5),
    ];
    let (gx, gy) = cx.cells.cell_of(s.point);
    let near = |ii: usize| grids[ii].nearest_active_local(gx, gy, 1);
    let first_near = || (0..grids.len()).find(|&k| near(k).is_some());
    let guess = cx.islands[side.part]
        .island_at(s.point.x, s.point.y)
        .map(|id| id as usize)
        .filter(|&id| id < grids.len());
    let ii = match guess {
        Some(ii) if near(ii).is_some() => ii,
        Some(ii) => first_near().unwrap_or(ii),
        None => first_near()?,
    };
    let g = &grids[ii];
    let mut mark = |li: usize, gx: usize, gy: usize, wt: f64| {
        side.cells
            .entry((ii, li))
            .or_insert(SeamCell {
                gx,
                gy,
                wt: 0.0,
                r_rig: 0.0,
                r_sway: 0.0,
            })
            .raise(wt, s.coupling_ratio, s.sway_coupling_ratio);
    };
    let mut center = None;
    for (dx, dy, wt) in PLUS {
        let Some((ux, uy)) = cx.cells.offset(gx, gy, dx, dy) else {
            continue;
        };
        if let Some(li) = g.active_at_global(ux, uy) {
            if (dx, dy) == (0, 0) {
                center = Some(li);
            }
            mark(li, ux, uy, wt);
        }
    }
    if center.is_none() {
        if let Some(li) = near(ii) {
            let (ux, uy) = g.global(li);
            center = Some(li);
            mark(li, ux, uy, 1.0);
        }
    }
    center.map(|li| (ii, li))
}

/// Face ↔ neck: the neck top stays on the head.
fn glue_neck_to_face(neck: &SeamSide, part_grids: &mut [Vec<IslandGrid>]) {
    for (&(ii, li), c) in &neck.cells {
        let g = &mut part_grids[neck.part][ii];
        g.add_rigid(li, strength::FACE_NECK * c.r_rig.max(0.6) * c.wt, ON_HEAD);
        g.seam_anchors += 1;
    }
}

/// Face ↔ hair: bangs and temples stay locked to the head; lower back hair along the jaw uses `r_rig`.
fn glue_hair_to_face(cx: &SolverContext, hair: &SeamSide, part_grids: &mut [Vec<IslandGrid>]) {
    for (&(ii, li), c) in &hair.cells {
        let (_, pv) = cx.local(cx.cells.center(c.gx, c.gy));
        let (stiffness, ratio) = match hair.role {
            PartRole::HairFront if pv <= cx.mouth_v => (strength::FACE_BANGS, c.r_rig.max(0.7)),
            PartRole::HairFront => (strength::FACE_BANGS_LOW, c.r_rig),
            PartRole::HairSideL | PartRole::HairSideR if pv <= cx.eye_mid_v => {
                (strength::FACE_SIDE, c.r_rig.max(0.6))
            }
            PartRole::HairSideL | PartRole::HairSideR => {
                let fade = 1.0 - smoothstep01(cx.eye_mid_v, cx.mouth_v, pv);
                (strength::FACE_SIDE_LOW * fade, c.r_rig)
            }
            PartRole::HairBack if pv <= cx.eye_mid_v + 0.55 * (cx.mouth_v - cx.eye_mid_v) => {
                (strength::FACE_BACK, c.r_rig.max(0.55))
            }
            PartRole::HairBack => (strength::FACE_BACK_LOW, c.r_rig),
            _ => (strength::FACE_OTHER_HAIR, c.r_rig),
        };
        let g = &mut part_grids[hair.part][ii];
        g.add_rigid(li, stiffness * ratio * c.wt, ON_HEAD);
        g.add_sway(
            li,
            strength::FACE_HAIR_SWAY * c.r_sway * c.wt,
            NO_SWAY,
            true,
        );
        g.seam_anchors += 1;
    }
}

/// Torso ↔ neck: both sides meet at a weight shared inversely by mass.
fn glue_collar(
    cx: &SolverContext,
    torso: &SeamSide,
    neck: &SeamSide,
    part_grids: &mut [Vec<IslandGrid>],
) {
    let meet_at = |pv: f64| {
        let np = neck_weights_at(&cx.hf, cx.hh, pv);
        [
            cx.beta_torso * np[0],
            cx.beta_torso * np[1],
            cx.beta_neck + cx.beta_torso * np[2],
        ]
    };
    for (&(ii, li), c) in &neck.cells {
        if c.r_rig <= MIN_RIG_RATIO {
            continue;
        }
        let (_, pv) = cx.local(cx.cells.center(c.gx, c.gy));
        let g = &mut part_grids[neck.part][ii];
        g.add_rigid(li, strength::COLLAR_NECK * c.r_rig * c.wt, meet_at(pv));
        g.seam_anchors += 1;
        g.has_lower_seam = true;
    }
    for (&(ii, li), c) in &torso.cells {
        if c.r_rig <= MIN_RIG_RATIO {
            continue;
        }
        let (pu, pv) = cx.local(cx.cells.center(c.gx, c.gy));
        if pv <= cx.hf.chin_v + 0.50 * cx.hh && pu.abs() <= 0.65 * cx.hf.eye_dist {
            let g = &mut part_grids[torso.part][ii];
            g.add_rigid(li, strength::COLLAR_TORSO * c.r_rig * c.wt, meet_at(pv));
            g.seam_anchors += 1;
        }
    }
}

/// Torso ↔ hair: hair that touches the body follows it, and hair under the body also stops swaying.
fn glue_hair_to_torso(
    cx: &SolverContext,
    hair: &SeamSide,
    hair_is_upper: bool,
    part_grids: &mut [Vec<IslandGrid>],
) {
    // Strongest (ring weight, sway ratio) around the occluded cells.
    let mut ring: BTreeMap<(usize, usize), (f64, f64)> = BTreeMap::new();
    for (&(ii, li), c) in &hair.cells {
        if cx.is_head_lock_at(hair.role, c.gx, c.gy) {
            continue;
        }
        let g = &mut part_grids[hair.part][ii];
        if c.r_rig > MIN_RIG_RATIO {
            g.add_rigid(
                li,
                strength::TORSO_HAIR * c.r_rig.max(0.65) * c.wt,
                ON_TORSO,
            );
            g.seam_anchors += 1;
            g.has_lower_seam = true;
        }
        if c.r_sway <= MIN_SWAY_RATIO {
            continue;
        }
        if hair_is_upper {
            let s = cx.geodesic_s(hair.part, cx.cells.center(c.gx, c.gy));
            let taper = 1.0 - 0.80 * smoothstep01(0.40, 0.75, s);
            g.add_sway(
                li,
                strength::TORSO_HAIR_SWAY_OVER * c.r_sway * taper * c.wt,
                NO_SWAY,
                true,
            );
        } else {
            let eff_sway = c.r_sway.max(0.35);
            g.add_sway(
                li,
                strength::TORSO_HAIR_SWAY_UNDER * eff_sway * c.wt,
                NO_SWAY,
                true,
            );
            for (key, ring_wt) in ring_cells(cx, hair.role, &part_grids[hair.part][ii], c) {
                let e = ring.entry((ii, key)).or_insert((0.0, 0.0));
                e.0 = e.0.max(ring_wt);
                e.1 = e.1.max(eff_sway);
            }
        }
    }
    for ((ii, li), (ring_wt, eff_sway)) in ring {
        part_grids[hair.part][ii].add_sway(
            li,
            strength::TORSO_HAIR_SWAY_UNDER * eff_sway * ring_wt,
            NO_SWAY,
            true,
        );
    }
}

/// Local cells within two cells of an occluded one (beyond the first ring only under the torso).
fn ring_cells(
    cx: &SolverContext,
    role: PartRole,
    g: &IslandGrid,
    c: &SeamCell,
) -> Vec<(usize, f64)> {
    let mut out = Vec::new();
    for dy in -2..=2isize {
        for dx in -2..=2isize {
            let d2 = dx * dx + dy * dy;
            if d2 == 0 || d2 > 4 {
                continue;
            }
            let Some((ux, uy)) = cx.cells.offset(c.gx, c.gy, dx, dy) else {
                continue;
            };
            if d2 > 1 && !cx.torso_active[cx.cells.index(ux, uy)] {
                continue;
            }
            if let Some(li) = g.active_at_global(ux, uy) {
                if !cx.is_head_lock_at(role, ux, uy) {
                    let wt = match d2 {
                        1 => 0.75,
                        2 => 0.55,
                        _ => 0.40,
                    };
                    out.push((li, wt));
                }
            }
        }
    }
    out
}

/// Neck ↔ hair: hair follows the neck, less so where it already belongs to the torso.
fn glue_hair_to_neck(cx: &SolverContext, hair: &SeamSide, part_grids: &mut [Vec<IslandGrid>]) {
    for (&(ii, li), c) in &hair.cells {
        if cx.is_head_lock_at(hair.role, c.gx, c.gy) {
            continue;
        }
        let g = &mut part_grids[hair.part][ii];
        if c.r_rig > MIN_RIG_RATIO {
            let pt = cx.cells.center(c.gx, c.gy);
            let (_, pv) = cx.local(pt);
            let np = neck_weights_at(&cx.hf, cx.hh, pv);
            let wt_torso = hair_torso_prior_at(&cx.hf, cx.lm, pt, cx.torso_top_y);
            let atten = 1.0 - 0.80 * smoothstep01(0.40, 0.90, wt_torso);
            g.add_rigid(li, strength::NECK_HAIR * c.r_rig * c.wt * atten, np);
            g.seam_anchors += 1;
            g.has_lower_seam = true;
        }
        if c.r_sway > MIN_SWAY_RATIO {
            g.add_sway(
                li,
                strength::NECK_HAIR_SWAY * c.r_sway * c.wt,
                NO_SWAY,
                true,
            );
        }
    }
}

/// Hair ↔ hair, first pass: both sides sway half with each channel (nothing to share on one channel).
fn share_hair_sway(
    cx: &SolverContext,
    upper: &SeamSide,
    lower: &SeamSide,
    part_grids: &mut [Vec<IslandGrid>],
) {
    let (Some(cu), Some(cl)) = (hair_sway_channel(upper.role), hair_sway_channel(lower.role))
    else {
        return;
    };
    if cu == cl {
        return;
    }
    let bangs = upper.role == PartRole::HairFront || lower.role == PartRole::HairFront;
    let stiffness = if bangs {
        strength::HAIR_BANGS_SWAY
    } else {
        strength::HAIR_HAIR_SWAY
    };
    for side in [upper, lower] {
        for (&(ii, li), c) in &side.cells {
            if c.r_sway <= MIN_SWAY_RATIO {
                continue;
            }
            let pt = cx.cells.center(c.gx, c.gy);
            let s = cx.geodesic_s(side.part, pt);
            let s_root = smoothstep01(0.0, 0.25, s);
            let mut target = NO_SWAY;
            target[cu] = 0.5 * s_root;
            target[cl] = 0.5 * s_root;
            let g = &mut part_grids[side.part][ii];
            g.add_sway(
                li,
                stiffness * c.r_sway * bangs_tip_taper(bangs, s) * c.wt,
                target,
                true,
            );
            g.seam_anchors += 1;
        }
    }
}

/// Bangs tips give way more easily than other hair.
pub(super) fn bangs_tip_taper(bangs: bool, s: f64) -> f64 {
    if bangs {
        1.0 - 0.50 * smoothstep01(0.55, 0.85, s)
    } else {
        1.0
    }
}

/// Root-to-tip coordinate at a cell centre.
pub(super) fn cell_s(cx: &SolverContext, part: usize, (gx, gy): (usize, usize)) -> f64 {
    let pt: Point = cx.cells.center(gx, gy);
    cx.geodesic_s(part, pt)
}
