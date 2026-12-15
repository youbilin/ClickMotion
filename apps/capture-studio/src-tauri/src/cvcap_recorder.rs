use crate::audio_capture::{AudioSourceKind, WasapiAudioRecorder};
use crate::capture::{
    capture_window_or_rect_rgba_exact, fit_capture_dimensions, PhysicalRect,
    DEFAULT_MAX_CAPTURE_WIDTH,
};
#[cfg(windows)]
use crate::capture_capabilities::{preferred_strategy, DirtyRegionStrategy};
#[cfg(windows)]
use crate::dxgi_capture::DxgiSession;
use crate::input_hook::{now_millis, poll_cursor_snapshot, MouseButtonKind, RawInputEvent};
use crate::session::CaptureTarget;
use crate::uia::{
    detect_local_contour_rect, normalize_uia_control_rect, query_element_at_point,
};
use crate::wgc_capture::WgcSession;
use crossbeam_channel::Receiver;
use cvcap::{
    CursorSample, CvcapWriter, CvcapWriterConfig, DirtyRect, EventRecord, EventTarget, TileEncoding,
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
            let (pixels, regions) = wgc.latest_rgba_scaled_with_dirty(w, h)
                .ok_or("WGC has no current frame")?;
            *rgba = pixels;
            return Ok(regions);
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
    Input(RawInputEvent),
    Retake,
    Stop,
}

#[derive(Debug, Clone)]
pub struct CvcapFinishResult {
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
    capture_mic: bool,
    capture_system_audio: bool,
    paused: Arc<AtomicBool>,
    seconds_atomic: Arc<AtomicUsize>,
    rx: Receiver<CaptureWorkerMsg>,
    mut on_tick: F,
) -> Result<Option<CvcapFinishResult>, String>
where
    F: FnMut(usize),
{
    let initial_rect = target.initial_rect();
    if !initial_rect.is_valid() {
        return Err("Selected capture target has invalid dimensions.".to_string());
    }
    let (out_w, out_h) = fit_capture_dimensions(
        initial_rect.width as u32,
        initial_rect.height as u32,
        DEFAULT_MAX_CAPTURE_WIDTH,
    );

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
            dpi_scale: 1.0,
            nominal_fps: target_fps,
            encoding: TileEncoding::Zpng,
            tile_size: DEFAULT_TILE_SIZE,
            keyframe_interval_ms: DEFAULT_KEYFRAME_INTERVAL_MS,
        },
    )?;

    let mic_rec = if capture_mic {
        WasapiAudioRecorder::start(
            package_dir.join("audio/mic.wav"),
            AudioSourceKind::Microphone,
            Arc::clone(&paused),
        )
        .ok()
    } else {
        None
    };
    let sys_rec = if capture_system_audio {
        WasapiAudioRecorder::start(
            package_dir.join("audio/system.wav"),
            AudioSourceKind::SystemLoopback,
            Arc::clone(&paused),
        )
        .ok()
    } else {
        None
    };

    // Dedicated 120Hz cursor sampling thread writing crisp decoupled cursor trajectory.
    let cursor_stop = Arc::new(AtomicBool::new(false));
    let cursor_stop_clone = Arc::clone(&cursor_stop);
    let cursor_paused = Arc::clone(&paused);
    let cursor_target = target.clone();
    let (cursor_tx, cursor_rx) = crossbeam_channel::unbounded::<CursorSample>();
    let rec_start = Instant::now();
    let cursor_thread = thread::Builder::new()
        .name("clickcapture-cursor-120hz".to_string())
        .spawn(move || {
            let mut last_sample: Option<(f64, f64, bool, &str, bool)> = None;
            while !cursor_stop_clone.load(Ordering::Relaxed) {
                if !cursor_paused.load(Ordering::Relaxed) {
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
                            t: rec_start.elapsed().as_millis() as u64,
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

    let frame_interval = Duration::from_micros((1_000_000 / target_fps as u64).max(15_000));
    let mut frame_count = 0usize;
    let mut active_elapsed_ms = 0u64;
    let mut last_reported_sec = 0usize;
    let mut last_frame = Vec::new();
    let mut last_click_at: Option<(u64, i32, i32)> = None;
    let mut retake_requested = false;
    let mut stopped = false;
    let mut write_error = None;

    while !stopped {
        let loop_start = Instant::now();
        while let Ok(sample) = cursor_rx.try_recv() {
            writer.push_cursor(sample);
        }
        while let Ok(msg) = rx.try_recv() {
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
                CaptureWorkerMsg::Input(ev) => {
                    if paused.load(Ordering::Relaxed) {
                        continue;
                    }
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
        if paused.load(Ordering::Relaxed) {
            match rx.recv_timeout(Duration::from_millis(60)) {
                Ok(CaptureWorkerMsg::Stop) => break,
                Ok(CaptureWorkerMsg::Retake) => {
                    retake_requested = true;
                    break;
                }
                _ => continue,
            }
        }

        if let Ok(dirty_regions) = video.next_frame(&target, (out_w, out_h), &mut last_frame) {
            used_regions |= dirty_regions.is_some();
            if let Err(error) = writer.write_frame_rgba_with_dirty_regions(
                active_elapsed_ms as u32,
                &last_frame,
                dirty_regions.as_deref(),
            ) {
                // Stop cursor and audio workers on encoder or disk errors too.
                write_error = Some(error);
                break;
            }
            frame_count += 1;
            active_elapsed_ms = (frame_count as u64 * 1000) / target_fps as u64;
            let sec = (active_elapsed_ms / 1000) as usize;
            if sec != last_reported_sec {
                last_reported_sec = sec;
                seconds_atomic.store(sec, Ordering::SeqCst);
                on_tick(sec);
            }
        }

        let spent = loop_start.elapsed();
        if spent < frame_interval {
            match rx.recv_timeout(frame_interval - spent) {
                Ok(CaptureWorkerMsg::Stop) => break,
                Ok(CaptureWorkerMsg::Retake) => {
                    retake_requested = true;
                    break;
                }
                _ => {}
            }
        }
    }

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

    if let Some(error) = write_error {
        return Err(error);
    }

    if retake_requested || frame_count == 0 {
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

    let duration_ms = ((frame_count as u64) * 1000 / target_fps as u64).max(200);
    writer.finish(Some(duration_ms), true)?;

    Ok(Some(CvcapFinishResult {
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

#[cfg(test)]
mod tests {
    use super::*;
    use cvcap::{CvcapReader, EventTarget, NormRect};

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
