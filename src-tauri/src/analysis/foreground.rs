//! Foreground alpha of an illustration: existing cut-out, U²-Net, or border flood fill.

use std::collections::VecDeque;

use super::models::ModelRole;
use super::state::AnalysisState;
use crate::core;
use crate::inference;

pub(crate) type ForegroundAlphaOutput = (Vec<u8>, Option<Vec<u8>>, Option<String>);

/// Collects 4-connected components from `mask`, preventing diagonal ink bridges between hair locks.
pub(crate) fn find_connected_components_4(mask: &[bool], w: usize, h: usize) -> Vec<Vec<usize>> {
    let n = w * h;
    let mut visited = vec![false; n];
    let mut comps = Vec::new();
    let mut q = VecDeque::new();
    for (start, &flag) in mask.iter().enumerate() {
        if !flag || visited[start] {
            continue;
        }
        visited[start] = true;
        q.push_back(start);
        let mut pxs = Vec::new();
        while let Some(idx) = q.pop_front() {
            pxs.push(idx);
            let x = idx % w;
            let y = idx / w;
            if x > 0 {
                let ni = idx - 1;
                if mask[ni] && !visited[ni] {
                    visited[ni] = true;
                    q.push_back(ni);
                }
            }
            if x + 1 < w {
                let ni = idx + 1;
                if mask[ni] && !visited[ni] {
                    visited[ni] = true;
                    q.push_back(ni);
                }
            }
            if y > 0 {
                let ni = idx - w;
                if mask[ni] && !visited[ni] {
                    visited[ni] = true;
                    q.push_back(ni);
                }
            }
            if y + 1 < h {
                let ni = idx + w;
                if mask[ni] && !visited[ni] {
                    visited[ni] = true;
                    q.push_back(ni);
                }
            }
        }
        comps.push(pxs);
    }
    comps
}

fn clean_u2net_foreground(raw: Vec<u8>, w: usize, h: usize) -> Vec<u8> {
    let n = w * h;
    let mut a: Vec<u8> = raw
        .into_iter()
        .map(|v| {
            if v < 28 {
                0
            } else if v >= 164 {
                255
            } else {
                (((v as f32 - 28.0) / 136.0) * 255.0)
                    .round()
                    .clamp(0.0, 255.0) as u8
            }
        })
        .collect();
    if w.max(h) < 128 {
        return a;
    }
    let bool_fg: Vec<bool> = a.iter().map(|&v| v > 0).collect();
    let comps = find_connected_components_4(&bool_fg, w, h);
    let largest = comps.iter().map(|c| c.len()).max().unwrap_or(0);
    let min_keep = (largest / 120).clamp(32, 240);
    for comp in comps {
        if comp.len() < min_keep {
            for idx in comp {
                a[idx] = 0;
            }
        }
    }
    // Fill interior low-alpha holes enclosed inside opaque character silhouette (e.g., pale sweaters/bangs).
    let mut visited = vec![false; n];
    let mut q = std::collections::VecDeque::new();
    for x in 0..w {
        for y in [0, h - 1] {
            let idx = y * w + x;
            if a[idx] < 180 && !visited[idx] {
                visited[idx] = true;
                q.push_back(idx);
            }
        }
    }
    for y in 0..h {
        for x in [0, w - 1] {
            let idx = y * w + x;
            if a[idx] < 180 && !visited[idx] {
                visited[idx] = true;
                q.push_back(idx);
            }
        }
    }
    while let Some(i) = q.pop_front() {
        let x = i % w;
        let y = i / w;
        for nb in [
            (x > 0).then(|| i - 1),
            (x + 1 < w).then(|| i + 1),
            (y > 0).then(|| i - w),
            (y + 1 < h).then(|| i + w),
        ]
        .into_iter()
        .flatten()
        {
            if !visited[nb] && a[nb] < 180 {
                visited[nb] = true;
                q.push_back(nb);
            }
        }
    }
    for i in 0..n {
        if !visited[i] && a[i] < 255 {
            a[i] = 255;
        }
    }
    a
}

fn has_existing_cutout_alpha(rgba: &[u8], w: usize, h: usize) -> bool {
    let n = w * h;
    if n == 0 || w < 2 || h < 2 {
        return false;
    }
    let transparent_px = rgba.as_chunks::<4>().0.iter().filter(|p| p[3] < 16).count();
    let mut border_total = 0usize;
    let mut border_trans = 0usize;
    for x in 0..w {
        for y in [0, h - 1] {
            border_total += 1;
            if rgba[(y * w + x) * 4 + 3] < 16 {
                border_trans += 1;
            }
        }
    }
    for y in 0..h {
        for x in [0, w - 1] {
            border_total += 1;
            if rgba[(y * w + x) * 4 + 3] < 16 {
                border_trans += 1;
            }
        }
    }
    transparent_px * 50 >= n && border_trans * 2 >= border_total.max(1)
}

pub(crate) fn resolve_foreground_alpha(
    state: &AnalysisState,
    rgba: &[u8],
    w: usize,
    h: usize,
    tolerance: f64,
    u2net_path: Option<&str>,
) -> Result<ForegroundAlphaOutput, String> {
    if tolerance <= 0.0 {
        return Ok((core::foreground(rgba, w, h, 0.0), None, None));
    }
    if has_existing_cutout_alpha(rgba, w, h) {
        let fg: Vec<u8> = rgba.as_chunks::<4>().0.iter().map(|p| p[3]).collect();
        return Ok((fg, None, None));
    }
    if let Some(p) = u2net_path {
        let (raw, hash) = inference::background_alpha(std::path::Path::new(p), rgba, w, h)?;
        let a = clean_u2net_foreground(raw, w, h);
        return Ok((a.clone(), Some(a), Some(hash)));
    }
    let bg_path = state
        .registry
        .lock()
        .map_err(|_| "Registry lock poisoned".to_string())?
        .resolve_path(ModelRole::Background);
    if let Some(p) = bg_path {
        if let Ok((raw, hash)) = inference::background_alpha(&p, rgba, w, h) {
            let a = clean_u2net_foreground(raw, w, h);
            return Ok((a.clone(), Some(a), Some(hash)));
        }
    }
    Ok((
        core::foreground(rgba, w, h, tolerance.clamp(0.0, 180.0)),
        None,
        None,
    ))
}
