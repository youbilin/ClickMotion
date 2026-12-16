//! Sparse FFV1 track. The capture clock lives in frames.idx. MKV timestamps
//! count encoded pictures only, including across disjoint high-motion runs.
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};

fn command(path: &Path) -> Command {
    let mut cmd = Command::new(path);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd.args(["-v", "error", "-nostdin", "-xerror"])
        .stderr(Stdio::null());
    cmd
}

fn binary() -> PathBuf {
    if let Some(p) = std::env::var_os("CLICKVIDEO_FFMPEG_PATH").filter(|s| !s.is_empty()) {
        return p.into();
    }
    let name = if cfg!(windows) {
        "ffmpeg.exe"
    } else {
        "ffmpeg"
    };
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            for base in ["resources/bin", "bin", ""] {
                let path = dir.join(base).join(name);
                if path.is_file() {
                    return path;
                }
            }
        }
    }
    name.into()
}

#[derive(Clone, Copy, Debug)]
enum Codec {
    Vulkan,
    Cpu,
}
impl Codec {
    fn command(self, exe: &Path, w: u32, h: u32, fps: u32) -> Command {
        let mut cmd = command(exe);
        if matches!(self, Self::Vulkan) {
            cmd.args(["-init_hw_device", "vulkan=vk", "-filter_hw_device", "vk"]);
        }
        cmd.args([
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgba",
            "-s",
            &format!("{w}x{h}"),
            "-r",
            &fps.to_string(),
            "-i",
            "pipe:0",
            "-an",
        ]);
        match self {
            Self::Vulkan => cmd.args(["-vf", "format=gbrap,hwupload", "-c:v", "ffv1_vulkan"]),
            Self::Cpu => cmd.args(["-c:v", "ffv1", "-pix_fmt", "bgra"]),
        };
        cmd.args([
            "-level",
            "3",
            "-coder",
            "1",
            "-context",
            "1",
            "-g",
            "1",
            "-slices",
            "16",
            "-slicecrc",
            "1",
            // Bound the uncommitted tail when the encoder is interrupted.
            "-cluster_time_limit",
            "250",
            "-flush_packets",
            "1",
            "-f",
            "matroska",
        ]);
        cmd.stdin(Stdio::piped());
        cmd
    }

    // Exercise the full RGB/alpha round trip. Listing an encoder is not proof
    // that the device, requested level and pixel format actually work together.
    fn probe(self, exe: &Path) -> bool {
        fn run(cmd: &mut Command, input: &[u8]) -> Option<Vec<u8>> {
            let mut child = cmd
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .spawn()
                .ok()?;
            let written = child.stdin.take()?.write_all(input);
            let output = child.wait_with_output().ok()?;
            (written.is_ok() && output.status.success()).then_some(output.stdout)
        }
        let rgba = [
            0, 1, 127, 128, 254, 255, 0, 255, 1, 127, 128, 254, 255, 254, 1, 0,
        ]
        .repeat(1024);
        let Some(mkv) = run(self.command(exe, 64, 64, 60).arg("pipe:1"), &rgba) else {
            return false;
        };
        run(
            command(exe).args([
                "-i",
                "pipe:0",
                "-frames:v",
                "1",
                "-pix_fmt",
                "rgba",
                "-f",
                "rawvideo",
                "pipe:1",
            ]),
            &mkv,
        )
        .as_ref()
            == Some(&rgba)
    }
}

pub(crate) struct Track {
    exe: PathBuf,
    force: bool,
    streak: u8,
    probe: Option<std::thread::JoinHandle<Option<Codec>>>,
    child: Option<Child>,
    count: u64,
}
impl Track {
    pub fn new(exe: PathBuf, force: bool) -> Self {
        let path = exe.clone();
        let probe = std::thread::spawn(move || {
            [Codec::Vulkan, Codec::Cpu]
                .into_iter()
                .find(|c| c.probe(&path))
        });
        Self {
            exe,
            force,
            streak: 0,
            probe: Some(probe),
            child: None,
            count: 0,
        }
    }
    pub fn choose(&mut self, dirty: usize, total: usize) -> bool {
        self.streak = if dirty * 100 > total * 85 {
            self.streak.saturating_add(1)
        } else {
            0
        };
        self.force || self.streak >= 8
    }
    pub fn write(
        &mut self,
        dir: &Path,
        w: u32,
        h: u32,
        fps: u32,
        rgba: &[u8],
    ) -> Result<Option<u64>, String> {
        if let Some(probe) = self.probe.take() {
            if let Some(codec) = probe.join().ok().flatten() {
                eprintln!("CVCap FFV1: {codec:?}");
                self.child = codec
                    .command(&self.exe, w, h, fps)
                    .arg("-n")
                    .arg(dir.join("screen/screen.mkv"))
                    .stdout(Stdio::null())
                    .spawn()
                    .ok();
            }
        }
        let Some(child) = self.child.as_mut() else {
            if self.force {
                return Err("No working lossless FFV1 encoder".into());
            }
            return Ok(None);
        };
        child
            .stdin
            .as_mut()
            .ok_or("Closed FFV1 input")?
            .write_all(rgba)
            .map_err(|e| format!("FFV1 frame {}: {e}", self.count))?;
        self.count += 1;
        Ok(Some(self.count - 1))
    }
    pub fn finish(mut self) -> Result<bool, String> {
        let Some(mut child) = self.child.take() else {
            return Ok(false);
        };
        drop(child.stdin.take());
        let status = child.wait().map_err(|e| e.to_string())?;
        if !status.success() {
            return Err(format!("FFV1 encoder exited with {status}"));
        }
        Ok(self.count > 0)
    }
}
impl Drop for Track {
    fn drop(&mut self) {
        stop(&mut self.child)
    }
}

#[test]
fn threshold_is_strict_and_probe_failure_keeps_tiles() {
    let mut track = Track::new("nonexistent-cvcap-test-encoder".into(), false);
    for _ in 0..7 {
        assert!(!track.choose(86, 100));
    }
    assert!(!track.choose(85, 100));
    for _ in 0..7 {
        assert!(!track.choose(86, 100));
    }
    assert!(track.choose(86, 100));
    assert_eq!(track.write(Path::new("."), 64, 64, 60, &[]).unwrap(), None);
    assert!(!track.choose(0, 100));
    assert!(!track.finish().unwrap());
    let mut forced = Track::new("nonexistent-cvcap-test-encoder".into(), true);
    assert!(forced.choose(0, 100));
    assert!(forced.write(Path::new("."), 64, 64, 60, &[]).is_err());
}
fn stop(slot: &mut Option<Child>) {
    if let Some(mut child) = slot.take() {
        let _ = child.kill();
        let _ = child.wait();
    }
}

#[derive(Default)]
pub(crate) struct Decoder {
    next: u64,
    child: Option<Child>,
}
impl Drop for Decoder {
    fn drop(&mut self) {
        stop(&mut self.child)
    }
}
impl Decoder {
    pub fn read(
        &mut self,
        path: &Path,
        index: u64,
        fps: u32,
        w: u32,
        h: u32,
    ) -> Result<Vec<u8>, String> {
        let len = crate::checked_rgba_len(w, h)?;
        if self.child.is_none() || self.next != index {
            stop(&mut self.child);
            // Matroska stores millisecond PTS. Seek to the rounded presentation
            // time of this picture, not the potentially much later capture time.
            let ms = (index * 1000 + u64::from(fps) / 2) / u64::from(fps.max(1));
            let child = command(&binary())
                // GOP=1. Prefer splitting this picture across cores to decoding
                // an entire window of future frames before returning a seek.
                .args([
                    "-thread_type",
                    "slice",
                    "-threads",
                    "16",
                    "-ss",
                    &format!("{}.{:03}", ms / 1000, ms % 1000),
                    "-i",
                ])
                .arg(path)
                .args([
                    "-an",
                    "-vf",
                    &format!("scale={w}:{h}"),
                    "-fps_mode",
                    "passthrough",
                    "-threads",
                    "1",
                    "-pix_fmt",
                    "rgba",
                    "-f",
                    "rawvideo",
                    "pipe:1",
                ])
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .spawn()
                .map_err(|e| format!("Launch FFV1 decoder: {e}"))?;
            self.child = Some(child);
        }
        let mut frame = vec![0u8; len];
        if let Err(e) = self
            .child
            .as_mut()
            .and_then(|p| p.stdout.as_mut())
            .ok_or("Missing FFV1 output")?
            .read_exact(&mut frame)
        {
            stop(&mut self.child);
            return Err(format!("Incomplete FFV1 frame {index}: {e}"));
        }
        self.next = index + 1;
        Ok(frame)
    }
}
