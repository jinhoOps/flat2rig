//! B3 mouth rig frame.

use glam::DVec2;

use super::geometry::{HeadFrame, Landmarks};

/// B3 mouth rig frame derived from the mouth part masks (`derive_mouth_frame`).
/// Distinguishes cover-style PSD mouths (full-height pre-drawn `mouth_inner` covered by
/// skin-backed `mouth_upper`/`mouth_lower`) from legacy/auto-segmented stretch-style mouths.
#[derive(Clone, Debug, PartialEq)]
pub struct MouthFrame {
    /// True when `mouth_inner` is a pre-drawn full-height cavity covered by `mouth_upper`/`mouth_lower`.
    pub cover_style: bool,
    /// True when `mouth_inner` has visible (`mask >= 16`) pixels at rest.
    pub rest_visible: bool,
    /// Head-local horizontal center and half-width of the mouth.
    pub center_u: f64,
    pub half_w: f64,
    /// Head-local vertical extent of `mouth_inner` effective mask (`inner_top_v <= inner_bot_v`).
    pub inner_top_v: f64,
    pub inner_bot_v: f64,
    /// Head-local seam line where `mouth_upper` and `mouth_lower` meet at rest.
    pub lip_seam_v: f64,
    /// Head-local upward travel of `mouth_upper` at `mouth = 1.0`.
    pub upper_open_span: f64,
    /// Head-local downward travel of `mouth_lower` at `mouth = 1.0`.
    pub lower_open_span: f64,
}

/// Derives a [`MouthFrame`] from the visible and effective (`mask ∪ fillMask`) masks of
/// `mouth_inner`, `mouth_upper`, and `mouth_lower`. Mirrors TS `deriveMouthFrame`.
pub fn derive_mouth_frame(
    lm: &Landmarks,
    ids: &[String],
    visible: &[Vec<u8>],
    effective: &[Vec<u8>],
    w: usize,
    h: usize,
) -> Option<MouthFrame> {
    if w == 0 || h == 0 || ids.len() != effective.len() {
        return None;
    }
    let inner_idx = ids.iter().position(|id| id == "mouth_inner")?;
    let upper_idx = ids.iter().position(|id| id == "mouth_upper");
    let lower_idx = ids.iter().position(|id| id == "mouth_lower");

    let inner_eff = &effective[inner_idx];
    if inner_eff.len() != w * h {
        return None;
    }
    let inner_vis = visible.get(inner_idx).filter(|m| m.len() == w * h);
    let upper_eff = upper_idx
        .and_then(|i| effective.get(i))
        .filter(|m| m.len() == w * h);
    let lower_eff = lower_idx
        .and_then(|i| effective.get(i))
        .filter(|m| m.len() == w * h);

    let hf = HeadFrame::from_landmarks(lm, w, h);
    let hh = hf.hh;
    let dist = hf.eye_dist;
    let (_, mouth_v) = hf.to_local(lm.mouth.v());

    let mut inner_eff_px = 0usize;
    let mut inner_covered_px = 0usize;
    let mut inner_vis_px = 0usize;
    let mut inner_min_u = f64::INFINITY;
    let mut inner_max_u = f64::NEG_INFINITY;
    let mut inner_top_v = f64::INFINITY;
    let mut inner_bot_v = f64::NEG_INFINITY;

    let mut upper_px = 0usize;
    let mut upper_bot_v = f64::NEG_INFINITY;

    let mut lower_px = 0usize;
    let mut lower_top_v = f64::INFINITY;
    let mut lower_bot_v = f64::NEG_INFINITY;

    for y in 0..h {
        let row = y * w;
        for x in 0..w {
            let idx = row + x;
            let ie = inner_eff[idx];
            let ue = upper_eff.map_or(0, |m| m[idx]);
            let le = lower_eff.map_or(0, |m| m[idx]);
            if ie < 64 && ue < 64 && le < 64 {
                if inner_vis.is_some_and(|m| m[idx] >= 16) {
                    inner_vis_px += 1;
                }
                continue;
            }
            if inner_vis.is_some_and(|m| m[idx] >= 16) {
                inner_vis_px += 1;
            }
            let (u, v) = hf.to_local(DVec2::new(x as f64 + 0.5, y as f64 + 0.5));
            if ie >= 64 {
                inner_eff_px += 1;
                if ue >= 64 || le >= 64 {
                    inner_covered_px += 1;
                }
                inner_min_u = inner_min_u.min(u);
                inner_max_u = inner_max_u.max(u);
                inner_top_v = inner_top_v.min(v);
                inner_bot_v = inner_bot_v.max(v);
            }
            if ue >= 64 {
                upper_px += 1;
                upper_bot_v = upper_bot_v.max(v);
            }
            if le >= 64 {
                lower_px += 1;
                lower_top_v = lower_top_v.min(v);
                lower_bot_v = lower_bot_v.max(v);
            }
        }
    }

    if inner_eff_px < 16 {
        return None;
    }

    let cover_ratio = inner_covered_px as f64 / inner_eff_px as f64;
    let inner_h = (inner_bot_v - inner_top_v).max(0.0);
    let lower_h = if lower_px > 0 {
        (lower_bot_v - lower_top_v).max(0.0)
    } else {
        0.0
    };
    let cover_style = (upper_px > 0 || lower_px > 0)
        && cover_ratio >= 0.45
        && inner_h >= (hh * 0.055).max(12.0)
        && lower_h >= inner_h * 0.40;
    let rest_visible = inner_vis_px > 0;
    let center_u = 0.5 * (inner_min_u + inner_max_u);
    let half_w = (0.5 * (inner_max_u - inner_min_u)).max(dist * 0.08);
    let lip_seam_v = if upper_px > 0 && lower_px > 0 {
        0.5 * (upper_bot_v + lower_top_v)
    } else {
        mouth_v
    };
    let upper_open_span =
        ((lip_seam_v - inner_top_v).max(hh * 0.012) * 0.65).clamp(hh * 0.012, hh * 0.045);
    let chin_margin = ((hf.chin_v - lip_seam_v) * 0.55).max(hh * 0.03);
    let lower_open_span = (inner_bot_v - lip_seam_v)
        .max(hh * 0.03)
        .min(chin_margin)
        .min(hh * 0.11);

    Some(MouthFrame {
        cover_style,
        rest_visible,
        center_u,
        half_w,
        inner_top_v,
        inner_bot_v,
        lip_seam_v,
        upper_open_span,
        lower_open_span,
    })
}
