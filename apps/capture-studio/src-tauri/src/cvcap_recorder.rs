use crate::audio_capture::{AudioSourceKind, WasapiAudioRecorder};
use crate::capture::{
    capture_dpi_scale, capture_window_or_rect_rgba_exact, PhysicalRect,
};
#[cfg(windows)]
use crate::capture_capabilities::{preferred_strategy, DirtyRegionStrategy};
#[cfg(windows)]
use crate::dxgi_capture::DxgiSession;
use crate::input_hook::{now_millis, poll_cursor_snapshot, MouseButtonKind, RawInputEvent};
use crate::session::CaptureTarget;
use crate::recording_clock::RecordingClock;
use crate::uia::{
    detect_local_contour_rect, normalize_uia_control_rect, query_element_at_point,
};
use crate::wgc_capture::WgcSession;
use crossbeam_channel::Receiver;
use cvcap::{
    CursorSample, CvcapWriter, CvcapWriterConfig, DirtyRect, EventRecord, EventTarget, FrameKind, TileEncoding,
    DEFAULT_KEYFRAME_INTERVAL_MS, DEFAULT_TILE_SIZE,
};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

pub const WGC_VIDEO_FPS: u32 = 60;
pub const GDI_VIDEO_FPS: u32 = 30;
pub const CURSOR_POLL_INTERVAL_MS: u64 = 8; // 120Hz cursor sampling

/// Opt-in diagnostics. Keep counters only, without storing samples or user content.
#[derive(Default)]
struct CaptureStats {
    keyframes: usize,
    skips: usize,
    write: Duration,
    longest_keyframe: Duration,
}

impl CaptureStats {
    fn record(&mut self, kind: FrameKind, elapsed: Duration) {
        self.write += elapsed;
        match kind {
            FrameKind::Keyframe => {
                self.keyframes += 1;
                self.longest_keyframe = self.longest_keyframe.max(elapsed);
            }
            FrameKind::Skip => self.skips += 1,
            FrameKind::DeltaTiles => {}
        }
    }
}

enum VideoSource {
    #[cfg(windows)]
    Dxgi(DxgiSession),
    Wgc(WgcSession),
    Gdi,
}

impl VideoSource {
    fn start(target: &CaptureTarget, size: (u32, u32)) -> Self {
        #[cfg(windows)]
        if let CaptureTarget::Display { rect, .. } = target {
            return choose_display_source(
                preferred_strategy("display") == DirtyRegionStrategy::WgcDirtyRegions,
                || {
                    let source = Self::fallback(target);
                    let reports = matches!(&source, Self::Wgc(wgc) if wgc.dirty_regions_enabled());
                    (source, reports)
                },
                || DxgiSession::start(*rect, size).ok().map(Self::Dxgi),
            );
        }
        #[cfg(not(windows))]
        let _ = size;
        Self::fallback(target)
    }

    fn fallback(target: &CaptureTarget) -> Self {
        WgcSession::start(target).map(Self::Wgc).unwrap_or(Self::Gdi)
    }

    fn name(&self) -> &'static str {
        match self {
            #[cfg(windows)]
            Self::Dxgi(_) => "dxgi-dd",
            Self::Wgc(_) => "wgc",
            Self::Gdi => "gdi",
        }
    }

    fn next_frame(
        &mut self,
        target: &CaptureTarget,
        (w, h): (u32, u32),
        rgba: &mut Vec<u8>,
    ) -> Result<Option<Vec<DirtyRect>>, String> {
        #[cfg(windows)]
        if let Self::Dxgi(dxgi) = self {
            match dxgi.next_frame(rgba) {
                Ok(regions) => return Ok(regions),
                Err(e) => {
                    eprintln!("Desktop duplication stopped ({e}), switching capture backend");
                    // WGC's first frame always uses full comparison. Never apply
                    // the new backend's damage to a different desktop reference.
                    *self = Self::fallback(target);
                }
            }
        }
        if let Self::Wgc(wgc) = self {
            return wgc.update_rgba_scaled(w, h, rgba).ok_or_else(|| "WGC has no current frame".into());
        }
        let rect = target.live_rect();
        if !rect.is_valid() {
            return Err("Capture rectangle is empty".into());
        }
        let hwnd = match target {
            CaptureTarget::Window { hwnd, .. } => Some(*hwnd),
            _ => None,
        };
        *rgba = capture_window_or_rect_rgba_exact(hwnd, rect, w, h)?;
        Ok(None)
    }
}

/// Try each source at most once. Keep the WGC pixel-diff session if a 24H2
/// driver rejects ReportOnly and duplication is unavailable.
#[cfg(any(windows, test))]
fn choose_display_source<T>(
    prefer_wgc: bool,
    start_wgc_or_gdi: impl FnOnce() -> (T, bool),
    try_dxgi: impl FnOnce() -> Option<T>,
) -> T {
    if !prefer_wgc {
        return try_dxgi().unwrap_or_else(|| start_wgc_or_gdi().0);
    }
    let (fallback, reports_damage) = start_wgc_or_gdi();
    if reports_damage {
        fallback
    } else {
        try_dxgi().unwrap_or(fallback)
    }
}

pub enum CaptureWorkerMsg {
    Input(Duration, RawInputEvent),
    Retake,
    Stop,
}

#[derive(Debug, Clone)]
pub struct CvcapFinishResult {
    pub camera_failed: bool,
    pub package_id: String,
    pub package_dir: PathBuf,
    pub shot_id: Option<String>,
    pub capture_backend: String,
    pub duration_ms: u64,
    pub width: u32,
    pub height: u32,
    pub frame_count: usize,
}

pub fn create_cvcap_package_dir(
    root_dir: &Path,
    preferred_slug: &str,
) -> Result<(String, PathBuf), String> {
    fs::create_dir_all(root_dir).map_err(|e| format!("Create capture output dir failed: {e}"))?;
    let clean_slug: String = preferred_slug
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '_' })
        .collect();
    let stem = clean_slug.trim_matches('_');
    let base = if stem.is_empty() { "capture" } else { stem };

    let mut candidate = root_dir.join(format!("{base}.cvcap"));
    let mut suffix = 2usize;
    while candidate.exists() {
        candidate = root_dir.join(format!("{base}_{suffix}.cvcap"));
        suffix += 1;
    }
    let id = candidate
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(base)
        .to_string();
    Ok((id, candidate))
}

fn enrich_click_event(
    t_ms: u64,
    kind: &str,
    x: i32,
    y: i32,
    rect: PhysicalRect,
    latest_frame: Option<(&[u8], u32, u32)>,
) -> EventRecord {
    let (nx, ny) = rect.normalize_point(x, y);
    let mut target: Option<EventTarget> = None;

    if let Some(uia) = query_element_at_point(x, y) {
        let bbox = uia
            .bounding_rect
            .and_then(|br| normalize_uia_control_rect(br, rect, &uia.control_type))
            .or_else(|| {
                latest_frame.and_then(|(rgba, w, h)| detect_local_contour_rect(rgba, w, h, nx, ny))
            });
        target = Some(EventTarget {
            name: if uia.is_password {
                "[Password Field]".to_string()
            } else {
                uia.control_name
            },
            control_type: uia.control_type,
            bbox,
            source: "uia".to_string(),
            is_password: uia.is_password,
        });
    } else if let Some((rgba, w, h)) = latest_frame {
        if let Some(bbox) = detect_local_contour_rect(rgba, w, h, nx, ny) {
            target = Some(EventTarget {
                name: String::new(),
                control_type: "Control".to_string(),
                bbox: Some(bbox),
                source: "contour".to_string(),
                is_password: false,
            });
        }
    }

    EventRecord {
        t: t_ms,
        kind: kind.to_string(),
        nx,
        ny,
        keys: None,
        delta_y: None,
        target,
    }
}

#[allow(clippy::too_many_arguments)]
pub fn run_cvcap_capture_worker<F>(
    output_root: PathBuf,
    slug: String,
    shot_id: Option<String>,
    target: CaptureTarget,
    (out_w, out_h): (u32, u32),
    capture_mic: bool,
    capture_system_audio: bool,
    camera: Option<crate::camera_capture::CameraRequest>,
    clock: Arc<RecordingClock>,
    seconds_atomic: Arc<AtomicUsize>,
    rx: Receiver<CaptureWorkerMsg>,
    mut on_tick: F,
) -> Result<Option<CvcapFinishResult>, String>
where
    F: FnMut(usize),
{
    let initial_rect = target.initial_rect();
    let dpi_scale = capture_dpi_scale(initial_rect);

    let (package_id, package_dir) = create_cvcap_package_dir(&output_root, &slug)?;
    let (app_name, window_title) = match &target {
        CaptureTarget::Window { app_name, title, .. } => (app_name.clone(), title.clone()),
        CaptureTarget::Display { name, .. } => (String::new(), name.clone()),
        CaptureTarget::Region { .. } => (String::new(), "Selected Region".to_string()),
    };

    let mut video = VideoSource::start(&target, (out_w, out_h));
    let initial_backend = video.name();
    let mut used_regions = false;
    let target_fps = if matches!(video, VideoSource::Gdi) {
        GDI_VIDEO_FPS
    } else {
        WGC_VIDEO_FPS
    };

    let codec = std::env::var("CLICKCAPTURE_RECORD_CODEC").unwrap_or_default().to_lowercase();
    let mut writer = CvcapWriter::create(
        &package_dir,
        CvcapWriterConfig {
            id: package_id.clone(),
            shot_id: shot_id.clone(),
            created_at: now_millis(),
            mode: target.mode_str().to_string(),
            app_name,
            window_title,
            os: std::env::consts::OS.to_string(),
            width: out_w,
            height: out_h,
            dpi_scale,
            nominal_fps: target_fps,
            encoding: if codec == "lz4" { TileEncoding::Lz4 } else { TileEncoding::Zpng },
            tile_size: DEFAULT_TILE_SIZE,
            keyframe_interval_ms: DEFAULT_KEYFRAME_INTERVAL_MS,
        },
    )?;

    if matches!(codec.as_str(), "" | "auto" | "ffv1") {
        if let Some(path) = crate::export::resolve_ffmpeg_binary() {
            writer.enable_ffv1(path, codec == "ffv1")?;
        } else if codec == "ffv1" {
            return Err("FFV1 unavailable without FFmpeg".into());
        }
    }
    let camera_requested = camera.is_some();
    let camera = camera.and_then(|request| request.prepare(&package_dir, &clock));
    let mic_rec = if capture_mic {
        WasapiAudioRecorder::start(
            package_dir.join("audio/mic.wav"),
            AudioSourceKind::Microphone,
            Arc::clone(&clock.paused),
        )
        .ok()
    } else {
        None
    };
    let sys_rec = if capture_system_audio {
        WasapiAudioRecorder::start(
            package_dir.join("audio/system.wav"),
            AudioSourceKind::SystemLoopback,
            Arc::clone(&clock.paused),
        )
        .ok()
    } else {
        None
    };

    // Dedicated 120Hz cursor sampling thread writing crisp decoupled cursor trajectory.
    let cursor_stop = Arc::new(AtomicBool::new(false));
    let cursor_stop_clone = Arc::clone(&cursor_stop);
    let cursor_clock = Arc::clone(&clock);
    let cursor_target = target.clone();
    let (cursor_tx, cursor_rx) = crossbeam_channel::unbounded::<CursorSample>();
    clock.start();
    let cursor_thread = thread::Builder::new()
        .name("clickcapture-cursor-120hz".to_string())
        .spawn(move || {
            let mut last_sample: Option<(f64, f64, bool, &str, bool)> = None;
            while !cursor_stop_clone.load(Ordering::Relaxed) {
                if let Some(at) = cursor_clock.active_time() {
                    let snap = poll_cursor_snapshot();
                    let rect = cursor_target.live_rect();
                    let visible = rect.contains_point(snap.x, snap.y);
                    let (nx, ny) = if visible {
                        rect.normalize_point(snap.x, snap.y)
                    } else {
                        (0.0, 0.0)
                    };
                    let changed = match last_sample {
                        Some((lx, ly, lv, lshape, ldown)) => {
                            (nx - lx).abs() > 0.0005
                                || (ny - ly).abs() > 0.0005
                                || visible != lv
                                || snap.shape != lshape
                                || snap.down != ldown
                        }
                        None => true,
                    };
                    if changed {
                        last_sample = Some((nx, ny, visible, snap.shape, snap.down));
                        let _ = cursor_tx.send(CursorSample {
                            t: at.as_millis() as u64,
                            nx,
                            ny,
                            visible,
                            shape: snap.shape.to_string(),
                            down: snap.down,
                        });
                    }
                }
                thread::sleep(Duration::from_millis(CURSOR_POLL_INTERVAL_MS));
            }
        })
        .ok();

    let frame_interval = Duration::from_secs(1) / target_fps;
    let mut stats = (std::env::var("CLICKCAPTURE_CAPTURE_STATS").as_deref() == Ok("1"))
        .then(CaptureStats::default);
    let mut frame_count = 0usize;
    let mut next_frame = Duration::ZERO;
    let mut pending = None;
    let mut last_reported_sec = 0usize;
    let mut last_frame = Vec::new();
    let mut last_click_at: Option<(u64, i32, i32)> = None;
    let mut retake_requested = false;
    let mut stopped = false;
    let mut write_error = None;

    while !stopped {
        while let Ok(sample) = cursor_rx.try_recv() {
            writer.push_cursor(sample);
        }
        // recv_timeout may wake for an input message. Preserve it and service
        // the queue without advancing the frame schedule for every input.
        for msg in pending.take().into_iter().chain(rx.try_iter()).take(512) {
            match msg {
                CaptureWorkerMsg::Stop => {
                    stopped = true;
                    break;
                }
                CaptureWorkerMsg::Retake => {
                    retake_requested = true;
                    stopped = true;
                    break;
                }
                CaptureWorkerMsg::Input(at, ev) => {
                    let active_elapsed_ms = at.as_millis() as u64;
                    let rect = target.live_rect();
                    let frame_ref = (!last_frame.is_empty())
                        .then_some((last_frame.as_slice(), out_w, out_h));
                    match ev {
                        RawInputEvent::MouseClick { x, y, button, .. } => {
                            if rect.contains_point(x, y) {
                                let kind = if button == MouseButtonKind::Right {
                                    "rightclick"
                                } else if let Some((pt, px, py)) = last_click_at {
                                    if active_elapsed_ms.saturating_sub(pt) <= 320
                                        && (x - px).abs() <= 6
                                        && (y - py).abs() <= 6
                                    {
                                        "dblclick"
                                    } else {
                                        "click"
                                    }
                                } else {
                                    "click"
                                };
                                if button == MouseButtonKind::Left {
                                    last_click_at = Some((active_elapsed_ms, x, y));
                                }
                                let rec = enrich_click_event(
                                    active_elapsed_ms,
                                    kind,
                                    x,
                                    y,
                                    rect,
                                    frame_ref,
                                );
                                writer.push_event(rec);
                            }
                        }
                        RawInputEvent::MouseWheel { x, y, delta_y, .. } => {
                            if rect.contains_point(x, y) {
                                let (nx, ny) = rect.normalize_point(x, y);
                                writer.push_event(EventRecord {
                                    t: active_elapsed_ms,
                                    kind: "wheel".to_string(),
                                    nx,
                                    ny,
                                    keys: None,
                                    delta_y: Some(delta_y as f64),
                                    target: None,
                                });
                            }
                        }
                        RawInputEvent::KeyCombo {
                            keys,
                            cursor_x,
                            cursor_y,
                            ..
                        } => {
                            if !crate::uia::public_keyboard_focus() {
                                continue;
                            }
                            let (nx, ny) = if rect.contains_point(cursor_x, cursor_y) {
                                rect.normalize_point(cursor_x, cursor_y)
                            } else {
                                (0.5, 0.5)
                            };
                            writer.push_event(EventRecord {
                                t: active_elapsed_ms,
                                kind: "key".to_string(),
                                nx,
                                ny,
                                keys: Some(keys),
                                delta_y: None,
                                target: Some(EventTarget {
                                    name: String::new(),
                                    control_type: "Control".into(),
                                    bbox: None,
                                    source: "uia-focus".into(),
                                    is_password: false,
                                }),
                            });
                        }
                        RawInputEvent::TypingBurst {
                            cursor_x, cursor_y, ..
                        } => {
                            if !crate::uia::public_keyboard_focus() {
                                continue;
                            }
                            let (nx, ny) = if rect.contains_point(cursor_x, cursor_y) {
                                rect.normalize_point(cursor_x, cursor_y)
                            } else {
                                (0.5, 0.5)
                            };
                            writer.push_event(EventRecord {
                                t: active_elapsed_ms,
                                kind: "typing-burst".to_string(),
                                nx,
                                ny,
                                keys: None,
                                delta_y: None,
                                target: None,
                            });
                        }
                    }
                }
            }
        }
        if stopped {
            break;
        }
        let now = clock.active_time();
        let wait = now.map_or(frame_interval, |t| next_frame.saturating_sub(t));
        if !wait.is_zero() {
            match rx.recv_timeout(wait) {
                Ok(msg) => pending = Some(msg),
                Err(crossbeam_channel::RecvTimeoutError::Disconnected) => break,
                Err(crossbeam_channel::RecvTimeoutError::Timeout) => {}
            }
            continue;
        }
        let at = now.unwrap();
        // Keep a stable cadence, dropping missed slots after an expensive
        // keyframe instead of emitting a burst of backdated frames.
        next_frame = next_frame_deadline(at, frame_interval);
        let Ok(timestamp) = u32::try_from(at.as_millis()) else {
            write_error = Some("Recording exceeds the CVF timestamp range".into());
            break;
        };
        if let Ok(dirty_regions) = video.next_frame(&target, (out_w, out_h), &mut last_frame) {
            used_regions |= dirty_regions.is_some();
            let started = stats.as_ref().map(|_| Instant::now());
            match writer.write_frame_rgba_with_dirty_regions(
                if frame_count == 0 { 0 } else { timestamp },
                &last_frame,
                dirty_regions.as_deref(),
            ) {
                Ok(kind) => {
                    if let (Some(stats), Some(started)) = (&mut stats, started) {
                        stats.record(kind, started.elapsed());
                    }
                }
                Err(error) => {
                    // Stop cursor and audio workers on encoder or disk errors too.
                    write_error = Some(error);
                    break;
                }
            }
            frame_count += 1;
            let sec = at.as_secs() as usize;
            if sec != last_reported_sec {
                last_reported_sec = sec;
                seconds_atomic.store(sec, Ordering::SeqCst);
                on_tick(sec);
            }
        }
    }

    clock.finish();
    let elapsed = clock.elapsed();
    let duration_ms = (elapsed.as_millis() as u64).max(200);
    cursor_stop.store(true, Ordering::SeqCst);
    if let Some(handle) = cursor_thread {
        let _ = handle.join();
    }
    while let Ok(sample) = cursor_rx.try_recv() {
        writer.push_cursor(sample);
    }

    let capture_backend = video.name().to_string();
    // Mixed recordings cannot be represented by one compositor/dirtySource pair.
    if capture_backend == initial_backend {
        let source = match (initial_backend, used_regions) {
            ("dxgi-dd", true) => "dxgi-dd",
            ("wgc", true) => "wgc-dirty-regions",
            _ => "cpu-simd",
        };
        writer.set_capture_source(initial_backend, source);
    }
    drop(video);
    let mic_res = mic_rec.and_then(|r| r.stop().ok().flatten());
    let sys_res = sys_rec.and_then(|r| r.stop().ok().flatten());
    let camera_file = camera.and_then(|worker| worker.join().ok().flatten());

    if let Some(error) = write_error {
        return Err(error);
    }

    if retake_requested || frame_count == 0 {
        drop(camera_file);
        drop(writer);
        let _ = fs::remove_dir_all(&package_dir);
        return Ok(None);
    }

    if mic_res.is_some() {
        writer.set_mic_audio_rel(Some("audio/mic.wav".to_string()));
    }
    if sys_res.is_some() {
        writer.set_system_audio_rel(Some("audio/system.wav".to_string()));
    }

    let camera_failed = camera_requested && !camera_file.is_some_and(|path| {
        crate::camera_capture::attach(path, &package_dir, &mut writer).is_ok()
    });
    writer.finish(Some(duration_ms), true)?;
    if let Some(stats) = stats {
        let slots = elapsed.as_nanos().div_ceil(frame_interval.as_nanos());
        let size = fs::metadata(package_dir.join("screen/screen.cvf")).ok().map(|m| m.len());
        eprintln!(
            "Capture {initial_backend}->{capture_backend} {out_w}x{out_h}: target={target_fps} \
             frames={frame_count} fps={:.2} missed_slots={} skip={} keyframes={} \
             mean_write_ms={:.3} max_keyframe_ms={:.3} cvf_bytes={}",
            frame_count as f64 / elapsed.as_secs_f64().max(0.001),
            slots.saturating_sub(frame_count as u128),
            stats.skips,
            stats.keyframes,
            stats.write.as_secs_f64() * 1000.0 / frame_count as f64,
            stats.longest_keyframe.as_secs_f64() * 1000.0,
            size.map_or_else(|| "unknown".to_string(), |n| n.to_string()),
        );
    }

    Ok(Some(CvcapFinishResult {
        camera_failed,
        package_id,
        package_dir,
        shot_id,
        capture_backend,
        duration_ms,
        width: out_w,
        height: out_h,
        frame_count,
    }))
}

fn next_frame_deadline(now: Duration, interval: Duration) -> Duration {
    let slot = now.as_nanos() / interval.as_nanos();
    Duration::from_nanos(((slot + 1) * interval.as_nanos()) as u64)
}

#[cfg(test)]
mod tests {
    use super::*;
    use cvcap::{CvcapReader, EventTarget, NormRect};

    #[test]
    fn capture_counters_include_skips_but_only_time_keyframes_for_the_peak() {
        let mut stats = CaptureStats::default();
        for (kind, ms) in [(FrameKind::Keyframe, 30), (FrameKind::Skip, 1),
                           (FrameKind::DeltaTiles, 42), (FrameKind::Keyframe, 17)] {
            stats.record(kind, Duration::from_millis(ms));
        }
        assert_eq!((stats.keyframes, stats.skips), (2, 1));
        assert_eq!(stats.write.as_millis(), 90);
        assert_eq!(stats.longest_keyframe.as_millis(), 30);
    }

    #[test]
    fn missed_slots_do_not_shorten_a_4k_recording() {
        let interval = Duration::from_secs(1) / WGC_VIDEO_FPS;
        let after_stall = Duration::from_millis(93);
        let next = next_frame_deadline(after_stall, interval);
        assert!(next > after_stall && next <= Duration::from_millis(100));
        let dir = tempfile::tempdir().unwrap();
        let mut writer = CvcapWriter::create(dir.path(), CvcapWriterConfig {
            width: 3840, height: 2160, nominal_fps: WGC_VIDEO_FPS,
            encoding: TileEncoding::Zpng, ..Default::default()
        }).unwrap();
        let mut rgba = vec![255; 3840 * 2160 * 4];
        writer.write_frame_rgba(0, &rgba).unwrap();
        *rgba.last_mut().unwrap() = 71;
        let damage = [DirtyRect { x: 3839, y: 2159, width: 1, height: 1 }];
        writer.write_frame_rgba_with_dirty_regions(after_stall.as_millis() as u32, &rgba, Some(&damage)).unwrap();
        writer.write_frame_rgba_with_dirty_regions(160, &rgba, Some(&[])).unwrap();
        writer.finish(Some(210), false).unwrap();
        let mut reader = CvcapReader::open(dir.path(), 2).unwrap();
        assert_eq!(reader.entries()[1].t_ms, 93);
        assert_eq!(reader.entries()[2].length, 0);
        assert_eq!(reader.get_frame_at(200).unwrap(), rgba);
        assert_eq!(reader.get_frame_at(92).unwrap().last(), Some(&255));
    }

    #[test]
    fn display_fallback_depends_on_actual_session_start_and_report_only() {
        let wgc = || ("wgc", true);
        let diff = || ("wgc-diff", false);
        let gdi = || ("gdi", false);
        let dxgi = || Some("dxgi-dd");
        assert_eq!(choose_display_source(true, wgc, || panic!("unexpected DD")), "wgc");
        assert_eq!(choose_display_source(true, diff, dxgi), "dxgi-dd");
        assert_eq!(choose_display_source(true, diff, || None), "wgc-diff");
        assert_eq!(choose_display_source(true, gdi, dxgi), "dxgi-dd");
        assert_eq!(choose_display_source(false, || panic!("unexpected WGC"), dxgi), "dxgi-dd");
        assert_eq!(choose_display_source(false, diff, || None), "wgc-diff");
        assert_eq!(choose_display_source(false, gdi, || None), "gdi");
    }

    #[test]
    fn synthetic_cvcap_package_clusters_zooms_and_protects_password_fields() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("clickcapture-rec-test-{nanos}"));
        let (id, pkg_dir) = create_cvcap_package_dir(&root, "shot_01").unwrap();
        let mut writer = CvcapWriter::create(
            &pkg_dir,
            CvcapWriterConfig {
                id,
                shot_id: Some("shot_01".to_string()),
                width: 320,
                height: 180,
                nominal_fps: 30,
                encoding: TileEncoding::Webp,
                ..Default::default()
            },
        )
        .unwrap();

        let mut frame = vec![20u8; 320 * 180 * 4];
        for px in frame.chunks_exact_mut(4) {
            px[3] = 255;
        }
        writer.write_frame_rgba(0, &frame).unwrap();
        writer.write_frame_rgba(1000, &frame).unwrap();
        writer.push_cursor(CursorSample {
            t: 0,
            nx: 0.2,
            ny: 0.3,
            visible: true,
            shape: "arrow".to_string(),
            down: false,
        });
        writer.push_event(EventRecord {
            t: 300,
            kind: "click".to_string(),
            nx: 0.2,
            ny: 0.3,
            keys: None,
            delta_y: None,
            target: Some(EventTarget {
                name: "Sign In".to_string(),
                control_type: "Button".to_string(),
                bbox: Some(NormRect { x: 0.15, y: 0.25, w: 0.12, h: 0.06 }),
                source: "uia".to_string(),
                is_password: false,
            }),
        });
        writer.push_event(EventRecord {
            t: 500,
            kind: "click".to_string(),
            nx: 0.4,
            ny: 0.5,
            keys: None,
            delta_y: None,
            target: Some(EventTarget {
                name: "[Password Field]".to_string(),
                control_type: "Edit".to_string(),
                bbox: Some(NormRect { x: 0.35, y: 0.45, w: 0.2, h: 0.06 }),
                source: "uia".to_string(),
                is_password: true,
            }),
        });
        writer.finish(Some(2000), true).unwrap();

        let mut reader = CvcapReader::open(&pkg_dir, 16).unwrap();
        let edit = reader.get_edit_recipe().unwrap();
        assert_eq!(edit.zooms.len(), 1);
        assert_eq!(edit.redactions.len(), 1);
        assert_eq!(edit.redactions[0].mode, "blur");
        assert!(reader.get_frame_at(500).is_ok());

        drop(reader);
        let _ = fs::remove_dir_all(root);
    }
}
