//! The broadcast screen's camera window: the engine's own studio page, which tracks the face and
//! mirrors parameter values (not pictures) to the OBS page. The engine is left as it is; a script
//! in this window picks the camera, starts tracking and reports back through the document title.
//!
//! RULE: the raw camera picture is never shown, anywhere. A stream that shows the streamer's real
//! face by accident cannot be undone. The window is off screen, out of the taskbar, excluded from
//! screen capture, and its script paints neither the video nor any canvas. It is also the only
//! window that may open a camera at all ([`refuse_capture`]).

use crate::engine_host::EngineHost;
use serde::{Deserialize, Serialize};
use tauri::webview::{PermissionKind, PermissionResponse};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, Url, WebviewUrl, WebviewWindowBuilder};

pub const TRACKER_LABEL: &str = "tracker";
/// Event to the main window: the script's report, or `{"camera":"off"}` once the window is gone.
pub const TRACKER_EVENT: &str = "cast-tracker";
const REPORT_PREFIX: &str = "f2r:";
const SCRIPT: &str = include_str!("cast/tracker.js");
/// Draws at 30 fps.
const FRAME_CAP: &str = include_str!("cast/frame_cap.js");
/// The page lays itself out as a desktop studio in a small window.
const ZOOM: f64 = 0.3;
/// Tracking must not slow down behind a game or in the tray. Other arguments than the app's other
/// windows need their own browser profile ([`PROFILE`]); the first three are Tauri's defaults.
const BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CalculateNativeWinOcclusion \
    --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows";
const PROFILE: &str = "tracker-webview";
/// Far off every screen. The window still counts as shown, so the page keeps drawing frames.
const OFF_SCREEN: i32 = -20000;
/// For checks on a developer's PC: a generated test pattern instead of the real camera.
const FAKE_CAMERA_VAR: &str = "FLAT2RIG_FAKE_CAMERA";

fn browser_args() -> String {
    // A `.y4m` or `.mjpeg` path as the value plays that file as the camera (a looped still, for tracking).
    let Some(value) = std::env::var_os(FAKE_CAMERA_VAR) else {
        return BROWSER_ARGS.into();
    };
    let file = value.to_string_lossy();
    let is_video = file.ends_with(".y4m") || file.ends_with(".mjpeg");
    if is_video && !file.contains(char::is_whitespace) {
        format!("{BROWSER_ARGS} --use-fake-device-for-media-stream --use-file-for-fake-video-capture={file}")
    } else {
        format!("{BROWSER_ARGS} --use-fake-device-for-media-stream")
    }
}

/// Keeps the app's own preview of the OBS page at 30 fps; the script picks the frame itself.
pub fn preview_cap<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("preview-cap")
        .js_init_script_on_all_frames(concat!(
            include_str!("cast/preview_cap.js"),
            include_str!("cast/frame_cap.js")
        ))
        .build()
}

/// Every other window of the app is refused the camera and microphone.
pub fn refuse_capture<R: tauri::Runtime>(
    _: tauri::Webview<R>,
    kind: PermissionKind,
) -> PermissionResponse {
    match kind {
        PermissionKind::Camera | PermissionKind::Microphone => PermissionResponse::Deny,
        _ => PermissionResponse::Default,
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TrackerOptions {
    /// Device labels, not ids: ids differ between this app and the engine's page.
    pub camera: Option<String>,
    pub mic: Option<String>,
    pub lip_sync: bool,
    /// Also find the arms in the picture.
    pub arms: bool,
    pub character: Option<String>,
    /// Track and send at 30 fps, for one PC that also runs the game.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub limit_fps: bool,
}

fn init_script(origin: &str, options: &TrackerOptions) -> Result<String, String> {
    let mut config = serde_json::to_value(options).map_err(|e| e.to_string())?;
    config["origin"] = origin.into();
    let cap = if options.limit_fps {
        // Only the engine's own page, as `tracker.js` checks for itself.
        format!("if (window.top === window && location.origin === window.__F2R_TRACKER__.origin) (() => {{\n{FRAME_CAP}}})();\n")
    } else {
        String::new()
    };
    Ok(format!("window.__F2R_TRACKER__ = {config};\n{cap}{SCRIPT}"))
}

fn page_url(base: &str, character: Option<&str>) -> Result<Url, String> {
    let mut url = Url::parse(&format!("{base}/")).map_err(|e| e.to_string())?;
    if let Some(id) = character {
        url.query_pairs_mut().append_pair("char", id);
    }
    Ok(url)
}

#[tauri::command]
pub async fn open_tracker_window(app: AppHandle, options: TrackerOptions) -> Result<(), String> {
    let base = app
        .state::<EngineHost>()
        .ready_base_url()
        .ok_or("엔진이 실행 중이 아닙니다.")?;
    let url = page_url(&base, options.character.as_deref())?;
    let origin = url.origin().ascii_serialization();
    // Another camera or microphone needs a new page.
    if let Some(old) = app.get_webview_window(TRACKER_LABEL) {
        old.destroy().map_err(|e| e.to_string())?;
        // The label stays taken until the event loop has dropped the window.
        for _ in 0..100 {
            if app.get_webview_window(TRACKER_LABEL).is_none() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
    }
    let script = init_script(&origin, &options)?;
    let allowed = origin.clone();
    let stay = origin.clone();
    let events = app.clone();
    let profile = app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join(PROFILE);
    let window = WebviewWindowBuilder::new(&app, TRACKER_LABEL, WebviewUrl::External(url))
        .title("flat2rig 카메라")
        .inner_size(360.0, 270.0)
        .decorations(false)
        .shadow(false)
        .resizable(false)
        .focused(false)
        .skip_taskbar(true)
        .content_protected(true)
        .initialization_script(script)
        .data_directory(profile)
        .additional_browser_args(&browser_args())
        .on_navigation(move |to| to.origin().ascii_serialization() == stay)
        .on_permission_request(move |webview, kind| {
            let ours = webview
                .url()
                .is_ok_and(|u| u.origin().ascii_serialization() == allowed);
            match kind {
                PermissionKind::Camera | PermissionKind::Microphone if ours => {
                    PermissionResponse::Allow
                }
                _ => PermissionResponse::Default,
            }
        })
        .on_document_title_changed(move |_, title| {
            if let Some(report) = title.strip_prefix(REPORT_PREFIX) {
                let _ = events.emit_to("main", TRACKER_EVENT, report);
            }
        })
        .build()
        .map_err(|e| format!("카메라 창을 열 수 없습니다: {e}"))?;
    let _ = window.set_zoom(ZOOM);
    // Moved after it exists: a position off every screen is ignored while a window is being made.
    window
        .set_position(PhysicalPosition::new(OFF_SCREEN, OFF_SCREEN))
        .map_err(|e| format!("카메라 창을 감출 수 없습니다: {e}"))?;
    Ok(())
}

#[tauri::command]
pub fn close_tracker_window(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(TRACKER_LABEL) {
        window.destroy().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Tells the main window when the camera window goes, and takes it along when the app closes.
pub fn on_window_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    if !matches!(event, tauri::WindowEvent::Destroyed) {
        return;
    }
    if window.label() == TRACKER_LABEL {
        let _ = window
            .app_handle()
            .emit_to("main", TRACKER_EVENT, r#"{"camera":"off"}"#);
    } else if window.label() == "main" {
        if let Some(tracker) = window.app_handle().get_webview_window(TRACKER_LABEL) {
            let _ = tracker.destroy();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tracker_page_and_script() {
        let url = page_url("http://127.0.0.1:17431", Some("f2r-a b")).unwrap();
        assert_eq!(url.as_str(), "http://127.0.0.1:17431/?char=f2r-a+b");
        let options = TrackerOptions {
            camera: Some("usb \"video\"".into()),
            lip_sync: true,
            arms: true,
            ..Default::default()
        };
        let script = init_script("http://127.0.0.1:17431", &options).unwrap();
        let head = script.lines().next().unwrap();
        assert!(head.contains(r#""camera":"usb \"video\"""#));
        assert!(head.contains(r#""lipSync":true"#));
        assert!(head.contains(r#""arms":true"#));
        assert!(head.contains(r#""origin":"http://127.0.0.1:17431""#));
        // Off (the default): nothing about frames is added.
        assert!(!script.contains(FRAME_CAP) && !head.contains("limitFps"));
        let options = TrackerOptions {
            limit_fps: true,
            ..Default::default()
        };
        let script = init_script("http://127.0.0.1:17431", &options).unwrap();
        assert!(script.contains(FRAME_CAP));
    }
}
