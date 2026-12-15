const QOI_OP_INDEX: u8 = 0x00;
const QOI_OP_DIFF: u8 = 0x40;
const QOI_OP_LUMA: u8 = 0x80;
const QOI_OP_RUN: u8 = 0xc0;
const QOI_OP_RGB: u8 = 0xfe;
const QOI_OP_RGBA: u8 = 0xff;
const QOI_MASK_2: u8 = 0xc0;

const QOI_HEADER_SIZE: usize = 14;
const QOI_PADDING_SIZE: usize = 8;

pub fn encode_qoi_rgba(rgba: &[u8], width: u32, height: u32) -> Result<Vec<u8>, String> {
    if width == 0 || height == 0 {
        return Err(format!("Invalid QOI dimensions: {width}x{height}"));
    }
    let pixels = (width as usize)
        .checked_mul(height as usize)
        .ok_or_else(|| "QOI dimension overflow".to_string())?;
    let expected = pixels * 4;
    if rgba.len() < expected {
        return Err(format!("RGBA buffer too small: {} < {expected}", rgba.len()));
    }

    let mut out = Vec::with_capacity(QOI_HEADER_SIZE + pixels * 2 + QOI_PADDING_SIZE);
    out.extend_from_slice(b"qoif");
    out.extend_from_slice(&width.to_be_bytes());
    out.extend_from_slice(&height.to_be_bytes());
    out.push(4); // RGBA
    out.push(0); // sRGB

    let mut index = [[0u8; 4]; 64];
    let mut prev = [0u8, 0u8, 0u8, 255u8];
    let mut run: u8 = 0;

    let last_px = pixels - 1;
    for px_idx in 0..pixels {
        let base = px_idx * 4;
        let px = [rgba[base], rgba[base + 1], rgba[base + 2], rgba[base + 3]];

        if px == prev {
            run += 1;
            if run == 62 || px_idx == last_px {
                out.push(QOI_OP_RUN | (run - 1));
                run = 0;
            }
            continue;
        }

        if run > 0 {
            out.push(QOI_OP_RUN | (run - 1));
            run = 0;
        }

        let hash = ((px[0] as usize) * 3
            + (px[1] as usize) * 5
            + (px[2] as usize) * 7
            + (px[3] as usize) * 11)
            & 63;

        if index[hash] == px {
            out.push(QOI_OP_INDEX | (hash as u8));
        } else {
            index[hash] = px;

            if px[3] == prev[3] {
                let vr = px[0].wrapping_sub(prev[0]) as i8;
                let vg = px[1].wrapping_sub(prev[1]) as i8;
                let vb = px[2].wrapping_sub(prev[2]) as i8;

                let vg_r = vr.wrapping_sub(vg);
                let vg_b = vb.wrapping_sub(vg);

                if (-2..=1).contains(&vr) && (-2..=1).contains(&vg) && (-2..=1).contains(&vb) {
                    let byte = QOI_OP_DIFF
                        | (((vr + 2) as u8) << 4)
                        | (((vg + 2) as u8) << 2)
                        | ((vb + 2) as u8);
                    out.push(byte);
                } else if (-8..=7).contains(&vg_r)
                    && (-32..=31).contains(&vg)
                    && (-8..=7).contains(&vg_b)
                {
                    out.push(QOI_OP_LUMA | ((vg + 32) as u8));
                    out.push((((vg_r + 8) as u8) << 4) | ((vg_b + 8) as u8));
                } else {
                    out.push(QOI_OP_RGB);
                    out.extend_from_slice(&px[0..3]);
                }
            } else {
                out.push(QOI_OP_RGBA);
                out.extend_from_slice(&px);
            }
        }

        prev = px;
    }

    out.extend_from_slice(&[0, 0, 0, 0, 0, 0, 0, 1]);
    Ok(out)
}

pub fn decode_qoi_rgba(bytes: &[u8]) -> Result<(Vec<u8>, u32, u32), String> {
    if bytes.len() < QOI_HEADER_SIZE + QOI_PADDING_SIZE {
        return Err("QOI buffer too short".to_string());
    }
    if &bytes[0..4] != b"qoif" {
        return Err("Invalid QOI magic header".to_string());
    }
    let width = u32::from_be_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]);
    let height = u32::from_be_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]);
    let channels = bytes[12];
    if width == 0 || height == 0 || (channels != 3 && channels != 4) {
        return Err(format!("Invalid QOI header {width}x{height} ch={channels}"));
    }

    let output_len = crate::checked_rgba_len(width, height)?;
    let pixels = output_len / 4;
    let chunks_end = bytes.len() - QOI_PADDING_SIZE;
    if bytes[chunks_end..] != [0, 0, 0, 0, 0, 0, 0, 1] {
        return Err("Invalid QOI end marker".into());
    }
    if chunks_end - QOI_HEADER_SIZE < pixels.div_ceil(62) {
        return Err("Truncated QOI pixel data".into());
    }
    let mut out = vec![0u8; output_len];
    let mut index = [[0u8; 4]; 64];
    let mut px = [0u8, 0u8, 0u8, 255u8];
    let mut run: u8 = 0;
    let mut p = QOI_HEADER_SIZE;

    for px_idx in 0..pixels {
        if run > 0 {
            run -= 1;
        } else if p < chunks_end {
            let b1 = bytes[p];
            p += 1;
            if b1 == QOI_OP_RGB {
                if p + 3 > chunks_end {
                    return Err("Truncated QOI_OP_RGB".to_string());
                }
                px[0] = bytes[p];
                px[1] = bytes[p + 1];
                px[2] = bytes[p + 2];
                p += 3;
            } else if b1 == QOI_OP_RGBA {
                if p + 4 > chunks_end {
                    return Err("Truncated QOI_OP_RGBA".to_string());
                }
                px[0] = bytes[p];
                px[1] = bytes[p + 1];
                px[2] = bytes[p + 2];
                px[3] = bytes[p + 3];
                p += 4;
            } else {
                match b1 & QOI_MASK_2 {
                    QOI_OP_INDEX => {
                        px = index[(b1 & 0x3f) as usize];
                    }
                    QOI_OP_DIFF => {
                        px[0] = px[0].wrapping_add(((b1 >> 4) & 0x03).wrapping_sub(2));
                        px[1] = px[1].wrapping_add(((b1 >> 2) & 0x03).wrapping_sub(2));
                        px[2] = px[2].wrapping_add((b1 & 0x03).wrapping_sub(2));
                    }
                    QOI_OP_LUMA => {
                        if p >= chunks_end {
                            return Err("Truncated QOI_OP_LUMA".to_string());
                        }
                        let b2 = bytes[p];
                        p += 1;
                        let vg = (b1 & 0x3f).wrapping_sub(32) as i8;
                        let dr_dg = ((b2 >> 4) & 0x0f) as i8 - 8;
                        let db_dg = (b2 & 0x0f) as i8 - 8;
                        px[0] = px[0].wrapping_add((vg.wrapping_add(dr_dg)) as u8);
                        px[1] = px[1].wrapping_add(vg as u8);
                        px[2] = px[2].wrapping_add((vg.wrapping_add(db_dg)) as u8);
                    }
                    QOI_OP_RUN => {
                        run = b1 & 0x3f;
                    }
                    _ => unreachable!(),
                }
            }

            let hash = ((px[0] as usize) * 3
                + (px[1] as usize) * 5
                + (px[2] as usize) * 7
                + (px[3] as usize) * 11)
                & 63;
            index[hash] = px;
        } else {
            return Err("Truncated QOI pixel data".into());
        }

        let base = px_idx * 4;
        out[base..base + 4].copy_from_slice(&px);
    }

    if run != 0 || p != chunks_end {
        return Err("QOI pixel count mismatch".into());
    }
    Ok((out, width, height))
}
