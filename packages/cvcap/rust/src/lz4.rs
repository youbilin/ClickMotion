#[cfg(not(target_arch = "wasm32"))]
use rayon::prelude::*;

// CVF v1 bit 1 denotes independent, size-prefixed blocks. Bit 0 remains
// reserved for the Sub predictor. Older single-block payloads use flags=0.
const PART: usize = 1024 * 1024;
const PARTS: u8 = 2;

pub fn encode_lz4(rgba: &[u8], width: u32, height: u32) -> Result<Vec<u8>, String> {
    let expected = (width as usize)
        .checked_mul(height as usize)
        .and_then(|n| n.checked_mul(4))
        .ok_or("LZ4 dimensions overflow")?;
    if width == 0
        || height == 0
        || rgba.len() < expected
        || width > u16::MAX as u32
        || height > u16::MAX as u32
    {
        return Err("Invalid LZ4 RGBA input".into());
    }
    #[cfg(not(target_arch = "wasm32"))]
    if expected >= 8 * PART
        && expected <= crate::MAX_DECODE_BYTES
        && rayon::current_num_threads() > 1
    {
        let blocks: Vec<_> = rgba[..expected]
            .par_chunks(PART)
            .map(lz4_flex::block::compress_prepend_size)
            .collect();
        let mut out =
            Vec::with_capacity(12 + blocks.iter().map(|part| 4 + part.len()).sum::<usize>());
        out.extend_from_slice(&(width as u16).to_le_bytes());
        out.extend_from_slice(&(height as u16).to_le_bytes());
        out.extend_from_slice(&[PARTS, 0, 0, 0]);
        out.extend_from_slice(&(expected as u32).to_le_bytes());
        for block in blocks {
            out.extend_from_slice(&(block.len() as u32).to_le_bytes());
            out.extend_from_slice(&block);
        }
        return Ok(out);
    }
    let compressed = lz4_flex::block::compress_prepend_size(&rgba[..expected]);
    let mut out = Vec::with_capacity(8 + compressed.len());
    out.extend_from_slice(&(width as u16).to_le_bytes());
    out.extend_from_slice(&(height as u16).to_le_bytes());
    out.push(0);
    out.push(0);
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&compressed);
    Ok(out)
}

pub fn decode_lz4(bytes: &[u8]) -> Result<(Vec<u8>, u32, u32), String> {
    if bytes.len() < 12 {
        return Err("LZ4 payload too short".into());
    }
    let width = u16::from_le_bytes([bytes[0], bytes[1]]) as u32;
    let height = u16::from_le_bytes([bytes[2], bytes[3]]) as u32;
    if !matches!(bytes[4], 0 | PARTS) {
        return Err("Unsupported LZ4 flags".into());
    }
    let expected = crate::checked_rgba_len(width, height)?;
    let declared = u32::from_le_bytes(bytes[8..12].try_into().unwrap()) as usize;
    if declared != expected {
        return Err("LZ4 RGBA length mismatch".into());
    }
    if bytes[4] == PARTS {
        let mut rest = &bytes[12..];
        let mut parts = Vec::new();
        for start in (0..expected).step_by(PART) {
            if rest.len() < 8 {
                return Err("Truncated LZ4 block".into());
            }
            let length = u32::from_le_bytes(rest[..4].try_into().unwrap()) as usize;
            let size = u32::from_le_bytes(rest[4..8].try_into().unwrap()) as usize;
            if size != PART.min(expected - start) || length <= 4 || length > rest.len() - 4 {
                return Err("Invalid LZ4 block size".into());
            }
            parts.push(&rest[8..4 + length]);
            rest = &rest[4 + length..];
        }
        if !rest.is_empty() {
            return Err("Unexpected trailing LZ4 data".into());
        }
        let mut rgba = vec![0; expected];
        #[cfg(not(target_arch = "wasm32"))]
        let chunks = rgba.par_chunks_mut(PART);
        #[cfg(target_arch = "wasm32")]
        let chunks = rgba.chunks_mut(PART);
        chunks
            .enumerate()
            .try_for_each(|(i, dst)| -> Result<(), String> {
                let n =
                    lz4_flex::block::decompress_into(parts[i], dst).map_err(|e| e.to_string())?;
                if n != dst.len() {
                    return Err("Incomplete LZ4 block".into());
                }
                Ok(())
            })?;
        return Ok((rgba, width, height));
    }
    let mut rgba = vec![0; expected];
    let written = lz4_flex::block::decompress_into(&bytes[12..], &mut rgba)
        .map_err(|e| format!("LZ4 decode failed: {e}"))?;
    if written != expected {
        return Err("LZ4 RGBA length mismatch".into());
    }
    Ok((rgba, width, height))
}

#[cfg(all(test, not(target_arch = "wasm32")))]
#[test]
fn large_frames_reject_truncated_or_misdeclared_parts() {
    let pixels = [12, 99, 21, 255].repeat(2048 * 1025);
    let pool = rayon::ThreadPoolBuilder::new()
        .num_threads(2)
        .build()
        .unwrap();
    let mut encoded = pool.install(|| encode_lz4(&pixels, 2048, 1025)).unwrap();
    assert_eq!(encoded[4], PARTS);
    assert_eq!(decode_lz4(&encoded).unwrap().0, pixels);
    assert!(decode_lz4(&encoded[..encoded.len() - 1]).is_err());
    encoded[16] ^= 1;
    assert!(decode_lz4(&encoded).is_err());
    encoded[12..16].fill(255);
    assert!(decode_lz4(&encoded).is_err());
}
