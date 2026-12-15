#[cfg(not(target_arch = "wasm32"))]
use std::io::Cursor;

fn paeth(a: u8, b: u8, c: u8) -> u8 {
    let p = a as i32 + b as i32 - c as i32;
    let pa = (p - a as i32).abs();
    let pb = (p - b as i32).abs();
    let pc = (p - c as i32).abs();
    if pa <= pb && pa <= pc { a } else if pb <= pc { b } else { c }
}

#[cfg(not(target_arch = "wasm32"))]
fn filter_row(raw: &[u8], previous: Option<&[u8]>, mode: u8) -> (Vec<u8>, u64) {
    let mut out = vec![0u8; raw.len()];
    let mut score = 0u64;
    for i in 0..raw.len() {
        let left = if i >= 4 { raw[i - 4] } else { 0 };
        let up = previous.map_or(0, |row| row[i]);
        let ul = if i >= 4 { previous.map_or(0, |row| row[i - 4]) } else { 0 };
        let pred = match mode { 1 => left, 2 => up, 4 => paeth(left, up, ul), _ => 0 };
        let residual = raw[i].wrapping_sub(pred);
        out[i] = residual;
        score += u64::from((residual as u16).min(256u16 - residual as u16));
    }
    (out, score)
}

fn unfilter_row(row: &mut [u8], previous: Option<&[u8]>, mode: u8) {
    if mode == 0 { return; }
    for i in 0..row.len() {
        let left = if i >= 4 { row[i - 4] } else { 0 };
        let up = previous.map_or(0, |row| row[i]);
        let ul = if i >= 4 { previous.map_or(0, |row| row[i - 4]) } else { 0 };
        let pred = match mode { 1 => left, 2 => up, 4 => paeth(left, up, ul), _ => 0 };
        row[i] = row[i].wrapping_add(pred);
    }
}

#[cfg(not(target_arch = "wasm32"))]
pub fn encode_zpng(rgba: &[u8], width: u32, height: u32) -> Result<Vec<u8>, String> {
    let expected = (width as usize).checked_mul(height as usize).and_then(|n| n.checked_mul(4)).ok_or("ZPNG dimensions overflow")?;
    if width == 0 || height == 0 || rgba.len() < expected { return Err("Invalid ZPNG RGBA input".into()); }
    let row_bytes = width as usize * 4;
    let mut filtered = Vec::with_capacity(height as usize * (row_bytes + 1));
    let mut previous: Option<Vec<u8>> = None;
    for y in 0..height as usize {
        let row = &rgba[y * row_bytes..(y + 1) * row_bytes];
        let mut best = (0u8, row.to_vec(), u64::MAX);
        for mode in [0u8, 1, 2, 4] {
            let (candidate, score) = filter_row(row, previous.as_deref(), mode);
            if score < best.2 || (score == best.2 && mode < best.0) { best = (mode, candidate, score); }
        }
        filtered.push(best.0);
        filtered.extend_from_slice(&best.1);
        previous = Some(row.to_vec());
    }
    let compressed = zstd::stream::encode_all(Cursor::new(filtered), 1).map_err(|e| format!("ZPNG zstd encode failed: {e}"))?;
    if width > u16::MAX as u32 || height > u16::MAX as u32 { return Err("ZPNG dimensions exceed u16 payload limit".into()); }
    let mut out = Vec::with_capacity(8 + compressed.len());
    out.extend_from_slice(&(width as u16).to_le_bytes());
    out.extend_from_slice(&(height as u16).to_le_bytes());
    out.push(0); out.push(1); out.extend_from_slice(&0u16.to_le_bytes()); out.extend_from_slice(&compressed);
    Ok(out)
}

#[cfg(target_arch = "wasm32")]
fn decompress(bytes: &[u8], expected: usize) -> Result<Vec<u8>, String> {
    let mut decoder = ruzstd::decoding::FrameDecoder::new();
    let mut filtered = vec![0; expected];
    let written = decoder.decode_all(bytes, &mut filtered)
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
    if bytes.len() < 8 { return Err("ZPNG payload too short".into()); }
    let width = u16::from_le_bytes([bytes[0], bytes[1]]) as u32;
    let height = u16::from_le_bytes([bytes[2], bytes[3]]) as u32;
    if bytes[6..8] != [0, 0] { return Err("Unsupported ZPNG dictionary".into()); }
    let rgba_len = crate::checked_rgba_len(width, height)?;
    let expected = rgba_len + height as usize;
    if expected > crate::MAX_DECODE_BYTES { return Err("ZPNG filtered payload too large".into()); }
    let mut rgba = decompress(&bytes[8..], expected)?;
    let row_bytes = width as usize * 4;
    if rgba.len() != expected { return Err("ZPNG filtered payload length mismatch".into()); }
    // Compact each row over its filter byte without allocating a second 4K frame.
    for y in 0..height as usize {
        let dst = y * row_bytes;
        let src = dst + y;
        let mode = rgba[src];
        if !matches!(mode, 0 | 1 | 2 | 4) { return Err(format!("Unsupported ZPNG row filter {mode}")); }
        rgba.copy_within(src + 1..src + 1 + row_bytes, dst);
        let (decoded, rest) = rgba.split_at_mut(dst);
        let previous = (y > 0).then(|| &decoded[dst - row_bytes..]);
        unfilter_row(&mut rest[..row_bytes], previous, mode);
    }
    rgba.truncate(rgba_len);
    Ok((rgba, width, height))
}
