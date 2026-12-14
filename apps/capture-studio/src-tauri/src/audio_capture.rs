//! Windows WASAPI dual audio capture:
//! - Loopback system output (`audio/system.wav`)
//! - Microphone capture (`audio/mic.wav`)
//! Both emit 48kHz stereo 16-bit PCM WAV synchronized with recording pause state.

use std::fs::File;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::{self, JoinHandle};

pub const TARGET_SAMPLE_RATE: u32 = 48_000;
pub const TARGET_CHANNELS: u16 = 2;

pub fn resample_stereo_linear(input: &[f32], src_rate: u32, dst_rate: u32) -> Vec<f32> {
    if input.is_empty() || src_rate == 0 || dst_rate == 0 {
        return Vec::new();
    }
    if src_rate == dst_rate {
        return input.to_vec();
    }
    let src_frames = input.len() / 2;
    if src_frames == 0 {
        return Vec::new();
    }
    let dst_frames = ((src_frames as u64 * dst_rate as u64) / src_rate as u64).max(1) as usize;
    let ratio = src_rate as f64 / dst_rate as f64;
    let mut out = Vec::with_capacity(dst_frames * 2);
    for i in 0..dst_frames {
        let pos = i as f64 * ratio;
        let lo = (pos.floor() as usize).min(src_frames - 1);
        let hi = (lo + 1).min(src_frames - 1);
        let frac = (pos - lo as f64) as f32;
        out.push(input[lo * 2] + (input[hi * 2] - input[lo * 2]) * frac);
        out.push(input[lo * 2 + 1] + (input[hi * 2 + 1] - input[lo * 2 + 1]) * frac);
    }
    out
}

pub fn write_stereo_wav(path: &Path, samples: &[f32], sample_rate: u32) -> Result<u64, String> {
    let data_bytes = (samples.len() * 2) as u32;
    let mut file = File::create(path).map_err(|e| format!("Failed to create WAV file: {e}"))?;
    let mut header = [0u8; 44];
    header[0..4].copy_from_slice(b"RIFF");
    header[4..8].copy_from_slice(&(36u32.saturating_add(data_bytes)).to_le_bytes());
    header[8..12].copy_from_slice(b"WAVE");
    header[12..16].copy_from_slice(b"fmt ");
    header[16..20].copy_from_slice(&16u32.to_le_bytes());
    header[20..22].copy_from_slice(&1u16.to_le_bytes());
    header[22..24].copy_from_slice(&TARGET_CHANNELS.to_le_bytes());
    header[24..28].copy_from_slice(&sample_rate.to_le_bytes());
    let byte_rate = sample_rate * (TARGET_CHANNELS as u32) * 2;
    header[28..32].copy_from_slice(&byte_rate.to_le_bytes());
    header[32..34].copy_from_slice(&(TARGET_CHANNELS * 2).to_le_bytes());
    header[34..36].copy_from_slice(&16u16.to_le_bytes());
    header[36..40].copy_from_slice(b"data");
    header[40..44].copy_from_slice(&data_bytes.to_le_bytes());
    file.write_all(&header)
        .map_err(|e| format!("Failed to write WAV header: {e}"))?;

    let mut pcm_buf = Vec::with_capacity(samples.len() * 2);
    for &s in samples {
        let clamped = s.clamp(-1.0, 1.0);
        let v = if clamped < 0.0 {
            (clamped * 32768.0).round() as i16
        } else {
            (clamped * 32767.0).round() as i16
        };
        pcm_buf.extend_from_slice(&v.to_le_bytes());
    }
    file.write_all(&pcm_buf)
        .map_err(|e| format!("Failed to write WAV samples: {e}"))?;
    let frames = samples.len() / 2;
    Ok(((frames as u64) * 1000) / (sample_rate.max(1) as u64))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AudioSourceKind {
    SystemLoopback,
    Microphone,
}

pub struct WasapiAudioRecorder {
    stop_flag: Arc<AtomicBool>,
    join: Option<JoinHandle<Result<Option<u64>, String>>>,
    output_path: PathBuf,
}

impl WasapiAudioRecorder {
    pub fn start(
        output_path: PathBuf,
        kind: AudioSourceKind,
        paused: Arc<AtomicBool>,
    ) -> Result<Self, String> {
        let stop_flag = Arc::new(AtomicBool::new(false));
        let stop_clone = Arc::clone(&stop_flag);
        let out_clone = output_path.clone();
        let thread_name = match kind {
            AudioSourceKind::SystemLoopback => "clickcapture-wasapi-system",
            AudioSourceKind::Microphone => "clickcapture-wasapi-mic",
        };
        let join = thread::Builder::new()
            .name(thread_name.to_string())
            .spawn(move || run_wasapi_thread(&out_clone, kind, stop_clone, paused))
            .map_err(|e| format!("Failed to spawn WASAPI thread: {e}"))?;

        Ok(Self {
            stop_flag,
            join: Some(join),
            output_path,
        })
    }

    pub fn stop(mut self) -> Result<Option<(PathBuf, u64)>, String> {
        self.stop_flag.store(true, Ordering::SeqCst);
        let Some(handle) = self.join.take() else {
            return Ok(None);
        };
        match handle.join() {
            Ok(Ok(Some(duration_ms))) if self.output_path.is_file() => {
                Ok(Some((self.output_path, duration_ms)))
            }
            Ok(Ok(_)) => Ok(None),
            Ok(Err(err)) => Err(err),
            Err(_) => Err("WASAPI thread panicked".to_string()),
        }
    }
}

#[cfg(target_os = "windows")]
fn run_wasapi_thread(
    output_path: &Path,
    kind: AudioSourceKind,
    stop_flag: Arc<AtomicBool>,
    paused: Arc<AtomicBool>,
) -> Result<Option<u64>, String> {
    use std::time::Duration;
    use windows::Win32::Media::Audio::{
        eCapture, eConsole, eRender, IAudioCaptureClient, IAudioClient, IMMDeviceEnumerator,
        MMDeviceEnumerator, AUDCLNT_BUFFERFLAGS_SILENT, AUDCLNT_SHAREMODE_SHARED,
        AUDCLNT_STREAMFLAGS_LOOPBACK, WAVEFORMATEX, WAVEFORMATEXTENSIBLE,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL,
        COINIT_MULTITHREADED,
    };

    const WAVE_FORMAT_PCM: u16 = 1;
    const WAVE_FORMAT_IEEE_FLOAT: u16 = 3;
    const WAVE_FORMAT_EXTENSIBLE: u16 = 0xFFFE;

    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
    }
    struct ComGuard;
    impl Drop for ComGuard {
        fn drop(&mut self) {
            unsafe { CoUninitialize() };
        }
    }
    let _com = ComGuard;

    let enumerator: IMMDeviceEnumerator = unsafe {
        CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
            .map_err(|e| format!("WASAPI MMDeviceEnumerator failed: {e}"))?
    };
    let (data_flow, stream_flags) = match kind {
        AudioSourceKind::SystemLoopback => (eRender, AUDCLNT_STREAMFLAGS_LOOPBACK),
        AudioSourceKind::Microphone => (eCapture, 0),
    };
    let device = unsafe {
        enumerator
            .GetDefaultAudioEndpoint(data_flow, eConsole)
            .map_err(|e| format!("WASAPI endpoint unavailable: {e}"))?
    };
    let audio_client: IAudioClient = unsafe {
        device
            .Activate(CLSCTX_ALL, None)
            .map_err(|e| format!("WASAPI IAudioClient activate failed: {e}"))?
    };
    let mix_ptr = unsafe {
        audio_client
            .GetMixFormat()
            .map_err(|e| format!("WASAPI GetMixFormat failed: {e}"))?
    };
    if mix_ptr.is_null() {
        return Err("WASAPI returned null mix format".to_string());
    }

    let (src_rate, src_channels, bits_per_sample, is_float) = unsafe {
        let fmt: WAVEFORMATEX = *mix_ptr;
        let is_float = if fmt.wFormatTag == WAVE_FORMAT_IEEE_FLOAT {
            true
        } else if fmt.wFormatTag == WAVE_FORMAT_EXTENSIBLE {
            let ext = *(mix_ptr as *const WAVEFORMATEXTENSIBLE);
            ext.SubFormat.data1 == 0x0000_0003
        } else {
            fmt.wFormatTag != WAVE_FORMAT_PCM && fmt.wBitsPerSample == 32
        };
        (
            fmt.nSamplesPerSec,
            fmt.nChannels.max(1) as usize,
            fmt.wBitsPerSample,
            is_float,
        )
    };

    let init_res = unsafe {
        audio_client.Initialize(
            AUDCLNT_SHAREMODE_SHARED,
            stream_flags,
            1_000_000i64,
            0,
            mix_ptr,
            None,
        )
    };
    unsafe { CoTaskMemFree(Some(mix_ptr as *const core::ffi::c_void)) };
    init_res.map_err(|e| format!("WASAPI Initialize failed: {e}"))?;

    let capture_client: IAudioCaptureClient = unsafe {
        audio_client
            .GetService()
            .map_err(|e| format!("WASAPI GetService failed: {e}"))?
    };
    unsafe {
        audio_client
            .Start()
            .map_err(|e| format!("WASAPI Start failed: {e}"))?;
    }

    let mut captured_stereo: Vec<f32> = Vec::with_capacity((src_rate as usize) * 2 * 10);
    while !stop_flag.load(Ordering::Relaxed) {
        let mut packet_len = unsafe { capture_client.GetNextPacketSize().unwrap_or(0) };
        if packet_len == 0 {
            thread::sleep(Duration::from_millis(8));
            continue;
        }
        while packet_len > 0 {
            let mut data_ptr = std::ptr::null_mut::<u8>();
            let mut num_frames = 0u32;
            let mut flags = 0u32;
            let res = unsafe {
                capture_client.GetBuffer(&mut data_ptr, &mut num_frames, &mut flags, None, None)
            };
            if res.is_err() {
                break;
            }
            if num_frames > 0 && !paused.load(Ordering::Relaxed) {
                let silent = (flags & (AUDCLNT_BUFFERFLAGS_SILENT.0 as u32)) != 0 || data_ptr.is_null();
                if silent {
                    captured_stereo.resize(captured_stereo.len() + (num_frames as usize) * 2, 0.0);
                } else {
                    unsafe {
                        decode_packet_to_stereo_f32(
                            data_ptr,
                            num_frames as usize,
                            src_channels,
                            bits_per_sample,
                            is_float,
                            &mut captured_stereo,
                        );
                    }
                }
            }
            let _ = unsafe { capture_client.ReleaseBuffer(num_frames) };
            packet_len = unsafe { capture_client.GetNextPacketSize().unwrap_or(0) };
        }
    }

    let _ = unsafe { audio_client.Stop() };
    if captured_stereo.is_empty() {
        return Ok(None);
    }
    let resampled = resample_stereo_linear(&captured_stereo, src_rate, TARGET_SAMPLE_RATE);
    let duration_ms = write_stereo_wav(output_path, &resampled, TARGET_SAMPLE_RATE)?;
    Ok(Some(duration_ms))
}

#[cfg(target_os = "windows")]
unsafe fn decode_packet_to_stereo_f32(
    data_ptr: *const u8,
    frames: usize,
    channels: usize,
    bits_per_sample: u16,
    is_float: bool,
    out: &mut Vec<f32>,
) {
    out.reserve(frames * 2);
    if is_float && bits_per_sample == 32 {
        let slice = std::slice::from_raw_parts(data_ptr as *const f32, frames * channels);
        for f in 0..frames {
            let base = f * channels;
            let l = slice[base];
            let r = if channels > 1 { slice[base + 1] } else { l };
            out.push(l);
            out.push(r);
        }
    } else if bits_per_sample == 16 {
        let slice = std::slice::from_raw_parts(data_ptr as *const i16, frames * channels);
        for f in 0..frames {
            let base = f * channels;
            let l = slice[base] as f32 / 32768.0;
            let r = if channels > 1 { slice[base + 1] as f32 / 32768.0 } else { l };
            out.push(l);
            out.push(r);
        }
    } else {
        out.resize(out.len() + frames * 2, 0.0);
    }
}

#[cfg(not(target_os = "windows"))]
fn run_wasapi_thread(
    _output_path: &Path,
    _kind: AudioSourceKind,
    _stop_flag: Arc<AtomicBool>,
    _paused: Arc<AtomicBool>,
) -> Result<Option<u64>, String> {
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn resamples_stereo_and_writes_valid_wav() {
        let src_frames = 4410usize;
        let mut src = Vec::with_capacity(src_frames * 2);
        for i in 0..src_frames {
            let s = (i as f32 * 0.05).sin() * 0.4;
            src.push(s);
            src.push(-s);
        }
        let dst = resample_stereo_linear(&src, 44_100, TARGET_SAMPLE_RATE);
        assert_eq!(dst.len(), 4800 * 2);
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = std::env::temp_dir().join(format!("clickcapture-wasapi-{nanos}.wav"));
        let duration_ms = write_stereo_wav(&path, &dst, TARGET_SAMPLE_RATE).unwrap();
        assert_eq!(duration_ms, 100);
        let bytes = fs::read(&path).unwrap();
        assert_eq!(&bytes[0..4], b"RIFF");
        assert_eq!(&bytes[8..12], b"WAVE");
        let _ = fs::remove_file(path);
    }
}
