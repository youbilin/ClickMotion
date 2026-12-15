use std::io::Cursor;

fn paeth(a: u8, b: u8, c: u8) -> u8 {
    let p = a as i32 + b as i32 - c as i32;
    let pa = (p - a as i32).abs();
    let pb = (p - b as i32).abs();
    let pc = (p - c as i32).abs();
    if pa <= pb && pa <= pc { a } else if pb <= pc { b } else { c }
}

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

fn unfilter_row(filtered: &[u8], previous: Option<&[u8]>, mode: u8) -> Vec<u8> {
    let mut out = vec![0u8; filtered.len()];
    for i in 0..filtered.len() {
        let left = if i >= 4 { out[i - 4] } else { 0 };
        let up = previous.map_or(0, |row| row[i]);
        let ul = if i >= 4 { previous.map_or(0, |row| row[i - 4]) } else { 0 };
        let pred = match mode { 1 => left, 2 => up, 4 => paeth(left, up, ul), _ => 0 };
        out[i] = filtered[i].wrapping_add(pred);
    }
    out
}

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

pub fn decode_zpng(bytes: &[u8]) -> Result<(Vec<u8>, u32, u32), String> {
    if bytes.len() < 8 { return Err("ZPNG payload too short".into()); }
    let width = u16::from_le_bytes([bytes[0], bytes[1]]) as u32;
    let height = u16::from_le_bytes([bytes[2], bytes[3]]) as u32;
    if bytes[6..8] != [0, 0] { return Err("Unsupported ZPNG dictionary".into()); }
    let rgba_len = crate::checked_rgba_len(width, height)?;
    let expected = rgba_len + height as usize;
    if expected > crate::MAX_DECODE_BYTES { return Err("ZPNG filtered payload too large".into()); }
    let filtered = zstd::bulk::decompress(&bytes[8..], expected)
        .map_err(|e| format!("ZPNG zstd decode failed: {e}"))?;
    let row_bytes = width as usize * 4;
    if filtered.len() != expected { return Err("ZPNG filtered payload length mismatch".into()); }
    let mut rgba = vec![0u8; rgba_len];
    let mut previous: Option<Vec<u8>> = None;
    let mut p = 0;
    for y in 0..height as usize {
        let mode = filtered[p]; p += 1;
        if !matches!(mode, 0 | 1 | 2 | 4) { return Err(format!("Unsupported ZPNG row filter {mode}")); }
        let row = unfilter_row(&filtered[p..p + row_bytes], previous.as_deref(), mode); p += row_bytes;
        rgba[y * row_bytes..(y + 1) * row_bytes].copy_from_slice(&row);
        previous = Some(row);
    }
    Ok((rgba, width, height))
}
