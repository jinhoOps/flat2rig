//! Part roles and the overlap they need.

use serde::{Deserialize, Serialize};

use super::geometry::{HeadFrame, Landmarks};

/// Resolution- and motion-proportional underlap margins (`fillMask`) derived from `HeadFrame`
/// and `deform_with_shapes` worst-case relative displacements across opposing head/body/hair poses.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PartOverlapMargins {
    pub neck_collar_x: usize,
    pub neck_collar_y: usize,
    pub neck_chin_y: usize,
    pub face_scalp_margin: usize,
    pub eye_gaze_x: usize,
    pub eye_gaze_y: usize,
    pub hair_side_front_seam: usize,
    pub hair_hat_root: usize,
    pub hair_back_underlap: usize,
    pub clothes_hair_underlap: usize,
}

/// Computes per-seam hidden-area (`fillMask`) underlap budgets proportional to `HeadFrame.hh`,
/// `HeadFrame.eye_dist`, and `deform_with_shapes` / `hair_sway_profile` / `apply_body_sway` maxima.
pub fn part_overlap_margins(lm: &Landmarks, w: usize, h: usize) -> PartOverlapMargins {
    let hf = HeadFrame::from_landmarks(lm, w, h);
    let hh = hf.hh.max(12.0);
    let eye_dist = hf.eye_dist.max(8.0);
    let head_dx_max = 30.0 * hh * 0.0025;
    let head_dy_max = 30.0 * hh * 0.0018;
    let body_dx_max = (10.0 * 0.0022 * 1.15 + (10.0 * 0.45_f64).to_radians()) * hh;
    let body_dy_max = (10.0 * 0.0014 + 0.015) * 1.15 * hh;
    let head_tilt_sin = (30.0_f64).to_radians().sin();
    let neck_rot_sin = (30.0 * 0.78 * 0.5_f64).to_radians().sin();

    let neck_collar_x = ((0.55 * head_dx_max + 0.35 * hh * neck_rot_sin + 0.55 * body_dx_max + 4.0)
        .max(eye_dist * 0.22))
    .ceil() as usize;
    let neck_collar_y = ((head_dy_max + 0.55 * body_dy_max + eye_dist * 0.27 * head_tilt_sin + 4.0)
        .max(eye_dist * 0.18))
    .ceil() as usize;
    let neck_chin_y = ((head_dy_max + eye_dist * 0.28 * head_tilt_sin + hh * 0.04 + 4.0)
        .max(eye_dist * 0.18))
    .ceil() as usize;
    let face_scalp_margin = ((0.08 * hh + 4.0).max(eye_dist * 0.14)).ceil() as usize;
    let eye_gaze_x = ((eye_dist * 0.065) + 3.0).ceil() as usize;
    let eye_gaze_y = ((eye_dist * 0.055) + 3.0).ceil() as usize;
    let hair_side_front_seam = ((0.082 * hh + 4.0).max(eye_dist * 0.15)).ceil() as usize;
    let hair_hat_root = ((0.068 * hh + 4.0).max(eye_dist * 0.13)).ceil() as usize;
    let hair_back_underlap = ((head_dx_max + hh * 0.04 * 0.85 * 1.5 * 1.8 + hh * 0.06 + 4.0)
        .max(eye_dist * 0.30))
    .ceil() as usize;
    let clothes_hair_underlap =
        ((1.5 * hh * 0.04 * 1.22 * 1.8 + 4.0).max(eye_dist * 0.22)).ceil() as usize;

    PartOverlapMargins {
        neck_collar_x,
        neck_collar_y,
        neck_chin_y,
        face_scalp_margin,
        eye_gaze_x,
        eye_gaze_y,
        hair_side_front_seam,
        hair_hat_root,
        hair_back_underlap,
        clothes_hair_underlap,
    }
}

/// Part role mirroring TS `PartRole` (`src/types.ts`). Serialized names match the TS strings.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum PartRole {
    #[serde(rename = "hair_front")]
    HairFront,
    #[serde(rename = "hair_side_L")]
    HairSideL,
    #[serde(rename = "hair_side_R")]
    HairSideR,
    #[serde(rename = "hair_back")]
    HairBack,
    #[serde(rename = "hat")]
    Hat,
    #[serde(rename = "accessory")]
    Accessory,
    #[serde(rename = "hands")]
    Hands,
    #[serde(rename = "body")]
    Body,
    #[serde(rename = "clothes")]
    Clothes,
    #[serde(rename = "neck")]
    Neck,
    #[serde(rename = "face")]
    Face,
    #[serde(rename = "eye")]
    Eye,
    #[serde(rename = "brow")]
    Brow,
    #[serde(rename = "mouth")]
    Mouth,
    #[serde(rename = "other")]
    Other,
}

/// Strips trailing `_(overlay|back)(_\d+)?` depth suffixes before ID prefix matching
/// (preserving `"hair_back*"` as `HairBack`).
pub(super) fn strip_layer_depth_suffix(id: &str) -> &str {
    let stem = match id.rsplit_once('_') {
        Some((prefix, num)) if !num.is_empty() && num.bytes().all(|c| c.is_ascii_digit()) => prefix,
        _ => id,
    };
    if let Some(base) = stem.strip_suffix("_overlay") {
        if !base.is_empty() {
            return base;
        }
    }
    if let Some(base) = stem.strip_suffix("_back") {
        if !base.is_empty() && base != "hair" {
            return base;
        }
    }
    id
}

/// Rust counterpart of TS `inferPartRole`: an explicit role always wins; otherwise the role is
/// resolved from the part ID. This is the single Rust ID→role fallback; keep it in lockstep with
/// `src/types.ts` (guarded by `tests/fixtures/fill-radius-parity.json`).
pub fn infer_part_role(id: &str, explicit_role: Option<PartRole>) -> PartRole {
    if let Some(role) = explicit_role {
        return role;
    }
    let id = strip_layer_depth_suffix(id);
    if id.starts_with("hair_side_L") {
        PartRole::HairSideL
    } else if id.starts_with("hair_side_R") {
        PartRole::HairSideR
    } else if id.starts_with("hair_side") {
        PartRole::HairSideL
    } else if id.starts_with("hair_back") {
        PartRole::HairBack
    } else if id.starts_with("hair") {
        PartRole::HairFront
    } else if id == "hat" || id.starts_with("hat_") {
        PartRole::Hat
    } else if id.starts_with("acc_") || id.starts_with("accessory") {
        PartRole::Accessory
    } else if id == "clothes_hands"
        || id == "hands"
        || id.starts_with("hands_")
        || id == "arm_L"
        || id == "arm_R"
    {
        PartRole::Hands
    } else if id == "body" {
        PartRole::Body
    } else if id == "clothes" || id.starts_with("clothes_") {
        PartRole::Clothes
    } else if id == "neck" {
        PartRole::Neck
    } else if id == "face" || id == "face_detail" {
        PartRole::Face
    } else if id.starts_with("eye") {
        PartRole::Eye
    } else if id.starts_with("brow") {
        PartRole::Brow
    } else if id.starts_with("mouth") {
        PartRole::Mouth
    } else {
        PartRole::Other
    }
}

/// Within the `eye` role, the white/iris sublayers are the ones occluded by lids/brows and need
/// gaze-travel underlap; lids/lashes are occluders and use the generic radius.
pub(crate) fn is_eye_occluded_sublayer(id: &str) -> bool {
    id.ends_with("_white") || id.ends_with("_iris")
}

/// Returns the motion-proportional manual/fallback occlusion fill radius for a part, dispatched by
/// its role (explicit or inferred via `infer_part_role`), identically to TS `recommendedFillRadius`.
pub fn recommended_fill_radius(
    part_id: &str,
    explicit_role: Option<PartRole>,
    lm: &Landmarks,
    w: usize,
    h: usize,
) -> usize {
    let m = part_overlap_margins(lm, w, h);
    let hf = HeadFrame::from_landmarks(lm, w, h);
    let generic = ((hf.eye_dist.max(8.0) * 0.08).ceil() as usize).max(6);
    match infer_part_role(part_id, explicit_role) {
        PartRole::HairBack => m.hair_back_underlap,
        PartRole::HairFront | PartRole::HairSideL | PartRole::HairSideR => {
            m.hair_side_front_seam.max(m.hair_hat_root)
        }
        PartRole::Neck => m.neck_collar_x.max(m.neck_collar_y).max(m.neck_chin_y),
        PartRole::Face => m.face_scalp_margin,
        PartRole::Body | PartRole::Clothes | PartRole::Hands => m.clothes_hair_underlap,
        PartRole::Eye if is_eye_occluded_sublayer(part_id) => m.eye_gaze_x.max(m.eye_gaze_y),
        _ => generic,
    }
}

/// Returns true for local facial expression layers (`eye*`, `brow*`, `mouth*`, `*_sub_*`) that
/// keep direct analytical `deform_with_shapes` instead of 6-channel skin weights.
#[inline]
pub fn is_local_facial_part(id: &str) -> bool {
    id.starts_with("eye")
        || id.starts_with("brow")
        || id.starts_with("mouth")
        || id.contains("_sub_")
}
