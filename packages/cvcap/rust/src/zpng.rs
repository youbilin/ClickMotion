#[cfg(not(target_arch = "wasm32"))]
use rayon::prelude::*;
#[cfg(not(target_arch = "wasm32"))]
use std::cell::RefCell;

// The concatenated Zstandard frames contain one continuous sequence of
// filtered bytes. No padding, index or predictor reset at a frame boundary.
#[cfg(not(target_arch = "wasm32"))]
const PART_BYTES: usize = 1024 * 1024;
#[cfg(not(target_arch = "wasm32"))]
const SPLIT_THRESHOLD: usize = 8 * PART_BYTES;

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
pub(crate) struct Encoder {
    compressor: Option<zstd::bulk::Compressor<'static>>,
    filtered: Vec<u8>,
    compressed: Vec<u8>,
}

#[cfg(not(target_arch = "wasm32"))]
impl Encoder {
    // A recording owns one encoder. The payload can be written straight to CVF
    // before the next call, without copying it out of the compression buffer.
    pub(crate) fn encode(
        &mut self,
        rgba: &[u8],
        width: u32,
        height: u32,
        parallel: bool,
    ) -> Result<&[u8], String> {
        let expected = crate::checked_rgba_len(width, height)?;
        let len = expected + height as usize;
        if width > u16::MAX as u32
            || height > u16::MAX as u32
            || rgba.len() < expected
            || len > crate::MAX_DECODE_BYTES
        {
            return Err("Invalid ZPNG RGBA input".into());
        }
        let Self {
            compressor,
            filtered,
            compressed,
        } = self;
        let stride = width as usize * 4;
        let pitch = stride + 1;
        if filtered.len() < len {
            filtered.reserve_exact(len - filtered.len());
            filtered.resize(len, 0);
        }
        // Read predictors from the original RGBA, including the row above each
        // band. Boundaries must not reset Up.
        let filter_band = |first: usize, band: &mut [u8]| {
            let mut src = first * stride;
            for dest in band.chunks_exact_mut(pitch) {
                let prev = (src != 0).then(|| &rgba[src - stride..src]);
                dest[0] = filter_row(&rgba[src..src + stride], prev, &mut dest[1..]);
                src += stride;
            }
        };
        if parallel && len >= 4 * 1024 * 1024 && rayon::current_num_threads() > 1 {
            let rows = (256 * 1024 / pitch).max(1);
            filtered[..len]
                .par_chunks_mut(rows * pitch)
                .enumerate()
                .for_each(|(i, band)| filter_band(i * rows, band));
        } else {
            filter_band(0, &mut filtered[..len]);
        }
        let split = parallel && len >= SPLIT_THRESHOLD;
        let part_bound = zstd::zstd_safe::compress_bound(PART_BYTES);
        let bound = 8 + if split {
            len.div_ceil(PART_BYTES) * part_bound
        } else {
            zstd::zstd_safe::compress_bound(len)
        };
        if compressed.len() < bound {
            compressed.reserve_exact(bound - compressed.len());
            compressed.resize(bound, 0);
        }
        compressed[..2].copy_from_slice(&(width as u16).to_le_bytes());
        compressed[2..4].copy_from_slice(&(height as u16).to_le_bytes());
        compressed[4..8].copy_from_slice(&[0, 1, 0, 0]);
        let written = if split {
            compress_parts(&filtered[..len], &mut compressed[8..bound], part_bound)?
        } else {
            if compressor.is_none() {
                *compressor = Some(zstd::bulk::Compressor::new(1).map_err(|e| e.to_string())?);
            }
            compressor
                .as_mut()
                .unwrap()
                .compress_to_buffer(&filtered[..len], &mut compressed[8..])
                .map_err(|e| format!("ZPNG zstd encode failed: {e}"))?
        };
        Ok(&compressed[..8 + written])
    }
}

#[cfg(not(target_arch = "wasm32"))]
fn compress_parts(src: &[u8], out: &mut [u8], slot: usize) -> Result<usize, String> {
    // Each worker owns one disjoint slot in the Writer's existing scratch.
    let lengths: Result<Vec<_>, _> = out
        .par_chunks_mut(slot)
        .enumerate()
        .map(|(i, dst)| {
            let start = i * PART_BYTES;
            let part = &src[start..src.len().min(start + PART_BYTES)];
            zstd::bulk::compress_to_buffer(part, dst, 1)
                .map_err(|e| format!("ZPNG zstd encode failed: {e}"))
        })
        .collect();
    let mut written = 0;
    for (i, n) in lengths?.into_iter().enumerate() {
        let start = i * slot;
        if written != start {
            out.copy_within(start..start + n, written);
        }
        written += n;
    }
    Ok(written)
}

#[cfg(not(target_arch = "wasm32"))]
pub fn encode_zpng(rgba: &[u8], width: u32, height: u32) -> Result<Vec<u8>, String> {
    thread_local! {
        static ENCODER: RefCell<Encoder> = RefCell::default();
    }
    ENCODER.with_borrow_mut(|encoder| {
        // Tile workers and the serial codec benchmark keep their own bounded scratch.
        let result = encoder
            .encode(rgba, width, height, false)
            .map(<[u8]>::to_vec);
        if encoder.filtered.capacity() > 9 * 1024 * 1024
            || (encoder.filtered.capacity() > 512 * 1024 && rayon::current_thread_index().is_some())
        {
            encoder.filtered = Vec::new();
            encoder.compressed = Vec::new();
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
    if expected >= SPLIT_THRESHOLD && rayon::current_num_threads() > 1 {
        if let Some(parts) = split_frames(bytes, expected) {
            let mut filtered = vec![0; expected];
            let results: Result<Vec<_>, String> = filtered
                .par_chunks_mut(PART_BYTES)
                .enumerate()
                .map(|(i, dst)| {
                    let n = zstd::bulk::decompress_to_buffer(parts[i], dst)
                        .map_err(|e| format!("ZPNG zstd decode failed: {e}"))?;
                    if n != dst.len() {
                        return Err("ZPNG part length mismatch".into());
                    }
                    Ok(())
                })
                .collect();
            results?;
            return Ok(filtered);
        }
    }
    zstd::bulk::decompress(bytes, expected).map_err(|e| format!("ZPNG zstd decode failed: {e}"))
}

// Only parallelize the Writer's exact layout. Other sizes, unknown content
// lengths and older single-frame payloads use the original bounded decoder.
#[cfg(not(target_arch = "wasm32"))]
fn split_frames(mut bytes: &[u8], mut remaining: usize) -> Option<Vec<&[u8]>> {
    let mut parts = Vec::with_capacity(remaining.div_ceil(PART_BYTES));
    while remaining > 0 {
        let n = remaining.min(PART_BYTES);
        if zstd::zstd_safe::get_frame_content_size(bytes).ok()?? != n as u64 {
            return None;
        }
        let size = zstd::zstd_safe::find_frame_compressed_size(bytes).ok()?;
        parts.push(bytes.get(..size)?);
        bytes = &bytes[size..];
        remaining -= n;
    }
    bytes.is_empty().then_some(parts)
}

pub fn decode_zpng(bytes: &[u8]) -> Result<(Vec<u8>, u32, u32), String> {
    restore_rows(inflate_rows(bytes)?)
}

pub(crate) fn inflate_rows(bytes: &[u8]) -> Result<(Vec<u8>, u32, u32), String> {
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
    let rgba = decompress(&bytes[8..], expected)?;
    if rgba.len() != expected {
        return Err("ZPNG filtered payload length mismatch".into());
    }
    Ok((rgba, width, height))
}

fn check_filter(mode: u8) -> Result<(), String> {
    if !matches!(mode, 0 | 1 | 2 | 4) {
        return Err(format!("Unsupported ZPNG row filter {mode}"));
    }
    Ok(())
}

#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn validate_rows(bytes: &[u8]) -> Result<(), String> {
    // Hidden tiles still need full validation. Reuse a bounded scratch buffer
    // on each worker instead of allocating for every intermediate scroll frame.
    if bytes.len() >= 8 && bytes[6..8] == [0, 0] {
        let width = u16::from_le_bytes([bytes[0], bytes[1]]) as usize;
        let height = u16::from_le_bytes([bytes[2], bytes[3]]) as usize;
        if (1..=256).contains(&width) && (1..=256).contains(&height) {
            thread_local! {
                static SCRATCH: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
            }
            return SCRATCH.with_borrow_mut(|buf| {
                let stride = width * 4 + 1;
                buf.resize(stride * height, 0);
                let size = zstd::bulk::decompress_to_buffer(&bytes[8..], &mut buf[..])
                    .map_err(|e| format!("ZPNG zstd decode failed: {e}"))?;
                if size != buf.len() { return Err("ZPNG filtered payload length mismatch".into()); }
                for row in buf.chunks_exact(stride) { check_filter(row[0])?; }
                Ok(())
            });
        }
    }
    let (filtered, width, _) = inflate_rows(bytes)?;
    for row in filtered.chunks_exact(width as usize * 4 + 1) {
        check_filter(row[0])?;
    }
    Ok(())
}

pub(crate) fn restore_rows(
    (mut rgba, width, height): (Vec<u8>, u32, u32),
) -> Result<(Vec<u8>, u32, u32), String> {
    let row_bytes = width as usize * 4;
    // Compact each row over its filter byte without allocating a second 4K frame.
    for y in 0..height as usize {
        let dst = y * row_bytes;
        let src = dst + y;
        let mode = rgba[src];
        check_filter(mode)?;
        rgba.copy_within(src + 1..src + 1 + row_bytes, dst);
        let (decoded, rest) = rgba.split_at_mut(dst);
        let previous = (y > 0).then(|| &decoded[dst - row_bytes..]);
        unfilter_row(&mut rest[..row_bytes], previous, mode);
    }
    rgba.truncate(row_bytes * height as usize);
    Ok((rgba, width, height))
}

#[cfg(all(test, not(target_arch = "wasm32")))]
mod tests {
    use super::*;

    #[test]
    fn large_keyframes_keep_one_filtered_image_across_zstd_frames() {
        let (w, h) = (2049, 1025);
        let expected = (w * 4 + 1) * h;
        let mut state = 0x3a7b9123u32;
        let mut rgba: Vec<_> = (0..w * h * 4)
            .map(|_| {
                state = state.wrapping_mul(1664525).wrapping_add(1013904223);
                (state >> 24) as u8
            })
            .collect();
        // Incompressible data exercises overlapping slot compaction. Repeated
        // rows across the first split require a predictor from the prior part.
        let stride = w * 4;
        rgba.copy_within(126 * stride..127 * stride, 127 * stride);
        let mut encoder = Encoder::default();
        let encoded = encoder.encode(&rgba, w as u32, h as u32, true).unwrap();
        let parts = split_frames(&encoded[8..], expected).unwrap();
        assert_eq!(parts.len(), 9);
        let legacy = encode_zpng(&rgba, w as u32, h as u32).unwrap();
        assert!(split_frames(&legacy[8..], expected).is_none());
        assert!(decode_zpng(&legacy).unwrap().0 == rgba);
        // The previous Reader's single bulk call must consume all parts.
        let rows = zstd::bulk::decompress(&encoded[8..], expected).unwrap();
        assert!(rows == inflate_rows(&legacy).unwrap().0);
        assert!(decode_zpng(encoded).unwrap().0 == rgba);
        assert!(decode_zpng(&encoded[..encoded.len() - 1]).is_err());
        let mut trailing = encoded.to_vec();
        trailing.extend_from_slice(parts[0]);
        assert!(decode_zpng(&trailing).is_err());
        let mut broken = encoded.to_vec();
        broken[8 + parts[0].len()] ^= 0xff;
        assert!(decode_zpng(&broken).is_err());
    }

    #[test]
    fn parallel_keyframes_match_serial_payload_across_band_edges() {
        let (w, h) = (1025u32, 1027u32);
        let mut rgba = vec![0; (w * h * 4) as usize];
        let mut encoder = Encoder::default();
        for phase in [1, 0, 3] {
            // Repeated rows, horizontal gradients and alpha across band edges.
            for (y, row) in rgba.chunks_exact_mut(w as usize * 4).enumerate() {
                for (x, byte) in row.iter_mut().enumerate() {
                    *byte = ((x * 7 + y / 5) * phase) as u8;
                }
            }
            let serial = encode_zpng(&rgba, w, h).unwrap();
            let parallel = encoder.encode(&rgba, w, h, true).unwrap();
            assert!(serial == parallel);
            assert!(decode_zpng(parallel).unwrap().0 == rgba);
        }
    }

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
