//! Skin bases of one pose and skinned mesh vertices.

use glam::DVec2;

use super::coupling::NECK_SPAN_HH;
use super::deform::{deform_uncoupled, deform_with_shapes, hair_sway_profile};
use super::geometry::{HeadFrame, Landmarks, Point};
use super::mesh::Mesh;
use super::pose::{Pose, ShapeDeformInput};
use super::roles::is_local_facial_part;

/// 6-channel rigid + hair sway deformer bases at a rest-space vertex `p`.
#[derive(Clone, Copy, Debug)]
pub struct SkinBases {
    pub head: DVec2,
    pub neck: DVec2,
    pub torso: DVec2,
    pub d_front: DVec2,
    pub d_side: DVec2,
    pub d_back: DVec2,
}

/// Precomputed per-pose frame constants for batch evaluation of [`SkinBases`], matching
/// [`eval_skin_bases`] while avoiding redundant landmark and matrix setup per vertex.
#[derive(Clone, Copy, Debug)]
pub struct SkinFrameContext {
    hf: HeadFrame,
    hh: f64,
    eye_mid_v: f64,
    head_pivot: DVec2,
    body_pivot: DVec2,
    rot_head: glam::DMat2,
    angle_x: f64,
    angle_y: f64,
    angle_z_rad: f64,
    body_angle_x: f64,
    body_angle_y: f64,
    body_angle_z: f64,
    breath: f64,
    has_body_sway: bool,
    dx_front: f64,
    dx_side: f64,
    dx_back: f64,
    root_y_front: f64,
    root_y_side: f64,
    root_y_back: f64,
}

impl SkinFrameContext {
    pub fn new(lm: &Landmarks, pose: &Pose) -> Self {
        let hf = HeadFrame::from_landmarks(lm, 0, 0);
        let hh = hf.hh;
        let cx = hf.origin.x;
        let (_, eye_l_v) = hf.to_local(lm.eye_l.v());
        let (_, eye_r_v) = hf.to_local(lm.eye_r.v());
        let eye_mid_v = (eye_l_v + eye_r_v) * 0.5;
        let head_pivot = DVec2::new(cx, lm.chin.y);
        let body_pivot = DVec2::new(cx, lm.chin.y + hh * 1.15);
        let angle_z_rad = pose.angle_z.to_radians();
        let rot_head = glam::DMat2::from_angle(angle_z_rad);
        let has_body_sway = pose.body_angle_x != 0.0
            || pose.body_angle_y != 0.0
            || pose.body_angle_z != 0.0
            || pose.breath != 0.0;

        let (amp_f, off_f) = hair_sway_profile("hair_front");
        let (amp_s, off_s) = hair_sway_profile("hair_side_L");
        let (amp_b, off_b) = hair_sway_profile("hair_back");
        let dx_front = pose.hair.clamp(-1.5, 1.5) * hh * 0.04 * amp_f;
        let dx_side = (pose.hair + pose.hair_side).clamp(-1.5, 1.5) * hh * 0.04 * amp_s;
        let dx_back = (pose.hair + pose.hair_back).clamp(-1.5, 1.5) * hh * 0.04 * amp_b;

        Self {
            hf,
            hh,
            eye_mid_v,
            head_pivot,
            body_pivot,
            rot_head,
            angle_x: pose.angle_x,
            angle_y: pose.angle_y,
            angle_z_rad,
            body_angle_x: pose.body_angle_x,
            body_angle_y: pose.body_angle_y,
            body_angle_z: pose.body_angle_z,
            breath: pose.breath,
            has_body_sway,
            dx_front,
            dx_side,
            dx_back,
            root_y_front: lm.crown.y + hh * off_f,
            root_y_side: lm.crown.y + hh * off_s,
            root_y_back: lm.crown.y + hh * off_b,
        }
    }

    #[inline]
    fn body_sway(&self, p: DVec2, scale: f64) -> DVec2 {
        if !self.has_body_sway {
            return p;
        }
        let lift_weight = ((self.body_pivot.y - p.y) / (self.hh * 1.35)).clamp(0.0, 1.35);
        let shifted = DVec2::new(
            p.x + self.body_angle_x * self.hh * 0.0022 * lift_weight * scale,
            p.y + (self.body_angle_y * self.hh * 0.0014 - self.breath * self.hh * 0.015)
                * lift_weight
                * scale,
        );
        let rot = glam::DMat2::from_angle((self.body_angle_z * 0.45 * scale).to_radians());
        self.body_pivot + rot * (shifted - self.body_pivot)
    }

    /// Evaluates the 6 skin bases at rest point `point`, matching [`eval_skin_bases`].
    #[inline]
    pub fn eval_bases(&self, point: Point) -> SkinBases {
        let pt = point.v();
        let torso = self.body_sway(pt, 1.0);
        let (pu0, pv0) = self.hf.to_local(pt);

        // Head base (`"face"`)
        let x_fac = 1.0 - (pv0 - self.eye_mid_v).abs() / (self.hh * 2.0);
        let dx_ang = self.angle_x * self.hh * 0.0025 * x_fac;
        let dy_ang = self.angle_y * self.hh * 0.0018;
        let p_head = self.hf.to_world(pu0 + dx_ang, pv0 + dy_ang);
        let head = self.body_sway(
            self.head_pivot + self.rot_head * (p_head - self.head_pivot),
            1.0,
        );

        // Neck base (`"neck"`)
        let neck_w = ((self.hf.chin_v + self.hh * NECK_SPAN_HH - pv0) / (self.hh * NECK_SPAN_HH))
            .clamp(0.0, 1.0);
        let p_neck = self
            .hf
            .to_world(pu0 + dx_ang * neck_w, pv0 + dy_ang * neck_w);
        let rot_neck = glam::DMat2::from_angle(self.angle_z_rad * (neck_w * 0.78));
        let neck_posed = self.head_pivot + rot_neck * (p_neck - self.head_pivot);
        let neck = self.body_sway(neck_posed, 0.45 + 0.55 * neck_w);

        // Hair sway bases (`"hair_front"`, `"hair_side_L"`, `"hair_back"`) relative to `head`
        let hair_delta = |dx_sway: f64, root_y: f64| -> DVec2 {
            if dx_sway == 0.0 {
                return DVec2::ZERO;
            }
            let mut ph = p_head;
            ph.x += dx_sway * ((ph.y - root_y) / self.hh).clamp(0.0, 1.8);
            let hp = self.head_pivot + self.rot_head * (ph - self.head_pivot);
            self.body_sway(hp, 1.0) - head
        };

        SkinBases {
            head,
            neck,
            torso,
            d_front: hair_delta(self.dx_front, self.root_y_front),
            d_side: hair_delta(self.dx_side, self.root_y_side),
            d_back: hair_delta(self.dx_back, self.root_y_back),
        }
    }
}

/// Evaluates the 6 skinning basis deformers directly via `deform_uncoupled` (no formula drift).
pub fn eval_skin_bases(point: Point, lm: &Landmarks, pose: &Pose) -> SkinBases {
    let head = deform_uncoupled(point, "face", lm, pose).v();
    let neck = deform_uncoupled(point, "neck", lm, pose).v();
    let torso = deform_uncoupled(point, "clothes", lm, pose).v();
    let d_front = deform_uncoupled(point, "hair_front", lm, pose).v() - head;
    let d_side = deform_uncoupled(point, "hair_side_L", lm, pose).v() - head;
    let d_back = deform_uncoupled(point, "hair_back", lm, pose).v() - head;
    SkinBases {
        head,
        neck,
        torso,
        d_front,
        d_side,
        d_back,
    }
}

/// Evaluates the linear 6-channel skinning blend at a vertex given its 6 weights.
#[inline]
pub fn blend_skin_bases(bases: &SkinBases, w: &[f32; 6]) -> Point {
    let p = bases.head * w[0] as f64
        + bases.neck * w[1] as f64
        + bases.torso * w[2] as f64
        + bases.d_front * w[3] as f64
        + bases.d_side * w[4] as f64
        + bases.d_back * w[5] as f64;
    p.into()
}

/// Deforms mesh vertex `v_idx` using 6-channel Auto-Glue skin weights when present,
/// falling back to `deform_with_shapes` for facial expression layers and unweighted meshes.
pub fn deform_mesh_vertex(
    mesh: &Mesh,
    v_idx: usize,
    id: &str,
    lm: &Landmarks,
    pose: &Pose,
    shape_deform: Option<&ShapeDeformInput>,
) -> Point {
    let p = mesh.vertices[v_idx];
    if is_local_facial_part(id) {
        return deform_with_shapes(p, id, lm, pose, shape_deform);
    }
    if let Some(sw) = mesh.skin_weights.as_deref() {
        if sw.len() == mesh.vertices.len() * 6 {
            let off = v_idx * 6;
            let w = [
                sw[off],
                sw[off + 1],
                sw[off + 2],
                sw[off + 3],
                sw[off + 4],
                sw[off + 5],
            ];
            let bases = eval_skin_bases(p, lm, pose);
            return blend_skin_bases(&bases, &w);
        }
    }
    deform_with_shapes(p, id, lm, pose, shape_deform)
}

/// Batch-deforms every vertex of `mesh` for a single `(lm, pose)`, using `SkinFrameContext` when skinned.
pub fn deform_mesh_vertices_batch(
    mesh: &Mesh,
    id: &str,
    lm: &Landmarks,
    pose: &Pose,
    shape_deform: Option<&ShapeDeformInput>,
) -> Vec<Point> {
    if is_local_facial_part(id) {
        return mesh
            .vertices
            .iter()
            .map(|&v| deform_with_shapes(v, id, lm, pose, shape_deform))
            .collect();
    }
    if let Some(sw) = mesh.skin_weights.as_deref() {
        if sw.len() == mesh.vertices.len() * 6 {
            let ctx = SkinFrameContext::new(lm, pose);
            return mesh
                .vertices
                .iter()
                .enumerate()
                .map(|(vi, &v)| {
                    let off = vi * 6;
                    let w = [
                        sw[off],
                        sw[off + 1],
                        sw[off + 2],
                        sw[off + 3],
                        sw[off + 4],
                        sw[off + 5],
                    ];
                    blend_skin_bases(&ctx.eval_bases(v), &w)
                })
                .collect();
        }
    }
    mesh.vertices
        .iter()
        .map(|&v| deform_with_shapes(v, id, lm, pose, shape_deform))
        .collect()
}
