//! Second pass on hair ↔ hair seams: both sides are pulled to a common weight and solved again.

use std::collections::BTreeMap;

use crate::core::PartRole;

use super::context::SolverContext;
use super::grid::IslandGrid;
use super::seam_springs::{bangs_tip_taper, cell_s, MIN_SWAY_RATIO};

const ROUNDS: usize = 2;
const SOR_ITERATIONS: usize = 80;
const RIG_STRENGTH: f64 = 20.0;
const RIG_STRENGTH_BANGS: f64 = 16.0;
const SWAY_STRENGTH: f64 = 7.0;
const SWAY_STRENGTH_BANGS: f64 = 4.5;

/// Two grid cells of different hair parts that touch at a seam.
#[derive(Clone, Copy)]
pub(super) struct HairSeamCellContact {
    pub up_p: usize,
    pub up_isl: usize,
    pub up_li: usize,
    pub lo_p: usize,
    pub lo_isl: usize,
    pub lo_li: usize,
    pub r_rig: f64,
    pub r_sway: f64,
}

/// Springs of a grid after the first pass; every round starts from them again.
struct FirstPassSprings {
    lam_r: Vec<f64>,
    rhs_r: Vec<[f64; 3]>,
    lam_s: Vec<f64>,
    rhs_s: Vec<[f64; 3]>,
}

impl FirstPassSprings {
    fn of(g: &IslandGrid) -> Self {
        Self {
            lam_r: g.lam_r.clone(),
            rhs_r: g.rhs_r.clone(),
            lam_s: g.lam_s.clone(),
            rhs_s: g.rhs_s.clone(),
        }
    }

    fn restore(&self, g: &mut IslandGrid) {
        g.lam_r.clone_from(&self.lam_r);
        g.rhs_r.clone_from(&self.rhs_r);
        g.lam_s.clone_from(&self.lam_s);
        g.rhs_s.clone_from(&self.rhs_s);
    }
}

pub(super) fn refine_hair_contacts(
    cx: &SolverContext,
    contacts: &[HairSeamCellContact],
    part_grids: &mut [Vec<IslandGrid>],
) {
    let first_pass: BTreeMap<(usize, usize), FirstPassSprings> = contacts
        .iter()
        .flat_map(|c| [(c.up_p, c.up_isl), (c.lo_p, c.lo_isl)])
        .map(|(p, ii)| ((p, ii), FirstPassSprings::of(&part_grids[p][ii])))
        .collect();
    for round in 0..ROUNDS {
        if round > 0 {
            for (&(p, ii), springs) in &first_pass {
                springs.restore(&mut part_grids[p][ii]);
            }
        }
        for c in contacts {
            pull_together(cx, c, part_grids, round == 0);
        }
        for &(p, ii) in first_pass.keys() {
            part_grids[p][ii].solve_sor_lipschitz(&cx.limits, &cx.cells, SOR_ITERATIONS);
        }
    }
}

/// Springs of one contact towards the mean of both sides, or towards the side that cannot move.
fn pull_together(
    cx: &SolverContext,
    c: &HairSeamCellContact,
    part_grids: &mut [Vec<IslandGrid>],
    from_seam: bool,
) {
    let look = |p: usize, isl: usize, li: usize| {
        let g = &part_grids[p][isl];
        let cell = g.global(li);
        let locked = g.pinned_rigid[li] || cx.is_head_lock_at(cx.roles[p], cell.0, cell.1);
        (cell, locked, g.w[li])
    };
    let (up_cell, up_locked, w_up) = look(c.up_p, c.up_isl, c.up_li);
    let (lo_cell, lo_locked, w_lo) = look(c.lo_p, c.lo_isl, c.lo_li);
    let mean = |k: usize| 0.5 * (w_up[k] + w_lo[k]);
    let mut rigid = if up_locked && !lo_locked {
        [w_up[0], w_up[1], w_up[2]]
    } else if lo_locked && !up_locked {
        [w_lo[0], w_lo[1], w_lo[2]]
    } else {
        [mean(0), mean(1), mean(2)]
    };
    let sum = (rigid[0] + rigid[1] + rigid[2]).max(1e-9);
    for v in &mut rigid {
        *v /= sum;
    }
    let sway = [mean(3), mean(4), mean(5)];

    let bangs = cx.roles[c.up_p] == PartRole::HairFront || cx.roles[c.lo_p] == PartRole::HairFront;
    let (lam_rig, lam_sway) = if bangs {
        (RIG_STRENGTH_BANGS * c.r_rig.max(0.6), SWAY_STRENGTH_BANGS)
    } else {
        (RIG_STRENGTH * c.r_rig.max(0.65), SWAY_STRENGTH)
    };
    for (p, isl, li, cell, locked) in [
        (c.up_p, c.up_isl, c.up_li, up_cell, up_locked),
        (c.lo_p, c.lo_isl, c.lo_li, lo_cell, lo_locked),
    ] {
        let taper = bangs_tip_taper(bangs, cell_s(cx, p, cell));
        let g = &mut part_grids[p][isl];
        if !locked {
            g.add_rigid(li, lam_rig, rigid);
        }
        if c.r_sway > MIN_SWAY_RATIO {
            g.add_sway(li, lam_sway * c.r_sway * taper, sway, from_seam);
        }
    }
}
