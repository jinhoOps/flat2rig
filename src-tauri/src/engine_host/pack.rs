//! `f2r-` character packs: `src/characters/<id>/pack.json` and
//! `public/characters/<id>/{rig.json,avatar.png,parts/*.png}`. Packs written while the engine
//! runs are not served reliably, so every change restarts it.

use super::{has_engine_package, lock, same_dir, EngineHost, EngineStatus, START_TIMEOUT};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

const MAX_FILES: usize = 512;
const MAX_FILE_BYTES: usize = 64 * 1024 * 1024;
const MAX_PACK_BYTES: usize = 512 * 1024 * 1024;
/// A character's scene, read by `stage/stage.js`.
const SCENE_FILE: &str = "f2r-fx.json";
const ROOTS: [&str; 2] = ["src/characters", "public/characters"];

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PackFile {
    pub path: String,
    pub base64: String,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PackSummary {
    pub id: String,
    /// Display name from `pack.json` (Korean first), if it has one.
    pub name: Option<String>,
    pub has_manifest: bool,
    pub has_rig: bool,
    pub part_count: usize,
    /// The rig draws a shut eye, which is what a smiling eye shows.
    pub smile: bool,
    /// The rig has cheek colour of its own.
    pub blush: bool,
    /// Has arms of its own, which arm tracking can move.
    pub arms: bool,
    /// Has both open-arm drawings, which replace the arms while a hand is raised to the shoulder.
    pub open_arms: bool,
    /// Has both arms-down drawings, which replace the arms while a hand hangs.
    pub rest_arms: bool,
    /// Has the hoodie's side sleeves as parts of their own (`jacket_torso_sleeve_L`, `_R`), which hide while that arm is raised.
    pub sleeve_parts: bool,
    /// The angles its arm drawings are drawn at (`flat2rig.armPoses`, degrees from straight down).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub arm_pose_deg: Option<ArmPoseDeg>,
    /// How far this character's arms may turn (`flat2rig.armMax` in `pack.json`), 0 to 1.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub arm_max: Option<f64>,
    /// Movements played without a camera (`flat2rig.motions`), checked and bounded.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub motions: Vec<PackMotion>,
    /// Accessories and clothes switched while live (`flat2rig.wear`), only parts the rig has.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wear: Option<PackWear>,
    /// The ids of its rig's parts. The engine keeps a part hidden by id across characters.
    pub parts: Vec<String>,
    /// Those of them the rig starts without (`visible: false`).
    pub hidden: Vec<String>,
    /// When `pack.json` was last written (ms since the Unix epoch): when the pack was put in.
    pub modified: Option<u64>,
}

/// What the app can switch on a character by showing and hiding parts.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct PackWear {
    pub items: Vec<WearItem>,
    pub outfits: Vec<WearOutfit>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WearItem {
    pub id: String,
    pub name: String,
    pub parts: Vec<String>,
    pub on: bool,
    /// Shown only together with this item.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub needs: Option<String>,
    /// Parts drawn differently while the item is off.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub swap_off: BTreeMap<String, String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct WearOutfit {
    pub id: String,
    pub name: String,
    /// Part to the part drawn in its place; empty for the clothes the pack starts with.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub swap: BTreeMap<String, String>,
    /// Parts of these clothes alone, on with them and off with others.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub parts: Vec<String>,
    /// Parts never shown with these clothes.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub hide: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub swing: Option<WearSwing>,
}

/// Something carried that is swung in the hands while the streamer's arm is seen.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct WearSwing {
    /// The accessory that has to be on.
    pub item: String,
    /// Hidden while something is held.
    pub hide: Vec<String>,
    /// Where the arm is: (ms, degrees clockwise on screen). The last one ends the swing.
    pub turn: Vec<(f64, f64)>,
    /// The parts held from when on: (ms, parts).
    pub held: Vec<(f64, Vec<String>)>,
    /// Played by a key or a button instead of by the streamer's arm.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skill: Option<WearSkill>,
}

/// A move with a beginning, a middle and an end (see `WearSkill` in `wear.ts`).
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WearSkill {
    /// Where each of the three is over in `held` (ms).
    pub cuts: [f64; 3],
    /// How long each is played (ms).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lasts: Option<[f64; 3]>,
    /// Held at first, or at the end, when the arm is raised outside the move.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub from_open: Vec<(f64, Vec<String>)>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub to_open: Vec<(f64, Vec<String>)>,
    /// The rest of the body: engine parameter to its way, as (ms, value).
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub r#move: BTreeMap<String, Vec<(f64, f64)>>,
}

/// Where each arm drawing is drawn: tilt is measured from it. A drawing left out uses the app's default.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct ArmPoseDeg {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rest: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub clasped: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub open: Option<OpenPoseDeg>,
}

/// The open drawing: where it is drawn, how far it may be turned from there (degrees, positive raises
/// the arm further), and the person's arm angle at which it is not turned.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct OpenPoseDeg {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub angle: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub r#ref: Option<f64>,
}

/// A movement the app plays through the engine's `/api/agent/perform`: clips one after the other,
/// all again from the start when it loops.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct PackMotion {
    pub id: String,
    pub name: String,
    pub r#loop: bool,
    pub clips: Vec<MotionClip>,
}

/// One performance: the arm drawings it switches to when it starts, and its parameter keyframes.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct MotionClip {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub arms: Option<MotionArms>,
    pub keyframes: Vec<MotionKeyframe>,
}

/// `rest`, `clasped` or `open` for each arm (the character's own sides); one left out is clasped.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct MotionArms {
    #[serde(rename = "L", skip_serializing_if = "Option::is_none")]
    pub l: Option<String>,
    #[serde(rename = "R", skip_serializing_if = "Option::is_none")]
    pub r: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct MotionKeyframe {
    pub t: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ease: Option<String>,
    pub params: BTreeMap<String, f64>,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PackPreview {
    /// `avatar.png` as base64.
    pub avatar: Option<String>,
    /// `rig.json` as text.
    pub rig: Option<String>,
}

/// `^f2r-[a-z0-9-]{1,40}$`, so upstream characters are never touched.
pub(super) fn valid_pack_id(id: &str) -> bool {
    id.strip_prefix("f2r-").is_some_and(|rest| {
        (1..=40).contains(&rest.len())
            && rest
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    })
}

/// The engine's own characters: listed and previewed, never written or removed.
fn valid_sample_id(id: &str) -> bool {
    !id.starts_with("f2r-")
        && (1..=40).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn require_pack_id(id: &str) -> Result<(), String> {
    if valid_pack_id(id) {
        Ok(())
    } else {
        Err("팩 ID는 f2r- 뒤에 소문자, 숫자, -를 1~40자 써야 합니다.".into())
    }
}

fn valid_part_name(name: &str) -> bool {
    name.strip_suffix(".png").is_some_and(|stem| {
        !stem.is_empty()
            && name.len() <= 100
            && !stem.starts_with('.')
            && !stem.ends_with('.')
            && stem
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
    })
}

pub(super) fn allowed_pack_path(id: &str, path: &str) -> bool {
    if path == format!("src/characters/{id}/pack.json") {
        return true;
    }
    let Some(rest) = path.strip_prefix(&format!("public/characters/{id}/")) else {
        return false;
    };
    rest == "rig.json"
        || rest == "avatar.png"
        || rest == SCENE_FILE
        || rest.strip_prefix("parts/").is_some_and(valid_part_name)
}

/// Validates the whole pack before anything is written.
pub(super) fn decode_pack(id: &str, files: &[PackFile]) -> Result<Vec<(String, Vec<u8>)>, String> {
    require_pack_id(id)?;
    if files.is_empty() || files.len() > MAX_FILES {
        return Err("팩 파일 수가 올바르지 않습니다.".into());
    }
    let mut seen = BTreeSet::new();
    let mut total = 0usize;
    let mut decoded = Vec::with_capacity(files.len());
    for file in files {
        let path = file.path.as_str();
        if !allowed_pack_path(id, path) || !seen.insert(path.to_ascii_lowercase()) {
            return Err(format!("팩에 넣을 수 없는 경로입니다: {path}"));
        }
        if file.base64.len() > MAX_FILE_BYTES / 3 * 4 + 4 {
            return Err(format!("팩 파일이 너무 큽니다: {path}"));
        }
        let bytes = STANDARD
            .decode(&file.base64)
            .map_err(|_| format!("팩 파일의 base64가 올바르지 않습니다: {path}"))?;
        total += bytes.len();
        if total > MAX_PACK_BYTES {
            return Err("팩 전체 크기가 너무 큽니다.".into());
        }
        let ok = if path.ends_with(".json") {
            serde_json::from_slice::<serde_json::Value>(&bytes).is_ok()
        } else {
            bytes.starts_with(b"\x89PNG\r\n\x1a\n")
        };
        if !ok {
            return Err(format!("팩 파일 형식이 올바르지 않습니다: {path}"));
        }
        decoded.push((path.to_string(), bytes));
    }
    let manifest = format!("src/characters/{id}/pack.json").to_ascii_lowercase();
    if !seen.contains(&manifest) {
        return Err("팩에 pack.json이 없습니다.".into());
    }
    Ok(decoded)
}

fn require_engine(dir: &Path) -> Result<(), String> {
    if has_engine_package(dir) {
        Ok(())
    } else {
        Err(format!(
            "엔진이 설치되어 있지 않습니다. 「엔진 설정」에서 설치해 주세요: {}",
            dir.display()
        ))
    }
}

/// Moves the staged folders into place, restoring the previous version if any move fails.
fn swap(dir: &Path, staging: &Path, id: &str) -> std::io::Result<()> {
    let mut moved: Vec<(PathBuf, PathBuf)> = Vec::new();
    let result = (|| {
        for (i, root) in ROOTS.iter().enumerate() {
            let target = dir.join(root).join(id);
            let staged = staging.join(root).join(id);
            if target.exists() {
                let old = staging.join(format!("old-{i}"));
                std::fs::rename(&target, &old)?;
                moved.push((old, target.clone()));
            }
            if staged.exists() {
                std::fs::create_dir_all(dir.join(root))?;
                std::fs::rename(&staged, &target)?;
                moved.push((target, staged));
            }
        }
        Ok(())
    })();
    if result.is_err() {
        for (now, before) in moved.into_iter().rev() {
            let _ = std::fs::rename(now, before);
        }
    }
    result
}

fn write_pack(dir: &Path, id: &str, files: &[(String, Vec<u8>)]) -> std::io::Result<PathBuf> {
    let staging = dir
        .join(".flat2rig-tmp")
        .join(format!("{id}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&staging);
    for (path, bytes) in files {
        let dest = staging.join(path);
        if let Some(parent) = dest.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::write(dest, bytes)?;
    }
    Ok(staging)
}

fn remove_staging(dir: &Path, staging: &Path) {
    let _ = std::fs::remove_dir_all(staging);
    let _ = std::fs::remove_dir(dir.join(".flat2rig-tmp"));
}

fn read_json(path: &Path) -> Option<serde_json::Value> {
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}

fn arm_max(manifest: &serde_json::Value) -> Option<f64> {
    manifest["flat2rig"]["armMax"]
        .as_f64()
        .map(|max| max.clamp(0.0, 1.0))
}

fn arm_pose_deg(manifest: &serde_json::Value) -> Option<ArmPoseDeg> {
    let own = &manifest["flat2rig"]["armPoses"];
    let deg = |key: &str| {
        own[key]
            .as_f64()
            .filter(|d| d.is_finite() && (-90.0..=270.0).contains(d))
    };
    let open_deg = |key: &str| {
        own["open"][key]
            .as_f64()
            .filter(|d| d.is_finite() && (-270.0..=270.0).contains(d))
    };
    let open = OpenPoseDeg {
        angle: open_deg("angle"),
        min: open_deg("min"),
        max: open_deg("max"),
        r#ref: open_deg("ref"),
    };
    let any_open =
        open.angle.is_some() || open.min.is_some() || open.max.is_some() || open.r#ref.is_some();
    let found = ArmPoseDeg {
        rest: deg("rest"),
        clasped: deg("clasped"),
        open: any_open.then_some(open),
    };
    (found.rest.is_some() || found.clasped.is_some() || found.open.is_some()).then_some(found)
}

const MAX_MOTIONS: usize = 8;
const MAX_CLIPS: usize = 8;
const MAX_KEYFRAMES: usize = 240;
/// Seconds into one clip.
const MAX_CLIP_SEC: f64 = 60.0;
const EASES: [&str; 4] = ["linear", "easeIn", "easeOut", "easeInOut"];
const ARM_POSES: [&str; 3] = ["rest", "clasped", "open"];

fn motion_id(raw: &serde_json::Value) -> Option<String> {
    raw.as_str()
        .filter(|id| {
            (1..=32).contains(&id.len())
                && id
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        })
        .map(str::to_owned)
}

fn motion_keyframe(raw: &serde_json::Value) -> Option<MotionKeyframe> {
    let t = raw["t"]
        .as_f64()
        .filter(|t| t.is_finite() && (0.0..=MAX_CLIP_SEC).contains(t))?;
    let params: BTreeMap<String, f64> = raw["params"]
        .as_object()?
        .iter()
        .filter(|(id, _)| {
            id.len() <= 40
                && id.starts_with("Param")
                && id.bytes().all(|b| b.is_ascii_alphanumeric())
        })
        .filter_map(|(id, v)| {
            v.as_f64()
                .filter(|v| v.is_finite() && v.abs() <= 100.0)
                .map(|v| (id.clone(), v))
        })
        .collect();
    let ease = raw["ease"]
        .as_str()
        .filter(|e| EASES.contains(e))
        .map(str::to_owned);
    (!params.is_empty()).then_some(MotionKeyframe { t, ease, params })
}

fn motion_clip(raw: &serde_json::Value) -> Option<MotionClip> {
    let mut keyframes: Vec<MotionKeyframe> = raw["keyframes"]
        .as_array()?
        .iter()
        .take(MAX_KEYFRAMES)
        .filter_map(motion_keyframe)
        .collect();
    keyframes.sort_by(|a, b| a.t.total_cmp(&b.t));
    let pose = |side: &str| {
        raw["arms"][side]
            .as_str()
            .filter(|p| ARM_POSES.contains(p))
            .map(str::to_owned)
    };
    let arms = MotionArms {
        l: pose("L"),
        r: pose("R"),
    };
    let arms = (arms.l.is_some() || arms.r.is_some()).then_some(arms);
    // A clip has some length: a keyframe after its start.
    keyframes
        .last()
        .is_some_and(|k| k.t > 0.0)
        .then_some(MotionClip { arms, keyframes })
}

/// `flat2rig.motions`: whatever is malformed is left out, never the whole pack.
fn motions(manifest: &serde_json::Value) -> Vec<PackMotion> {
    let mut seen = BTreeSet::new();
    manifest["flat2rig"]["motions"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|raw| {
            let id = motion_id(&raw["id"])?;
            let clips: Vec<MotionClip> = raw["clips"]
                .as_array()?
                .iter()
                .take(MAX_CLIPS)
                .filter_map(motion_clip)
                .collect();
            if clips.is_empty() || !seen.insert(id.clone()) {
                return None;
            }
            let name = short_name(raw, &id);
            Some(PackMotion {
                id,
                name,
                r#loop: raw["loop"].as_bool().unwrap_or(false),
                clips,
            })
        })
        .take(MAX_MOTIONS)
        .collect()
}

fn short_name(raw: &serde_json::Value, id: &str) -> String {
    raw["name"]
        .as_str()
        .map(|n| n.trim().chars().take(20).collect::<String>())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| id.to_owned())
}

const MAX_WEAR: usize = 24;
const MAX_SWING_DEG: f64 = 180.0;
const MAX_SWING_MS: f64 = 20_000.0;
const MAX_SWING_STEPS: usize = 256;
const MIN_SKILL_MS: f64 = 100.0;
/// What a skill may move, and how far.
const SKILL_MOVES: [(&str, f64); 17] = [
    ("ParamMouthForm", 1.0),
    ("ParamEyeLOpen", 1.0),
    ("ParamEyeROpen", 1.0),
    ("ParamBrowLY", 1.0),
    ("ParamBrowRY", 1.0),
    ("ParamBrowLAngle", 1.0),
    ("ParamBrowRAngle", 1.0),
    ("ParamBodyPosX", 1.0),
    ("ParamBodyPosY", 1.0),
    ("ParamBodyPosZ", 1.0),
    ("ParamBodyAngleX", 15.0),
    ("ParamBodyAngleY", 10.0),
    ("ParamBodyAngleZ", 12.0),
    ("ParamAngleX", 30.0),
    ("ParamAngleY", 30.0),
    ("ParamAngleZ", 30.0),
    ("ParamArmL", 4.0),
];

/// `flat2rig.wear`: a part the rig does not have is left out, and so is an item left with none.
fn wear(manifest: &serde_json::Value, rig: &[String]) -> Option<PackWear> {
    let raw = &manifest["flat2rig"]["wear"];
    let known = |v: &serde_json::Value| {
        v.as_str()
            .filter(|name| rig.iter().any(|p| p == name))
            .map(str::to_owned)
    };
    let swap = |v: &serde_json::Value| -> BTreeMap<String, String> {
        v.as_object()
            .into_iter()
            .flatten()
            .filter(|(from, _)| rig.contains(from))
            .filter_map(|(from, to)| Some((from.clone(), known(to)?)))
            .collect()
    };
    let list = |v: &serde_json::Value| -> Vec<String> {
        v.as_array()
            .into_iter()
            .flatten()
            .filter_map(known)
            .collect()
    };
    let swing = |v: &serde_json::Value| {
        let steps = |v: &serde_json::Value| {
            let steps = v.as_array().filter(|s| s.len() <= MAX_SWING_STEPS)?;
            let at = steps
                .iter()
                .map(|s| s[0].as_f64())
                .collect::<Option<Vec<_>>>()?;
            let forward = at.windows(2).all(|w| w[0] < w[1]);
            let within = at.iter().all(|ms| (0.0..=MAX_SWING_MS).contains(ms));
            (forward && within).then(|| {
                at.into_iter()
                    .zip(steps.iter().map(|s| s[1].clone()))
                    .collect::<Vec<_>>()
            })
        };
        let held = |v: &serde_json::Value| -> Option<Vec<(f64, Vec<String>)>> {
            let steps = steps(v)?.into_iter();
            Some(steps.map(|(ms, parts)| (ms, list(&parts))).collect())
        };
        let three = |v: &serde_json::Value| -> Option<[f64; 3]> {
            let ms: Vec<f64> = v.as_array()?.iter().filter_map(|n| n.as_f64()).collect();
            let ms: [f64; 3] = ms.try_into().ok()?;
            let within = ms.iter().all(|n| (MIN_SKILL_MS..=MAX_SWING_MS).contains(n));
            within.then_some(ms)
        };
        // A move that cannot be read leaves nothing to swing: it must not turn into one that follows the arm.
        let skill = match &v["skill"] {
            serde_json::Value::Null => None,
            s => Some(WearSkill {
                cuts: three(&s["cuts"]).filter(|c| c[0] < c[1] && c[1] < c[2])?,
                lasts: three(&s["lasts"]),
                from_open: held(&s["fromOpen"]).unwrap_or_default(),
                to_open: held(&s["toOpen"]).unwrap_or_default(),
                r#move: SKILL_MOVES
                    .iter()
                    .filter_map(|(id, max)| {
                        let way = steps(&s["move"][*id])?
                            .into_iter()
                            .map(|(ms, v)| Some((ms, v.as_f64()?.clamp(-max, *max))))
                            .collect::<Option<Vec<_>>>()?;
                        (way.len() > 1).then(|| (id.to_string(), way))
                    })
                    .collect(),
            }),
        };
        let swing = WearSwing {
            item: motion_id(&v["item"])?,
            hide: list(&v["hide"]),
            turn: steps(&v["turn"])?
                .into_iter()
                .map(|(ms, d)| Some((ms, d.as_f64().filter(|d| d.abs() <= MAX_SWING_DEG)?)))
                .collect::<Option<_>>()?,
            held: held(&v["held"])?,
            skill,
        };
        (swing.turn.len() > 1 && swing.held.iter().any(|(_, p)| !p.is_empty())).then_some(swing)
    };
    let mut seen = BTreeSet::new();
    let items: Vec<WearItem> = raw["items"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| {
            let id = motion_id(&item["id"])?;
            let parts = list(&item["parts"]);
            (!parts.is_empty() && seen.insert(id.clone())).then(|| WearItem {
                name: short_name(item, &id),
                parts,
                on: item["on"].as_bool().unwrap_or(true),
                needs: motion_id(&item["needs"]),
                swap_off: swap(&item["swapOff"]),
                id,
            })
        })
        .take(MAX_WEAR)
        .collect();
    seen.clear();
    let outfits: Vec<WearOutfit> = raw["outfits"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|outfit| {
            let id = motion_id(&outfit["id"])?;
            seen.insert(id.clone()).then(|| WearOutfit {
                name: short_name(outfit, &id),
                swap: swap(&outfit["swap"]),
                parts: list(&outfit["parts"]),
                hide: list(&outfit["hide"]),
                swing: swing(&outfit["swing"]),
                id,
            })
        })
        .take(MAX_WEAR)
        .collect();
    (!items.is_empty() || outfits.len() > 1).then_some(PackWear { items, outfits })
}

fn display_name(manifest: &serde_json::Value) -> Option<String> {
    ["ko", "en", "zh-CN"]
        .iter()
        .find_map(|lang| manifest["i18n"][lang]["name"].as_str())
        .map(|name| name.chars().take(60).collect())
}

fn modified_ms(path: &Path) -> Option<u64> {
    let time = std::fs::metadata(path).ok()?.modified().ok()?;
    let since = time.duration_since(std::time::UNIX_EPOCH).ok()?;
    u64::try_from(since.as_millis()).ok()
}

/// Reads one pack out of a folder in the engine layout. Only the allowed pack paths are read, and
/// links are skipped.
fn read_pack(folder: &Path, id: &str) -> Result<Vec<PackFile>, String> {
    let mut paths = vec![
        format!("src/characters/{id}/pack.json"),
        format!("public/characters/{id}/rig.json"),
        format!("public/characters/{id}/avatar.png"),
        format!("public/characters/{id}/{SCENE_FILE}"),
    ];
    let parts = format!("public/characters/{id}/parts");
    if let Ok(entries) = std::fs::read_dir(folder.join(&parts)) {
        for entry in entries.flatten() {
            if let Ok(name) = entry.file_name().into_string() {
                if valid_part_name(&name) {
                    paths.push(format!("{parts}/{name}"));
                }
            }
        }
    }
    let mut files = Vec::new();
    let mut total = 0u64;
    for path in paths {
        let Ok(meta) = std::fs::symlink_metadata(folder.join(&path)) else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        total += meta.len();
        if meta.len() > MAX_FILE_BYTES as u64
            || total > MAX_PACK_BYTES as u64
            || files.len() >= MAX_FILES
        {
            return Err(format!("캐릭터 파일이 너무 큽니다: {id}"));
        }
        let bytes = std::fs::read(folder.join(&path)).map_err(|e| {
            format!("캐릭터 파일을 읽을 수 없습니다. 폴더를 다시 받아 주세요.\n{path}: {e}")
        })?;
        files.push(PackFile {
            base64: STANDARD.encode(bytes),
            path,
        });
    }
    Ok(files)
}

/// The finished characters of a folder: in the engine layout at its top, or in `pack/` just below
/// (how a result folder is delivered).
pub(super) fn read_pack_folder(folder: &Path) -> Result<Vec<(String, Vec<PackFile>)>, String> {
    for base in [folder.to_path_buf(), folder.join("pack")] {
        let ids: Vec<String> = list(&base)
            .into_iter()
            .filter(|p| p.has_manifest && p.has_rig)
            .map(|p| p.id)
            .collect();
        if !ids.is_empty() {
            return ids
                .into_iter()
                .map(|id| read_pack(&base, &id).map(|files| (id, files)))
                .collect();
        }
    }
    Err(
        "이 폴더에는 완성된 캐릭터가 없어요. 레이어 PSD는 「레이어 PSD 열기」로, 파츠 시트는 「파츠 시트 열기」로 여세요."
            .into(),
    )
}

/// The files of a result folder that the editor can open again.
#[derive(Serialize, Clone, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CharacterSources {
    pub flat2rig: Option<String>,
    pub psd: Option<String>,
}

/// Looks only at the folder's top and at `psd/`, the top first; links are skipped.
pub(super) fn character_sources(folder: &Path) -> CharacterSources {
    let mut found = CharacterSources::default();
    for dir in [folder.to_path_buf(), folder.join("psd")] {
        if !std::fs::symlink_metadata(&dir).is_ok_and(|m| m.is_dir()) {
            continue;
        }
        let mut files: Vec<PathBuf> = std::fs::read_dir(&dir)
            .into_iter()
            .flatten()
            .flatten()
            .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
            .map(|e| e.path())
            .collect();
        files.sort();
        let first = |ext: &str| {
            files
                .iter()
                .find(|f| f.extension().is_some_and(|x| x.eq_ignore_ascii_case(ext)))
                .map(|f| f.to_string_lossy().into_owned())
        };
        found.flat2rig = found.flat2rig.or_else(|| first("flat2rig"));
        found.psd = found.psd.or_else(|| first("psd"));
    }
    found
}

/// The part ids of a rig and those of them it starts without, none when it cannot be read.
fn rig_part_ids(rig: &Path) -> (Vec<String>, Vec<String>) {
    let value: Option<serde_json::Value> = std::fs::read(rig)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok());
    let (mut ids, mut hidden) = (Vec::new(), Vec::new());
    for part in value
        .as_ref()
        .and_then(|v| v["parts"].as_array())
        .into_iter()
        .flatten()
    {
        let Some(id) = part["id"].as_str() else {
            continue;
        };
        if part["visible"] == false {
            hidden.push(id.to_owned());
        }
        ids.push(id.to_owned());
    }
    (ids, hidden)
}

/// Our own packs.
/// Whether a character brings a scene, which only our page shows (`stage.rs`).
pub(super) fn any_scene(dir: &Path) -> bool {
    folders(dir, &ROOTS[1..], valid_pack_id)
        .iter()
        .any(|id| dir.join(ROOTS[1]).join(id).join(SCENE_FILE).is_file())
}

pub(super) fn list(dir: &Path) -> Vec<PackSummary> {
    summaries(dir, folders(dir, &ROOTS, valid_pack_id))
}

/// The engine's sample characters: those with a manifest. Their file times say when the engine was
/// installed, so they carry none.
fn list_samples(dir: &Path) -> Vec<PackSummary> {
    let mut samples = summaries(dir, folders(dir, &ROOTS[..1], valid_sample_id));
    samples.retain(|p| p.has_manifest);
    samples.iter_mut().for_each(|p| p.modified = None);
    samples
}

fn folders(dir: &Path, roots: &[&str], wanted: fn(&str) -> bool) -> BTreeSet<String> {
    roots
        .iter()
        .filter_map(|root| std::fs::read_dir(dir.join(root)).ok())
        .flatten()
        .flatten()
        .filter(|e| e.path().is_dir())
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|name| wanted(name))
        .collect()
}

fn summaries(dir: &Path, ids: BTreeSet<String>) -> Vec<PackSummary> {
    ids.into_iter()
        .map(|id| {
            let public = dir.join(ROOTS[1]).join(&id);
            let manifest = dir.join(ROOTS[0]).join(&id).join("pack.json");
            let (parts, hidden) = rig_part_ids(&public.join("rig.json"));
            let has = |part: &str| parts.iter().any(|p| p == part);
            let pack = read_json(&manifest).unwrap_or_default();
            PackSummary {
                smile: parts
                    .iter()
                    .any(|p| p.ends_with("_closed") && p.starts_with("eye_")),
                blush: parts
                    .iter()
                    .any(|p| p.contains("blush") || p.contains("cheek")),
                arms: has("arm_L") || has("arm_R"),
                open_arms: has("arm_L_open") && has("arm_R_open"),
                rest_arms: has("arm_L_rest") && has("arm_R_rest"),
                sleeve_parts: has("jacket_torso_sleeve_L") && has("jacket_torso_sleeve_R"),
                arm_pose_deg: arm_pose_deg(&pack),
                arm_max: arm_max(&pack),
                motions: motions(&pack),
                wear: wear(&pack, &parts),
                name: display_name(&pack),
                modified: modified_ms(&manifest),
                has_manifest: manifest.is_file(),
                has_rig: public.join("rig.json").is_file(),
                part_count: std::fs::read_dir(public.join("parts"))
                    .map(|d| {
                        d.flatten()
                            .filter(|e| e.path().extension().is_some_and(|x| x == "png"))
                            .count()
                    })
                    .unwrap_or(0),
                parts,
                hidden,
                id,
            }
        })
        .collect()
}

fn copy_tree(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let kind = entry.file_type()?;
        if kind.is_dir() {
            copy_tree(&entry.path(), &to.join(entry.file_name()))?;
        } else if kind.is_file() {
            std::fs::copy(entry.path(), to.join(entry.file_name()))?;
        }
    }
    Ok(())
}

/// Copies our packs from an old engine folder into a fresh one (reinstall).
pub(super) fn carry_over(old: &Path, new: &Path) -> Result<(), String> {
    for pack in list(old) {
        for root in ROOTS {
            let from = old.join(root).join(&pack.id);
            if from.is_dir() {
                copy_tree(&from, &new.join(root).join(&pack.id)).map_err(|e| {
                    format!("이전 캐릭터 파일을 바꾸지 못했습니다({}).\n{e}", pack.id)
                })?;
            }
        }
    }
    Ok(())
}

impl EngineHost {
    /// Stops the engine if it serves `dir`, applies `change`, and starts it again.
    fn with_engine_stopped(
        &self,
        dir: &Path,
        change: impl FnOnce() -> Result<(), String>,
    ) -> Result<(), String> {
        let was_running = self
            .running_info()
            .is_some_and(|(d, _, _)| same_dir(&d, dir));
        if was_running {
            self.stop_locked();
        }
        let changed = change();
        if was_running {
            // Also after a failed change: the engine was running before we touched it.
            let restarted = self.start_locked(dir, START_TIMEOUT);
            changed?;
            return restarted;
        }
        changed
    }

    pub fn install_pack(
        &self,
        id: &str,
        files: &[PackFile],
        install_dir: Option<&str>,
    ) -> Result<EngineStatus, String> {
        let decoded = decode_pack(id, files)?;
        let dir = self.resolve(install_dir)?;
        {
            let _ops = lock(&self.ops);
            require_engine(&dir)?;
            let fail = |e: std::io::Error| {
                format!("캐릭터를 저장하지 못했습니다. 디스크 공간을 확인해 주세요.\n{e}")
            };
            let staging = write_pack(&dir, id, &decoded).map_err(fail)?;
            let result = self.with_engine_stopped(&dir, || swap(&dir, &staging, id).map_err(fail));
            remove_staging(&dir, &staging);
            result?;
        }
        self.status(Some(&dir.to_string_lossy()))
    }

    /// Removes `.flat2rig-tmp` left by an import that was cut off. Only that folder of the engine at
    /// `dir`; skipped (not an error) while a pack operation runs or when removal fails.
    pub fn clean_leftovers(&self, dir: &Path) -> bool {
        use std::sync::TryLockError;
        let tmp = dir.join(".flat2rig-tmp");
        if !has_engine_package(dir) || !std::fs::symlink_metadata(&tmp).is_ok_and(|m| m.is_dir()) {
            return false;
        }
        // Held for the removal, so an import cannot start staging into it meanwhile.
        let _ops = match self.ops.try_lock() {
            Ok(guard) => guard,
            Err(TryLockError::Poisoned(e)) => e.into_inner(),
            Err(TryLockError::WouldBlock) => {
                eprintln!("flat2rig: leftover import files kept, an import is running");
                return false;
            }
        };
        match std::fs::remove_dir_all(&tmp) {
            Ok(()) => true,
            Err(e) => {
                eprintln!("flat2rig: could not remove {}: {e}", tmp.display());
                false
            }
        }
    }

    pub fn remove_pack(&self, id: &str, install_dir: Option<&str>) -> Result<EngineStatus, String> {
        require_pack_id(id)?;
        let dir = self.resolve(install_dir)?;
        {
            let _ops = lock(&self.ops);
            require_engine(&dir)?;
            if id == super::chloe::ID {
                self.forget_chloe()?;
            }
            if ROOTS.iter().any(|root| dir.join(root).join(id).exists()) {
                self.with_engine_stopped(&dir, || {
                    for root in ROOTS {
                        let target = dir.join(root).join(id);
                        if target.exists() {
                            std::fs::remove_dir_all(&target).map_err(|e| {
                                format!("캐릭터를 지우지 못했습니다. 다시 시도해 주세요.\n{e}")
                            })?;
                        }
                    }
                    Ok(())
                })?;
            }
        }
        self.status(Some(&dir.to_string_lossy()))
    }

    /// Installs every `f2r-` pack found in `folder` and returns their ids.
    pub fn import_packs(
        &self,
        folder: &str,
        install_dir: Option<&str>,
    ) -> Result<Vec<String>, String> {
        let folder = super::validate_dir(folder)?;
        let packs = read_pack_folder(&folder)?;
        for (id, files) in &packs {
            self.install_pack(id, files, install_dir)?;
        }
        Ok(packs.into_iter().map(|(id, _)| id).collect())
    }

    pub fn character_sources(&self, folder: &str) -> Result<CharacterSources, String> {
        Ok(character_sources(&super::validate_dir(folder)?))
    }

    pub fn pack_preview(&self, id: &str, install_dir: Option<&str>) -> Result<PackPreview, String> {
        if !valid_sample_id(id) {
            require_pack_id(id)?;
        }
        let dir = self.resolve(install_dir)?;
        require_engine(&dir)?;
        let public = dir.join(ROOTS[1]).join(id);
        let small = |name: &str| {
            let path = public.join(name);
            let size = std::fs::metadata(&path).ok()?.len();
            (size <= 8 * 1024 * 1024)
                .then(|| std::fs::read(path).ok())
                .flatten()
        };
        Ok(PackPreview {
            avatar: small("avatar.png").map(|bytes| STANDARD.encode(bytes)),
            rig: small("rig.json").and_then(|bytes| String::from_utf8(bytes).ok()),
        })
    }

    pub fn list_packs(&self, install_dir: Option<&str>) -> Result<Vec<PackSummary>, String> {
        let dir = self.resolve(install_dir)?;
        require_engine(&dir)?;
        let mut packs = list(&dir);
        packs.extend(list_samples(&dir));
        Ok(packs)
    }
}
