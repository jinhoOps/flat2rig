//! The face detector alone, for headless scripts: the app itself calls `analyze_face`.
//!
//!   face-cli <image> <models dir>    face box, 28 points and the five rig landmarks as JSON

use flat2rig_lib::analysis::{
    detector::{detect_faces, DEFAULT_FACE_SCORE_THRESHOLD},
    landmarks::detect_landmarks,
    models::ModelRegistry,
};
use serde_json::json;
use std::path::PathBuf;

fn face(image: &str, models: &str) -> Result<(), String> {
    let rgba = image::open(image)
        .map_err(|e| format!("{image}: {e}"))?
        .into_rgba8();
    let (w, h) = (rgba.width() as usize, rgba.height() as usize);
    let mut registry = ModelRegistry::new(vec![PathBuf::from(models)])?;
    let data = rgba.into_raw();
    let detection = detect_faces(&mut registry, &data, w, h, DEFAULT_FACE_SCORE_THRESHOLD)?;
    let top = detection.candidates.first().ok_or_else(|| {
        format!(
            "얼굴을 찾지 못했습니다(최고 점수 {:.2}).",
            detection.best_raw_score
        )
    })?;
    let lm = detect_landmarks(&mut registry, &data, w, h, top.bbox, top.crop_bbox)?;
    println!(
        "{}",
        json!({"bbox": top.bbox, "score": top.score, "points": lm.points_28, "landmarks": lm.rig_landmarks})
    );
    Ok(())
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let result = match args.as_slice() {
        [image, models] => face(image, models),
        _ => Err("사용법: face-cli <image> <models dir>".into()),
    };
    if let Err(error) = result {
        eprintln!("{error}");
        std::process::exit(1);
    }
}
