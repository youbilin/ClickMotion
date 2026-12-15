use cvcap::DirtyRect;

// Avoid many small staging allocations or packing most of a frame on the CPU.
const MAX_WRITES: usize = 32;

/// Coalesce grid cells without filling holes. A bounding box over two cells
/// could silently replace the masked pixels between them with the raw source.
pub(super) fn regions(
    tiles: &[DirtyRect],
    width: u32,
    height: u32,
    masks: &[[u32; 5]],
) -> Option<Vec<DirtyRect>> {
    let mut cells = tiles.to_vec();
    cells.sort_unstable_by_key(|r| (r.y, r.x));
    cells.dedup();
    let mut pixels = 0u64;
    let mut rows: Vec<DirtyRect> = Vec::new();
    for r in cells {
        if r.width == 0
            || r.height == 0
            || r.x.checked_add(r.width)? > width
            || r.y.checked_add(r.height)? > height
        {
            return None;
        }
        pixels += u64::from(r.width) * u64::from(r.height);
        if pixels * 3 > u64::from(width) * u64::from(height) {
            return None;
        }
        if let Some(prev) = rows.last_mut() {
            if (prev.y, prev.height, prev.x + prev.width) == (r.y, r.height, r.x) {
                prev.width += r.width;
                continue;
            }
        }
        rows.push(r);
    }
    rows.sort_unstable_by_key(|r| (r.x, r.width, r.y));
    let mut writes: Vec<DirtyRect> = Vec::new();
    for r in rows {
        if let Some(prev) = writes.last_mut() {
            if (prev.x, prev.width, prev.y + prev.height) == (r.x, r.width, r.y) {
                prev.height += r.height;
                continue;
            }
        }
        if writes.len() == MAX_WRITES {
            return None;
        }
        writes.push(r);
    }
    for r in &writes {
        if masks.iter().any(|&[x, y, right, bottom, _]| {
            r.x < right && r.x + r.width > x && r.y < bottom && r.y + r.height > y
        }) {
            return None;
        }
    }
    Some(writes)
}

/// Pass only the exact bytes for a write, including at the right/bottom edges.
/// Full scanlines and one-row regions can borrow the source directly.
pub(super) fn packed<'a>(
    raw: &'a [u8],
    width: u32,
    r: DirtyRect,
    scratch: &'a mut Vec<u8>,
) -> &'a [u8] {
    let stride = width as usize * 4;
    let start = r.y as usize * stride + r.x as usize * 4;
    let row = r.width as usize * 4;
    let size = row * r.height as usize;
    if row == stride || r.height == 1 {
        return &raw[start..start + size];
    }
    scratch.clear();
    scratch.reserve(size);
    for y in 0..r.height as usize {
        let offset = start + y * stride;
        scratch.extend_from_slice(&raw[offset..offset + row]);
    }
    scratch
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(x: u32, y: u32, width: u32, height: u32) -> DirtyRect {
        DirtyRect {
            x,
            y,
            width,
            height,
        }
    }

    #[test]
    fn merges_only_contiguous_cells_and_never_overwrites_a_mask() {
        let tiles = [
            rect(16, 16, 16, 16),
            rect(16, 0, 16, 16),
            rect(0, 0, 16, 16),
            rect(0, 16, 16, 16),
            rect(0, 0, 16, 16),
            rect(64, 0, 1, 16),
        ];
        assert_eq!(
            regions(&tiles, 65, 65, &[[32, 0, 64, 16, 2]]).unwrap(),
            [rect(0, 0, 32, 32), rect(64, 0, 1, 16)]
        );
        assert!(regions(&tiles, 65, 65, &[[31, 31, 32, 32, 0]]).is_none());
        assert!(regions(&tiles, 64, 65, &[]).is_none());
        assert!(regions(&[rect(0, 0, 64, 32)], 64, 64, &[]).is_none());
        let sparse: Vec<_> = (0..33).map(|x| rect(x * 32, 0, 16, 16)).collect();
        assert!(regions(&sparse, 1088, 64, &[]).is_none());
    }

    #[test]
    fn packs_only_requested_pixels_including_last_row_and_column() {
        let rgba: Vec<u8> = (0..60).collect();
        let mut scratch = vec![];
        assert_eq!(
            packed(&rgba, 5, rect(3, 1, 2, 2), &mut scratch),
            [&rgba[32..40], &rgba[52..]].concat()
        );
        assert_eq!(
            packed(&rgba, 5, rect(4, 2, 1, 1), &mut scratch),
            &rgba[56..]
        );
        assert_eq!(
            packed(&rgba, 5, rect(0, 1, 5, 2), &mut scratch),
            &rgba[20..]
        );
    }
}
