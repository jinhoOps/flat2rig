//! Qwen-Image-Edit-2511 through a user-run local ComfyUI server (external tool, not bundled).
//!
//! The graph is ComfyUI's native edit workflow (the one `tools/characters/qwen_edit.py` ran). The app
//! never ships or downloads a model: it reads the server's node list and model folders and says what is
//! missing. One call makes one picture for one seed; callers loop over seeds.
//!
//! Model licences (checked on the upstream model cards): Qwen-Image-Edit-2511, its text encoder
//! Qwen2.5-VL-7B and VAE are Apache-2.0, as is the lightx2v Lightning LoRA.

use crate::ming::{
    agent, combo_choices, get_json, history_images, multipart_upload, normalize_server_url,
    now_nanos, pick_model, post_json, read_json,
};
use crate::{emit_progress, AnalysisState};
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::time::{Duration, Instant};
use tauri::Manager;

pub const QWEN_REQUIRED_NODES: &[&str] = &[
    "UNETLoader",
    "CLIPLoader",
    "VAELoader",
    "LoraLoaderModelOnly",
    "LoadImage",
    "ModelSamplingAuraFlow",
    "CFGNorm",
    "EmptySD3LatentImage",
    "TextEncodeQwenImageEditPlus",
    "FluxKontextMultiReferenceLatentMethod",
    "KSampler",
    "VAEDecode",
    "SaveImage",
];
const MAX_IMAGE_BYTES: u64 = 128 << 20;
const RUN_TIMEOUT: Duration = Duration::from_secs(30 * 60);
/// Reference pictures the edit encoder accepts.
const MAX_REFERENCES: usize = 3;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct QwenModels {
    pub dit: String,
    pub text_encoder: String,
    pub vae: String,
    /// The 8-step distilled LoRA; without it a picture takes 30 steps.
    pub lora: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct QwenServerStatus {
    pub reachable: bool,
    pub ready: bool,
    pub server_url: String,
    pub missing_nodes: Vec<String>,
    pub models: Option<QwenModels>,
    pub message: String,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct QwenRunRequest {
    pub server_url: String,
    /// RGB PNGs, the picture to edit first.
    pub images_png_base64: Vec<String>,
    pub prompt: String,
    /// Output size (multiples of 16).
    pub width: u32,
    pub height: u32,
    pub seed: u64,
    pub models: QwenModels,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct QwenRunResult {
    pub png_base64: String,
    pub elapsed_sec: f64,
    pub prompt_id: String,
}

pub fn check_server(server_url: &str) -> QwenServerStatus {
    let mut status = QwenServerStatus {
        reachable: false,
        ready: false,
        server_url: server_url.trim().to_string(),
        missing_nodes: vec![],
        models: None,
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
    let info = match get_json(
        &agent(Duration::from_secs(20)),
        &format!("{base}/object_info"),
    ) {
        Ok(v) => v,
        Err(e) => {
            status.message = format!("{e} — ComfyUI를 실행했는지 확인하세요.");
            return status;
        }
    };
    status.reachable = true;
    apply_info(&mut status, &info);
    status
}

fn apply_info(status: &mut QwenServerStatus, info: &Value) {
    status.missing_nodes = QWEN_REQUIRED_NODES
        .iter()
        .filter(|n| info.get(**n).is_none())
        .map(|n| n.to_string())
        .collect();
    let find = |class: &str, input: &str, needles: &[&str]| {
        pick_model(&combo_choices(info, class, input), needles)
    };
    let dit = find("UNETLoader", "unet_name", &["qwen", "image_edit"]);
    let text_encoder = find("CLIPLoader", "clip_name", &["qwen", "vl", "7b"]);
    let vae = find("VAELoader", "vae_name", &["qwen", "image", "vae"]);
    let lora = find(
        "LoraLoaderModelOnly",
        "lora_name",
        &["qwen-image-edit", "lightning", "8steps"],
    );
    let mut missing = vec![];
    if !status.missing_nodes.is_empty() {
        missing.push(format!("노드 {}", status.missing_nodes.join(", ")));
    }
    if dit.is_none() {
        missing.push("models/diffusion_models의 Qwen-Image-Edit 모델".into());
    }
    if text_encoder.is_none() {
        missing.push("models/text_encoders의 Qwen2.5-VL 7B 인코더".into());
    }
    if vae.is_none() {
        missing.push("models/vae의 Qwen Image VAE".into());
    }
    status.ready = missing.is_empty();
    status.message = if status.ready {
        match &lora {
            Some(_) => "Qwen 그림 편집을 실행할 수 있습니다.".into(),
            None => "Qwen 그림 편집을 실행할 수 있습니다. 8단계 가속 LoRA가 없어 한 장이 몇 배 오래 걸립니다.".into(),
        }
    } else {
        format!(
            "ComfyUI에 없는 항목: {}. 파일은 직접 받아 넣어 주세요. 앱은 모델을 내려받지 않습니다.",
            missing.join(" · ")
        )
    };
    status.models = match (dit, text_encoder, vae) {
        (Some(dit), Some(text_encoder), Some(vae)) => Some(QwenModels {
            dit,
            text_encoder,
            vae,
            lora,
        }),
        _ => None,
    };
}

pub fn build_graph(req: &QwenRunRequest, image_names: &[String], prefix: &str) -> Value {
    let m = &req.models;
    let (steps, cfg) = if m.lora.is_some() {
        (8, 1.0)
    } else {
        (30, 4.0)
    };
    let mut g = Map::new();
    let mut node = |key: &str, class: &str, inputs: Value| {
        g.insert(
            key.to_string(),
            json!({"class_type": class, "inputs": inputs}),
        );
    };
    node(
        "unet",
        "UNETLoader",
        json!({"unet_name": m.dit, "weight_dtype": "default"}),
    );
    node(
        "clip",
        "CLIPLoader",
        json!({"clip_name": m.text_encoder, "type": "qwen_image", "device": "default"}),
    );
    node("vae", "VAELoader", json!({"vae_name": m.vae}));
    let model = match &m.lora {
        Some(lora) => {
            node(
                "lora",
                "LoraLoaderModelOnly",
                json!({"model": ["unet", 0], "lora_name": lora, "strength_model": 1.0}),
            );
            "lora"
        }
        None => "unet",
    };
    node(
        "shift",
        "ModelSamplingAuraFlow",
        json!({"model": [model, 0], "shift": 3.1}),
    );
    node(
        "norm",
        "CFGNorm",
        json!({"model": ["shift", 0], "strength": 1.0}),
    );
    node(
        "latent",
        "EmptySD3LatentImage",
        json!({"width": req.width, "height": req.height, "batch_size": 1}),
    );
    let mut refs = Map::new();
    for (i, name) in image_names.iter().enumerate() {
        let key = format!("img{}", i + 1);
        node(&key, "LoadImage", json!({"image": name}));
        refs.insert(format!("image{}", i + 1), json!([key, 0]));
    }
    for (key, text) in [("pos", req.prompt.as_str()), ("neg", " ")] {
        let mut inputs = refs.clone();
        inputs.insert("clip".into(), json!(["clip", 0]));
        inputs.insert("vae".into(), json!(["vae", 0]));
        inputs.insert("prompt".into(), json!(text));
        node(key, "TextEncodeQwenImageEditPlus", Value::Object(inputs));
        node(
            &format!("{key}_m"),
            "FluxKontextMultiReferenceLatentMethod",
            json!({"conditioning": [key, 0], "reference_latents_method": "index_timestep_zero"}),
        );
    }
    node(
        "sample",
        "KSampler",
        json!({"model": ["norm", 0], "positive": ["pos_m", 0], "negative": ["neg_m", 0], "latent_image": ["latent", 0],
            "seed": req.seed, "steps": steps, "cfg": cfg, "sampler_name": "euler", "scheduler": "simple", "denoise": 1.0}),
    );
    node(
        "decode",
        "VAEDecode",
        json!({"samples": ["sample", 0], "vae": ["vae", 0]}),
    );
    node(
        "save",
        "SaveImage",
        json!({"images": ["decode", 0], "filename_prefix": prefix}),
    );
    Value::Object(g)
}

pub fn validate_request(req: &QwenRunRequest) -> Result<(), String> {
    let ok_dim = |v: u32| (256..=2048).contains(&v) && v.is_multiple_of(16);
    if !ok_dim(req.width) || !ok_dim(req.height) {
        return Err(format!(
            "출력 크기 {}×{}는 16의 배수, 256–2048이어야 합니다.",
            req.width, req.height
        ));
    }
    if req.images_png_base64.is_empty() || req.images_png_base64.len() > MAX_REFERENCES {
        return Err(format!("참조 그림은 1–{MAX_REFERENCES}장이어야 합니다."));
    }
    if req.prompt.trim().is_empty() || req.prompt.len() > 8 * 1024 {
        return Err("지시문이 비었거나 너무 깁니다.".into());
    }
    Ok(())
}

/// Uploads, queues, waits and downloads one picture. `cancelled` is polled once a second.
pub fn run(
    req: &QwenRunRequest,
    cancelled: &dyn Fn() -> bool,
    progress: &dyn Fn(&str, u32, u32),
) -> Result<QwenRunResult, String> {
    validate_request(req)?;
    let base = normalize_server_url(&req.server_url)?;
    let engine = &base64::engine::general_purpose::STANDARD;
    let short = agent(Duration::from_secs(60));
    let t0 = Instant::now();
    let tag = format!(
        "flat2rig_qwen_{:x}",
        now_nanos() ^ u128::from(std::process::id())
    );

    progress("ComfyUI에 그림 올리는 중", 0, 3);
    let mut names = vec![];
    for (i, b64) in req.images_png_base64.iter().enumerate() {
        let png = engine
            .decode(b64.as_bytes())
            .map_err(|e| format!("입력 이미지 인코딩 오류: {e}"))?;
        let boundary = format!("----{tag}_{i}");
        let mut resp = short
            .post(format!("{base}/upload/image"))
            .header(
                "Content-Type",
                format!("multipart/form-data; boundary={boundary}"),
            )
            .send(&multipart_upload(&boundary, &format!("{tag}_{i}.png"), &png)[..])
            .map_err(|e| format!("ComfyUI에 연결할 수 없습니다({base}): {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("이미지 업로드 실패({})", resp.status()));
        }
        let up = read_json(&mut resp)?;
        let name = up
            .get("name")
            .and_then(Value::as_str)
            .ok_or("업로드 응답에 파일 이름이 없습니다.")?;
        names.push(match up.get("subfolder").and_then(Value::as_str) {
            Some(sub) if !sub.is_empty() => format!("{sub}/{name}"),
            _ => name.to_string(),
        });
    }

    let graph = build_graph(req, &names, &tag);
    let (code, queued) = post_json(
        &short,
        &format!("{base}/prompt"),
        &json!({"prompt": graph, "client_id": tag}),
    )?;
    let prompt_id = match queued.get("prompt_id").and_then(Value::as_str) {
        Some(id) if (200..300).contains(&code) => id.to_string(),
        _ => {
            let detail: String = queued.to_string().chars().take(600).collect();
            return Err(format!(
                "ComfyUI가 작업을 받지 않았습니다({code}): {detail}"
            ));
        }
    };

    let cancel = || {
        let _ = post_json(
            &short,
            &format!("{base}/queue"),
            &json!({"delete": [prompt_id]}),
        );
        let _ = post_json(
            &short,
            &format!("{base}/interrupt"),
            &json!({"prompt_id": prompt_id}),
        );
    };
    // A busy server answers slowly while it loads a model, so a few failed polls are not fatal.
    let (mut failures, mut lost) = (0, 0);
    let entry = loop {
        if cancelled() {
            cancel();
            return Err("그림 편집을 취소했습니다.".into());
        }
        if t0.elapsed() > RUN_TIMEOUT {
            cancel();
            return Err("그림 편집이 30분 안에 끝나지 않아 중단했습니다.".into());
        }
        progress(
            &format!("그림 그리는 중 · {}초 경과", t0.elapsed().as_secs()),
            1,
            3,
        );
        match get_json(&short, &format!("{base}/history/{prompt_id}")) {
            Ok(hist) => {
                failures = 0;
                if let Some(e) = hist.get(&prompt_id) {
                    break e.clone();
                }
                let queue = get_json(&short, &format!("{base}/queue")).unwrap_or(Value::Null);
                lost = if queue.is_null() || in_queue(&queue, &prompt_id) {
                    0
                } else {
                    lost + 1
                };
                if lost >= 5 {
                    return Err(
                        "ComfyUI에서 작업이 사라졌습니다. 서버가 다시 시작됐을 수 있습니다.".into(),
                    );
                }
            }
            Err(e) => {
                failures += 1;
                if failures >= 5 {
                    return Err(e);
                }
            }
        }
        std::thread::sleep(Duration::from_secs(1));
    };

    let images = history_images(&entry)?;
    let image = &images[0];
    progress("그림 내려받는 중", 2, 3);
    let mut url = tauri::Url::parse(&format!("{base}/view")).map_err(|e| e.to_string())?;
    url.query_pairs_mut()
        .append_pair("filename", &image.filename)
        .append_pair("subfolder", &image.subfolder)
        .append_pair(
            "type",
            if image.kind.is_empty() {
                "output"
            } else {
                &image.kind
            },
        );
    let mut resp = short
        .get(url.as_str())
        .call()
        .map_err(|e| format!("그림을 내려받을 수 없습니다: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("그림을 내려받을 수 없습니다({})", resp.status()));
    }
    let bytes = resp
        .body_mut()
        .with_config()
        .limit(MAX_IMAGE_BYTES)
        .read_to_vec()
        .map_err(|e| format!("그림을 읽을 수 없습니다: {e}"))?;
    progress("완료", 3, 3);
    Ok(QwenRunResult {
        png_base64: engine.encode(bytes),
        elapsed_sec: (t0.elapsed().as_secs_f64() * 10.0).round() / 10.0,
        prompt_id,
    })
}

fn in_queue(queue: &Value, prompt_id: &str) -> bool {
    ["queue_running", "queue_pending"].iter().any(|key| {
        queue
            .get(key)
            .and_then(Value::as_array)
            .is_some_and(|items| {
                items
                    .iter()
                    .any(|item| item.get(1).and_then(Value::as_str) == Some(prompt_id))
            })
    })
}

#[tauri::command]
pub async fn qwen_check_server(server_url: String) -> Result<QwenServerStatus, String> {
    tauri::async_runtime::spawn_blocking(move || check_server(&server_url))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn qwen_edit(
    app: tauri::AppHandle,
    request: QwenRunRequest,
    job_id: Option<u64>,
) -> Result<QwenRunResult, String> {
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

    fn request(lora: Option<&str>) -> QwenRunRequest {
        QwenRunRequest {
            server_url: "http://127.0.0.1:8188".into(),
            images_png_base64: vec!["AAAA".into()],
            prompt: "Close both eyes.".into(),
            width: 1024,
            height: 1024,
            seed: 3,
            models: QwenModels {
                dit: "qwen_image_edit.safetensors".into(),
                text_encoder: "qwen_2.5_vl_7b.safetensors".into(),
                vae: "qwen_image_vae.safetensors".into(),
                lora: lora.map(Into::into),
            },
        }
    }

    fn info(loras: Value) -> Value {
        let mut info = Map::new();
        for n in QWEN_REQUIRED_NODES {
            info.insert(n.to_string(), json!({}));
        }
        let combo = |name: &str, files: Value| json!({"input": {"required": {name: [files]}}});
        info.insert(
            "UNETLoader".into(),
            combo(
                "unet_name",
                json!(["ming_x.safetensors", "qwen_image_edit_2511.safetensors"]),
            ),
        );
        info.insert(
            "CLIPLoader".into(),
            combo("clip_name", json!(["qwen_2.5_vl_7b_fp8.safetensors"])),
        );
        info.insert(
            "VAELoader".into(),
            combo("vae_name", json!(["qwen_image_vae.safetensors"])),
        );
        info.insert("LoraLoaderModelOnly".into(), combo("lora_name", loras));
        Value::Object(info)
    }

    fn status_of(info: &Value) -> QwenServerStatus {
        let mut status = check_server("not a url");
        apply_info(&mut status, info);
        status
    }

    #[test]
    fn finds_models_and_names_what_is_missing() {
        let ready = status_of(&info(json!([
            "Qwen-Image-Edit-2511-Lightning-8steps-V1.0-bf16.safetensors"
        ])));
        assert!(ready.ready);
        let models = ready.models.unwrap();
        assert_eq!(models.dit, "qwen_image_edit_2511.safetensors");
        assert!(models.lora.is_some());

        let slow = status_of(&info(json!([])));
        assert!(slow.ready && slow.message.contains("LoRA"));

        let empty = status_of(&json!({}));
        assert!(!empty.ready && empty.models.is_none());
        assert!(empty.message.contains("TextEncodeQwenImageEditPlus"));
        assert!(empty.message.contains("diffusion_models"));
    }

    #[test]
    fn the_graph_uses_the_lora_only_when_present() {
        let names = vec!["a.png".to_string(), "b.png".to_string()];
        let fast = build_graph(&request(Some("l.safetensors")), &names, "p");
        assert_eq!(fast["shift"]["inputs"]["model"], json!(["lora", 0]));
        assert_eq!(fast["sample"]["inputs"]["steps"], 8);
        assert_eq!(fast["pos"]["inputs"]["image2"], json!(["img2", 0]));
        assert_eq!(fast["neg"]["inputs"]["prompt"], " ");
        let slow = build_graph(&request(None), &names[..1], "p");
        assert_eq!(slow["shift"]["inputs"]["model"], json!(["unet", 0]));
        assert_eq!(slow["sample"]["inputs"]["steps"], 30);
        assert!(slow.get("lora").is_none());
    }

    #[test]
    fn rejects_bad_requests_and_reads_the_queue() {
        assert!(validate_request(&request(None)).is_ok());
        let mut r = request(None);
        r.width = 1000;
        assert!(validate_request(&r).is_err());
        let mut r = request(None);
        r.images_png_base64.clear();
        assert!(validate_request(&r).is_err());
        let q = json!({"queue_running": [[0, "abc", {}]], "queue_pending": []});
        assert!(in_queue(&q, "abc") && !in_queue(&q, "def"));
    }
}
