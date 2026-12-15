//! Deterministic CVF package workload. Run --release, or --smoke for CI.
mod common;
use common::{pixel, Scene};
use cvcap::{
    CvcapReader, CvcapWriter, CvcapWriterConfig, DirtyRect, FrameKind, TileEncoding,
    CVCF_HEADER_BYTES, INDEX_RECORD_BYTES,
};
use std::fs;
use std::path::Path;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const CYCLE: u32 = 32;
fn timestamp(i: u32) -> u32 {
    i * 1000 / 60
}

// Only touch changed pixels. The same sequence doubles as a streaming reference
// during verification, without retaining hundreds of uncompressed frames.
fn update(rgba: &mut [u8], w: u32, h: u32, i: u32) -> Option<DirtyRect> {
    let (scene, x, y, width, height, step) = match i % CYCLE {
        0 => (Scene::Desktop, 0, 0, w, h, i),
        n @ 6..=15 => (Scene::Typing, 0, 128, 128, 32, n - 5),
        16..=23 => (Scene::Scroll, w - w / 3, 64, w / 3, h - 64, i),
        24..=27 => (Scene::Motion, 0, 0, w, h, i),
        _ => return None,
    };
    for dy in 0..height {
        let start = (((y + dy) * w + x) * 4) as usize;
        for (dx, dst) in rgba[start..start + width as usize * 4]
            .chunks_exact_mut(4)
            .enumerate()
        {
            dst.copy_from_slice(&pixel(scene, dx as u32, dy, step));
        }
    }
    Some(DirtyRect {
        x,
        y,
        width,
        height,
    })
}

#[derive(Default)]
struct Timing(Vec<Duration>);

impl Timing {
    fn report(&mut self, name: &str) {
        self.0.sort_unstable();
        let n = self.0.len();
        let ms = |d: Duration| d.as_secs_f64() * 1000.;
        let percentile = |p: usize| ms(self.0[(n * p).div_ceil(100) - 1]);
        println!(
            "{name},n={n},mean_ms={:.5},p50_ms={:.5},p95_ms={:.5},max_ms={:.5}",
            ms(self.0.iter().sum()) / n as f64,
            percentile(50),
            percentile(95),
            percentile(100)
        );
    }
}

#[cfg(feature = "seek-profile")]
#[derive(Default)]
struct SceneSamples {
    owned: Timing,
    shared: Timing,
    stages: Vec<cvcap::reader::SeekProfile>,
}

#[cfg(feature = "seek-profile")]
impl SceneSamples {
    fn report(&mut self, name: &str, expected: usize) {
        assert_eq!(self.stages.len(), expected);
        self.owned.report(&format!("cold_{name}"));
        self.shared.report(&format!("shared_cold_{name}"));
        let mean = |field: fn(&cvcap::reader::SeekProfile) -> Duration| {
            self.stages
                .iter()
                .map(field)
                .sum::<Duration>()
                .as_secs_f64()
                * 1000.
                / expected as f64
        };
        println!(
            "shared_stages_{name},key_read_ms={:.3},key_decode_ms={:.3},key_rows_ms={:.3},base_copy_ms={:.3},delta_read_ms={:.3},delta_apply_ms={:.3}",
            mean(|p| p.key_read), mean(|p| p.key_decode), mean(|p| p.key_rows),
            mean(|p| p.base_copy), mean(|p| p.delta_read), mean(|p| p.delta_apply)
        );
    }
}

fn measure(dir: &Path, width: u32, height: u32, frames: u32, encoding: TileEncoding) {
    let config = CvcapWriterConfig {
        width,
        height,
        encoding,
        ..Default::default()
    };
    let mut rgba = vec![0; (width * height * 4) as usize];
    let mut key = Timing::default();
    let mut delta = Timing::default();
    let mut skip = Timing::default();
    let start = Instant::now();
    let mut writer = CvcapWriter::create(dir, config).unwrap();
    let mut elapsed = start.elapsed();
    for i in 0..frames {
        let dirty = update(&mut rgba, width, height, i);
        let start = Instant::now();
        let kind = writer
            .write_frame_rgba_with_dirty_regions(timestamp(i), &rgba, Some(dirty.as_slice()))
            .unwrap();
        let duration = start.elapsed();
        elapsed += duration;
        let (expected, samples) = match i % CYCLE {
            0 | 24..=27 => (FrameKind::Keyframe, &mut key),
            6..=23 => (FrameKind::DeltaTiles, &mut delta),
            _ => (FrameKind::Skip, &mut skip),
        };
        assert_eq!(kind, expected, "frame {i}");
        samples.0.push(duration);
    }
    let start = Instant::now();
    let manifest = writer
        .finish(Some(timestamp(frames) as u64), false)
        .unwrap();
    elapsed += start.elapsed();
    assert_eq!(manifest.video.frame_count, frames as usize);
    let size = |name: &str| fs::metadata(dir.join(name)).unwrap().len();
    let cvf = size("screen/screen.cvf");
    let idx = size("screen/frames.idx");
    let total = cvf
        + idx
        + size("manifest.json")
        + size("edit.json")
        + size("events.jsonl")
        + size("cursor.jsonl");
    assert_eq!(idx, frames as u64 * INDEX_RECORD_BYTES as u64);
    let seconds = elapsed.as_secs_f64();
    println!(
        "{encoding:?},{width}x{height},threads={},frames={frames},cvf={cvf},idx={idx},package={total},write_ms={:.3},fps={:.2},output_MB_s={:.2}",
        rayon::current_num_threads(), seconds * 1000., frames as f64 / seconds, total as f64 / seconds / 1e6
    );
    key.report("key");
    delta.report("delta");
    skip.report("skip");

    let open = || CvcapReader::open(dir, 4).unwrap();
    let mut reader = open();
    let mut offset = CVCF_HEADER_BYTES as u64;
    for i in 0..frames {
        let rec = reader.entries()[i as usize];
        assert_eq!(rec.t_ms, timestamp(i));
        if rec.kind == FrameKind::Skip {
            assert_eq!((rec.offset, rec.length), (0, 0));
        } else {
            assert_eq!(rec.offset, offset);
            offset += rec.length as u64;
        }
        update(&mut rgba, width, height, i);
        assert!(
            reader.get_frame_at(timestamp(i)).unwrap() == rgba,
            "sequential frame {i}"
        );
    }
    assert_eq!(cvf, offset);
    drop(reader);

    // Coprime stride samples every phase once across different cycles.
    // Cold = empty frame LRU (OS page cache untouched). Hot = immediate repeat.
    let mut cold = Timing::default();
    let mut hot = Timing::default();
    let mut shared_cold = Timing::default();
    let mut shared_hot = Timing::default();
    #[cfg(feature = "seek-profile")]
    let mut scenes: [SceneSamples; 4] = Default::default();
    for sample in 0..CYCLE {
        let i = (sample * 45 + 17) % frames;
        let mut reader = open();
        let t = timestamp(i);
        for j in i - i % CYCLE..=i {
            update(&mut rgba, width, height, j);
        }
        for samples in [&mut cold, &mut hot] {
            let start = Instant::now();
            let actual = reader.get_frame_at(t).unwrap();
            samples.0.push(start.elapsed());
            assert!(actual == rgba, "seek frame {i}");
        }
        drop(reader);
        let mut reader = open();
        let start = Instant::now();
        let actual = reader.get_frame_shared_at(t).unwrap();
        shared_cold.0.push(start.elapsed());
        assert!(*actual == rgba, "shared seek frame {i}");
        #[cfg(feature = "seek-profile")]
        {
            let scene = &mut scenes[match i % CYCLE {
                0..=5 => 0,
                6..=15 => 1,
                16..=23 => 2,
                _ => 3,
            }];
            scene.owned.0.push(*cold.0.last().unwrap());
            scene.shared.0.push(*shared_cold.0.last().unwrap());
            scene.stages.push(reader.seek_profile);
        }
        let start = Instant::now();
        let repeat = reader.get_frame_shared_at(t).unwrap();
        shared_hot.0.push(start.elapsed());
        assert!(std::sync::Arc::ptr_eq(&actual, &repeat));
        assert!(*repeat == rgba, "repeated shared seek frame {i}");
    }
    cold.report("cold");
    hot.report("hot");
    shared_cold.report("shared_cold");
    shared_hot.report("shared_hot");
    #[cfg(feature = "seek-profile")]
    {
        scenes[0].report("desktop", 6);
        scenes[1].report("typing", 10);
        scenes[2].report("scroll", 8);
        scenes[3].report("motion", 8);
    }
}

fn main() {
    let mut smoke = false;
    let mut hd = false;
    let mut codecs = vec![];
    for arg in std::env::args().skip(1) {
        match arg.as_str() {
            "--smoke" => smoke = true,
            "--1080p" => hd = true,
            "zpng" => codecs.push(TileEncoding::Zpng),
            "lz4" => codecs.push(TileEncoding::Lz4),
            "qoi" => codecs.push(TileEncoding::Qoi),
            "webp" => codecs.push(TileEncoding::Webp),
            _ => panic!("usage: package_bench [--smoke | --1080p] [zpng lz4 qoi webp]"),
        }
    }
    assert!(
        smoke || !cfg!(debug_assertions),
        "use --release for measurements"
    );
    if codecs.is_empty() {
        codecs.extend([TileEncoding::Zpng, TileEncoding::Lz4]);
    }
    let (w, h, frames) = if smoke {
        (515, 257, CYCLE)
    } else if hd {
        (1920, 1080, 4 * CYCLE)
    } else {
        (3840, 2160, 4 * CYCLE)
    };
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!("cvcap-bench-{}-{stamp}", std::process::id()));
    for codec in codecs {
        fs::create_dir(&dir).unwrap();
        measure(&dir, w, h, frames, codec);
        fs::remove_dir_all(&dir).unwrap();
    }
}
