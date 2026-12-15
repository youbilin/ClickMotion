use cvcap::{
    CursorSample, CvcapReader, CvcapWriter, CvcapWriterConfig, EventRecord, EventTarget, NormRect,
    TileEncoding,
};
use std::env;
use std::path::PathBuf;

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() < 3 {
        eprintln!("Usage: cvcap_cli <generate|verify> <dir> [encoding] [--4k]");
        std::process::exit(1);
    }
    let cmd = args[1].as_str();
    let dir = PathBuf::from(&args[2]);

    match cmd {
        "generate-motion" => {
            let mut writer = CvcapWriter::create(&dir, CvcapWriterConfig {
                id: "motion".into(), width: 128, height: 128, tile_size: 32,
                nominal_fps: 60, encoding: TileEncoding::Zpng, ..Default::default()
            }).unwrap();
            let binary = env::var_os("CLICKVIDEO_FFMPEG_PATH").unwrap_or_else(|| "ffmpeg".into());
            let force = args.get(3).is_some_and(|s|s=="ffv1");
            writer.enable_ffv1(binary.into(), force).unwrap();
            let mut frames = Vec::new();
            for i in 0..24u32 {
                let v = if i == 12 || i == 13 {11} else {i} as u8;
                let mut rgba = [v, 255-v, 128, v+1].repeat(128*128);
                if i == 13 {rgba[0] = 99;}
                let t = i*31 + if i >= 11 {200} else {0};
                writer.write_frame_rgba(t, &rgba).unwrap();
                frames.push((t, rgba));
            }
            let m = writer.finish(Some(950),false).unwrap();
            assert_eq!(m.video.encoding,"mkv-ffv1");
            let mut reader = CvcapReader::open(&dir,4).unwrap();
            for (i,(t,rgba)) in frames.iter().enumerate().chain(frames.iter().enumerate().rev()) {
                let e = reader.entries()[i];
                assert_eq!(e.length == 0,force || (8..=12).contains(&i) || i>=21);
                assert_eq!(&reader.get_frame_at(*t+15).unwrap(),rgba,"frame {i}");
            }
        }
        "generate" => {
            let enc_name = args.get(3).map(String::as_str).unwrap_or("cvf-tile-webp");
            let encoding = TileEncoding::from_str(enc_name).expect("valid encoding");
            let large = args.get(4).is_some_and(|arg| arg == "--4k");
            let (w, h) = if large { (3840u32, 2160u32) } else { (320, 180) };
            let mut writer = CvcapWriter::create(
                &dir,
                CvcapWriterConfig {
                    id: "rust_parity_01".to_string(),
                    shot_id: Some("shot_parity".to_string()),
                    created_at: 1_765_731_600_000,
                    mode: "window".to_string(),
                    app_name: "ParityApp.exe".to_string(),
                    window_title: "Parity Window".to_string(),
                    os: "windows".to_string(),
                    width: w,
                    height: h,
                    dpi_scale: 1.5,
                    nominal_fps: 30,
                    encoding,
                    tile_size: 64,
                    keyframe_interval_ms: if large { 400 } else { 1000 },
                },
            )
            .expect("create writer");

            for f in 0..6u32 {
                let mut rgba = vec![0u8; (w * h * 4) as usize];
                for y in 0..h {
                    for x in 0..w {
                        let i = ((y * w + x) * 4) as usize;
                        rgba[i] = 24;
                        rgba[i + 1] = 32;
                        rgba[i + 2] = 48;
                        rgba[i + 3] = 255;
                    }
                }
                if f >= 3 {
                    if large {
                        let end = rgba.len();
                        rgba[end - 4..].copy_from_slice(&[17, 34, 51, f as u8]);
                    }
                    for y in 40..90 {
                        for x in 80..130 {
                            let i = ((y * w + x) * 4) as usize;
                            rgba[i] = 240;
                            rgba[i + 1] = 90 + (f as u8) * 20;
                            rgba[i + 2] = 60;
                            rgba[i + 3] = 255;
                        }
                    }
                }
                writer.write_frame_rgba(f * 100, &rgba).expect("write frame");
            }
            writer.push_cursor(CursorSample {
                t: 0,
                nx: 0.1,
                ny: 0.1,
                visible: true,
                shape: "arrow".to_string(),
                down: false,
            });
            writer.push_cursor(CursorSample {
                t: 300,
                nx: 0.3,
                ny: 0.35,
                visible: true,
                shape: "hand".to_string(),
                down: true,
            });
            writer.push_event(EventRecord {
                t: 300,
                kind: "click".to_string(),
                nx: 0.3,
                ny: 0.35,
                keys: None,
                delta_y: None,
                target: Some(EventTarget {
                    name: "Save".to_string(),
                    control_type: "Button".to_string(),
                    bbox: Some(NormRect { x: 0.25, y: 0.22, w: 0.15, h: 0.1 }),
                    source: "uia".to_string(),
                    is_password: false,
                }),
            });
            writer.finish(Some(600), true).expect("finish");
            println!("OK");
        }
        "verify" => {
            let mut reader = CvcapReader::open(&dir, 16).expect("open cvcap");
            let count = reader.manifest.video.frame_count;
            assert!(count > 0, "empty frame_count");
            if reader.manifest.video.encoding == "mkv-ffv1" && reader.entries().is_empty() {
                let first = reader.get_frame_at(0).expect("decode first FFV1 frame");
                let last_t = (((count.saturating_sub(1)) as u64 * 1000)
                    / reader.manifest.video.nominal_fps.max(1) as u64) as u32;
                let last = reader.get_frame_at(last_t).expect("decode last FFV1 frame");
                assert_eq!(first.len(), (reader.manifest.video.width * reader.manifest.video.height * 4) as usize);
                assert_eq!(last.len(), first.len());
                println!("VERIFIED frames={count}");
                return;
            }
            let first_t = reader.entries()[0].t_ms;
            let last_t = reader.entries()[count - 1].t_ms;
            let f0 = reader.get_frame_at(first_t).expect("decode first");
            let f1 = reader.get_frame_at(last_t).expect("decode last");
            assert_eq!(f0.len(), (reader.manifest.video.width * reader.manifest.video.height * 4) as usize);
            assert_eq!(f1.len(), f0.len());
            println!("VERIFIED frames={count}");
        }
        _ => {
            eprintln!("Unknown subcommand: {cmd}");
            std::process::exit(1);
        }
    }
}
