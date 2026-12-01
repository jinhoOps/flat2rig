//! Pixel blending and neighbour-colour fill of hidden areas.

use serde::{Deserialize, Serialize};
use std::collections::VecDeque;

use super::segment::neighbors;

/// Straight-alpha "over" of one RGBA pixel onto `dst` (8-bit, rounded). The CLI effective
/// composite and the T10 rest-invariance check of template synthesis use this one function.
#[inline]
pub fn blend_straight_pixel(dst: &mut [u8], src: [u8; 4]) {
    let sa = src[3] as f32 / 255.0;
    if sa <= 0.0 {
        return;
    }
    let da = dst[3] as f32 / 255.0;
    let inv = 1.0 - sa;
    let out_a = sa + da * inv;
    if out_a <= 1e-6 {
        return;
    }
    let d_w = da * inv;
    for c in 0..3 {
        let blended = (src[c] as f32 * sa + dst[c] as f32 * d_w) / out_a;
        dst[c] = blended.round().clamp(0.0, 255.0) as u8;
    }
    dst[3] = (out_a * 255.0).round().clamp(0.0, 255.0) as u8;
}

/// Combines a part's strict visible mask with any separated occlusion fill mask.
pub fn effective_part_mask(visible_mask: &[u8], fill_mask: Option<&[u8]>) -> Vec<u8> {
    visible_mask
        .iter()
        .enumerate()
        .map(|(i, v)| (*v).max(fill_mask.and_then(|f| f.get(i)).copied().unwrap_or(0)))
        .collect()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcclusionFillOutput {
    pub rgba: Vec<u8>,
    pub fill_mask: Vec<u8>,
    pub combined_mask: Vec<u8>,
    pub filled_pixels: usize,
    pub fill_kind: String,
    /// T9: region type of the part and how the fill colours were made (Rust only; the browser
    /// fallback `expandFillSeparated` leaves this unset = unclassified diffusion draft).
    pub fill_region: Option<crate::analysis::region_fill::RegionReport>,
    pub warning: Option<String>,
}

/// Expands boundary neighbor pixels strictly into unoccupied space, keeping `visible_mask` separated from `fill_mask`.
/// Erodes 2px inward before sampling colors so outermost lineart/hair shadows do not smear into occluded fills.
pub fn fill_occlusion(
    data: &[u8],
    visible_mask: &[u8],
    w: usize,
    h: usize,
    radius: usize,
    part_id: Option<&str>,
) -> OcclusionFillOutput {
    let len = w.saturating_mul(h);
    let active_len = len.min(visible_mask.len());
    let mut out = data.to_vec();
    let mut fill_mask = vec![0u8; len];
    let mut combined_mask = visible_mask.to_vec();
    let mut filled_pixels = 0usize;

    // 1. Compute inward boundary depth (0 = outer rim touching transparent/unowned pixel)
    let mut depth = vec![u8::MAX; len];
    let mut erode_q = VecDeque::new();
    for i in 0..active_len {
        if visible_mask[i] > 0 && neighbors(i, w, h).iter().any(|j| visible_mask[*j] == 0) {
            depth[i] = 0;
            erode_q.push_back(i);
        }
    }
    while let Some(i) = erode_q.pop_front() {
        let next_d = depth[i].saturating_add(1);
        if next_d > 2 {
            continue;
        }
        for j in neighbors(i, w, h) {
            if j < active_len && visible_mask[j] > 0 && depth[j] == u8::MAX {
                depth[j] = next_d;
                erode_q.push_back(j);
            }
        }
    }

    // 2. Pick deepest available interior (>= 2 -> >= 1 -> >= 0) and propagate clean interior RGB to rim.
    let min_seed_depth = [2u8, 1u8, 0u8]
        .into_iter()
        .find(|&d| (0..active_len).any(|i| visible_mask[i] > 0 && depth[i] >= d))
        .unwrap_or(0);
    let mut sample_rgb = vec![[0u8; 3]; len];
    let mut seed_ready = vec![false; len];
    let mut seed_q = VecDeque::new();
    for i in 0..active_len {
        if visible_mask[i] > 0 && depth[i] >= min_seed_depth {
            sample_rgb[i] = [data[i * 4], data[i * 4 + 1], data[i * 4 + 2]];
            seed_ready[i] = true;
            seed_q.push_back(i);
        }
    }
    while let Some(i) = seed_q.pop_front() {
        for j in neighbors(i, w, h) {
            if j < active_len && visible_mask[j] > 0 && !seed_ready[j] {
                sample_rgb[j] = sample_rgb[i];
                seed_ready[j] = true;
                seed_q.push_back(j);
            }
        }
    }

    // 3. BFS outward from visible rim into fill_mask using sample_rgb (leaving visible pixels untouched in `out`).
    let mut frontier = Vec::new();
    for i in 0..active_len {
        if visible_mask[i] > 0 && neighbors(i, w, h).iter().any(|j| visible_mask[*j] == 0) {
            frontier.push(i);
        }
    }
    for _ in 0..radius.min(256) {
        let mut next = Vec::new();
        for i in frontier {
            for j in neighbors(i, w, h) {
                if combined_mask[j] > 0 {
                    continue;
                }
                combined_mask[j] = 255;
                fill_mask[j] = 255;
                filled_pixels += 1;
                let mut sum_r = 0u32;
                let mut sum_g = 0u32;
                let mut sum_b = 0u32;
                let mut count = 0u32;
                for nb in neighbors(j, w, h) {
                    if nb != j
                        && (visible_mask[nb] > 0 || (fill_mask[nb] > 0 && out[nb * 4 + 3] > 0))
                    {
                        let rgb = if seed_ready[nb] {
                            sample_rgb[nb]
                        } else {
                            [out[nb * 4], out[nb * 4 + 1], out[nb * 4 + 2]]
                        };
                        sum_r += rgb[0] as u32;
                        sum_g += rgb[1] as u32;
                        sum_b += rgb[2] as u32;
                        count += 1;
                    }
                }
                let pixel = if let (Some(r), Some(g), Some(b)) = (
                    sum_r.checked_div(count),
                    sum_g.checked_div(count),
                    sum_b.checked_div(count),
                ) {
                    [r as u8, g as u8, b as u8, 255]
                } else if seed_ready[i] {
                    [sample_rgb[i][0], sample_rgb[i][1], sample_rgb[i][2], 255]
                } else {
                    [out[i * 4], out[i * 4 + 1], out[i * 4 + 2], 255]
                };
                sample_rgb[j] = [pixel[0], pixel[1], pixel[2]];
                seed_ready[j] = true;
                out[j * 4..j * 4 + 4].copy_from_slice(&pixel);
                next.push(j);
            }
        }
        if next.is_empty() {
            break;
        }
        frontier = next;
    }
    // T9: colours of the grown fill (shape unchanged) from the part's own clean inner seeds —
    // palette level set for tight cel palettes, local harmonic field otherwise — and outer-rim
    // decontamination of the visible texels. Structured / stroke parts keep the diffusion colours.
    let fill_region = if active_len == len && len > 0 {
        use crate::analysis::region_fill as rf;
        let role_kind = part_id.and_then(|id| {
            if id.ends_with("_iris") || id == "mouth_inner" {
                Some(rf::RegionKind::Semantic)
            } else if id.starts_with("brow") || id.ends_with("_upper") || id.ends_with("_lower") {
                Some(rf::RegionKind::Line)
            } else {
                None
            }
        });
        let lab = rf::ImageLab::new(data, len);
        let mut region = rf::analyze_layer(&rf::LayerInput {
            rgba: data,
            lab: &lab,
            w,
            h,
            vis: visible_mask,
            hidden: &fill_mask,
            exclude: None,
            band_radius: radius.clamp(12, 48),
            role_kind,
        });
        let field_ok = matches!(
            region.kind(),
            rf::RegionKind::FlatCel | rf::RegionKind::Texture
        );
        let rim_ok = region.kind() == rf::RegionKind::FlatCel;
        let filler = if field_ok && filled_pixels > 0 {
            rf::RegionFiller::new(&region, data, w, h)
        } else {
            None
        };
        region.report.synth = match &filler {
            _ if filled_pixels == 0 => "none".into(),
            Some(f) if f.snapped() => "palette_levelset".into(),
            Some(_) => "local_field".into(),
            None => "diffusion".into(),
        };
        if let Some(f) = &filler {
            for i in 0..len {
                if fill_mask[i] > 0 {
                    let c = f.color_at(i % w, i / w);
                    out[i * 4..i * 4 + 3].copy_from_slice(&c);
                }
            }
        }
        if rim_ok {
            let owner: Vec<i32> = visible_mask
                .iter()
                .map(|&v| if v > 0 { 0 } else { -1 })
                .collect();
            let ctx = rf::RimContext {
                rgba: data,
                lab: &lab,
                w,
                h,
                owner: &owner,
                background: None,
                use_outside_color: true,
            };
            region.report.rim =
                rf::decontaminate_rim(&mut out, visible_mask, 0, &region, &ctx, None).0;
        }
        Some(region.report)
    } else {
        None
    };
    let hidden_feature_part = part_id
        .map(|id| id.starts_with("eye") || id.starts_with("mouth") || id.starts_with("hair"))
        .unwrap_or(false);
    let warning = if hidden_feature_part {
        Some(
            "경계 2px 침식 내삽(neighbor)으로 외곽선 번짐을 줄였으나 가려진 눈·입·머리카락 내부 디테일은 자동 복원되지 않습니다."
                .to_string(),
        )
    } else {
        None
    };
    OcclusionFillOutput {
        rgba: out,
        fill_mask,
        combined_mask,
        filled_pixels,
        fill_kind: "neighbor".to_string(),
        fill_region,
        warning,
    }
}
