//! How fast weights may change across the solver grid: per-cell Lipschitz limits from the extreme
//! poses, and the Chamfer envelopes that enforce them.

use crate::core::SkinFrameContext;

use super::context::SolverCells;

/// Orthogonal displacement may exceed the aligned one by this ratio before it lowers the limit.
const ANISO_RATIO: f64 = 1.48;
/// Share of a cell that a rigid / sway weight step may displace.
const RIG_STEP_SHARE: f64 = 0.56;
const SWAY_STEP_SHARE: f64 = 0.42;
const RIG_STEP_RANGE: (f64, f64) = (1e-4, 0.082);
const SWAY_STEP_RANGE: (f64, f64) = (1e-4, 0.060);

/// Allowed weight change per solver cell (indexed by global cell).
pub(super) struct LipschitzLimits {
    rig_x: Vec<f64>,
    rig_y: Vec<f64>,
    sway: Vec<f64>,
}

impl LipschitzLimits {
    pub(super) fn from_poses(cells: &SolverCells, ctxs: &[SkinFrameContext]) -> Self {
        let n = cells.len();
        let mut d_max_ht_x = vec![0.0f64; n];
        let mut d_max_ht_y = vec![0.0f64; n];
        let mut d_max_sway = vec![0.0f64; n];
        for ctx in ctxs {
            for gy in 0..cells.gh {
                for gx in 0..cells.gw {
                    let b = ctx.eval_bases(cells.center(gx, gy));
                    let gi = cells.index(gx, gy);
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
        let step = cells.step as f64;
        let rig = |along: &[f64], across: &[f64]| -> Vec<f64> {
            along
                .iter()
                .zip(across)
                .map(|(&a, &b)| {
                    let d = a.max(b / ANISO_RATIO).max(1.0);
                    (RIG_STEP_SHARE * step / d).clamp(RIG_STEP_RANGE.0, RIG_STEP_RANGE.1)
                })
                .collect()
        };
        Self {
            rig_x: rig(&d_max_ht_x, &d_max_ht_y),
            rig_y: rig(&d_max_ht_y, &d_max_ht_x),
            sway: d_max_sway
                .iter()
                .map(|&d| {
                    (SWAY_STEP_SHARE * step / d.max(1.0))
                        .clamp(SWAY_STEP_RANGE.0, SWAY_STEP_RANGE.1)
                })
                .collect(),
        }
    }

    /// Rigid channels: axis-aligned limits; a diagonal step uses the larger one so that oblique
    /// ramps never compound orthogonal displacement bounds.
    #[inline]
    pub(super) fn rig(&self, a: usize, b: usize, step: Step) -> f64 {
        match step {
            Step::Horizontal => self.rig_x[a].min(self.rig_x[b]),
            Step::Vertical => self.rig_y[a].min(self.rig_y[b]),
            Step::Diagonal => self.rig_x[a]
                .min(self.rig_x[b])
                .max(self.rig_y[a].min(self.rig_y[b])),
        }
    }

    /// Sway channels: isotropic limit scaled by the step length.
    #[inline]
    pub(super) fn sway(&self, a: usize, b: usize, step: Step) -> f64 {
        let scale = if step == Step::Diagonal {
            std::f64::consts::SQRT_2
        } else {
            1.0
        };
        scale * self.sway[a].min(self.sway[b])
    }
}

/// Direction between two neighbouring cells.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Step {
    Horizontal,
    Vertical,
    Diagonal,
}

/// Placement of an island grid on the global solver grid.
#[derive(Clone, Copy)]
pub(super) struct GridDims {
    pub x0: usize,
    pub y0: usize,
    pub gw: usize,
    pub gh: usize,
    pub sgw: usize,
}

/// Forward + backward 8-connected Chamfer sweeps; `relax(vals, cell, neighbour, limit)` runs on every
/// active edge.
fn chamfer_sweeps(
    vals: &mut [f64],
    active: &[bool],
    dims: GridDims,
    rounds: usize,
    limit: impl Fn(usize, usize, Step) -> f64,
    relax: impl Fn(&mut f64, f64, f64),
) {
    use Step::{Diagonal, Horizontal, Vertical};
    let GridDims {
        x0,
        y0,
        gw,
        gh,
        sgw,
    } = dims;
    let visit = |vals: &mut [f64], li: usize, nb: usize, g_li: usize, g_nb: usize, step: Step| {
        if active[nb] {
            let from = vals[nb];
            relax(&mut vals[li], from, limit(g_li, g_nb, step));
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
                    visit(vals, li, li - 1, g_li, g_li - 1, Horizontal);
                }
                if ly > 0 {
                    visit(vals, li, li - gw, g_li, g_li - sgw, Vertical);
                    if lx > 0 {
                        visit(vals, li, li - gw - 1, g_li, g_li - sgw - 1, Diagonal);
                    }
                    if lx + 1 < gw {
                        visit(vals, li, li - gw + 1, g_li, g_li - sgw + 1, Diagonal);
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
                    visit(vals, li, li + 1, g_li, g_li + 1, Horizontal);
                }
                if ly + 1 < gh {
                    visit(vals, li, li + gw, g_li, g_li + sgw, Vertical);
                    if lx + 1 < gw {
                        visit(vals, li, li + gw + 1, g_li, g_li + sgw + 1, Diagonal);
                    }
                    if lx > 0 {
                        visit(vals, li, li + gw - 1, g_li, g_li + sgw - 1, Diagonal);
                    }
                }
            }
        }
    }
}

/// Lowers values until `vals[p] <= vals[q] + limit(p, q)` on all active edges.
pub(super) fn upper_envelope(
    vals: &mut [f64],
    active: &[bool],
    dims: GridDims,
    rounds: usize,
    limit: impl Fn(usize, usize, Step) -> f64,
) {
    chamfer_sweeps(vals, active, dims, rounds, limit, |v, from, lim| {
        let cap = from + lim;
        if cap < *v {
            *v = cap;
        }
    });
}

/// Raises values until `vals[p] >= vals[q] - limit(p, q)` on all active edges.
pub(super) fn lower_envelope(
    vals: &mut [f64],
    active: &[bool],
    dims: GridDims,
    rounds: usize,
    limit: impl Fn(usize, usize, Step) -> f64,
) {
    chamfer_sweeps(vals, active, dims, rounds, limit, |v, from, lim| {
        let floor = from - lim;
        if floor > *v {
            *v = floor;
        }
    });
}

/// Midpoint of both envelopes: the closest field to `vals` that keeps every limit.
pub(super) fn envelope_midpoint(
    vals: Vec<f64>,
    active: &[bool],
    dims: GridDims,
    rounds: usize,
    limit: impl Fn(usize, usize, Step) -> f64 + Copy,
) -> impl Fn(usize) -> f64 {
    let mut upper = vals;
    let mut lower = upper.clone();
    upper_envelope(&mut upper, active, dims, rounds, limit);
    lower_envelope(&mut lower, active, dims, rounds, limit);
    move |i| (0.5 * (upper[i] + lower[i])).clamp(0.0, 1.0)
}
