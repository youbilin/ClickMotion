//! Serial codec benchmark, separate from the capture pipeline and its Rayon pool.
use cvcap::{lz4, qoi, webp::decode_webp_rgba, zpng};
use std::time::Instant;

#[derive(Clone, Copy, Debug)]
enum Codec {
    Zpng,
    Lz4,
    Qoi,
    WebpM1,
}

impl Codec {
    fn encode(self, rgba: &[u8], w: u32, h: u32) -> Vec<u8> {
        match self {
            Self::Zpng => zpng::encode_zpng(rgba, w, h).unwrap(),
            Self::Lz4 => lz4::encode_lz4(rgba, w, h).unwrap(),
            Self::Qoi => qoi::encode_qoi_rgba(rgba, w, h).unwrap(),
            Self::WebpM1 => {
                let mut config = webp::WebPConfig::new().unwrap();
                config.method = 1;
                config.lossless = 1;
                config.exact = 1;
                config.quality = 75.0;
                config.thread_level = 0;
                webp::Encoder::from_rgba(rgba, w, h)
                    .encode_advanced(&config)
                    .unwrap()
                    .to_vec()
            }
        }
    }

    fn decode(self, payload: &[u8]) -> (Vec<u8>, u32, u32) {
        match self {
            Self::Zpng => zpng::decode_zpng(payload),
            Self::Lz4 => lz4::decode_lz4(payload),
            Self::Qoi => qoi::decode_qoi_rgba(payload),
            Self::WebpM1 => decode_webp_rgba(payload),
        }
        .unwrap()
    }
}

#[derive(Clone, Copy, Debug)]
enum Scene {
    Desktop,
    Typing,
    Scroll,
    Motion,
}

fn pixel(scene: Scene, x: u32, y: u32, i: u32) -> [u8; 4] {
    let text = |x: u32, y: u32| {
        let cell = (x / 9 + 53 * (y / 20)).wrapping_mul(0x9e3779b9);
        x % 9 < 7 && (4..16).contains(&(y % 20)) && cell.rotate_left(y % 20) >> (x % 9) & 1 != 0
    };
    match scene {
        Scene::Desktop if y < 64 => [34, 41, 55, 255],
        Scene::Desktop if x < 260 => [18, 21, 27, 255],
        Scene::Desktop if x % 420 < 320 && text(x, y) => [223, 231, 241, 255],
        Scene::Desktop => [26, 30, 42, 255],
        Scene::Typing if x / 9 + y / 20 * 15 < i % 90 && text(x, y) => [203, 224, 244, 255],
        Scene::Typing if x % 9 == 0 && x / 9 + y / 20 * 15 == i % 90 => [71, 170, 255, 255],
        Scene::Typing => [20, 24, 32, 255],
        Scene::Scroll => {
            let row = y + i * 7;
            if row % 40 == 0 {
                [196, 200, 209, 255]
            } else if text(x, row) {
                [24, 27, 30, 255]
            } else {
                [245, 246, 249, 255]
            }
        }
        Scene::Motion => {
            // Moving gradient with deterministic per-channel grain.
            let n = (x + 1920 * y + 2073600 * i).wrapping_mul(0x9e3779b9);
            let n = (n ^ (n >> 16)).wrapping_mul(0x85ebca6b);
            [
                (x + i * 11 + (n & 31)) as u8,
                (y + i * 19 + (n >> 8 & 31)) as u8,
                (x / 2 + y / 3 + (n >> 16 & 31)) as u8,
                255,
            ]
        }
    }
}

#[derive(Default, Clone, Copy)]
struct Stats {
    raw: usize,
    size: usize,
    enc: f64,
    dec: f64,
}

impl Stats {
    fn print(&self, scene: &str, codec: Codec) {
        println!(
            "{scene},{codec:?},{},{},{:.3},{:.3},{:.2},{:.2}",
            self.raw,
            self.size,
            self.enc * 1000.,
            self.dec * 1000.,
            self.raw as f64 / self.enc / 1e6,
            self.raw as f64 / self.dec / 1e6
        );
    }
}

fn measure(codec: Codec, samples: &[Vec<u8>], w: u32, h: u32, rounds: usize) -> Stats {
    let mut enc = Vec::new();
    let mut dec = Vec::new();
    let mut size = 0;
    for round in 0..=rounds {
        let start = Instant::now();
        let payloads: Vec<_> = samples
            .iter()
            .map(|pixels| codec.encode(pixels, w, h))
            .collect();
        let encode = start.elapsed().as_secs_f64();
        let start = Instant::now();
        let restored: Vec<_> = payloads.iter().map(|data| codec.decode(data)).collect();
        let decode = start.elapsed().as_secs_f64();
        for ((pixels, width, height), original) in restored.iter().zip(samples) {
            assert_eq!((*width, *height), (w, h));
            assert!(pixels == original, "{codec:?} changed RGBA bytes");
        }
        let bytes: usize = payloads.iter().map(Vec::len).sum();
        if round == 0 {
            size = bytes;
        } else {
            assert_eq!(size, bytes);
            enc.push(encode);
            dec.push(decode);
        }
    }
    enc.sort_by(f64::total_cmp);
    dec.sort_by(f64::total_cmp);
    Stats {
        raw: samples.iter().map(Vec::len).sum(),
        size,
        enc: enc[rounds / 2],
        dec: dec[rounds / 2],
    }
}

fn main() {
    let smoke = std::env::args().any(|arg| arg == "--smoke");
    assert!(
        smoke || !cfg!(debug_assertions),
        "run performance measurements with --release"
    );
    let codecs = [Codec::Zpng, Codec::Lz4, Codec::Qoi, Codec::WebpM1];
    let mut totals = [Stats::default(); 4];
    println!("scene,codec,raw_bytes,encoded_bytes,encode_ms,decode_ms,encode_MB_s,decode_MB_s");
    for scene in [Scene::Desktop, Scene::Typing, Scene::Scroll, Scene::Motion] {
        let (w, h, count) = if smoke {
            (341, 97, 2)
        } else {
            match scene {
                Scene::Desktop => (1920, 1080, 1),
                Scene::Motion => (1920, 1080, 2),
                _ => (128, 128, 128),
            }
        };
        let samples: Vec<Vec<u8>> = (0..count)
            .map(|i| {
                (0..w * h)
                    .flat_map(|p| pixel(scene, p % w, p / w, i))
                    .collect()
            })
            .collect();
        for (codec, total) in codecs.into_iter().zip(&mut totals) {
            let s = measure(codec, &samples, w, h, if smoke { 1 } else { 5 });
            s.print(&format!("{scene:?}"), codec);
            total.raw += s.raw;
            total.size += s.size;
            total.enc += s.enc;
            total.dec += s.dec;
        }
    }
    for (codec, total) in codecs.into_iter().zip(totals) {
        total.print("All", codec);
    }
    let [zpng, _, qoi, webp] = totals;
    eprintln!(
        "WebP-m1 time / ZPNG time = {:.2}x, savings vs QOI = {:.2}%",
        webp.enc / zpng.enc,
        100. * (1. - zpng.size as f64 / qoi.size as f64)
    );
}
