use crate::capture::{get_virtual_screen_rect, list_capture_targets, set_window_exclude_from_capture};
use crate::AppState;
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, WebviewUrl, WebviewWindowBuilder};

pub const TELEPROMPTER_WINDOW_LABEL: &str = "teleprompter";
const TELEPROMPTER_LOGICAL_WIDTH: f64 = 620.0;
const TELEPROMPTER_LOGICAL_HEIGHT: f64 = 210.0;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ShotGuidePayload {
    pub project_title: String,
    pub shot_index: usize,
    pub shot_total: usize,
    pub shot_id: String,
    pub title: String,
    pub app_hint: String,
    pub steps: Vec<String>,
    pub expected_end_state: String,
    pub teleprompter: String,
}

#[derive(Default)]
pub struct TeleprompterController {
    state: Mutex<ShotGuidePayload>,
}

impl TeleprompterController {
    pub fn snapshot(&self) -> ShotGuidePayload {
        self.state.lock().map(|g| g.clone()).unwrap_or_default()
    }

    pub fn set(&self, next: ShotGuidePayload) {
        if let Ok(mut g) = self.state.lock() {
            *g = next;
        }
    }
}

fn apply_exclude_from_capture(window: &tauri::WebviewWindow) {
    #[cfg(target_os = "windows")]
    {
        if let Ok(hwnd) = window.hwnd() {
            let _ = set_window_exclude_from_capture(hwnd.0 as isize);
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = window;
    }
}

pub fn show_teleprompter(
    app: &AppHandle,
    custom: Option<ShotGuidePayload>,
) -> Result<ShotGuidePayload, String> {
    let payload = if let Some(p) = custom {
        app.state::<AppState>().teleprompter.set(p.clone());
        p
    } else {
        app.state::<AppState>().teleprompter.snapshot()
    };

    if let Some(existing) = app.get_webview_window(TELEPROMPTER_WINDOW_LABEL) {
        apply_exclude_from_capture(&existing);
        let _ = existing.show();
        let _ = existing.emit("clickcapture://teleprompter-update", &payload);
        return Ok(payload);
    }

    let window = WebviewWindowBuilder::new(
        app,
        TELEPROMPTER_WINDOW_LABEL,
        WebviewUrl::App("overlay/teleprompter.html".into()),
    )
    .title("ClickCapture Shot Guide")
    .transparent(true)
    .decorations(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .shadow(false)
    .resizable(true)
    .inner_size(TELEPROMPTER_LOGICAL_WIDTH, TELEPROMPTER_LOGICAL_HEIGHT)
    .visible(false)
    .build()
    .map_err(|e| format!("Failed to create teleprompter window: {e}"))?;

    let scale = window.scale_factor().unwrap_or(1.0);
    let win_w = (TELEPROMPTER_LOGICAL_WIDTH * scale).round() as i32;
    let top_margin = (16.0 * scale).round() as i32;
    let targets = list_capture_targets();
    let anchor = targets
        .monitors
        .iter()
        .find(|m| m.is_primary)
        .map(|m| (m.x, m.y, m.width))
        .unwrap_or_else(|| {
            let vs = get_virtual_screen_rect();
            (vs.x, vs.y, vs.width)
        });
    let x = anchor.0 + ((anchor.2 - win_w) / 2).max(0);
    let y = anchor.1 + top_margin;
    let _ = window.set_position(PhysicalPosition::new(x, y));

    apply_exclude_from_capture(&window);
    let _ = window.show();
    Ok(payload)
}

pub fn close_teleprompter_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(TELEPROMPTER_WINDOW_LABEL) {
        let _ = window.close();
    }
}
