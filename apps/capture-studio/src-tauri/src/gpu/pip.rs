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
}

pub struct Layer<'a> {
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
    }

    fn start(&mut self, path: &Path, frame: u64) -> Result<(), String> {
        self.stop();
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
        let child = command
            .args([
                "-nostdin",
                "-v",
                "error",
                "-ss",
                &format!("{:.6}", frame as f64 / 30.0),
                "-i",
            ])
            .arg(path)
            .args([
                "-an", "-sn", "-vf", &filter, "-pix_fmt", "rgba", "-f", "rawvideo", "pipe:1",
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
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
        let (Some(path), Some(opt)) = (
            path,
            edit.camera_pip.as_ref().filter(|p| p.enabled == Some(true)),
        ) else {
            self.stop();
            return Ok(None);
        };
        if opt.background_removal.as_deref() == Some("onnx-portrait") {
            return Err("Portrait masking is unavailable. Disable background removal before exporting this camera track.".into());
        }
        let target = ms.saturating_mul(30) / 1000;
        if self.frame.is_none_or(|f| target < f || target - f > 15) {
            self.start(path, target)?;
        }
        if self.pixels.is_empty() {
            return Ok(None);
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
                    return Err(format!("Camera decode failed ({status})"));
                }
                self.pixels.clear();
                self.frame = Some(target);
                return Ok(None);
            }
            self.frame = Some(next);
            next += 1;
        }
        Ok(Some(Layer {
            rgba: &self.pixels,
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
                frame[dst..dst + 4].copy_from_slice(&self.rgba[src..src + 4]);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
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
    }
}
