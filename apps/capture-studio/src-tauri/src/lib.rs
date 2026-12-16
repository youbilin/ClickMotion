mod asr;
pub use clickcapture_assets as asset_server;
pub mod audio_capture;
mod camera_capture;
mod audio_stretch;
pub mod capture;
pub mod capture_capabilities;
pub mod cvcap_recorder;
#[cfg(windows)]
mod dxgi_capture;
pub mod export;
mod gpu;
mod model_store;
mod portrait;
pub mod input_hook;
pub mod overlay;
pub mod protocol;
mod recording_clock;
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
    revert_shot_recording,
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
fn capture_list_targets(state: State<'_, AppState>) -> Value {
    let pending = state.recording.pending_options_snapshot();
    json!({ "ok": true, "targets": list_capture_targets(),
        "mic": pending.mic, "systemAudio": pending.system_audio, "camera": pending.camera })
}

#[tauri::command]
fn capture_open_selector(
    app: AppHandle,
    state: State<'_, AppState>,
    mode: Option<String>,
    mic: Option<bool>,
    system_audio: Option<bool>,
    camera: Option<bool>,
    resolution: Option<capture::CaptureResolution>,
    shot_id: Option<String>,
) -> Value {
    state.recording.set_pending_options(PendingCaptureOptions {
        camera: camera.unwrap_or(false),
        mic: mic.unwrap_or(false),
        system_audio: system_audio.unwrap_or(true),
        resolution: resolution.unwrap_or_default(),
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
    camera: Option<bool>,
) -> Value {
    close_selector_overlay(&app, false);
    let pending = state.recording.pending_options_snapshot();
    let mut opts = PendingCaptureOptions {
        camera: camera.unwrap_or(pending.camera),
        mic: mic.unwrap_or(pending.mic),
        system_audio: system_audio.unwrap_or(pending.system_audio),
        resolution: pending.resolution,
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
    camera: Option<bool>,
    resolution: Option<capture::CaptureResolution>,
    shot_id: Option<String>,
) -> Value {
    let opts = PendingCaptureOptions {
        camera: camera.unwrap_or(false),
        mic: mic.unwrap_or(false),
        system_audio: system_audio.unwrap_or(true),
        resolution: resolution.unwrap_or_default(),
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
async fn capture_retake(app: AppHandle) -> Value {
    let result = tauri::async_runtime::spawn_blocking(move || app.state::<AppState>().recording.retake(&app)).await;
    match result.unwrap_or_else(|e| Err(e.to_string())) {
        Ok(s) => json!({ "ok": true, "snapshot": s }),
        Err(e) => json!({ "ok": false, "message": e }),
    }
}

#[tauri::command]
async fn capture_stop(app: AppHandle, state: State<'_, AppState>) -> Result<Value, String> {
    let result = tauri::async_runtime::spawn_blocking(move || app.state::<AppState>().recording.stop_recording(&app)).await;
    Ok(match result.unwrap_or_else(|e| Err(e.to_string())) {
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
                "cameraFailed": fin.camera_failed,
            })
        }
        Ok(None) => json!({ "ok": true, "empty": true }),
        Err(e) => json!({ "ok": false, "message": e }),
    })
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
fn capture_revert_shot(shotlist_path: String, shot_id: String) -> Value {
    match revert_shot_recording(&PathBuf::from(shotlist_path), &shot_id) {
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

#[tauri::command]
fn capture_register_protocol() -> Value {
    let exe = match std::env::current_exe() {
        Ok(p) => p,
        Err(e) => return json!({ "ok": false, "message": format!("current_exe failed: {e}") }),
    };
    match protocol::register_cvcap_protocol(&exe) {
        Ok(()) => json!({ "ok": true, "exe": exe.to_string_lossy() }),
        Err(e) => json!({ "ok": false, "message": e }),
    }
}

fn make_smoke_rgba_frame(w: u32, h: u32, highlight: bool) -> Vec<u8> {
    let mut out = vec![0u8; (w * h * 4) as usize];
    let (bx0, bx1, by0, by1) = (w * 2 / 5, w * 3 / 5, h * 2 / 5, h * 3 / 5);
    for y in 0..h {
        let row = (y * w) as usize;
        for x in 0..w {
            let i = (row + x as usize) * 4;
            if x >= bx0 && x <= bx1 && y >= by0 && y <= by1 {
                out[i] = if highlight { 234 } else { 217 };
                out[i + 1] = if highlight { 88 } else { 119 };
                out[i + 2] = 87;
            } else {
                out[i] = 18;
                out[i + 1] = 22;
                out[i + 2] = 30;
            }
            out[i + 3] = 255;
        }
    }
    out
}

fn run_smoke_test(skip_registry: bool) -> Result<Value, String> {
    use cvcap::{
        CursorSample, CvcapWriter, CvcapWriterConfig, EventRecord, EventTarget, NormRect,
        ShotItem, Shotlist, TileEncoding, DEFAULT_KEYFRAME_INTERVAL_MS, DEFAULT_TILE_SIZE,
        SHOTLIST_SCHEMA,
    };
    use std::io::{Read, Write};
    use std::net::TcpStream;
    use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

    let targets = list_capture_targets();
    if targets.monitors.is_empty() {
        return Err("No displays found via list_capture_targets().".to_string());
    }
    let m0 = &targets.monitors[0];
    let display_target = CaptureTarget::Display {
        id: m0.id.clone(),
        name: m0.name.clone(),
        rect: capture::PhysicalRect {
            x: m0.x,
            y: m0.y,
            width: m0.width,
            height: m0.height,
        },
    };

    let (w, h) = (1280u32, 720u32);
    let wgc_supported = wgc_capture::is_wgc_supported();
    let mut wgc_captured = false;
    let mut frame0 = None;
    if wgc_supported {
        if let Ok(sess) = wgc_capture::WgcSession::start(&display_target) {
            let deadline = Instant::now() + Duration::from_millis(1200);
            while Instant::now() < deadline {
                if let Some(rgba) = sess.latest_rgba_scaled(w, h) {
                    if rgba.len() == (w * h * 4) as usize {
                        frame0 = Some(rgba);
                        wgc_captured = true;
                        break;
                    }
                }
                std::thread::sleep(Duration::from_millis(20));
            }
        }
    }

    let f0 = frame0.unwrap_or_else(|| make_smoke_rgba_frame(w, h, false));
    let mut f1 = f0.clone();
    let patch = make_smoke_rgba_frame(w, h, true);
    let patch_start = ((h / 3) * w * 4) as usize;
    let patch_end = (((h * 2) / 3) * w * 4) as usize;
    f1[patch_start..patch_end].copy_from_slice(&patch[patch_start..patch_end]);

    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_nanos();
    let tmp_root = std::env::temp_dir().join(format!("clickcapture-smoke-{nanos}"));
    std::fs::create_dir_all(&tmp_root).map_err(|e| e.to_string())?;

    let result = (|| -> Result<Value, String> {
        let raw_pkg = tmp_root.join("shot_smoke.cvcap");
        let mut writer = CvcapWriter::create(
            &raw_pkg,
            CvcapWriterConfig {
                id: "shot_smoke".to_string(),
                shot_id: Some("shot_smoke_1".to_string()),
                created_at: 1_700_000_000_000,
                mode: "display".to_string(),
                app_name: "ClickCaptureSmoke".to_string(),
                window_title: m0.name.clone(),
                os: std::env::consts::OS.to_string(),
                width: w,
                height: h,
                dpi_scale: m0.scale_factor,
                nominal_fps: 30,
                encoding: TileEncoding::Qoi,
                tile_size: DEFAULT_TILE_SIZE,
                keyframe_interval_ms: DEFAULT_KEYFRAME_INTERVAL_MS,
            },
        )?;
        writer.write_frame_rgba(0, &f0)?;
        writer.write_frame_rgba(200, &f0)?; // exercises zero-byte skip
        writer.write_frame_rgba(450, &f1)?;
        writer.push_cursor(CursorSample {
            t: 0,
            nx: 0.25,
            ny: 0.25,
            visible: true,
            shape: "arrow".to_string(),
            down: false,
        });
        writer.push_cursor(CursorSample {
            t: 450,
            nx: 0.5,
            ny: 0.5,
            visible: true,
            shape: "hand".to_string(),
            down: true,
        });
        writer.push_event(EventRecord {
            t: 450,
            kind: "click".to_string(),
            nx: 0.5,
            ny: 0.5,
            keys: None,
            delta_y: None,
            target: Some(EventTarget {
                name: "Export".to_string(),
                control_type: "Button".to_string(),
                bbox: Some(NormRect {
                    x: 0.4,
                    y: 0.4,
                    w: 0.2,
                    h: 0.2,
                }),
                source: "uia".to_string(),
                is_password: false,
            }),
        });
        let manifest = writer.finish(Some(900), true)?;
        let reader = CvcapReader::open(&raw_pkg, 8)?;
        if reader.manifest.video.frame_count != 3 {
            return Err(format!("Unexpected cvcap frame_count {}", reader.manifest.video.frame_count));
        }

        // Verify loopback AssetServer HTTP serving
        let server = AssetServer::start()?;
        let base_url = server.register_package(&manifest.id, raw_pkg.clone());
        let addr_part = base_url
            .strip_prefix("http://")
            .and_then(|s| s.split('/').next())
            .ok_or_else(|| "Invalid asset base_url".to_string())?;
        let mut tcp = TcpStream::connect(addr_part).map_err(|e| format!("AssetServer connect failed: {e}"))?;
        let req = format!("GET /pkg/{}/manifest.json HTTP/1.1\r\nHost: {addr_part}\r\nConnection: close\r\n\r\n", manifest.id);
        tcp.write_all(req.as_bytes()).map_err(|e| e.to_string())?;
        let mut resp = String::new();
        tcp.read_to_string(&mut resp).map_err(|e| e.to_string())?;
        if !resp.starts_with("HTTP/1.1 200") || !resp.contains("clickvideo.cvcap/1") {
            return Err(format!("Unexpected AssetServer manifest HTTP response: {resp}"));
        }

        // Verify real single-pass MP4 & GIF exports
        let mp4_path = tmp_root.join("smoke.mp4");
        let gif_path = tmp_root.join("smoke.gif");
        export_cvcap_to_mp4(
            &raw_pkg,
            &mp4_path,
            &Mp4ExportOptions {
                resolution: "1080p".to_string(),
                fps: 30,
            },
        )?;
        export_cvcap_to_gif(&raw_pkg, &gif_path)?;
        let mp4_bytes = std::fs::metadata(&mp4_path).map(|m| m.len()).unwrap_or(0);
        let gif_bytes = std::fs::metadata(&gif_path).map(|m| m.len()).unwrap_or(0);
        if mp4_bytes < 1024 || gif_bytes < 512 {
            return Err(format!("Exported media too small: mp4={mp4_bytes}, gif={gif_bytes}"));
        }

        // Verify Shotlist approval & cvcap:// deeplink parsing
        let sl_path = tmp_root.join("shotlist.json");
        let sl = Shotlist {
            schema: SHOTLIST_SCHEMA.to_string(),
            project_id: "proj_smoke".to_string(),
            project_title: "Smoke Check".to_string(),
            output_dir: "./captures".to_string(),
            shots: vec![ShotItem {
                shot_id: "shot_smoke_1".to_string(),
                title: "Smoke desktop shot".to_string(),
                app_hint: "Display".to_string(),
                capture_mode: "display".to_string(),
                duration_target_sec: 1.0,
                steps: vec!["Verify WGC capture".to_string()],
                expected_end_state: "Ready".to_string(),
                teleprompter: Some("Testing ClickCapture".to_string()),
                status: "pending".to_string(),
                cvcap_path: None,
            }],
        };
        std::fs::write(&sl_path, serde_json::to_vec_pretty(&sl).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
        let approved = approve_shot_recording(&sl_path, "shot_smoke_1", &raw_pkg)?;
        let shotlist_approved = approved.shotlist.shots[0].status == "recorded"
            && approved.shotlist.shots[0].cvcap_path.is_some();
        let deeplink_parsed = parse_shotlist_from_args([
            "clickcapture.exe",
            "cvcap://shoot?list=C%3A%5Cdemo%5Cshotlist.json",
        ])
        .is_some();

        // Verify HKCU cvcap:// protocol registration
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let protocol_registered = if skip_registry {
            protocol::is_cvcap_protocol_registered(&exe)?
        } else {
            protocol::register_cvcap_protocol(&exe)?;
            protocol::is_cvcap_protocol_registered(&exe)?
        };

        Ok(json!({
            "ok": true,
            "monitorsCount": targets.monitors.len(),
            "windowsCount": targets.windows.len(),
            "targetsCount": targets.monitors.len() + targets.windows.len(),
            "wgcSupported": wgc_supported,
            "wgcCaptured": wgc_captured,
            "cursorCaptureEnabled": wgc_capture::WGC_CURSOR_CAPTURE_ENABLED,
            "borderRequired": wgc_capture::WGC_BORDER_REQUIRED,
            "cvcapValid": true,
            "assetHttpOk": true,
            "mp4Bytes": mp4_bytes,
            "gifBytes": gif_bytes,
            "shotlistApproved": shotlist_approved,
            "deeplinkParsed": deeplink_parsed,
            "protocolRegistered": protocol_registered,
        }))
    })();

    let _ = std::fs::remove_dir_all(&tmp_root);
    result
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let startup_args: Vec<String> = std::env::args().collect();
    if startup_args.iter().any(|a| a == "--smoke-test") {
        let skip_registry = startup_args.iter().any(|a| a == "--skip-registry");
        match run_smoke_test(skip_registry) {
            Ok(report) => {
                println!("{report}");
                return;
            }
            Err(err) => {
                eprintln!("{}", json!({ "ok": false, "error": err }));
                std::process::exit(1);
            }
        }
    }
    if startup_args.iter().any(|a| a == "--register-protocol") {
        if let Ok(exe) = std::env::current_exe() {
            if let Err(err) = protocol::register_cvcap_protocol(&exe) {
                eprintln!("{err}");
                std::process::exit(1);
            }
        }
        return;
    }

    let store = WorkspaceStore::load();
    let initial_shortcut = store.config().record_shortcut;
    let assets = AssetServer::start().expect("Failed to start local cvcap asset server");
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
        .manage(gpu::preview::Preview::default())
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
            if let Ok(exe) = std::env::current_exe() {
                let _ = protocol::register_cvcap_protocol(&exe);
            }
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
            capture_revert_shot,
            capture_reject_shot,
            capture_list_recent,
            capture_open_package,
            capture_save_edit,
            asr::capture_asr_status,
            asr::capture_download_asr_model,
            asr::capture_transcribe_audio,
            asr::capture_auto_trim_silences,
            portrait::capture_portrait_status,
            portrait::capture_download_portrait_model,
            gpu::preview::capture_preview_frame,
            gpu::preview::capture_read_ffv1_frame,
            gpu::preview::capture_close_preview,
            capture_recluster_zooms,
            capture_export_mp4,
            capture_export_gif,
            capture_handoff_cvcap,
            capture_reveal_path,
            capture_register_protocol,
            capture_quit_app,
        ])
        .run(tauri::generate_context!())
        .expect("error while running ClickCapture");
}
