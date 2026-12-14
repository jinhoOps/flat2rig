//! B8: Ming-Image-0.2-Design-Layer through a user-run local ComfyUI server (external tool, not bundled).
//!
//! The app never ships the model: the user runs ComfyUI with the Ming nodes and model files, registers
//! its address, and the app uploads one RGB image, queues the stock Ming layer graph (the same nodes as
//! `tools/evaluation/v3_ming_run.py`), polls `/history`, and downloads the RGBA layers. Fusing them
//! with the original artwork happens in the front end (`src/ming.ts`).

use crate::{emit_progress, AnalysisState};
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::{Duration, Instant};
use tauri::Manager;

pub const MING_DEFAULT_SERVER: &str = "http://127.0.0.1:8188";
/// Nodes the graph needs; `TextEncodeMingImageEdit` and `EmptyQwenImageLayeredLatentImage` come with a
/// ComfyUI build that supports Ming-Image layers.
pub const MING_REQUIRED_NODES: &[&str] = &[
    "UNETLoader",
    "CLIPLoader",
    "VAELoader",
    "LoadImage",
    "ImageScale",
    "ModelSamplingFlux",
    "TextEncodeMingImageEdit",
    "ConditioningZeroOut",
    "EmptyQwenImageLayeredLatentImage",
    "KSampler",
    "LatentCutToBatch",
    "VAEDecode",
    "SaveImage",
];
const MAX_JSON_BYTES: u64 = 64 << 20;
const MAX_IMAGE_BYTES: u64 = 256 << 20;
/// A run on a 12 GB GPU takes 11–25 minutes (V3); give up after two hours.
const RUN_TIMEOUT: Duration = Duration::from_secs(2 * 60 * 60);

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MingServerStatus {
    /// The server answered.
    pub reachable: bool,
    /// Every required node and one Ming DiT / text encoder / VAE file were found.
    pub ready: bool,
    pub server_url: String,
    pub missing_nodes: Vec<String>,
    pub dit: Option<String>,
    pub text_encoder: Option<String>,
    pub vae: Option<String>,
    pub message: String,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct MingRunRequest {
    pub server_url: String,
    /// RGB PNG (transparency already composited on a matte by the caller).
    pub image_png_base64: String,
    pub prompt: String,
    /// Working size (multiples of 16, about 1024²).
    pub width: u32,
    pub height: u32,
    pub layers: u32,
    pub seed: u64,
    pub steps: u32,
    pub cfg: f64,
    pub dit: String,
    pub text_encoder: String,
    pub vae: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct MingRunResult {
    /// `layer_00` (the model's composite) then layers front (prompt `Layer 1`) to back, RGBA PNG.
    pub layers_png_base64: Vec<String>,
    pub elapsed_sec: f64,
    pub prompt_id: String,
}

/// Accepts `http(s)://host[:port][/]` only (no path, query or credentials) and returns it without the slash.
pub fn normalize_server_url(raw: &str) -> Result<String, String> {
    let raw = raw.trim();
    let url = tauri::Url::parse(raw)
        .map_err(|e| format!("ComfyUI 주소를 해석할 수 없습니다({raw}): {e}"))?;
    if url.scheme() != "http" && url.scheme() != "https" {
        return Err(format!(
            "ComfyUI 주소는 http:// 또는 https:// 로 시작해야 합니다: {raw}"
        ));
    }
    if url.host_str().is_none_or(str::is_empty) {
        return Err(format!("ComfyUI 주소에 호스트가 없습니다: {raw}"));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("ComfyUI 주소에 사용자 정보를 넣지 마세요.".into());
    }
    if url.path() != "/" || url.query().is_some() || url.fragment().is_some() {
        return Err(format!(
            "ComfyUI 주소는 경로 없이 적어 주세요(예: {MING_DEFAULT_SERVER}): {raw}"
        ));
    }
    Ok(url.as_str().trim_end_matches('/').to_string())
}

pub(crate) fn agent(timeout: Duration) -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(timeout))
        .http_status_as_error(false)
        // A system proxy must not see a local server's traffic.
        .proxy(None)
        .build()
        .into()
}

pub(crate) fn read_json(resp: &mut ureq::http::Response<ureq::Body>) -> Result<Value, String> {
    let bytes = resp
        .body_mut()
        .with_config()
        .limit(MAX_JSON_BYTES)
        .read_to_vec()
        .map_err(|e| format!("ComfyUI 응답을 읽을 수 없습니다: {e}"))?;
    serde_json::from_slice(&bytes).map_err(|e| format!("ComfyUI 응답이 JSON이 아닙니다: {e}"))
}

pub(crate) fn get_json(agent: &ureq::Agent, url: &str) -> Result<Value, String> {
    let mut resp = agent
        .get(url)
        .call()
        .map_err(|e| format!("ComfyUI에 연결할 수 없습니다({url}): {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("ComfyUI 응답 오류 {}: {url}", resp.status()));
    }
    read_json(&mut resp)
}

pub(crate) fn post_json(
    agent: &ureq::Agent,
    url: &str,
    body: &Value,
) -> Result<(u16, Value), String> {
    let mut resp = agent
        .post(url)
        .header("Content-Type", "application/json")
        .send(body.to_string().as_bytes())
        .map_err(|e| format!("ComfyUI에 연결할 수 없습니다({url}): {e}"))?;
    let status = resp.status().as_u16();
    let value = read_json(&mut resp).unwrap_or(Value::Null);
    Ok((status, value))
}

/// The choices ComfyUI lists for one combo input (`/object_info/<Class>`).
pub fn combo_choices(info: &Value, class: &str, input: &str) -> Vec<String> {
    info.get(class)
        .and_then(|c| c.pointer(&format!("/input/required/{input}/0")))
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|v| v.as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default()
}

/// First file (sorted) whose lower-case name contains every `needles` entry.
pub fn pick_model(files: &[String], needles: &[&str]) -> Option<String> {
    let mut hits: Vec<&String> = files
        .iter()
        .filter(|f| {
            let l = f.to_lowercase();
            needles.iter().all(|n| l.contains(n))
        })
        .collect();
    hits.sort();
    hits.first().map(|s| s.to_string())
}

/// Reads the server's node list and Ming model files.
pub fn check_server(server_url: &str) -> MingServerStatus {
    let mut status = MingServerStatus {
        reachable: false,
        ready: false,
        server_url: server_url.trim().to_string(),
        missing_nodes: vec![],
        dit: None,
        text_encoder: None,
        vae: None,
        message: String::new(),
    };
    let base = match normalize_server_url(server_url) {
        Ok(b) => b,
        Err(e) => {
            status.message = e;
            return status;
        }
    };
    status.server_url = base.clone();
    let agent = agent(Duration::from_secs(20));
    let info = match get_json(&agent, &format!("{base}/object_info")) {
        Ok(v) => v,
        Err(e) => {
            status.message = format!("{e} — ComfyUI를 실행했는지 확인하세요.");
            return status;
        }
    };
    status.reachable = true;
    status.missing_nodes = MING_REQUIRED_NODES
        .iter()
        .filter(|n| info.get(**n).is_none())
        .map(|n| n.to_string())
        .collect();
    status.dit = pick_model(
        &combo_choices(&info, "UNETLoader", "unet_name"),
        &["ming", "design_layer"],
    );
    status.text_encoder = pick_model(
        &combo_choices(&info, "CLIPLoader", "clip_name"),
        &["ming", "ling"],
    );
    status.vae = pick_model(
        &combo_choices(&info, "VAELoader", "vae_name"),
        &["ming", "vae"],
    );
    let mut missing = vec![];
    if !status.missing_nodes.is_empty() {
        missing.push(format!("노드 {}", status.missing_nodes.join(", ")));
    }
    if status.dit.is_none() {
        missing.push("diffusion_models에 Ming design_layer 모델".into());
    }
    if status.text_encoder.is_none() {
        missing.push("text_encoders에 Ming Ling 인코더".into());
    }
    if status.vae.is_none() {
        missing.push("vae에 Ming VAE".into());
    }
    status.ready = missing.is_empty();
    status.message = if status.ready {
        "Ming 레이어 분해를 실행할 수 있습니다.".into()
    } else {
        format!("ComfyUI에 없는 항목: {}", missing.join(" · "))
    };
    status
}

/// The stock Ming layer graph (same as `v3_ming_run.py`).
pub fn build_graph(req: &MingRunRequest, image_name: &str, prefix: &str) -> Value {
    let (w, h) = (req.width, req.height);
    json!({
        "1": {"class_type": "UNETLoader", "inputs": {"unet_name": req.dit, "weight_dtype": "default"}},
        "2": {"class_type": "CLIPLoader", "inputs": {"clip_name": req.text_encoder, "type": "lumina2", "device": "default"}},
        "3": {"class_type": "VAELoader", "inputs": {"vae_name": req.vae}},
        "4": {"class_type": "LoadImage", "inputs": {"image": image_name}},
        "5": {"class_type": "ImageScale", "inputs": {"image": ["4", 0], "upscale_method": "lanczos", "width": w, "height": h, "crop": "disabled"}},
        "6": {"class_type": "ModelSamplingFlux", "inputs": {"model": ["1", 0], "max_shift": 1.15, "base_shift": 0.5, "width": w, "height": h}},
        "7": {"class_type": "TextEncodeMingImageEdit", "inputs": {"clip": ["2", 0], "vae": ["3", 0], "prompt": req.prompt, "images.image_1": ["5", 0]}},
        "8": {"class_type": "ConditioningZeroOut", "inputs": {"conditioning": ["7", 0]}},
        "9": {"class_type": "EmptyQwenImageLayeredLatentImage", "inputs": {"width": w, "height": h, "layers": req.layers, "batch_size": 1}},
        "10": {"class_type": "KSampler", "inputs": {"model": ["6", 0], "positive": ["7", 0], "negative": ["8", 0], "latent_image": ["9", 0],
            "seed": req.seed, "steps": req.steps, "cfg": req.cfg, "sampler_name": "euler", "scheduler": "simple", "denoise": 1.0}},
        "11": {"class_type": "LatentCutToBatch", "inputs": {"samples": ["10", 0], "dim": "t", "slice_size": 1}},
        "12": {"class_type": "VAEDecode", "inputs": {"samples": ["11", 0], "vae": ["3", 0]}},
        "13": {"class_type": "SaveImage", "inputs": {"images": ["12", 0], "filename_prefix": prefix}},
    })
}

pub fn validate_request(req: &MingRunRequest) -> Result<(), String> {
    let ok_dim = |v: u32| (16..=2048).contains(&v) && v.is_multiple_of(16);
    if !ok_dim(req.width) || !ok_dim(req.height) {
        return Err(format!(
            "작업 크기 {}×{}는 16의 배수, 16–2048이어야 합니다.",
            req.width, req.height
        ));
    }
    if !(2..=64).contains(&req.layers) {
        return Err(format!("레이어 수 {}는 2–64여야 합니다.", req.layers));
    }
    if !(1..=100).contains(&req.steps) || !(0.0..=30.0).contains(&req.cfg) {
        return Err("steps는 1–100, cfg는 0–30이어야 합니다.".into());
    }
    if req.prompt.trim().is_empty() || req.prompt.len() > 32 * 1024 {
        return Err("프롬프트가 비었거나 너무 깁니다.".into());
    }
    for (label, name) in [
        ("DiT", &req.dit),
        ("텍스트 인코더", &req.text_encoder),
        ("VAE", &req.vae),
    ] {
        if name.trim().is_empty() {
            return Err(format!("{label} 모델 파일이 지정되지 않았습니다."));
        }
    }
    Ok(())
}

/// `multipart/form-data` body for `/upload/image`.
pub fn multipart_upload(boundary: &str, file_name: &str, png: &[u8]) -> Vec<u8> {
    let mut body = Vec::with_capacity(png.len() + 512);
    for (name, value) in [("overwrite", "true"), ("type", "input")] {
        body.extend_from_slice(
            format!("--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n").as_bytes(),
        );
    }
    body.extend_from_slice(
        format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"image\"; filename=\"{file_name}\"\r\nContent-Type: image/png\r\n\r\n"
        )
        .as_bytes(),
    );
    body.extend_from_slice(png);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    body
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OutputImage {
    pub filename: String,
    pub subfolder: String,
    pub kind: String,
}

/// Saved images of a finished `/history/<id>` entry, sorted by file name (frame order).
pub fn history_images(entry: &Value) -> Result<Vec<OutputImage>, String> {
    let status = entry
        .pointer("/status/status_str")
        .and_then(Value::as_str)
        .unwrap_or("");
    if status != "success" {
        let msgs: Vec<String> = entry
            .pointer("/status/messages")
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter(|m| m.get(0).and_then(Value::as_str) == Some("execution_error"))
                    .filter_map(|m| m.pointer("/1/exception_message").and_then(Value::as_str))
                    .map(|s| s.trim().chars().take(300).collect())
                    .collect()
            })
            .unwrap_or_default();
        return Err(format!(
            "ComfyUI 실행 실패({}){}",
            if status.is_empty() {
                "상태 없음"
            } else {
                status
            },
            if msgs.is_empty() {
                String::new()
            } else {
                format!(": {}", msgs.join(" / "))
            }
        ));
    }
    let mut out = vec![];
    if let Some(outputs) = entry.get("outputs").and_then(Value::as_object) {
        for node in outputs.values() {
            for im in node
                .get("images")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
            {
                let s = |k: &str| im.get(k).and_then(Value::as_str).unwrap_or("").to_string();
                out.push(OutputImage {
                    filename: s("filename"),
                    subfolder: s("subfolder"),
                    kind: s("type"),
                });
            }
        }
    }
    out.sort_by(|a, b| a.filename.cmp(&b.filename));
    if out.is_empty() {
        return Err("ComfyUI가 이미지를 내놓지 않았습니다.".into());
    }
    Ok(out)
}

/// Uploads, queues, waits and downloads. `cancelled` is polled about once a second; `progress` gets the
/// elapsed seconds while the server works.
pub fn run(
    req: &MingRunRequest,
    cancelled: &dyn Fn() -> bool,
    progress: &dyn Fn(&str, u32, u32),
) -> Result<MingRunResult, String> {
    validate_request(req)?;
    let base = normalize_server_url(&req.server_url)?;
    let png = base64::engine::general_purpose::STANDARD
        .decode(req.image_png_base64.as_bytes())
        .map_err(|e| format!("입력 이미지 인코딩 오류: {e}"))?;
    let short = agent(Duration::from_secs(120));
    let t0 = Instant::now();
    let tag = format!(
        "flat2rig_ming_{:x}",
        t0.elapsed().as_nanos() ^ u128::from(std::process::id()) ^ now_nanos()
    );

    progress("ComfyUI에 이미지 올리는 중", 0, 4);
    let boundary = format!("----flat2rig{tag}");
    let mut resp = short
        .post(format!("{base}/upload/image"))
        .header(
            "Content-Type",
            format!("multipart/form-data; boundary={boundary}"),
        )
        .send(&multipart_upload(&boundary, &format!("{tag}.png"), &png)[..])
        .map_err(|e| format!("ComfyUI에 연결할 수 없습니다({base}): {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("이미지 업로드 실패({})", resp.status()));
    }
    let up = read_json(&mut resp)?;
    let name = up
        .get("name")
        .and_then(Value::as_str)
        .ok_or("업로드 응답에 파일 이름이 없습니다.")?;
    let sub = up.get("subfolder").and_then(Value::as_str).unwrap_or("");
    let image_name = if sub.is_empty() {
        name.to_string()
    } else {
        format!("{sub}/{name}")
    };

    let graph = build_graph(req, &image_name, &tag);
    let (code, queued) = post_json(
        &short,
        &format!("{base}/prompt"),
        &json!({"prompt": graph, "client_id": tag}),
    )?;
    let prompt_id = match queued.get("prompt_id").and_then(Value::as_str) {
        Some(id) if (200..300).contains(&code) => id.to_string(),
        _ => {
            let detail = queued
                .pointer("/error/message")
                .and_then(Value::as_str)
                .unwrap_or("");
            let nodes = queued
                .get("node_errors")
                .map(|v| v.to_string())
                .unwrap_or_default();
            let nodes: String = nodes.chars().take(400).collect();
            return Err(format!(
                "ComfyUI가 작업을 받지 않았습니다({code}): {detail} {nodes}"
            ));
        }
    };

    let cancel = |agent: &ureq::Agent| {
        let _ = post_json(
            agent,
            &format!("{base}/queue"),
            &json!({"delete": [prompt_id]}),
        );
        let _ = post_json(
            agent,
            &format!("{base}/interrupt"),
            &json!({"prompt_id": prompt_id}),
        );
    };
    let entry = loop {
        if cancelled() {
            cancel(&short);
            return Err("Ming 분해를 취소했습니다.".into());
        }
        let secs = t0.elapsed().as_secs();
        if t0.elapsed() > RUN_TIMEOUT {
            cancel(&short);
            return Err("Ming 분해가 2시간 안에 끝나지 않아 중단했습니다.".into());
        }
        progress(
            &format!(
                "Ming 레이어 분해 중 · {}분 {:02}초 경과 (12GB GPU에서 11–25분)",
                secs / 60,
                secs % 60
            ),
            1,
            4,
        );
        let hist = get_json(&short, &format!("{base}/history/{prompt_id}"))?;
        if let Some(e) = hist.get(&prompt_id) {
            break e.clone();
        }
        std::thread::sleep(Duration::from_secs(1));
    };
    let elapsed = t0.elapsed().as_secs_f64();

    let images = history_images(&entry)?;
    let mut layers = vec![];
    let n = images.len();
    for (i, im) in images.iter().enumerate() {
        if cancelled() {
            return Err("Ming 분해를 취소했습니다.".into());
        }
        progress(&format!("레이어 내려받는 중 {}/{n}", i + 1), 2, 4);
        let mut url = tauri::Url::parse(&format!("{base}/view")).map_err(|e| e.to_string())?;
        url.query_pairs_mut()
            .append_pair("filename", &im.filename)
            .append_pair("subfolder", &im.subfolder)
            .append_pair(
                "type",
                if im.kind.is_empty() {
                    "output"
                } else {
                    &im.kind
                },
            );
        let mut resp = short
            .get(url.as_str())
            .call()
            .map_err(|e| format!("레이어를 내려받을 수 없습니다: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!(
                "레이어를 내려받을 수 없습니다({}): {}",
                resp.status(),
                im.filename
            ));
        }
        let bytes = resp
            .body_mut()
            .with_config()
            .limit(MAX_IMAGE_BYTES)
            .read_to_vec()
            .map_err(|e| format!("레이어를 읽을 수 없습니다: {e}"))?;
        layers.push(base64::engine::general_purpose::STANDARD.encode(bytes));
    }
    if layers.len() != req.layers as usize + 1 {
        return Err(format!(
            "ComfyUI가 레이어 {}장을 돌려줬습니다(합성 1장 + 요청 {}장이어야 함).",
            layers.len(),
            req.layers
        ));
    }
    progress("완료", 4, 4);
    Ok(MingRunResult {
        layers_png_base64: layers,
        elapsed_sec: (elapsed * 10.0).round() / 10.0,
        prompt_id,
    })
}

pub(crate) fn now_nanos() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0)
}

#[tauri::command]
pub async fn ming_check_server(server_url: String) -> Result<MingServerStatus, String> {
    tauri::async_runtime::spawn_blocking(move || check_server(&server_url))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn ming_decompose(
    app: tauri::AppHandle,
    request: MingRunRequest,
    job_id: Option<u64>,
) -> Result<MingRunResult, String> {
    let my_job = app.state::<AnalysisState>().begin_job(job_id);
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AnalysisState>();
        run(
            &request,
            &|| state.is_stale_or_cancelled(my_job),
            &|step, done, total| emit_progress(&app, my_job, step, done, total),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;
    use std::sync::{Arc, Mutex};

    fn request(server_url: &str) -> MingRunRequest {
        MingRunRequest {
            server_url: server_url.into(),
            image_png_base64: base64::engine::general_purpose::STANDARD.encode(b"\x89PNG fake"),
            prompt: "Layer 1: Face. x\nLayer 2: Background. y".into(),
            width: 64,
            height: 48,
            layers: 2,
            seed: 7,
            steps: 2,
            cfg: 2.0,
            dit: "ming_image_0.2_design_layer_x.safetensors".into(),
            text_encoder: "ming_ling.safetensors".into(),
            vae: "ming_image_vae_bf16.safetensors".into(),
        }
    }

    #[test]
    fn server_url_is_origin_only() {
        assert_eq!(
            normalize_server_url(" http://127.0.0.1:8188/ ").unwrap(),
            "http://127.0.0.1:8188"
        );
        assert_eq!(
            normalize_server_url("https://gpu.local").unwrap(),
            "https://gpu.local"
        );
        assert!(normalize_server_url("ftp://127.0.0.1").is_err());
        assert!(normalize_server_url("http://127.0.0.1:8188/prompt").is_err());
        assert!(normalize_server_url("http://u:p@127.0.0.1:8188").is_err());
        assert!(normalize_server_url("127.0.0.1:8188").is_err());
    }

    #[test]
    fn picks_ming_model_files_and_combo_choices() {
        let info = json!({"UNETLoader": {"input": {"required": {"unet_name": [["flux.safetensors", "ming_image_0.2_design_layer_yebisu_w4a8_mix.safetensors"]]}}}});
        let files = combo_choices(&info, "UNETLoader", "unet_name");
        assert_eq!(files.len(), 2);
        assert_eq!(
            pick_model(&files, &["ming", "design_layer"]).as_deref(),
            Some("ming_image_0.2_design_layer_yebisu_w4a8_mix.safetensors")
        );
        assert_eq!(pick_model(&files, &["ming", "vae"]), None);
        assert!(combo_choices(&info, "VAELoader", "vae_name").is_empty());
    }

    #[test]
    fn graph_matches_the_v3_workflow() {
        let g = build_graph(&request("http://x"), "in.png", "pfx");
        assert_eq!(g["9"]["inputs"]["layers"], 2);
        assert_eq!(g["9"]["inputs"]["width"], 64);
        assert_eq!(g["7"]["inputs"]["images.image_1"], json!(["5", 0]));
        assert_eq!(g["10"]["inputs"]["seed"], 7);
        assert_eq!(g["2"]["inputs"]["type"], "lumina2");
        assert_eq!(g["13"]["inputs"]["filename_prefix"], "pfx");
        assert_eq!(g.as_object().unwrap().len(), 13);
    }

    #[test]
    fn rejects_bad_requests() {
        let mut r = request("http://x");
        r.width = 30;
        assert!(validate_request(&r).is_err());
        let mut r = request("http://x");
        r.dit = " ".into();
        assert!(validate_request(&r).is_err());
        assert!(validate_request(&request("http://x")).is_ok());
    }

    #[test]
    fn history_reports_errors_and_sorts_frames() {
        let failed = json!({"status": {"status_str": "error", "messages": [["execution_error", {"exception_message": "CUDA out of memory"}]]}});
        assert!(history_images(&failed)
            .unwrap_err()
            .contains("CUDA out of memory"));
        let ok = json!({"status": {"status_str": "success"}, "outputs": {"13": {"images": [
            {"filename": "p_00002_.png", "subfolder": "", "type": "output"},
            {"filename": "p_00001_.png", "subfolder": "", "type": "output"}]}}});
        let ims = history_images(&ok).unwrap();
        assert_eq!(ims[0].filename, "p_00001_.png");
    }

    /// A canned ComfyUI on a local port: object_info, upload, prompt, history (pending once), view.
    fn fake_comfy(polls_before_done: usize) -> (String, Arc<Mutex<Vec<String>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let log = Arc::new(Mutex::new(vec![]));
        let seen = log.clone();
        std::thread::spawn(move || {
            let mut polls = 0usize;
            for stream in listener.incoming() {
                let Ok(mut s) = stream else { break };
                let mut r = BufReader::new(s.try_clone().unwrap());
                let mut line = String::new();
                if r.read_line(&mut line).is_err() || line.is_empty() {
                    continue;
                }
                let mut len = 0usize;
                loop {
                    let mut h = String::new();
                    r.read_line(&mut h).unwrap();
                    if h == "\r\n" || h.is_empty() {
                        break;
                    }
                    if let Some(v) = h.to_ascii_lowercase().strip_prefix("content-length:") {
                        len = v.trim().parse().unwrap();
                    }
                }
                let mut body = vec![0u8; len];
                r.read_exact(&mut body).unwrap();
                let path = line.split_whitespace().nth(1).unwrap_or("").to_string();
                seen.lock().unwrap().push(format!(
                    "{} {}",
                    line.split_whitespace().next().unwrap_or(""),
                    path
                ));
                let (ctype, payload): (&str, Vec<u8>) = if path == "/object_info" {
                    let mut info = serde_json::Map::new();
                    for n in MING_REQUIRED_NODES {
                        info.insert(n.to_string(), json!({}));
                    }
                    info.insert("UNETLoader".into(), json!({"input": {"required": {"unet_name": [["ming_image_0.2_design_layer_q.safetensors"]]}}}));
                    info.insert("CLIPLoader".into(), json!({"input": {"required": {"clip_name": [["ming_ling_mini.safetensors"]]}}}));
                    info.insert("VAELoader".into(), json!({"input": {"required": {"vae_name": [["ming_image_vae_bf16.safetensors"]]}}}));
                    (
                        "application/json",
                        Value::Object(info).to_string().into_bytes(),
                    )
                } else if path == "/upload/image" {
                    assert!(String::from_utf8_lossy(&body).contains("name=\"image\""));
                    (
                        "application/json",
                        br#"{"name":"up.png","subfolder":"","type":"input"}"#.to_vec(),
                    )
                } else if path == "/prompt" {
                    let v: Value = serde_json::from_slice(&body).unwrap();
                    assert_eq!(v["prompt"]["4"]["inputs"]["image"], "up.png");
                    (
                        "application/json",
                        br#"{"prompt_id":"pid1","number":0}"#.to_vec(),
                    )
                } else if path.starts_with("/history/pid1") {
                    polls += 1;
                    if polls <= polls_before_done {
                        ("application/json", b"{}".to_vec())
                    } else {
                        let imgs: Vec<Value> = (0..3)
                            .map(|i| json!({"filename": format!("f_{i:05}_.png"), "subfolder": "", "type": "output"}))
                            .collect();
                        ("application/json", json!({"pid1": {"status": {"status_str": "success"}, "outputs": {"13": {"images": imgs}}}}).to_string().into_bytes())
                    }
                } else if let Some(q) = path.strip_prefix("/view?") {
                    ("image/png", q.as_bytes().to_vec())
                } else {
                    ("application/json", b"{}".to_vec())
                };
                let head = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    payload.len()
                );
                let _ = s.write_all(head.as_bytes());
                let _ = s.write_all(&payload);
                let _ = s.flush();
                let _ = s.shutdown(std::net::Shutdown::Write);
                let mut rest = Vec::new();
                let _ = r.read_to_end(&mut rest);
            }
        });
        (base, log)
    }

    #[test]
    fn checks_a_ready_server_and_an_absent_one() {
        let (base, _) = fake_comfy(0);
        let st = check_server(&base);
        assert!(st.reachable && st.ready, "{st:?}");
        assert_eq!(st.vae.as_deref(), Some("ming_image_vae_bf16.safetensors"));
        // Nothing listens on port 9 (discard) on a test machine.
        let down = check_server("http://127.0.0.1:9");
        assert!(!down.reachable && !down.ready);
    }

    #[test]
    fn runs_against_a_fake_server() {
        let (base, log) = fake_comfy(2);
        let steps = Mutex::new(vec![]);
        let out = run(&request(&base), &|| false, &|s, _, _| {
            steps.lock().unwrap().push(s.to_string())
        })
        .unwrap();
        assert_eq!(out.prompt_id, "pid1");
        assert_eq!(out.layers_png_base64.len(), 3);
        let first = base64::engine::general_purpose::STANDARD
            .decode(&out.layers_png_base64[0])
            .unwrap();
        assert!(String::from_utf8(first)
            .unwrap()
            .contains("filename=f_00000_.png"));
        let log = log.lock().unwrap();
        assert_eq!(
            log.iter()
                .filter(|l| l.starts_with("GET /history/pid1"))
                .count(),
            3
        );
        assert!(steps.lock().unwrap().iter().any(|s| s.contains("경과")));
    }

    /// Opt-in: a real ComfyUI with the Ming models.
    /// `MING_E2E_URL=http://127.0.0.1:8188 MING_E2E_IMAGE=in.png MING_E2E_OUT=dir cargo test --lib ming::tests::real_server -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn real_server() {
        let url = std::env::var("MING_E2E_URL").expect("MING_E2E_URL");
        let image =
            std::fs::read(std::env::var("MING_E2E_IMAGE").expect("MING_E2E_IMAGE")).unwrap();
        let out = std::path::PathBuf::from(std::env::var("MING_E2E_OUT").expect("MING_E2E_OUT"));
        // `MING_E2E_SIZE`: `N` (square) or `WxH`.
        let size = std::env::var("MING_E2E_SIZE").unwrap_or_else(|_| "512".into());
        let (w, h): (u32, u32) = match size.split_once('x') {
            Some((w, h)) => (w.parse().unwrap(), h.parse().unwrap()),
            None => (size.parse().unwrap(), size.parse().unwrap()),
        };
        let st = check_server(&url);
        assert!(st.ready, "{st:?}");
        let mut req = request(&url);
        req.image_png_base64 = base64::engine::general_purpose::STANDARD.encode(image);
        req.prompt = std::env::var("MING_E2E_PROMPT")
            .map(|p| std::fs::read_to_string(p).unwrap())
            .unwrap_or_else(|_| {
                "Layer 1: Head (Source Base). Face.
Layer 2: Back Hair. Hair.
Layer 3: Background. The background."
                    .into()
            });
        req.layers = req
            .prompt
            .lines()
            .filter(|l| l.trim_start().starts_with("Layer "))
            .count() as u32;
        req.width = w;
        req.height = h;
        req.steps = 12;
        req.seed = 42;
        req.dit = st.dit.unwrap();
        req.text_encoder = st.text_encoder.unwrap();
        req.vae = st.vae.unwrap();
        if let Some(after) = std::env::var("MING_E2E_CANCEL_AFTER")
            .ok()
            .and_then(|v| v.parse::<u64>().ok())
        {
            let t = Instant::now();
            let err = run(&req, &|| t.elapsed().as_secs() >= after, &|_, _, _| {}).unwrap_err();
            assert!(err.contains("취소"), "{err}");
            // The server must be idle again: nothing running or pending.
            std::thread::sleep(Duration::from_secs(5));
            let q = get_json(&agent(Duration::from_secs(10)), &format!("{url}/queue")).unwrap();
            assert_eq!(q["queue_running"].as_array().map(Vec::len), Some(0), "{q}");
            assert_eq!(q["queue_pending"].as_array().map(Vec::len), Some(0), "{q}");
            eprintln!("cancelled after {after} s, queue empty");
            return;
        }
        let res = run(&req, &|| false, &|s, _, _| eprintln!("{s}")).unwrap();
        std::fs::create_dir_all(&out).unwrap();
        for (i, b) in res.layers_png_base64.iter().enumerate() {
            let bytes = base64::engine::general_purpose::STANDARD.decode(b).unwrap();
            assert_eq!(&bytes[1..4], b"PNG");
            std::fs::write(out.join(format!("layer_{i:02}.png")), bytes).unwrap();
        }
        std::fs::write(
            out.join("run.json"),
            json!({"prompt": req.prompt, "seed": req.seed, "workingSize": [w, h], "elapsedSec": res.elapsed_sec, "dit": req.dit}).to_string(),
        )
        .unwrap();
        eprintln!(
            "{} layers in {} s",
            res.layers_png_base64.len(),
            res.elapsed_sec
        );
    }

    #[test]
    fn cancelling_deletes_and_interrupts() {
        let (base, log) = fake_comfy(usize::MAX);
        let calls = Mutex::new(0);
        let err = run(
            &request(&base),
            &|| {
                let mut c = calls.lock().unwrap();
                *c += 1;
                *c > 2
            },
            &|_, _, _| {},
        )
        .unwrap_err();
        assert!(err.contains("취소"));
        let log = log.lock().unwrap();
        assert!(log.iter().any(|l| l == "POST /queue"));
        assert!(log.iter().any(|l| l == "POST /interrupt"));
    }
}
