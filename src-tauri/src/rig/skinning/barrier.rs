//! Per-triangle safety barrier on the solved weights: `det(J) >= MIN_JACOBIAN_DET` in every extreme
//! pose, reached with changes as local as possible.

use std::collections::{BTreeSet, HashMap};

use crate::core::{blend_skin_bases, Mesh, Point, SkinFrameContext};

use super::{clamp_and_renormalize, MIN_JACOBIAN_DET};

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
#[inline]
fn tri_signed_area2(a: Point, b: Point, c: Point) -> f64 {
    (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
}

/// Evaluates all triangle Jacobian determinants `det(J) = area(posed) / area(rest)` across `ctxs`
/// and returns `(min_det_j, inverted_triangles, bad_triangle_entries)` with `worst_has_sway`.
pub(super) fn inspect_mesh_jacobians(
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
pub(super) fn enforce_jacobian_barrier(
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
        spatial_cells
            .entry((v_isl[vi], cx, cy))
            .or_default()
            .push(vi);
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
        let (m, i, rounds) =
            project_weight_gradients(mesh, weights, pinned_rigid, ctxs, ctx_has_sway);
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
fn straighten_sliver(
    mesh: &Mesh,
    weights: &mut [[f64; 6]],
    t: &[usize; 3],
    pinned: &[bool],
) -> bool {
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
            if !straighten_sliver(mesh, weights, &tris[ti], pinned_rigid)
                || rounds.is_multiple_of(8)
                || rounds > 24
            {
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
                project_edge(
                    weights,
                    a,
                    b,
                    true,
                    lim / d_rig[a].max(d_rig[b]),
                    pinned_rigid,
                );
                project_edge(
                    weights,
                    a,
                    b,
                    false,
                    lim / d_sway[a].max(d_sway[b]),
                    pinned_rigid,
                );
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
    let failing: BTreeSet<u16> = bad
        .iter()
        .map(|&(ti, _, _)| island_of(tris[ti][0]))
        .collect();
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
