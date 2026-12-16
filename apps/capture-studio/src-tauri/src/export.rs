mod frame_pipe;
#[cfg(windows)]
mod media_foundation;

#[cfg(windows)]
pub use crate::gpu::d3d11_interop::D3d11Frame;
use crate::gpu::physics::{Motion, Pose};
use crate::gpu::pipeline::Scene;
use cvcap::{CvcapReader, EditRecipe};
use serde::{Deserialize, Serialize};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Mp4ExportOptions {
    pub resolution: String, // "1080p" | "4k"
    pub fps: u32,           // 30 | 60
}

#[derive(Debug, Clone, PartialEq)]
pub struct TimelineSpan {
    pub src_start_ms: u64,
    pub src_end_ms: u64,
    pub out_start_ms: u64,
    pub out_end_ms: u64,
    pub rate: f64,
}

impl TimelineSpan {
    fn output_duration_ms(&self) -> u64 {
        self.out_end_ms - self.out_start_ms
    }

    fn source_time_ms(&self, output_ms: f64) -> u64 {
        let elapsed_ms = (output_ms - self.out_start_ms as f64).max(0.0);
        (self.src_start_ms as f64 + elapsed_ms * self.rate)
            .round()
            .clamp(
                self.src_start_ms as f64,
                self.src_end_ms.saturating_sub(1) as f64,
            ) as u64
    }
}

fn build_timeline_spans(recipe: &EditRecipe, duration_ms: u64) -> Vec<TimelineSpan> {
    let mut cuts: Vec<(u64, u64)> = recipe
        .cuts
        .iter()
        .filter_map(|cut| {
            let start = cut.start_ms.min(duration_ms);
            let end = cut.end_ms.min(duration_ms);
            (start < end).then_some((start, end))
        })
        .collect();
    cuts.sort_unstable();

    let mut merged_cuts: Vec<(u64, u64)> = Vec::with_capacity(cuts.len());
    for (start, end) in cuts {
        if let Some(previous) = merged_cuts.last_mut() {
            if start <= previous.1 {
                previous.1 = previous.1.max(end);
                continue;
            }
        }
        merged_cuts.push((start, end));
    }

    let mut boundaries = vec![0, duration_ms];
    for (start, end) in &merged_cuts {
        boundaries.extend([*start, *end]);
    }
    for ramp in &recipe.speed_ramps {
        boundaries.extend([ramp.start_ms.min(duration_ms), ramp.end_ms.min(duration_ms)]);
    }
    boundaries.sort_unstable();
    boundaries.dedup();

    let mut spans: Vec<TimelineSpan> = Vec::new();
    let mut elapsed_ms = 0.0;
    for window in boundaries.windows(2) {
        let src_start_ms = window[0];
        let src_end_ms = window[1];
        if src_start_ms >= src_end_ms
            || merged_cuts
                .iter()
                .any(|(cut_start, cut_end)| src_start_ms >= *cut_start && src_start_ms < *cut_end)
        {
            continue;
        }

        let rate = recipe
            .speed_ramps
            .iter()
            .find(|ramp| src_start_ms >= ramp.start_ms && src_start_ms < ramp.end_ms)
            .map(|ramp| {
                if ramp.rate.is_finite() {
                    ramp.rate.clamp(0.25, 8.0)
                } else {
                    1.0
                }
            })
            .unwrap_or(1.0);
        // Round cumulative boundaries only. Short ramps must not add a millisecond each.
        elapsed_ms += (src_end_ms - src_start_ms) as f64 / rate;
        let out_ms = (elapsed_ms.round() as u64).max(1);
        let out_start_ms = spans.last().map_or(0, |s| s.out_end_ms);
        if let Some(prev) = spans.last_mut() {
            if prev.rate == rate && prev.src_end_ms == src_start_ms {
                prev.src_end_ms = src_end_ms;
                prev.out_end_ms = out_ms;
                continue;
            }
        }
        if out_ms <= out_start_ms {
            continue;
        }
        spans.push(TimelineSpan {
            src_start_ms,
            src_end_ms,
            out_start_ms,
            out_end_ms: out_ms,
            rate,
        });
    }
    spans
}

fn ffmpeg_atempo_chain(rate: f64) -> String {
    let mut remainder = rate;
    let mut filters = Vec::new();
    while remainder > 2.0 {
        filters.push("atempo=2.000000".to_string());
        remainder /= 2.0;
    }
    while remainder < 0.5 {
        filters.push("atempo=0.500000".to_string());
        remainder /= 0.5;
    }
    if (remainder - 1.0).abs() > f64::EPSILON || filters.is_empty() {
        filters.push(format!("atempo={remainder:.6}"));
    }
    filters.join(",")
}

fn build_audio_filter_complex(
    spans: &[TimelineSpan],
    audio_inputs: &[(usize, f64)],
) -> Option<String> {
    if spans.is_empty() || audio_inputs.is_empty() {
        return None;
    }

    let mut filters = Vec::new();
    let mut track_outputs = Vec::new();
    for (track_index, (input_index, volume)) in audio_inputs.iter().enumerate() {
        let mut labels = String::new();
        for (span_index, span) in spans.iter().enumerate() {
            let segment_label = format!("track{track_index}span{span_index}");
            let output_duration_ms = span.output_duration_ms();
            let mut chain = format!(
                "[{input_index}:a]aformat=sample_rates=48000:sample_fmts=fltp,atrim=start={:.6}:end={:.6},asetpts=PTS-STARTPTS",
                span.src_start_ms as f64 / 1000.0,
                span.src_end_ms as f64 / 1000.0,
            );
            if (span.rate - 1.0).abs() > f64::EPSILON {
                chain.push(',');
                chain.push_str(&ffmpeg_atempo_chain(span.rate));
            }
            let samples = output_duration_ms * 48;
            chain.push_str(&format!(
                ",asetpts=N/SR/TB,apad=whole_len={samples},atrim=end_sample={samples},asetpts=N/SR/TB"
            ));
            // Fade each side independently. Cascading acrossfade can truncate a later
            // input while draining several short, tempo-adjusted branches.
            if output_duration_ms >= 30 {
                if span_index > 0 && spans[span_index - 1].output_duration_ms() >= 30 {
                    chain.push_str(",afade=t=in:ss=0:ns=480");
                }
                if spans
                    .get(span_index + 1)
                    .is_some_and(|s| s.output_duration_ms() >= 30)
                {
                    chain.push_str(&format!(",afade=t=out:ss={}:ns=480", samples - 480));
                }
            }
            filters.push(format!("{chain}[{segment_label}]"));
            labels.push_str(&format!("[{segment_label}]"));
        }

        let output_label = format!("aout{track_index}");
        filters.push(format!(
            "{labels}concat=n={}:v=0:a=1,volume={volume:.4}[{output_label}]",
            spans.len(),
        ));
        track_outputs.push(format!("[{output_label}]"));
    }

    let mixed = if track_outputs.len() == 1 {
        track_outputs[0].clone()
    } else {
        let labels = track_outputs.join("");
        filters.push(format!(
            "{labels}amix=inputs={}:duration=longest:normalize=0[amixed]",
            track_outputs.len(),
        ));
        "[amixed]".to_string()
    };
    filters.push(format!("{mixed}asetpts=N/SR/TB[aout]"));
    Some(filters.join(";"))
}

fn encoder_preference() -> String {
    std::env::var("CLICKCAPTURE_ENCODER")
        .or_else(|_| std::env::var("CLICKCAPTURE_HW_ENCODER"))
        .unwrap_or_default()
        .trim()
        .to_lowercase()
}

fn select_encoder(ffmpeg: &Path, dimensions: (u32, u32), fps: u32) -> Result<&'static str, String> {
    let preference = encoder_preference();
    let hardware: &[&str] = if cfg!(target_os = "macos") {
        &["h264_videotoolbox"]
    } else if cfg!(target_os = "windows") {
        &["h264_nvenc", "h264_qsv", "h264_amf"]
    } else {
        &["h264_nvenc", "h264_qsv"]
    };
    let candidates = encoder_candidates(&preference, hardware, cfg!(debug_assertions));
    candidates.iter().copied()
        .find(|name| probe_encoder(ffmpeg, name, dimensions, fps))
        .ok_or_else(|| format!(
            "No working H.264 encoder for {}x{} at {fps} fps in {} (tried {}). Check the media runtime and GPU driver.",
            dimensions.0, dimensions.1, ffmpeg.display(), candidates.join(", ")
        ))
}

fn encoder_candidates(
    preference: &str,
    hardware: &[&'static str],
    development: bool,
) -> Vec<&'static str> {
    let automatic = matches!(preference, "" | "auto" | "1" | "true" | "mf");
    if development && preference == "libx264" {
        return vec!["libx264"];
    }
    hardware
        .iter()
        .copied()
        .filter(|name| automatic || *name == preference)
        .chain(["libopenh264"])
        .chain(development.then_some("libx264"))
        .collect()
}

fn probe_encoder(ffmpeg: &Path, encoder: &str, dimensions: (u32, u32), fps: u32) -> bool {
    // Exercise the actual conversion and muxer. An advertised encoder may
    // fail on this GPU, at this resolution, or when opening an MP4 stream.
    let Ok(dir) = tempfile::tempdir() else {
        return false;
    };
    let output = dir.path().join("probe.mp4");
    let size = format!("{}x{}", dimensions.0, dimensions.1);
    let mut command = Command::new(ffmpeg);
    command
        .args([
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            &format!("color=c=black:s={size}:r={fps},format=rgba"),
            "-frames:v",
            "1",
            "-an",
        ])
        .args(mp4_video_encoder_args(encoder, dimensions))
        .arg(&output)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(target_os = "windows")]
    command.creation_flags(CREATE_NO_WINDOW);
    let Ok(mut child) = command.spawn() else {
        return false;
    };
    let started = std::time::Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                return status.success() && output.metadata().is_ok_and(|m| m.len() > 256)
            }
            Ok(None) if started.elapsed().as_secs() < 8 => {
                std::thread::sleep(std::time::Duration::from_millis(20))
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return false;
            }
        }
    }
}

fn mp4_video_encoder_args(encoder: &str, dimensions: (u32, u32)) -> Vec<String> {
    let quality_args = match encoder {
        "h264_nvenc" => vec!["-preset", "p5", "-rc", "vbr", "-cq", "18"],
        "h264_qsv" => vec!["-global_quality", "20"],
        "h264_amf" => vec!["-quality", "quality", "-qp_i", "18", "-qp_p", "18"],
        "h264_videotoolbox" => vec!["-q:v", "68"],
        "libopenh264" => {
            let (target, peak, buffer) = if dimensions.0.min(dimensions.1) >= 2160 {
                ("35M", "42M", "70M")
            } else {
                ("12M", "15M", "24M")
            };
            vec![
                "-profile:v",
                "constrained_baseline",
                "-rc_mode",
                "bitrate",
                "-b:v",
                target,
                "-maxrate",
                peak,
                "-bufsize",
                buffer,
            ]
        }
        "libx264" if cfg!(debug_assertions) => vec!["-preset", "veryfast", "-crf", "18"],
        _ => unreachable!("only probed H.264 candidates are allowed"),
    };
    let mut args = vec!["-c:v".to_string(), encoder.to_string()];
    args.extend(quality_args.into_iter().map(str::to_string));
    args.extend([
        "-pix_fmt".into(),
        "yuv420p".into(),
        "-movflags".into(),
        "+faststart".into(),
    ]);
    args
}

pub fn resolve_ffmpeg_binary() -> Option<PathBuf> {
    if let Ok(explicit) = std::env::var("CLICKVIDEO_FFMPEG_PATH") {
        let p = PathBuf::from(explicit.trim());
        if p.is_file() {
            return Some(p);
        }
    }
    let exe_name = if cfg!(target_os = "windows") {
        "ffmpeg.exe"
    } else {
        "ffmpeg"
    };
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            for rel in [
                format!("resources/bin/{exe_name}"),
                format!("bin/{exe_name}"),
                exe_name.to_string(),
            ] {
                let candidate = dir.join(rel);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }
    let mut cmd = Command::new(exe_name);
    cmd.arg("-version")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd.status()
        .map(|s| s.success())
        .unwrap_or(false)
        .then(|| PathBuf::from(exe_name))
}

fn target_dimensions(aspect: &str, resolution: &str) -> (u32, u32) {
    let is_4k = resolution.eq_ignore_ascii_case("4k");
    match aspect {
        "9:16" => {
            if is_4k {
                (2160, 3840)
            } else {
                (1080, 1920)
            }
        }
        "1:1" => {
            if is_4k {
                (2160, 2160)
            } else {
                (1080, 1080)
            }
        }
        _ => {
            if is_4k {
                (3840, 2160)
            } else {
                (1920, 1080)
            }
        }
    }
}

pub(crate) fn parse_hex_rgb(hex: Option<&str>, fallback: [u8; 3]) -> [u8; 3] {
    let Some(raw) = hex else { return fallback };
    let clean = raw.trim().trim_start_matches('#');
    if clean.len() != 6 || !clean.is_ascii() {
        return fallback;
    }
    let r = u8::from_str_radix(&clean[0..2], 16).unwrap_or(fallback[0]);
    let g = u8::from_str_radix(&clean[2..4], 16).unwrap_or(fallback[1]);
    let b = u8::from_str_radix(&clean[4..6], 16).unwrap_or(fallback[2]);
    [r, g, b]
}

// Gaussian sigma 6, truncated at three standard deviations. Clamp taps to
// the selection, matching the two scissored GPU passes and Canvas preview.
fn blur_region(rgba: &mut [u8], stride: u32, [x0, y0, x1, y1]: [u32; 4]) {
    let width = (x1 - x0) as usize;
    let height = (y1 - y0) as usize;
    let weights: [f32; 37] = std::array::from_fn(|i| (-((i as f32 - 18.0).powi(2)) / 72.0).exp());
    let norm = weights.iter().sum::<f32>();
    let mut tmp = vec![[0u8; 3]; width * height];
    let index = |x: usize, y: usize| ((y + y0 as usize) * stride as usize + x + x0 as usize) * 4;
    for vertical in [false, true] {
        for y in 0..height {
            for x in 0..width {
                let mut rgb = [0.0; 3];
                for (i, weight) in weights.iter().enumerate() {
                    let pixel = if vertical {
                        let row = (y + i).saturating_sub(18).min(height - 1);
                        &tmp[row * width + x][..]
                    } else {
                        let column = (x + i).saturating_sub(18).min(width - 1);
                        let offset = index(column, y);
                        &rgba[offset..offset + 3]
                    };
                    for ch in 0..3 {
                        rgb[ch] += pixel[ch] as f32 * weight;
                    }
                }
                let result = rgb.map(|v| (v / norm).round() as u8);
                if vertical {
                    let offset = index(x, y);
                    rgba[offset..offset + 3].copy_from_slice(&result);
                } else {
                    tmp[y * width + x] = result;
                }
            }
        }
    }
}

fn apply_redactions_rgba(rgba: &mut [u8], w: u32, h: u32, recipe: &EditRecipe, src_ms: u64) {
    for red in &recipe.redactions {
        if src_ms < red.start_ms || src_ms > red.end_ms {
            continue;
        }
        let rx0 = ((red.x * w as f64).floor() as i32).clamp(0, w as i32) as u32;
        let ry0 = ((red.y * h as f64).floor() as i32).clamp(0, h as i32) as u32;
        let rx1 = (((red.x + red.w) * w as f64).ceil() as i32).clamp(0, w as i32) as u32;
        let ry1 = (((red.y + red.h) * h as f64).ceil() as i32).clamp(0, h as i32) as u32;
        if rx1 <= rx0 || ry1 <= ry0 {
            continue;
        }
        if red.mode == "solid" {
            for y in ry0..ry1 {
                for x in rx0..rx1 {
                    let i = ((y * w + x) * 4) as usize;
                    rgba[i] = 15;
                    rgba[i + 1] = 17;
                    rgba[i + 2] = 22;
                }
            }
        } else if red.mode != "mosaic" {
            blur_region(rgba, w, [rx0, ry0, rx1, ry1]);
        } else {
            let block = 14u32;
            let mut by = ry0;
            while by < ry1 {
                let b_h = block.min(ry1 - by);
                let mut bx = rx0;
                while bx < rx1 {
                    let b_w = block.min(rx1 - bx);
                    let mut sum = [0u64; 3];
                    let mut count = 0u64;
                    for y in by..(by + b_h) {
                        for x in bx..(bx + b_w) {
                            let i = ((y * w + x) * 4) as usize;
                            sum[0] += rgba[i] as u64;
                            sum[1] += rgba[i + 1] as u64;
                            sum[2] += rgba[i + 2] as u64;
                            count += 1;
                        }
                    }
                    let avg = [
                        (sum[0] / count.max(1)) as u8,
                        (sum[1] / count.max(1)) as u8,
                        (sum[2] / count.max(1)) as u8,
                    ];
                    for y in by..(by + b_h) {
                        for x in bx..(bx + b_w) {
                            let i = ((y * w + x) * 4) as usize;
                            rgba[i] = avg[0];
                            rgba[i + 1] = avg[1];
                            rgba[i + 2] = avg[2];
                        }
                    }
                    bx += block;
                }
                by += block;
            }
        }
    }
}

pub(crate) fn composite_cvcap_frame(
    src_rgba: &[u8],
    src_w: u32,
    src_h: u32,
    out_w: u32,
    out_h: u32,
    recipe: &EditRecipe,
    pose: &Pose,
    src_ms: u64,
) -> Vec<u8> {
    let mut canvas = vec![0u8; (out_w as usize) * (out_h as usize) * 4];
    let (bg_from, bg_to) = if recipe.frame.background.kind == "solid" {
        let c = parse_hex_rgb(recipe.frame.background.color.as_deref(), [19, 21, 26]);
        (c, c)
    } else {
        (
            parse_hex_rgb(recipe.frame.background.from.as_deref(), [22, 27, 38]),
            parse_hex_rgb(recipe.frame.background.to.as_deref(), [11, 13, 18]),
        )
    };

    for y in 0..out_h {
        let t = y as f64 / (out_h.max(1) as f64);
        let r = (bg_from[0] as f64 + (bg_to[0] as f64 - bg_from[0] as f64) * t).round() as u8;
        let g = (bg_from[1] as f64 + (bg_to[1] as f64 - bg_from[1] as f64) * t).round() as u8;
        let b = (bg_from[2] as f64 + (bg_to[2] as f64 - bg_from[2] as f64) * t).round() as u8;
        let row = (y as usize) * (out_w as usize) * 4;
        for x in 0..(out_w as usize) {
            let i = row + x * 4;
            canvas[i] = r;
            canvas[i + 1] = g;
            canvas[i + 2] = b;
            canvas[i + 3] = 255;
        }
    }

    let pad = (recipe.frame.padding as f64 * (out_w as f64 / 1280.0)).round() as i32;
    let inner_w = (out_w as i32 - pad * 2).max(64) as f64;
    let inner_h = (out_h as i32 - pad * 2).max(64) as f64;
    let fit = (inner_w / src_w as f64).min(inner_h / src_h as f64);
    let draw_w = (src_w as f64 * fit).round() as i32;
    let draw_h = (src_h as f64 * fit).round() as i32;
    let ox = ((out_w as i32 - draw_w) / 2).max(0);
    let oy = ((out_h as i32 - draw_h) / 2).max(0);
    let radius = (recipe.frame.radius as f64 * (out_w as f64 / 1280.0)).max(0.0);

    let (fx, fy, zoom) = (pose.fx, pose.fy, pose.scale);
    let cursor = &pose.cursor;
    let mut work_src = std::borrow::Cow::Borrowed(src_rgba);
    if recipe
        .redactions
        .iter()
        .any(|r| r.start_ms <= src_ms && src_ms <= r.end_ms)
    {
        apply_redactions_rgba(work_src.to_mut(), src_w, src_h, recipe, src_ms);
    }

    let view_w = src_w as f64 / zoom;
    let view_h = src_h as f64 / zoom;
    let vx0 = (fx * src_w as f64 - view_w * 0.5).clamp(0.0, (src_w as f64 - view_w).max(0.0));
    let vy0 = (fy * src_h as f64 - view_h * 0.5).clamp(0.0, (src_h as f64 - view_h).max(0.0));

    for dy in 0..draw_h {
        let py = oy + dy;
        if py < 0 || py >= out_h as i32 {
            continue;
        }
        let sy = ((vy0 + (dy as f64 / draw_h as f64) * view_h) as i32).clamp(0, src_h as i32 - 1)
            as usize;
        for dx in 0..draw_w {
            if !inside_rounded_rect(dx as f64, dy as f64, draw_w as f64, draw_h as f64, radius) {
                continue;
            }
            let px = ox + dx;
            if px < 0 || px >= out_w as i32 {
                continue;
            }
            let sx = ((vx0 + (dx as f64 / draw_w as f64) * view_w) as i32)
                .clamp(0, src_w as i32 - 1) as usize;
            let si = (sy * (src_w as usize) + sx) * 4;
            let di = ((py as usize) * (out_w as usize) + (px as usize)) * 4;
            canvas[di] = work_src[si];
            canvas[di + 1] = work_src[si + 1];
            canvas[di + 2] = work_src[si + 2];
            canvas[di + 3] = 255;
        }
    }

    // Draw crisp synthetic vector pointer over composite frame
    if cursor.visible {
        let src_cx = cursor.nx * src_w as f64;
        let src_cy = cursor.ny * src_h as f64;
        let cx = ox as f64 + ((src_cx - vx0) / view_w) * draw_w as f64;
        let cy = oy as f64 + ((src_cy - vy0) / view_h) * draw_h as f64;
        let size =
            (20.0 * pose.press * recipe.cursor.scale * (out_w as f64 / 1280.0)).round() as i32;
        draw_pointer_triangle(
            &mut canvas,
            out_w,
            out_h,
            cx.round() as i32,
            cy.round() as i32,
            size,
            pose.tilt,
            cursor.down,
        );
    }

    canvas
}

fn inside_rounded_rect(x: f64, y: f64, w: f64, h: f64, r: f64) -> bool {
    if r <= 0.5 {
        return true;
    }
    let rx = if x < r {
        r - x
    } else if x > w - r {
        x - (w - r)
    } else {
        0.0
    };
    let ry = if y < r {
        r - y
    } else if y > h - r {
        y - (h - r)
    } else {
        0.0
    };
    rx * rx + ry * ry <= r * r
}

fn draw_pointer_triangle(
    canvas: &mut [u8],
    w: u32,
    h: u32,
    cx: i32,
    cy: i32,
    size: i32,
    tilt: f64,
    down: bool,
) {
    let s = size.max(8);
    for dy in 0..=s {
        let max_dx = ((dy as f64) * 0.65).round() as i32;
        for dx in 0..=max_dx {
            let px = cx + (dx as f64 * tilt.cos() - dy as f64 * tilt.sin()).round() as i32;
            let py = cy + (dy as f64 * tilt.cos() + dx as f64 * tilt.sin()).round() as i32;
            if px < 0 || py < 0 || px >= w as i32 || py >= h as i32 {
                continue;
            }
            let is_border = dx == 0 || dx == max_dx || dy == s;
            let i = ((py as usize) * (w as usize) + (px as usize)) * 4;
            if is_border {
                canvas[i] = 15;
                canvas[i + 1] = 23;
                canvas[i + 2] = 42;
            } else if down {
                canvas[i] = 56;
                canvas[i + 1] = 189;
                canvas[i + 2] = 248;
            } else {
                canvas[i] = 255;
                canvas[i + 1] = 255;
                canvas[i + 2] = 255;
            }
        }
    }
}

struct FrameSource<'a> {
    reader: &'a mut CvcapReader,
    recipe: &'a EditRecipe,
    spans: &'a [TimelineSpan],
    fps: u32,
    size: (u32, u32),
    motion: Motion<'a>,
    camera_path: Option<PathBuf>,
    camera: crate::gpu::pip::Camera,
    previous: Option<Pose>,
    previous_end: u64,
    track_changes: bool,
}

impl<'a> FrameSource<'a> {
    fn new(
        package: &Path,
        reader: &'a mut CvcapReader,
        recipe: &'a EditRecipe,
        spans: &'a [TimelineSpan],
        fps: u32,
        size: (u32, u32),
    ) -> Self {
        Self {
            motion: Motion::new(recipe, reader.get_cursor_at(0)),
            camera_path: crate::gpu::pip::track(package, reader.manifest.tracks.camera.as_deref()),
            camera: Default::default(),
            previous: None,
            previous_end: 0,
            track_changes: true,
            reader,
            recipe,
            spans,
            fps,
            size,
        }
    }

    fn sample<T, E>(
        &mut self,
        index: u64,
        fatal: impl Fn(String) -> E,
        render: impl FnOnce(Scene<'_>) -> Result<T, E>,
    ) -> Result<T, E> {
        let output_ms = index as f64 * 1000.0 / self.fps as f64;
        let span = &self.spans[self
            .spans
            .partition_point(|s| s.out_end_ms as f64 <= output_ms)];
        let ms = span.source_time_ms(output_ms);
        let frame = if self.track_changes {
            self.reader.get_frame_update_at(ms as u32)
        } else {
            self.reader.get_frame_shared_at(ms as u32).map(Into::into)
        }
        .map_err(&fatal)?;
        let pose = self.motion.sample(ms, |t| self.reader.get_cursor_at(t));
        if span.src_start_ms > self.previous_end {
            self.previous = None;
        }
        self.previous_end = span.src_end_ms;
        let pip = self
            .camera
            .layer(self.camera_path.as_deref(), self.recipe, ms, self.size)
            .map_err(fatal)?;
        let result = render(Scene {
            frame: &frame,
            recipe: self.recipe,
            pose: &pose,
            previous: self.previous.as_ref().unwrap_or(&pose),
            ms,
            events: self.reader.events(),
            pip: pip.as_ref(),
        })?;
        self.previous = Some(pose);
        Ok(result)
    }
}

/// Submit the edited video track as RGBA8 frames on a native D3D11 context.
/// Does not mux audio or create a file. Returns the drained frame count.
/// Errors stop this stream, without replaying frames already seen by the sink.
#[cfg(windows)]
pub fn render_cvcap_to_d3d11(
    package: &Path,
    opts: &Mp4ExportOptions,
    mut consume: impl FnMut(D3d11Frame<'_>) -> Result<(), String>,
) -> Result<u64, String> {
    let mut reader = CvcapReader::open(package, 4)?;
    let recipe = reader.get_edit_recipe()?;
    let output = target_dimensions(&recipe.aspect_ratio, &opts.resolution);
    let fps = if opts.fps == 60 { 60 } else { 30 };
    let video = &reader.manifest.video;
    let spans = build_timeline_spans(&recipe, video.duration_ms);
    let count = frame_count(&spans, fps)?;
    let mut renderer =
        crate::gpu::d3d11_interop::Renderer::new((video.width, video.height), output)?;
    let mut source = FrameSource::new(package, &mut reader, &recipe, &spans, fps, output);
    let result = (0..count).try_for_each(|index| {
        source.sample(index, std::convert::identity, |scene| {
            renderer.render(scene, &mut consume)
        })
    });
    let drained = renderer.finish();
    result.and(drained)
}

fn write_frames(
    package: &Path,
    writer: &mut (impl Write + Send),
    reader: &mut CvcapReader,
    recipe: &EditRecipe,
    spans: &[TimelineSpan],
    fps: u32,
    frame_count: u64,
    (out_w, out_h): (u32, u32),
) -> Result<(), String> {
    use frame_pipe::Failure::{Fatal, Gpu};

    let src_w = reader.manifest.video.width;
    let src_h = reader.manifest.video.height;
    let mut source = FrameSource::new(package, reader, recipe, spans, fps, (out_w, out_h));
    let gpu = if std::env::var("CLICKCAPTURE_COMPOSITOR").as_deref() == Ok("cpu") {
        None
    } else {
        crate::gpu::pipeline::Compositor::new((src_w, src_h), (out_w, out_h))
            .map_err(|e| eprintln!("GPU disabled: {e}"))
            .ok()
    };
    let written = if let Some(mut gpu) = gpu {
        let first = gpu.take_readback()?;
        let second = if frame_count > 1
            && std::env::var("CLICKCAPTURE_GPU_READBACK").as_deref() != Ok("sync")
        {
            gpu.take_readback()
                .map_err(|e| eprintln!("Using synchronous GPU readback: {e}"))
                .ok()
        } else {
            None
        };
        #[cfg(test)]
        eprintln!(
            "ClickCapture readback buffers={}",
            1 + usize::from(second.is_some())
        );
        let written = frame_pipe::run(
            frame_count,
            first,
            second,
            |index, slot| source.sample(index, Fatal, |scene| gpu.submit(slot, scene).map_err(Gpu)),
            |pending| {
                let (slot, result) = pending
                    .consume(|rgba| writer.write_all(&rgba))
                    .map_err(Gpu)?;
                // A partial pipe write cannot be replayed without shifting frame boundaries.
                result.map_err(|e| Fatal(e.to_string()))?;
                Ok(slot)
            },
        )?;
        #[cfg(test)]
        eprintln!("ClickCapture {:?}, written={written}", gpu.transfers);
        written
    } else {
        0
    };

    // A failed map can lag the decoder by a frame. Seek all source-clock
    // inputs back to the first unwritten frame without pinning RGBA snapshots.
    source.track_changes = false;
    let mut text = crate::gpu::text_glyphon::Text::default();
    for index in written..frame_count {
        source.sample(index, std::convert::identity, |scene| {
            let mut frame = composite_cvcap_frame(
                scene.frame.rgba(),
                src_w,
                src_h,
                out_w,
                out_h,
                recipe,
                scene.pose,
                scene.ms,
            );
            if let Some(layer) = scene.pip {
                layer.draw(&mut frame, (out_w, out_h));
            }
            let layout = text.layout(recipe, scene.events, scene.ms, out_w, out_h);
            text.cpu(&mut frame, out_w, out_h, &layout);
            writer.write_all(&frame).map_err(|e| e.to_string())
        })?;
    }
    Ok(())
}

fn frame_count(spans: &[TimelineSpan], fps: u32) -> Result<u64, String> {
    let duration_ms = spans
        .last()
        .ok_or("No source video remaining after cuts.")?
        .out_end_ms;
    Ok((duration_ms * fps as u64).div_ceil(1000))
}

fn pipe_frames(
    package: &Path,
    cmd: &mut Command,
    reader: &mut CvcapReader,
    recipe: &EditRecipe,
    spans: &[TimelineSpan],
    fps: u32,
    (out_w, out_h): (u32, u32),
) -> Result<(), String> {
    let frame_count = frame_count(spans, fps)?;
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn FFmpeg: {e}"))?;
    let mut stdin = child.stdin.take().ok_or("Missing FFmpeg stdin")?;
    // Drain diagnostics concurrently so a full error pipe cannot block frame writes.
    let mut stderr = child.stderr.take().ok_or("Missing FFmpeg stderr")?;
    let diagnostics = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = std::io::Read::read_to_end(&mut stderr, &mut buf);
        String::from_utf8_lossy(&buf).trim().to_owned()
    });
    let result = write_frames(
        package,
        &mut stdin,
        reader,
        recipe,
        spans,
        fps,
        frame_count,
        (out_w, out_h),
    );
    drop(stdin);
    let status = child.wait().map_err(|e| e.to_string())?;
    let message = diagnostics.join().unwrap_or_default();
    if !status.success() {
        let detail = result.err().unwrap_or_default();
        return Err(format!(
            "FFmpeg export failed ({status}): {message} {detail}"
        ));
    }
    result
}

pub fn export_cvcap_to_mp4(
    cvcap_dir: &Path,
    output_mp4: &Path,
    opts: &Mp4ExportOptions,
) -> Result<PathBuf, String> {
    // Exports advance in timeline order. A 64-frame cache would retain ~2 GiB at 4K.
    let mut reader = CvcapReader::open(cvcap_dir, 4)?;
    let recipe = reader.get_edit_recipe()?;
    let (out_w, out_h) = target_dimensions(&recipe.aspect_ratio, &opts.resolution);
    let fps = if opts.fps == 60 { 60 } else { 30 };
    let timeline_spans = build_timeline_spans(&recipe, reader.manifest.video.duration_ms);
    if timeline_spans.is_empty() {
        return Err("MP4 export has no source video remaining after cuts.".to_string());
    }
    if let Some(parent) = output_mp4.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }

    let size_arg = format!("{out_w}x{out_h}");
    let fps_arg = fps.to_string();

    let mic_path = reader
        .manifest
        .tracks
        .mic_audio
        .as_deref()
        .map(|rel| cvcap_dir.join(rel))
        .filter(|p| p.is_file());
    let sys_path = reader
        .manifest
        .tracks
        .system_audio
        .as_deref()
        .map(|rel| cvcap_dir.join(rel))
        .filter(|p| p.is_file());

    let mut inputs = Vec::new();
    if let Some(mic) = mic_path.as_deref() {
        inputs.push((mic, recipe.audio.mic_volume));
    }
    if let Some(sys) = sys_path.as_deref() {
        inputs.push((sys, recipe.audio.system_volume));
    }
    #[cfg(windows)]
    if let mode @ ("mf" | "mf-strict") = encoder_preference().as_str() {
        // The file picker can initialize the UI thread as STA. Keep MF in its own MTA.
        let result = std::thread::scope(|scope| {
            scope
                .spawn(|| {
                    media_foundation::export(
                        cvcap_dir,
                        output_mp4,
                        opts,
                        (out_w, out_h),
                        fps,
                        &timeline_spans,
                        &inputs,
                    )
                })
                .join()
                .map_err(|_| "Media Foundation worker stopped".to_owned())?
        });
        match result {
            Ok(()) => return Ok(output_mp4.to_owned()),
            Err(e) if mode == "mf-strict" => return Err(e),
            Err(e) => eprintln!("Media Foundation export failed ({e}), restarting with FFmpeg"),
        }
    }
    let ffmpeg = resolve_ffmpeg_binary().ok_or_else(|| {
        "FFmpeg not found. Install FFmpeg or set CLICKVIDEO_FFMPEG_PATH.".to_string()
    })?;
    let mut cmd = Command::new(&ffmpeg);
    cmd.args([
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgba",
        "-s",
        &size_arg,
        "-r",
        &fps_arg,
        "-i",
        "pipe:0",
    ]);
    let edited = timeline_spans.iter().any(|s| s.rate != 1.0) || !recipe.cuts.is_empty();
    let mix = if !inputs.is_empty()
        && edited
        && std::env::var("CLICKCAPTURE_AUDIO_STRETCH").as_deref() != Ok("ffmpeg")
    {
        crate::audio_stretch::prepare(&timeline_spans, &inputs)
            .map_err(|e| eprintln!("Using FFmpeg for audio: {e}"))
            .ok()
    } else {
        None
    };
    let mut filter_script = None;
    if let Some(track) = &mix {
        cmd.args(["-f", "f32le", "-ar", "48000", "-ac", "2", "-i"])
            .arg(track.path())
            .args(["-map", "0:v:0", "-map", "1:a:0", "-c:a", "aac"]);
    } else {
        let mut audio_tracks = Vec::new();
        for (path, volume) in inputs {
            cmd.arg("-i").arg(path);
            audio_tracks.push((audio_tracks.len() + 1, volume));
        }
        if let Some(filter) = build_audio_filter_complex(&timeline_spans, &audio_tracks) {
            // Keep long edits below the Windows command-line length limit.
            if filter.len() > 16000 {
                let mut file = tempfile::NamedTempFile::new().map_err(|e| e.to_string())?;
                file.write_all(filter.as_bytes())
                    .map_err(|e| e.to_string())?;
                cmd.arg("-filter_complex_script").arg(file.path());
                filter_script = Some(file);
            } else {
                cmd.arg("-filter_complex").arg(filter);
            }
            cmd.args(["-map", "0:v:0", "-map", "[aout]", "-c:a", "aac"]);
        }
    }
    let selected = select_encoder(&ffmpeg, (out_w, out_h), fps)?;
    cmd.args(mp4_video_encoder_args(selected, (out_w, out_h)))
        .arg(output_mp4);
    pipe_frames(
        cvcap_dir,
        &mut cmd,
        &mut reader,
        &recipe,
        &timeline_spans,
        fps,
        (out_w, out_h),
    )?;
    drop(filter_script);
    Ok(output_mp4.to_path_buf())
}

pub fn export_cvcap_to_gif(cvcap_dir: &Path, output_gif: &Path) -> Result<PathBuf, String> {
    let ffmpeg =
        resolve_ffmpeg_binary().ok_or_else(|| "FFmpeg not found for GIF export.".to_string())?;
    let mut reader = CvcapReader::open(cvcap_dir, 4)?;
    let recipe = reader.get_edit_recipe()?;
    let (out_w, out_h) = match recipe.aspect_ratio.as_str() {
        "9:16" => (540, 960),
        "1:1" => (720, 720),
        _ => (960, 540),
    };
    let size_arg = format!("{out_w}x{out_h}");
    let fps = 15u32;
    let spans = build_timeline_spans(&recipe, reader.manifest.video.duration_ms);

    if let Some(parent) = output_gif.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }

    let mut cmd = Command::new(&ffmpeg);
    cmd.args([
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgba",
        "-s",
        &size_arg,
        "-r",
        "15",
        "-i",
        "pipe:0",
        "-vf",
        "split[s0][s1];[s0]palettegen=max_colors=256[p];[s1][p]paletteuse=dither=bayer",
    ])
    .arg(output_gif);
    pipe_frames(
        cvcap_dir,
        &mut cmd,
        &mut reader,
        &recipe,
        &spans,
        fps,
        (out_w, out_h),
    )?;
    Ok(output_gif.to_path_buf())
}

#[cfg(test)]
mod tests {
    use super::*;
    use cvcap::{CursorSample, CutEntry, CvcapWriter, CvcapWriterConfig, SpeedRamp, TileEncoding};
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn release_encoder_selection_never_falls_back_to_x264() {
        let hardware = ["h264_nvenc", "h264_qsv", "h264_amf"];
        assert_eq!(
            encoder_candidates("auto", &hardware, false),
            ["h264_nvenc", "h264_qsv", "h264_amf", "libopenh264"]
        );
        assert_eq!(
            encoder_candidates("h264_qsv", &hardware, false),
            ["h264_qsv", "libopenh264"]
        );
        for preference in ["libx264", "off", "0", "libopenh264", "unknown"] {
            assert_eq!(
                encoder_candidates(preference, &hardware, false),
                ["libopenh264"]
            );
        }
        assert_eq!(encoder_candidates("libx264", &hardware, true), ["libx264"]);
        assert_eq!(
            encoder_candidates("auto", &[], true),
            ["libopenh264", "libx264"]
        );
    }

    #[test]
    fn openh264_uses_baseline_and_resolution_specific_rate_control() {
        for aspect in ["16:9", "9:16", "1:1"] {
            for (resolution, target) in [("1080p", "12M"), ("4k", "35M")] {
                let args =
                    mp4_video_encoder_args("libopenh264", target_dimensions(aspect, resolution));
                assert!(args
                    .windows(2)
                    .any(|pair| pair == ["-profile:v", "constrained_baseline"]));
                assert!(args.windows(2).any(|pair| pair == ["-rc_mode", "bitrate"]));
                assert!(args.windows(2).any(|pair| pair == ["-b:v", target]));
                assert!(args.iter().any(|arg| arg == "-maxrate"));
                assert!(args.iter().any(|arg| arg == "-bufsize"));
                assert!(!args.iter().any(|arg| arg == "-crf"));
            }
        }
    }

    #[test]
    fn cpu_gaussian_is_symmetric_and_scissored() {
        let mut image: Vec<u8> = (0..10000)
            .flat_map(|i| {
                if i % 100 < 50 {
                    [0u8, 0, 0, 255]
                } else {
                    [255u8; 4]
                }
            })
            .collect();
        blur_region(&mut image, 100, [25, 25, 75, 75]);
        let pixel = |x: usize, y: usize| image[(100 * y + x) * 4];
        assert_eq!(pixel(50, 24), 255);
        assert!(pixel(49, 50) > 80 && pixel(49, 50) < 128);
        assert_eq!(pixel(49, 50) + pixel(50, 50), 255);
    }

    #[test]
    fn partial_frame_write_is_fatal_and_never_retried() {
        const STRIDE: usize = 128 * 72 * 4;
        struct ShortPipe {
            bytes: usize,
            failed: bool,
        }
        impl Write for ShortPipe {
            fn write(&mut self, input: &[u8]) -> std::io::Result<usize> {
                assert!(
                    !self.failed,
                    "writing after a partial frame corrupts the stream"
                );
                let n = input.len().min(STRIDE + STRIDE / 2 - self.bytes);
                if n == 0 {
                    self.failed = true;
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::BrokenPipe,
                        "short pipe",
                    ));
                }
                self.bytes += n;
                Ok(n)
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("broken-pipe.cvcap");
        let mut writer = CvcapWriter::create(
            &dir,
            CvcapWriterConfig {
                width: 128,
                height: 72,
                ..Default::default()
            },
        )
        .unwrap();
        writer.write_frame_rgba(0, &vec![255; STRIDE]).unwrap();
        writer.finish(Some(100), false).unwrap();
        let mut reader = CvcapReader::open(&dir, 4).unwrap();
        let recipe = reader.get_edit_recipe().unwrap();
        let spans = build_timeline_spans(&recipe, 100);
        let mut pipe = ShortPipe {
            bytes: 0,
            failed: false,
        };
        let result = write_frames(
            &dir,
            &mut pipe,
            &mut reader,
            &recipe,
            &spans,
            30,
            3,
            (128, 72),
        );
        assert_eq!(result, Err("short pipe".into()));
        assert_eq!(pipe.bytes, STRIDE + STRIDE / 2);
        assert!(pipe.failed);
    }

    #[test]
    fn queued_copies_keep_each_frames_masks_text_and_camera() {
        use crate::gpu::{
            pip::{Layer, SIDE},
            pipeline::Compositor,
        };
        use cvcap::{FrameUpdate, RedactionEntry};
        use frame_pipe::Failure::Fatal;
        use std::sync::Arc;
        let size = (321, 180);
        let mut gpu = match Compositor::new(size, size) {
            Ok(gpu) => gpu,
            Err(e) if e.contains("Adapter unavailable") => return,
            Err(e) => panic!("{e}"),
        };
        let mut recipe = EditRecipe::default();
        recipe.frame.padding = 0;
        recipe.frame.radius = 0;
        recipe.redactions.push(RedactionEntry {
            id: "mask".into(),
            mode: "solid".into(),
            start_ms: 50,
            end_ms: 130,
            x: 0.4,
            y: 0.4,
            w: 0.2,
            h: 0.2,
        });
        recipe.captions.cues = vec![
            serde_json::json!({"word":"First","startMs":0,"endMs":70}),
            serde_json::json!({"word":"Second","startMs":70,"endMs":160}),
        ];
        let pose = Pose {
            fx: 0.5,
            fy: 0.5,
            scale: 1.0,
            press: 1.0,
            tilt: 0.0,
            cursor: CursorSample {
                t: 0,
                nx: 0.5,
                ny: 0.5,
                visible: false,
                shape: "arrow".into(),
                down: false,
            },
        };
        let source = FrameUpdate::from(Arc::new([210, 210, 210, 255].repeat(321 * 180)));
        let mut render = |queued: bool| {
            let mut output = vec![];
            let first = gpu.take_readback().unwrap();
            let second = queued.then(|| gpu.take_readback().unwrap());
            let written = frame_pipe::run(
                5,
                first,
                second,
                |i, slot| {
                    let pixels = [30 + i as u8 * 40, 80, 85, 255].repeat(SIDE.pow(2) as usize);
                    let camera = Layer {
                        frame_index: i,
                        masked: false,
                        rgba: &pixels,
                        rect: [40.0, 40.0, 60.0, 30.0],
                    };
                    gpu.submit(
                        slot,
                        Scene {
                            frame: &source,
                            recipe: &recipe,
                            pose: &pose,
                            previous: &pose,
                            ms: i * 40,
                            events: &[],
                            pip: Some(&camera),
                        },
                    )
                    .map_err(Fatal)
                },
                |pending| {
                    let (slot, rgba) = pending.consume(|p| p.into_owned()).map_err(Fatal)?;
                    output.push(rgba);
                    Ok(slot)
                },
            )
            .unwrap();
            assert_eq!(written, 5);
            output
        };
        let reference = render(false);
        let actual = render(true);
        assert_eq!(actual.len(), 5);
        // Only the captions reach the bottom fifth. Check both the word
        // change and the end of highlighting, independent of font metrics.
        let bottom = 144 * 321 * 4;
        assert!(actual[0][bottom..] != actual[2][bottom..]);
        assert!(actual[2][bottom..] != actual[4][bottom..]);
        for (i, frame) in actual.iter().enumerate() {
            assert!(
                frame == &reference[i],
                "queued frame {i} differs from synchronous copy"
            );
            assert_eq!(frame[(40 * 321 + 40) * 4], 30 + i as u8 * 40);
            assert_eq!(
                frame[(90 * 321 + 160) * 4],
                if matches!(i, 2 | 3) { 15 } else { 210 }
            );
        }
    }

    #[test]
    fn exports_cvcap_package_to_single_pass_mp4() {
        if resolve_ffmpeg_binary().is_none() {
            return;
        }
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("clickcapture-export-{nanos}"));
        let pkg = root.join("sample.cvcap");
        let mut w = CvcapWriter::create(
            &pkg,
            CvcapWriterConfig {
                id: "exp_test".to_string(),
                width: 160,
                height: 90,
                nominal_fps: 30,
                encoding: TileEncoding::Qoi,
                ..Default::default()
            },
        )
        .unwrap();
        let mut frame = vec![0u8; 160 * 90 * 4];
        for px in frame.chunks_exact_mut(4) {
            px[0] = 36;
            px[1] = 128;
            px[2] = 220;
            px[3] = 255;
        }
        w.write_frame_rgba(0, &frame).unwrap();
        w.write_frame_rgba(500, &frame).unwrap();
        w.push_cursor(CursorSample {
            t: 0,
            nx: 0.4,
            ny: 0.5,
            visible: true,
            shape: "arrow".to_string(),
            down: false,
        });
        w.finish(Some(1000), false).unwrap();

        let out_mp4 = root.join("exports/demo.mp4");
        export_cvcap_to_mp4(
            &pkg,
            &out_mp4,
            &Mp4ExportOptions {
                resolution: "1080p".to_string(),
                fps: 30,
            },
        )
        .unwrap();
        let bytes = std::fs::read(&out_mp4).unwrap();
        assert!(bytes.len() > 256);
        assert!(bytes.windows(4).any(|w| w == b"ftyp"));
        let gif = root.join("exports/demo.gif");
        export_cvcap_to_gif(&pkg, &gif).unwrap();
        assert!(std::fs::read(gif).unwrap().starts_with(b"GIF8"));
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    #[ignore = "Opt-in 4K60 wall-clock benchmark; requires FFmpeg and a physical GPU"]
    fn benchmark_4k60_export() {
        run_4k60_export(false, false);
    }

    #[test]
    #[ignore = "Opt-in changing 4K60 screen and hardware upload benchmark"]
    fn benchmark_dynamic_4k60_export() {
        run_4k60_export(true, false);
    }

    #[test]
    #[ignore = "4K FFV1 switching, decode and complete MP4 output"]
    fn benchmark_mixed_4k60_export() {
        run_4k60_export(true, true);
    }

    fn run_4k60_export(dynamic: bool, mixed: bool) {
        let root = tempfile::tempdir().unwrap();
        let pkg = root.path().join("sample.cvcap");
        let mut writer = CvcapWriter::create(
            &pkg,
            CvcapWriterConfig {
                id: "bench".into(),
                width: 3840,
                height: 2160,
                nominal_fps: 60,
                encoding: if dynamic {
                    TileEncoding::Zpng
                } else {
                    TileEncoding::Qoi
                },
                ..Default::default()
            },
        )
        .unwrap();
        let mut frame = vec![0; 3840 * 2160 * 4];
        for (i, p) in frame.chunks_exact_mut(4).enumerate() {
            let x = i % 3840;
            let y = i / 3840;
            p.copy_from_slice(&[
                (x / 16) as u8,
                (y / 10) as u8,
                if y % 30 < 4 { 230 } else { 55 },
                255,
            ]);
        }
        if mixed {
            writer
                .enable_ffv1(resolve_ffmpeg_binary().unwrap(), false)
                .unwrap();
        }
        writer.write_frame_rgba(0, &frame).unwrap();
        if mixed {
            let mut inverted = frame.clone();
            for pixel in inverted.chunks_exact_mut(4) {
                pixel[1] = 255 - pixel[1];
            }
            // Two separate high-motion bursts with skipped frames between.
            for index in 1..60 {
                let other = matches!(index, 1..=16 | 31..=48) && index % 2 == 1;
                writer
                    .write_frame_rgba(
                        (index * 1000 + 30) / 60,
                        if other { &inverted } else { &frame },
                    )
                    .unwrap();
            }
        } else if dynamic {
            let area = cvcap::DirtyRect {
                x: 1536,
                y: 896,
                width: 512,
                height: 256,
            };
            for index in 1..60 {
                for y in area.y..area.y + area.height {
                    let start = ((y * 3840 + area.x) * 4) as usize;
                    let row = &mut frame[start..start + area.width as usize * 4];
                    let value = if (y + index * 5) % 32 < 10 { 230 } else { 35 };
                    for p in row.chunks_exact_mut(4) {
                        p[1] = value;
                    }
                }
                let kind = writer
                    .write_frame_rgba_with_dirty_regions(
                        (index * 1000 + 30) / 60,
                        &frame,
                        Some(&[area]),
                    )
                    .unwrap();
                assert_eq!(kind, cvcap::FrameKind::DeltaTiles);
            }
        }
        writer.push_cursor(CursorSample {
            t: 0,
            nx: 0.3,
            ny: 0.3,
            visible: true,
            down: false,
            shape: "arrow".into(),
        });
        writer.push_cursor(CursorSample {
            t: 1000,
            nx: 0.7,
            ny: 0.7,
            visible: true,
            down: false,
            shape: "arrow".into(),
        });
        writer.edit_recipe_mut().zooms.push(cvcap::ZoomEntry {
            id: "bench".into(),
            start_ms: 100,
            end_ms: 750,
            fx: 0.7,
            fy: 0.6,
            scale: 1.6,
            source: "manual".into(),
            focus_points: vec![],
            locked: None,
        });
        writer.finish(Some(1000), false).unwrap();
        if mixed {
            let mut reader = CvcapReader::open(&pkg, 4).unwrap();
            assert_eq!(reader.manifest.video.encoding, "mkv-ffv1");
            let start = std::time::Instant::now();
            for i in [59, 9, 8, 0, 16, 33, 40, 47, 17] {
                let raw = reader.get_frame_shared_at((i * 1000 + 30) / 60).unwrap();
                let other = matches!(i, 1..=16 | 31..=48) && i % 2 == 1;
                assert_eq!(raw[1], if other { 255 } else { 0 });
            }
            eprintln!("4K mixed 9 jumps: {:?}", start.elapsed());
        }
        let output = root.path().join("out.mp4");
        let start = std::time::Instant::now();
        export_cvcap_to_mp4(
            &pkg,
            &output,
            &Mp4ExportOptions {
                resolution: "4k".into(),
                fps: 60,
            },
        )
        .unwrap();
        eprintln!(
            "4K60 dynamic={dynamic}, elapsed={:?}, bytes={}, compositor={:?}",
            start.elapsed(),
            output.metadata().unwrap().len(),
            std::env::var("CLICKCAPTURE_COMPOSITOR")
        );
        let info = Command::new("ffprobe")
            .args([
                "-v",
                "error",
                "-select_streams",
                "v:0",
                "-show_entries",
                "stream=width,height,nb_frames",
                "-of",
                "csv=p=0",
            ])
            .arg(&output)
            .output()
            .unwrap();
        assert_eq!(String::from_utf8_lossy(&info.stdout).trim(), "3840,2160,60");
        // Check decoded frame order outside the timed interval. Compare the
        // digest between runs using the same encoder, adapter and driver.
        let frames = Command::new(resolve_ffmpeg_binary().unwrap())
            .args(["-v", "error", "-i"])
            .arg(output)
            .args(["-an", "-pix_fmt", "yuv420p", "-f", "framemd5", "pipe:1"])
            .output()
            .unwrap();
        assert!(
            frames.status.success(),
            "{}",
            String::from_utf8_lossy(&frames.stderr)
        );
        use sha2::{Digest, Sha256};
        let rows = String::from_utf8(frames.stdout).unwrap();
        let mut digest = Sha256::new();
        let mut count = 0;
        for row in rows.lines().filter(|line| !line.starts_with('#')) {
            let fields: Vec<_> = row.split(',').map(str::trim).collect();
            assert_eq!(fields[2].parse::<usize>().unwrap(), count);
            digest.update(fields[5].as_bytes());
            count += 1;
        }
        assert_eq!(count, 60);
        let hex: String = digest
            .finalize()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        eprintln!("4K60 ordered framemd5 SHA-256: {hex}");
    }

    #[test]
    fn rounds_cumulative_time_and_rejects_empty_edits() {
        let mut recipe = EditRecipe::default();
        for i in 0..300 {
            recipe.speed_ramps.push(SpeedRamp {
                id: i.to_string(),
                start_ms: i * 100,
                end_ms: i * 100 + 100,
                rate: if i % 2 == 0 { 3.0 } else { 1.0 },
            });
        }
        let spans = build_timeline_spans(&recipe, 30000);
        assert_eq!(spans.last().unwrap().out_end_ms, 20000);
        recipe.cuts.push(CutEntry {
            id: "all".into(),
            start_ms: 0,
            end_ms: 30000,
            reason: String::new(),
        });
        assert!(build_timeline_spans(&recipe, 30000).is_empty());
    }

    fn test_sine_wave_wav(start_ms: u64, end_ms: u64) -> Vec<u8> {
        let sample_rate = 48_000u32;
        let sample_count = sample_rate as usize;
        let data_bytes = (sample_count * 4) as u32;
        let mut wav = Vec::with_capacity(data_bytes as usize + 44);
        wav.extend_from_slice(b"RIFF");
        wav.extend_from_slice(&(data_bytes + 36).to_le_bytes());
        wav.extend_from_slice(b"WAVEfmt ");
        wav.extend_from_slice(&16u32.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes());
        wav.extend_from_slice(&2u16.to_le_bytes());
        wav.extend_from_slice(&sample_rate.to_le_bytes());
        wav.extend_from_slice(&(sample_rate * 4).to_le_bytes());
        wav.extend_from_slice(&4u16.to_le_bytes());
        wav.extend_from_slice(&16u16.to_le_bytes());
        wav.extend_from_slice(b"data");
        wav.extend_from_slice(&data_bytes.to_le_bytes());
        for sample_index in 0..sample_count {
            let time_ms = sample_index as u64 * 1000 / sample_rate as u64;
            let sample = if (start_ms..end_ms).contains(&time_ms) {
                (i16::MAX as f64
                    * 0.5
                    * (std::f64::consts::TAU * 1000.0 * sample_index as f64 / sample_rate as f64)
                        .sin()) as i16
            } else {
                0
            };
            wav.extend_from_slice(&sample.to_le_bytes());
            wav.extend_from_slice(&sample.to_le_bytes());
        }
        wav
    }

    fn fixture_recipe_with_cut_and_speed_ramp() -> EditRecipe {
        let mut recipe = EditRecipe::default();
        recipe.cuts = vec![
            CutEntry {
                id: "cut_a".to_string(),
                start_ms: 250,
                end_ms: 375,
                reason: "remove silence".to_string(),
            },
            CutEntry {
                id: "cut_b".to_string(),
                start_ms: 350,
                end_ms: 500,
                reason: "remove silence".to_string(),
            },
        ];
        recipe.speed_ramps = vec![SpeedRamp {
            id: "ramp_2x".to_string(),
            start_ms: 500,
            end_ms: 1000,
            rate: 2.0,
        }];
        recipe
    }

    #[test]
    fn shared_frame_source_resets_motion_history_at_cuts_and_seeks_back_for_cpu() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("edits.cvcap");
        let mut writer = CvcapWriter::create(
            &dir,
            CvcapWriterConfig {
                width: 64,
                height: 64,
                ..Default::default()
            },
        )
        .unwrap();
        for (ms, color) in [(0, 10), (250, 20), (500, 30)] {
            writer
                .write_frame_rgba(ms, &[color, 0, 0, 255].repeat(64 * 64))
                .unwrap();
        }
        writer.finish(Some(1000), false).unwrap();
        let mut reader = CvcapReader::open(&dir, 4).unwrap();
        let recipe = fixture_recipe_with_cut_and_speed_ramp();
        let spans = build_timeline_spans(&recipe, 1000);
        assert_eq!(frame_count(&spans, 60).unwrap(), 30);
        assert!(frame_count(&[], 60).is_err());
        let mut source = FrameSource::new(&dir, &mut reader, &recipe, &spans, 60, (64, 64));
        for (index, ms, color, reset) in [
            (0, 0, 10, true),
            (14, 233, 10, false),
            (15, 500, 30, true),
            (16, 533, 30, false),
            (29, 967, 30, false),
        ] {
            source
                .sample(index, std::convert::identity, |scene| {
                    assert_eq!((scene.ms, scene.frame.rgba()[0]), (ms, color));
                    assert_eq!(std::ptr::eq(scene.pose, scene.previous), reset);
                    Ok(())
                })
                .unwrap();
        }
        source.track_changes = false;
        source
            .sample(14, std::convert::identity, |scene| {
                assert_eq!((scene.ms, scene.frame.rgba()[0]), (233, 10));
                Ok(())
            })
            .unwrap();
    }

    #[test]
    fn camera_package_follows_cuts_and_speed_without_stale_frames() {
        let Some(ffmpeg) = resolve_ffmpeg_binary() else {
            return;
        };
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("test.cvcap");
        let mut writer = CvcapWriter::create(
            &dir,
            CvcapWriterConfig {
                id: "camera".into(),
                width: 160,
                height: 90,
                nominal_fps: 60,
                encoding: TileEncoding::Qoi,
                ..Default::default()
            },
        )
        .unwrap();
        writer
            .write_frame_rgba(0, &[0, 0, 0, 255].repeat(160 * 90))
            .unwrap();
        *writer.edit_recipe_mut() = fixture_recipe_with_cut_and_speed_ramp();
        let temp = || {
            tempfile::Builder::new()
                .suffix(".mp4")
                .tempfile_in(&dir)
                .unwrap()
                .into_temp_path()
        };
        let invalid = temp();
        let invalid_path = invalid.to_path_buf();
        assert!(crate::camera_capture::attach(invalid, &dir, &mut writer).is_err());
        assert!(!invalid_path.exists() && !dir.join("camera.mp4").exists());
        assert!(writer.edit_recipe_mut().camera_pip.is_none());

        let path = temp();
        let encoder = select_encoder(&ffmpeg, (320, 240), 30).unwrap();
        let mut input = Command::new(&ffmpeg)
            .args([
                "-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", "320x240", "-r",
                "30", "-i", "pipe:0", "-an",
            ])
            .args(mp4_video_encoder_args(encoder, (320, 240)))
            .arg(&path)
            .stdin(Stdio::piped())
            .spawn()
            .unwrap();
        // A distinct luminance per frame catches one-frame skips that long
        // colour blocks conceal. Allow for limited-range H.264 rounding.
        let level = |index: usize| 15 + index as u8 * 8;
        for i in 0..30 {
            let v = level(i);
            input
                .stdin
                .as_mut()
                .unwrap()
                .write_all(&[v, v, v, 255].repeat(320 * 240))
                .unwrap();
        }
        assert!(input.wait().unwrap().success());
        crate::camera_capture::attach(path, &dir, &mut writer).unwrap();
        let manifest = writer.finish(Some(1000), false).unwrap();
        assert_eq!(manifest.tracks.camera.as_deref(), Some("camera.mp4"));
        let mut reader = CvcapReader::open(&dir, 4).unwrap();
        let recipe = reader.get_edit_recipe().unwrap();
        assert_eq!(recipe.camera_pip.as_ref().unwrap().enabled, Some(true));
        let spans = build_timeline_spans(&recipe, 1000);
        let raw = root.path().join("frames.rgba");
        let mut cmd = Command::new(ffmpeg);
        cmd.args([
            "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", "160x90", "-r", "60", "-i",
            "pipe:0", "-c:v", "copy", "-f", "rawvideo",
        ])
        .arg(&raw);
        pipe_frames(&dir, &mut cmd, &mut reader, &recipe, &spans, 60, (160, 90)).unwrap();
        let bytes = std::fs::read(raw).unwrap();
        let stride = 160 * 90 * 4;
        assert_eq!(bytes.len(), 30 * stride);
        for index in 0..30 {
            let source = if index < 15 { index / 2 } else { index };
            let pos = stride * index + (72 * 160 + 142) * 4;
            assert!(
                bytes[pos].abs_diff(level(source)) <= 3,
                "frame {index} expected source {source}: {:?}",
                &bytes[pos..pos + 4]
            );
        }
        let mut decoder = crate::gpu::pip::Camera::default();
        let track = dir.join("camera.mp4");
        for index in [19, 1, 28, 2, 0, 29] {
            let ms = (index as u64 * 1000 + 15) / 30;
            let layer = decoder
                .layer(Some(&track), &recipe, ms, (160, 90))
                .unwrap()
                .unwrap();
            assert_eq!(layer.frame_index, index as u64);
            assert!(
                layer.rgba[0].abs_diff(level(index)) <= 3,
                "seek {ms}ms: {}",
                layer.rgba[0]
            );
        }
    }

    #[test]
    fn shared_timeline_merges_cuts_maps_frames_and_keeps_audio_on_the_same_clock() {
        let spans = build_timeline_spans(&fixture_recipe_with_cut_and_speed_ramp(), 1000);
        assert_eq!(spans.len(), 2);
        assert_eq!(
            spans[0],
            TimelineSpan {
                src_start_ms: 0,
                src_end_ms: 250,
                out_start_ms: 0,
                out_end_ms: 250,
                rate: 1.0
            }
        );
        assert_eq!(
            spans[1],
            TimelineSpan {
                src_start_ms: 500,
                src_end_ms: 1000,
                out_start_ms: 250,
                out_end_ms: 500,
                rate: 2.0
            }
        );
        assert_eq!(spans[0].source_time_ms(200.0), 200);
        assert_eq!(spans[1].source_time_ms(300.0), 600);
        assert_eq!(ffmpeg_atempo_chain(3.0), "atempo=2.000000,atempo=1.500000");
        assert_eq!(ffmpeg_atempo_chain(0.25), "atempo=0.500000,atempo=0.500000");

        let filter = build_audio_filter_complex(&spans, &[(1, 1.0), (2, 0.75)]).unwrap();
        for input_index in [1, 2] {
            assert!(filter.contains(&format!("[{input_index}:a]")));
            assert!(filter.contains(&format!("[{input_index}:a]aformat=sample_rates=48000")));
        }
        assert!(filter.contains("atrim=start=0.500000:end=1.000000"));
        assert!(filter.contains("atempo=2.000000"));
        assert!(filter.contains("afade=t=in:ss=0:ns=480"));
        assert!(filter.contains("afade=t=out:ss=11520:ns=480"));
        assert!(filter.contains("concat=n=2:v=0:a=1"));
        assert!(filter.contains("amix=inputs=2:duration=longest:normalize=0"));

        let slow_recipe = EditRecipe {
            cuts: Vec::new(),
            speed_ramps: vec![SpeedRamp {
                id: "ramp_0_25x".to_string(),
                start_ms: 0,
                end_ms: 1000,
                rate: 0.25,
            }],
            ..EditRecipe::default()
        };
        let slow_spans = build_timeline_spans(&slow_recipe, 1000);
        assert_eq!(slow_spans[0].out_end_ms, 4000);
        assert!(build_audio_filter_complex(&slow_spans, &[(1, 1.0)])
            .unwrap()
            .contains("atempo=0.500000,atempo=0.500000"));
    }

    #[test]
    fn sync_matrix_measures_flash_and_beep_drift_after_cuts_and_speed_ramps() {
        if resolve_ffmpeg_binary().is_none() {
            return;
        }
        let probe = Command::new(if cfg!(target_os = "windows") {
            "ffprobe.exe"
        } else {
            "ffprobe"
        })
        .args(["-version"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
        if !matches!(probe, Ok(status) if status.success()) {
            return;
        }

        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("clickcapture-sync-test-{nanos}"));
        let package = root.join("sync.cvcap");
        let audio_dir = package.join("audio");
        std::fs::create_dir_all(&audio_dir).unwrap();
        std::fs::write(audio_dir.join("mic.wav"), test_sine_wave_wav(100, 150)).unwrap();
        std::fs::write(audio_dir.join("system.wav"), test_sine_wave_wav(638, 822)).unwrap();

        let mut writer = CvcapWriter::create(
            &package,
            CvcapWriterConfig {
                id: "sync_test".to_string(),
                width: 160,
                height: 90,
                nominal_fps: 30,
                encoding: TileEncoding::Qoi,
                ..Default::default()
            },
        )
        .unwrap();
        // Sparse, jittered source timestamps simulate dropped frames.
        for t in [0, 37, 100, 150, 197, 311, 523, 638, 729, 822, 991] {
            let intensity = if (100..150).contains(&t) || (638..822).contains(&t) {
                255
            } else {
                0
            };
            let frame = [intensity, intensity, intensity, 255].repeat(160 * 90);
            writer.write_frame_rgba(t, &frame).unwrap();
        }
        writer.set_mic_audio_rel(Some("audio/mic.wav".to_string()));
        writer.set_system_audio_rel(Some("audio/system.wav".to_string()));
        writer.finish(Some(1000), false).unwrap();

        let reader = CvcapReader::open(&package, 64).unwrap();
        let mut recipe = fixture_recipe_with_cut_and_speed_ramp();
        recipe.audio.system_volume = 0.5;
        recipe.speed_ramps[0].rate = 3.0;
        recipe.speed_ramps.push(SpeedRamp {
            id: "slow".into(),
            start_ms: 0,
            end_ms: 200,
            rate: 0.25,
        });
        reader.save_edit_recipe(&recipe).unwrap();
        drop(reader);

        let output = root.join("exports/synchronized.mp4");
        export_cvcap_to_mp4(
            &package,
            &output,
            &Mp4ExportOptions {
                resolution: "1080p".to_string(),
                fps: 30,
            },
        )
        .unwrap();
        let probe = Command::new(if cfg!(target_os = "windows") {
            "ffprobe.exe"
        } else {
            "ffprobe"
        })
        .args([
            "-v",
            "error",
            "-show_entries",
            "stream=codec_type,duration",
            "-of",
            "compact=p=0:nk=0",
        ])
        .arg(&output)
        .output()
        .unwrap();
        assert!(
            probe.status.success(),
            "{}",
            String::from_utf8_lossy(&probe.stderr)
        );
        let stream_durations: Vec<f64> = String::from_utf8_lossy(&probe.stdout)
            .lines()
            .filter_map(|line| {
                line.split('|')
                    .find_map(|entry| entry.strip_prefix("duration=")?.parse().ok())
            })
            .collect();
        assert_eq!(
            stream_durations.len(),
            2,
            "{}",
            String::from_utf8_lossy(&probe.stdout)
        );
        assert!(
            (stream_durations[0] - 1.017).abs() <= 0.04,
            "{stream_durations:?}"
        );
        assert!(
            (stream_durations[1] - 1.017).abs() <= 0.04,
            "{stream_durations:?}"
        );
        assert!(
            (stream_durations[0] - stream_durations[1]).abs() <= 0.04,
            "{stream_durations:?}"
        );

        let decoded_audio = Command::new(resolve_ffmpeg_binary().unwrap())
            .args(["-v", "error", "-i"])
            .arg(&output)
            .args([
                "-map", "0:a:0", "-f", "s16le", "-ac", "1", "-ar", "48000", "pipe:1",
            ])
            .output()
            .unwrap();
        assert!(
            decoded_audio.status.success(),
            "{}",
            String::from_utf8_lossy(&decoded_audio.stderr)
        );
        let samples: Vec<i16> = decoded_audio
            .stdout
            .chunks_exact(2)
            .map(|sample| i16::from_le_bytes([sample[0], sample[1]]))
            .collect();
        let decoded_video = Command::new(resolve_ffmpeg_binary().unwrap())
            .args(["-v", "error", "-i"])
            .arg(&output)
            .args([
                "-an",
                "-vf",
                "scale=1:1,format=gray",
                "-f",
                "rawvideo",
                "pipe:1",
            ])
            .output()
            .unwrap();
        assert!(decoded_video.status.success());
        let flashes: Vec<_> = decoded_video
            .stdout
            .iter()
            .enumerate()
            .filter(|(_, y)| **y > 120)
            .map(|(i, _)| i as i64 * 1000 / 30)
            .collect();
        let beeps: Vec<_> = samples
            .chunks_exact(480)
            .enumerate()
            .filter(|(_, block)| {
                block.iter().map(|&x| (x as f64).powi(2)).sum::<f64>() / 480.0 > 1_000_000.0
            })
            .map(|(i, _)| i as i64 * 10)
            .collect();
        let mut offsets = Vec::new();
        for (start, end, expected) in [(0, 750, 500), (750, 1100, 927)] {
            let center = |times: &[i64]| {
                let points: Vec<_> = times
                    .iter()
                    .copied()
                    .filter(|t| (start..end).contains(t))
                    .collect();
                assert!(
                    !points.is_empty(),
                    "missing pulse at {expected} ms: {times:?}"
                );
                points.iter().sum::<i64>() / points.len() as i64
            };
            let video_ms = center(&flashes);
            let audio_ms = center(&beeps);
            eprintln!(
                "sync_matrix expected {expected} ms: flash {video_ms} ms, beep {audio_ms} ms"
            );
            assert!((video_ms - expected).abs() <= 40);
            assert!((audio_ms - expected).abs() <= 100);
            offsets.push(audio_ms - video_ms);
        }
        assert!(offsets.iter().all(|offset| offset.abs() <= 250));
        assert!((offsets[1] - offsets[0]).abs() <= 150);
        let _ = std::fs::remove_dir_all(root);
    }
}
