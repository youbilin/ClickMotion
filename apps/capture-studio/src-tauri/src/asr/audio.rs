//! Stream recorder PCM into the VAD without allocating a second full recording.
use super::models::Model;
use cvcap::ManifestTracks;
use sherpa_onnx::{LinearResampler, SileroVadModelConfig, VadModelConfig, VoiceActivityDetector};
use std::{
    fs::File,
    io::Read,
    path::{Path, PathBuf},
};

pub const RATE: i32 = 16_000;
const WINDOW: usize = 512;
const EFFECTIVE_AUDIO_PEAK_MIN: f32 = 0.005;
const EFFECTIVE_AUDIO_RMS_MIN: f32 = 0.001;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AudioTrackActivity {
    pub peak: f32,
    pub rms: f32,
    pub has_effective_audio: bool,
}

/// Inspect a 48 kHz stereo PCM16 WAV file to determine whether it contains
/// non-silent audio signal rather than a muted/disconnected microphone track.
pub fn inspect_wav_activity(path: &Path) -> Option<AudioTrackActivity> {
    let (mut file, size) = pcm(path, u64::MAX / 192).ok()?;
    let mut buf = vec![0u8; 48000 * 4]; // 1 second chunks
    let mut left = size;
    let mut peak = 0.0f32;
    let mut sum_sq = 0.0f64;
    let mut sample_count = 0u64;

    while left > 0 {
        let n = left.min(buf.len() as u64) as usize;
        file.read_exact(&mut buf[..n]).ok()?;
        left -= n as u64;
        for b in buf[..n].chunks_exact(4) {
            let s = (i16::from_le_bytes([b[0], b[1]]) as f32
                + i16::from_le_bytes([b[2], b[3]]) as f32)
                / 65536.0;
            let abs = s.abs();
            if abs > peak {
                peak = abs;
            }
            sum_sq += (s as f64) * (s as f64);
            sample_count += 1;
        }
    }

    if sample_count == 0 {
        return Some(AudioTrackActivity {
            peak: 0.0,
            rms: 0.0,
            has_effective_audio: false,
        });
    }
    let rms = (sum_sq / sample_count as f64).sqrt() as f32;
    Some(AudioTrackActivity {
        peak,
        rms,
        has_effective_audio: peak >= EFFECTIVE_AUDIO_PEAK_MIN && rms >= EFFECTIVE_AUDIO_RMS_MIN,
    })
}

pub fn track(dir: &Path, tracks: &ManifestTracks) -> Result<PathBuf, String> {
    let root = dir.canonicalize().map_err(|e| e.to_string())?;
    let mut candidates = Vec::new();
    for rel in [&tracks.mic_audio, &tracks.system_audio]
        .into_iter()
        .flatten()
    {
        if let Ok(path) = root.join(rel).canonicalize() {
            if !path.starts_with(&root) {
                return Err("音轨超出采集包范围".into());
            }
            if path.is_file() {
                candidates.push(path);
            }
        }
    }
    if candidates.is_empty() {
        return Err("采集包中没有可用的麦克风或系统音轨".into());
    }
    // Prefer the first track that actually has effective audio (so a silent mic
    // track does not beat an active system audio track).
    for candidate in &candidates {
        if let Some(activity) = inspect_wav_activity(candidate) {
            if activity.has_effective_audio {
                return Ok(candidate.clone());
            }
        }
    }
    Ok(candidates.into_iter().next().unwrap())
}

fn pcm(path: &Path, duration_ms: u64) -> Result<(File, u64), String> {
    let mut file = File::open(path).map_err(|e| format!("无法读取音轨，{e}"))?;
    let mut h = [0u8; 44];
    file.read_exact(&mut h).map_err(|_| "音轨文件不完整")?;
    if &h[..4] != b"RIFF"
        || &h[8..16] != b"WAVEfmt "
        || h[16..24] != [16, 0, 0, 0, 1, 0, 2, 0]
        || h[24..28] != 48000u32.to_le_bytes()
        || h[32..36] != [4, 0, 16, 0]
        || &h[36..40] != b"data"
    {
        return Err("请使用 ClickCapture 录制的 48 kHz 双声道 PCM16 音轨".into());
    }
    let size = u32::from_le_bytes(h[40..44].try_into().unwrap()) as u64;
    if size % 4 != 0 || file.metadata().map_err(|e| e.to_string())?.len() < 44 + size {
        return Err("音轨数据不完整".into());
    }
    let bytes = size.min(duration_ms.saturating_mul(192));
    if bytes == 0 {
        return Err("音轨为空".into());
    }
    Ok((file, bytes))
}

pub fn speech(
    dir: &Path,
    path: &Path,
    duration_ms: u64,
    mut segment: impl FnMut(u64, u64, &[f32]) -> Result<(), String>,
    mut progress: impl FnMut(u8),
) -> Result<(), String> {
    let (mut file, size) = pcm(path, duration_ms)?;
    let cfg = VadModelConfig {
        silero_vad: SileroVadModelConfig {
            model: Some(Model::Vad.path(dir, 0)),
            threshold: 0.5,
            min_silence_duration: 0.25,
            min_speech_duration: 0.18,
            window_size: WINDOW as i32,
            max_speech_duration: 15.0,
        },
        sample_rate: RATE,
        num_threads: 1,
        provider: Some("cpu".into()),
        ..Default::default()
    };
    let vad = VoiceActivityDetector::create(&cfg, 60.0).ok_or("无法加载静音检测模型")?;
    let resampler = LinearResampler::create(48000, RATE).ok_or("无法初始化音频重采样")?;
    let mut drain = || -> Result<(), String> {
        while !vad.is_empty() {
            let part = vad.front().ok_or("无法读取语音区间")?;
            let start = part.start().max(0) as u64;
            let end = (start + part.samples().len() as u64).min(size / 12);
            if end / 16 > start / 16 {
                segment(
                    start / 16,
                    end / 16,
                    &part.samples()[..(end - start) as usize],
                )?;
            }
            vad.pop();
        }
        Ok(())
    };
    let mut buf = vec![0; WINDOW * 12 * 32];
    let mut pending = Vec::new();
    let mut left = size;
    let mut previous = 0;
    while left > 0 {
        let n = left.min(buf.len() as u64) as usize;
        file.read_exact(&mut buf[..n])
            .map_err(|e| format!("读取音轨失败，{e}"))?;
        left -= n as u64;
        let mono: Vec<f32> = buf[..n]
            .chunks_exact(4)
            .map(|b| {
                (i16::from_le_bytes([b[0], b[1]]) as f32 + i16::from_le_bytes([b[2], b[3]]) as f32)
                    / 65536.0
            })
            .collect();
        pending.extend(resampler.resample(&mono, left == 0));
        if left == 0 {
            pending.resize(pending.len().next_multiple_of(WINDOW), 0.0);
        }
        let mut frames = pending.chunks_exact(WINDOW);
        for frame in &mut frames {
            vad.accept_waveform(frame);
            drain()?;
        }
        pending = frames.remainder().to_vec();
        let pct = ((size - left) * 99 / size) as u8;
        if pct > previous {
            progress(pct);
            previous = pct;
        }
    }
    vad.flush();
    drain()?;
    progress(100);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn use_mic_then_system_and_never_leave_the_package() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("capture.cvcap");
        std::fs::create_dir(&root).unwrap();
        let mut tracks: ManifestTracks = serde_json::from_value(serde_json::json!({
            "micAudio": "mic.wav", "systemAudio": "system.wav"
        }))
        .unwrap();
        assert!(track(&root, &tracks).is_err());
        File::create(root.join("system.wav")).unwrap();
        assert!(track(&root, &tracks).unwrap().ends_with("system.wav"));
        File::create(root.join("mic.wav")).unwrap();
        assert!(track(&root, &tracks).unwrap().ends_with("mic.wav"));
        File::create(temp.path().join("outside.wav")).unwrap();
        tracks.mic_audio = Some("../outside.wav".into());
        assert!(track(&root, &tracks).is_err());
    }

    #[test]
    fn limit_to_video_and_reject_invalid_audio() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("mic.wav");
        crate::audio_capture::write_stereo_wav(&path, &vec![0.2; 9600], 48000).unwrap();
        assert_eq!(pcm(&path, 50).unwrap().1, 50 * 192);
        assert_eq!(pcm(&path, 500).unwrap().1, 100 * 192);
        File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_len(45)
            .unwrap();
        assert!(pcm(&path, 500).is_err());
        crate::audio_capture::write_stereo_wav(&path, &[0.0; 96], 44100).unwrap();
        assert!(pcm(&path, 500).is_err());
    }

    #[test]
    fn silent_mic_does_not_beat_active_system_audio() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("capture.cvcap");
        std::fs::create_dir(&root).unwrap();
        let tracks: ManifestTracks = serde_json::from_value(serde_json::json!({
            "micAudio": "mic.wav", "systemAudio": "system.wav"
        }))
        .unwrap();

        // Silent mic (all zeros) vs active system audio (0.2 amplitude)
        crate::audio_capture::write_stereo_wav(&root.join("mic.wav"), &vec![0.0; 9600], 48000)
            .unwrap();
        crate::audio_capture::write_stereo_wav(&root.join("system.wav"), &vec![0.2; 9600], 48000)
            .unwrap();

        let mic_activity = inspect_wav_activity(&root.join("mic.wav")).unwrap();
        assert!(!mic_activity.has_effective_audio);
        let sys_activity = inspect_wav_activity(&root.join("system.wav")).unwrap();
        assert!(sys_activity.has_effective_audio);

        let chosen = track(&root, &tracks).unwrap();
        assert!(
            chosen.ends_with("system.wav"),
            "expected active system.wav to beat silent mic.wav, got {}",
            chosen.display()
        );

        // When mic also has effective audio, mic wins
        crate::audio_capture::write_stereo_wav(&root.join("mic.wav"), &vec![0.15; 9600], 48000)
            .unwrap();
        let chosen_with_mic = track(&root, &tracks).unwrap();
        assert!(chosen_with_mic.ends_with("mic.wav"));
    }
}
