//! Points, landmarks, the head frame and input checks.

use base64::{engine::general_purpose::STANDARD, Engine};
use glam::DVec2;
use serde::{Deserialize, Serialize};

use super::eye::{derive_eye_frames, EyeFrames};
use super::mouth::{derive_mouth_frame, MouthFrame};
use super::torso::{derive_torso_frame, TorsoFrameSample};

pub const IDS: [&str; 18] = [
    "hair_back",
    "body",
    "neck",
    "face",
    "eyeR_white",
    "eyeR_iris",
    "eyeR_lower",
    "eyeR_upper",
    "eyeL_white",
    "eyeL_iris",
    "eyeL_lower",
    "eyeL_upper",
    "browR",
    "browL",
    "mouth_inner",
    "mouth_lower",
    "mouth_upper",
    "hair_front",
];

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

impl Point {
    pub(super) fn v(self) -> DVec2 {
        DVec2::new(self.x, self.y)
    }
}

impl From<DVec2> for Point {
    fn from(v: DVec2) -> Self {
        Self { x: v.x, y: v.y }
    }
}

/// Measurement baselines of the rig. Products always run on `default()`; the CLI and tests switch
/// single mechanisms off to compare. Carried by `Landmarks`, so every field that reads the landmarks
/// sees the same setting on every thread.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RigModes {
    /// T13b seam coupling (`--uncoupled` turns it off).
    pub seam_coupling: bool,
    /// B2 hair ↔ body coupling; also needs seam coupling and a torso frame (`--no-hair-body`).
    pub hair_body_coupling: bool,
    /// Pre-T10 per-layer eye formulas and clipping rule (`--legacy-eye`).
    pub legacy_eye: bool,
    /// Hidden-area synthesis on the pre-T10 envelope (every pose except the `eyeSeal` group): the
    /// rest-invariance baseline of `templates::synthesize_template_bank_for_stage`.
    pub base_envelope: bool,
}

impl Default for RigModes {
    fn default() -> Self {
        Self {
            seam_coupling: true,
            hair_body_coupling: true,
            legacy_eye: false,
            base_envelope: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Landmarks {
    pub eye_l: Point,
    pub eye_r: Point,
    pub mouth: Point,
    pub chin: Point,
    pub crown: Point,
    /// T10 per-eye aperture lines derived from the visible eye masks (`derive_eye_frames`). Never
    /// serialized or persisted: every consumer that has the masks derives it again, and `deform`
    /// falls back to `default_eye_frame` when it is absent (TS `RigLandmarks.eyeFrames`).
    #[serde(skip)]
    pub eye_frames: Option<EyeFrames>,
    /// B2 torso attachment line (top of the body/clothes layers per head-local column) derived from
    /// the effective masks (`derive_torso_frame`). Never serialized: consumers with the masks
    /// derive it again (TS `RigLandmarks.torsoFrame`). `None` = no torso layer → hair is not
    /// coupled to the body field.
    #[serde(skip)]
    pub torso_frame: Option<Vec<TorsoFrameSample>>,
    /// B3 mouth rig frame derived from the visible + effective mouth masks (`derive_mouth_frame`).
    /// Never serialized: consumers with the masks derive it again (TS `RigLandmarks.mouthFrame`).
    /// `None` = legacy stretch-style mouth behavior.
    #[serde(skip)]
    pub mouth_frame: Option<MouthFrame>,
    #[serde(skip)]
    pub modes: RigModes,
}

impl Landmarks {
    /// Five-point landmarks without derived eye frames.
    pub fn new(eye_l: Point, eye_r: Point, mouth: Point, chin: Point, crown: Point) -> Self {
        Self {
            eye_l,
            eye_r,
            mouth,
            chin,
            crown,
            eye_frames: None,
            torso_frame: None,
            mouth_frame: None,
            modes: RigModes::default(),
        }
    }
    /// Copy that deforms under other measurement modes.
    pub fn with_modes(&self, modes: RigModes) -> Self {
        Self {
            modes,
            ..self.clone()
        }
    }
    /// Copy with eye frames derived from `ids`/`visible` (see `derive_eye_frames`).
    pub fn with_eye_frames(&self, ids: &[String], visible: &[Vec<u8>], w: usize, h: usize) -> Self {
        let mut out = self.clone();
        out.eye_frames = Some(derive_eye_frames(self, ids, visible, w, h));
        out
    }
    /// Copy with the torso attachment line derived from `effective` (`mask ∪ fillMask` per layer,
    /// see `derive_torso_frame`). Keeps any eye/mouth frames.
    pub fn with_torso_frame(
        &self,
        ids: &[String],
        effective: &[Vec<u8>],
        w: usize,
        h: usize,
    ) -> Self {
        let mut out = self.clone();
        out.torso_frame = derive_torso_frame(self, ids, effective, w, h);
        out
    }
    /// Copy with the mouth rig frame derived from `visible` and `effective` (`mask ∪ fillMask`,
    /// see `derive_mouth_frame`). Keeps any eye/torso frames.
    pub fn with_mouth_frame(
        &self,
        ids: &[String],
        visible: &[Vec<u8>],
        effective: &[Vec<u8>],
        w: usize,
        h: usize,
    ) -> Self {
        let mut out = self.clone();
        out.mouth_frame = derive_mouth_frame(self, ids, visible, effective, w, h);
        out
    }
    pub fn validate(&self, w: usize, h: usize) -> Result<(), String> {
        for p in [self.eye_l, self.eye_r, self.mouth, self.chin, self.crown] {
            if !p.x.is_finite()
                || !p.y.is_finite()
                || p.x < 0.
                || p.y < 0.
                || p.x >= w as f64
                || p.y >= h as f64
            {
                return Err("Landmark outside canvas".into());
            }
        }
        if self.eye_l.v().distance(self.eye_r.v()) < 4. || self.chin.y - self.crown.y < 8. {
            return Err("Invalid face landmarks".into());
        }
        Ok(())
    }
}

pub fn check_size(w: usize, h: usize) -> Result<usize, String> {
    if w == 0 || h == 0 || w > 2048 || h > 2048 {
        return Err("Image must be between 1 and 2048 pixels on each side".into());
    }
    Ok(w * h)
}

pub fn decode_bytes(encoded: &str, expected: usize) -> Result<Vec<u8>, String> {
    if encoded.len() > expected.div_ceil(3) * 4 + 4 {
        return Err("Payload exceeds expected size".into());
    }
    let bytes = STANDARD.decode(encoded).map_err(|e| e.to_string())?;
    if bytes.len() != expected {
        return Err("Payload dimensions do not match".into());
    }
    Ok(bytes)
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct HeadFrame {
    pub origin: DVec2,
    pub ex: DVec2,
    pub ey: DVec2,
    pub eye_dist: f64,
    pub hh: f64,
    pub chin_v: f64,
    pub crown_v: f64,
}

impl HeadFrame {
    pub(crate) fn from_landmarks(lm: &Landmarks, w: usize, h: usize) -> Self {
        let eye_l = lm.eye_l.v();
        let eye_r = lm.eye_r.v();
        let origin = (eye_l + eye_r) * 0.5;
        let diff = eye_l - eye_r;
        let raw_len = diff.length();
        let eye_dist = raw_len.max(w as f64 * 0.05).max(1.0);
        // Character left (+ex) aligns with image +X unless landmarks are inverted.
        let ex = if raw_len > 1e-4 && diff.x >= 0.0 {
            diff / raw_len
        } else {
            DVec2::X
        };
        let ey = DVec2::new(-ex.y, ex.x);
        let crown_v = (lm.crown.v() - origin).dot(ey);
        let chin_v = (lm.chin.v() - origin).dot(ey);
        let hh = (chin_v - crown_v)
            .max(lm.chin.y - lm.crown.y)
            .max(h as f64 * 0.12)
            .max(1.0);
        Self {
            origin,
            ex,
            ey,
            eye_dist,
            hh,
            chin_v,
            crown_v,
        }
    }

    #[inline]
    pub(crate) fn to_local(self, p: DVec2) -> (f64, f64) {
        let d = p - self.origin;
        (d.dot(self.ex), d.dot(self.ey))
    }

    #[inline]
    pub(crate) fn to_world(self, u: f64, v: f64) -> DVec2 {
        self.origin + self.ex * u + self.ey * v
    }
}

#[inline]
pub(crate) fn smoothstep01(edge0: f64, edge1: f64, x: f64) -> f64 {
    if edge1 <= edge0 {
        return if x >= edge1 { 1.0 } else { 0.0 };
    }
    let t = ((x - edge0) / (edge1 - edge0)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}
