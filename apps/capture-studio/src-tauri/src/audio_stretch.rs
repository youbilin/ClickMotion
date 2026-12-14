//! Process the recorder's 48 kHz stereo PCM in bounded blocks. Each span
//! emits exactly its allotted samples, including algorithmic latency and fades.
use crate::export::TimelineSpan;
use ssstretch::Stretch;
use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::Path;
use tempfile::NamedTempFile;

const PER_MS: usize = 48;
const BLOCK: usize = 8192;
const FADE: usize = 10 * PER_MS;

struct Track {
    file: File,
    volume: f32,
    remaining: usize,
}

impl Track {
    fn open(path: &Path, volume: f64) -> io::Result<Self> {
        let mut file = File::open(path)?;
        let mut header = [0u8; 44];
        file.read_exact(&mut header)?;
        // External WAVs with extra chunks, float samples or other rates use
        // the existing FFmpeg normalizer instead of guessing a byte offset.
        if &header[..4] != b"RIFF"
            || &header[8..16] != b"WAVEfmt "
            || header[16..24] != [16, 0, 0, 0, 1, 0, 2, 0]
            || header[24..28] != 48000u32.to_le_bytes()
            || header[32..36] != [4, 0, 16, 0]
            || &header[36..40] != b"data"
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Expected recorder stereo PCM16",
            ));
        }
        Ok(Self {
            file,
            volume: volume as f32,
            remaining: 0,
        })
    }

    fn seek(&mut self, span: &TimelineSpan) -> io::Result<()> {
        self.file
            .seek(SeekFrom::Start(44 + span.src_start_ms * 192))?;
        self.remaining = (span.src_end_ms - span.src_start_ms) as usize * PER_MS;
        Ok(())
    }
}

type Stereo = [Vec<f32>; 2];
fn read_mix(tracks: &mut [Track], n: usize) -> io::Result<Stereo> {
    let mut channels = [vec![0.0; n], vec![0.0; n]];
    let mut bytes = vec![0u8; 4 * n];
    for track in tracks {
        let count = track.remaining.min(n);
        track.remaining -= count;
        let mut read = 0;
        while read < count * 4 {
            let bytes_read = track.file.read(&mut bytes[read..count * 4])?;
            if bytes_read == 0 {
                break;
            }
            read += bytes_read;
        }
        for (i, p) in bytes[..read].chunks_exact(4).enumerate() {
            for c in 0..2 {
                channels[c][i] +=
                    track.volume * i16::from_le_bytes([p[2 * c], p[2 * c + 1]]) as f32 / 32768.0;
            }
        }
    }
    Ok(channels)
}

fn write_span(
    out: &mut impl Write,
    tracks: &mut [Track],
    span: &TimelineSpan,
    first: bool,
    last: bool,
) -> io::Result<()> {
    for track in tracks.iter_mut() {
        track.seek(span)?;
    }
    let input = (span.src_end_ms - span.src_start_ms) as usize * PER_MS;
    let output = (span.out_end_ms - span.out_start_ms) as usize * PER_MS;
    let fade = FADE.min(output / 2);
    let mut written = 0;
    let mut write = |samples: &Stereo, skip: &mut usize| -> io::Result<()> {
        let start = (*skip).min(samples[0].len());
        *skip -= start;
        let mut interleaved = Vec::with_capacity(samples[0].len() * 2);
        for i in start..samples[0].len() {
            let distance = if !first && written < fade {
                written
            } else if !last && output - written <= fade {
                output - written - 1
            } else {
                fade
            };
            let gain = if distance < fade {
                0.5 - 0.5 * (std::f32::consts::PI * distance as f32 / fade as f32).cos()
            } else {
                1.0
            };
            interleaved.extend([samples[0][i] * gain, samples[1][i] * gain]);
            written += 1;
        }
        out.write_all(bytemuck::cast_slice(&interleaved))
    };
    if input == output {
        for offset in (0..input).step_by(BLOCK) {
            write(&read_mix(tracks, BLOCK.min(input - offset))?, &mut 0)?;
        }
    } else {
        let mut stretch = Stretch::with_seed(1);
        stretch.preset_default(2, 48000.0);
        let pre = stretch.input_latency();
        let post = stretch.output_latency();
        stretch.seek_vec(
            &read_mix(tracks, pre as usize)?,
            pre,
            input as f64 / output as f64,
        );
        let mut skip = post as usize;
        let mut samples = [Vec::new(), Vec::new()];
        let mut consumed = 0;
        for offset in (0..output).step_by(BLOCK) {
            let count = BLOCK.min(output - offset);
            let limit = (((offset + count) as u128 * input as u128) / output as u128) as usize;
            let n = limit - consumed;
            let chunk = read_mix(tracks, n)?;
            stretch.process_vec(&chunk, n as i32, &mut samples, count as i32);
            write(&samples, &mut skip)?;
            consumed = limit;
        }
        stretch.flush_vec(&mut samples, post);
        write(&samples, &mut skip)?;
    }
    debug_assert_eq!(written, output);
    Ok(())
}

/// FFmpeg's stdin already carries video. Spool just the finished stereo mix
/// as raw float samples in a private temporary file, removed after encoding.
pub fn prepare(spans: &[TimelineSpan], inputs: &[(&Path, f64)]) -> io::Result<NamedTempFile> {
    let mut tracks = inputs
        .iter()
        .map(|&(path, volume)| Track::open(path, volume))
        .collect::<io::Result<Vec<_>>>()?;
    let mut out = NamedTempFile::new()?;
    for (i, span) in spans.iter().enumerate() {
        write_span(&mut out, &mut tracks, span, i == 0, i + 1 == spans.len())?;
    }
    out.flush()?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pitch_duration_and_seams() {
        let dir = tempfile::tempdir().unwrap();
        let wav = dir.path().join("tone.wav");
        let tone: Vec<_> = (0..96000)
            .flat_map(|i| {
                let s = (i as f32 * std::f32::consts::TAU * 440.0 / 48000.0).sin() * 0.5;
                [s, 0.0]
            })
            .collect();
        crate::audio_capture::write_stereo_wav(&wav, &tone, 48000).unwrap();
        for rate in [0.25, 0.5, 2.0, 4.0, 8.0] {
            let duration = (2000.0 / rate) as u64;
            let span = TimelineSpan {
                src_start_ms: 0,
                src_end_ms: 2000,
                out_start_ms: 0,
                out_end_ms: duration,
                rate,
            };
            let file = prepare(&[span.clone(), span], &[(&wav, 0.6), (&wav, 0.4)]).unwrap();
            let bytes = std::fs::read(file.path()).unwrap();
            let n = duration as usize * PER_MS;
            assert_eq!(bytes.len(), n * 16);
            let left: Vec<_> = bytes
                .chunks_exact(8)
                .map(|b| {
                    assert!(f32::from_le_bytes(b[4..].try_into().unwrap()).abs() < 0.0001);
                    f32::from_le_bytes(b[..4].try_into().unwrap())
                })
                .collect();
            assert_eq!(left[n - 1], 0.0);
            assert_eq!(left[n], 0.0);
            let middle = &left[n / 4..3 * n / 4];
            let cycles = middle
                .windows(2)
                .filter(|p| p[0] < 0.0 && p[1] >= 0.0)
                .count();
            let pitch = cycles as f64 * 48000.0 / middle.len() as f64;
            assert!((pitch - 440.0).abs() < 15.0, "{rate}x pitch: {pitch}");
        }
    }
}
