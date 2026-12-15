use crate::capture::{get_window_rect_live, CaptureResolution, PhysicalRect};
use crate::camera_capture::CameraRequest;
use crate::cvcap_recorder::{run_cvcap_capture_worker, CaptureWorkerMsg};
use crate::input_hook::InputHookHandle;
use crate::overlay::{close_hud_window, open_hud_window};
use crate::recording_clock::RecordingClock;
use crate::teleprompter::close_teleprompter_window;
use crate::tray::show_main_window;
use crate::AppState;
use crossbeam_channel::{bounded, Sender};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use tauri::{AppHandle, Emitter, Manager};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RecordingStatus {
    Idle,
    Selecting,
    Recording,
    Paused,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "camelCase")]
pub enum CaptureTarget {
    Window {
        hwnd: u64,
        pid: u32,
        title: String,
        #[serde(rename = "appName")]
        app_name: String,
        rect: PhysicalRect,
    },
    Region {
        rect: PhysicalRect,
    },
    Display {
        id: String,
        name: String,
        rect: PhysicalRect,
    },
}

impl CaptureTarget {
    pub fn mode_str(&self) -> &'static str {
        match self {
            CaptureTarget::Window { .. } => "window",
            CaptureTarget::Region { .. } => "region",
            CaptureTarget::Display { .. } => "display",
        }
    }

    pub fn initial_rect(&self) -> PhysicalRect {
        match self {
            CaptureTarget::Window { rect, .. }
            | CaptureTarget::Region { rect }
            | CaptureTarget::Display { rect, .. } => *rect,
        }
    }

    pub fn live_rect(&self) -> PhysicalRect {
        match self {
            CaptureTarget::Window { hwnd, rect, .. } => get_window_rect_live(*hwnd).unwrap_or(*rect),
            CaptureTarget::Region { rect } | CaptureTarget::Display { rect, .. } => *rect,
        }
    }

    pub fn slug(&self) -> String {
        match self {
            CaptureTarget::Window { app_name, title, .. } => {
                if !app_name.trim().is_empty() {
                    app_name.trim().to_string()
                } else {
                    title.trim().chars().take(28).collect()
                }
            }
            CaptureTarget::Display { id, .. } => id.clone(),
            CaptureTarget::Region { rect } => format!("region_{}x{}", rect.width, rect.height),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingSnapshot {
    pub camera: &'static str,
    pub status: RecordingStatus,
    pub recording: bool,
    pub paused: bool,
    pub elapsed_sec: usize,
    pub shot_id: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct PendingCaptureOptions {
    pub camera: bool,
    pub resolution: CaptureResolution,
    pub mic: bool,
    pub system_audio: bool,
    pub shot_id: Option<String>,
    pub output_dir: Option<PathBuf>,
}

struct ActiveSession {
    camera: Option<CameraRequest>,
    target: CaptureTarget,
    options: PendingCaptureOptions,
    clock: Arc<RecordingClock>,
    seconds: Arc<AtomicUsize>,
    worker_tx: Sender<CaptureWorkerMsg>,
    hook: Option<InputHookHandle>,
    worker_join: Option<JoinHandle<Result<Option<crate::cvcap_recorder::CvcapFinishResult>, String>>>,
}

pub struct RecordingController {
    active: Mutex<Option<ActiveSession>>,
    pending_options: Mutex<PendingCaptureOptions>,
    selecting: AtomicBool,
}

impl Default for RecordingController {
    fn default() -> Self {
        Self {
            active: Mutex::new(None),
            pending_options: Mutex::new(PendingCaptureOptions::default()),
            selecting: AtomicBool::new(false),
        }
    }
}

impl RecordingController {
    pub fn is_recording(&self) -> bool {
        self.active.lock().map(|g| g.is_some()).unwrap_or(false)
    }

    pub fn set_selecting(&self, v: bool) {
        self.selecting.store(v, Ordering::SeqCst);
    }

    pub fn set_pending_options(&self, opts: PendingCaptureOptions) {
        if let Ok(mut guard) = self.pending_options.lock() {
            *guard = opts;
        }
    }

    pub fn pending_options_snapshot(&self) -> PendingCaptureOptions {
        self.pending_options
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    pub fn snapshot(&self) -> RecordingSnapshot {
        if let Ok(guard) = self.active.lock() {
            if let Some(sess) = guard.as_ref() {
                let paused = sess.clock.paused.load(Ordering::Relaxed);
                return RecordingSnapshot {
                    camera: sess.camera.as_ref().map_or("off", CameraRequest::status),
                    status: if paused {
                        RecordingStatus::Paused
                    } else {
                        RecordingStatus::Recording
                    },
                    recording: true,
                    paused,
                    elapsed_sec: sess.seconds.load(Ordering::Relaxed),
                    shot_id: sess.options.shot_id.clone(),
                };
            }
        }
        RecordingSnapshot {
            camera: "off",
            status: if self.selecting.load(Ordering::Relaxed) {
                RecordingStatus::Selecting
            } else {
                RecordingStatus::Idle
            },
            recording: false,
            paused: false,
            elapsed_sec: 0,
            shot_id: None,
        }
    }

    pub fn start_recording(
        &self,
        app: &AppHandle,
        target: CaptureTarget,
        override_opts: Option<PendingCaptureOptions>,
    ) -> Result<RecordingSnapshot, String> {
        let mut opts = override_opts.unwrap_or_else(|| {
            self.pending_options
                .lock()
                .map(|g| g.clone())
                .unwrap_or_default()
        });
        let dimensions = opts.resolution.dimensions(target.initial_rect())?;
        let ws_root = app
            .state::<AppState>()
            .workspace
            .lock()
            .map_err(|e| e.to_string())?
            .workspace_path();
        let output_root = opts.output_dir.clone().unwrap_or(ws_root);
        let ignored_shortcut = app
            .state::<AppState>()
            .workspace
            .lock()
            .map(|w| vec![w.config().record_shortcut])
            .unwrap_or_else(|_| vec!["Alt+Shift+R".to_string()]);
        opts.output_dir = Some(output_root.clone());

        // Reserve the session before spawning workers. Simultaneous selector
        // confirmations must never leave a second recorder without a handle.
        let mut guard = self.active.lock().map_err(|e| e.to_string())?;
        if guard.is_some() {
            return Err("Recording is already active".to_string());
        }
        let camera = opts.camera.then(|| CameraRequest::new(app.clone()));
        let worker_camera = camera.clone();
        let clock = Arc::new(RecordingClock::default());
        let seconds = Arc::new(AtomicUsize::new(0));
        let (worker_tx, worker_rx) = bounded::<CaptureWorkerMsg>(512);
        let (hook_tx, hook_rx) = bounded(512);

        let tx_forward = worker_tx.clone();
        let input_clock = Arc::clone(&clock);
        thread::Builder::new()
            .name("clickcapture-input-forward".to_string())
            .spawn(move || {
                while let Ok(ev) = hook_rx.recv() {
                    let Some(at) = input_clock.active_time() else { continue };
                    if tx_forward.send(CaptureWorkerMsg::Input(at, ev)).is_err() {
                        break;
                    }
                }
            })
            .map_err(|e| e.to_string())?;

        let hook = InputHookHandle::start(hook_tx, Arc::clone(&clock.paused), ignored_shortcut)?;
        let slug = opts
            .shot_id
            .clone()
            .unwrap_or_else(|| target.slug());
        let app_tick = app.clone();
        let target_clone = target.clone();
        let worker_clock = Arc::clone(&clock);
        let secs_clone = Arc::clone(&seconds);
        let shot_id_clone = opts.shot_id.clone();

        let worker_join = thread::Builder::new()
            .name("clickcapture-cvcap-worker".to_string())
            .spawn(move || {
                run_cvcap_capture_worker(
                    output_root,
                    slug,
                    shot_id_clone,
                    target_clone,
                    dimensions,
                    opts.mic,
                    opts.system_audio,
                    worker_camera,
                    worker_clock,
                    secs_clone,
                    worker_rx,
                    move |sec| {
                        let _ = app_tick.emit("clickcapture://recording-tick", json!({ "elapsedSec": sec }));
                    },
                )
            })
            .map_err(|e| e.to_string())?;

        *guard = Some(ActiveSession {
            camera,
            target: target.clone(),
            options: opts,
            clock,
            seconds,
            worker_tx,
            hook: Some(hook),
            worker_join: Some(worker_join),
        });
        drop(guard);

        self.selecting.store(false, Ordering::SeqCst);
        let _ = open_hud_window(app, target.initial_rect());
        let snap = self.snapshot();
        let _ = app.emit("clickcapture://recording-status", &snap);
        Ok(snap)
    }

    pub fn pause(&self, app: &AppHandle) -> Result<RecordingSnapshot, String> {
        if let Ok(guard) = self.active.lock() {
            if let Some(sess) = guard.as_ref() {
                sess.clock.set_paused(true);
            }
        }
        let snap = self.snapshot();
        let _ = app.emit("clickcapture://recording-status", &snap);
        Ok(snap)
    }

    pub fn resume(&self, app: &AppHandle) -> Result<RecordingSnapshot, String> {
        if let Ok(guard) = self.active.lock() {
            if let Some(sess) = guard.as_ref() {
                sess.clock.set_paused(false);
            }
        }
        let snap = self.snapshot();
        let _ = app.emit("clickcapture://recording-status", &snap);
        Ok(snap)
    }

    pub fn retake(&self, app: &AppHandle) -> Result<RecordingSnapshot, String> {
        let mut old = {
            let mut guard = self.active.lock().map_err(|e| e.to_string())?;
            guard.take().ok_or_else(|| "No active recording to retake".to_string())?
        };
        old.clock.finish();
        if let Some(h) = old.hook.take() {
            h.stop();
        }
        let _ = old.worker_tx.send(CaptureWorkerMsg::Retake);
        if let Some(j) = old.worker_join.take() {
            let _ = j.join();
        }
        close_hud_window(app);
        self.start_recording(app, old.target, Some(old.options))
    }

    pub fn stop_recording(&self, app: &AppHandle) -> Result<Option<crate::cvcap_recorder::CvcapFinishResult>, String> {
        let mut sess = {
            let mut guard = self.active.lock().map_err(|e| e.to_string())?;
            match guard.take() {
                Some(s) => s,
                None => return Ok(None),
            }
        };
        sess.clock.finish();
        if let Some(h) = sess.hook.take() {
            h.stop();
        }
        let _ = sess.worker_tx.send(CaptureWorkerMsg::Stop);
        let result = match sess.worker_join.take() {
            Some(j) => j.join().unwrap_or_else(|_| Err("Capture worker panicked".into())),
            None => Ok(None),
        };

        close_hud_window(app);
        close_teleprompter_window(app);
        show_main_window(app);

        let snap = self.snapshot();
        let _ = app.emit("clickcapture://recording-status", &snap);

        let result = result?;
        if let Some(ref fin) = result {
            let base_url = app
                .state::<AppState>()
                .assets
                .register_package(&fin.package_id, fin.package_dir.clone());
            let _ = app.emit(
                "clickcapture://recording-finished",
                json!({
                    "packageId": fin.package_id,
                    "packageDir": fin.package_dir.to_string_lossy(),
                    "baseUrl": base_url,
                    "shotId": fin.shot_id,
                    "durationMs": fin.duration_ms,
                    "width": fin.width,
                    "height": fin.height,
                    "frameCount": fin.frame_count,
                    "cameraFailed": fin.camera_failed,
                }),
            );
        }
        Ok(result)
    }
}
