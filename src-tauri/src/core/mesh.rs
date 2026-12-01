//! ArtMesh construction from part masks.

use glam::DVec2;
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;

use super::geometry::{Landmarks, Point};
use super::roles::is_local_facial_part;

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Mesh {
    pub vertices: Vec<Point>,
    pub triangles: Vec<usize>,
    pub uv: Vec<Point>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skin_weights: Option<Vec<f32>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vertex_islands: Option<Vec<u16>>,
}

pub(super) fn mask_bounds(mask: &[u8], w: usize) -> Option<(usize, usize, usize, usize)> {
    if w == 0 || mask.is_empty() {
        return None;
    }
    let mut left = w;
    let mut top = usize::MAX;
    let mut right = 0;
    let mut bottom = 0;
    for (i, a) in mask.iter().enumerate() {
        if *a > 8 {
            left = left.min(i % w);
            right = right.max(i % w);
            top = top.min(i / w);
            bottom = bottom.max(i / w);
        }
    }
    (left < w).then_some((left, right, top, bottom))
}

pub fn mesh_for(mask: &[u8], w: usize, h: usize, density: usize) -> Mesh {
    mesh_for_with_anchors(mask, w, h, density, &[])
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum ArtMeshRole {
    Eyelid,
    Iris,
    EyeAperture,
    LinearBrowOrLip,
    Hair,
    Face,
    StructuralBody,
    Generic,
}

pub(super) fn classify_art_mesh_role(id: &str) -> ArtMeshRole {
    if id.is_empty() {
        ArtMeshRole::Generic
    } else if id.ends_with("_upper") && id.starts_with("eye")
        || id.ends_with("_lower") && id.starts_with("eye")
    {
        ArtMeshRole::Eyelid
    } else if id.starts_with("eye") && id.ends_with("_iris") {
        ArtMeshRole::Iris
    } else if (id.starts_with("eye") && id.ends_with("_white")) || id == "mouth_inner" {
        ArtMeshRole::EyeAperture
    } else if id.starts_with("brow") || id == "mouth_upper" || id == "mouth_lower" {
        ArtMeshRole::LinearBrowOrLip
    } else if id.starts_with("hair_") || id == "hair" {
        ArtMeshRole::Hair
    } else if id == "face" {
        ArtMeshRole::Face
    } else {
        ArtMeshRole::StructuralBody
    }
}

/// Traces ordered simple contour loops around `mask > 8` via pixel-crack edge following.
/// Returns `(points, is_outer)` where points lie slightly (`0.14px`) inside active pixels.
pub(super) fn trace_contour_loops(
    mask: &[u8],
    w: usize,
    left: usize,
    right: usize,
    top: usize,
    bottom: usize,
) -> Vec<(Vec<DVec2>, bool)> {
    let bw = right - left + 1;
    let bh = bottom - top + 1;
    let gw = bw + 1;
    let mut out_bits = vec![0u8; gw * (bh + 1)];
    let active = |lx: isize, ly: isize| -> bool {
        lx >= 0
            && ly >= 0
            && (lx as usize) < bw
            && (ly as usize) < bh
            && mask[(top + ly as usize) * w + (left + lx as usize)] > 8
    };

    // Directions: 0 = +x, 1 = -y, 2 = -x, 3 = +y (solid lies to the left of each directed edge).
    for py in 0..bh as isize {
        for px in 0..bw as isize {
            if !active(px, py) {
                continue;
            }
            let ux = px as usize;
            let uy = py as usize;
            if !active(px, py + 1) {
                out_bits[(uy + 1) * gw + ux] |= 1 << 0;
            }
            if !active(px + 1, py) {
                out_bits[(uy + 1) * gw + (ux + 1)] |= 1 << 1;
            }
            if !active(px, py - 1) {
                out_bits[uy * gw + (ux + 1)] |= 1 << 2;
            }
            if !active(px - 1, py) {
                out_bits[uy * gw + ux] |= 1 << 3;
            }
        }
    }

    const DX: [isize; 4] = [1, 0, -1, 0];
    const DY: [isize; 4] = [0, -1, 0, 1];
    let mut loops = Vec::new();
    for start_idx in 0..out_bits.len() {
        while out_bits[start_idx] != 0 {
            let start_dir = out_bits[start_idx].trailing_zeros() as usize;
            let mut cur_x = (start_idx % gw) as isize;
            let mut cur_y = (start_idx / gw) as isize;
            let mut dir = start_dir;
            let mut pts: Vec<DVec2> = Vec::new();
            let mut area2 = 0.0f64;
            let max_steps = gw * (bh + 1) * 4;
            for step in 0..max_steps {
                let idx = (cur_y as usize) * gw + (cur_x as usize);
                if (out_bits[idx] & (1 << dir)) == 0 {
                    break;
                }
                out_bits[idx] &= !(1 << dir);
                let cx = left as f64 + cur_x as f64;
                let cy = top as f64 + cur_y as f64;
                let mid = match dir {
                    0 => DVec2::new(cx + 0.5, cy - 0.14),
                    1 => DVec2::new(cx - 0.14, cy - 0.5),
                    2 => DVec2::new(cx - 0.5, cy + 0.14),
                    _ => DVec2::new(cx + 0.14, cy + 0.5),
                };
                if let Some(&prev) = pts.last() {
                    area2 += prev.x * mid.y - mid.x * prev.y;
                }
                pts.push(mid);
                cur_x += DX[dir];
                cur_y += DY[dir];
                let next_idx = (cur_y as usize) * gw + (cur_x as usize);
                if next_idx == start_idx && step > 0 && (out_bits[next_idx] & (1 << start_dir)) == 0
                {
                    break;
                }
                let turn_order = [(dir + 1) & 3, dir, (dir + 3) & 3, (dir + 2) & 3];
                if let Some(&nd) = turn_order
                    .iter()
                    .find(|&&cand| (out_bits[next_idx] & (1 << cand)) != 0)
                {
                    dir = nd;
                } else {
                    break;
                }
            }
            if pts.len() >= 3 {
                let first = pts[0];
                let last = *pts.last().unwrap();
                area2 += last.x * first.y - first.x * last.y;
                loops.push((pts, area2 < 0.0));
            }
        }
    }
    loops
}

pub(super) fn smooth_and_resample_loop(
    raw: &[DVec2],
    contour_step: f64,
    valid: &dyn Fn(DVec2) -> bool,
) -> Vec<(DVec2, DVec2)> {
    let m = raw.len();
    if m < 3 {
        return Vec::new();
    }
    let mut cur = raw.to_vec();
    if m >= 8 {
        for _ in 0..2 {
            let mut next = cur.clone();
            for i in 0..m {
                let prev = cur[(i + m - 1) % m];
                let p = cur[i];
                let nxt = cur[(i + 1) % m];
                let v1 = p - prev;
                let v2 = nxt - p;
                let l1 = v1.length();
                let l2 = v2.length();
                if l1 > 1e-6 && l2 > 1e-6 && v1.dot(v2) / (l1 * l2) < 0.35 {
                    continue;
                }
                let cand = prev * 0.25 + p * 0.5 + nxt * 0.25;
                if valid(cand) {
                    next[i] = cand;
                }
            }
            cur = next;
        }
    }

    let mut perim = 0.0;
    for i in 0..m {
        perim += cur[i].distance(cur[(i + 1) % m]);
    }
    if perim < 1.0 {
        return Vec::new();
    }
    let step = contour_step.min((perim / 6.0).max(0.8)).max(0.8);
    let mut sampled = Vec::new();
    let mut acc = 0.0;
    sampled.push(cur[0]);
    let mut prev_dir = (cur[1] - cur[0]).normalize_or_zero();
    for i in 0..m {
        let a = cur[i];
        let b = cur[(i + 1) % m];
        let seg = b - a;
        let seg_len = seg.length();
        if seg_len < 1e-6 {
            continue;
        }
        let dir = seg / seg_len;
        let last = *sampled.last().unwrap();
        if prev_dir.dot(dir) < 0.65 && last.distance(a) >= (step * 0.35).max(0.6) && valid(a) {
            sampled.push(a);
            acc = 0.0;
        }
        acc += seg_len;
        if acc >= step {
            let cand = if valid(b) { b } else { a };
            if sampled.last().unwrap().distance(cand) >= (step * 0.35).max(0.5) && valid(cand) {
                sampled.push(cand);
                acc = 0.0;
            }
        }
        prev_dir = dir;
    }
    if sampled.len() >= 2 && sampled[0].distance(*sampled.last().unwrap()) < step * 0.4 {
        sampled.pop();
    }
    let k = sampled.len();
    if k < 3 {
        return Vec::new();
    }
    (0..k)
        .map(|i| {
            let prev = sampled[(i + k - 1) % k];
            let nxt = sampled[(i + 1) % k];
            let tangent = nxt - prev;
            let in_normal = DVec2::new(tangent.y, -tangent.x).normalize_or_zero();
            (sampled[i], in_normal)
        })
        .collect()
}

pub(super) fn chamfer_boundary_distance(
    mask: &[u8],
    w: usize,
    left: usize,
    right: usize,
    top: usize,
    bottom: usize,
) -> Vec<u16> {
    let bw = right - left + 1;
    let bh = bottom - top + 1;
    let mut dist = vec![u16::MAX; bw * bh];
    let mut q = VecDeque::new();
    for ly in 0..bh {
        for lx in 0..bw {
            let idx = (top + ly) * w + (left + lx);
            if mask[idx] <= 8 {
                continue;
            }
            let x = left + lx;
            let y = top + ly;
            let touches_out = lx == 0
                || ly == 0
                || lx + 1 == bw
                || ly + 1 == bh
                || mask[y * w + (x - 1)] <= 8
                || mask[y * w + (x + 1)] <= 8
                || mask[(y - 1) * w + x] <= 8
                || mask[(y + 1) * w + x] <= 8;
            if touches_out {
                let d_idx = ly * bw + lx;
                dist[d_idx] = 10;
                q.push_back((lx, ly));
            }
        }
    }
    const OFF: [(isize, isize, u16); 8] = [
        (-1, 0, 10),
        (1, 0, 10),
        (0, -1, 10),
        (0, 1, 10),
        (-1, -1, 14),
        (1, -1, 14),
        (-1, 1, 14),
        (1, 1, 14),
    ];
    while let Some((cx, cy)) = q.pop_front() {
        let cur_d = dist[cy * bw + cx];
        for (dx, dy, cost) in OFF {
            let nx = cx as isize + dx;
            let ny = cy as isize + dy;
            if nx < 0 || ny < 0 || (nx as usize) >= bw || (ny as usize) >= bh {
                continue;
            }
            let ux = nx as usize;
            let uy = ny as usize;
            if mask[(top + uy) * w + (left + ux)] <= 8 {
                continue;
            }
            let nd = cur_d.saturating_add(cost);
            let n_idx = uy * bw + ux;
            if nd < dist[n_idx] {
                dist[n_idx] = nd;
                q.push_back((ux, uy));
            }
        }
    }
    dist
}

/// Builds a contour-, margin- and role-aware Cubism ArtMesh for a Drawable mask.
pub fn art_mesh_for_part(
    mask: &[u8],
    w: usize,
    h: usize,
    density: usize,
    part_id: &str,
    lm: &Landmarks,
) -> Mesh {
    build_art_mesh(
        mask,
        w,
        h,
        density,
        classify_art_mesh_role(part_id),
        Some(lm),
        &[],
        None,
    )
}

/// Builds an ArtMesh split per 8-connected alpha island (`vertex_islands` records each vertex's
/// island ID) so disjoint hair curtains / floating strands never form Delaunay bridge triangles.
pub fn art_mesh_for_part_islands(
    mask: &[u8],
    w: usize,
    h: usize,
    density: usize,
    part_id: &str,
    lm: &Landmarks,
    islands: Option<&crate::rig::islands::PartIslands>,
) -> Mesh {
    let owned;
    let pis = match islands {
        Some(p) => p,
        None => {
            owned = crate::rig::islands::extract_islands_for_mask(part_id, mask, w, h);
            &owned
        }
    };
    // Eyes, brows and mouths keep their local formulas, so their meshes stay as they were.
    if pis.islands.len() <= 1 || is_local_facial_part(part_id) {
        let mut mesh = art_mesh_for_part(mask, w, h, density, part_id, lm);
        mesh.vertex_islands = if mesh.vertices.is_empty() {
            None
        } else {
            Some(vec![0u16; mesh.vertices.len()])
        };
        return mesh;
    }

    let role = classify_art_mesh_role(part_id);
    let len = w * h;
    let mut combined = Mesh {
        vertices: Vec::new(),
        triangles: Vec::new(),
        uv: Vec::new(),
        skin_weights: None,
        vertex_islands: None,
    };
    let mut vislands: Vec<u16> = Vec::new();
    let mut isl_mask = vec![0u8; len];
    let mut other_opaque = vec![false; len];

    for isl in &pis.islands {
        isl_mask.fill(0);
        other_opaque.fill(false);
        for y in 0..h {
            let row = y * w;
            for x in 0..w {
                let idx = row + x;
                let a = mask[idx];
                if a == 0 {
                    continue;
                }
                if pis.island_at_px(x, y) == Some(isl.island_id) {
                    isl_mask[idx] = a;
                } else {
                    other_opaque[idx] = true;
                }
            }
        }
        let sub = build_art_mesh(
            &isl_mask,
            w,
            h,
            density,
            role,
            Some(lm),
            &[],
            Some(&other_opaque),
        );
        if sub.vertices.is_empty() || sub.triangles.is_empty() {
            continue;
        }
        let v_off = combined.vertices.len();
        let count = sub.vertices.len();
        combined.vertices.extend(sub.vertices);
        combined.uv.extend(sub.uv);
        combined
            .triangles
            .extend(sub.triangles.into_iter().map(|t| t + v_off));
        vislands.resize(v_off + count, isl.island_id);
    }

    combined.vertex_islands = if vislands.is_empty() {
        None
    } else {
        Some(vislands)
    };
    combined
}

/// Builds a contour- and landmark-aware Delaunay mesh covering active mask boundaries and interior.
pub fn mesh_for_with_anchors(
    mask: &[u8],
    w: usize,
    h: usize,
    density: usize,
    anchors: &[Point],
) -> Mesh {
    build_art_mesh(
        mask,
        w,
        h,
        density,
        ArtMeshRole::Generic,
        None,
        anchors,
        None,
    )
}

/// B4: the ArtMesh outline sits this many pixels (Chebyshev) outside every texel with alpha > 0, so
/// a part's anti-aliased edge and faint strokes keep their bilinear falloff into transparent texels
/// instead of being cut by the mesh boundary (mirrored by `MESH_SUPPORT_RADIUS` in `src/engine.ts`).
pub const MESH_SUPPORT_RADIUS: usize = 2;

/// `src` dilated by `r` pixels (Chebyshev, separable max filter).
pub(super) fn dilate_chebyshev(src: &[bool], w: usize, h: usize, r: usize) -> Vec<bool> {
    if r == 0 || w == 0 || h == 0 {
        return src.to_vec();
    }
    let mut rows = vec![false; w * h];
    for y in 0..h {
        let row = &src[y * w..(y + 1) * w];
        for x in 0..w {
            let (lo, hi) = (x.saturating_sub(r), (x + r).min(w - 1));
            rows[y * w + x] = row[lo..=hi].iter().any(|&v| v);
        }
    }
    let mut out = vec![false; w * h];
    for y in 0..h {
        let (lo, hi) = (y.saturating_sub(r), (y + r).min(h - 1));
        for x in 0..w {
            out[y * w + x] = (lo..=hi).any(|yy| rows[yy * w + x]);
        }
    }
    out
}

/// B4: the mask an ArtMesh is built on — every texel with alpha > 0 (visible + hidden, including
/// anti-aliased edges) grown by [`MESH_SUPPORT_RADIUS`], as `0` / `255`.
pub fn mesh_support_mask(mask: &[u8], w: usize, h: usize) -> Vec<u8> {
    let base: Vec<bool> = mask.iter().map(|&a| a > 0).collect();
    dilate_chebyshev(&base, w, h, MESH_SUPPORT_RADIUS)
        .into_iter()
        .map(|b| if b { 255 } else { 0 })
        .collect()
}

/// B4: pixel centres an ArtMesh must cover at rest — alpha > 0 texels and their 8-neighbours (the
/// bilinear footprint of the edge texels).
pub(super) fn mesh_coverage_target(mask: &[u8], w: usize, h: usize) -> Vec<bool> {
    let base: Vec<bool> = mask.iter().map(|&a| a > 0).collect();
    dilate_chebyshev(&base, w, h, 1)
}

/// Delaunay triangulation of `verts` with the ArtMesh sliver / hole filter: returns every Delaunay
/// triangle and whether the filter keeps it.
pub(super) fn triangulate_filtered(
    verts: &[Point],
    valid: &dyn Fn(DVec2) -> bool,
    span: f64,
    ring_step: f64,
) -> (Vec<[usize; 3]>, Vec<bool>) {
    let points: Vec<_> = verts
        .iter()
        .map(|p| delaunator::Point { x: p.x, y: p.y })
        .collect();
    let result = delaunator::triangulate(&points);
    let tris: Vec<[usize; 3]> = result.triangles.as_chunks::<3>().0.to_vec();
    let thin_part = verts.len() < 40;
    let max_edge = if thin_part {
        (span * 0.90).max(18.0)
    } else {
        (ring_step * 2.75).max(18.0)
    };
    let min_cov = if thin_part { 52 } else { 68 };
    let keep = tris
        .iter()
        .map(|ids| {
            let a = verts[ids[0]].v();
            let b = verts[ids[1]].v();
            let c = verts[ids[2]].v();
            let max_e = a.distance(b).max(a.distance(c)).max(b.distance(c));
            if max_e > max_edge {
                return false;
            }
            let min_aspect = if thin_part { 0.025 } else { 0.048 };
            let cross = ((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)).abs();
            if cross < min_aspect * max_e * max_e {
                return false;
            }
            let centroid = (a + b + c) / 3.0;
            let q1 = a * 0.5 + b * 0.25 + c * 0.25;
            let q2 = a * 0.25 + b * 0.5 + c * 0.25;
            let q3 = a * 0.25 + b * 0.25 + c * 0.5;
            if !valid(centroid) || !valid(q1) || !valid(q2) || !valid(q3) {
                return false;
            }
            let steps: usize = 4;
            let mut total = 0usize;
            let mut valid_samples = 0usize;
            for u in 0..=steps {
                for v in 0..=steps - u {
                    total += 1;
                    let p = a
                        + (b - a) * (u as f64 / steps as f64)
                        + (c - a) * (v as f64 / steps as f64);
                    if valid(p) {
                        valid_samples += 1;
                    }
                }
            }
            valid_samples * 100 >= total * min_cov
        })
        .collect();
    (tris, keep)
}

/// B4: coverage-target pixels (inside `bbox` = `(left, right, top, bottom)`) whose centre no kept
/// triangle covers under the renderer's top-left rule, as a full-canvas flag grid.
pub(super) fn uncovered_target_pixels(
    verts: &[Point],
    tris: &[[usize; 3]],
    keep: &[bool],
    target: &[bool],
    bbox: (usize, usize, usize, usize),
    w: usize,
    h: usize,
) -> Vec<bool> {
    let (left, right, top, bottom) = bbox;
    let mut covered = vec![false; w * h];
    for (ids, &k) in tris.iter().zip(keep) {
        if k {
            let tri = [verts[ids[0]], verts[ids[1]], verts[ids[2]]];
            crate::rig::raster::rasterize_triangle(tri, w, h, |x, y, _| covered[y * w + x] = true);
        }
    }
    let mut missed = vec![false; w * h];
    for y in top..=bottom {
        for x in left..=right {
            let i = y * w + x;
            missed[i] = target[i] && !covered[i];
        }
    }
    missed
}

/// Builds an ArtMesh over the B4 support of `mask` (alpha > 0 grown by [`MESH_SUPPORT_RADIUS`]).
/// After the usual contour / role / Delaunay construction and sliver filtering, any Delaunay
/// triangle that owns (top-left rule, `rig::raster::rasterize_triangle`) an uncovered pixel centre of
/// the coverage target is kept, so the rest mesh covers every alpha > 0 texel.
#[allow(clippy::too_many_arguments)]
pub(super) fn build_art_mesh(
    mask: &[u8],
    w: usize,
    h: usize,
    density: usize,
    role: ArtMeshRole,
    lm: Option<&Landmarks>,
    anchors: &[Point],
    exclude_support: Option<&[bool]>,
) -> Mesh {
    let mut target = mesh_coverage_target(mask, w, h);
    let mut support = mesh_support_mask(mask, w, h);
    if let Some(ex) = exclude_support {
        for i in 0..(w * h).min(ex.len()) {
            if ex[i] {
                support[i] = 0;
                target[i] = false;
            }
        }
    }
    let mask: &[u8] = &support;
    let mut mesh = Mesh {
        vertices: Vec::new(),
        triangles: Vec::new(),
        uv: Vec::new(),
        skin_weights: None,
        vertex_islands: None,
    };
    let Some((left, right, top, bottom)) = mask_bounds(mask, w) else {
        return mesh;
    };
    let bw = right - left + 1;
    let bh = bottom - top + 1;
    let span = bw.max(bh) as f64;
    let d_clamped = density.clamp(6, 32) as f64;
    let (ring_step, contour_step) = match role {
        ArtMeshRole::Eyelid
        | ArtMeshRole::Iris
        | ArtMeshRole::EyeAperture
        | ArtMeshRole::LinearBrowOrLip => {
            let r = (span / (d_clamped * 1.15)).clamp(2.2, 14.0);
            (r, (r * 0.60).clamp(1.8, 8.5))
        }
        ArtMeshRole::Hair | ArtMeshRole::Face => {
            let r = (span / d_clamped).clamp(3.0, 22.0);
            (r, (r * 0.52).clamp(2.4, 12.0))
        }
        ArtMeshRole::StructuralBody | ArtMeshRole::Generic => {
            let r = (span / d_clamped).clamp(3.0, 28.0);
            (r, (r * 0.48).clamp(2.8, 13.0))
        }
    };

    let valid = |p: DVec2| {
        let px = p.x + 1e-6;
        let py = p.y + 1e-6;
        px >= 0.
            && py >= 0.
            && (px as usize) < w
            && (py as usize) < h
            && mask[py as usize * w + px as usize] > 8
    };

    let mut vert_normals: Vec<Option<DVec2>> = Vec::new();
    let push_if_far = |verts: &mut Vec<Point>,
                       normals: &mut Vec<Option<DVec2>>,
                       cand: DVec2,
                       min_sq: f64,
                       in_n: Option<DVec2>| {
        if !valid(cand) {
            return;
        }
        for (i, v) in verts.iter().enumerate() {
            let dx = v.x - cand.x;
            let dy = v.y - cand.y;
            let dist_sq = dx * dx + dy * dy;
            // Preserve thin opposite-side silhouette walls (>=0.42px apart) while declustering same-side edges.
            let allowed_sq = match (in_n, normals[i]) {
                (Some(na), Some(nb)) if na.dot(nb) < 0.0 => min_sq.min(0.42 * 0.42),
                _ => min_sq,
            };
            if dist_sq < allowed_sq {
                return;
            }
        }
        verts.push(cand.into());
        normals.push(in_n);
    };

    // 1. Ordered closed contour rings (outer perimeter + internal holes) with corner preservation.
    let raw_loops = trace_contour_loops(mask, w, left, right, top, bottom);
    let contour_min_sq = (contour_step * 0.46).clamp(1.2, 8.0).powi(2);
    let inset_min_sq = (ring_step * 0.42).max(1.5).powi(2);
    let mut inset_candidates: Vec<(DVec2, DVec2)> = Vec::new();
    for (raw_pts, is_outer) in &raw_loops {
        let resampled = smooth_and_resample_loop(raw_pts, contour_step, &valid);
        for &(pt, in_n) in &resampled {
            push_if_far(
                &mut mesh.vertices,
                &mut vert_normals,
                pt,
                contour_min_sq,
                Some(in_n),
            );
            if *is_outer && in_n.length_squared() > 0.5 {
                inset_candidates.push((pt + in_n * (ring_step * 0.55), in_n));
            }
        }
    }

    // 2. Inset contour belt (ArtMesh smooth edge strip around outer contour).
    for &(pt, in_n) in &inset_candidates {
        push_if_far(
            &mut mesh.vertices,
            &mut vert_normals,
            pt,
            inset_min_sq,
            Some(in_n),
        );
    }

    // 3. Part-role structural deformation guide vertices (replacing uniform rectangular grids).
    let guide_min_sq = (ring_step * 0.40).max(1.4).powi(2);
    let dist_map = chamfer_boundary_distance(mask, w, left, right, top, bottom);
    match role {
        ArtMeshRole::Eyelid => {
            let cols = ((bw as f64 / (ring_step * 0.55)).round() as usize).clamp(7, 15);
            for c in 0..cols {
                let x = (left as f64
                    + (c as f64 / (cols - 1) as f64) * (bw.saturating_sub(1)) as f64)
                    .round() as usize;
                let mut y0 = None;
                let mut y1 = 0usize;
                for y in top..=bottom {
                    if mask[y * w + x] > 8 {
                        if y0.is_none() {
                            y0 = Some(y);
                        }
                        y1 = y;
                    }
                }
                if let Some(yt) = y0 {
                    let span_y = (y1 - yt) as f64;
                    if span_y >= 2.0 {
                        for frac in [0.22, 0.50, 0.78] {
                            push_if_far(
                                &mut mesh.vertices,
                                &mut vert_normals,
                                DVec2::new(x as f64 + 0.5, yt as f64 + 0.5 + span_y * frac),
                                guide_min_sq * 0.75,
                                None,
                            );
                        }
                    } else {
                        push_if_far(
                            &mut mesh.vertices,
                            &mut vert_normals,
                            DVec2::new(x as f64 + 0.5, (yt + y1) as f64 * 0.5 + 0.5),
                            guide_min_sq * 0.75,
                            None,
                        );
                    }
                }
            }
        }
        ArtMeshRole::Iris => {
            let mut sx = 0.0;
            let mut sy = 0.0;
            let mut cnt = 0.0;
            for y in top..=bottom {
                for x in left..=right {
                    if mask[y * w + x] > 8 {
                        sx += x as f64 + 0.5;
                        sy += y as f64 + 0.5;
                        cnt += 1.0;
                    }
                }
            }
            if cnt > 0.0 {
                let cx = sx / cnt;
                let cy = sy / cnt;
                let rx = (bw as f64 * 0.5).max(1.0);
                let ry = (bh as f64 * 0.5).max(1.0);
                push_if_far(
                    &mut mesh.vertices,
                    &mut vert_normals,
                    DVec2::new(cx, cy),
                    guide_min_sq * 0.5,
                    None,
                );
                let sectors = 12usize;
                for r_frac in [0.36, 0.68] {
                    for s in 0..sectors {
                        let ang = (s as f64 / sectors as f64) * std::f64::consts::TAU;
                        let p =
                            DVec2::new(cx + rx * r_frac * ang.cos(), cy + ry * r_frac * ang.sin());
                        push_if_far(
                            &mut mesh.vertices,
                            &mut vert_normals,
                            p,
                            guide_min_sq * 0.65,
                            None,
                        );
                    }
                }
            }
        }
        ArtMeshRole::EyeAperture => {
            let cx = (left + right) as f64 * 0.5 + 0.5;
            let cy = (top + bottom) as f64 * 0.5 + 0.5;
            let rx = (bw as f64 * 0.5).max(1.0);
            let ry = (bh as f64 * 0.5).max(1.0);
            push_if_far(
                &mut mesh.vertices,
                &mut vert_normals,
                DVec2::new(cx, cy),
                guide_min_sq * 0.5,
                None,
            );
            for s in 0..10 {
                let ang = (s as f64 / 10.0) * std::f64::consts::TAU;
                push_if_far(
                    &mut mesh.vertices,
                    &mut vert_normals,
                    DVec2::new(cx + rx * 0.50 * ang.cos(), cy + ry * 0.50 * ang.sin()),
                    guide_min_sq * 0.70,
                    None,
                );
            }
        }
        ArtMeshRole::LinearBrowOrLip => {
            let cols = ((bw as f64 / (ring_step * 0.55)).round() as usize).clamp(7, 13);
            for c in 0..cols {
                let x = (left as f64
                    + (c as f64 / (cols - 1) as f64) * (bw.saturating_sub(1)) as f64)
                    .round() as usize;
                let mut sum_y = 0.0;
                let mut y_cnt = 0.0;
                let mut min_y = bottom;
                let mut max_y = top;
                for y in top..=bottom {
                    if mask[y * w + x] > 8 {
                        sum_y += y as f64 + 0.5;
                        y_cnt += 1.0;
                        min_y = min_y.min(y);
                        max_y = max_y.max(y);
                    }
                }
                if y_cnt > 0.0 {
                    let mid_y = sum_y / y_cnt;
                    push_if_far(
                        &mut mesh.vertices,
                        &mut vert_normals,
                        DVec2::new(x as f64 + 0.5, mid_y),
                        guide_min_sq * 0.6,
                        None,
                    );
                    if max_y > min_y + 3 {
                        for frac in [0.25, 0.75] {
                            push_if_far(
                                &mut mesh.vertices,
                                &mut vert_normals,
                                DVec2::new(
                                    x as f64 + 0.5,
                                    min_y as f64 + 0.5 + (max_y - min_y) as f64 * frac,
                                ),
                                guide_min_sq * 0.75,
                                None,
                            );
                        }
                    }
                }
            }
        }
        ArtMeshRole::Hair => {
            // Root-to-tip lock flow ribs: sparser at scalp root, denser along flexible lower strands.
            let mut y = top as f64 + ring_step * 0.5;
            let root_cutoff = top as f64 + bh as f64 * 0.36;
            while y <= bottom as f64 {
                let iy = (y.round() as usize).clamp(top, bottom);
                let row_step = if y < root_cutoff {
                    ring_step * 1.12
                } else {
                    ring_step * 0.68
                };
                let mut x = left;
                while x <= right {
                    if mask[iy * w + x] <= 8 {
                        x += 1;
                        continue;
                    }
                    let seg_start = x;
                    while x < right && mask[iy * w + x + 1] > 8 {
                        x += 1;
                    }
                    let seg_w = (x - seg_start + 1) as f64;
                    let fracs: &[f64] = if seg_w >= ring_step * 2.2 {
                        &[0.20, 0.40, 0.60, 0.80]
                    } else if seg_w >= ring_step * 1.2 {
                        &[0.25, 0.50, 0.75]
                    } else {
                        &[0.50]
                    };
                    for &f in fracs {
                        push_if_far(
                            &mut mesh.vertices,
                            &mut vert_normals,
                            DVec2::new(seg_start as f64 + 0.5 + (seg_w - 1.0) * f, iy as f64 + 0.5),
                            (row_step * 0.48).max(1.6).powi(2),
                            None,
                        );
                    }
                    x += 1;
                }
                y += row_step;
            }
        }
        ArtMeshRole::Face => {
            if let Some(lm) = lm {
                let mid_x = (lm.eye_l.x + lm.eye_r.x) * 0.5;
                let eye_d = (lm.eye_l.x - lm.eye_r.x).abs().max(8.0);
                // Midline symmetry spine (crown -> nose -> mouth -> chin).
                let steps = ((bh as f64 / (ring_step * 0.65)).round() as usize).clamp(5, 18);
                for s in 1..steps {
                    let fy = top as f64 + (s as f64 / steps as f64) * bh as f64;
                    let t = ((fy - lm.crown.y) / (lm.chin.y - lm.crown.y).max(1.0)).clamp(0.0, 1.0);
                    let fx = mid_x + (lm.chin.x - mid_x) * t;
                    push_if_far(
                        &mut mesh.vertices,
                        &mut vert_normals,
                        DVec2::new(fx, fy),
                        guide_min_sq * 0.75,
                        None,
                    );
                }
                for pt in [lm.chin, lm.mouth, lm.eye_l, lm.eye_r, lm.crown] {
                    push_if_far(
                        &mut mesh.vertices,
                        &mut vert_normals,
                        pt.v(),
                        guide_min_sq * 0.5,
                        None,
                    );
                }
                for center in [lm.eye_r.v(), lm.eye_l.v(), lm.mouth.v()] {
                    let r = (eye_d * 0.22).max(ring_step * 0.7);
                    for s in 0..6 {
                        let ang = (s as f64 / 6.0) * std::f64::consts::TAU;
                        push_if_far(
                            &mut mesh.vertices,
                            &mut vert_normals,
                            center + DVec2::new(r * ang.cos(), r * 0.75 * ang.sin()),
                            guide_min_sq * 0.75,
                            None,
                        );
                    }
                }
            }
        }
        ArtMeshRole::StructuralBody => {
            if let Some(lm) = lm {
                let mid_x = (lm.eye_l.x + lm.eye_r.x) * 0.5;
                let steps = ((bh as f64 / (ring_step * 0.75)).round() as usize).clamp(4, 16);
                for s in 1..steps {
                    let fy = top as f64 + (s as f64 / steps as f64) * bh as f64;
                    push_if_far(
                        &mut mesh.vertices,
                        &mut vert_normals,
                        DVec2::new(mid_x, fy),
                        guide_min_sq * 0.75,
                        None,
                    );
                }
            }
        }
        ArtMeshRole::Generic => {
            for a in anchors {
                push_if_far(
                    &mut mesh.vertices,
                    &mut vert_normals,
                    a.v(),
                    guide_min_sq * 0.5,
                    None,
                );
            }
        }
    }

    // 4. Organic distance-field interior rings (hexagonal contour-following bands, zero rigid XY checkerboard).
    let max_d = dist_map
        .iter()
        .copied()
        .filter(|&d| d != u16::MAX)
        .max()
        .unwrap_or(10) as f64
        / 10.0;
    let band_gap = (ring_step * 0.866).max(2.0);
    let mut band_d = (ring_step * 1.15).max(2.5);
    let mut band_idx = 0usize;
    while band_d <= max_d + 0.5 {
        let lo_d = ((band_d - 0.65).max(0.5) * 10.0) as u16;
        let hi_d = ((band_d + 0.65) * 10.0) as u16;
        let stagger = if band_idx % 2 == 1 {
            0.5 * ring_step
        } else {
            0.0
        };
        let stride = (ring_step * 0.45).floor().max(1.0) as usize;
        for ly in (0..bh).step_by(stride) {
            for lx in (0..bw).step_by(stride) {
                let d_val = dist_map[ly * bw + lx];
                if d_val != u16::MAX && d_val >= lo_d && d_val <= hi_d {
                    let cand = DVec2::new(
                        (left + lx) as f64 + 0.5 + (stagger % 1.0),
                        (top + ly) as f64 + 0.5,
                    );
                    push_if_far(
                        &mut mesh.vertices,
                        &mut vert_normals,
                        cand,
                        guide_min_sq,
                        None,
                    );
                }
            }
        }
        band_d += band_gap;
        band_idx += 1;
    }

    // Guarantee broad interior coverage on large convex regions without dropping into checkerboard patterns.
    let fill_stride = (ring_step * 0.85).round().max(2.0) as usize;
    let mut row_i = 0usize;
    let mut y = top + fill_stride / 2;
    while y <= bottom {
        let x_offset = if row_i % 2 == 1 { fill_stride / 2 } else { 0 };
        let mut x = left + x_offset;
        while x <= right {
            if mask[y * w + x] > 8 {
                let cand = DVec2::new(x as f64 + 0.5, y as f64 + 0.5);
                push_if_far(
                    &mut mesh.vertices,
                    &mut vert_normals,
                    cand,
                    guide_min_sq,
                    None,
                );
            }
            x += fill_stride;
        }
        y += fill_stride;
        row_i += 1;
    }

    // 5. Delaunay triangulation + strict hole-safe sliver filtering + orphan vertex compaction.
    if mesh.vertices.len() >= 3 {
        let (mut tris, mut keep) = triangulate_filtered(&mesh.vertices, &valid, span, ring_step);
        // B4 refinement: where the smoothed / resampled contour cut a corner or a thin strand off
        // the coverage target, add the raw contour points (pixel-crack trace of the support, which
        // encloses every target pixel centre) near the missed pixels and triangulate again.
        let bbox = (left, right, top, bottom);
        for _ in 0..2 {
            let missed = uncovered_target_pixels(&mesh.vertices, &tris, &keep, &target, bbox, w, h);
            if missed.is_empty() {
                break;
            }
            let near = dilate_chebyshev(&missed, w, h, 3);
            let before = mesh.vertices.len();
            for (raw_pts, _) in &raw_loops {
                for &pt in raw_pts {
                    if near[pt.y as usize * w + pt.x as usize] {
                        push_if_far(&mut mesh.vertices, &mut vert_normals, pt, 0.6 * 0.6, None);
                    }
                }
            }
            if mesh.vertices.len() == before {
                break;
            }
            (tris, keep) = triangulate_filtered(&mesh.vertices, &valid, span, ring_step);
        }
        // Last resort: the Delaunay triangles partition their hull, so keep the triangle that owns
        // a still-uncovered target pixel centre (top-left rule, `rig::raster::rasterize_triangle`).
        let missed = uncovered_target_pixels(&mesh.vertices, &tris, &keep, &target, bbox, w, h);
        if missed.iter().any(|&m| m) {
            for (ti, ids) in tris.iter().enumerate() {
                if keep[ti] {
                    continue;
                }
                let tri = [
                    mesh.vertices[ids[0]],
                    mesh.vertices[ids[1]],
                    mesh.vertices[ids[2]],
                ];
                let mut owns = false;
                crate::rig::raster::rasterize_triangle(tri, w, h, |x, y, _| {
                    owns |= missed[y * w + x]
                });
                if owns {
                    keep[ti] = true;
                }
            }
        }
        for (ids, &k) in tris.iter().zip(&keep) {
            if k {
                mesh.triangles.extend_from_slice(ids);
            }
        }
    }

    // Compact away orphan vertices unused by surviving ArtMesh triangles.
    let mut remap = vec![usize::MAX; mesh.vertices.len()];
    let mut compact_verts = Vec::with_capacity(mesh.vertices.len());
    for tri in &mut mesh.triangles {
        let old = *tri;
        if remap[old] == usize::MAX {
            remap[old] = compact_verts.len();
            compact_verts.push(mesh.vertices[old]);
        }
        *tri = remap[old];
    }
    mesh.vertices = compact_verts;
    mesh.uv = mesh
        .vertices
        .iter()
        .map(|p| Point {
            x: p.x / w as f64,
            y: p.y / h as f64,
        })
        .collect();
    mesh
}
