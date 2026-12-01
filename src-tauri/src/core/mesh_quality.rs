//! ArtMesh checks: holes, long triangles and folds in extreme poses.

use glam::DVec2;
use serde::{Deserialize, Serialize};

use super::geometry::{Landmarks, Point};
use super::mesh::{mesh_support_mask, Mesh};
use super::pose::Pose;
use super::skin::deform_mesh_vertices_batch;

/// Mesh quality: an extreme-pose triangle counts as flipped only when its signed area falls below
/// `-ratio × rest area` (collapsed slivers on the closing eye line are not inversions).
pub const EXTREME_FLIP_COLLAPSE_RATIO: f64 = 0.05;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeshQualityReport {
    pub part_id: String,
    pub triangle_count: usize,
    pub hole_crossings: usize,
    pub long_triangles: usize,
    pub flipped_at_extremes: usize,
    pub extreme_poses_tested: usize,
    pub warnings: Vec<String>,
}

pub(super) fn tri_cross(a: DVec2, b: DVec2, c: DVec2) -> f64 {
    (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
}

/// Checks triangle hole crossings, excessive aspect elongation, and extreme-pose flips.
/// Hole crossings are judged against the B4 mesh support (`mesh_support_mask`), the region the
/// ArtMesh is built to cover; `mask` is the part's effective alpha.
pub fn check_mesh_quality(
    mesh: &Mesh,
    mask: &[u8],
    w: usize,
    h: usize,
    id: &str,
    lm: &Landmarks,
) -> MeshQualityReport {
    let tris = mesh.triangles.as_chunks::<3>().0;
    let triangle_count = tris.len();
    let has_pixels = mask.iter().any(|&a| a > 0);
    if triangle_count == 0 || mesh.vertices.is_empty() {
        return MeshQualityReport {
            part_id: id.to_string(),
            triangle_count: 0,
            hole_crossings: 0,
            long_triangles: 0,
            flipped_at_extremes: 0,
            extreme_poses_tested: 0,
            warnings: if has_pixels {
                vec![format!("{id}: 유효한 메쉬 삼각형이 생성되지 않았습니다.")]
            } else {
                vec![]
            },
        };
    }
    let support = mesh_support_mask(mask, w, h);
    let mask: &[u8] = &support;

    let valid_px = |p: DVec2| {
        let px = p.x + 1e-6;
        let py = p.y + 1e-6;
        px >= 0.
            && py >= 0.
            && (px as usize) < w
            && (py as usize) < h
            && mask[py as usize * w + px as usize] > 8
    };

    let mut max_edges = Vec::with_capacity(triangle_count);
    let mut rest_crosses = Vec::with_capacity(triangle_count);
    let mut hole_crossings = 0usize;

    for ids in tris {
        let a = mesh.vertices[ids[0]].v();
        let b = mesh.vertices[ids[1]].v();
        let c = mesh.vertices[ids[2]].v();
        let max_e = a.distance(b).max(a.distance(c)).max(b.distance(c));
        max_edges.push(max_e);
        rest_crosses.push(tri_cross(a, b, c));
        let centroid = (a + b + c) / 3.0;
        let q1 = a * 0.5 + b * 0.25 + c * 0.25;
        let q2 = a * 0.25 + b * 0.5 + c * 0.25;
        let q3 = a * 0.25 + b * 0.25 + c * 0.5;
        if !valid_px(centroid) || !valid_px(q1) || !valid_px(q2) || !valid_px(q3) {
            hole_crossings += 1;
        }
    }

    let mut sorted_edges = max_edges.clone();
    sorted_edges.sort_by(|x, y| x.total_cmp(y));
    let median_edge = sorted_edges[sorted_edges.len() / 2];
    let long_threshold = (median_edge * 3.2).max(48.0);
    let long_triangles = max_edges.iter().filter(|&&e| e > long_threshold).count();

    let extreme_poses = [
        Pose {
            angle_x: -30.,
            angle_y: -30.,
            angle_z: -30.,
            ..Pose::default()
        },
        Pose {
            angle_x: 30.,
            angle_y: 30.,
            angle_z: 30.,
            ..Pose::default()
        },
        Pose {
            angle_x: -30.,
            angle_y: 30.,
            angle_z: 15.,
            body_angle_x: -10.,
            body_angle_z: -10.,
            ..Pose::default()
        },
        Pose {
            angle_x: 30.,
            angle_y: -30.,
            angle_z: -15.,
            body_angle_x: 10.,
            body_angle_z: 10.,
            ..Pose::default()
        },
        Pose {
            eye_l: 0.,
            eye_r: 0.,
            eye_l_smile: 1.,
            eye_r_smile: 1.,
            eye_ball_x: -1.,
            eye_ball_y: 1.,
            ..Pose::default()
        },
        Pose {
            eye_l: 1.2,
            eye_r: 1.2,
            eye_ball_x: 1.,
            eye_ball_y: -1.,
            ..Pose::default()
        },
        Pose {
            mouth: 0.,
            mouth_form: -1.,
            brow_l_y: -1.,
            brow_l_form: -1.,
            brow_r_y: -1.,
            brow_r_form: -1.,
            ..Pose::default()
        },
        Pose {
            mouth: 1.,
            mouth_form: 1.,
            brow_l_y: 1.,
            brow_l_form: 1.,
            brow_r_y: 1.,
            brow_r_form: 1.,
            ..Pose::default()
        },
        Pose {
            hair: -1.,
            hair_side: -1.,
            hair_back: -1.,
            ..Pose::default()
        },
        Pose {
            hair: 1.,
            hair_side: 1.,
            hair_back: 1.,
            breath: 1.,
            ..Pose::default()
        },
        Pose {
            angle_x: 30.,
            angle_y: -30.,
            angle_z: 30.,
            eye_l: 0.,
            eye_r: 0.,
            mouth: 1.,
            mouth_form: 1.,
            body_angle_x: 10.,
            body_angle_y: -10.,
            body_angle_z: 10.,
            breath: 1.,
            hair: -1.,
            hair_side: -1.,
            hair_back: -1.,
            ..Pose::default()
        },
        Pose {
            angle_x: -30.,
            angle_y: 30.,
            angle_z: -30.,
            eye_l: 0.,
            eye_r: 0.,
            mouth: 1.,
            mouth_form: -1.,
            body_angle_x: -10.,
            body_angle_y: 10.,
            body_angle_z: -10.,
            breath: 0.,
            hair: 1.,
            hair_side: 1.,
            hair_back: 1.,
            ..Pose::default()
        },
    ];

    let mut flipped_mask = vec![false; triangle_count];
    for pose in &extreme_poses {
        let posed_verts: Vec<DVec2> =
            deform_mesh_vertices_batch(mesh, id, lm, pose, pose.shape.as_ref())
                .into_iter()
                .map(Point::v)
                .collect();
        for (ti, ids) in tris.iter().enumerate() {
            if rest_crosses[ti].abs() < 1e-6 || flipped_mask[ti] {
                continue;
            }
            let posed_cross = tri_cross(
                posed_verts[ids[0]],
                posed_verts[ids[1]],
                posed_verts[ids[2]],
            );
            // T10: a triangle collapsing to a sliver (the closing eye aperture: its vertices land
            // on the curved closing line, so the sliver's orientation follows the curvature) is
            // not a visible inversion; only a signed area below -5 % of the rest area counts.
            let r = rest_crosses[ti];
            if posed_cross * r.signum() < -EXTREME_FLIP_COLLAPSE_RATIO * r.abs() {
                flipped_mask[ti] = true;
            }
        }
    }
    let flipped_at_extremes = flipped_mask.into_iter().filter(|&b| b).count();

    let mut warnings = Vec::new();
    if hole_crossings > 0 {
        warnings.push(format!(
            "{id}: 빈 구멍(hole) 횡단 삼각형 {hole_crossings}개"
        ));
    }
    if long_triangles > 0 {
        warnings.push(format!("{id}: 과도하게 긴 삼각형 {long_triangles}개"));
    }
    if flipped_at_extremes > 0 {
        warnings.push(format!(
            "{id}: 극단 포즈에서 뒤집히는 삼각형 {flipped_at_extremes}개"
        ));
    }

    MeshQualityReport {
        part_id: id.to_string(),
        triangle_count,
        hole_crossings,
        long_triangles,
        flipped_at_extremes,
        extreme_poses_tested: extreme_poses.len(),
        warnings,
    }
}
