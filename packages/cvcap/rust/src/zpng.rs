#[cfg(not(target_arch = "wasm32"))]
use std::cell::RefCell;

fn paeth(a: u8, b: u8, c: u8) -> u8 {
    let p = a as i32 + b as i32 - c as i32;
    let pa = (p - a as i32).abs();
    let pb = (p - b as i32).abs();
    let pc = (p - c as i32).abs();
    if pa <= pb && pa <= pc {
        a
    } else if pb <= pc {
        b
    } else {
        c
    }
}

#[cfg(not(target_arch = "wasm32"))]
fn filter_row(raw: &[u8], previous: Option<&[u8]>, out: &mut [u8]) -> u8 {
    if previous == Some(raw) {
        out.fill(0);
        return 2;
    }
    // Estimate the cheapest predictor from at most 16 evenly spaced pixels.
    // Flat runs and small palettes compress well without introducing new colors.
    let width = raw.len() / 4;
    let mut left_cost = 0u32;
    let mut up_cost = 0u32;
    let mut repeats = 0;
    let samples = width.saturating_sub(1).min(16);
    let stride = (width - 1) / samples.max(1);
    for k in 0..samples {
        let i = (1 + k * stride) * 4;
        repeats += u32::from(raw[i..i + 4] == raw[i - 4..i]);
        if repeats * 2 >= samples as u32 {
            out.copy_from_slice(raw);
            return 0;
        }
        for j in i..i + 4 {
            let cost = |other| u32::from((raw[j].wrapping_sub(other) as i8).unsigned_abs());
            left_cost += cost(raw[j - 4]);
            up_cost += cost(previous.map_or(0, |row| row[j]));
        }
    }
    if samples == 0 || left_cost.min(up_cost) > 160 * samples as u32 {
        out.copy_from_slice(raw);
        return 0;
    }
    if let Some(up) = previous.filter(|_| up_cost < left_cost) {
        for ((dst, &p), &q) in out.iter_mut().zip(raw).zip(up) {
            *dst = p.wrapping_sub(q);
        }
        return 2;
    }
    out[..4].copy_from_slice(&raw[..4]);
    for ((dst, &p), &q) in out[4..].iter_mut().zip(&raw[4..]).zip(raw) {
        *dst = p.wrapping_sub(q);
    }
    1
}

fn unfilter_row(row: &mut [u8], previous: Option<&[u8]>, mode: u8) {
    if mode == 0 {
        return;
    }
    if mode == 2 {
        if let Some(up) = previous {
            for (byte, &above) in row.iter_mut().zip(up) {
                *byte = byte.wrapping_add(above);
            }
        }
        return;
    }
    for i in 0..row.len() {
        let left = if i >= 4 { row[i - 4] } else { 0 };
        let up = previous.map_or(0, |row| row[i]);
        let ul = if i >= 4 {
            previous.map_or(0, |row| row[i - 4])
        } else {
            0
        };
        let pred = if mode == 1 { left } else { paeth(left, up, ul) };
        row[i] = row[i].wrapping_add(pred);
    }
}

#[cfg(not(target_arch = "wasm32"))]
#[derive(Default)]
struct Encoder {
    compressor: Option<zstd::bulk::Compressor<'static>>,
    filtered: Vec<u8>,
    compressed: Vec<u8>,
}

#[cfg(not(target_arch = "wasm32"))]
pub fn encode_zpng(rgba: &[u8], width: u32, height: u32) -> Result<Vec<u8>, String> {
    let expected = crate::checked_rgba_len(width, height)?;
    if width > u16::MAX as u32
        || height > u16::MAX as u32
        || rgba.len() < expected
        || expected + height as usize > crate::MAX_DECODE_BYTES
    {
        return Err("Invalid ZPNG RGBA input".into());
    }
    thread_local! {
        static ENCODER: RefCell<Encoder> = RefCell::default();
    }
    ENCODER.with_borrow_mut(|encoder| {
        let Encoder {
            compressor,
            filtered,
            compressed,
        } = encoder;
        if compressor.is_none() {
            *compressor = Some(zstd::bulk::Compressor::new(1).map_err(|e| e.to_string())?);
        }
        let row_bytes = width as usize * 4;
        let len = expected + height as usize;
        if filtered.len() < len {
            filtered.reserve_exact(len - filtered.len());
            filtered.resize(len, 0);
        }
        let mut previous = None;
        for (row, dest) in rgba[..expected]
            .chunks_exact(row_bytes)
            .zip(filtered.chunks_exact_mut(row_bytes + 1))
        {
            dest[0] = filter_row(row, previous, &mut dest[1..]);
            previous = Some(row);
        }
        compressed.clear();
        compressed.reserve_exact(zstd::zstd_safe::compress_bound(len));
        let result = compressor
            .as_mut()
            .unwrap()
            .compress_to_buffer(&filtered[..len], compressed)
            .map_err(|e| format!("ZPNG zstd encode failed: {e}"))
            .map(|_| {
                let mut out = Vec::with_capacity(8 + compressed.len());
                out.extend_from_slice(&(width as u16).to_le_bytes());
                out.extend_from_slice(&(height as u16).to_le_bytes());
                out.extend_from_slice(&[0, 1, 0, 0]);
                out.extend_from_slice(compressed);
                out
            });
        // The recording thread can reuse 1080p keyframe buffers. Limit per-worker
        // retention to tile sizes and never retain 4K scratch across calls.
        if filtered.capacity() > 9 * 1024 * 1024
            || (filtered.capacity() > 512 * 1024 && rayon::current_thread_index().is_some())
        {
            *filtered = Vec::new();
            *compressed = Vec::new();
        }
        result
    })
}

#[cfg(target_arch = "wasm32")]
fn decompress(bytes: &[u8], expected: usize) -> Result<Vec<u8>, String> {
    let mut decoder = ruzstd::decoding::FrameDecoder::new();
    let mut filtered = vec![0; expected];
    let written = decoder
        .decode_all(bytes, &mut filtered)
        .map_err(|e| format!("ZPNG zstd decode failed: {e}"))?;
    if let Some(checksum) = decoder.get_checksum_from_data() {
        if decoder.get_calculated_checksum() != Some(checksum) {
            return Err("ZPNG checksum mismatch".into());
        }
    }
    filtered.truncate(written);
    Ok(filtered)
}

#[cfg(not(target_arch = "wasm32"))]
fn decompress(bytes: &[u8], expected: usize) -> Result<Vec<u8>, String> {
    zstd::bulk::decompress(bytes, expected).map_err(|e| format!("ZPNG zstd decode failed: {e}"))
}

pub fn decode_zpng(bytes: &[u8]) -> Result<(Vec<u8>, u32, u32), String> {
    if bytes.len() < 8 {
        return Err("ZPNG payload too short".into());
    }
    let width = u16::from_le_bytes([bytes[0], bytes[1]]) as u32;
    let height = u16::from_le_bytes([bytes[2], bytes[3]]) as u32;
    if bytes[6..8] != [0, 0] {
        return Err("Unsupported ZPNG dictionary".into());
    }
    let rgba_len = crate::checked_rgba_len(width, height)?;
    let expected = rgba_len + height as usize;
    if expected > crate::MAX_DECODE_BYTES {
        return Err("ZPNG filtered payload too large".into());
    }
    let mut rgba = decompress(&bytes[8..], expected)?;
    let row_bytes = width as usize * 4;
    if rgba.len() != expected {
        return Err("ZPNG filtered payload length mismatch".into());
    }
    // Compact each row over its filter byte without allocating a second 4K frame.
    for y in 0..height as usize {
        let dst = y * row_bytes;
        let src = dst + y;
        let mode = rgba[src];
        if !matches!(mode, 0 | 1 | 2 | 4) {
            return Err(format!("Unsupported ZPNG row filter {mode}"));
        }
        rgba.copy_within(src + 1..src + 1 + row_bytes, dst);
        let (decoded, rest) = rgba.split_at_mut(dst);
        let previous = (y > 0).then(|| &decoded[dst - row_bytes..]);
        unfilter_row(&mut rest[..row_bytes], previous, mode);
    }
    rgba.truncate(rgba_len);
    Ok((rgba, width, height))
}

#[cfg(all(test, not(target_arch = "wasm32")))]
mod tests {
    use super::*;

    #[test]
    fn zpng_reuses_scratch_across_dimensions_and_preserves_alpha() {
        let mut reference = None;
        for (w, h) in [(129, 3), (1920, 1080), (1, 4), (2, 1), (17, 15), (129, 3)] {
            let pixels: Vec<_> = (0..w * h * 4).map(|n| (n * 53 + n / 19) as u8).collect();
            let encoded = encode_zpng(&pixels, w, h).unwrap();
            let decoded = decode_zpng(&encoded).unwrap();
            assert_eq!((decoded.1, decoded.2), (w, h));
            assert!(pixels == decoded.0);
            if w == 129 {
                assert_eq!(reference.get_or_insert_with(|| encoded.clone()), &encoded);
            }
        }
        assert!(encode_zpng(&[0; 8], 0, 2).is_err());
        assert!(encode_zpng(&[0; 8], 2, 2).is_err());
        assert!(encode_zpng(&[], u32::MAX, u32::MAX).is_err());
    }

    #[test]
    fn zpng_legacy_paeth_and_up_rows_decode_exactly() {
        let mut tile = vec![2, 0, 3, 0, 0, 1, 0, 0];
        let filtered = [
            0, 10, 20, 30, 40, 50, 60, 70, 80, 4, 1, 2, 3, 4, 5, 6, 7, 8, 2, 255, 254, 253, 252,
            251, 250, 249, 248,
        ];
        tile.extend(zstd::bulk::compress(&filtered, 1).unwrap());
        assert_eq!(
            decode_zpng(&tile).unwrap().0,
            [
                10, 20, 30, 40, 50, 60, 70, 80, 11, 22, 33, 44, 55, 66, 77, 88, 10, 20, 30, 40, 50,
                60, 70, 80,
            ]
        );
    }
}
