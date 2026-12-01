//! Screened-Laplacian solve of one island on its own window of the solver grid.

use super::clamp_and_renormalize;
use super::context::{SolverCells, SolverContext};
use super::limits::{envelope_midpoint, upper_envelope, GridDims, LipschitzLimits};

/// SOR over-relaxation factor on the 2D solver grid.
const SOR_OMEGA: f64 = 1.60;
/// Iterations between two projections onto the limits.
const PROJECT_EVERY: usize = 40;
const PROJECT_ROUNDS: usize = 4;
const SMOOTH_ROUNDS: usize = 2;
/// Solver cells kept around an island's bounding box.
const ISLAND_MARGIN_CELLS: usize = 4;

/// Compact per-island 2D solver grid storing screened Laplacian springs, weights, and Lipschitz fields.
#[derive(Clone)]
pub(super) struct IslandGrid {
    pub(super) x0: usize,
    pub(super) y0: usize,
    pub(super) gw: usize,
    pub(super) gh: usize,
    pub(super) active: Vec<bool>,
    pub(super) filled: Vec<bool>,
    pub(super) pinned_rigid: Vec<bool>,
    pub(super) lam_r: Vec<f64>,
    pub(super) rhs_r: Vec<[f64; 3]>,
    pub(super) lam_s: Vec<f64>,
    pub(super) rhs_s: Vec<[f64; 3]>,
    pub(super) seam_lam_s: Vec<f64>,
    pub(super) w: Vec<[f64; 6]>,
    pub(super) mean_w: [f64; 6],
    pub(super) seam_anchors: usize,
    pub(super) has_lower_seam: bool,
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

    /// One grid per island of every solved part (empty for the others).
    pub(super) fn for_parts(cx: &SolverContext) -> Vec<Vec<IslandGrid>> {
        cx.islands
            .iter()
            .enumerate()
            .map(|(p, pi)| {
                if !cx.solved[p] {
                    return Vec::new();
                }
                if pi.islands.is_empty() {
                    return vec![IslandGrid::new(0, 0, 1, 1, vec![true])];
                }
                (0..pi.islands.len())
                    .map(|ii| IslandGrid::for_island(cx, p, ii))
                    .collect()
            })
            .collect()
    }

    /// The island's window with eye-core pins and head locks already set.
    fn for_island(cx: &SolverContext, p: usize, ii: usize) -> Self {
        let cells = &cx.cells;
        let (pi, role) = (&cx.islands[p], cx.roles[p]);
        let isl = &pi.islands[ii];
        let x0 = (isl.bbox_px[0] / cells.step).saturating_sub(ISLAND_MARGIN_CELLS);
        let y0 = (isl.bbox_px[1] / cells.step).saturating_sub(ISLAND_MARGIN_CELLS);
        let x1 = (isl.bbox_px[2] / cells.step + ISLAND_MARGIN_CELLS).min(cells.gw - 1);
        let y1 = (isl.bbox_px[3] / cells.step + ISLAND_MARGIN_CELLS).min(cells.gh - 1);
        let (gw, gh) = (x1 - x0 + 1, y1 - y0 + 1);
        let mut active = vec![false; gw * gh];
        for (gx, gy) in cells.island_cells(pi, isl) {
            active[(gy.clamp(y0, y1) - y0) * gw + (gx.clamp(x0, x1) - x0)] = true;
        }
        let mut grid = IslandGrid::new(x0, y0, gw, gh, active);
        for li in 0..gw * gh {
            if !grid.active[li] {
                continue;
            }
            let (gx, gy) = grid.global(li);
            grid.pinned_rigid[li] = cx.is_eye_core_at(role, cells.center(gx, gy), gx, gy);
        }
        grid
    }

    /// Global cell of a local index.
    #[inline]
    pub(super) fn global(&self, li: usize) -> (usize, usize) {
        (self.x0 + li % self.gw, self.y0 + li / self.gw)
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
    pub(super) fn active_at_global(&self, gx: usize, gy: usize) -> Option<usize> {
        self.contains_global(gx, gy).filter(|&li| self.active[li])
    }

    pub(super) fn nearest_active_local(&self, gx: usize, gy: usize, max_r: isize) -> Option<usize> {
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
    pub(super) fn add_rigid(&mut self, li: usize, lam: f64, target: [f64; 3]) {
        if lam <= 0.0 || !self.active[li] {
            return;
        }
        self.lam_r[li] += lam;
        for (dst, &src) in self.rhs_r[li].iter_mut().zip(&target) {
            *dst += lam * src;
        }
    }

    #[inline]
    pub(super) fn add_sway(&mut self, li: usize, lam: f64, target: [f64; 3], from_seam: bool) {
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

    fn dims(&self, cells: &SolverCells) -> GridDims {
        GridDims {
            x0: self.x0,
            y0: self.y0,
            gw: self.gw,
            gh: self.gh,
            sgw: cells.gw,
        }
    }

    fn has_pin(&self) -> bool {
        self.active
            .iter()
            .zip(&self.pinned_rigid)
            .any(|(&a, &p)| a && p)
    }

    /// Torso and neck channels onto the rigid limits. With eye-core pins the pinned cells are fixed
    /// at zero and only the upper envelope applies.
    fn limit_rigid(
        &mut self,
        over: &[bool],
        limits: &LipschitzLimits,
        dims: GridDims,
        rounds: usize,
        has_pin: bool,
    ) {
        let limit = |a, b, step| limits.rig(a, b, step);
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
                upper_envelope(&mut vals, over, dims, rounds, limit);
                for (i, row) in self.w.iter_mut().enumerate() {
                    if over[i] {
                        row[c] = vals[i].clamp(0.0, 1.0);
                    }
                }
            } else {
                let vals: Vec<f64> = self.w.iter().map(|row| row[c]).collect();
                let mid = envelope_midpoint(vals, over, dims, rounds, limit);
                for (i, row) in self.w.iter_mut().enumerate() {
                    if over[i] {
                        row[c] = mid(i);
                    }
                }
            }
        }
    }

    /// Head weight = what neck and torso leave.
    fn reconstruct_head(&mut self, over: &[bool]) {
        for (i, row) in self.w.iter_mut().enumerate() {
            if !over[i] {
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
    }

    fn renormalize(&mut self, over: &[bool]) {
        for (i, w) in self.w.iter_mut().enumerate() {
            if over[i] {
                clamp_and_renormalize(w);
            }
        }
    }

    /// Projects every channel onto its limits over the given cells.
    fn project_onto_limits(
        &mut self,
        over: &[bool],
        limits: &LipschitzLimits,
        cells: &SolverCells,
        rounds: usize,
    ) {
        let dims = self.dims(cells);
        let has_pin = self.has_pin();
        self.limit_rigid(over, limits, dims, rounds, has_pin);
        self.reconstruct_head(over);
        for c in 3..6 {
            let vals: Vec<f64> = self.w.iter().map(|row| row[c]).collect();
            let mid = envelope_midpoint(vals, over, dims, rounds, |a, b, step| {
                limits.sway(a, b, step)
            });
            for (i, row) in self.w.iter_mut().enumerate() {
                if over[i] {
                    row[c] = mid(i);
                }
            }
        }
        self.renormalize(over);
    }

    /// Enforces global Lipschitz bounds over all `filled` cells (bridging narrow non-convex slits
    /// after extrapolation), applies 1 pass of 3x3 Gaussian smoothing, and re-enforces any
    /// rigid eye-core Lipschitz upper bound.
    pub(super) fn smooth_filled_grid(&mut self, limits: &LipschitzLimits, cells: &SolverCells) {
        if self.gw <= 1 && self.gh <= 1 {
            return;
        }
        let filled = self.filled.clone();
        self.project_onto_limits(&filled, limits, cells, SMOOTH_ROUNDS);
        self.blur_filled();
        if self.has_pin() {
            let dims = self.dims(cells);
            self.limit_rigid(&filled, limits, dims, SMOOTH_ROUNDS, true);
            self.reconstruct_head(&filled);
            self.renormalize(&filled);
        }
    }

    /// One pass of separable-weight 3x3 Gaussian filter `[1,3,1] x [1,3,1]`; pins keep their rigid weights.
    fn blur_filled(&mut self) {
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

    /// SOR iterations with a periodic projection onto the limits.
    pub(super) fn solve_sor_lipschitz(
        &mut self,
        limits: &LipschitzLimits,
        cells: &SolverCells,
        iters: usize,
    ) {
        if self.gw == 0 || self.gh == 0 {
            return;
        }
        let active = self.active.clone();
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
                                self.w[i][c] = ((1.0 - SOR_OMEGA) * self.w[i][c] + SOR_OMEGA * gs)
                                    .clamp(0.0, 1.0);
                            }
                        }
                    }
                    let denom_s = deg + self.lam_s[i];
                    if denom_s > 1e-9 {
                        let inv = 1.0 / denom_s;
                        for c in 0..3 {
                            let gs = (sum[3 + c] + self.rhs_s[i][c]) * inv;
                            self.w[i][3 + c] = ((1.0 - SOR_OMEGA) * self.w[i][3 + c]
                                + SOR_OMEGA * gs)
                                .clamp(0.0, 1.0);
                        }
                    }
                }
            }
            if (it + 1) % PROJECT_EVERY == 0 {
                self.project_onto_limits(&active, limits, cells, PROJECT_ROUNDS);
            }
        }
        self.project_onto_limits(&active, limits, cells, PROJECT_ROUNDS);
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
    pub(super) fn extrapolate_outside(&mut self, smooth_iters: usize) {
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

    pub(super) fn sample_bilinear(&self, x_px: f64, y_px: f64, s_step: usize) -> ([f64; 6], f64) {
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
