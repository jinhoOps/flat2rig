//! Keeps flat2rig running in the tray while something is on air. The icon exists only while the
//! main window is hidden.

use crate::engine_host::EngineHost;
use serde::Deserialize;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};

const TRAY_ID: &str = "flat2rig";
/// Event to the main window: `face:<id>`, `stop`, `quit`, and `hidden`/`shown` around the tray
/// (a hidden window still counts as visible to its page, which would keep drawing).
pub const TRAY_EVENT: &str = "tray";

/// One entry of the 표정 menu.
#[derive(Deserialize)]
pub struct TrayFace {
    id: String,
    label: String,
}

fn build(app: &AppHandle, faces: &[TrayFace]) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "열기", true, None::<&str>)?;
    let items = faces
        .iter()
        .map(|f| MenuItem::with_id(app, format!("face:{}", f.id), &f.label, true, None::<&str>))
        .collect::<tauri::Result<Vec<_>>>()?;
    let submenu = Submenu::with_items(
        app,
        "표정",
        true,
        &items
            .iter()
            .map(|i| i as &dyn tauri::menu::IsMenuItem<_>)
            .collect::<Vec<_>>(),
    )?;
    let stop = MenuItem::with_id(app, "stop", "방송 끄기", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "종료", true, None::<&str>)?;
    let line = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(app, &[&open, &submenu, &stop, &line, &quit])?;
    let mut tray = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("flat2rig · 방송 중")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => show_main(app),
            id => {
                let _ = app.emit_to("main", TRAY_EVENT, id);
            }
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

/// Brings the window back, from the tray or from behind other windows.
pub fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
    let _ = app.remove_tray_by_id(TRAY_ID);
    let _ = app.emit_to("main", TRAY_EVENT, "shown");
}

/// Something is on air while the engine answers.
#[tauri::command]
pub fn app_is_live(app: AppHandle) -> bool {
    app.state::<EngineHost>().ready_base_url().is_some()
}

#[tauri::command]
pub fn hide_to_tray(app: AppHandle, faces: Vec<TrayFace>) -> Result<(), String> {
    let _ = app.remove_tray_by_id(TRAY_ID);
    // Without the icon there would be no way back, so hide only once it exists.
    build(&app, &faces).map_err(|e| format!("트레이 아이콘을 만들 수 없습니다: {e}"))?;
    if let Some(window) = app.get_webview_window("main") {
        window.hide().map_err(|e| e.to_string())?;
    }
    let _ = app.emit_to("main", TRAY_EVENT, "hidden");
    Ok(())
}

#[tauri::command]
pub fn show_main_window(app: AppHandle) {
    show_main(&app);
}
