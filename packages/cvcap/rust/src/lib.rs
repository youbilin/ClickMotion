#[cfg(not(target_arch = "wasm32"))]
mod ffv1;
#[cfg(not(target_arch = "wasm32"))]
pub mod format;
pub mod qoi;
#[cfg(not(target_arch = "wasm32"))]
pub mod reader;
#[cfg(not(target_arch = "wasm32"))]
pub mod webp;
pub mod zpng;
pub mod lz4;
#[cfg(not(target_arch = "wasm32"))]
pub mod writer;
#[cfg(target_arch = "wasm32")]
mod wasm;

#[cfg(not(target_arch = "wasm32"))]
pub use format::*;
#[cfg(not(target_arch = "wasm32"))]
pub use reader::{CvcapReader, FrameUpdate};
#[cfg(not(target_arch = "wasm32"))]
pub use writer::{CvcapWriter, CvcapWriterConfig};

const MAX_DECODE_BYTES: usize = 512 * 1024 * 1024;

fn checked_rgba_len(width: u32, height: u32) -> Result<usize, String> {
    (width as usize)
        .checked_mul(height as usize)
        .and_then(|n| n.checked_mul(4))
        .filter(|n| (1..=MAX_DECODE_BYTES).contains(n))
        .ok_or_else(|| format!("Invalid or oversized RGBA dimensions {width}x{height}"))
}

#[cfg(all(test, not(target_arch = "wasm32")))]
mod tests {
    use super::*;
    use std::fs;
    use std::time::{Instant, SystemTime, UNIX_EPOCH};

    fn make_temp_dir(tag: &str) -> std::path::PathBuf {
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        std::env::temp_dir().join(format!("cvcap-rust-{tag}-{nanos}"))
    }

    fn paint_ui_frame(w: u32, h: u32, typing_step: u32, scroll_offset: u32) -> Vec<u8> {
        let mut rgba = vec![0u8; (w * h * 4) as usize];
        for y in 0..h {
            for x in 0..w {
                let idx = ((y * w + x) * 4) as usize;
                let (r, g, b) = if y < 56 {
                    (22, 27, 38)
                } else if x < 240 {
                    (19, 21, 26)
                } else {
                    (11, 12, 15)
                };
                rgba[idx] = r;
                rgba[idx + 1] = g;
                rgba[idx + 2] = b;
                rgba[idx + 3] = 255;
            }
        }
        // Typing area in bottom-center
        for c in 0..typing_step {
            let bx = 320 + c * 22;
            let by = 400;
            for dy in 0..18 {
                for dx in 0..14 {
                    if bx + dx < w && by + dy < h {
                        let idx = (((by + dy) * w + (bx + dx)) * 4) as usize;
                        rgba[idx] = 235;
                        rgba[idx + 1] = 240;
                        rgba[idx + 2] = 248;
                    }
                }
            }
        }
        // Scrollable list strip on right
        if scroll_offset > 0 {
            for item in 0..6u32 {
                let iy = (160 + item * 96 + scroll_offset * 12) % (h - 80);
                for dy in 0..32 {
                    for dx in 0..520 {
                        let px = 420 + dx;
                        let py = iy + dy;
                        if px < w && py < h {
                            let idx = ((py * w + px) * 4) as usize;
                            rgba[idx] = 48;
                            rgba[idx + 1] = 110;
                            rgba[idx + 2] = 220;
                        }
                    }
                }
            }
        }
        rgba
    }

    #[test]
    fn reject_invalid_tiles_before_reconstructing_pixels() {
        let mut qoi = qoi::encode_qoi_rgba(&[0, 0, 0, 255], 1, 1).unwrap();
        qoi[14] = 0xc1;
        assert!(qoi::decode_qoi_rgba(&qoi).unwrap_err().contains("count"));
        qoi[14] = 0xff;
        assert!(qoi::decode_qoi_rgba(&qoi).unwrap_err().contains("Truncated"));
        qoi[4..12].fill(255);
        assert!(qoi::decode_qoi_rgba(&qoi).unwrap_err().contains("oversized"));

        let mut lz4 = lz4::encode_lz4(&[0; 4], 1, 1).unwrap();
        lz4[8..12].fill(255);
        assert!(lz4::decode_lz4(&lz4).unwrap_err().contains("length"));
        let mut zpng = zpng::encode_zpng(&[0; 8], 2, 1).unwrap();
        zpng[0] = 1;
        assert!(zpng::decode_zpng(&zpng).is_err());
        zpng[..4].fill(255);
        assert!(zpng::decode_zpng(&zpng).unwrap_err().contains("oversized"));
    }

    #[test]
    fn qoi_and_webp_roundtrip_pixel_exact() {
        let frame = paint_ui_frame(320, 180, 5, 2);
        let qoi = qoi::encode_qoi_rgba(&frame, 320, 180).unwrap();
        let (dec_qoi, qw, qh) = qoi::decode_qoi_rgba(&qoi).unwrap();
        assert_eq!((qw, qh), (320, 180));
        assert_eq!(dec_qoi, frame);

        let webp = webp::encode_webp_rgba(&frame, 320, 180).unwrap();
        let (dec_webp, ww, wh) = webp::decode_webp_rgba(&webp).unwrap();
        assert_eq!((ww, wh), (320, 180));
        assert_eq!(dec_webp, frame);
    }

    #[test]
    fn writer_reader_1080p60_5sec_zero_byte_skip_zero_error_and_fast_seek() {
        for encoding in [TileEncoding::Qoi, TileEncoding::Webp] {
            let dir = make_temp_dir(encoding.as_str());
            let (w, h) = (1920u32, 1080u32);
            let mut writer = CvcapWriter::create(
                &dir,
                CvcapWriterConfig {
                    id: "bench_1080p".to_string(),
                    width: w,
                    height: h,
                    nominal_fps: 60,
                    encoding,
                    tile_size: 128,
                    keyframe_interval_ms: 2000,
                    ..Default::default()
                },
            )
            .unwrap();

            // 5 seconds @ 60fps = 300 frames:
            // 0..120 static, 120..210 localized typing, 210..300 scroll bursts
            let mut ground_truth: Vec<(u32, Vec<u8>)> = Vec::new();
            let mut static_skip_count = 0usize;
            for i in 0..300u32 {
                let t_ms = (i * 1000) / 60;
                let typing = if (120..210).contains(&i) { (i - 120) / 8 + 1 } else if i >= 210 { 12 } else { 0 };
                let scroll = if i >= 210 { (i - 210) / 4 + 1 } else { 0 };
                let frame = paint_ui_frame(w, h, typing, scroll);
                let kind = writer.write_frame_rgba(t_ms, &frame).unwrap();
                if i > 0 && i < 120 {
                    assert_eq!(kind, FrameKind::Skip);
                    static_skip_count += 1;
                }
                if i == 0 || i == 60 || i == 150 || i == 250 || i == 299 {
                    ground_truth.push((t_ms, frame));
                }
            }
            assert!(static_skip_count >= 110);

            writer.push_cursor(CursorSample {
                t: 0,
                nx: 0.2,
                ny: 0.2,
                visible: true,
                shape: "arrow".to_string(),
                down: false,
            });
            writer.push_cursor(CursorSample {
                t: 2000,
                nx: 0.6,
                ny: 0.5,
                visible: true,
                shape: "ibeam".to_string(),
                down: true,
            });
            writer.push_event(EventRecord {
                t: 2000,
                kind: "click".to_string(),
                nx: 0.6,
                ny: 0.5,
                keys: None,
                delta_y: None,
                target: Some(EventTarget {
                    name: "Editor".to_string(),
                    control_type: "Edit".to_string(),
                    bbox: Some(NormRect { x: 0.5, y: 0.4, w: 0.2, h: 0.08 }),
                    source: "uia".to_string(),
                    is_password: false,
                }),
            });

            let manifest = writer.finish(Some(5000), true).unwrap();
            assert_eq!(manifest.video.frame_count, 300);

            let mut reader = CvcapReader::open(&dir, 64).unwrap();
            // Verify 0-byte static frame entries in frames.idx
            for idx_rec in &reader.entries()[1..120] {
                assert_eq!(idx_rec.kind, FrameKind::Skip);
                assert_eq!(idx_rec.length, 0);
                assert_eq!(idx_rec.offset, 0);
            }

            // Pixel-exact 0-error check
            for (t_ms, expected) in &ground_truth {
                let actual = reader.get_frame_at(*t_ms).unwrap();
                assert_eq!(&actual, expected, "pixel mismatch at t={t_ms}ms ({})", encoding.as_str());
            }

            // 10 random seeks benchmark (warm keyframe/LRU realistic access)
            let seek_times = [166u32, 833, 1500, 2100, 2400, 2850, 3300, 3750, 4200, 4800];
            let t0 = Instant::now();
            for &t in &seek_times {
                let _ = reader.get_frame_at(t).unwrap();
            }
            let avg_ms = t0.elapsed().as_secs_f64() * 1000.0 / seek_times.len() as f64;
            eprintln!("[cvcap-rust] {} 1080p60 10-seek avg = {:.2}ms", encoding.as_str(), avg_ms);

            // Cursor interpolation check
            let cur = reader.get_cursor_at(1000);
            assert!((cur.nx - 0.4).abs() < 1e-4);

            let _ = fs::remove_dir_all(dir);
        }
    }

    #[test]
    fn shared_frames_survive_skips_deltas_eviction_and_owned_mutation() {
        use std::sync::Arc;

        let dir = make_temp_dir("snapshots");
        let mut writer = CvcapWriter::create(
            &dir,
            CvcapWriterConfig {
                width: 257,
                height: 65,
                encoding: TileEncoding::Zpng,
                tile_size: 32,
                keyframe_interval_ms: 100,
                ..Default::default()
            },
        )
        .unwrap();
        let mut pixels = vec![0u8; 257 * 65 * 4];
        writer.write_frame_rgba(0, &pixels).unwrap();
        writer.write_frame_rgba(10, &pixels).unwrap();
        for i in 2..=12 {
            // Nine tiles, including a partial tile at the bottom-right edge.
            pixels[64 * 257 * 4..].fill(i);
            let kind = writer.write_frame_rgba(i as u32 * 10, &pixels).unwrap();
            assert_eq!(
                kind,
                if i == 10 {
                    FrameKind::Keyframe
                } else {
                    FrameKind::DeltaTiles
                }
            );
        }
        writer.finish(None, false).unwrap();
        let mut reader = CvcapReader::open(&dir, 4).unwrap();
        let first = reader.get_frame_shared_at(0).unwrap();
        assert!(Arc::ptr_eq(
            &first,
            &reader.get_frame_shared_at(10).unwrap()
        ));
        let second = reader.get_frame_shared_at(20).unwrap();
        let mut owned = reader.get_frame_at(20).unwrap();
        owned.fill(255);
        assert!(Arc::ptr_eq(
            &second,
            &reader.get_frame_shared_at(20).unwrap()
        ));
        for i in 3..=12 {
            let snapshot = reader.get_frame_shared_at(i * 10).unwrap();
            assert_eq!(snapshot.last(), Some(&(i as u8)));
        }
        assert!(first.iter().all(|&b| b == 0));
        assert!(second[64 * 257 * 4..].iter().all(|&b| b == 2));
        let reloaded = reader.get_frame_shared_at(20).unwrap();
        assert!(!Arc::ptr_eq(&reloaded, &second));
        assert_eq!(reloaded, second);
        assert_eq!(*reader.get_frame_shared_at(120).unwrap(), pixels);
        drop(reader);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn frame_updates_only_patch_the_matching_base_across_skips_and_seeks() {
        use std::sync::{Arc, Weak};

        for encoding in [
            TileEncoding::Qoi,
            TileEncoding::Webp,
            TileEncoding::Lz4,
            TileEncoding::Zpng,
        ] {
            let dir = make_temp_dir("damage");
            let mut writer = CvcapWriter::create(
                &dir,
                CvcapWriterConfig {
                    width: 129,
                    height: 65,
                    encoding,
                    tile_size: 32,
                    keyframe_interval_ms: 100,
                    ..Default::default()
                },
            )
            .unwrap();
            let mut pixels = [15, 17, 22, 255].repeat(129 * 65);
            writer.write_frame_rgba(0, &pixels).unwrap();
            writer.write_frame_rgba(10, &pixels).unwrap();
            for (ms, x, y) in [(20, 128, 64), (30, 7, 33), (40, 128, 64), (100, 77, 19)] {
                pixels[(y * 129 + x) * 4] = ms as u8;
                writer.write_frame_rgba(ms, &pixels).unwrap();
            }
            writer.finish(None, false).unwrap();

            let mut reader = CvcapReader::open(&dir, 4).unwrap();
            let first = reader.get_frame_update_at(0).unwrap();
            let base = Arc::downgrade(first.rgba());
            assert!(first.dirty_since(&Weak::new()).is_none());
            let skipped = reader.get_frame_update_at(10).unwrap();
            assert_eq!(skipped.dirty_since(&base), Some(&[][..]));
            let update = reader.get_frame_update_at(40).unwrap();
            let tiles = update.dirty_since(&base).unwrap();
            assert!(tiles.contains(&DirtyRect {
                x: 128,
                y: 64,
                width: 1,
                height: 1
            }));
            assert!(tiles.contains(&DirtyRect {
                x: 0,
                y: 32,
                width: 32,
                height: 32
            }));
            let mut reconstructed = first.rgba().as_ref().clone();
            for r in tiles {
                for y in r.y..r.y + r.height {
                    let start = ((y * 129 + r.x) * 4) as usize;
                    let range = start..start + r.width as usize * 4;
                    reconstructed[range.clone()].copy_from_slice(&update.rgba()[range]);
                }
            }
            assert_eq!(&reconstructed, update.rgba().as_ref());
            let unrelated = Arc::new(first.rgba().as_ref().clone());
            assert!(update.dirty_since(&Arc::downgrade(&unrelated)).is_none());
            let newest = Arc::downgrade(update.rgba());
            let back = reader.get_frame_update_at(20).unwrap();
            assert!(back.dirty_since(&newest).is_none());
            assert!(back.dirty_since(&base).is_some());
            let cached = reader.get_frame_update_at(40).unwrap();
            assert!(cached.dirty_since(&Arc::downgrade(back.rgba())).is_none());
            let next_key = reader.get_frame_update_at(100).unwrap();
            assert!(next_key.dirty_since(&newest).is_none());
            drop(reader);
            fs::remove_dir_all(dir).unwrap();
        }
    }

    #[test]
    fn long_seek_discards_over_budget_damage_without_losing_pixels() {
        use std::sync::Arc;

        let dir = make_temp_dir("damage-limit");
        let mut writer = CvcapWriter::create(
            &dir,
            CvcapWriterConfig {
                width: 2048,
                height: 1024,
                tile_size: 16,
                encoding: TileEncoding::Lz4,
                ..Default::default()
            },
        )
        .unwrap();
        let mut pixels = vec![0; 2048 * 1024 * 4];
        writer.write_frame_rgba(0, &pixels).unwrap();
        pixels[..2048 * 512 * 4].fill(123);
        assert_eq!(
            writer.write_frame_rgba(10, &pixels).unwrap(),
            FrameKind::DeltaTiles
        );
        *pixels.last_mut().unwrap() = 255;
        assert_eq!(
            writer.write_frame_rgba(20, &pixels).unwrap(),
            FrameKind::DeltaTiles
        );
        writer.finish(None, false).unwrap();

        let mut reader = CvcapReader::open(&dir, 4).unwrap();
        let base = Arc::downgrade(&reader.get_frame_shared_at(0).unwrap());
        let update = reader.get_frame_update_at(20).unwrap();
        assert!(update.dirty_since(&base).is_none());
        assert!(**update.rgba() == pixels);
        let exact = reader.get_frame_update_at(10).unwrap();
        assert_eq!(exact.dirty_since(&base).unwrap().len(), 4096);
        drop(reader);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn streamed_deltas_reuse_pixels_but_keep_distinct_gpu_identities() {
        let dir = make_temp_dir("streaming");
        let mut writer = CvcapWriter::create(&dir, CvcapWriterConfig {
            width: 2048, height: 1024, tile_size: 128, encoding: TileEncoding::Zpng, ..Default::default()
        }).unwrap();
        let mut rgba = vec![0;2048*1024*4];
        for i in 0..5 {
            rgba[0] = i as u8;
            writer.write_frame_rgba(i*100,&rgba).unwrap();
        }
        writer.finish(Some(500),false).unwrap();
        let mut reader = CvcapReader::open(&dir,4).unwrap();
        let first = reader.get_frame_update_at(100).unwrap();
        let ptr = first.rgba().as_ptr();
        let id = std::sync::Arc::downgrade(first.rgba());
        drop(first);
        let second = reader.get_frame_update_at(200).unwrap();
        assert_eq!(ptr,second.rgba().as_ptr());
        assert_eq!(second.dirty_since(&id).unwrap().len(),1);
        assert_eq!(reader.get_frame_update_at(300).unwrap().rgba()[0],3);
        assert_eq!(second.rgba()[0],2);
        assert_eq!(reader.get_frame_update_at(100).unwrap().rgba()[0],1);
        drop(reader);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn cold_seek_keeps_last_tile_and_checks_covered_payloads() {
        for encoding in [TileEncoding::Zpng, TileEncoding::Lz4] {
            let dir = make_temp_dir("cold-deltas");
            let mut writer = CvcapWriter::create(
                &dir,
                CvcapWriterConfig {
                    width: 257,
                    height: 33,
                    encoding,
                    tile_size: 32,
                    ..Default::default()
                },
            )
            .unwrap();
            let mut pixels = vec![0; 257 * 33 * 4];
            let bottom = 257 * 32 * 4;
            writer.write_frame_rgba(0, &pixels).unwrap();
            // Nine cells, including the 1x1 bottom right. Later only the
            // first eight change, so the oldest partial cell must survive.
            pixels[bottom..].fill(17);
            writer.write_frame_rgba(10, &pixels).unwrap();
            let first = pixels.clone();
            writer.write_frame_rgba(20, &pixels).unwrap();
            pixels[bottom..bottom + 256 * 4].fill(33);
            writer.write_frame_rgba(30, &pixels).unwrap();
            pixels[bottom..bottom + 32 * 4].fill(55);
            writer.write_frame_rgba(40, &pixels).unwrap();
            writer.finish(None, false).unwrap();

            let mut reader = CvcapReader::open(&dir, 4).unwrap();
            let delta = reader.entries()[1];
            assert_eq!(delta.kind, FrameKind::DeltaTiles);
            let last = reader.get_frame_shared_at(40).unwrap();
            assert_eq!(*last, pixels);
            assert_eq!(reader.get_frame_at(20).unwrap(), first);
            assert!(reader.get_frame_at(0).unwrap().iter().all(|&b| b == 0));
            assert!(std::sync::Arc::ptr_eq(&last, &reader.get_frame_shared_at(40).unwrap()));
            drop(reader);

            // Break only the Zstd magic / LZ4 output length of an overwritten
            // tile. Neither the newer delta nor its private base may leak out.
            let stream = dir.join("screen/screen.cvf");
            let mut data = fs::read(&stream).unwrap();
            data[delta.offset as usize + 8 + 8 + 8] ^= 0xff;
            fs::write(stream, data).unwrap();
            let mut reader = CvcapReader::open(&dir, 4).unwrap();
            assert!(reader.get_frame_shared_at(40).is_err());
            let key = reader.get_frame_shared_at(0).unwrap();
            assert!(reader.get_frame_shared_at(40).is_err());
            assert!(key.iter().all(|&b| b == 0));
            drop(reader);
            fs::remove_dir_all(dir).unwrap();
        }
    }

    #[test]
    fn invalid_delta_does_not_damage_the_cached_reference() {
        for codec in [TileEncoding::Zpng, TileEncoding::Lz4] {
            let dir = make_temp_dir("invalid-delta");
            let mut writer = CvcapWriter::create(
                &dir,
                CvcapWriterConfig {
                    width: 256,
                    height: 32,
                    encoding: codec,
                    tile_size: 16,
                    ..Default::default()
                },
            )
            .unwrap();
            let mut pixels = vec![0u8; 256 * 32 * 4];
            writer.write_frame_rgba(0, &pixels).unwrap();
            pixels[..256 * 4].fill(255);
            writer.write_frame_rgba(17, &pixels).unwrap();
            writer.finish(None, false).unwrap();
            let stream = dir.join("screen/screen.cvf");
            let mut data = fs::read(&stream).unwrap();
            let reader = CvcapReader::open(&dir, 4).unwrap();
            let delta = reader.entries()[1];
            drop(reader);
            assert_eq!(delta.kind, FrameKind::DeltaTiles);
            let start = delta.offset as usize;
            // Make the first tile claim the wrong width before parallel decode.
            data[start + 16] = 15;
            fs::write(&stream, &data).unwrap();
            let mut reader = CvcapReader::open(&dir, 4).unwrap();
            let original = reader.get_frame_shared_at(0).unwrap();
            assert!(reader
                .get_frame_at(17)
                .unwrap_err()
                .contains("Tile size mismatch"));
            assert!(original.iter().all(|&b| b == 0));
            assert!(std::sync::Arc::ptr_eq(
                &original,
                &reader.get_frame_shared_at(0).unwrap()
            ));
            drop(reader);
            fs::remove_dir_all(dir).unwrap();
        }
    }

    #[test]
    fn dirty_region_hints_map_to_tiles_and_preserve_pixels() {
        let dir = make_temp_dir("dirty-hints");
        let (w, h) = (256u32, 128u32);
        let mut writer = CvcapWriter::create(
            &dir,
            CvcapWriterConfig {
                id: "dirty_hints".to_string(),
                width: w,
                height: h,
                encoding: TileEncoding::Qoi,
                tile_size: 128,
                ..Default::default()
            },
        )
        .unwrap();
        let first = vec![10u8; (w * h * 4) as usize];
        writer.write_frame_rgba(0, &first).unwrap();
        let mut second = first.clone();
        let changed = ((17 * w + 9) * 4) as usize;
        second[changed..changed + 4].copy_from_slice(&[200, 100, 50, 255]);
        // Coalesced move metadata touches both tiles, only the first changed.
        let regions = [DirtyRect {
            x: 0,
            y: 0,
            width: w,
            height: h,
        }, DirtyRect {
            x: 9,
            y: 17,
            width: 1,
            height: 1,
        }];
        assert_eq!(
            writer
                .write_frame_rgba_with_dirty_regions(33, &second, Some(&regions))
                .unwrap(),
            FrameKind::DeltaTiles
        );
        assert_eq!(
            writer
                .write_frame_rgba_with_dirty_regions(66, &second, Some(&regions))
                .unwrap(),
            FrameKind::Skip
        );
        let mut third = second.clone();
        third[900] ^= 1;
        let mut invalid = regions;
        invalid[0].width = 0;
        assert_eq!(
            writer.write_frame_rgba_with_dirty_regions(99, &third, Some(&invalid)).unwrap(),
            FrameKind::DeltaTiles
        );
        writer.finish(Some(133), false).unwrap();

        let mut reader = CvcapReader::open(&dir, 8).unwrap();
        assert_eq!(reader.entries()[1].kind, FrameKind::DeltaTiles);
        assert_eq!(reader.get_frame_at(33).unwrap(), second);
        assert_eq!(reader.get_frame_at(66).unwrap(), second);
        assert_eq!(reader.get_frame_at(99).unwrap(), third);
        assert!(reader.manifest.source.compositor.is_none());
        assert!(reader.manifest.video.dirty_source.is_none());
        let _ = fs::remove_dir_all(dir);
    }
}
