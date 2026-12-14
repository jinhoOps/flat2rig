//! Drives the app's automatic character steps from a script (the screens come later).
//!
//!   autochar-cli face <image> <models dir>        anime face box, 28 points and the five rig landmarks
//!   autochar-cli qwen-check <server>              Qwen-Image-Edit nodes and model files
//!   autochar-cli qwen <request.json> <out.png>    one edit (`QwenRunRequest`)
//!   autochar-cli ming-check <server>              Ming-Image nodes and model files
//!   autochar-cli ming <request.json> <out dir>    one layer split (`MingRunRequest`)

use base64::{engine::general_purpose::STANDARD, Engine};
use flat2rig_lib::analysis::{
    detector::{detect_faces, DEFAULT_FACE_SCORE_THRESHOLD},
    landmarks::detect_landmarks,
    models::ModelRegistry,
};
use flat2rig_lib::{ming, qwen};
use serde_json::json;
use std::path::PathBuf;

fn read_request<T: serde::de::DeserializeOwned>(path: &str) -> Result<T, String> {
    let bytes = std::fs::read(path).map_err(|e| format!("{path}: {e}"))?;
    serde_json::from_slice(&bytes).map_err(|e| format!("{path}: {e}"))
}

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

fn progress(step: &str, done: u32, total: u32) {
    eprintln!("[{done}/{total}] {step}");
}

fn run() -> Result<(), String> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let arg = |i: usize| {
        args.get(i)
            .map(String::as_str)
            .ok_or("인자가 부족합니다.".to_string())
    };
    match arg(0)? {
        "face" => face(arg(1)?, arg(2)?),
        "qwen-check" => {
            println!("{}", json!(qwen::check_server(arg(1)?)));
            Ok(())
        }
        "ming-check" => {
            println!("{}", json!(ming::check_server(arg(1)?)));
            Ok(())
        }
        "qwen" => {
            let request: qwen::QwenRunRequest = read_request(arg(1)?)?;
            let result = qwen::run(&request, &|| false, &|_, _, _| {})?;
            let png = STANDARD
                .decode(&result.png_base64)
                .map_err(|e| e.to_string())?;
            std::fs::write(arg(2)?, png).map_err(|e| e.to_string())?;
            println!(
                "{}",
                json!({"elapsedSec": result.elapsed_sec, "promptId": result.prompt_id})
            );
            Ok(())
        }
        "ming" => {
            let request: ming::MingRunRequest = read_request(arg(1)?)?;
            let result = ming::run(&request, &|| false, &progress)?;
            let dir = PathBuf::from(arg(2)?);
            std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            for (i, layer) in result.layers_png_base64.iter().enumerate() {
                let png = STANDARD.decode(layer).map_err(|e| e.to_string())?;
                std::fs::write(dir.join(format!("layer_{i:02}.png")), png)
                    .map_err(|e| e.to_string())?;
            }
            println!(
                "{}",
                json!({"elapsedSec": result.elapsed_sec, "promptId": result.prompt_id, "layers": result.layers_png_base64.len()})
            );
            Ok(())
        }
        other => Err(format!("알 수 없는 명령: {other}")),
    }
}

fn main() {
    if let Err(error) = run() {
        eprintln!("{error}");
        std::process::exit(1);
    }
}
