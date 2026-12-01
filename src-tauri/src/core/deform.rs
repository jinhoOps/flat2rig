//! The deformation field of every part (mirrored in `src/engine.ts`).

use glam::DVec2;

use super::coupling::{
    coupled_neck_field, coupling_class, hair_back_neck_share, seam_coupling_weights, CouplingClass,
    NECK_SPAN_HH,
};
use super::eye::deform_eye;
use super::geometry::{HeadFrame, Landmarks, Point};
use super::pose::{Pose, ShapeDeformInput};
use super::roles::infer_part_role;

pub(super) fn hair_sway_profile(id: &str) -> (f64, f64) {
    let strand_idx = id
        .rsplit('_')
        .next()
        .and_then(|s| s.parse::<usize>().ok())
        .unwrap_or(1)
        .max(1);
    let strand_boost = 1.0 + (strand_idx.saturating_sub(1).min(4) as f64) * 0.10;
    if id.starts_with("hair_side") {
        (1.22 * strand_boost, 0.15)
    } else if id.starts_with("hair_back") {
        (0.85 * strand_boost, 0.10)
    } else {
        (1.0 * strand_boost, 0.0)
    }
}

pub(super) fn apply_body_sway(
    p: DVec2,
    body_pivot: DVec2,
    hh: f64,
    pose: &Pose,
    scale: f64,
) -> DVec2 {
    if pose.body_angle_x == 0.
        && pose.body_angle_y == 0.
        && pose.body_angle_z == 0.
        && pose.breath == 0.
    {
        return p;
    }
    let lift_weight = ((body_pivot.y - p.y) / (hh * 1.35)).clamp(0.0, 1.35);
    let shifted = DVec2::new(
        p.x + pose.body_angle_x * hh * 0.0022 * lift_weight * scale,
        p.y + (pose.body_angle_y * hh * 0.0014 - pose.breath * hh * 0.015) * lift_weight * scale,
    );
    let rot = glam::DMat2::from_angle((pose.body_angle_z * 0.45 * scale).to_radians());
    body_pivot + rot * (shifted - body_pivot)
}

/// `deform` with the pose's own eye/mouth shape input (`Pose::shape`, set by envelope poses).
pub fn deform(point: Point, id: &str, lm: &Landmarks, pose: &Pose) -> Point {
    deform_with_shapes(point, id, lm, pose, pose.shape.as_ref())
}

/// T13b uncoupled per-layer field (the pre-T13b `deform`). Kept public for before/after
/// measurements and the Rust/TS parity fixture; rendering uses `deform`.
pub fn deform_uncoupled(point: Point, id: &str, lm: &Landmarks, pose: &Pose) -> Point {
    deform_uncoupled_with_shapes(point, id, lm, pose, pose.shape.as_ref())
}

pub fn deform_with_shapes(
    point: Point,
    id: &str,
    lm: &Landmarks,
    pose: &Pose,
    shape_deform: Option<&ShapeDeformInput>,
) -> Point {
    let raw = deform_uncoupled_with_shapes(point, id, lm, pose, shape_deform);
    if !lm.modes.seam_coupling {
        return raw;
    }
    let class = coupling_class(id);
    if class == CouplingClass::None {
        return raw;
    }
    let wts = seam_coupling_weights(point, id, lm);
    match class {
        CouplingClass::Neck => coupled_neck_field(point, raw.v(), &wts, lm, pose).into(),
        CouplingClass::Collar => {
            if wts.collar <= 0.0 {
                return raw;
            }
            // Neck-base field: raw neck blended toward the body (no neck-top ↔ head term).
            let raw_neck = deform_uncoupled(point, "neck", lm, pose).v();
            let base = coupled_neck_field(point, raw_neck, &wts, lm, pose);
            (raw.v() + (base - raw.v()) * wts.collar).into()
        }
        CouplingClass::Hair => {
            if wts.hair_root <= 0.0 && wts.hair_body <= 0.0 {
                return raw;
            }
            // `head` = the hair field without its sway (hair follows the head exactly like `face`).
            let head = deform_uncoupled(point, "face", lm, pose).v();
            let mut p = raw.v() + (head - raw.v()) * wts.hair_root;
            if wts.hair_body > 0.0 {
                // B2: exchange the head-follow part for the coupled torso field; `raw − head` (the
                // sway) is untouched, so the sway amplitude is the same at every point.
                let mut torso = deform_with_shapes(point, "clothes", lm, pose, None).v();
                let hf = HeadFrame::from_landmarks(lm, 0, 0);
                let neck_share = hair_back_neck_share(&hf, infer_part_role(id, None), point);
                if neck_share > 0.0 {
                    let neck = deform_with_shapes(point, "neck", lm, pose, None).v();
                    torso += (neck - torso) * neck_share;
                }
                p += (torso - head) * wts.hair_body;
            }
            p.into()
        }
        CouplingClass::None => raw,
    }
}

pub(super) fn deform_uncoupled_with_shapes(
    point: Point,
    id: &str,
    lm: &Landmarks,
    pose: &Pose,
    shape_deform: Option<&ShapeDeformInput>,
) -> Point {
    let hf = HeadFrame::from_landmarks(lm, 0, 0);
    let hh = hf.hh;
    let dist = hf.eye_dist;
    let cx = hf.origin.x;
    let body_pivot = DVec2::new(cx, lm.chin.y + hh * 1.15);
    if id == "body" || id.starts_with("clothes") || id == "hands" || id.starts_with("hands_") {
        return apply_body_sway(point.v(), body_pivot, hh, pose, 1.0).into();
    }
    let (mut pu, mut pv) = hf.to_local(point.v());
    let (mouth_u, mouth_v) = hf.to_local(lm.mouth.v());
    let (_, eye_l_v) = hf.to_local(lm.eye_l.v());
    let (_, eye_r_v) = hf.to_local(lm.eye_r.v());
    let eye_mid_v = (eye_l_v + eye_r_v) * 0.5;
    let is_sub_layer = id.contains("_sub_");
    if id.starts_with("eye") {
        (pu, pv) = deform_eye(pu, pv, id, lm, &hf, pose, shape_deform);
    }
    if id.starts_with("brow") {
        let (brow_y, brow_form) = if id.starts_with("browL") {
            (pose.brow_l_y, pose.brow_l_form)
        } else {
            (pose.brow_r_y, pose.brow_r_form)
        };
        pv -= brow_y * hh * 0.045;
        let inner_factor = 1.0 - (pu.abs() / (dist * 0.65)).clamp(0.0, 1.0);
        pv -= brow_form * hh * 0.028 * inner_factor;
    }
    if id.starts_with("mouth") {
        let m_shape = shape_deform.and_then(|s| s.mouth);
        let cover_mf = if !is_sub_layer {
            lm.mouth_frame.as_ref().filter(|m| m.cover_style)
        } else {
            None
        };
        if let Some(mf) = cover_mf {
            let open = pose.mouth.clamp(0.0, 1.0);
            let form = pose.mouth_form;
            let shape_offset_y = m_shape.map_or(0.0, |ms| ms.offset_y * hh * 0.04);
            if let Some(ms) = m_shape {
                pu += ms.offset_x * dist * 0.12;
                pu = mf.center_u + (pu - mf.center_u) * ms.width;
            }
            let mdx = pu - mf.center_u;
            pu += mdx * form * 0.14;
            let mnx = (pu - mf.center_u) / mf.half_w.max(1.0);
            let m_center = (1.0 - mnx * mnx).max(0.0);
            let corner_w = mnx.abs().clamp(0.0, 1.2);
            let mut corner_dv = -form * hh * 0.016 * corner_w * corner_w;
            let mut upper_curve_dv = 0.0;
            let mut lower_curve_dv = 0.0;
            if let Some(ms) = m_shape {
                corner_dv -= ms.corner * hh * 0.028 * corner_w * corner_w;
                upper_curve_dv -= ms.upper_curve_delta * hh * 0.024 * m_center;
                lower_curve_dv += ms.lower_curve_delta * hh * 0.026 * m_center;
            }
            let upper_dv =
                corner_dv - open * mf.upper_open_span * (0.45 + 0.55 * m_center) + upper_curve_dv;
            let lower_dv =
                corner_dv + open * mf.lower_open_span * (0.35 + 0.65 * m_center) + lower_curve_dv;
            if id == "mouth_upper" {
                pv += shape_offset_y + upper_dv;
                if let Some(ms) = m_shape {
                    pv = mf.lip_seam_v
                        + (pv - mf.lip_seam_v) * (1.0 + ms.roundness_delta * 0.3 * m_center);
                }
            } else if id == "mouth_lower" {
                pv += shape_offset_y + lower_dv;
                if let Some(ms) = m_shape {
                    pv = mf.lip_seam_v
                        + (pv - mf.lip_seam_v) * (1.0 + ms.roundness_delta * 0.3 * m_center);
                }
            } else if id == "mouth_inner" {
                if open > 1e-5 || form.abs() > 1e-5 || m_shape.is_some() {
                    pv += shape_offset_y + corner_dv * 0.35;
                    let ap_top = mf.lip_seam_v + upper_dv + shape_offset_y - 2.0;
                    let ap_bot = mf.lip_seam_v + lower_dv + shape_offset_y + 2.0;
                    if ap_bot < ap_top {
                        pv = 0.5 * (ap_top + ap_bot);
                    } else {
                        pv = pv.clamp(ap_top, ap_bot);
                    }
                }
            } else {
                pv += shape_offset_y + corner_dv;
            }
        } else {
            if let Some(m_shape) = m_shape {
                pu += m_shape.offset_x * dist * 0.12;
                pv += m_shape.offset_y * hh * 0.04;
                pu = mouth_u + (pu - mouth_u) * m_shape.width;
                let mnx = (pu - mouth_u) / (dist * 0.16).max(1.0);
                let m_center = (1.0 - mnx * mnx).max(0.0);
                let m_corner_w = mnx.abs().clamp(0.0, 1.2);
                pv -= m_shape.corner * hh * 0.028 * m_corner_w * m_corner_w;
                pv = mouth_v + (pv - mouth_v) * (1.0 + m_shape.roundness_delta * 0.3 * m_center);
                let upper_w = if id == "mouth_upper" || id == "mouth_sub_lip" {
                    1.0
                } else {
                    ((mouth_v + hh * 0.02 - pv) / (hh * 0.04).max(1.0)).clamp(0.0, 1.0)
                };
                let lower_w = if id == "mouth_lower" || id == "mouth_sub_lip" {
                    1.0
                } else {
                    ((pv - (mouth_v - hh * 0.02)) / (hh * 0.04).max(1.0)).clamp(0.0, 1.0)
                };
                pv -= m_shape.upper_curve_delta * hh * 0.024 * m_center * upper_w;
                pv += m_shape.lower_curve_delta * hh * 0.026 * m_center * lower_w;
            }
            if !is_sub_layer {
                let mdx = pu - mouth_u;
                let corner_w = (mdx.abs() / (dist * 0.18).max(1.)).clamp(0., 1.2);
                pu += mdx * pose.mouth_form * 0.14;
                pv -= pose.mouth_form * hh * 0.016 * corner_w * corner_w;
                if id == "mouth_upper" {
                    pv -= pose.mouth * hh * 0.012;
                }
                if id == "mouth_lower" {
                    pv += pose.mouth * hh * 0.045;
                }
                if id == "mouth_inner" {
                    pv = mouth_v + (pv - mouth_v) * (1. + pose.mouth * 2.);
                }
            }
        }
    }
    let weight = if id == "neck" {
        ((hf.chin_v + hh * NECK_SPAN_HH - pv) / (hh * NECK_SPAN_HH)).clamp(0., 1.)
    } else {
        1.
    };
    pu += pose.angle_x * hh * 0.0025 * weight * (1. - (pv - eye_mid_v).abs() / (hh * 2.));
    pv += pose.angle_y * hh * 0.0018 * weight;
    let mut p = hf.to_world(pu, pv);
    if id.starts_with("hair") {
        let (amp, root_offset) = hair_sway_profile(id);
        let role_param = if id.starts_with("hair_side") {
            pose.hair_side
        } else if id.starts_with("hair_back") {
            pose.hair_back
        } else {
            0.0
        };
        let sway_param = (pose.hair + role_param).clamp(-1.5, 1.5);
        let root_y = lm.crown.y + hh * root_offset;
        p.x += sway_param * hh * 0.04 * amp * ((p.y - root_y) / hh).clamp(0., 1.8);
    } else if id.starts_with("hat") {
        // Crown stays locked to the skull; lower hood flaps breathe subtly with hair sway.
        let sway_param = pose.hair.clamp(-1.5, 1.5);
        let root_y = lm.crown.y + hh * 0.45;
        p.x += sway_param * hh * 0.04 * 0.18 * ((p.y - root_y) / hh).clamp(0., 1.8);
    } else if id == "acc_hairpin" || id == "acc_ribbon" || id.starts_with("acc_ribbon") {
        let sway_param = pose.hair.clamp(-1.5, 1.5);
        p.x += sway_param * hh * 0.04 * 0.45 * ((p.y - lm.crown.y) / hh).clamp(0., 1.8);
    }
    let pivot = DVec2::new(cx, lm.chin.y);
    let rot_weight = if id == "neck" { weight * 0.78 } else { weight };
    let rot = glam::DMat2::from_angle(pose.angle_z.to_radians() * rot_weight);
    let head_posed = pivot + rot * (p - pivot);
    let body_follow = if id == "neck" {
        0.45 + 0.55 * weight
    } else {
        1.0
    };
    apply_body_sway(head_posed, body_pivot, hh, pose, body_follow).into()
}
