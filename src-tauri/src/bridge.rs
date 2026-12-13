//! Embedded loopback-only HTTP + VTS UDP local bridge for OBS, AI Agent MCP, and iPhone face tracking.
//!
//! Uses only Rust standard library networking (`std::net`) so no extra Cargo dependencies are required.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream, UdpSocket};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, State};

pub const DEFAULT_BRIDGE_HTTP_PORT: u16 = 17420;
pub const DEFAULT_BRIDGE_UDP_PORT: u16 = 21412;
pub const BRIDGE_UPDATE_EVENT: &str = "bridge-update";
const MAX_HTTP_BODY_BYTES: usize = 64 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeSnapshot {
    pub expression: String,
    pub agent_state: String,
    pub parameters: HashMap<String, f64>,
    pub updated_at_ms: u64,
    pub iphone_packets: u64,
}

impl Default for BridgeSnapshot {
    fn default() -> Self {
        Self {
            expression: "neutral".to_string(),
            agent_state: "idle".to_string(),
            parameters: HashMap::new(),
            updated_at_ms: now_ms(),
            iphone_packets: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeStatus {
    pub running: bool,
    pub http_port: u16,
    pub udp_port: u16,
    pub http_url: String,
    pub obs_url: String,
    pub snapshot: BridgeSnapshot,
}

struct BridgeRuntime {
    running: bool,
    http_port: u16,
    udp_port: u16,
    stop_flag: Arc<AtomicBool>,
    snapshot: Arc<Mutex<BridgeSnapshot>>,
    http_thread: Option<JoinHandle<()>>,
    udp_thread: Option<JoinHandle<()>>,
}

impl Default for BridgeRuntime {
    fn default() -> Self {
        Self {
            running: false,
            http_port: DEFAULT_BRIDGE_HTTP_PORT,
            udp_port: DEFAULT_BRIDGE_UDP_PORT,
            stop_flag: Arc::new(AtomicBool::new(false)),
            snapshot: Arc::new(Mutex::new(BridgeSnapshot::default())),
            http_thread: None,
            udp_thread: None,
        }
    }
}

impl Drop for BridgeRuntime {
    fn drop(&mut self) {
        self.stop_flag.store(true, Ordering::SeqCst);
    }
}

#[derive(Default)]
pub struct BridgeManager(Mutex<BridgeRuntime>);

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
        .unwrap_or(0)
}

pub fn is_loopback_host(host: Option<&str>) -> bool {
    let Some(raw) = host.map(str::trim).filter(|s| !s.is_empty()) else {
        return true;
    };
    let lower = raw.to_ascii_lowercase();
    let host_only = if lower.starts_with('[') {
        lower
            .split(']')
            .next()
            .map(|s| s.trim_start_matches('['))
            .unwrap_or("")
    } else {
        lower.split(':').next().unwrap_or("")
    };
    matches!(host_only, "127.0.0.1" | "localhost" | "::1")
}

pub fn is_allowed_origin(origin: Option<&str>) -> bool {
    let Some(raw) = origin.map(str::trim).filter(|s| !s.is_empty()) else {
        return true;
    };
    let lower = raw.to_ascii_lowercase();
    lower.starts_with("http://127.0.0.1")
        || lower.starts_with("http://localhost")
        || lower.starts_with("http://[::1]")
        || lower.starts_with("tauri://localhost")
        || lower.starts_with("http://tauri.localhost")
        || lower.starts_with("https://tauri.localhost")
}

pub fn clamp_parameter(key: &str, value: f64) -> Option<f64> {
    if !value.is_finite() {
        return None;
    }
    let (lo, hi) = match key {
        "angleX" | "angleY" | "angleZ" => (-30.0, 30.0),
        "bodyAngleX" | "bodyAngleY" | "bodyAngleZ" => (-10.0, 10.0),
        "eyeL" | "eyeR" | "eyeLSmile" | "eyeRSmile" | "mouth" | "breath" => (0.0, 1.0),
        "eyeBallX" | "eyeBallY" | "browLY" | "browRY" | "browLForm" | "browRForm" | "mouthForm"
        | "hair" | "hairSide" | "hairBack" => (-1.0, 1.0),
        _ => return None,
    };
    Some(value.clamp(lo, hi))
}

pub fn apply_agent_state(
    snapshot: &mut BridgeSnapshot,
    state: &str,
    expression: Option<&str>,
    mouth_open: Option<f64>,
) -> Result<(), String> {
    const VALID_STATES: [&str; 6] = [
        "idle",
        "listening",
        "thinking",
        "speaking",
        "working",
        "error",
    ];
    let trimmed = state.trim();
    if !VALID_STATES.contains(&trimmed) {
        return Err(format!("Unsupported agent state: {trimmed}"));
    }
    snapshot.agent_state = trimmed.to_string();
    if let Some(expr) = expression.map(str::trim).filter(|s| !s.is_empty()) {
        snapshot.expression = expr.to_string();
    }
    if let Some(mouth) = mouth_open.and_then(|v| clamp_parameter("mouth", v)) {
        snapshot.parameters.insert("mouth".to_string(), mouth);
    }
    snapshot.updated_at_ms = now_ms();
    Ok(())
}

#[derive(Deserialize)]
struct VtsBlendShape {
    k: String,
    v: f64,
}

#[derive(Deserialize)]
struct VtsRotation {
    x: Option<f64>,
    y: Option<f64>,
    z: Option<f64>,
}

#[derive(Deserialize)]
struct VtsPacketPayload {
    #[serde(rename = "BlendShapes")]
    blend_shapes: Option<Vec<VtsBlendShape>>,
    #[serde(rename = "Rotation")]
    rotation: Option<VtsRotation>,
}

/// Decodes VTube Studio / iPhone face-tracking UDP JSON packets into clamped `flat2rig` parameters.
pub fn parse_vts_udp_packet(payload: &[u8]) -> Option<HashMap<String, f64>> {
    if payload.is_empty() || payload.len() > MAX_HTTP_BODY_BYTES {
        return None;
    }
    let text = std::str::from_utf8(payload).ok()?.trim();
    if !text.starts_with('{') {
        return None;
    }

    let mut out = HashMap::new();
    if let Ok(structured) = serde_json::from_str::<VtsPacketPayload>(text) {
        if let Some(rot) = structured.rotation {
            if let Some(yaw) = rot.y.and_then(|v| clamp_parameter("angleX", v)) {
                out.insert("angleX".to_string(), yaw);
            }
            if let Some(pitch) = rot.x.and_then(|v| clamp_parameter("angleY", v)) {
                out.insert("angleY".to_string(), pitch);
            }
            if let Some(roll) = rot.z.and_then(|v| clamp_parameter("angleZ", v)) {
                out.insert("angleZ".to_string(), roll);
            }
        }
        if let Some(shapes) = structured.blend_shapes {
            let mut bs: HashMap<String, f64> = HashMap::new();
            for item in shapes {
                if item.v.is_finite() {
                    bs.insert(item.k.to_ascii_lowercase(), item.v.clamp(0.0, 1.0));
                }
            }
            if let Some(&jaw) = bs.get("jawopen") {
                out.insert("mouth".to_string(), jaw.clamp(0.0, 1.0));
            }
            if let Some(&bl) = bs.get("eyeblinkleft") {
                out.insert("eyeR".to_string(), (1.0 - bl).clamp(0.0, 1.0));
            }
            if let Some(&br) = bs.get("eyeblinkright") {
                out.insert("eyeL".to_string(), (1.0 - br).clamp(0.0, 1.0));
            }
            let smile = (bs.get("mouthsmileleft").copied().unwrap_or(0.0)
                + bs.get("mouthsmileright").copied().unwrap_or(0.0))
                * 0.5;
            let pucker = bs.get("mouthpucker").copied().unwrap_or(0.0);
            if smile > 0.0 || pucker > 0.0 {
                out.insert("mouthForm".to_string(), (smile - pucker).clamp(-1.0, 1.0));
            }
        }
        if !out.is_empty() {
            return Some(out);
        }
    }

    // Fallback: flat JSON object mapping parameter or lowercase ARKit keys
    if let Ok(flat) = serde_json::from_str::<HashMap<String, f64>>(text) {
        for (k, v) in flat {
            let mapped = match k.as_str() {
                "headYaw" => "angleX",
                "headPitch" => "angleY",
                "headRoll" => "angleZ",
                "jawOpen" => "mouth",
                other => other,
            };
            if let Some(clamped) = clamp_parameter(mapped, v) {
                out.insert(mapped.to_string(), clamped);
            }
        }
        if !out.is_empty() {
            return Some(out);
        }
    }

    None
}

pub struct HttpResponseSpec {
    pub status: u16,
    pub status_text: &'static str,
    pub content_type: &'static str,
    pub body: String,
    pub changed: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExpressionReq {
    expression: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AgentStateReq {
    state: String,
    expression: Option<String>,
    mouth_open: Option<f64>,
}

pub fn handle_http_request(
    method: &str,
    path: &str,
    host: Option<&str>,
    origin: Option<&str>,
    body: &str,
    snapshot: &Arc<Mutex<BridgeSnapshot>>,
) -> HttpResponseSpec {
    if !is_loopback_host(host) || !is_allowed_origin(origin) {
        return HttpResponseSpec {
            status: 403,
            status_text: "Forbidden",
            content_type: "application/json",
            body: r#"{"error":"Loopback access only"}"#.to_string(),
            changed: false,
        };
    }

    if method == "OPTIONS" {
        return HttpResponseSpec {
            status: 204,
            status_text: "No Content",
            content_type: "text/plain",
            body: String::new(),
            changed: false,
        };
    }

    let clean_path = path.split('?').next().unwrap_or(path);

    match (method, clean_path) {
        ("GET", "/api/health") => HttpResponseSpec {
            status: 200,
            status_text: "OK",
            content_type: "application/json",
            body: r#"{"ok":true,"service":"flat2rig-bridge"}"#.to_string(),
            changed: false,
        },
        ("GET", "/api/state") => {
            let guard = match snapshot.lock() {
                Ok(g) => g,
                Err(_) => {
                    return HttpResponseSpec {
                        status: 500,
                        status_text: "Internal Server Error",
                        content_type: "application/json",
                        body: r#"{"error":"State lock poisoned"}"#.to_string(),
                        changed: false,
                    };
                }
            };
            let json = serde_json::to_string(&*guard).unwrap_or_else(|_| "{}".to_string());
            HttpResponseSpec {
                status: 200,
                status_text: "OK",
                content_type: "application/json",
                body: json,
                changed: false,
            }
        }
        ("GET", "/obs") => {
            let guard = snapshot.lock().ok();
            let expr = guard
                .as_ref()
                .map(|g| g.expression.as_str())
                .unwrap_or("neutral");
            let state = guard
                .as_ref()
                .map(|g| g.agent_state.as_str())
                .unwrap_or("idle");
            let html = format!(
                "<!doctype html><html><head><meta charset='utf-8'><title>flat2rig OBS Bridge</title>\
                <style>body{{margin:0;background:transparent;font-family:sans-serif;color:#161920}}\
                .hud{{display:inline-block;margin:12px;padding:8px 12px;border-radius:10px;\
                background:rgba(255,255,255,0.85);border:1px solid rgba(15,23,42,0.12);font-size:13px}}</style></head>\
                <body><div class='hud'><strong>flat2rig Bridge</strong> · {state} · {expr}</div>\
                <script>setInterval(async()=>{{try{{const r=await fetch('/api/state');const d=await r.json();\
                document.querySelector('.hud').innerHTML='<strong>flat2rig Bridge</strong> · '+d.agentState+' · '+d.expression;}}catch{{}}}},250);</script></body></html>"
            );
            HttpResponseSpec {
                status: 200,
                status_text: "OK",
                content_type: "text/html; charset=utf-8",
                body: html,
                changed: false,
            }
        }
        ("POST", "/api/expression") => {
            let Ok(req) = serde_json::from_str::<ExpressionReq>(body) else {
                return HttpResponseSpec {
                    status: 400,
                    status_text: "Bad Request",
                    content_type: "application/json",
                    body: r#"{"error":"Invalid expression JSON"}"#.to_string(),
                    changed: false,
                };
            };
            let expr = req.expression.trim();
            if expr.is_empty() {
                return HttpResponseSpec {
                    status: 400,
                    status_text: "Bad Request",
                    content_type: "application/json",
                    body: r#"{"error":"Expression must not be empty"}"#.to_string(),
                    changed: false,
                };
            }
            let Ok(mut guard) = snapshot.lock() else {
                return HttpResponseSpec {
                    status: 500,
                    status_text: "Internal Server Error",
                    content_type: "application/json",
                    body: r#"{"error":"State lock poisoned"}"#.to_string(),
                    changed: false,
                };
            };
            guard.expression = expr.to_string();
            guard.updated_at_ms = now_ms();
            let json = serde_json::to_string(&*guard).unwrap_or_else(|_| "{}".to_string());
            HttpResponseSpec {
                status: 200,
                status_text: "OK",
                content_type: "application/json",
                body: json,
                changed: true,
            }
        }
        ("POST", "/api/parameters") => {
            let Ok(map) = serde_json::from_str::<HashMap<String, f64>>(body) else {
                return HttpResponseSpec {
                    status: 400,
                    status_text: "Bad Request",
                    content_type: "application/json",
                    body: r#"{"error":"Invalid parameter map JSON"}"#.to_string(),
                    changed: false,
                };
            };
            let Ok(mut guard) = snapshot.lock() else {
                return HttpResponseSpec {
                    status: 500,
                    status_text: "Internal Server Error",
                    content_type: "application/json",
                    body: r#"{"error":"State lock poisoned"}"#.to_string(),
                    changed: false,
                };
            };
            for (k, v) in map {
                if let Some(clamped) = clamp_parameter(&k, v) {
                    guard.parameters.insert(k, clamped);
                }
            }
            guard.updated_at_ms = now_ms();
            let json = serde_json::to_string(&*guard).unwrap_or_else(|_| "{}".to_string());
            HttpResponseSpec {
                status: 200,
                status_text: "OK",
                content_type: "application/json",
                body: json,
                changed: true,
            }
        }
        ("POST", "/api/agent/state") => {
            let Ok(req) = serde_json::from_str::<AgentStateReq>(body) else {
                return HttpResponseSpec {
                    status: 400,
                    status_text: "Bad Request",
                    content_type: "application/json",
                    body: r#"{"error":"Invalid agent state JSON"}"#.to_string(),
                    changed: false,
                };
            };
            let Ok(mut guard) = snapshot.lock() else {
                return HttpResponseSpec {
                    status: 500,
                    status_text: "Internal Server Error",
                    content_type: "application/json",
                    body: r#"{"error":"State lock poisoned"}"#.to_string(),
                    changed: false,
                };
            };
            if let Err(err) = apply_agent_state(
                &mut guard,
                &req.state,
                req.expression.as_deref(),
                req.mouth_open,
            ) {
                return HttpResponseSpec {
                    status: 400,
                    status_text: "Bad Request",
                    content_type: "application/json",
                    body: serde_json::json!({ "error": err }).to_string(),
                    changed: false,
                };
            }
            let json = serde_json::to_string(&*guard).unwrap_or_else(|_| "{}".to_string());
            HttpResponseSpec {
                status: 200,
                status_text: "OK",
                content_type: "application/json",
                body: json,
                changed: true,
            }
        }
        _ => HttpResponseSpec {
            status: 404,
            status_text: "Not Found",
            content_type: "application/json",
            body: r#"{"error":"Not Found"}"#.to_string(),
            changed: false,
        },
    }
}

fn process_http_stream(
    mut stream: TcpStream,
    snapshot: &Arc<Mutex<BridgeSnapshot>>,
    on_update: Option<&BridgeUpdateCallback>,
) {
    // Accepted sockets inherit non-blocking mode from `listener` on Windows Winsock;
    // restore blocking mode so `set_read_timeout` works and partial TCP writes do not abort.
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_read_timeout(Some(Duration::from_millis(400)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(400)));
    let mut buf = Vec::with_capacity(2048);
    let mut chunk = [0u8; 1024];
    let mut header_end = None;

    loop {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                if buf.len() + n > MAX_HTTP_BODY_BYTES + 8192 {
                    return;
                }
                buf.extend_from_slice(&chunk[..n]);
                if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    header_end = Some(pos + 4);
                    break;
                }
            }
            Err(ref e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => return,
        }
    }

    let Some(hdr_end) = header_end else {
        return;
    };
    let (method, path, host, origin, content_len) = {
        let header_str = String::from_utf8_lossy(&buf[..hdr_end]);
        let mut lines = header_str.lines();
        let request_line = lines.next().unwrap_or("");
        let mut parts = request_line.split_whitespace();
        let method = parts.next().unwrap_or("").to_string();
        let path = parts.next().unwrap_or("/").to_string();

        let mut host: Option<String> = None;
        let mut origin: Option<String> = None;
        let mut content_len: usize = 0;

        for line in lines {
            if let Some((name, val)) = line.split_once(':') {
                let lower = name.trim().to_ascii_lowercase();
                let v = val.trim();
                if lower == "host" {
                    host = Some(v.to_string());
                } else if lower == "origin" {
                    origin = Some(v.to_string());
                } else if lower == "content-length" {
                    content_len = v.parse::<usize>().unwrap_or(0).min(MAX_HTTP_BODY_BYTES);
                }
            }
        }
        (method, path, host, origin, content_len)
    };

    while buf.len() < hdr_end + content_len {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => buf.extend_from_slice(&chunk[..n]),
            Err(ref e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        }
    }

    let body_end = (hdr_end + content_len).min(buf.len());
    let body_str = String::from_utf8_lossy(&buf[hdr_end..body_end]);

    let spec = handle_http_request(
        &method,
        &path,
        host.as_deref(),
        origin.as_deref(),
        &body_str,
        snapshot,
    );

    if spec.changed {
        if let Some(cb) = on_update {
            if let Ok(snap) = snapshot.lock() {
                cb(snap.clone());
            }
        }
    }

    let allow_origin = origin
        .as_deref()
        .filter(|o| is_allowed_origin(Some(o)))
        .unwrap_or("http://127.0.0.1");

    let response = format!(
        "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: {}\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type\r\nConnection: close\r\n\r\n{}",
        spec.status,
        spec.status_text,
        spec.content_type,
        spec.body.len(),
        allow_origin,
        spec.body
    );
    let _ = stream.write_all(response.as_bytes());
    let _ = stream.flush();
    let _ = stream.shutdown(std::net::Shutdown::Write);
}

pub type BridgeUpdateCallback = Arc<dyn Fn(BridgeSnapshot) + Send + Sync>;

pub struct BridgeServerHandles {
    pub http_port: u16,
    pub udp_port: u16,
    pub http_thread: JoinHandle<()>,
    pub udp_thread: Option<JoinHandle<()>>,
}

pub fn spawn_bridge_servers(
    snapshot: Arc<Mutex<BridgeSnapshot>>,
    stop_flag: Arc<AtomicBool>,
    http_port: u16,
    udp_port: u16,
    on_update: Option<BridgeUpdateCallback>,
) -> Result<BridgeServerHandles, String> {
    let listener = TcpListener::bind(("127.0.0.1", http_port))
        .map_err(|e| format!("HTTP 브리지 바인딩 실패 (127.0.0.1:{http_port}): {e}"))?;
    let actual_http_port = listener.local_addr().map_err(|e| e.to_string())?.port();
    listener
        .set_nonblocking(true)
        .map_err(|e| format!("HTTP 논블로킹 설정 실패: {e}"))?;

    let http_snap = Arc::clone(&snapshot);
    let http_stop = Arc::clone(&stop_flag);
    let http_cb = on_update.clone();
    let http_handle = thread::spawn(move || {
        while !http_stop.load(Ordering::Relaxed) {
            match listener.accept() {
                Ok((stream, _addr)) => {
                    process_http_stream(stream, &http_snap, http_cb.as_ref());
                }
                Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(20));
                }
                Err(_) => break,
            }
        }
    });

    let udp_socket = UdpSocket::bind(("127.0.0.1", udp_port)).ok();
    let (actual_udp_port, udp_handle) = if let Some(sock) = udp_socket {
        let bound_port = sock.local_addr().map(|a| a.port()).unwrap_or(udp_port);
        let _ = sock.set_nonblocking(true);
        let udp_snap = Arc::clone(&snapshot);
        let udp_stop = Arc::clone(&stop_flag);
        let udp_cb = on_update;
        let handle = thread::spawn(move || {
            let mut pkt = [0u8; 8192];
            while !udp_stop.load(Ordering::Relaxed) {
                match sock.recv_from(&mut pkt) {
                    Ok((len, _)) => {
                        if let Some(params) = parse_vts_udp_packet(&pkt[..len]) {
                            let updated = {
                                if let Ok(mut guard) = udp_snap.lock() {
                                    for (k, v) in params {
                                        guard.parameters.insert(k, v);
                                    }
                                    guard.iphone_packets = guard.iphone_packets.saturating_add(1);
                                    guard.updated_at_ms = now_ms();
                                    Some(guard.clone())
                                } else {
                                    None
                                }
                            };
                            if let (Some(cb), Some(snap)) = (&udp_cb, updated) {
                                cb(snap);
                            }
                        }
                    }
                    Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(16));
                    }
                    Err(_) => break,
                }
            }
        });
        (bound_port, Some(handle))
    } else {
        (udp_port, None)
    };

    Ok(BridgeServerHandles {
        http_port: actual_http_port,
        udp_port: actual_udp_port,
        http_thread: http_handle,
        udp_thread: udp_handle,
    })
}

fn build_status(runtime: &BridgeRuntime) -> BridgeStatus {
    let snap = runtime
        .snapshot
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();
    BridgeStatus {
        running: runtime.running,
        http_port: runtime.http_port,
        udp_port: runtime.udp_port,
        http_url: format!("http://127.0.0.1:{}", runtime.http_port),
        obs_url: format!("http://127.0.0.1:{}/obs", runtime.http_port),
        snapshot: snap,
    }
}

#[tauri::command]
pub fn start_local_bridge(
    app: AppHandle,
    manager: State<'_, BridgeManager>,
    http_port: Option<u16>,
    udp_port: Option<u16>,
) -> Result<BridgeStatus, String> {
    let mut rt = manager
        .0
        .lock()
        .map_err(|_| "Bridge lock poisoned".to_string())?;
    if rt.running {
        return Ok(build_status(&rt));
    }

    let req_http = http_port.unwrap_or(DEFAULT_BRIDGE_HTTP_PORT);
    let req_udp = udp_port.unwrap_or(DEFAULT_BRIDGE_UDP_PORT);
    let stop_flag = Arc::new(AtomicBool::new(false));
    let snapshot = Arc::clone(&rt.snapshot);
    let on_update: BridgeUpdateCallback = Arc::new(move |snap| {
        let _ = app.emit(BRIDGE_UPDATE_EVENT, snap);
    });
    let handles = spawn_bridge_servers(
        snapshot,
        Arc::clone(&stop_flag),
        req_http,
        req_udp,
        Some(on_update),
    )?;

    rt.running = true;
    rt.http_port = handles.http_port;
    rt.udp_port = handles.udp_port;
    rt.stop_flag = stop_flag;
    rt.http_thread = Some(handles.http_thread);
    rt.udp_thread = handles.udp_thread;

    Ok(build_status(&rt))
}

#[tauri::command]
pub fn stop_local_bridge(manager: State<'_, BridgeManager>) -> Result<BridgeStatus, String> {
    let mut rt = manager
        .0
        .lock()
        .map_err(|_| "Bridge lock poisoned".to_string())?;
    rt.stop_flag.store(true, Ordering::SeqCst);
    rt.running = false;
    if let Some(h) = rt.http_thread.take() {
        let _ = h.join();
    }
    if let Some(h) = rt.udp_thread.take() {
        let _ = h.join();
    }
    Ok(build_status(&rt))
}

#[tauri::command]
pub fn get_bridge_status(manager: State<'_, BridgeManager>) -> Result<BridgeStatus, String> {
    let rt = manager
        .0
        .lock()
        .map_err(|_| "Bridge lock poisoned".to_string())?;
    Ok(build_status(&rt))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loopback_host_and_origin_validation_blocks_external_hosts() {
        assert!(is_loopback_host(Some("127.0.0.1:17420")));
        assert!(is_loopback_host(Some("localhost:1420")));
        assert!(is_loopback_host(Some("[::1]:17420")));
        assert!(!is_loopback_host(Some("evil.example.com:17420")));
        assert!(!is_loopback_host(Some("192.168.1.50:17420")));

        assert!(is_allowed_origin(None));
        assert!(is_allowed_origin(Some("http://127.0.0.1:1420")));
        assert!(is_allowed_origin(Some("tauri://localhost")));
        assert!(!is_allowed_origin(Some("https://evil.example.com")));
    }

    #[test]
    fn http_handler_enforces_loopback_and_updates_state() {
        let snap = Arc::new(Mutex::new(BridgeSnapshot::default()));
        let denied = handle_http_request(
            "GET",
            "/api/state",
            Some("attacker.example"),
            None,
            "",
            &snap,
        );
        assert_eq!(denied.status, 403);

        let expr_res = handle_http_request(
            "POST",
            "/api/expression",
            Some("127.0.0.1:17420"),
            Some("http://127.0.0.1:1420"),
            r#"{"expression":"happy"}"#,
            &snap,
        );
        assert_eq!(expr_res.status, 200);
        assert!(expr_res.changed);
        assert_eq!(snap.lock().unwrap().expression, "happy");

        let agent_res = handle_http_request(
            "POST",
            "/api/agent/state",
            Some("127.0.0.1:17420"),
            None,
            r#"{"state":"speaking","mouthOpen":2.5}"#,
            &snap,
        );
        assert_eq!(agent_res.status, 200);
        assert_eq!(snap.lock().unwrap().agent_state, "speaking");
        assert_eq!(snap.lock().unwrap().parameters.get("mouth"), Some(&1.0));
    }

    #[test]
    fn parse_vts_udp_packet_decodes_and_clamps_blendshapes() {
        let payload = br#"{
            "Rotation": {"x": 12.5, "y": -45.0, "z": 5.0},
            "BlendShapes": [
                {"k": "JawOpen", "v": 0.72},
                {"k": "EyeBlinkLeft", "v": 0.9},
                {"k": "MouthSmileLeft", "v": 0.8},
                {"k": "MouthSmileRight", "v": 0.8}
            ]
        }"#;
        let parsed = parse_vts_udp_packet(payload).expect("valid VTS JSON");
        assert_eq!(parsed.get("angleY"), Some(&12.5));
        assert_eq!(parsed.get("angleX"), Some(&-30.0));
        assert_eq!(parsed.get("angleZ"), Some(&5.0));
        assert_eq!(parsed.get("mouth"), Some(&0.72));
        assert!((parsed["eyeR"] - 0.1).abs() < 1e-6);
        assert!((parsed["mouthForm"] - 0.8).abs() < 1e-6);
    }

    #[test]
    fn live_loopback_http_server_roundtrip_on_ephemeral_port() {
        let snap = Arc::new(Mutex::new(BridgeSnapshot::default()));
        let stop = Arc::new(AtomicBool::new(false));
        let handles = spawn_bridge_servers(Arc::clone(&snap), Arc::clone(&stop), 0, 0, None)
            .expect("ephemeral bridge start");

        let mut stream =
            TcpStream::connect(("127.0.0.1", handles.http_port)).expect("connect loopback");
        let body = r#"{"expression":"smile"}"#;
        let req = format!(
            "POST /api/expression HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            handles.http_port,
            body.len(),
            body
        );
        stream.write_all(req.as_bytes()).unwrap();
        stream.flush().unwrap();

        let mut resp = String::new();
        stream.read_to_string(&mut resp).unwrap();
        assert!(resp.starts_with("HTTP/1.1 200 OK"));
        assert!(resp.contains("\"expression\":\"smile\""));

        stop.store(true, Ordering::SeqCst);
        let _ = handles.http_thread.join();
        if let Some(u) = handles.udp_thread {
            let _ = u.join();
        }
    }
}
