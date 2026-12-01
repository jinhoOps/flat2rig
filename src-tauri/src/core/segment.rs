//! Geometric part partition of a flat illustration (single-image path and browser fallback).

use glam::DVec2;

use super::geometry::{HeadFrame, Landmarks, IDS};

pub fn foreground(data: &[u8], w: usize, h: usize, tolerance: f64) -> Vec<u8> {
    let n = w * h;
    let mut mask: Vec<u8> = data.as_chunks::<4>().0.iter().map(|p| p[3]).collect();
    if tolerance <= 0. {
        return mask;
    }
    let samples: Vec<&[u8]> = [0, w - 1, (h - 1) * w, n - 1]
        .iter()
        .map(|i| &data[i * 4..i * 4 + 3])
        .collect();
    let mut seen = vec![false; n];
    let mut queue = std::collections::VecDeque::new();
    let visit = |i: usize,
                 seen: &mut Vec<bool>,
                 mask: &mut Vec<u8>,
                 queue: &mut std::collections::VecDeque<usize>| {
        if seen[i] {
            return;
        }
        seen[i] = true;
        if mask[i] < 4
            || samples.iter().any(|c| {
                (0..3)
                    .map(|j| (data[i * 4 + j] as f64 - c[j] as f64).powi(2))
                    .sum::<f64>()
                    .sqrt()
                    < tolerance
            })
        {
            mask[i] = 0;
            queue.push_back(i);
        }
    };
    for x in 0..w {
        visit(x, &mut seen, &mut mask, &mut queue);
        visit((h - 1) * w + x, &mut seen, &mut mask, &mut queue);
    }
    for y in 0..h {
        visit(y * w, &mut seen, &mut mask, &mut queue);
        visit(y * w + w - 1, &mut seen, &mut mask, &mut queue);
    }
    while let Some(i) = queue.pop_front() {
        for j in neighbors(i, w, h) {
            visit(j, &mut seen, &mut mask, &mut queue);
        }
    }
    mask
}

pub(super) fn neighbors(i: usize, w: usize, h: usize) -> Vec<usize> {
    let mut out = Vec::with_capacity(4);
    if !i.is_multiple_of(w) {
        out.push(i - 1);
    }
    if i % w + 1 < w {
        out.push(i + 1);
    }
    if i >= w {
        out.push(i - w);
    }
    if i + w < w * h {
        out.push(i + w);
    }
    out
}

#[inline]
pub(super) fn ellipse_uv(u: f64, v: f64, cu: f64, cv: f64, rx: f64, ry: f64) -> bool {
    let dx = (u - cu) / rx.max(1.);
    let dy = (v - cv) / ry.max(1.);
    dx * dx + dy * dy <= 1.
}

pub fn separate(
    data: &[u8],
    w: usize,
    h: usize,
    lm: &Landmarks,
    tolerance: f64,
    alpha: Option<&[u8]>,
) -> Vec<Vec<u8>> {
    let fg = alpha
        .map(Vec::from)
        .unwrap_or_else(|| foreground(data, w, h, tolerance));
    let mut parts = vec![vec![0; w * h]; IDS.len()];
    let frame = HeadFrame::from_landmarks(lm, w, h);
    let dist = frame.eye_dist;
    let ew = dist * 0.32;
    let eh = dist * 0.16;
    let hh = frame.hh;
    let face_cv = frame.crown_v + hh * 0.55;
    let (eye_r_u, eye_r_v) = frame.to_local(lm.eye_r.v());
    let (eye_l_u, eye_l_v) = frame.to_local(lm.eye_l.v());
    let (mouth_u, mouth_v) = frame.to_local(lm.mouth.v());
    for i in 0..w * h {
        if fg[i] == 0 {
            continue;
        }
        let p = DVec2::new((i % w) as f64, (i / w) as f64);
        let (u, v) = frame.to_local(p);
        let mut idx = 0;
        if v > frame.chin_v + hh * 0.22 {
            idx = 1;
        } else if v > frame.chin_v && u.abs() < dist * 1.02 * 0.42 {
            idx = 2;
        }
        if ellipse_uv(u, v, 0.0, face_cv, dist * 1.02, hh * 0.49) {
            idx = 3;
        }
        if v < eye_l_v.min(eye_r_v) - hh * 0.22
            && ellipse_uv(u, v, 0.0, face_cv, dist * 1.02 * 1.1, hh * 0.49 * 1.1)
        {
            idx = 17;
        }
        for (side, (eu, ev)) in [(0, (eye_r_u, eye_r_v)), (1, (eye_l_u, eye_l_v))] {
            if ellipse_uv(u, v, eu, ev - eh * 2.1, ew * 1.02, eh * 0.3) {
                idx = 12 + side;
            }
            if ellipse_uv(u, v, eu, ev, ew, eh) {
                idx = 4 + side * 4;
                if ellipse_uv(u, v, eu, ev, ew * 0.46, eh * 0.95) {
                    idx += 1;
                }
                if v < ev - eh * 0.55 {
                    idx = 7 + side * 4;
                }
                if v > ev + eh * 0.65 {
                    idx = 6 + side * 4;
                }
            }
        }
        if ellipse_uv(u, v, mouth_u, mouth_v, dist * 0.18, dist * 0.065) {
            idx = if v < mouth_v - dist * 0.018 {
                16
            } else if v > mouth_v + dist * 0.018 {
                15
            } else {
                14
            };
        }
        parts[idx][i] = fg[i].min(data[i * 4 + 3]);
    }
    parts
}
