use image::{ImageBuffer, ImageFormat, Rgba};
use std::io::Cursor;

pub fn encode_webp_rgba(rgba: &[u8], width: u32, height: u32) -> Result<Vec<u8>, String> {
    let expected = (width as usize) * (height as usize) * 4;
    if rgba.len() < expected {
        return Err(format!("WebP RGBA buffer too small: {} < {expected}", rgba.len()));
    }
    let img: ImageBuffer<Rgba<u8>, Vec<u8>> =
        ImageBuffer::from_raw(width, height, rgba[..expected].to_vec())
            .ok_or_else(|| format!("Invalid WebP image dimensions: {width}x{height}"))?;
    let mut out = Cursor::new(Vec::new());
    img.write_to(&mut out, ImageFormat::WebP)
        .map_err(|e| format!("Failed to encode lossless WebP: {e}"))?;
    Ok(out.into_inner())
}

pub fn decode_webp_rgba(bytes: &[u8]) -> Result<(Vec<u8>, u32, u32), String> {
    let dyn_img = image::load_from_memory_with_format(bytes, ImageFormat::WebP)
        .map_err(|e| format!("Failed to decode WebP: {e}"))?;
    let rgba = dyn_img.to_rgba8();
    let (w, h) = rgba.dimensions();
    Ok((rgba.into_raw(), w, h))
}
