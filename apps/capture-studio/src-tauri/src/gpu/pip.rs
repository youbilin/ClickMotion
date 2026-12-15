//! Decode an existing camera track on the source clock, independent of the
//! export frame rate. Keep a single frame and restart on backwards/large seeks.
use cvcap::{CameraPip, EditRecipe};
use std::{
    io::Read,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
};

pub const SIDE: u32 = 512;
#[derive(Default)]
pub struct Camera {
    child: Option<Child>,
    frame: Option<u64>,
    pixels: Vec<u8>,
    portrait: Option<crate::portrait::Portrait>,
}

pub struct Layer<'a> {
    pub frame_index: u64,
    pub masked: bool,
    pub rgba: &'a [u8],
    pub rect: [f32; 4],
}

impl Camera {
    fn stop(&mut self) {
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        self.frame = None;
        if let Some(portrait) = &mut self.portrait {
            portrait.reset();
        }
    }

    fn decoder(path: &Path, frame: u64) -> Result<Command, String> {
        let ffmpeg =
            crate::export::resolve_ffmpeg_binary().ok_or("FFmpeg unavailable for camera")?;
        let mut command = Command::new(ffmpeg);
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let filter = format!(
            "fps=30,scale={SIDE}:{SIDE}:force_original_aspect_ratio=increase,crop={SIDE}:{SIDE}"
        );
        command
            .args([
                "-nostdin",
                "-xerror",
                "-v",
                "error",
                "-ss",
                &format!("{:.6}", frame as f64 / 30.0),
                "-i",
            ])
            .arg(path)
            .args([
                "-an", "-sn", "-vf", &filter, "-pix_fmt", "rgba", "-f", "rawvideo",
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        Ok(command)
    }

    // Let FFmpeg close the file normally before Windows publishes the track.
    pub fn validate(path: &Path) -> Result<(), String> {
        let result = Self::decoder(path, 0)?
            .args(["-frames:v", "1", "pipe:1"])
            .output()
            .map_err(|e| e.to_string())?;
        if !result.status.success() || result.stdout.len() != (SIDE * SIDE * 4) as usize {
            return Err("Empty or invalid camera recording".into());
        }
        Ok(())
    }

    fn start(&mut self, path: &Path, frame: u64) -> Result<(), String> {
        self.stop();
        let child = Self::decoder(path, frame)?
            .arg("pipe:1")
            .spawn()
            .map_err(|e| e.to_string())?;
        self.child = Some(child);
        self.pixels.resize((SIDE * SIDE * 4) as usize, 0);
        Ok(())
    }

    pub fn layer(
        &mut self,
        path: Option<&Path>,
        edit: &EditRecipe,
        ms: u64,
        dimensions: (u32, u32),
    ) -> Result<Option<Layer<'_>>, String> {
        let Some(opt) = edit.camera_pip.as_ref().filter(|p| p.enabled == Some(true)) else {
            self.stop();
            return Ok(None);
        };
        let Some(path) = path else {
            self.stop();
            return Err("找不到摄像头轨，请恢复文件或在镜头设置中关闭出镜画面。".into());
        };
        let masked = match opt.background_removal.as_deref() {
            None | Some("none") => {
                self.portrait = None;
                false
            }
            Some("onnx-portrait") => {
                if self.portrait.is_none() {
                    self.portrait = Some(crate::portrait::Portrait::open()?);
                }
                true
            }
            Some(_) => {
                self.stop();
                return Err("不支持此背景移除方式，请关闭出镜画面或更换模式。".into());
            }
        };
        // Source timestamps are rounded to the nearest millisecond. Accept
        // half a millisecond of rounding at frame boundaries (33 ms is frame 1).
        let target = ms.saturating_mul(30).saturating_add(15) / 1000;
        // Once the camera ends, keep rendering the screen without probing
        // the file again on every large forward seek.
        if self.pixels.is_empty() && self.frame.is_some_and(|end| target >= end) {
            return Ok(None);
        }
        if self.frame.is_none_or(|f| target < f || target - f > 15) {
            self.start(path, target)?;
        }
        let mut next = self.frame.map_or(target, |f| f + 1);
        while next <= target {
            let child = self.child.as_mut().ok_or("Missing camera decoder")?;
            if child
                .stdout
                .as_mut()
                .ok_or("Missing camera pipe")?
                .read_exact(&mut self.pixels)
                .is_err()
            {
                let status = child.wait().map_err(|e| e.to_string())?;
                if !status.success() {
                    self.stop();
                    return Err(format!(
                        "摄像头视频解码失败（{status}），请修复文件或关闭出镜画面。"
                    ));
                }
                self.pixels.clear();
                self.frame = Some(next);
                return Ok(None);
            }
            self.frame = Some(next);
            next += 1;
        }
        let rgba = if masked {
            self.portrait
                .as_mut()
                .ok_or("人像分割未就绪")?
                .frame(target, &self.pixels)?
        } else {
            &self.pixels
        };
        Ok(Some(Layer {
            frame_index: target,
            masked,
            rgba,
            rect: placement(opt, dimensions),
        }))
    }
}

impl Drop for Camera {
    fn drop(&mut self) {
        self.stop();
    }
}

pub fn track(dir: &Path, relative: Option<&str>) -> Option<PathBuf> {
    let path = dir.join(relative?).canonicalize().ok()?;
    (path.starts_with(dir.canonicalize().ok()?) && path.is_file()).then_some(path)
}

fn placement(opt: &CameraPip, (w, h): (u32, u32)) -> [f32; 4] {
    let (w, h) = (w as f32, h as f32);
    let side = (w * opt.size_ratio.unwrap_or(0.18).clamp(0.06, 0.45) as f32).min(h * 0.55);
    let margin = w.min(h) * 0.04 + side * 0.5;
    let corner = opt.corner.as_deref().unwrap_or("bottom-right");
    let x = if corner.ends_with("left") {
        margin
    } else {
        w - margin
    };
    let y = if corner.starts_with("top") {
        margin
    } else {
        h - margin
    };
    let radius = opt.radius.map_or(side * 0.5, |v| {
        (v as f32 * w / 1280.0).clamp(0.0, side * 0.5)
    });
    [x, y, side, radius]
}

impl Layer<'_> {
    pub fn draw(&self, frame: &mut [u8], (w, h): (u32, u32)) {
        let [cx, cy, size, r] = self.rect;
        let half = size * 0.5;
        for y in (cy - half) as u32..((cy + half).ceil() as u32).min(h) {
            for x in (cx - half) as u32..((cx + half).ceil() as u32).min(w) {
                let dx = x as f32 + 0.5 - cx;
                let dy = y as f32 + 0.5 - cy;
                if dx.abs() > half
                    || dy.abs() > half
                    || (dx.abs() - half + r)
                        .max(0.0)
                        .hypot((dy.abs() - half + r).max(0.0))
                        > r
                {
                    continue;
                }
                let texel = |d: f32| (((d / size + 0.5) * SIDE as f32) as u32).min(SIDE - 1);
                let src = ((texel(dy) * SIDE + texel(dx)) * 4) as usize;
                let dst = ((y * w + x) * 4) as usize;
                if self.masked {
                    let inverse = 255 - self.rgba[src + 3] as u16;
                    for c in 0..3 {
                        let bg = (frame[dst + c] as u16 * inverse + 127) / 255;
                        frame[dst + c] = self.rgba[src + c].saturating_add(bg as u8);
                    }
                } else {
                    frame[dst..dst + 4].copy_from_slice(&self.rgba[src..src + 4]);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn camera_never_falls_back_to_an_unmasked_image() {
        let mut camera = Camera::default();
        let mut edit = EditRecipe::default();
        assert!(camera.layer(None, &edit, 0, (100, 100)).unwrap().is_none());
        edit.camera_pip = Some(CameraPip {
            enabled: Some(true),
            ..Default::default()
        });
        assert!(camera.layer(None, &edit, 0, (100, 100)).is_err());
        for mask in ["future-mask", ""] {
            edit.camera_pip.as_mut().unwrap().background_removal = Some(mask.into());
            assert!(camera
                .layer(Some(Path::new("unread.mp4")), &edit, 0, (100, 100))
                .is_err());
            assert!(camera.child.is_none());
        }
    }
    #[test]
    fn camera_track_follows_source_clock() {
        let Some(ffmpeg) = crate::export::resolve_ffmpeg_binary() else {
            return;
        };
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("camera.mkv");
        let status = Command::new(ffmpeg)
            .args([
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=red:s=96x64:r=30:d=0.2",
                "-f",
                "lavfi",
                "-i",
                "color=blue:s=96x64:r=30:d=0.2",
                "-filter_complex",
                "concat=n=2:v=1:a=0",
                "-c:v",
                "ffv1",
            ])
            .arg(&path)
            .status()
            .unwrap();
        assert!(status.success());
        let mut edit = EditRecipe::default();
        edit.camera_pip = Some(CameraPip {
            enabled: Some(true),
            ..Default::default()
        });
        let mut camera = Camera::default();
        for (t, ch) in [(0, 0), (270, 2), (100, 0)] {
            let layer = camera
                .layer(Some(&path), &edit, t, (100, 100))
                .unwrap()
                .unwrap();
            let mut frame = vec![0; 40000];
            layer.draw(&mut frame, (100, 100));
            assert!(frame[8787 * 4 + ch] > 220);
            assert_eq!(frame[7878 * 4 + ch], 0);
        }
        assert!(camera
            .layer(Some(&path), &edit, 470, (100, 100))
            .unwrap()
            .is_none());
        assert!(camera
            .layer(Some(&path), &edit, 9000, (100, 100))
            .unwrap()
            .is_none());
        assert_eq!(camera.frame, Some(12));
        assert!(
            camera
                .layer(Some(&path), &edit, 50, (100, 100))
                .unwrap()
                .unwrap()
                .rgba[0]
                > 220
        );
    }
}
