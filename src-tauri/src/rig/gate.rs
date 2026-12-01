//! T12 automated verification gate across the 5 motion/seam defect criteria,
//! exposure-band fidelity requirement (6th criterion), and PARAM_DEFS range preservation.

use serde::Serialize;

use crate::core::{infer_part_role, Landmarks, PartRole};
use crate::rig::{exposure::ExposureMap, eye_seal::EyeSealReport, seams};

pub const GATE_VERSION: &str = "t12-v1";
pub const FIDELITY_REQUIRED_NOTE: &str =
    "1-5번 결함이 0이어도 6번 노출 영역 원본감 수치 없이 통과 처리하지 않는다";

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct T12RestNaturalness {
    pub alpha_max: u8,
    pub alpha_gt2_px: usize,
    pub rgb_max_diff: u8,
    pub rgb_gt5_px: usize,
    pub mouth_rgb_gt5_px: usize,
    pub passed: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct T12SeamGroupCheck {
    pub seams_checked: usize,
    pub holes: usize,
    pub lower_misses: usize,
    pub max_hole_depth_px: f64,
    pub exposure_hole_px_total: usize,
    pub passed: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct T12EyeSealCheck {
    pub screen_leak_px_total: usize,
    pub geometric_leak_px_total: usize,
    pub gap_excess_px_total: usize,
    pub lid_break_excess_total: usize,
    pub rows_with_defect: usize,
    pub passed: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct T12DoubleLineCheck {
    pub cross_layer_double_px: usize,
    pub seam_parallel_texels: usize,
    pub baseline_cross_layer_double_px: usize,
    pub passed: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct T12FidelityCheck {
    pub available: bool,
    pub truth_mean_de00: Option<f64>,
    pub truth_p95_de00: Option<f64>,
    pub holdout_mean_de00: Option<f64>,
    pub holdout_line_breaks: Option<usize>,
    pub layer_band_mean_de00: Option<f64>,
    pub note: &'static str,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct T12ParamRangeCheck {
    pub preserved: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct T12GateReport {
    pub version: &'static str,
    pub rest_naturalness: T12RestNaturalness,
    pub face_neck_opposing: T12SeamGroupCheck,
    pub eye_seal: T12EyeSealCheck,
    pub hair_motion_gaps: T12SeamGroupCheck,
    pub double_line_and_halo: T12DoubleLineCheck,
    pub exposure_fidelity: T12FidelityCheck,
    pub param_ranges: T12ParamRangeCheck,
    pub failing_criteria: Vec<String>,
    pub status: &'static str,
    pub human_visual_review_required: bool,
    pub unverified_by_automation: Vec<&'static str>,
}

#[inline]
fn over_white_channel(c: u8, a: u8) -> i16 {
    let af = a as f64 / 255.0;
    (c as f64 * af + 255.0 * (1.0 - af)).round() as i16
}

/// Criterion 1: compares straight-RGBA `rest_rgba` against `ref_rgba` over a white background
/// (matching `b4_rest_check.py`) plus the mouth ROI `[mouth.x ± 60, mouth.y - 30 .. +40]`.
pub fn measure_rest_naturalness(
    rest_rgba: &[u8],
    ref_rgba: &[u8],
    w: usize,
    h: usize,
    lm: &Landmarks,
) -> T12RestNaturalness {
    let n = w.saturating_mul(h);
    let len = n.min(rest_rgba.len() / 4).min(ref_rgba.len() / 4);
    let mx0 = (lm.mouth.x - 60.0).floor().max(0.0) as usize;
    let mx1 = ((lm.mouth.x + 60.0).ceil() as usize).min(w);
    let my0 = (lm.mouth.y - 30.0).floor().max(0.0) as usize;
    let my1 = ((lm.mouth.y + 40.0).ceil() as usize).min(h);

    let mut alpha_max = 0u8;
    let mut alpha_gt2_px = 0usize;
    let mut rgb_max_diff = 0u8;
    let mut rgb_gt5_px = 0usize;
    let mut mouth_rgb_gt5_px = 0usize;

    for i in 0..len {
        let k = i * 4;
        let ra = rest_rgba[k + 3];
        let fa = ref_rgba[k + 3];
        let da = (ra as i16 - fa as i16).unsigned_abs() as u8;
        if da > alpha_max {
            alpha_max = da;
        }
        if da > 2 {
            alpha_gt2_px += 1;
        }
        let mut rgb_d = 0u8;
        for c in 0..3 {
            let d = (over_white_channel(rest_rgba[k + c], ra)
                - over_white_channel(ref_rgba[k + c], fa))
            .unsigned_abs() as u8;
            if d > rgb_d {
                rgb_d = d;
            }
        }
        if rgb_d > rgb_max_diff {
            rgb_max_diff = rgb_d;
        }
        if rgb_d > 5 {
            rgb_gt5_px += 1;
            let x = i % w;
            let y = i / w;
            if x >= mx0 && x < mx1 && y >= my0 && y < my1 {
                mouth_rgb_gt5_px += 1;
            }
        }
    }

    let passed = alpha_gt2_px == 0 && mouth_rgb_gt5_px == 0;
    T12RestNaturalness {
        alpha_max,
        alpha_gt2_px,
        rgb_max_diff,
        rgb_gt5_px,
        mouth_rgb_gt5_px,
        passed,
    }
}

fn is_torso_neck_seam_member(id: &str) -> bool {
    matches!(id, "face" | "neck" | "clothes" | "clothes_inner" | "body")
}

fn check_seam_group<P>(
    coverage: &seams::SeamCoverageReport,
    exposure_hole_px_total: usize,
    predicate: P,
) -> T12SeamGroupCheck
where
    P: Fn(&seams::SeamCoverageSummary) -> bool,
{
    let mut seams_checked = 0usize;
    let mut holes = 0usize;
    let mut lower_misses = 0usize;
    let mut max_hole_depth_px = 0.0f64;

    for s in &coverage.seams {
        if !predicate(s) {
            continue;
        }
        seams_checked += 1;
        holes += s.holes;
        lower_misses += s.lower_misses;
        if s.max_hole_depth_px > max_hole_depth_px {
            max_hole_depth_px = s.max_hole_depth_px;
        }
    }

    T12SeamGroupCheck {
        seams_checked,
        holes,
        lower_misses,
        max_hole_depth_px,
        exposure_hole_px_total,
        passed: holes == 0,
    }
}

/// Criterion 6: extract aggregated fidelity metrics from `stats["fidelity"]` JSON when present.
pub fn extract_fidelity_check(fidelity_json: Option<&serde_json::Value>) -> T12FidelityCheck {
    let agg_parts = |parts: Option<&Vec<serde_json::Value>>,
                     prefer_band: bool|
     -> (Option<f64>, Option<f64>, Option<usize>) {
        let Some(parts) = parts else {
            return (None, None, None);
        };
        let mut selected: Vec<&serde_json::Value> = if prefer_band {
            parts
                .iter()
                .filter(|p| {
                    !p.get("wholeLayerHeldOut")
                        .and_then(|v| v.as_bool())
                        .unwrap_or(false)
                })
                .collect()
        } else {
            parts.iter().collect()
        };
        if selected.is_empty() && prefer_band {
            selected = parts.iter().collect();
        }

        let mut total_samples = 0.0f64;
        let mut sum_de = 0.0f64;
        let mut sum_p95 = 0.0f64;
        let mut p95_samples = 0.0f64;
        let mut line_breaks = 0usize;
        let mut saw_breaks = false;

        for p in selected {
            let Some(m) = p.get("metrics") else { continue };
            let samples = m.get("samples").and_then(|v| v.as_f64()).unwrap_or(0.0);
            if samples <= 0.0 {
                continue;
            }
            if let Some(de) = m.get("deltaEMean").and_then(|v| v.as_f64()) {
                sum_de += de * samples;
                total_samples += samples;
            }
            if let Some(p95) = m.get("deltaEP95").and_then(|v| v.as_f64()) {
                sum_p95 += p95 * samples;
                p95_samples += samples;
            }
            if let Some(sb) = m.get("strokeBreaks").and_then(|v| v.as_u64()) {
                line_breaks += sb as usize;
                saw_breaks = true;
            }
        }

        (
            if total_samples > 0.0 {
                Some(sum_de / total_samples)
            } else {
                None
            },
            if p95_samples > 0.0 {
                Some(sum_p95 / p95_samples)
            } else {
                None
            },
            if saw_breaks { Some(line_breaks) } else { None },
        )
    };

    let truth_parts = fidelity_json
        .and_then(|f| f.get("groundTruth"))
        .and_then(|g| g.get("parts"))
        .and_then(|v| v.as_array());
    let holdout_parts = fidelity_json
        .and_then(|f| f.get("holdout"))
        .and_then(|h| h.get("parts"))
        .and_then(|v| v.as_array());

    let (truth_mean_de00, truth_p95_de00, _) = agg_parts(truth_parts, false);
    let (holdout_mean_de00, _, holdout_line_breaks) = agg_parts(holdout_parts, true);
    let layer_band_mean_de00 = fidelity_json
        .and_then(|f| f.get("layerBand"))
        .and_then(|lb| lb.get("deltaEMean"))
        .and_then(|v| v.as_f64());
    let available =
        truth_mean_de00.is_some() || holdout_mean_de00.is_some() || layer_band_mean_de00.is_some();

    T12FidelityCheck {
        available,
        truth_mean_de00,
        truth_p95_de00,
        holdout_mean_de00,
        holdout_line_breaks,
        layer_band_mean_de00,
        note: FIDELITY_REQUIRED_NOTE,
    }
}

/// Verifies that `poses` covers the full `PARAM_DEFS` ranges (never shrunk to hide defects).
pub fn check_param_ranges(poses: &[seams::EnvelopePose]) -> T12ParamRangeCheck {
    if poses.is_empty() {
        return T12ParamRangeCheck { preserved: false };
    }
    let mut min_ax = f64::INFINITY;
    let mut max_ax = f64::NEG_INFINITY;
    let mut min_ay = f64::INFINITY;
    let mut max_ay = f64::NEG_INFINITY;
    let mut min_az = f64::INFINITY;
    let mut max_az = f64::NEG_INFINITY;
    let mut min_bx = f64::INFINITY;
    let mut max_bx = f64::NEG_INFINITY;
    let mut min_bz = f64::INFINITY;
    let mut max_bz = f64::NEG_INFINITY;
    let mut min_el = f64::INFINITY;
    let mut max_el = f64::NEG_INFINITY;
    let mut min_er = f64::INFINITY;
    let mut max_er = f64::NEG_INFINITY;
    let mut min_mouth = f64::INFINITY;
    let mut max_mouth = f64::NEG_INFINITY;
    let mut min_mf = f64::INFINITY;
    let mut max_mf = f64::NEG_INFINITY;
    let mut min_hair = f64::INFINITY;
    let mut max_hair = f64::NEG_INFINITY;

    for ep in poses {
        let p = &ep.pose;
        min_ax = min_ax.min(p.angle_x);
        max_ax = max_ax.max(p.angle_x);
        min_ay = min_ay.min(p.angle_y);
        max_ay = max_ay.max(p.angle_y);
        min_az = min_az.min(p.angle_z);
        max_az = max_az.max(p.angle_z);
        min_bx = min_bx.min(p.body_angle_x);
        max_bx = max_bx.max(p.body_angle_x);
        min_bz = min_bz.min(p.body_angle_z);
        max_bz = max_bz.max(p.body_angle_z);
        min_el = min_el.min(p.eye_l);
        max_el = max_el.max(p.eye_l);
        min_er = min_er.min(p.eye_r);
        max_er = max_er.max(p.eye_r);
        min_mouth = min_mouth.min(p.mouth);
        max_mouth = max_mouth.max(p.mouth);
        min_mf = min_mf.min(p.mouth_form);
        max_mf = max_mf.max(p.mouth_form);
        min_hair = min_hair.min(p.hair);
        max_hair = max_hair.max(p.hair);
    }

    const EPS: f64 = 1e-6;
    let preserved = min_ax <= -30.0 + EPS
        && max_ax >= 30.0 - EPS
        && min_ay <= -30.0 + EPS
        && max_ay >= 30.0 - EPS
        && min_az <= -30.0 + EPS
        && max_az >= 30.0 - EPS
        && min_bx <= -10.0 + EPS
        && max_bx >= 10.0 - EPS
        && min_bz <= -10.0 + EPS
        && max_bz >= 10.0 - EPS
        && min_el <= 0.0 + EPS
        && max_el >= 1.0 - EPS
        && min_er <= 0.0 + EPS
        && max_er >= 1.0 - EPS
        && min_mouth <= 0.0 + EPS
        && max_mouth >= 1.0 - EPS
        && min_mf <= -1.0 + EPS
        && max_mf >= 1.0 - EPS
        && min_hair <= -1.0 + EPS
        && max_hair >= 1.0 - EPS;

    T12ParamRangeCheck { preserved }
}

/// Evaluates all 5 defect criteria, the 6th exposure fidelity requirement, and PARAM_DEFS bounds.
pub fn evaluate_t12_gate(
    rest_naturalness: T12RestNaturalness,
    coverage: &seams::SeamCoverageReport,
    exposure: &ExposureMap,
    eye_seal: &EyeSealReport,
    double_line_and_halo: T12DoubleLineCheck,
    exposure_fidelity: T12FidelityCheck,
    param_ranges: T12ParamRangeCheck,
) -> T12GateReport {
    let face_neck_opposing = check_seam_group(coverage, exposure.holes.hole_px_total, |s| {
        is_torso_neck_seam_member(&s.upper_id)
            && is_torso_neck_seam_member(&s.lower_id)
            && (matches!(s.upper_id.as_str(), "face" | "neck")
                || matches!(s.lower_id.as_str(), "face" | "neck"))
    });
    let hair_motion_gaps = check_seam_group(coverage, exposure.holes.hole_px_total, |s| {
        matches!(
            infer_part_role(&s.upper_id, None),
            PartRole::HairFront | PartRole::HairSideL | PartRole::HairSideR | PartRole::HairBack
        ) || matches!(
            infer_part_role(&s.lower_id, None),
            PartRole::HairFront | PartRole::HairSideL | PartRole::HairSideR | PartRole::HairBack
        )
    });
    let eye_seal_check = T12EyeSealCheck {
        screen_leak_px_total: eye_seal.leak_px_total,
        geometric_leak_px_total: eye_seal.geometric_leak_px_total,
        gap_excess_px_total: eye_seal.gap_excess_px_total,
        lid_break_excess_total: eye_seal.lid_break_excess_total,
        rows_with_defect: eye_seal.rows_with_defect,
        passed: eye_seal.leak_px_total == 0
            && eye_seal.gap_excess_px_total == 0
            && eye_seal.lid_break_excess_total == 0,
    };

    let mut failing_criteria = Vec::new();
    let mut defect_failed = false;

    if !rest_naturalness.passed {
        failing_criteria.push("rest_naturalness".to_string());
        defect_failed = true;
    }
    if !face_neck_opposing.passed {
        failing_criteria.push("face_neck_opposing".to_string());
        defect_failed = true;
    }
    if !eye_seal_check.passed {
        failing_criteria.push("eye_seal".to_string());
        defect_failed = true;
    }
    if !hair_motion_gaps.passed {
        failing_criteria.push("hair_motion_gaps".to_string());
        defect_failed = true;
    }
    if !double_line_and_halo.passed {
        failing_criteria.push("double_line_and_halo".to_string());
        defect_failed = true;
    }
    if !param_ranges.preserved {
        failing_criteria.push("param_ranges_shrunk".to_string());
        defect_failed = true;
    }
    if !exposure_fidelity.available {
        failing_criteria.push("exposure_fidelity_missing".to_string());
    }

    let status = if defect_failed {
        "defects_found"
    } else if !exposure_fidelity.available {
        "fidelity_missing"
    } else {
        "automated_pass_pending_human_review"
    };

    T12GateReport {
        version: GATE_VERSION,
        rest_naturalness,
        face_neck_opposing,
        eye_seal: eye_seal_check,
        hair_motion_gaps,
        double_line_and_halo,
        exposure_fidelity,
        param_ranges,
        failing_criteria,
        status,
        human_visual_review_required: true,
        unverified_by_automation: vec![
            "human_visual_review",
            "windows_webview2_gui",
            "cubism_editor_import",
        ],
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rig::{
        exposure::{HoleSummary, LayerExposure},
        seams::{SeamCoverageReport, SeamCoverageSummary},
    };
    use std::collections::BTreeMap;

    fn clean_rest() -> T12RestNaturalness {
        T12RestNaturalness {
            alpha_max: 0,
            alpha_gt2_px: 0,
            rgb_max_diff: 1,
            rgb_gt5_px: 0,
            mouth_rgb_gt5_px: 0,
            passed: true,
        }
    }

    fn clean_coverage(seams_list: Vec<SeamCoverageSummary>) -> SeamCoverageReport {
        SeamCoverageReport {
            poses: 145,
            checks: 1000,
            lower_misses: 0,
            holes: seams_list.iter().map(|s| s.holes).sum(),
            seams: seams_list,
            violations: Vec::new(),
        }
    }

    fn seam_summary(upper: &str, lower: &str, holes: usize) -> SeamCoverageSummary {
        SeamCoverageSummary {
            upper_id: upper.to_string(),
            lower_id: lower.to_string(),
            checks: 100,
            moving_checks: 80,
            lower_misses: holes,
            holes,
            max_miss_depth_px: if holes > 0 { 4.0 } else { 0.0 },
            hole_pose_groups: BTreeMap::new(),
            worst_hole_pose: None,
            worst_hole_pose_holes: 0,
            max_hole_depth_px: if holes > 0 { 4.0 } else { 0.0 },
        }
    }

    fn clean_exposure(hole_px_total: usize) -> ExposureMap {
        ExposureMap {
            width: 64,
            height: 64,
            poses: 145,
            render: "test".to_string(),
            layers: Vec::<LayerExposure>::new(),
            hidden_px_total: 100,
            exposed_px_total: 50,
            max_depth_px: 5.0,
            holes: HoleSummary {
                hole_poses: 0,
                hole_px_total,
                hole_px_max: hole_px_total,
                hole_components_total: 0,
                hole_components_max: 0,
                worst_pose: None,
                rest_uncovered_fg_px: 0,
                rest_enclosed_px: 0,
            },
            counts: Vec::new(),
            hole_counts: Vec::new(),
            hidden: Vec::new(),
        }
    }

    fn clean_eye_seal() -> EyeSealReport {
        EyeSealReport {
            version: "t10-v3",
            poses: 56,
            sides: vec!["R".into(), "L".into()],
            definition: "test",
            rest: Vec::new(),
            leak_px_total: 0,
            geometric_leak_px_total: 0,
            leak_excess_px_total: 0,
            gap_excess_px_total: 0,
            lid_break_excess_total: 0,
            rows_with_defect: 0,
            max_iris_shift_px: 8.0,
            max_lash_drop_px: 10.0,
            rows: Vec::new(),
        }
    }

    fn clean_double_line() -> T12DoubleLineCheck {
        T12DoubleLineCheck {
            cross_layer_double_px: 0,
            seam_parallel_texels: 0,
            baseline_cross_layer_double_px: 10,
            passed: true,
        }
    }

    #[test]
    fn zero_defects_without_fidelity_is_not_passed() {
        let cov = clean_coverage(vec![
            seam_summary("face", "neck", 0),
            seam_summary("hair_front", "face", 0),
        ]);
        let report = evaluate_t12_gate(
            clean_rest(),
            &cov,
            &clean_exposure(0),
            &clean_eye_seal(),
            clean_double_line(),
            extract_fidelity_check(None),
            T12ParamRangeCheck { preserved: true },
        );
        assert_eq!(report.status, "fidelity_missing");
        assert!(report
            .failing_criteria
            .contains(&"exposure_fidelity_missing".to_string()));
        assert!(report.human_visual_review_required);
    }

    #[test]
    fn defects_report_exact_failing_criteria() {
        let cov = clean_coverage(vec![
            seam_summary("face", "neck", 3),
            seam_summary("hair_side_L", "clothes", 7),
        ]);
        let mut eye = clean_eye_seal();
        eye.leak_px_total = 4;
        let dl = T12DoubleLineCheck {
            cross_layer_double_px: 2,
            seam_parallel_texels: 0,
            baseline_cross_layer_double_px: 5,
            passed: false,
        };
        let report = evaluate_t12_gate(
            clean_rest(),
            &cov,
            &clean_exposure(120),
            &eye,
            dl,
            extract_fidelity_check(None),
            T12ParamRangeCheck { preserved: true },
        );
        assert_eq!(report.status, "defects_found");
        for key in [
            "face_neck_opposing",
            "eye_seal",
            "hair_motion_gaps",
            "double_line_and_halo",
            "exposure_fidelity_missing",
        ] {
            assert!(
                report.failing_criteria.contains(&key.to_string()),
                "missing {key} in {:?}",
                report.failing_criteria
            );
        }
    }

    #[test]
    fn clean_criteria_with_fidelity_marks_automated_pass_and_keeps_human_review_required() {
        let cov = clean_coverage(vec![
            seam_summary("face", "neck", 0),
            seam_summary("hair_front", "face", 0),
        ]);
        let fid_json = serde_json::json!({
            "groundTruth": {
                "parts": [
                    { "id": "hair_back", "metrics": { "samples": 100, "deltaEMean": 6.5, "deltaEP95": 24.0 } }
                ]
            },
            "holdout": {
                "parts": [
                    { "id": "face", "wholeLayerHeldOut": false, "metrics": { "samples": 50, "deltaEMean": 1.2, "strokeBreaks": 0 } }
                ]
            }
        });
        let report = evaluate_t12_gate(
            clean_rest(),
            &cov,
            &clean_exposure(0),
            &clean_eye_seal(),
            clean_double_line(),
            extract_fidelity_check(Some(&fid_json)),
            T12ParamRangeCheck { preserved: true },
        );
        assert_eq!(report.status, "automated_pass_pending_human_review");
        assert!(report.failing_criteria.is_empty());
        assert!(report.human_visual_review_required);
        assert!(report.exposure_fidelity.available);
        assert!((report.exposure_fidelity.truth_mean_de00.unwrap() - 6.5).abs() < 1e-6);
        assert!((report.exposure_fidelity.holdout_mean_de00.unwrap() - 1.2).abs() < 1e-6);
    }

    #[test]
    fn pose_envelope_preserves_full_param_ranges() {
        let env = seams::pose_envelope();
        assert!(check_param_ranges(&env.poses).preserved);
    }

    #[test]
    fn layer_band_fidelity_satisfies_availability_without_conflating_truth_or_holdout() {
        let fid_json = serde_json::json!({
            "layerBand": {
                "samplesTotal": 420,
                "deltaEMean": 3.75,
                "deltaEP95": 11.2
            }
        });
        let check = extract_fidelity_check(Some(&fid_json));
        assert!(check.available);
        assert!(check.truth_mean_de00.is_none());
        assert!(check.holdout_mean_de00.is_none());
        assert!((check.layer_band_mean_de00.unwrap() - 3.75).abs() < 1e-6);
    }
}
