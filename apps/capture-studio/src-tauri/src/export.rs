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
    cmd.status().map(|s| s.success()).unwrap_or(false).then(|| PathBuf::from(exe_name))
}

fn target_dimensions(aspect: &str, resolution: &str) -> (u32, u32) {
    let is_4k = resolution.eq_ignore_ascii_case("4k");
    match aspect {
        "9:16" => if is_4k { (2160, 3840) } else { (1080, 1920) },
        "1:1" => if is_4k { (2160, 2160) } else { (1080, 1080) },
        _ => if is_4k { (3840, 2160) } else { (1920, 1080) },
    }
}

fn parse_hex_rgb(hex: Option<&str>, fallback: [u8; 3]) -> [u8; 3] {
    let Some(raw) = hex else { return fallback };
    let clean = raw.trim().trim_start_matches('#');
    if clean.len() != 6 {
        return fallback;
    }
    let r = u8::from_str_radix(&clean[0..2], 16).unwrap_or(fallback[0]);
    let g = u8::from_str_radix(&clean[2..4], 16).unwrap_or(fallback[1]);
    let b = u8::from_str_radix(&clean[4..6], 16).unwrap_or(fallback[2]);
    [r, g, b]
}

fn is_cut(recipe: &EditRecipe, src_ms: u64) -> bool {
    recipe
        .cuts
        .iter()
        .any(|c| src_ms >= c.start_ms && src_ms < c.end_ms)
}

fn sample_zoom(recipe: &EditRecipe, src_ms: u64) -> (f64, f64, f64) {
    for z in &recipe.zooms {
        if src_ms >= z.start_ms && src_ms <= z.end_ms {
            let ease_ms = 260.0f64;
            let t_in = ((src_ms - z.start_ms) as f64 / ease_ms).clamp(0.0, 1.0);
            let t_out = ((z.end_ms - src_ms) as f64 / ease_ms).clamp(0.0, 1.0);
            let w = smoothstep(t_in.min(t_out));
            return (z.fx, z.fy, 1.0 + (z.scale - 1.0) * w);
        }
    }
    (0.5, 0.5, 1.0)
}

fn smoothstep(t: f64) -> f64 {
    let t = t.clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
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

fn composite_cvcap_frame(
    src_rgba: &[u8],
    src_w: u32,
    src_h: u32,
    out_w: u32,
    out_h: u32,
    recipe: &EditRecipe,
    cursor: &cvcap::CursorSample,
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

    let pad = (recipe.frame.padding as f64 * (out_w as f64 / 1920.0)).round() as i32;
    let inner_w = (out_w as i32 - pad * 2).max(64) as f64;
    let inner_h = (out_h as i32 - pad * 2).max(64) as f64;
    let fit = (inner_w / src_w as f64).min(inner_h / src_h as f64);
    let draw_w = (src_w as f64 * fit).round() as i32;
    let draw_h = (src_h as f64 * fit).round() as i32;
    let ox = ((out_w as i32 - draw_w) / 2).max(0);
    let oy = ((out_h as i32 - draw_h) / 2).max(0);
    let radius = (recipe.frame.radius as f64 * (out_w as f64 / 1920.0)).max(0.0);

    let (fx, fy, zoom) = sample_zoom(recipe, src_ms);
    let mut work_src = src_rgba.to_vec();
    apply_redactions_rgba(&mut work_src, src_w, src_h, recipe, src_ms);

    let view_w = src_w as f64 / zoom;
    let view_h = src_h as f64 / zoom;
    let vx0 = (fx * src_w as f64 - view_w * 0.5).clamp(0.0, (src_w as f64 - view_w).max(0.0));
    let vy0 = (fy * src_h as f64 - view_h * 0.5).clamp(0.0, (src_h as f64 - view_h).max(0.0));

    for dy in 0..draw_h {
        let py = oy + dy;
        if py < 0 || py >= out_h as i32 {
            continue;
        }
        let sy = ((vy0 + (dy as f64 / draw_h as f64) * view_h) as i32).clamp(0, src_h as i32 - 1) as usize;
        for dx in 0..draw_w {
            if !inside_rounded_rect(dx as f64, dy as f64, draw_w as f64, draw_h as f64, radius) {
                continue;
            }
            let px = ox + dx;
            if px < 0 || px >= out_w as i32 {
                continue;
            }
            let sx = ((vx0 + (dx as f64 / draw_w as f64) * view_w) as i32).clamp(0, src_w as i32 - 1) as usize;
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
        let size = (16.0 * recipe.cursor.scale * (out_w as f64 / 1920.0)).round() as i32;
        draw_pointer_triangle(&mut canvas, out_w, out_h, cx.round() as i32, cy.round() as i32, size, cursor.down);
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
    down: bool,
) {
    let s = size.max(8);
    for dy in 0..=s {
        let max_dx = ((dy as f64) * 0.65).round() as i32;
        for dx in 0..=max_dx {
            let px = cx + dx;
            let py = cy + dy;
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

pub fn export_cvcap_to_mp4(
    cvcap_dir: &Path,
    output_mp4: &Path,
    opts: &Mp4ExportOptions,
) -> Result<PathBuf, String> {
    let ffmpeg = resolve_ffmpeg_binary()
        .ok_or_else(|| "FFmpeg not found. Install FFmpeg or set CLICKVIDEO_FFMPEG_PATH.".to_string())?;
    let mut reader = CvcapReader::open(cvcap_dir, 64)?;
    let recipe = reader.get_edit_recipe()?;
    let (out_w, out_h) = target_dimensions(&recipe.aspect_ratio, &opts.resolution);
    let fps = if opts.fps == 60 { 60 } else { 30 };
    let duration_ms = reader.manifest.video.duration_ms.max(200);
    let src_w = reader.manifest.video.width;
    let src_h = reader.manifest.video.height;

    if let Some(parent) = output_mp4.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }

    let size_arg = format!("{out_w}x{out_h}");
    let fps_arg = fps.to_string();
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

    let mut audio_inputs = 0usize;
    if let Some(ref mic) = mic_path {
        cmd.arg("-i").arg(mic);
        audio_inputs += 1;
    }
    if let Some(ref sys) = sys_path {
        cmd.arg("-i").arg(sys);
        audio_inputs += 1;
    }

    if audio_inputs == 2 {
        let filter = format!(
            "[1:a]volume={:.2}[a1];[2:a]volume={:.2}[a2];[a1][a2]amix=inputs=2:duration=longest[aout]",
            recipe.audio.mic_volume, recipe.audio.system_volume
        );
        cmd.args(["-filter_complex", &filter, "-map", "0:v:0", "-map", "[aout]", "-c:a", "aac", "-shortest"]);
    } else if audio_inputs == 1 {
        let vol = if mic_path.is_some() {
            recipe.audio.mic_volume
        } else {
            recipe.audio.system_volume
        };
        let filter = format!("[1:a]volume={vol:.2}[aout]");
        cmd.args(["-filter_complex", &filter, "-map", "0:v:0", "-map", "[aout]", "-c:a", "aac", "-shortest"]);
    }

    cmd.args([
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "18",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
    ])
    .arg(output_mp4)
    .stdin(Stdio::piped())
    .stdout(Stdio::null())
    .stderr(Stdio::piped());
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn ffmpeg MP4 export: {e}"))?;
    {
        let mut stdin = child
            .stdin
            .take()
            .ok_or_else(|| "Failed to open ffmpeg stdin".to_string())?;
        let step_ms = 1000.0 / fps as f64;
        let mut src_ms_f = 0.0f64;
        while (src_ms_f as u64) < duration_ms {
            let src_ms = src_ms_f.round() as u64;
            if !is_cut(&recipe, src_ms) {
                let raw = reader.get_frame_at(src_ms as u32)?;
                let cursor = reader.get_cursor_at(src_ms);
                let out_frame = composite_cvcap_frame(&raw, src_w, src_h, out_w, out_h, &recipe, &cursor, src_ms);
                if stdin.write_all(&out_frame).is_err() {
                    break;
                }
            }
            let rate = recipe
                .speed_ramps
                .iter()
                .find(|s| src_ms >= s.start_ms && src_ms < s.end_ms)
                .map(|s| s.rate)
                .unwrap_or(1.0);
            src_ms_f += step_ms * rate;
        }
    }

    let output = child.wait_with_output().map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err(format!(
            "FFmpeg MP4 export failed: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(output_mp4.to_path_buf())
}

pub fn export_cvcap_to_gif(cvcap_dir: &Path, output_gif: &Path) -> Result<PathBuf, String> {
    let ffmpeg = resolve_ffmpeg_binary()
        .ok_or_else(|| "FFmpeg not found for GIF export.".to_string())?;
    let mut reader = CvcapReader::open(cvcap_dir, 32)?;
    let recipe = reader.get_edit_recipe()?;
    let (out_w, out_h) = (960u32, 540u32);
    let fps = 15u32;
    let duration_ms = reader.manifest.video.duration_ms.max(200);
    let src_w = reader.manifest.video.width;
    let src_h = reader.manifest.video.height;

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
        "960x540",
        "-r",
        "15",
        "-i",
        "pipe:0",
        "-vf",
        "split[s0][s1];[s0]palettegen=max_colors=256[p];[s1][p]paletteuse=dither=bayer",
    ])
    .arg(output_gif)
    .stdin(Stdio::piped())
    .stdout(Stdio::null())
    .stderr(Stdio::piped());
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    {
        let mut stdin = child.stdin.take().ok_or("Missing stdin")?;
        let step_ms = 1000.0 / fps as f64;
        let mut src_ms_f = 0.0f64;
        while (src_ms_f as u64) < duration_ms {
            let src_ms = src_ms_f.round() as u64;
            if !is_cut(&recipe, src_ms) {
                let raw = reader.get_frame_at(src_ms as u32)?;
                let cursor = reader.get_cursor_at(src_ms);
                let out_frame = composite_cvcap_frame(&raw, src_w, src_h, out_w, out_h, &recipe, &cursor, src_ms);
                if stdin.write_all(&out_frame).is_err() {
                    break;
                }
            }
            src_ms_f += step_ms;
        }
    }
    let output = child.wait_with_output().map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err(format!(
            "FFmpeg GIF export failed: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(output_gif.to_path_buf())
}

#[cfg(test)]
mod tests {
    use super::*;
    use cvcap::{CursorSample, CvcapWriter, CvcapWriterConfig, TileEncoding};
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn exports_cvcap_package_to_single_pass_mp4() {
        if resolve_ffmpeg_binary().is_none() {
            return;
        }
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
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
        let _ = std::fs::remove_dir_all(root);
    }
}
