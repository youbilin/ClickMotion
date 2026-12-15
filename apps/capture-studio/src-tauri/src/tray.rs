use crate::overlay::{close_selector_overlay, is_selector_open, open_selector_overlay};
use crate::AppState;
use std::path::Path;
use tauri::menu::{MenuBuilder, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut};

pub const TRAY_ID: &str = "clickcapture-tray";
pub const MENU_OPEN: &str = "open_capture";
pub const MENU_TOGGLE_REC: &str = "toggle_rec";
pub const MENU_QUIT: &str = "quit_app";

pub fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

pub fn trigger_toggle_recording_flow(app: &AppHandle) {
    let app_handle = app.clone();
    let _ = std::thread::Builder::new()
        .name("clickcapture-toggle-rec".to_string())
        .spawn(move || {
            let state = app_handle.state::<AppState>();
            if state.recording.is_recording() {
                let _ = state.recording.stop_recording(&app_handle);
                return;
            }
            if is_selector_open(&app_handle) {
                state.recording.set_selecting(false);
                close_selector_overlay(&app_handle, true);
                return;
            }
            state.recording.set_pending_options(crate::session::PendingCaptureOptions {
                system_audio: true,
                ..Default::default()
            });
            state.recording.set_selecting(true);
            if let Err(err) = open_selector_overlay(&app_handle, "window") {
                eprintln!("[ClickCapture] selector error: {err}");
                state.recording.set_selecting(false);
                show_main_window(&app_handle);
            }
        });
}

pub fn open_folder_in_explorer(path: &Path) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer.exe")
            .arg(path)
            .spawn()
            .map_err(|e| format!("Failed to open Explorer: {e}"))?;
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = path;
    }
    Ok(())
}

pub fn register_shortcut(app: &AppHandle, raw: &str) -> Result<(), String> {
    let parsed: Shortcut = raw
        .trim()
        .parse()
        .map_err(|e| format!("Invalid shortcut \"{raw}\": {e}"))?;
    app.global_shortcut()
        .register(parsed)
        .map_err(|e| format!("Failed to register shortcut \"{raw}\": {e}"))
}

pub fn setup_tray(app: &AppHandle) -> Result<(), String> {
    let open_item = MenuItemBuilder::with_id(MENU_OPEN, "打开 ClickCapture")
        .build(app)
        .map_err(|e| e.to_string())?;
    let toggle_item = MenuItemBuilder::with_id(MENU_TOGGLE_REC, "开始 / 停止录制")
        .build(app)
        .map_err(|e| e.to_string())?;
    let quit_item = MenuItemBuilder::with_id(MENU_QUIT, "退出")
        .build(app)
        .map_err(|e| e.to_string())?;

    let menu = MenuBuilder::new(app)
        .items(&[&open_item, &toggle_item, &quit_item])
        .build()
        .map_err(|e| e.to_string())?;

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .tooltip("ClickCapture")
        .on_menu_event(|app, event| match event.id().as_ref() {
            MENU_OPEN => show_main_window(app),
            MENU_TOGGLE_REC => trigger_toggle_recording_flow(app),
            MENU_QUIT => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app).map_err(|e| e.to_string())?;
    Ok(())
}
