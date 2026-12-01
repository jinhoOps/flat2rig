//! Click refinement of one part mask with cached MobileSAM embeddings.

use std::collections::VecDeque;

use serde::{Deserialize, Serialize};

use super::foreground::resolve_foreground_alpha;
use super::models::ModelRole;
use super::segmentation::{
    crop_rgba_region, decode_sam_prompts, encode_sam_embeddings, uncrop_mask, PromptInput,
    SAM_PREPROCESS_VERSION,
};
use super::state::{hash_rgba_bytes, AnalysisState, SamEmbeddingCache};
use crate::core::Landmarks;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptCandidateMask {
    pub index: usize,
    pub iou_score: f32,
    pub mask: Vec<u8>,
    pub pixel_count: usize,
    pub diagnostics: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RefinePromptOutput {
    pub part_id: String,
    pub best_index: usize,
    pub candidates: Vec<PromptCandidateMask>,
    pub used_face_crop: bool,
    pub decoder_sha256: String,
    pub encoder_sha256: String,
}

#[derive(Debug, Clone, Copy)]
pub struct CropRect {
    pub x0: usize,
    pub y0: usize,
    pub w: usize,
    pub h: usize,
}

impl CropRect {
    pub fn key(self) -> String {
        format!("{}:{}:{}:{}", self.x0, self.y0, self.w, self.h)
    }

    pub fn contains_point(self, x: f64, y: f64) -> bool {
        x >= self.x0 as f64
            && y >= self.y0 as f64
            && x < (self.x0 + self.w) as f64
            && y < (self.y0 + self.h) as f64
    }
}

pub fn compute_face_crop_rect(landmarks: &Landmarks, w: usize, h: usize) -> CropRect {
    let eye_dist = ((landmarks.eye_l.x - landmarks.eye_r.x).powi(2)
        + (landmarks.eye_l.y - landmarks.eye_r.y).powi(2))
    .sqrt()
    .max(w as f64 * 0.08);
    let cx = 0.5 * (landmarks.eye_l.x + landmarks.eye_r.x);
    let cy = 0.45 * (landmarks.eye_l.y + landmarks.eye_r.y) + 0.55 * landmarks.mouth.y;
    let half = (eye_dist * 1.9).max(96.0);
    let x0 = (cx - half).floor().clamp(0.0, (w.saturating_sub(2)) as f64) as usize;
    let y0 = (cy - half).floor().clamp(0.0, (h.saturating_sub(2)) as f64) as usize;
    let x1 = (cx + half).ceil().clamp((x0 + 2) as f64, w as f64) as usize;
    let y1 = (cy + half).ceil().clamp((y0 + 2) as f64, h as f64) as usize;
    CropRect {
        x0,
        y0,
        w: (x1 - x0).max(2),
        h: (y1 - y0).max(2),
    }
}

pub fn get_or_encode_full_sam(
    state: &AnalysisState,
    rgba: &[u8],
    w: usize,
    h: usize,
    image_hash: &str,
) -> Result<SamEmbeddingCache, String> {
    let model_hash = {
        let mut reg = state
            .registry
            .lock()
            .map_err(|_| "Registry lock poisoned".to_string())?;
        let (_, hash) = reg.get_session(ModelRole::PartEncoder, false)?;
        hash
    };
    {
        let guard = state
            .sam_cache
            .lock()
            .map_err(|_| "SAM cache lock poisoned".to_string())?;
        if let Some(ref cached) = *guard {
            if cached.image_hash == image_hash
                && cached.model_hash == model_hash
                && cached.preprocess_version == SAM_PREPROCESS_VERSION
                && cached.orig_w == w
                && cached.orig_h == h
            {
                return Ok(cached.clone());
            }
        }
    }
    let mut reg = state
        .registry
        .lock()
        .map_err(|_| "Registry lock poisoned".to_string())?;
    let fresh = encode_sam_embeddings(&mut reg, rgba, w, h, image_hash.to_string(), None)?;
    if let Ok(mut guard) = state.sam_cache.lock() {
        *guard = Some(fresh.clone());
    }
    Ok(fresh)
}

pub(crate) fn get_or_encode_crop_sam(
    state: &AnalysisState,
    rgba: &[u8],
    w: usize,
    h: usize,
    image_hash: &str,
    rect: CropRect,
) -> Result<SamEmbeddingCache, String> {
    let crop_key = rect.key();
    let model_hash = {
        let mut reg = state
            .registry
            .lock()
            .map_err(|_| "Registry lock poisoned".to_string())?;
        let (_, hash) = reg.get_session(ModelRole::PartEncoder, false)?;
        hash
    };
    {
        let guard = state
            .sam_crop_cache
            .lock()
            .map_err(|_| "SAM crop cache lock poisoned".to_string())?;
        if let Some(ref cached) = *guard {
            if cached.image_hash == image_hash
                && cached.model_hash == model_hash
                && cached.preprocess_version == SAM_PREPROCESS_VERSION
                && cached.crop_key.as_deref() == Some(&crop_key)
            {
                return Ok(cached.clone());
            }
        }
    }
    let crop_rgba = crop_rgba_region(rgba, w, h, rect.x0, rect.y0, rect.w, rect.h);
    let mut reg = state
        .registry
        .lock()
        .map_err(|_| "Registry lock poisoned".to_string())?;
    let fresh = encode_sam_embeddings(
        &mut reg,
        &crop_rgba,
        rect.w,
        rect.h,
        image_hash.to_string(),
        Some(crop_key),
    )?;
    if let Ok(mut guard) = state.sam_crop_cache.lock() {
        *guard = Some(fresh.clone());
    }
    Ok(fresh)
}

fn connected_components_over_min(mask: &[u8], w: usize, h: usize, min_area: usize) -> usize {
    let mut visited = vec![false; w * h];
    let mut comps = 0usize;
    let mut queue = VecDeque::new();
    for y in 0..h {
        for x in 0..w {
            let idx = y * w + x;
            if visited[idx] || mask[idx] <= 8 {
                continue;
            }
            visited[idx] = true;
            queue.push_back((x, y));
            let mut area = 0usize;
            while let Some((cx, cy)) = queue.pop_front() {
                area += 1;
                let neighbors = [
                    (cx.wrapping_sub(1), cy),
                    (cx + 1, cy),
                    (cx, cy.wrapping_sub(1)),
                    (cx, cy + 1),
                ];
                for (nx, ny) in neighbors {
                    if nx < w && ny < h {
                        let ni = ny * w + nx;
                        if !visited[ni] && mask[ni] > 8 {
                            visited[ni] = true;
                            queue.push_back((nx, ny));
                        }
                    }
                }
            }
            if area >= min_area {
                comps += 1;
            }
        }
    }
    comps
}

pub fn diagnose_part_mask(
    id: &str,
    mask: &[u8],
    rgba: &[u8],
    w: usize,
    h: usize,
    confidence: f64,
) -> (usize, Vec<String>) {
    let mut pixel_count = 0usize;
    let mut bg_leak = 0usize;
    for i in 0..(w * h) {
        if mask[i] > 8 {
            pixel_count += 1;
            if rgba[i * 4 + 3] < 8 {
                bg_leak += 1;
            }
        }
    }
    let mut diag = Vec::new();
    if pixel_count == 0 {
        diag.push("empty".into());
        return (0, diag);
    }
    let single_body_part = !id.starts_with("hair") && id != "body" && !id.starts_with("clothes");
    if single_body_part {
        let comps = connected_components_over_min(mask, w, h, 12);
        if comps > 3 {
            diag.push(format!("fragmented:{comps}"));
        }
    }
    if bg_leak > 16 {
        diag.push(format!("background_leak:{bg_leak}"));
    }
    if confidence > 0.0 && confidence < 0.55 {
        diag.push("low_confidence".into());
    }
    (pixel_count, diag)
}

/// Interactive single-part refinement using cached MobileSAM embeddings (**decoder-only**).
#[allow(clippy::too_many_arguments)]
pub fn refine_part_with_prompts(
    state: &AnalysisState,
    rgba: &[u8],
    w: usize,
    h: usize,
    landmarks: &Landmarks,
    part_id: &str,
    prompts: &[PromptInput],
    tolerance: f64,
) -> Result<RefinePromptOutput, String> {
    if prompts.is_empty() {
        return Err("Click at least one point on the canvas".into());
    }
    let image_hash = hash_rgba_bytes(rgba, w, h);
    let (fg, _, _) = resolve_foreground_alpha(state, rgba, w, h, tolerance, None)?;

    let is_face_detail =
        part_id.starts_with("eye") || part_id.starts_with("brow") || part_id.starts_with("mouth");
    let rect = compute_face_crop_rect(landmarks, w, h);
    let all_in_crop = is_face_detail && prompts.iter().all(|p| rect.contains_point(p.x, p.y));

    let (cache, mapped_prompts): (SamEmbeddingCache, Vec<PromptInput>) = if all_in_crop {
        let c = get_or_encode_crop_sam(state, rgba, w, h, &image_hash, rect)?;
        let mp = prompts
            .iter()
            .map(|p| PromptInput {
                x: p.x - rect.x0 as f64,
                y: p.y - rect.y0 as f64,
                label: p.label,
            })
            .collect();
        (c, mp)
    } else {
        let c = get_or_encode_full_sam(state, rgba, w, h, &image_hash)?;
        (c, prompts.to_vec())
    };

    let dec = {
        let mut reg = state
            .registry
            .lock()
            .map_err(|_| "Registry lock poisoned".to_string())?;
        decode_sam_prompts(&mut reg, &cache, &mapped_prompts, None)?
    };

    let mut candidates = Vec::with_capacity(dec.masks.len());
    for (slot, m) in dec.masks.into_iter().enumerate() {
        let mut full_mask = if all_in_crop {
            uncrop_mask(&m, rect.w, rect.h, rect.x0, rect.y0, w, h)
        } else {
            m
        };
        for i in 0..(w * h) {
            full_mask[i] = if full_mask[i] > 128 { fg[i] } else { 0 };
        }
        // Strip isolated MobileSAM micro-specks (< 20px) containing no positive click prompt
        // so manual click refinements never leave fragmented edge noise.
        let n_px = w * h;
        let mut seen = vec![false; n_px];
        let mut q = VecDeque::new();
        for start in 0..n_px {
            if seen[start] || full_mask[start] == 0 {
                continue;
            }
            seen[start] = true;
            q.push_back(start);
            let mut comp = Vec::new();
            let mut has_pos = false;
            while let Some(cur) = q.pop_front() {
                comp.push(cur);
                let cx = cur % w;
                let cy = cur / w;
                if !has_pos {
                    has_pos = prompts.iter().any(|p| {
                        p.label > 0
                            && (p.x - cx as f64).abs() <= 2.5
                            && (p.y - cy as f64).abs() <= 2.5
                    });
                }
                for nb in [
                    (cx > 0).then(|| cur - 1),
                    (cx + 1 < w).then(|| cur + 1),
                    (cy > 0).then(|| cur - w),
                    (cy + 1 < h).then(|| cur + w),
                ]
                .into_iter()
                .flatten()
                {
                    if !seen[nb] && full_mask[nb] > 0 {
                        seen[nb] = true;
                        q.push_back(nb);
                    }
                }
            }
            if !has_pos && comp.len() < 20 {
                for idx in comp {
                    full_mask[idx] = 0;
                }
            }
        }
        let iou = dec.iou_scores[slot];
        let (pixel_count, diagnostics) =
            diagnose_part_mask(part_id, &full_mask, rgba, w, h, iou as f64);
        candidates.push(PromptCandidateMask {
            index: slot,
            iou_score: iou,
            mask: full_mask,
            pixel_count,
            diagnostics,
        });
    }

    let best_index =
        select_best_prompt_candidate(part_id, &candidates, prompts, &fg, w, h, dec.best_idx);

    Ok(RefinePromptOutput {
        part_id: part_id.to_string(),
        best_index,
        candidates,
        used_face_crop: all_in_crop,
        decoder_sha256: dec.decoder_sha256,
        encoder_sha256: cache.model_hash,
    })
}

fn max_prompt_area_ratio(part_id: &str) -> f64 {
    if part_id.starts_with("eye") || part_id.starts_with("brow") || part_id.starts_with("mouth") {
        0.18
    } else if part_id.starts_with("hair_front")
        || part_id.starts_with("hair_side")
        || part_id.starts_with("acc_")
        || part_id == "face"
        || part_id == "neck"
    {
        0.65
    } else {
        0.94
    }
}

fn point_in_mask_radius(mask: &[u8], w: usize, h: usize, px: f64, py: f64, radius: i32) -> bool {
    let cx = px.round() as i32;
    let cy = py.round() as i32;
    for dy in -radius..=radius {
        let yy = cy + dy;
        if yy < 0 || yy >= h as i32 {
            continue;
        }
        for dx in -radius..=radius {
            let xx = cx + dx;
            if xx < 0 || xx >= w as i32 {
                continue;
            }
            if mask[yy as usize * w + xx as usize] > 128 {
                return true;
            }
        }
    }
    false
}

/// Prefer MobileSAM candidate slot 1 (UI candidate #2) when plausible within part area budget
/// and prompt constraints, avoiding oversized whole-head slot 2/3 masks winning raw IoU.
fn select_best_prompt_candidate(
    part_id: &str,
    candidates: &[PromptCandidateMask],
    prompts: &[PromptInput],
    fg: &[u8],
    w: usize,
    h: usize,
    fallback_best: usize,
) -> usize {
    if candidates.is_empty() {
        return fallback_best;
    }
    let fg_pixels = fg.iter().filter(|&&v| v > 128).count().max(1);
    let min_px = 16usize.min(fg_pixels);
    let max_ratio = max_prompt_area_ratio(part_id);
    let pos_count = prompts.iter().filter(|p| p.label > 0).count();

    let mut best_slot = candidates[0].index;
    let mut best_score = f64::NEG_INFINITY;

    for c in candidates {
        let ratio = c.pixel_count as f64 / fg_pixels as f64;
        let in_budget = c.pixel_count >= min_px && ratio <= max_ratio;
        let mut pos_hits = 0usize;
        let mut neg_hits = 0usize;
        for p in prompts {
            let hit = point_in_mask_radius(&c.mask, w, h, p.x, p.y, 2);
            if p.label > 0 {
                if hit {
                    pos_hits += 1;
                }
            } else if hit {
                neg_hits += 1;
            }
        }

        let mut score = (c.iou_score as f64).clamp(0.0, 1.0);
        if pos_count > 0 {
            score += 2.0 * (pos_hits as f64 / pos_count as f64);
            if pos_hits == 0 {
                score -= 1.5;
            }
        }
        score -= 2.5 * (neg_hits as f64);
        if !in_budget {
            score -= 1.6;
        }
        if c.index == 1 && in_budget && (pos_count == 0 || pos_hits > 0) {
            // MobileSAM slot 1 ("후보 #2") isolates crisp local sub-parts best on anime faces.
            score += 0.35;
        }
        if score > best_score {
            best_score = score;
            best_slot = c.index;
        }
    }
    best_slot
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prompt_selector_prefers_candidate_2_over_oversized_higher_iou() {
        let w = 100usize;
        let h = 100usize;
        let fg = vec![255u8; w * h];
        let mut slot0 = vec![0u8; w * h];
        let mut slot1 = vec![0u8; w * h];
        let slot2 = vec![255u8; w * h]; // 100% fg: oversized whole-head mask
        let mut slot3 = vec![0u8; w * h];
        for y in 20..30 {
            for x in 20..35 {
                slot0[y * w + x] = 255;
                slot1[y * w + x] = 255;
            }
        }
        for y in 15..55 {
            for x in 10..60 {
                slot3[y * w + x] = 255;
            }
        }
        let candidates = vec![
            PromptCandidateMask {
                index: 0,
                iou_score: 0.72,
                pixel_count: 150,
                mask: slot0,
                diagnostics: vec![],
            },
            PromptCandidateMask {
                index: 1,
                iou_score: 0.85,
                pixel_count: 150,
                mask: slot1,
                diagnostics: vec![],
            },
            PromptCandidateMask {
                index: 2,
                iou_score: 0.94,
                pixel_count: w * h,
                mask: slot2,
                diagnostics: vec![],
            },
            PromptCandidateMask {
                index: 3,
                iou_score: 0.89,
                pixel_count: 2000,
                mask: slot3,
                diagnostics: vec![],
            },
        ];
        let prompts = vec![PromptInput {
            x: 25.0,
            y: 25.0,
            label: 1,
        }];
        let chosen =
            select_best_prompt_candidate("eyeL_upper", &candidates, &prompts, &fg, w, h, 2);
        assert_eq!(chosen, 1);
    }
}
