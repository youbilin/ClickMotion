//! Single-worker ABI. Rust owns the buffers. The caller copies the result
//! before reserving another input, even when multiple seeks are in flight.
use std::cell::RefCell;

#[derive(Default)]
struct Buffers {
    input: Vec<u8>,
    output: Vec<u8>,
}

thread_local! {
    static BUFFERS: RefCell<Buffers> = RefCell::default();
}

#[no_mangle]
pub extern "C" fn cvcap_input(len: usize) -> *mut u8 {
    BUFFERS.with_borrow_mut(|buffers| {
        buffers.output = Vec::new();
        buffers.input.clear();
        if len == 0 || len > crate::MAX_DECODE_BYTES || buffers.input.try_reserve(len).is_err() {
            return std::ptr::null_mut();
        }
        buffers.input.resize(len, 0);
        buffers.input.as_mut_ptr()
    })
}

fn decode(bytes: &[u8], codec: u32, width: u32, height: u32) -> Result<Vec<u8>, String> {
    // Check the CVF grid before allowing any codec to allocate its output.
    let dimensions = match codec {
        2 if bytes.len() >= 12 => (
            u32::from_be_bytes(bytes[4..8].try_into().unwrap()),
            u32::from_be_bytes(bytes[8..12].try_into().unwrap()),
        ),
        3 | 4 if bytes.len() >= 4 => (
            u16::from_le_bytes([bytes[0], bytes[1]]) as u32,
            u16::from_le_bytes([bytes[2], bytes[3]]) as u32,
        ),
        _ => return Err("Unsupported or truncated CVF tile".into()),
    };
    if dimensions != (width, height) {
        return Err(format!("Tile dimensions mismatch: expected {width}x{height}"));
    }
    let (rgba, _, _) = match codec {
        2 => crate::qoi::decode_qoi_rgba(bytes)?,
        3 => crate::zpng::decode_zpng(bytes)?,
        4 => crate::lz4::decode_lz4(bytes)?,
        _ => unreachable!(),
    };
    Ok(rgba)
}

// Positive length means RGBA. Negative length means a UTF-8 format error.
#[no_mangle]
pub extern "C" fn cvcap_decode(codec: u32, width: u32, height: u32) -> i32 {
    BUFFERS.with_borrow_mut(|buffers| match decode(&buffers.input, codec, width, height) {
        Ok(rgba) => {
            buffers.output = rgba;
            buffers.output.len() as i32
        }
        Err(error) => {
            buffers.output = error.into_bytes();
            -(buffers.output.len() as i32)
        }
    })
}

#[no_mangle]
pub extern "C" fn cvcap_output() -> *const u8 {
    BUFFERS.with_borrow(|buffers| buffers.output.as_ptr())
}
