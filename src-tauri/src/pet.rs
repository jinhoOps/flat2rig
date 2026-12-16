//! Tauri v2 native transparent click-through desktop pet window management.

use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::{AppHandle, LogicalSize, Manager, Size, State, WebviewUrl, WebviewWindowBuilder};

pub const PET_WINDOW_LABEL: &str = "pet";
pub const DEFAULT_PET_WIDTH: u32 = 420;
pub const DEFAULT_PET_HEIGHT: u32 = 540;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PetWindowState {
    pub open: bool,
    pub passthrough: bool,
    pub always_on_top: bool,
    pub width: u32,
    pub height: u32,
}

impl Default for PetWindowState {
    fn default() -> Self {
        Self {
            open: false,
            passthrough: false,
            always_on_top: true,
            width: DEFAULT_PET_WIDTH,
            height: DEFAULT_PET_HEIGHT,
        }
    }
}

#[derive(Default)]
pub struct PetState(pub Mutex<PetWindowState>);

pub fn clamp_pet_size(width: Option<u32>, height: Option<u32>) -> (u32, u32) {
    let w = width.unwrap_or(DEFAULT_PET_WIDTH).clamp(200, 1600);
    let h = height.unwrap_or(DEFAULT_PET_HEIGHT).clamp(240, 1800);
    (w, h)
}

/// The pet belongs to the editor: its settings and the unlock for click-through live there, so
/// closing the editor closes the pet too and the app can exit (which stops the engine).
pub fn close_with_main(window: &tauri::Window, event: &tauri::WindowEvent) {
    if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
        if let Some(pet) = window.app_handle().get_webview_window(PET_WINDOW_LABEL) {
            let _ = pet.destroy();
        }
    }
}

#[tauri::command]
pub async fn open_pet_window(
    app: AppHandle,
    state: State<'_, PetState>,
    width: Option<u32>,
    height: Option<u32>,
) -> Result<PetWindowState, String> {
    let (w, h) = clamp_pet_size(width, height);
    if let Some(existing) = app.get_webview_window(PET_WINDOW_LABEL) {
        let _ = existing.show();
        let _ = existing.set_focus();
        if width.is_some() || height.is_some() {
            let _ = existing.set_size(Size::Logical(LogicalSize::new(f64::from(w), f64::from(h))));
        }
    } else {
        WebviewWindowBuilder::new(
            &app,
            PET_WINDOW_LABEL,
            WebviewUrl::App("index.html?mode=pet".into()),
        )
        .title("flat2rig Pet")
        .inner_size(f64::from(w), f64::from(h))
        .transparent(true)
        .decorations(false)
        .always_on_top(true)
        .shadow(false)
        .skip_taskbar(true)
        .resizable(true)
        .build()
        .map_err(|e| format!("펫 창 생성 실패: {e}"))?;
    }

    let mut guard = state
        .0
        .lock()
        .map_err(|_| "Pet state lock poisoned".to_string())?;
    guard.open = true;
    guard.always_on_top = true;
    guard.width = w;
    guard.height = h;
    if let Some(win) = app.get_webview_window(PET_WINDOW_LABEL) {
        let _ = win.set_ignore_cursor_events(guard.passthrough);
    }
    Ok(guard.clone())
}

#[tauri::command]
pub fn close_pet_window(
    app: AppHandle,
    state: State<'_, PetState>,
) -> Result<PetWindowState, String> {
    if let Some(win) = app.get_webview_window(PET_WINDOW_LABEL) {
        win.close().map_err(|e| format!("펫 창 닫기 실패: {e}"))?;
    }
    let mut guard = state
        .0
        .lock()
        .map_err(|_| "Pet state lock poisoned".to_string())?;
    guard.open = false;
    guard.passthrough = false;
    Ok(guard.clone())
}

#[tauri::command]
pub fn set_pet_passthrough(
    app: AppHandle,
    state: State<'_, PetState>,
    ignore_cursor: bool,
) -> Result<PetWindowState, String> {
    if let Some(win) = app.get_webview_window(PET_WINDOW_LABEL) {
        win.set_ignore_cursor_events(ignore_cursor)
            .map_err(|e| format!("클릭 통과 설정 실패: {e}"))?;
    }
    let mut guard = state
        .0
        .lock()
        .map_err(|_| "Pet state lock poisoned".to_string())?;
    guard.open = app.get_webview_window(PET_WINDOW_LABEL).is_some();
    guard.passthrough = ignore_cursor;
    Ok(guard.clone())
}

#[tauri::command]
pub fn get_pet_window_state(
    app: AppHandle,
    state: State<'_, PetState>,
) -> Result<PetWindowState, String> {
    let mut guard = state
        .0
        .lock()
        .map_err(|_| "Pet state lock poisoned".to_string())?;
    guard.open = app.get_webview_window(PET_WINDOW_LABEL).is_some();
    if !guard.open {
        guard.passthrough = false;
    }
    Ok(guard.clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clamp_pet_size_applies_defaults_and_bounds() {
        assert_eq!(
            clamp_pet_size(None, None),
            (DEFAULT_PET_WIDTH, DEFAULT_PET_HEIGHT)
        );
        assert_eq!(clamp_pet_size(Some(50), Some(80)), (200, 240));
        assert_eq!(clamp_pet_size(Some(4000), Some(4000)), (1600, 1800));
        assert_eq!(clamp_pet_size(Some(600), Some(720)), (600, 720));
    }

    #[test]
    fn pet_window_state_defaults() {
        let st = PetWindowState::default();
        assert!(!st.open);
        assert!(!st.passthrough);
        assert!(st.always_on_top);
        assert_eq!((st.width, st.height), (420, 540));
    }
}
