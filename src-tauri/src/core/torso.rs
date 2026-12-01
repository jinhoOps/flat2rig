//! B2 torso attachment line.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

use super::geometry::{HeadFrame, Landmarks};
use super::roles::{infer_part_role, PartRole};

/// B2 torso frame column width (eye distances).
pub const TORSO_FRAME_BIN_ED: f64 = 0.125;

/// B2 maximum slope |d(top)/dx| of the smoothed torso top line (prevents sharp shoulder cliffs).
pub const TORSO_FRAME_MAX_SLOPE: f64 = 0.50;

/// One torso attachment column sample in world canvas coordinates relative to `HeadFrame::origin.x`.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TorsoFrameSample {
    /// Horizontal offset from `hf.origin.x` (`x - cx`, canvas pixels).
    pub u: f64,
    /// Smoothed top canvas Y of the torso (`body`/`clothes`/`hands`) layers in this column.
    pub top: f64,
}

/// B2: smoothed top line of the torso layers (roles `body` / `clothes` / `hands`, effective alpha
/// ≥ 128, canvas `y ≥ mouth.y`) per `TORSO_FRAME_BIN_ED`-wide column relative to `hf.origin.x`.
/// World-space `(x, y)` keeps tilted heads from skewing the shoulder line; Lipschitz slope clamping
/// and two binomial passes keep the transition C¹-smooth without shoulder cliffs.
pub fn derive_torso_frame(
    lm: &Landmarks,
    ids: &[String],
    effective: &[Vec<u8>],
    w: usize,
    h: usize,
) -> Option<Vec<TorsoFrameSample>> {
    let hf = HeadFrame::from_landmarks(lm, 0, 0);
    let bin = hf.eye_dist * TORSO_FRAME_BIN_ED;
    let cx = hf.origin.x;
    let min_y = lm.mouth.y;
    let mut tops: BTreeMap<i64, f64> = BTreeMap::new();
    for (p, id) in ids.iter().enumerate() {
        if !matches!(
            infer_part_role(id, None),
            PartRole::Body | PartRole::Clothes | PartRole::Hands
        ) {
            continue;
        }
        let Some(m) = effective.get(p) else { continue };
        for y in 0..h {
            let cy = y as f64 + 0.5;
            if cy < min_y {
                continue;
            }
            let row = y * w;
            for x in 0..w {
                if m[row + x] < 128 {
                    continue;
                }
                let dx = x as f64 + 0.5 - cx;
                let k = (dx / bin).floor() as i64;
                let top = y as f64;
                tops.entry(k).and_modify(|t| *t = t.min(top)).or_insert(top);
            }
        }
    }
    let (&k0, _) = tops.iter().next()?;
    let (&k1, _) = tops.iter().next_back()?;
    let mut raw: Vec<f64> = (k0..=k1)
        .map(|k| {
            if let Some(&t) = tops.get(&k) {
                return t;
            }
            let (&ka, &ta) = tops.range(..k).next_back().expect("k0 present");
            let (&kb, &tb) = tops.range(k..).next().expect("k1 present");
            ta + (tb - ta) * (k - ka) as f64 / (kb - ka) as f64
        })
        .collect();
    let n = raw.len();
    // Conservative Lipschitz slope cap: no downward cliff steeper than `TORSO_FRAME_MAX_SLOPE`.
    let max_step = TORSO_FRAME_MAX_SLOPE * bin;
    for i in 1..n {
        raw[i] = raw[i].min(raw[i - 1] + max_step);
    }
    for i in (0..n.saturating_sub(1)).rev() {
        raw[i] = raw[i].min(raw[i + 1] + max_step);
    }
    // Two binomial smoothing passes `[0.25, 0.5, 0.25]` to round shoulder corners.
    for _ in 0..2 {
        let prev = raw.clone();
        for i in 0..n {
            let a = prev[i.saturating_sub(1)];
            let c = prev[(i + 1).min(n - 1)];
            raw[i] = 0.25 * a + 0.5 * prev[i] + 0.25 * c;
        }
    }
    Some(
        (0..n)
            .map(|i| TorsoFrameSample {
                u: ((k0 + i as i64) as f64 + 0.5) * bin,
                top: raw[i],
            })
            .collect(),
    )
}

/// Torso top at head-local column `u` (piecewise linear, constant beyond the ends).
pub fn torso_top_at(samples: &[TorsoFrameSample], u: f64) -> f64 {
    let (first, last) = (samples[0], samples[samples.len() - 1]);
    if u <= first.u {
        return first.top;
    }
    if u >= last.u {
        return last.top;
    }
    for pair in samples.windows(2) {
        let (a, b) = (pair[0], pair[1]);
        if u <= b.u {
            let t = if b.u > a.u {
                (u - a.u) / (b.u - a.u)
            } else {
                0.0
            };
            return a.top + (b.top - a.top) * t;
        }
    }
    last.top
}
