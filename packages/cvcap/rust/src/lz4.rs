pub fn encode_lz4(rgba: &[u8], width: u32, height: u32) -> Result<Vec<u8>, String> {
    let expected = (width as usize).checked_mul(height as usize).and_then(|n| n.checked_mul(4)).ok_or("LZ4 dimensions overflow")?;
    if width == 0 || height == 0 || rgba.len() < expected || width > u16::MAX as u32 || height > u16::MAX as u32 { return Err("Invalid LZ4 RGBA input".into()); }
    let compressed = lz4_flex::block::compress_prepend_size(&rgba[..expected]);
    let mut out = Vec::with_capacity(8 + compressed.len());
    out.extend_from_slice(&(width as u16).to_le_bytes());
    out.extend_from_slice(&(height as u16).to_le_bytes());
    out.push(0); out.push(0); out.extend_from_slice(&0u16.to_le_bytes()); out.extend_from_slice(&compressed);
    Ok(out)
}

pub fn decode_lz4(bytes: &[u8]) -> Result<(Vec<u8>, u32, u32), String> {
    if bytes.len() < 8 { return Err("LZ4 payload too short".into()); }
    let width = u16::from_le_bytes([bytes[0], bytes[1]]) as u32;
    let height = u16::from_le_bytes([bytes[2], bytes[3]]) as u32;
    let rgba = lz4_flex::block::decompress_size_prepended(&bytes[8..]).map_err(|e| format!("LZ4 decode failed: {e}"))?;
    if rgba.len() != width as usize * height as usize * 4 { return Err("LZ4 RGBA length mismatch".into()); }
    Ok((rgba, width, height))
}
