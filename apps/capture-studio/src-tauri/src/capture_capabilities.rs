//! Runtime capture capability probing and the conservative fallback policy.

use cvcap::DirtyRect;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DirtyRegionStrategy {
    WgcDirtyRegions,
    DxgiMoveRects,
    SimdDiff,
}

pub const WINDOWS_11_24H2_BUILD: u32 = 26_100;

/// Keep nearest-neighbour sampling and dirty rectangle projection on the same grid.
pub(crate) fn effective_crop(
    src_w: u32,
    src_h: u32,
    crop: Option<(u32, u32, u32, u32)>,
) -> (u32, u32, u32, u32) {
    let (x, y, w, h) = crop.unwrap_or((0, 0, src_w, src_h));
    let x = x.min(src_w.saturating_sub(1));
    let y = y.min(src_h.saturating_sub(1));
    (x, y, w.min(src_w - x), h.min(src_h - y))
}

/// A malformed rectangle invalidates the entire batch. Dropping just that entry
/// could turn a changed frame into a SKIP.
pub(crate) fn checked_rect(
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    bounds: (u32, u32),
) -> Option<DirtyRect> {
    let rect = DirtyRect {
        x: x.try_into().ok()?,
        y: y.try_into().ok()?,
        width: width.try_into().ok()?,
        height: height.try_into().ok()?,
    };
    (rect.width > 0
        && rect.height > 0
        && rect.x.checked_add(rect.width)? <= bounds.0
        && rect.y.checked_add(rect.height)? <= bounds.1)
        .then_some(rect)
}

pub fn scale_dirty_regions(
    regions: &[DirtyRect],
    src_w: u32,
    src_h: u32,
    crop: Option<(u32, u32, u32, u32)>,
    dst_w: u32,
    dst_h: u32,
) -> Vec<DirtyRect> {
    let (ox, oy, ow, oh) = effective_crop(src_w, src_h, crop);
    if ow == 0 || oh == 0 || dst_w == 0 || dst_h == 0 {
        return Vec::new();
    }
    let right = ox.saturating_add(ow).min(src_w);
    let bottom = oy.saturating_add(oh).min(src_h);
    let mut out = Vec::with_capacity(regions.len());
    for region in regions {
        let rx1 = region.x.saturating_add(region.width).min(src_w);
        let ry1 = region.y.saturating_add(region.height).min(src_h);
        let ix0 = region.x.max(ox);
        let iy0 = region.y.max(oy);
        let ix1 = rx1.min(right);
        let iy1 = ry1.min(bottom);
        if ix1 <= ix0 || iy1 <= iy0 {
            continue;
        }
        let dx0 = ((ix0 - ox) as u64 * dst_w as u64 / ow as u64) as u32;
        let dy0 = ((iy0 - oy) as u64 * dst_h as u64 / oh as u64) as u32;
        let dx1 = (((ix1 - ox) as u64 * dst_w as u64).div_ceil(ow as u64)) as u32;
        let dy1 = (((iy1 - oy) as u64 * dst_h as u64).div_ceil(oh as u64)) as u32;
        if dx1 > dx0 && dy1 > dy0 {
            let x = dx0.min(dst_w);
            let y = dy0.min(dst_h);
            out.push(DirtyRect {
                x,
                y,
                width: dx1.min(dst_w).saturating_sub(x),
                height: dy1.min(dst_h).saturating_sub(y),
            });
        }
    }
    out
}

/// Selects a capture strategy without touching platform APIs. Keeping this pure makes
/// the policy testable on Linux CI and prevents old WGC builds from using empty metadata.
pub fn select_strategy(
    target_mode: &str,
    windows_build: Option<u32>,
    wgc_supported: bool,
    dxgi_move_rects: bool,
) -> DirtyRegionStrategy {
    if wgc_supported && windows_build.is_some_and(|build| build >= WINDOWS_11_24H2_BUILD) {
        return DirtyRegionStrategy::WgcDirtyRegions;
    }
    if target_mode == "display" && dxgi_move_rects {
        return DirtyRegionStrategy::DxgiMoveRects;
    }
    DirtyRegionStrategy::SimdDiff
}

/// This is the order to attempt, not a promise that the output can be duplicated.
/// The recorder only selects a backend after it has delivered a usable frame.
pub fn preferred_strategy(target_mode: &str) -> DirtyRegionStrategy {
    #[cfg(target_os = "windows")]
    let windows_build = windows_build_number();
    #[cfg(not(target_os = "windows"))]
    let windows_build = None;

    select_strategy(target_mode, windows_build, cfg!(windows), cfg!(windows))
}

#[cfg(target_os = "windows")]
fn windows_build_number() -> Option<u32> {
    use windows::Wdk::System::SystemServices::RtlGetVersion;
    use windows::Win32::System::SystemInformation::OSVERSIONINFOW;

    let mut info = OSVERSIONINFOW {
        dwOSVersionInfoSize: std::mem::size_of::<OSVERSIONINFOW>() as u32,
        ..Default::default()
    };
    let status = unsafe { RtlGetVersion(&mut info) };
    if status.0 == 0 {
        Some(info.dwBuildNumber)
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_win11_24h2_wgc_uses_dirty_regions() {
        assert_eq!(
            select_strategy("window", Some(26100), true, false),
            DirtyRegionStrategy::WgcDirtyRegions
        );
        assert_eq!(
            select_strategy("window", Some(26099), true, false),
            DirtyRegionStrategy::SimdDiff
        );
        assert_eq!(
            select_strategy("window", None, true, false),
            DirtyRegionStrategy::SimdDiff
        );
    }

    #[test]
    fn display_prefers_move_rects_only_when_backend_is_available() {
        assert_eq!(
            select_strategy("display", Some(26100), true, true),
            DirtyRegionStrategy::WgcDirtyRegions
        );
        assert_eq!(
            select_strategy("display", Some(22631), true, true),
            DirtyRegionStrategy::DxgiMoveRects
        );
        for mode in ["region", "window"] {
            assert_eq!(
                select_strategy(mode, Some(22631), true, true),
                DirtyRegionStrategy::SimdDiff
            );
        }
        assert_eq!(
            select_strategy("display", Some(26099), false, true),
            DirtyRegionStrategy::DxgiMoveRects
        );
        assert_eq!(
            select_strategy("display", Some(26099), false, false),
            DirtyRegionStrategy::SimdDiff
        );
    }

    #[test]
    fn projection_uses_actual_clipped_crop_size_at_display_edges() {
        let pixel = checked_rect(99, 49, 1, 1, (100, 50)).unwrap();
        assert_eq!(
            scale_dirty_regions(&[pixel], 100, 50, Some((90, 40, 30, 20)), 15, 15),
            vec![DirtyRect {
                x: 13,
                y: 13,
                width: 2,
                height: 2
            }]
        );
    }

    #[test]
    fn dirty_rectangles_are_clipped_cropped_and_scaled_outward() {
        let regions = [
            DirtyRect {
                x: 15,
                y: 25,
                width: 10,
                height: 10,
            },
            DirtyRect {
                x: 80,
                y: 80,
                width: 5,
                height: 5,
            },
        ];
        assert_eq!(
            scale_dirty_regions(&regions, 100, 100, Some((10, 20, 50, 50)), 100, 100),
            vec![DirtyRect {
                x: 10,
                y: 10,
                width: 20,
                height: 20,
            }]
        );
    }
}
