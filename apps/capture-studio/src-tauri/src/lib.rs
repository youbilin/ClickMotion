pub mod asset_server;
pub mod audio_capture;
pub mod capture;
pub mod cvcap_recorder;
pub mod export;
pub mod input_hook;
pub mod overlay;
pub mod session;
pub mod shotlist;
pub mod teleprompter;
pub mod tray;
pub mod uia;
pub mod wgc_capture;
pub mod workspace;

use asset_server::AssetServer;
use capture::list_capture_targets;
use cvcap::{cluster_events_to_zooms, CvcapReader, EditRecipe};
use export::{export_cvcap_to_gif, export_cvcap_to_mp4, Mp4ExportOptions};
use overlay::{close_selector_overlay, open_selector_overlay};
use serde_json::{json, Value};
use session::{CaptureTarget, PendingCaptureOptions, RecordingController};
use shotlist::{
    approve_shot_recording, copy_dir_recursive, load_shotlist_file, parse_shotlist_from_args,
};
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};
use tauri_plugin_global_shortcut::{Shortcut, ShortcutState};
use teleprompter::{close_teleprompter_window, show_teleprompter, ShotGuidePayload, TeleprompterController};
use tray::{open_folder_in_explorer, register_shortcut, setup_tray, show_main_window, trigger_toggle_recording_flow};
use workspace::WorkspaceStore;

pub struct AppState {
    pub workspace: Mutex<WorkspaceStore>,
    pub recording: RecordingController,
    pub teleprompter: TeleprompterController,
    pub assets: AssetServer,
    pub startup_shotlist: Mutex<Option<PathBuf>>,
}

#[tauri::command]
fn capture_ping(state: State<'_, AppState>) -> Value {
    let config = state.workspace.lock().map(|w| w.config()).ok();
    let initial_shotlist = state
        .startup_shotlist
        .lock()
        .ok()
        .and_then(|g| g.clone())
        .map(|p| p.to_string_lossy().to_string());
    json!({
        "ok": true,
        "app": "ClickCapture",
        "version": "2.0.0",
        "config": config,
        "initialShotlist": initial_shotlist,
    })
}

#[tauri::command]
fn capture_get_config(state: State<'_, AppState>) -> Value {
    match state.workspace.lock() {
        Ok(ws) => json!({ "ok": true, "config": ws.config() }),
        Err(e) => json!({ "ok": false, "message": e.to_string() }),
    }
}

#[tauri::command]
fn capture_set_config(
    state: State<'_, AppState>,
    workspace_dir: Option<String>,
    record_shortcut: Option<String>,
    lang: Option<String>,
) -> Value {
    match state.workspace.lock() {
        Ok(mut ws) => match ws.update_config(workspace_dir, record_shortcut, lang) {
            Ok(cfg) => json!({ "ok": true, "config": cfg }),
            Err(e) => json!({ "ok": false, "message": e }),
        },
        Err(e) => json!({ "ok": false, "message": e.to_string() }),
    }
}

#[tauri::command]
fn capture_pick_workspace_dir(state: State<'_, AppState>) -> Value {
    let Some(folder) = rfd::FileDialog::new().pick_folder() else {
        return json!({ "ok": false, "cancelled": true });
    };
    let dir_str = folder.to_string_lossy().to_string();
    match state.workspace.lock() {
        Ok(mut ws) => match ws.update_config(Some(dir_str), None, None) {
            Ok(cfg) => json!({ "ok": true, "config": cfg }),
            Err(e) => json!({ "ok": false, "message": e }),
        },
        Err(e) => json!({ "ok": false, "message": e.to_string() }),
    }
}

#[tauri::command]
fn capture_open_workspace_folder(state: State<'_, AppState>) -> Value {
    let dir = state
        .workspace
        .lock()
        .map(|ws| ws.workspace_path())
        .unwrap_or_else(|_| PathBuf::from("."));
    match open_folder_in_explorer(&dir) {
        Ok(()) => json!({ "ok": true }),
        Err(e) => json!({ "ok": false, "message": e }),
    }
}

#[tauri::command]
fn capture_list_targets() -> Value {
    json!({ "ok": true, "targets": list_capture_targets() })
}

#[tauri::command]
fn capture_open_selector(
    app: AppHandle,
    state: State<'_, AppState>,
    mode: Option<String>,
    mic: Option<bool>,
    system_audio: Option<bool>,
    shot_id: Option<String>,
) -> Value {
    state.recording.set_pending_options(PendingCaptureOptions {
        mic: mic.unwrap_or(false),
        system_audio: system_audio.unwrap_or(true),
        shot_id,
        output_dir: None,
    });
    state.recording.set_selecting(true);
    match open_selector_overlay(&app, mode.as_deref().unwrap_or("window")) {
        Ok(()) => json!({ "ok": true }),
        Err(e) => {
            state.recording.set_selecting(false);
            json!({ "ok": false, "message": e })
        }
    }
}

#[tauri::command]
fn capture_cancel_selector(app: AppHandle, state: State<'_, AppState>) -> Value {
    state.recording.set_selecting(false);
    close_selector_overlay(&app, true);
    json!({ "ok": true })
}

#[tauri::command]
fn capture_confirm_target(
    app: AppHandle,
    state: State<'_, AppState>,
    target: CaptureTarget,
    mic: Option<bool>,
    system_audio: Option<bool>,
) -> Value {
    close_selector_overlay(&app, false);
    let pending = state.recording.pending_options_snapshot();
    let mut opts = PendingCaptureOptions {
        mic: mic.unwrap_or(pending.mic),
        system_audio: system_audio.unwrap_or(pending.system_audio),
        shot_id: pending.shot_id,
        output_dir: pending.output_dir,
    };
    if opts.shot_id.is_none() {
        let snap = state.teleprompter.snapshot();
        if !snap.shot_id.is_empty() {
            opts.shot_id = Some(snap.shot_id);
        }
    }
    match state.recording.start_recording(&app, target, Some(opts)) {
        Ok(s) => json!({ "ok": true, "snapshot": s }),
        Err(e) => {
            show_main_window(&app);
            json!({ "ok": false, "message": e })
        }
    }
}

#[tauri::command]
fn capture_start(
    app: AppHandle,
    state: State<'_, AppState>,
    target: CaptureTarget,
    mic: Option<bool>,
    system_audio: Option<bool>,
    shot_id: Option<String>,
) -> Value {
    let opts = PendingCaptureOptions {
        mic: mic.unwrap_or(false),
        system_audio: system_audio.unwrap_or(true),
        shot_id,
        output_dir: None,
    };
    match state.recording.start_recording(&app, target, Some(opts)) {
        Ok(s) => json!({ "ok": true, "snapshot": s }),
        Err(e) => json!({ "ok": false, "message": e }),
    }
}

#[tauri::command]
fn capture_pause(app: AppHandle, state: State<'_, AppState>) -> Value {
    match state.recording.pause(&app) {
        Ok(s) => json!({ "ok": true, "snapshot": s }),
        Err(e) => json!({ "ok": false, "message": e }),
    }
}

#[tauri::command]
fn capture_resume(app: AppHandle, state: State<'_, AppState>) -> Value {
    match state.recording.resume(&app) {
        Ok(s) => json!({ "ok": true, "snapshot": s }),
        Err(e) => json!({ "ok": false, "message": e }),
    }
}

#[tauri::command]
fn capture_retake(app: AppHandle, state: State<'_, AppState>) -> Value {
    match state.recording.retake(&app) {
        Ok(s) => json!({ "ok": true, "snapshot": s }),
        Err(e) => json!({ "ok": false, "message": e }),
    }
}

#[tauri::command]
fn capture_stop(app: AppHandle, state: State<'_, AppState>) -> Value {
    match state.recording.stop_recording(&app) {
        Ok(Some(fin)) => {
            let base_url = state
                .assets
                .register_package(&fin.package_id, fin.package_dir.clone());
            json!({
                "ok": true,
                "packageId": fin.package_id,
                "packageDir": fin.package_dir.to_string_lossy(),
                "baseUrl": base_url,
                "shotId": fin.shot_id,
                "durationMs": fin.duration_ms,
                "width": fin.width,
                "height": fin.height,
            })
        }
        Ok(None) => json!({ "ok": true, "empty": true }),
        Err(e) => json!({ "ok": false, "message": e }),
    }
}

#[tauri::command]
fn capture_get_status(state: State<'_, AppState>) -> Value {
    json!({ "ok": true, "snapshot": state.recording.snapshot() })
}

#[tauri::command]
fn capture_start_hud_drag(window: WebviewWindow) -> Value {
    match window.start_dragging() {
        Ok(()) => json!({ "ok": true }),
        Err(e) => json!({ "ok": false, "message": e.to_string() }),
    }
}

#[tauri::command]
fn capture_start_teleprompter_drag(window: WebviewWindow) -> Value {
    match window.start_dragging() {
        Ok(()) => json!({ "ok": true }),
        Err(e) => json!({ "ok": false, "message": e.to_string() }),
    }
}

#[tauri::command]
fn capture_teleprompter_show(app: AppHandle, payload: Option<ShotGuidePayload>) -> Value {
    match show_teleprompter(&app, payload) {
        Ok(p) => json!({ "ok": true, "payload": p }),
        Err(e) => json!({ "ok": false, "message": e }),
    }
}

#[tauri::command]
fn capture_teleprompter_hide(app: AppHandle) -> Value {
    close_teleprompter_window(&app);
    json!({ "ok": true })
}

#[tauri::command]
fn capture_teleprompter_state(state: State<'_, AppState>) -> Value {
    json!({ "ok": true, "payload": state.teleprompter.snapshot() })
}

#[tauri::command]
fn capture_load_shotlist(path: String) -> Value {
    match load_shotlist_file(&PathBuf::from(path)) {
        Ok(loaded) => json!({ "ok": true, "loaded": loaded }),
        Err(e) => json!({ "ok": false, "message": e }),
    }
}

#[tauri::command]
fn capture_pick_shotlist_file() -> Value {
    let Some(file) = rfd::FileDialog::new()
        .add_filter("Shotlist JSON", &["json"])
        .pick_file()
    else {
        return json!({ "ok": false, "cancelled": true });
    };
    match load_shotlist_file(&file) {
        Ok(loaded) => json!({ "ok": true, "loaded": loaded }),
        Err(e) => json!({ "ok": false, "message": e }),
    }
}

#[tauri::command]
fn capture_pick_cvcap_dir(state: State<'_, AppState>) -> Value {
    let Some(folder) = rfd::FileDialog::new().pick_folder() else {
        return json!({ "ok": false, "cancelled": true });
    };
    open_package_json(&state, &folder)
}

fn open_package_json(state: &State<'_, AppState>, dir: &PathBuf) -> Value {
    match CvcapReader::open(dir, 16) {
        Ok(reader) => {
            let pkg_id = reader.manifest.id.clone();
            let base_url = state.assets.register_package(&pkg_id, dir.clone());
            json!({
                "ok": true,
                "packageId": pkg_id,
                "packageDir": dir.to_string_lossy(),
                "baseUrl": base_url,
                "manifest": reader.manifest,
            })
        }
        Err(e) => json!({ "ok": false, "message": e }),
    }
}

#[tauri::command]
fn capture_approve_shot(
    shotlist_path: String,
    shot_id: String,
    package_dir: String,
) -> Value {
    match approve_shot_recording(
        &PathBuf::from(shotlist_path),
        &shot_id,
        &PathBuf::from(package_dir),
    ) {
        Ok(updated) => json!({ "ok": true, "loaded": updated }),
        Err(e) => json!({ "ok": false, "message": e }),
    }
}

#[tauri::command]
fn capture_reject_shot(package_dir: String) -> Value {
    let p = PathBuf::from(package_dir);
    if p.exists() && p.extension().and_then(|e| e.to_str()) == Some("cvcap") {
        let _ = std::fs::remove_dir_all(&p);
    }
    json!({ "ok": true })
}

#[tauri::command]
fn capture_list_recent(state: State<'_, AppState>) -> Value {
    match state.workspace.lock() {
        Ok(ws) => json!({ "ok": true, "items": ws.list_recent_packages() }),
        Err(e) => json!({ "ok": false, "message": e.to_string() }),
    }
}

#[tauri::command]
fn capture_open_package(state: State<'_, AppState>, package_dir: String) -> Value {
    open_package_json(&state, &PathBuf::from(package_dir))
}

#[tauri::command]
fn capture_save_edit(package_dir: String, edit: EditRecipe) -> Value {
    let dir = PathBuf::from(package_dir);
    match CvcapReader::open(&dir, 4).and_then(|r| r.save_edit_recipe(&edit)) {
        Ok(()) => json!({ "ok": true }),
        Err(e) => json!({ "ok": false, "message": e }),
    }
}

#[tauri::command]
fn capture_recluster_zooms(package_dir: String) -> Value {
    let dir = PathBuf::from(package_dir);
    match CvcapReader::open(&dir, 4) {
        Ok(r) => {
            let zooms = cluster_events_to_zooms(r.events(), r.manifest.video.duration_ms);
            json!({ "ok": true, "zooms": zooms })
        }
        Err(e) => json!({ "ok": false, "message": e }),
    }
}

#[tauri::command]
fn capture_export_mp4(
    package_dir: String,
    resolution: String,
    fps: u32,
) -> Value {
    let dir = PathBuf::from(&package_dir);
    let default_name = dir
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("capture");
    let Some(save_path) = rfd::FileDialog::new()
        .set_file_name(format!("{default_name}.mp4"))
        .add_filter("MP4 Video", &["mp4"])
        .save_file()
    else {
        return json!({ "ok": false, "cancelled": true });
    };
    match export_cvcap_to_mp4(&dir, &save_path, &Mp4ExportOptions { resolution, fps }) {
        Ok(out) => json!({ "ok": true, "path": out.to_string_lossy() }),
        Err(e) => json!({ "ok": false, "message": e }),
    }
}

#[tauri::command]
fn capture_export_gif(package_dir: String) -> Value {
    let dir = PathBuf::from(&package_dir);
    let default_name = dir
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("capture");
    let Some(save_path) = rfd::FileDialog::new()
        .set_file_name(format!("{default_name}.gif"))
        .add_filter("Animated GIF", &["gif"])
        .save_file()
    else {
        return json!({ "ok": false, "cancelled": true });
    };
    match export_cvcap_to_gif(&dir, &save_path) {
        Ok(out) => json!({ "ok": true, "path": out.to_string_lossy() }),
        Err(e) => json!({ "ok": false, "message": e }),
    }
}

#[tauri::command]
fn capture_handoff_cvcap(package_dir: String) -> Value {
    let dir = PathBuf::from(&package_dir);
    let name = dir
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("capture.cvcap");
    let Some(dest_parent) = rfd::FileDialog::new().pick_folder() else {
        return json!({ "ok": false, "cancelled": true });
    };
    let dest = dest_parent.join(name);
    if dest != dir {
        if dest.exists() {
            let _ = std::fs::remove_dir_all(&dest);
        }
        if let Err(e) = copy_dir_recursive(&dir, &dest) {
            return json!({ "ok": false, "message": e });
        }
    }
    json!({ "ok": true, "path": dest.to_string_lossy() })
}

#[tauri::command]
fn capture_reveal_path(path: String) -> Value {
    let p = PathBuf::from(path);
    let target = if p.is_file() {
        p.parent().unwrap_or(&p).to_path_buf()
    } else {
        p
    };
    match open_folder_in_explorer(&target) {
        Ok(()) => json!({ "ok": true }),
        Err(e) => json!({ "ok": false, "message": e }),
    }
}

#[tauri::command]
fn capture_quit_app(app: AppHandle) {
    app.exit(0);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let store = WorkspaceStore::load();
    let initial_shortcut = store.config().record_shortcut;
    let assets = AssetServer::start().expect("Failed to start local cvcap asset server");
    let startup_args: Vec<String> = std::env::args().collect();
    let startup_shotlist = parse_shotlist_from_args(startup_args.iter().map(String::as_str));

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            show_main_window(app);
            if let Some(list_path) = parse_shotlist_from_args(argv.iter().map(String::as_str)) {
                let _ = app.emit(
                    "clickcapture://shotlist-deeplink",
                    json!({ "path": list_path.to_string_lossy() }),
                );
            }
        }))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if event.state() != ShortcutState::Pressed {
                        return;
                    }
                    let state = app.state::<AppState>();
                    let rec_str = state
                        .workspace
                        .lock()
                        .map(|ws| ws.config().record_shortcut)
                        .unwrap_or_else(|_| "Alt+Shift+R".to_string());
                    if rec_str
                        .trim()
                        .parse::<Shortcut>()
                        .map(|s| s == *shortcut)
                        .unwrap_or(true)
                    {
                        trigger_toggle_recording_flow(app);
                    }
                })
                .build(),
        )
        .manage(AppState {
            workspace: Mutex::new(store),
            recording: RecordingController::default(),
            teleprompter: TeleprompterController::default(),
            assets,
            startup_shotlist: Mutex::new(startup_shotlist),
        })
        .setup(move |app| {
            let handle = app.handle();
            setup_tray(handle)?;
            let _ = register_shortcut(handle, &initial_shortcut);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            capture_ping,
            capture_get_config,
            capture_set_config,
            capture_pick_workspace_dir,
            capture_open_workspace_folder,
            capture_list_targets,
            capture_open_selector,
            capture_cancel_selector,
            capture_confirm_target,
            capture_start,
            capture_pause,
            capture_resume,
            capture_retake,
            capture_stop,
            capture_get_status,
            capture_start_hud_drag,
            capture_start_teleprompter_drag,
            capture_teleprompter_show,
            capture_teleprompter_hide,
            capture_teleprompter_state,
            capture_load_shotlist,
            capture_pick_shotlist_file,
            capture_pick_cvcap_dir,
            capture_approve_shot,
            capture_reject_shot,
            capture_list_recent,
            capture_open_package,
            capture_save_edit,
            capture_recluster_zooms,
            capture_export_mp4,
            capture_export_gif,
            capture_handoff_cvcap,
            capture_reveal_path,
            capture_quit_app,
        ])
        .run(tauri::generate_context!())
        .expect("error while running ClickCapture");
}
