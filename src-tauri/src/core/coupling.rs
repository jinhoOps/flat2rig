//! T13b / B2 coupling of neighbouring fields at seams.

use glam::DVec2;
use serde::Serialize;

use super::deform::{deform_uncoupled, hair_sway_profile};
use super::geometry::{smoothstep01, HeadFrame, Landmarks, Point};
use super::pose::Pose;
use super::roles::{infer_part_role, PartRole};
use super::torso::torso_top_at;

// -------------------------------------------------------------------------------------------------
// T13b — coupled seam deformation
// -------------------------------------------------------------------------------------------------
//
// Each layer keeps its own (uncoupled) displacement field `own(x)`. Near a seam the layer is blended
// toward its partner's field: `coupled(x) = own(x) + c(x) · (partner(x) − own(x))`, with `c = 1` on
// the seam line and smoothly falling to `0` at the falloff distance. Beyond the falloff the field is
// *exactly* the uncoupled one, so every point far from a seam (crown, face centre, hair tips, torso
// centre, irises) keeps its full motion. Parameter ranges and coefficients are untouched; only the
// *relative* displacement across the seam shrinks. Mirrored 1:1 in `src/engine.ts` (`deform`).
//
// - Neck top ↔ head: the neck follows the head (`face` field) fully above the chin line and fades
//   back to its own damped follow over `NECK_HEAD_COUPLING_FALLOFF_HH` head heights below it.
// - Neck base ↔ body: the neck blends toward the body field over its own head-follow span
//   (`NECK_SPAN_HH`, the same span its uncoupled weight uses), reaching the body field at the base.
// - Collar ↔ neck base: body/clothes inside the neck column (`COLLAR_COUPLING_*_ED` eye distances
//   around the head axis) blend toward the *neck-base* field (raw neck blended toward the body by the
//   neck-base weight) with weight `column · neck_body`. The collar never inherits the neck-top ↔
//   head term, so clothes just under the chin keep the body field and do not turn with the head;
//   the collar meets the neck only where the neck itself is attached to the body. Outside the
//   column (shoulders) and below the neck span (torso) clothes are unchanged.
// - Hair root ↔ scalp: hair layers blend toward the head field inside `HAIR_ROOT_COUPLING_BAND_HH`
//   head heights below their sway root (C¹ sway onset instead of a kink); beyond it sway is unchanged.

/// Neck head-follow span below the chin (head heights). Shared by the uncoupled neck weight and the
/// neck-base ↔ body coupling, so the two cannot drift apart.
pub const NECK_SPAN_HH: f64 = 0.42;

/// Neck-top ↔ head coupling falloff below the chin line (head heights).
pub const NECK_HEAD_COUPLING_FALLOFF_HH: f64 = 0.06;

/// Hair-root ↔ scalp coupling band below each strand's sway root (head heights).
pub const HAIR_ROOT_COUPLING_BAND_HH: f64 = 0.25;

/// Collar column: full coupling within this |u| (eye distances) of the head axis…
pub const COLLAR_COUPLING_INNER_ED: f64 = 0.35;

/// …fading to none at this |u|.
pub const COLLAR_COUPLING_OUTER_ED: f64 = 0.60;

/// B2 minimum hair → body vertical transition band (head heights). Wide enough at `|dx| = 0` that
/// `angleY` + `breath` never fold; grows linearly with `|dx|` via `HAIR_BODY_BAND_X_RATIO`.
pub const HAIR_BODY_MIN_BAND_HH: f64 = 0.22;

/// B2 lateral scaling of the hair → body transition band (`band >= ratio · |x - cx|`). Guarantees
/// `(1.5 / band) · |x - cx| · sin(30°) ≤ 0.65 < 1` at any horizontal distance from the head axis.
pub const HAIR_BODY_BAND_X_RATIO: f64 = 1.15;

/// B2 outside the face (`|pu| ≥ outer_start_inner·ed` → `outer_start_outer·ed`), the floor for the
/// transition start rises smoothly from `mouth_v` toward `eye_mid_v` for wide shoulder-draping hair.
/// Inside the face (`|pu| ≤ inner·ed`), `y0 ≥ mouth_v` keeps bangs above the mouth 100% on the head.
pub const HAIR_BODY_OUTER_START_INNER_ED: f64 = 0.70;

pub const HAIR_BODY_OUTER_START_OUTER_ED: f64 = 1.10;

/// B2 `hair_back` directly behind the neck (`|dx| ≤ inner·ed`) blends toward `neck`
/// (`HAIR_BACK_NECK_MAX_SHARE`) so it stays behind `clothes > neck` gaps while still reducing
/// `clothes > hair_back` separation; fades smoothly to `clothes` by `outer·ed`.
pub const HAIR_BACK_NECK_INNER_ED: f64 = 0.25;

pub const HAIR_BACK_NECK_OUTER_ED: f64 = 0.45;

pub const HAIR_BACK_NECK_MAX_SHARE: f64 = 0.40;

/// Seam-coupling weights at a rest-space point for a layer (`0` = uncoupled).
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeamCouplingWeights {
    /// Neck → head (`face`) field blend near the chin line.
    pub neck_head: f64,
    /// Neck → body field blend toward the neck base.
    pub neck_body: f64,
    /// Body/clothes → neck-base field blend (`column(|u|) · neck_body`; never the neck-top term).
    pub collar: f64,
    /// Hair → head field blend inside the root band.
    pub hair_root: f64,
    /// B2 hair → torso (coupled `clothes`) field blend below the chin line: `0` at the chin line,
    /// `1` at and below the torso top of the column (`torso_top_at`). Only the head-follow part of
    /// the hair field is exchanged; the hair's own sway displacement is kept in full.
    pub hair_body: f64,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum CouplingClass {
    Neck,
    Collar,
    Hair,
    None,
}

pub(super) fn coupling_class(id: &str) -> CouplingClass {
    let role = infer_part_role(id, None);
    if role == PartRole::Neck {
        CouplingClass::Neck
    } else if matches!(
        role,
        PartRole::HairFront | PartRole::HairSideL | PartRole::HairSideR | PartRole::HairBack
    ) {
        CouplingClass::Hair
    } else if matches!(role, PartRole::Body | PartRole::Clothes) {
        CouplingClass::Collar
    } else {
        CouplingClass::None
    }
}

pub(super) fn neck_coupling(hf: &HeadFrame, pv: f64) -> (f64, f64) {
    let hh = hf.hh;
    (
        1.0 - smoothstep01(
            hf.chin_v,
            hf.chin_v + hh * NECK_HEAD_COUPLING_FALLOFF_HH,
            pv,
        ),
        smoothstep01(hf.chin_v, hf.chin_v + hh * NECK_SPAN_HH, pv),
    )
}

/// Coupling weights the T13b `deform` uses for `id` at rest point `point` (independent of the pose).
pub fn seam_coupling_weights(point: Point, id: &str, lm: &Landmarks) -> SeamCouplingWeights {
    let hf = HeadFrame::from_landmarks(lm, 0, 0);
    let (pu, pv) = hf.to_local(point.v());
    let mut out = SeamCouplingWeights::default();
    match coupling_class(id) {
        CouplingClass::Neck => {
            (out.neck_head, out.neck_body) = neck_coupling(&hf, pv);
        }
        CouplingClass::Collar => {
            // Only the neck-base (body-side) component; the neck-top ↔ head weight stays 0.
            let (_, neck_body) = neck_coupling(&hf, pv);
            let column = 1.0
                - smoothstep01(
                    hf.eye_dist * COLLAR_COUPLING_INNER_ED,
                    hf.eye_dist * COLLAR_COUPLING_OUTER_ED,
                    pu.abs(),
                );
            out.neck_body = neck_body;
            out.collar = column * neck_body;
        }
        CouplingClass::Hair => {
            let (_, root_offset) = hair_sway_profile(id);
            let root_y = lm.crown.y + hf.hh * root_offset;
            let t = (point.y - root_y) / hf.hh;
            out.hair_root = 1.0 - smoothstep01(0.0, HAIR_ROOT_COUPLING_BAND_HH, t);
            out.hair_body = hair_body_weight(&hf, lm, point);
        }
        CouplingClass::None => {}
    }
    out
}

/// B2 hair → torso transition band `(y0, y1)` in canvas Y at `point`. Unified across all hair roles
/// so `hair_front`/`hair_side` and `hair_back` share the same field and never separate at hair-hair
/// seams. Anchors `y1` at `torso_top_at` by pulling `y0 = (top - min_band).max(y_floor)` upward
/// (clamped at `mouth_v` inside the face so bangs above the mouth stay 100% on the head, rising to
/// `eye_mid_v` outside the face), then `y1 = top.max(y0 + min_band)` guarantees `y1 - y0 >= min_band`.
pub(crate) fn hair_body_band(hf: &HeadFrame, lm: &Landmarks, point: Point) -> Option<(f64, f64)> {
    let frame = lm.torso_frame.as_deref().filter(|f| !f.is_empty())?;
    let (pu, _) = hf.to_local(point.v());
    let (_, mouth_v) = hf.to_local(lm.mouth.v());
    let (_, eye_l_v) = hf.to_local(lm.eye_l.v());
    let (_, eye_r_v) = hf.to_local(lm.eye_r.v());
    let eye_mid_v = (eye_l_v + eye_r_v) * 0.5;
    let outer_t = smoothstep01(
        hf.eye_dist * HAIR_BODY_OUTER_START_INNER_ED,
        hf.eye_dist * HAIR_BODY_OUTER_START_OUTER_ED,
        pu.abs(),
    );
    let v_floor = mouth_v + (eye_mid_v - mouth_v) * outer_t;
    let y_floor = hf.to_world(pu, v_floor).y;
    let dx = point.x - hf.origin.x;
    let min_band = (hf.hh * HAIR_BODY_MIN_BAND_HH).max(dx.abs() * HAIR_BODY_BAND_X_RATIO);
    let top = torso_top_at(frame, dx);
    let y0 = (top - min_band).max(y_floor);
    let y1 = top.max(y0 + min_band);
    Some((y0, y1))
}

/// B2 hair → torso blend at `point`: smooth C¹ S-curve `smoothstep(y0, y1, point.y)` with band
/// width `≥ max(0.22·hh, 1.15·|x - cx|)` so head rotation never folds or kinks hair.
pub(super) fn hair_body_weight(hf: &HeadFrame, lm: &Landmarks, point: Point) -> f64 {
    if !lm.modes.hair_body_coupling {
        return 0.0;
    }
    let Some((y0, y1)) = hair_body_band(hf, lm, point) else {
        return 0.0;
    };
    smoothstep01(y0, y1, point.y)
}

/// B2 neck-column share for `hair_back`: directly behind the neck (`|dx| ≤ 0.25·ed`), `hair_back`
/// follows `neck` instead of `clothes` so it does not pull away from `clothes > neck` gaps.
pub(super) fn hair_back_neck_share(hf: &HeadFrame, role: PartRole, point: Point) -> f64 {
    if role != PartRole::HairBack {
        return 0.0;
    }
    let abs_dx = (point.x - hf.origin.x).abs();
    HAIR_BACK_NECK_MAX_SHARE
        * (1.0
            - smoothstep01(
                hf.eye_dist * HAIR_BACK_NECK_INNER_ED,
                hf.eye_dist * HAIR_BACK_NECK_OUTER_ED,
                abs_dx,
            ))
}

/// Coupled neck field at `point` given the raw (uncoupled) neck displacement there.
pub(super) fn coupled_neck_field(
    point: Point,
    raw_neck: DVec2,
    wts: &SeamCouplingWeights,
    lm: &Landmarks,
    pose: &Pose,
) -> DVec2 {
    let mut n = raw_neck;
    if wts.neck_head > 0.0 {
        let head = deform_uncoupled(point, "face", lm, pose).v();
        n += (head - n) * wts.neck_head;
    }
    if wts.neck_body > 0.0 {
        let body = deform_uncoupled(point, "body", lm, pose).v();
        n += (body - n) * wts.neck_body;
    }
    n
}
