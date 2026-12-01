//! v0.3 Connected Islands, Seam Underlap Budget `U(b)`, and Per-Island Hair Geodesics.
//!
//! Operates on a working grid (`step` chosen so `max(w, h) / step <= 512`) over `alpha > 0`
//! effective part masks:
//! - [`extract_part_islands`] / [`extract_islands_for_mask`]: 8-connected components with small
//!   speck merging (`pixel_count < 16` within `<= 6px`) and deterministic top-to-bottom ordering.
//! - [`measure_seam_underlap_budget`]: measures authored underlap `U(b)` via inside Chamfer
//!   distance and dynamic max basis relative displacement `D_base(b)` over representative
//!   extreme poses from `seams::pose_envelope()`, yielding required coupling ratio `r(b)`.
//! - [`compute_hair_geodesic`]: 4-connected per-island geodesic distance `s in [0, 1]` seeded
//!   from top scalp pixels and face-adjacent root pixels.

use std::collections::{BTreeMap, HashMap, VecDeque};

use glam::DVec2;
use serde::Serialize;

use crate::core::{
    infer_part_role, HeadFrame, Landmarks, PartRole, Point, Pose, SkinBases, SkinFrameContext,
};
use crate::rig::seams::{pose_envelope, SeamGraph};

/// Safety margin factor on authored underlap `U(b)` (matches Arch A `alpha = 0.75`).
pub const UNDERLAP_SAFETY_ALPHA: f64 = 0.75;
/// Tiny speckles strictly below this full-res pixel count merge into a sibling within `6px`.
const TINY_SPECK_MAX_PX: usize = 16;
/// Maximum Euclidean distance (full-res px) for merging a tiny speck into a sibling island.
const SPECK_MERGE_DIST_PX: f64 = 6.0;
/// Maximum boundary samples evaluated per seam for `U(b)` and Robin spring snapping.
const MAX_BUDGET_SAMPLES_PER_SEAM: usize = 512;

/// Chooses the working-grid step so `max(w, h) / step <= 512` (`<=512 -> 1`, `<=1024 -> 2`, `<=2048 -> 4`).
#[inline]
pub fn grid_step_for(w: usize, h: usize) -> usize {
    let m = w.max(h);
    if m <= 512 {
        1
    } else {
        m.div_ceil(512)
    }
}

/// One 8-connected alpha island of a part.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PartIsland {
    pub island_id: u16,
    pub part_id: String,
    /// Full-resolution inclusive bounding box `[min_x, min_y, max_x, max_y]`.
    pub bbox_px: [usize; 4],
    /// Full-resolution `alpha > 0` pixel count inside this island.
    pub pixel_count: usize,
    /// Full-resolution centroid of `alpha > 0` pixels.
    pub centroid: Point,
    /// Per-island occupancy grid (`1` where this island is active, `0` otherwise), `gw * gh`.
    #[serde(skip)]
    pub grid_labels: Vec<u16>,
    pub w: usize,
    pub h: usize,
    pub step: usize,
}

/// All connected islands extracted for one layer, plus fast pixel-to-island lookup.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PartIslands {
    pub part_id: String,
    pub islands: Vec<PartIsland>,
    /// Working grid labels (`0` = background, `island_id + 1` = active island), size `gw * gh`.
    #[serde(skip)]
    pub grid_labels: Vec<u16>,
    pub w: usize,
    pub h: usize,
    pub gw: usize,
    pub gh: usize,
    pub step: usize,
}

impl PartIslands {
    /// Direct pixel-coordinate lookup at integer pixel `(x, y)` on the working grid.
    #[inline]
    pub fn island_at_px(&self, x: usize, y: usize) -> Option<u16> {
        if self.gw == 0 || self.gh == 0 || x >= self.w || y >= self.h {
            return None;
        }
        let gx = (x / self.step).min(self.gw - 1);
        let gy = (y / self.step).min(self.gh - 1);
        let lbl = self.grid_labels[gy * self.gw + gx];
        if lbl > 0 {
            Some(lbl - 1)
        } else {
            None
        }
    }

    /// Looks up the island ID at canvas coordinate `(x, y)` (searches nearby cells for B4 edge margin vertices).
    pub fn island_at(&self, x: f64, y: f64) -> Option<u16> {
        if self.islands.is_empty() || self.gw == 0 || self.gh == 0 {
            return None;
        }
        if self.islands.len() == 1 {
            return Some(self.islands[0].island_id);
        }
        let ix = (x.floor() as isize).clamp(0, self.w as isize - 1) as usize;
        let iy = (y.floor() as isize).clamp(0, self.h as isize - 1) as usize;
        let gx = (ix / self.step).min(self.gw - 1);
        let gy = (iy / self.step).min(self.gh - 1);
        let direct = self.grid_labels[gy * self.gw + gx];
        if direct > 0 {
            return Some(direct - 1);
        }
        let max_r = 6usize.div_ceil(self.step).max(2) as isize;
        let mut best: Option<(f64, u16)> = None;
        for r in 1..=max_r {
            let y0 = (gy as isize - r).max(0) as usize;
            let y1 = (gy as isize + r).min(self.gh as isize - 1) as usize;
            let x0 = (gx as isize - r).max(0) as usize;
            let x1 = (gx as isize + r).min(self.gw as isize - 1) as usize;
            for ny in y0..=y1 {
                for nx in x0..=x1 {
                    let lbl = self.grid_labels[ny * self.gw + nx];
                    if lbl == 0 {
                        continue;
                    }
                    let cx = (nx * self.step) as f64 + self.step as f64 * 0.5;
                    let cy = (ny * self.step) as f64 + self.step as f64 * 0.5;
                    let d2 = (cx - x) * (cx - x) + (cy - y) * (cy - y);
                    if best.is_none_or(|(bd2, _)| d2 < bd2) {
                        best = Some((d2, lbl - 1));
                    }
                }
            }
            if let Some((_, id)) = best {
                return Some(id);
            }
        }
        // Fallback: closest island centroid/bbox.
        self.islands
            .iter()
            .min_by(|a, b| {
                let da = (a.centroid.x - x).hypot(a.centroid.y - y);
                let db = (b.centroid.x - x).hypot(b.centroid.y - y);
                da.total_cmp(&db)
            })
            .map(|isl| isl.island_id)
    }

    /// Boolean grid (`alpha > 0` at working resolution).
    pub fn active_grid(&self) -> Vec<bool> {
        self.grid_labels.iter().map(|&l| l > 0).collect()
    }
}

#[derive(Clone, Debug)]
struct RawCompStats {
    min_x: usize,
    min_y: usize,
    max_x: usize,
    max_y: usize,
    count: usize,
    sum_x: f64,
    sum_y: f64,
}

impl Default for RawCompStats {
    fn default() -> Self {
        Self {
            min_x: usize::MAX,
            min_y: usize::MAX,
            max_x: 0,
            max_y: 0,
            count: 0,
            sum_x: 0.0,
            sum_y: 0.0,
        }
    }
}

fn uf_find(parent: &mut [usize], mut x: usize) -> usize {
    while parent[x] != x {
        parent[x] = parent[parent[x]];
        x = parent[x];
    }
    x
}

/// Extracts 8-connected alpha islands (`alpha > 0`) for one layer mask.
pub fn extract_islands_for_mask(part_id: &str, mask: &[u8], w: usize, h: usize) -> PartIslands {
    if w == 0 || h == 0 || mask.len() < w * h {
        return PartIslands {
            part_id: part_id.to_string(),
            islands: Vec::new(),
            grid_labels: Vec::new(),
            w,
            h,
            gw: 0,
            gh: 0,
            step: 1,
        };
    }
    let step = grid_step_for(w, h);
    let gw = w.div_ceil(step);
    let gh = h.div_ceil(step);
    let mut active = vec![false; gw * gh];
    for y in 0..h {
        let gy = y / step;
        let row = y * w;
        let grow = gy * gw;
        for x in 0..w {
            if mask[row + x] > 0 {
                active[grow + x / step] = true;
            }
        }
    }

    // 1. 8-connected BFS on the working grid.
    let mut raw_labels = vec![0usize; gw * gh];
    let mut raw_count = 0usize;
    let mut q = VecDeque::new();
    for sy in 0..gh {
        for sx in 0..gw {
            let start = sy * gw + sx;
            if !active[start] || raw_labels[start] != 0 {
                continue;
            }
            raw_count += 1;
            raw_labels[start] = raw_count;
            q.push_back((sx, sy));
            while let Some((x, y)) = q.pop_front() {
                for dy in -1..=1isize {
                    let ny = y as isize + dy;
                    if ny < 0 || ny >= gh as isize {
                        continue;
                    }
                    for dx in -1..=1isize {
                        if dx == 0 && dy == 0 {
                            continue;
                        }
                        let nx = x as isize + dx;
                        if nx < 0 || nx >= gw as isize {
                            continue;
                        }
                        let ni = ny as usize * gw + nx as usize;
                        if active[ni] && raw_labels[ni] == 0 {
                            raw_labels[ni] = raw_count;
                            q.push_back((nx as usize, ny as usize));
                        }
                    }
                }
            }
        }
    }

    if raw_count == 0 {
        return PartIslands {
            part_id: part_id.to_string(),
            islands: Vec::new(),
            grid_labels: vec![0u16; gw * gh],
            w,
            h,
            gw,
            gh,
            step,
        };
    }

    // 2. Gather exact full-resolution counts and bounding boxes per raw component.
    let mut raw_stats = vec![RawCompStats::default(); raw_count + 1];
    for y in 0..h {
        let gy = y / step;
        let row = y * w;
        let grow = gy * gw;
        for x in 0..w {
            if mask[row + x] == 0 {
                continue;
            }
            let lbl = raw_labels[grow + x / step];
            if lbl == 0 {
                continue;
            }
            let st = &mut raw_stats[lbl];
            st.min_x = st.min_x.min(x);
            st.min_y = st.min_y.min(y);
            st.max_x = st.max_x.max(x);
            st.max_y = st.max_y.max(y);
            st.count += 1;
            st.sum_x += x as f64 + 0.5;
            st.sum_y += y as f64 + 0.5;
        }
    }

    // 3. Merge tiny isolated noise specks (< 16 full-res px) into nearest sibling within <= 6px.
    let mut parent: Vec<usize> = (0..=raw_count).collect();
    if raw_count > 1 {
        let max_d2 = SPECK_MERGE_DIST_PX * SPECK_MERGE_DIST_PX;
        let rad = SPECK_MERGE_DIST_PX.ceil() as isize;
        for lbl in 1..=raw_count {
            if raw_stats[lbl].count == 0 || raw_stats[lbl].count >= TINY_SPECK_MAX_PX {
                continue;
            }
            let st = &raw_stats[lbl];
            let mut best_major: Option<(f64, usize)> = None;
            let mut best_any: Option<(f64, usize)> = None;
            let sy0 = st.min_y;
            let sy1 = st.max_y;
            let sx0 = st.min_x;
            let sx1 = st.max_x;
            for py in sy0..=sy1 {
                for px in sx0..=sx1 {
                    if mask[py * w + px] == 0 {
                        continue;
                    }
                    let my_lbl = raw_labels[(py / step) * gw + (px / step)];
                    if my_lbl != lbl {
                        continue;
                    }
                    let ny0 = (py as isize - rad).max(0) as usize;
                    let ny1 = (py as isize + rad).min(h as isize - 1) as usize;
                    let nx0 = (px as isize - rad).max(0) as usize;
                    let nx1 = (px as isize + rad).min(w as isize - 1) as usize;
                    for ny in ny0..=ny1 {
                        let dy = (ny as f64) - (py as f64);
                        for nx in nx0..=nx1 {
                            if mask[ny * w + nx] == 0 {
                                continue;
                            }
                            let other_raw = raw_labels[(ny / step) * gw + (nx / step)];
                            if other_raw == 0 || other_raw == lbl {
                                continue;
                            }
                            let other_root = uf_find(&mut parent, other_raw);
                            if other_root == uf_find(&mut parent, lbl) {
                                continue;
                            }
                            let dx = (nx as f64) - (px as f64);
                            let d2 = dx * dx + dy * dy;
                            if d2 > max_d2 + 1e-6 {
                                continue;
                            }
                            let is_major = raw_stats[other_root].count >= TINY_SPECK_MAX_PX;
                            if is_major {
                                if best_major.is_none_or(|(bd2, _)| d2 < bd2) {
                                    best_major = Some((d2, other_root));
                                }
                            } else if best_any.is_none_or(|(bd2, _)| d2 < bd2) {
                                best_any = Some((d2, other_root));
                            }
                        }
                    }
                }
            }
            if let Some((_, target)) = best_major.or(best_any) {
                let r_lbl = uf_find(&mut parent, lbl);
                let r_tgt = uf_find(&mut parent, target);
                if r_lbl != r_tgt {
                    parent[r_lbl] = r_tgt;
                }
            }
        }
    }

    // Resolve all roots and recompute merged full-resolution stats.
    let mut merged_stats: BTreeMap<usize, RawCompStats> = BTreeMap::new();
    for cell in &mut raw_labels {
        if *cell != 0 {
            *cell = uf_find(&mut parent, *cell);
        }
    }
    for y in 0..h {
        let gy = y / step;
        let row = y * w;
        let grow = gy * gw;
        for x in 0..w {
            if mask[row + x] == 0 {
                continue;
            }
            let root = raw_labels[grow + x / step];
            if root == 0 {
                continue;
            }
            let st = merged_stats.entry(root).or_default();
            st.min_x = st.min_x.min(x);
            st.min_y = st.min_y.min(y);
            st.max_x = st.max_x.max(x);
            st.max_y = st.max_y.max(y);
            st.count += 1;
            st.sum_x += x as f64 + 0.5;
            st.sum_y += y as f64 + 0.5;
        }
    }

    // 4. Deterministic ordering (top-to-bottom, left-to-right).
    let mut ordered: Vec<(usize, RawCompStats)> = merged_stats.into_iter().collect();
    ordered.sort_by_key(|(_, s)| (s.min_y, s.min_x, s.max_y, s.max_x));

    let mut root_to_id: HashMap<usize, u16> = HashMap::with_capacity(ordered.len());
    let mut islands = Vec::with_capacity(ordered.len());
    for (idx, (root, st)) in ordered.into_iter().enumerate() {
        let island_id = idx as u16;
        root_to_id.insert(root, island_id);
        islands.push(PartIsland {
            island_id,
            part_id: part_id.to_string(),
            bbox_px: [st.min_x, st.min_y, st.max_x, st.max_y],
            pixel_count: st.count,
            centroid: Point {
                x: st.sum_x / st.count.max(1) as f64,
                y: st.sum_y / st.count.max(1) as f64,
            },
            grid_labels: vec![0u16; gw * gh],
            w,
            h,
            step,
        });
    }

    let mut grid_labels = vec![0u16; gw * gh];
    for (i, &root) in raw_labels.iter().enumerate() {
        if root == 0 {
            continue;
        }
        if let Some(&id) = root_to_id.get(&root) {
            grid_labels[i] = id + 1;
            islands[id as usize].grid_labels[i] = 1;
        }
    }

    PartIslands {
        part_id: part_id.to_string(),
        islands,
        grid_labels,
        w,
        h,
        gw,
        gh,
        step,
    }
}

/// Extracts 8-connected alpha islands for every ordered layer (`ids`, `effective_masks`).
pub fn extract_part_islands(
    ids: &[String],
    effective_masks: &[Vec<u8>],
    w: usize,
    h: usize,
) -> Vec<PartIslands> {
    ids.iter()
        .zip(effective_masks)
        .map(|(id, mask)| extract_islands_for_mask(id, mask, w, h))
        .collect()
}

/// Two-pass 3-4 (`1.0`, `1.414`) inside Chamfer distance on `active` (`0.0` outside `active`).
/// An active cell directly bordering the exterior (`!active` or grid border) receives distance `1.0`.
pub fn chamfer_dist_inside(active: &[bool], gw: usize, gh: usize) -> Vec<f32> {
    let n = gw * gh;
    if n == 0 {
        return Vec::new();
    }
    let inf = 1e6f32;
    let d1 = 1.0f32;
    let d2 = std::f32::consts::SQRT_2;
    let mut dist: Vec<f32> = active.iter().map(|&a| if a { inf } else { 0.0 }).collect();

    for y in 0..gh {
        for x in 0..gw {
            let i = y * gw + x;
            if !active[i] {
                continue;
            }
            let mut d = dist[i];
            if x == 0 || y == 0 {
                d = d.min(d1);
            }
            if x > 0 {
                d = d.min(dist[i - 1] + d1);
            }
            if y > 0 {
                d = d.min(dist[i - gw] + d1);
                if x > 0 {
                    d = d.min(dist[i - gw - 1] + d2);
                }
                if x + 1 < gw {
                    d = d.min(dist[i - gw + 1] + d2);
                }
            }
            dist[i] = d;
        }
    }

    for y in (0..gh).rev() {
        for x in (0..gw).rev() {
            let i = y * gw + x;
            if !active[i] {
                continue;
            }
            let mut d = dist[i];
            if x + 1 == gw || y + 1 == gh {
                d = d.min(d1);
            }
            if x + 1 < gw {
                d = d.min(dist[i + 1] + d1);
            }
            if y + 1 < gh {
                d = d.min(dist[i + gw] + d1);
                if x > 0 {
                    d = d.min(dist[i + gw - 1] + d2);
                }
                if x + 1 < gw {
                    d = d.min(dist[i + gw + 1] + d2);
                }
            }
            dist[i] = d;
        }
    }
    dist
}

/// Samples the authored inside underlap `U(b)` in full-resolution pixels at canvas point `p`.
#[inline]
fn sample_underlap_px(dist_cells: &[f32], gw: usize, gh: usize, step: usize, p: Point) -> f64 {
    if gw == 0 || gh == 0 {
        return 0.0;
    }
    let gx = ((p.x / step as f64).floor() as isize).clamp(0, gw as isize - 1) as usize;
    let gy = ((p.y / step as f64).floor() as isize).clamp(0, gh as isize - 1) as usize;
    let d_cell = dist_cells[gy * gw + gx];
    ((d_cell - 1.0).max(0.0) * step as f32) as f64
}

/// Fast representative subset (~20-24 extreme poses) from `seams::pose_envelope()` covering
/// `opp3`, `same3`, `angleZ=±30`, `bodyAngle=±10`, `breath=1`, and `hairSign=±1`. Never shrinks `PARAM_DEFS`.
pub fn representative_extreme_poses() -> Vec<Pose> {
    const NAMES: &[&str] = &[
        "angleX=-30",
        "angleX=30",
        "angleY=-30",
        "angleY=30",
        "angleZ=-30",
        "angleZ=30",
        "bodyAngleX=-10",
        "bodyAngleX=10",
        "bodyAngleZ=-10",
        "bodyAngleZ=10",
        "breath=1",
        "hairSide=1",
        "hairSide=-1",
        "hairBack=1",
        "hairBack=-1",
        "opp3:head+++/breath1",
        "opp3:head++-/breath1",
        "opp3:head+-+/breath1",
        "opp3:head--+/breath1",
        "opp3:head---/breath1",
        "same3:head+-+/breath1",
        "same3:head--+/breath1",
        "hairSign:+++",
        "hairSign:---",
        "hairSign:+-+",
        "hairSign:-+-",
        "headHairBody:head++/hair-",
        "headHairBody:head--/hair+",
    ];
    let env = &pose_envelope().poses;
    NAMES
        .iter()
        .filter_map(|&name| env.iter().find(|p| p.name == name).map(|p| p.pose.clone()))
        .collect()
}

/// Evaluates a role's uncoupled nominal position from the 6 skin bases.
#[inline]
fn role_basis_pos(role: PartRole, b: &SkinBases) -> DVec2 {
    match role {
        PartRole::Neck => b.neck,
        PartRole::Body | PartRole::Clothes | PartRole::Hands => b.torso,
        PartRole::HairFront => b.head + b.d_front,
        PartRole::HairSideL | PartRole::HairSideR => b.head + b.d_side,
        PartRole::HairBack => b.head + b.d_back,
        PartRole::Hat => b.head + b.d_front * 0.18,
        PartRole::Accessory => b.head + b.d_front * 0.45,
        _ => b.head,
    }
}

/// Evaluates a role's sway vector relative to `head` from the 6 skin bases.
#[inline]
fn role_sway_vec(role: PartRole, b: &SkinBases) -> DVec2 {
    match role {
        PartRole::HairFront => b.d_front,
        PartRole::HairSideL | PartRole::HairSideR => b.d_side,
        PartRole::HairBack => b.d_back,
        PartRole::Hat => b.d_front * 0.18,
        PartRole::Accessory => b.d_front * 0.45,
        _ => DVec2::ZERO,
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeamBudgetSample {
    pub point: Point,
    pub underlap_px: f64,
    pub d_base_px: f64,
    pub d_max_all_px: f64,
    pub d_sway_px: f64,
    pub coupling_ratio: f64,
    pub sway_coupling_ratio: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeamUnderlapEntry {
    pub upper: usize,
    pub lower: usize,
    pub upper_id: String,
    pub lower_id: String,
    pub upper_role: PartRole,
    pub lower_role: PartRole,
    #[serde(skip)]
    pub samples: Vec<SeamBudgetSample>,
    pub min_underlap_px: f64,
    pub median_underlap_px: f64,
    pub max_d_base_px: f64,
    pub max_coupling_ratio: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeamUnderlapBudget {
    pub alpha: f64,
    pub entries: Vec<SeamUnderlapEntry>,
}

/// Computes `r(b)` from authored underlap `U(b)` and dynamic relative displacement `D(b)` with `alpha = 0.75`.
#[inline]
pub fn required_coupling_ratio(u_px: f64, d_px: f64, alpha: f64) -> f64 {
    if d_px <= alpha * u_px || d_px <= 1e-6 {
        0.0
    } else {
        (1.0 - (alpha * u_px) / d_px).clamp(0.0, 1.0)
    }
}

/// Measures authored underlap `U(b)`, dynamic `D_base(b)` over representative extreme poses,
/// and required coupling ratio `r(b)` (`alpha = 0.75`) for every seam in `graph`.
pub fn measure_seam_underlap_budget(
    graph: &SeamGraph,
    effective_masks: &[Vec<u8>],
    lm: &Landmarks,
    w: usize,
    h: usize,
) -> SeamUnderlapBudget {
    let step = grid_step_for(w, h);
    let gw = w.div_ceil(step);
    let gh = h.div_ceil(step);
    let extreme_poses = representative_extreme_poses();
    let frame_ctxs: Vec<SkinFrameContext> = extreme_poses
        .iter()
        .map(|p| SkinFrameContext::new(lm, p))
        .collect();

    // Parts of one role move on the same rigid basis, so a thin Z-band (`face_overlay`) is backed by
    // its siblings under the same upper part (`face`): the art below the edge is their union.
    let part_roles: BTreeMap<usize, PartRole> = graph
        .seams
        .iter()
        .flat_map(|s| [(s.upper, s.upper_role), (s.lower, s.lower_role)])
        .collect();
    let mut chamfer_cache: HashMap<Vec<usize>, Vec<f32>> = HashMap::new();
    let mut entries = Vec::with_capacity(graph.seams.len());

    for seam in &graph.seams {
        let support: Vec<usize> = part_roles
            .iter()
            .filter(|&(&p, &role)| p == seam.lower || (p < seam.upper && role == seam.lower_role))
            .map(|(&p, _)| p)
            .collect();
        let lower_dist = chamfer_cache.entry(support).or_insert_with_key(|support| {
            let mut active = vec![false; gw * gh];
            for mask in support.iter().map(|&p| &effective_masks[p]) {
                for y in 0..h {
                    let gy = y / step;
                    let row = y * w;
                    let grow = gy * gw;
                    for x in 0..w {
                        if mask[row + x] > 0 {
                            active[grow + x / step] = true;
                        }
                    }
                }
            }
            chamfer_dist_inside(&active, gw, gh)
        });

        let pts = seam.boundary_samples(MAX_BUDGET_SAMPLES_PER_SEAM);
        let mut samples = Vec::with_capacity(pts.len());
        let mut u_vals = Vec::with_capacity(pts.len());
        let mut max_d_base = 0.0f64;
        let mut max_r = 0.0f64;

        for &b in &pts {
            let u_px = sample_underlap_px(lower_dist, gw, gh, step, b);
            let mut d_base = 0.0f64;
            let mut d_sway = 0.0f64;
            let mut d_max_all = 0.0f64;

            for ctx in &frame_ctxs {
                let bases = ctx.eval_bases(b);
                let pu = role_basis_pos(seam.upper_role, &bases);
                let pl = role_basis_pos(seam.lower_role, &bases);
                d_base = d_base.max(pu.distance(pl));

                let su = role_sway_vec(seam.upper_role, &bases);
                let sl = role_sway_vec(seam.lower_role, &bases);
                d_sway = d_sway.max(su.distance(sl));

                let cands = [
                    bases.head,
                    bases.neck,
                    bases.torso,
                    bases.head + bases.d_front,
                    bases.head + bases.d_side,
                    bases.head + bases.d_back,
                ];
                for i in 0..cands.len() {
                    for j in (i + 1)..cands.len() {
                        d_max_all = d_max_all.max(cands[i].distance(cands[j]));
                    }
                }
            }

            let r = required_coupling_ratio(u_px, d_base, UNDERLAP_SAFETY_ALPHA);
            let r_sway = required_coupling_ratio(u_px, d_sway, UNDERLAP_SAFETY_ALPHA);
            max_d_base = max_d_base.max(d_base);
            max_r = max_r.max(r);
            u_vals.push(u_px);
            samples.push(SeamBudgetSample {
                point: b,
                underlap_px: u_px,
                d_base_px: d_base,
                d_max_all_px: d_max_all,
                d_sway_px: d_sway,
                coupling_ratio: r,
                sway_coupling_ratio: r_sway,
            });
        }

        u_vals.sort_by(|a, b| a.total_cmp(b));
        let min_u = u_vals.first().copied().unwrap_or(0.0);
        let med_u = if u_vals.is_empty() {
            0.0
        } else {
            u_vals[u_vals.len() / 2]
        };

        entries.push(SeamUnderlapEntry {
            upper: seam.upper,
            lower: seam.lower,
            upper_id: seam.upper_id.clone(),
            lower_id: seam.lower_id.clone(),
            upper_role: seam.upper_role,
            lower_role: seam.lower_role,
            samples,
            min_underlap_px: min_u,
            median_underlap_px: med_u,
            max_d_base_px: max_d_base,
            max_coupling_ratio: max_r,
        });
    }

    SeamUnderlapBudget {
        alpha: UNDERLAP_SAFETY_ALPHA,
        entries,
    }
}

/// Per-island normalized geodesic distance `s(p) in [0.0, 1.0]` on the working grid.
#[derive(Debug, Clone)]
pub struct IslandGeodesic {
    pub grid_s: Vec<f32>,
    pub w: usize,
    pub h: usize,
    pub gw: usize,
    pub gh: usize,
    pub step: usize,
}

impl IslandGeodesic {
    /// Looks up geodesic `s in [0.0, 1.0]` at canvas `(x, y)` (searches small ring if outside).
    pub fn s_at(&self, x: f64, y: f64) -> f32 {
        if self.gw == 0 || self.gh == 0 || self.grid_s.is_empty() {
            return 0.0;
        }
        let ix = (x.floor() as isize).clamp(0, self.w as isize - 1) as usize;
        let iy = (y.floor() as isize).clamp(0, self.h as isize - 1) as usize;
        let gx = (ix / self.step).min(self.gw - 1);
        let gy = (iy / self.step).min(self.gh - 1);
        let v = self.grid_s[gy * self.gw + gx];
        if v >= 0.0 {
            return v;
        }
        let max_r = 6usize.div_ceil(self.step).max(2) as isize;
        let mut best: Option<(f64, f32)> = None;
        for r in 1..=max_r {
            let y0 = (gy as isize - r).max(0) as usize;
            let y1 = (gy as isize + r).min(self.gh as isize - 1) as usize;
            let x0 = (gx as isize - r).max(0) as usize;
            let x1 = (gx as isize + r).min(self.gw as isize - 1) as usize;
            for ny in y0..=y1 {
                for nx in x0..=x1 {
                    let s = self.grid_s[ny * self.gw + nx];
                    if s < 0.0 {
                        continue;
                    }
                    let cx = (nx * self.step) as f64 + self.step as f64 * 0.5;
                    let cy = (ny * self.step) as f64 + self.step as f64 * 0.5;
                    let d2 = (cx - x) * (cx - x) + (cy - y) * (cy - y);
                    if best.is_none_or(|(bd2, _)| d2 < bd2) {
                        best = Some((d2, s));
                    }
                }
            }
            if let Some((_, s)) = best {
                return s;
            }
        }
        0.0
    }
}

/// Returns true if a part ID/role should receive per-island hair/hat/hairpin geodesic coordinates.
pub fn uses_hair_geodesic(id: &str) -> bool {
    let role = infer_part_role(id, None);
    matches!(
        role,
        PartRole::HairFront
            | PartRole::HairSideL
            | PartRole::HairSideR
            | PartRole::HairBack
            | PartRole::Hat
    ) || id.contains("hairpin")
        || id.contains("ribbon")
}

/// Computes 4-connected per-island geodesic distance normalized to `s(p) in [0.0, 1.0]`.
///
/// Seeds top scalp pixels inside each island (`<= max(12px, 0.15 * hh)` of island top) or
/// pixels 4-adjacent to `face`/`crown` above `chin.y`. Diagonal-only 8-connected bridges are
/// bridged cleanly so every cell of each island receives a valid `s in [0, 1]`.
pub fn compute_hair_geodesic(
    part_islands: &PartIslands,
    face_active: Option<&[bool]>,
    lm: &Landmarks,
) -> IslandGeodesic {
    let gw = part_islands.gw;
    let gh = part_islands.gh;
    let step = part_islands.step;
    let mut grid_s = vec![-1.0f32; gw * gh];
    if gw == 0 || gh == 0 || part_islands.islands.is_empty() {
        return IslandGeodesic {
            grid_s,
            w: part_islands.w,
            h: part_islands.h,
            gw,
            gh,
            step,
        };
    }
    let hf = HeadFrame::from_landmarks(lm, part_islands.w, part_islands.h);
    let max_scalp_band_px = (0.15 * hf.hh).max(12.0);
    let step_f = step as f64;
    let mut raw_dist = vec![-1.0f32; gw * gh];
    let mut q = VecDeque::new();

    for isl in &part_islands.islands {
        let lbl = isl.island_id + 1;
        let isl_h = (isl.bbox_px[3] - isl.bbox_px[1] + 1) as f64;
        let isl_band_px = max_scalp_band_px.min((isl_h * 0.25).max(step_f));
        let top_limit_y = isl.bbox_px[1] as f64 + isl_band_px;
        q.clear();
        let gx0 = isl.bbox_px[0] / step;
        let gx1 = (isl.bbox_px[2] / step).min(gw - 1);
        let gy0 = isl.bbox_px[1] / step;
        let gy1 = (isl.bbox_px[3] / step).min(gh - 1);

        for gy in gy0..=gy1 {
            let py = gy as f64 * step_f + step_f * 0.5;
            for gx in gx0..=gx1 {
                let idx = gy * gw + gx;
                if part_islands.grid_labels[idx] != lbl {
                    continue;
                }
                let px = gx as f64 * step_f + step_f * 0.5;
                let near_top = py <= top_limit_y;
                let near_crown = isl_h >= max_scalp_band_px * 1.5
                    && (px - lm.crown.x).hypot(py - lm.crown.y) <= isl_band_px;
                let adj_face = isl_h >= max_scalp_band_px * 1.5
                    && py <= lm.chin.y
                    && face_active.is_some_and(|fa| {
                        (gx > 0 && fa[idx - 1])
                            || (gx + 1 < gw && fa[idx + 1])
                            || (gy > 0 && fa[idx - gw])
                            || (gy + 1 < gh && fa[idx + gw])
                    });
                if near_top || near_crown || adj_face {
                    raw_dist[idx] = 0.0;
                    q.push_back((gx, gy));
                }
            }
        }
        // Fallback seed: top-most cell of island if none matched above.
        if q.is_empty() {
            'outer: for gy in gy0..=gy1 {
                for gx in gx0..=gx1 {
                    let idx = gy * gw + gx;
                    if part_islands.grid_labels[idx] == lbl {
                        raw_dist[idx] = 0.0;
                        q.push_back((gx, gy));
                        break 'outer;
                    }
                }
            }
        }

        loop {
            while let Some((x, y)) = q.pop_front() {
                let nd = raw_dist[y * gw + x] + step as f32;
                for (dx, dy) in [(-1isize, 0isize), (1, 0), (0, -1), (0, 1)] {
                    let nx = x as isize + dx;
                    let ny = y as isize + dy;
                    if nx < 0 || ny < 0 || nx >= gw as isize || ny >= gh as isize {
                        continue;
                    }
                    let (ux, uy) = (nx as usize, ny as usize);
                    let ni = uy * gw + ux;
                    if part_islands.grid_labels[ni] == lbl && raw_dist[ni] < 0.0 {
                        raw_dist[ni] = nd;
                        q.push_back((ux, uy));
                    }
                }
            }
            // Bridge diagonal 8-connected strand cells inside the same island if any remain unvisited.
            let mut bridged = false;
            for gy in gy0..=gy1 {
                for gx in gx0..=gx1 {
                    let idx = gy * gw + gx;
                    if part_islands.grid_labels[idx] != lbl || raw_dist[idx] >= 0.0 {
                        continue;
                    }
                    let mut best_d = f32::INFINITY;
                    for dy in -1..=1isize {
                        let ny = gy as isize + dy;
                        if ny < 0 || ny >= gh as isize {
                            continue;
                        }
                        for dx in -1..=1isize {
                            let nx = gx as isize + dx;
                            if nx < 0 || nx >= gw as isize {
                                continue;
                            }
                            let ni = ny as usize * gw + nx as usize;
                            if part_islands.grid_labels[ni] == lbl && raw_dist[ni] >= 0.0 {
                                best_d = best_d
                                    .min(raw_dist[ni] + std::f32::consts::SQRT_2 * step as f32);
                            }
                        }
                    }
                    if best_d.is_finite() {
                        raw_dist[idx] = best_d;
                        q.push_back((gx, gy));
                        bridged = true;
                    }
                }
            }
            if !bridged {
                break;
            }
        }

        let mut max_d = 0.0f32;
        for gy in gy0..=gy1 {
            for gx in gx0..=gx1 {
                let idx = gy * gw + gx;
                if part_islands.grid_labels[idx] == lbl && raw_dist[idx] > max_d {
                    max_d = raw_dist[idx];
                }
            }
        }
        let denom = max_d.max(1.0);
        for gy in gy0..=gy1 {
            for gx in gx0..=gx1 {
                let idx = gy * gw + gx;
                if part_islands.grid_labels[idx] == lbl {
                    let d = raw_dist[idx].max(0.0);
                    grid_s[idx] = (d / denom).clamp(0.0, 1.0);
                }
            }
        }
    }

    IslandGeodesic {
        grid_s,
        w: part_islands.w,
        h: part_islands.h,
        gw,
        gh,
        step,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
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
    fn grid_step_bounds_resolution_under_512() {
        assert_eq!(grid_step_for(256, 256), 1);
        assert_eq!(grid_step_for(512, 512), 1);
        assert_eq!(grid_step_for(683, 1024), 2);
        assert_eq!(grid_step_for(1024, 1024), 2);
        assert_eq!(grid_step_for(2048, 2048), 4);
    }

    #[test]
    fn extract_islands_splits_components_merges_close_specks_and_orders_deterministically() {
        let (w, h) = (128usize, 128usize);
        let mut mask = vec![0u8; w * h];
        // Island B (lower right, >= 16 px)
        for y in 60..90 {
            for x in 80..100 {
                mask[y * w + x] = 255;
            }
        }
        // Island A (upper left, >= 16 px)
        for y in 10..30 {
            for x in 10..26 {
                mask[y * w + x] = 255;
            }
        }
        // Tiny speck (4 px) 3px to the right of Island A -> must merge into Island A!
        for y in 15..17 {
            for x in 29..31 {
                mask[y * w + x] = 255;
            }
        }
        // Far isolated tiny speck (4 px) > 20px away -> remains separate island!
        for y in 110..112 {
            for x in 110..112 {
                mask[y * w + x] = 255;
            }
        }

        let res = extract_islands_for_mask("hair_back", &mask, w, h);
        assert_eq!(res.islands.len(), 3);
        // Ordered top-to-bottom: Island A (y=10..30), Island B (y=60..90), far speck (y=110..112).
        assert_eq!(res.islands[0].island_id, 0);
        assert_eq!(res.islands[0].pixel_count, 20 * 16 + 4);
        assert_eq!(res.islands[1].island_id, 1);
        assert_eq!(res.islands[1].pixel_count, 30 * 20);
        assert_eq!(res.islands[2].island_id, 2);
        assert_eq!(res.islands[2].pixel_count, 4);
        assert_eq!(res.island_at(29.5, 15.5), Some(0));
        assert_eq!(res.island_at(85.0, 70.0), Some(1));
        assert_eq!(res.island_at(110.5, 110.5), Some(2));
    }

    #[test]
    fn chamfer_inside_and_underlap_budget_ratio_match_analytical_depth() {
        let (w, h) = (128usize, 128usize);
        let n = w * h;
        let lm = lm_256();
        let mut clothes = vec![0u8; n];
        let mut hair_back = vec![0u8; n];
        // hair_back covers x in [20..108], y in [40..120]
        for y in 40..120 {
            for x in 20..108 {
                hair_back[y * w + x] = 255;
            }
        }
        // clothes sits on top at y >= 90, x in [40..88]: hair_back underlap under clothes top edge is ~30px.
        for y in 90..120 {
            for x in 40..88 {
                clothes[y * w + x] = 255;
            }
        }
        let ids = vec!["hair_back".to_string(), "clothes".to_string()];
        let vis = vec![
            (0..n)
                .map(|i| if clothes[i] > 0 { 0 } else { hair_back[i] })
                .collect(),
            clothes.clone(),
        ];
        let eff = vec![hair_back, clothes];
        let roles = vec![PartRole::HairBack, PartRole::Clothes];
        let graph = extract_seam_graph(&ids, &roles, &vis, w, h);
        let budget = measure_seam_underlap_budget(&graph, &eff, &lm, w, h);
        assert_eq!(budget.entries.len(), 1);
        let entry = &budget.entries[0];
        assert!(entry.max_d_base_px > 5.0);
        assert!(entry.median_underlap_px > 8.0);
        // Formula sanity check:
        assert_eq!(required_coupling_ratio(20.0, 15.0, 0.75), 0.0);
        assert!((required_coupling_ratio(10.0, 30.0, 0.75) - 0.75).abs() < 1e-9);
        assert_eq!(required_coupling_ratio(0.0, 25.0, 0.75), 1.0);
    }

    #[test]
    fn hair_geodesic_normalizes_independently_per_island_and_bridges_diagonals() {
        let (w, h) = (128usize, 128usize);
        let mut mask = vec![0u8; w * h];
        // Short ahoge island (y=12..32)
        for y in 12..32 {
            mask[y * w + 64] = 255;
            mask[y * w + 65] = 255;
        }
        // Long diagonal strand island (y=40..100)
        for t in 0..60 {
            let x = 30 + (t / 2);
            let y = 40 + t;
            mask[y * w + x] = 255;
        }
        let pis = extract_islands_for_mask("hair_front", &mask, w, h);
        assert_eq!(pis.islands.len(), 2);
        let geo = compute_hair_geodesic(&pis, None, &lm_256());
        // Both islands start at s=0.0 at top and reach s=1.0 at their tips!
        assert!(geo.s_at(64.5, 13.0) < 0.25);
        assert!((geo.s_at(64.5, 31.0) - 1.0).abs() < 0.2);
        assert!(geo.s_at(30.5, 41.0) < 0.25);
        assert!((geo.s_at(59.5, 99.0) - 1.0).abs() < 0.1);
    }
}
