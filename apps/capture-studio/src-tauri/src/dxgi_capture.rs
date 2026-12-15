//! Desktop Duplication for a single unrotated display. The recorder owns the
//! session and calls AcquireNextFrame once per tick, so DXGI accumulates changes
//! relative to exactly the previous recorded desktop (including across pauses).

use crate::capture::PhysicalRect;
use crate::capture_capabilities::{checked_rect, scale_dirty_regions};
use cvcap::DirtyRect;
use windows::core::Interface;
use windows::Win32::Foundation::RECT;
use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_UNKNOWN;
use windows::Win32::Graphics::Direct3D11::{
    D3D11CreateDevice, ID3D11DeviceContext, ID3D11Texture2D, D3D11_CPU_ACCESS_READ,
    D3D11_CREATE_DEVICE_BGRA_SUPPORT, D3D11_MAPPED_SUBRESOURCE, D3D11_MAP_READ, D3D11_SDK_VERSION,
    D3D11_TEXTURE2D_DESC, D3D11_USAGE_STAGING,
};
use windows::Win32::Graphics::Dxgi::Common::{
    DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_MODE_ROTATION_IDENTITY, DXGI_SAMPLE_DESC,
};
use windows::Win32::Graphics::Dxgi::{
    CreateDXGIFactory1, IDXGIAdapter1, IDXGIFactory1, IDXGIOutput1, IDXGIOutputDuplication,
    IDXGIResource, DXGI_ERROR_WAIT_TIMEOUT, DXGI_OUTDUPL_FRAME_INFO, DXGI_OUTDUPL_MOVE_RECT,
};
use windows::Win32::UI::WindowsAndMessaging::{GetCursorInfo, CURSORINFO, CURSOR_SHOWING};

type Size = (u32, u32);
type Damage = Option<Vec<DirtyRect>>;

fn find_output(rect: PhysicalRect) -> Result<(IDXGIAdapter1, IDXGIOutput1), String> {
    let factory: IDXGIFactory1 = unsafe { CreateDXGIFactory1() }.map_err(|e| e.to_string())?;
    for i in 0.. {
        let Ok(adapter) = (unsafe { factory.EnumAdapters1(i) }) else {
            break;
        };
        for j in 0.. {
            let Ok(output) = (unsafe { adapter.EnumOutputs(j) }) else {
                break;
            };
            let Ok(desc) = (unsafe { output.GetDesc() }) else {
                continue;
            };
            let r = desc.DesktopCoordinates;
            if desc.AttachedToDesktop.as_bool()
                && desc.Rotation == DXGI_MODE_ROTATION_IDENTITY
                && (r.left, r.top, r.right - r.left, r.bottom - r.top)
                    == (rect.x, rect.y, rect.width, rect.height)
            {
                return Ok((adapter, output.cast().map_err(|e| e.to_string())?));
            }
        }
    }
    Err("No matching unrotated DXGI display".into())
}

pub(crate) struct DxgiSession {
    duplication: IDXGIOutputDuplication,
    context: ID3D11DeviceContext,
    staging: ID3D11Texture2D,
    rect: PhysicalRect,
    dst: Size,
    separate_pointer: bool,
    initial: Vec<u8>,
}

impl DxgiSession {
    pub fn start(rect: PhysicalRect, dst: Size) -> Result<Self, String> {
        let (adapter, output) = find_output(rect)?;
        let (mut device, mut context) = (None, None);
        unsafe {
            D3D11CreateDevice(
                &adapter,
                D3D_DRIVER_TYPE_UNKNOWN,
                Default::default(),
                D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                None,
                D3D11_SDK_VERSION,
                Some(&mut device),
                None,
                Some(&mut context),
            )
        }
        .map_err(|e| e.to_string())?;
        let device = device.ok_or("Missing DXGI device")?;
        let duplication = unsafe { output.DuplicateOutput(&device) }.map_err(|e| e.to_string())?;
        let desc = unsafe { duplication.GetDesc() };
        let (width, height) = (rect.width as u32, rect.height as u32);
        if desc.Rotation != DXGI_MODE_ROTATION_IDENTITY
            || (desc.ModeDesc.Width, desc.ModeDesc.Height) != (width, height)
            || desc.ModeDesc.Format != DXGI_FORMAT_B8G8R8A8_UNORM
        {
            return Err("Unsupported DXGI desktop mode".into());
        }
        let mut staging = None;
        let texture = D3D11_TEXTURE2D_DESC {
            Width: width,
            Height: height,
            MipLevels: 1,
            ArraySize: 1,
            Format: desc.ModeDesc.Format,
            SampleDesc: DXGI_SAMPLE_DESC {
                Count: 1,
                Quality: 0,
            },
            Usage: D3D11_USAGE_STAGING,
            CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32,
            ..Default::default()
        };
        unsafe { device.CreateTexture2D(&texture, None, Some(&mut staging)) }
            .map_err(|e| e.to_string())?;
        let mut session = Self {
            duplication,
            context: context.ok_or("Missing DXGI device context")?,
            staging: staging.ok_or("Missing DXGI readback texture")?,
            rect,
            dst,
            separate_pointer: false,
            initial: Vec::new(),
        };
        let mut first = Vec::new();
        session.acquire(&mut first)?;
        session.initial = first;
        Ok(session)
    }

    /// The caller retains the last output and hands it back unmodified. A timeout
    /// or a cursor-only notification needs neither a texture read nor an RGBA copy.
    pub fn next_frame(&mut self, rgba: &mut Vec<u8>) -> Result<Damage, String> {
        if !self.initial.is_empty() {
            *rgba = std::mem::take(&mut self.initial);
            return Ok(None);
        }
        self.acquire(rgba)
    }

    fn acquire(&mut self, rgba: &mut Vec<u8>) -> Result<Damage, String> {
        let mut info = DXGI_OUTDUPL_FRAME_INFO::default();
        let mut resource = None;
        let timeout = if rgba.is_empty() { 500 } else { 0 };
        if let Err(e) = unsafe {
            self.duplication
                .AcquireNextFrame(timeout, &mut info, &mut resource)
        } {
            return if e.code() == DXGI_ERROR_WAIT_TIMEOUT && !rgba.is_empty() {
                Ok(Some(Vec::new()))
            } else {
                Err(format!("AcquireNextFrame failed: {e}"))
            };
        }
        // Release on every path, including metadata, pointer and readback failures.
        let result = self.read_frame(info, resource, rgba);
        unsafe { self.duplication.ReleaseFrame() }.map_err(|e| e.to_string())?;
        result
    }

    fn read_frame(
        &mut self,
        info: DXGI_OUTDUPL_FRAME_INFO,
        resource: Option<IDXGIResource>,
        rgba: &mut Vec<u8>,
    ) -> Result<Damage, String> {
        if info.LastMouseUpdateTime != 0 {
            self.separate_pointer = info.PointerPosition.Visible.as_bool();
        }
        // Some drivers composite the system pointer into the desktop. If the
        // visible cursor on this display is not a separate plane, switch to WGC.
        if !self.separate_pointer {
            let mut ci = CURSORINFO {
                cbSize: size_of::<CURSORINFO>() as u32,
                ..Default::default()
            };
            unsafe { GetCursorInfo(&mut ci) }.map_err(|e| e.to_string())?;
            if ci.flags.0 & CURSOR_SHOWING.0 != 0
                && self.rect.contains_point(ci.ptScreenPos.x, ci.ptScreenPos.y)
            {
                return Err("DXGI cannot guarantee a separate cursor".into());
            }
        }
        if rgba.is_empty() && info.LastPresentTime == 0 {
            return Err("No initial desktop image".into());
        }
        if pointer_only(&info) {
            return Ok(Some(Vec::new()));
        }
        let src = (self.rect.width as u32, self.rect.height as u32);
        let damage = if rgba.is_empty() {
            None
        } else {
            read_damage(
                &self.duplication,
                info.TotalMetadataBufferSize,
                src,
                self.dst,
            )
        };
        let texture: ID3D11Texture2D = resource
            .ok_or("Missing desktop texture")?
            .cast()
            .map_err(|e| e.to_string())?;
        read_desktop_texture(
            &self.context,
            &self.staging,
            &texture,
            self.dst,
            damage.as_deref(),
            rgba,
        )?;
        Ok(damage)
    }
}

fn read_desktop_texture(
    context: &ID3D11DeviceContext,
    staging: &ID3D11Texture2D,
    texture: &ID3D11Texture2D,
    dst: Size,
    damage: Option<&[DirtyRect]>,
    rgba: &mut Vec<u8>,
) -> Result<(), String> {
    let mut desc = D3D11_TEXTURE2D_DESC::default();
    let mut expected = D3D11_TEXTURE2D_DESC::default();
    unsafe {
        texture.GetDesc(&mut desc);
        staging.GetDesc(&mut expected);
    }
    let src = (expected.Width, expected.Height);
    if (desc.Width, desc.Height) != src
        || desc.Format != DXGI_FORMAT_B8G8R8A8_UNORM
        || desc.SampleDesc != expected.SampleDesc
        || desc.MipLevels != 1
        || desc.ArraySize != 1
    {
        return Err("DXGI display changed mode".into());
    }
    let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
    unsafe {
        context.CopyResource(staging, texture);
        context
            .Map(staging, 0, D3D11_MAP_READ, 0, Some(&mut mapped))
            .map_err(|e| e.to_string())?;
    }
    let pitch = mapped.RowPitch as usize;
    let row_bytes = src.0 as usize * 4;
    let valid = !mapped.pData.is_null() && pitch >= row_bytes;
    if valid {
        // Read only initialized pixels, never the padding at the end of each row.
        update_rgba(src, dst, damage, rgba, |y| unsafe {
            std::slice::from_raw_parts(mapped.pData.cast::<u8>().add(y * pitch), row_bytes)
        });
    }
    unsafe { context.Unmap(staging, 0) };
    if !valid {
        return Err("Invalid DXGI row pitch or mapping".into());
    }
    Ok(())
}

fn pointer_only(info: &DXGI_OUTDUPL_FRAME_INFO) -> bool {
    info.LastPresentTime == 0
        && info.AccumulatedFrames == 0
        && info.LastMouseUpdateTime != 0
        && info.TotalMetadataBufferSize == 0
}

// Both native arrays have byte counts. Reject a broken count or incomplete
// metadata as a unit, so a failed move query can never look like a static frame.
fn read_rects<T: Default + Clone>(
    bytes: u32,
    query: impl FnOnce(*mut T, &mut u32) -> windows::core::Result<()>,
) -> Option<(Vec<T>, u32)> {
    let stride = size_of::<T>() as u32;
    let mut buffer = vec![T::default(); bytes.div_ceil(stride) as usize];
    let mut used = 0;
    query(buffer.as_mut_ptr(), &mut used).ok()?;
    if used > bytes || used % stride != 0 {
        return None;
    }
    buffer.truncate((used / stride) as usize);
    Some((buffer, used))
}

fn read_damage(dd: &IDXGIOutputDuplication, bytes: u32, src: Size, dst: Size) -> Damage {
    if bytes == 0 || bytes > 1024 * 1024 {
        return None;
    }
    let (moves, move_bytes) = read_rects(bytes, |ptr, used| unsafe {
        dd.GetFrameMoveRects(bytes, ptr, used)
    })?;
    let (dirty, dirty_bytes) = read_rects(bytes, |ptr, used| unsafe {
        dd.GetFrameDirtyRects(bytes, ptr, used)
    })?;
    if move_bytes + dirty_bytes != bytes {
        return None;
    }
    map_damage(&moves, &dirty, src, dst)
}

fn map_damage(moves: &[DXGI_OUTDUPL_MOVE_RECT], dirty: &[RECT], src: Size, dst: Size) -> Damage {
    if moves.is_empty() && dirty.is_empty() {
        return None;
    }
    let mut regions = Vec::with_capacity(2 * moves.len() + dirty.len());
    let mut area = 0u64;
    let mut push = |x, y, r: RECT| {
        let rect = checked_rect(
            x,
            y,
            r.right.checked_sub(r.left)?,
            r.bottom.checked_sub(r.top)?,
            src,
        )?;
        area += u64::from(rect.width) * u64::from(rect.height);
        regions.push(rect);
        Some(())
    };
    // Read the final desktop for both ends of every move. This also handles
    // overlap, swaps, and dirty pixels painted over a destination after a move.
    for m in moves {
        let r = m.DestinationRect;
        push(m.SourcePoint.x, m.SourcePoint.y, r)?;
        push(r.left, r.top, r)?;
    }
    for &r in dirty {
        push(r.left, r.top, r)?;
    }
    if area > 2 * u64::from(src.0) * u64::from(src.1) {
        return None;
    }
    Some(scale_dirty_regions(
        &regions, src.0, src.1, None, dst.0, dst.1,
    ))
}

fn update_rgba<'a>(
    src: Size,
    dst: Size,
    damage: Option<&[DirtyRect]>,
    rgba: &mut Vec<u8>,
    mut row: impl FnMut(usize) -> &'a [u8],
) {
    let full = [DirtyRect {
        x: 0,
        y: 0,
        width: dst.0,
        height: dst.1,
    }];
    rgba.resize(dst.0 as usize * dst.1 as usize * 4, 0);
    for r in damage.unwrap_or(&full) {
        for y in r.y..r.y + r.height {
            let bgra = row((y as usize * src.1 as usize) / dst.1 as usize);
            let start = (y as usize * dst.0 as usize + r.x as usize) * 4;
            let pixels = &mut rgba[start..start + r.width as usize * 4];
            for (x, pixel) in (r.x..).zip(pixels.chunks_exact_mut(4)) {
                let i = (x as usize * src.0 as usize / dst.0 as usize) * 4;
                pixel.copy_from_slice(&[bgra[i + 2], bgra[i + 1], bgra[i], 255]);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wgc_capture::bgra_to_rgba_crop_scale;
    use cvcap::{CvcapReader, CvcapWriter, CvcapWriterConfig, FrameKind, TileEncoding};
    use windows::Win32::Foundation::POINT;

    fn rect(left: i32, top: i32, right: i32, bottom: i32) -> RECT {
        RECT {
            left,
            top,
            right,
            bottom,
        }
    }

    fn movement(x: i32, y: i32, dest: RECT) -> DXGI_OUTDUPL_MOVE_RECT {
        DXGI_OUTDUPL_MOVE_RECT {
            SourcePoint: POINT { x, y },
            DestinationRect: dest,
        }
    }

    #[test]
    fn warp_reads_pitched_bgra_rows_and_reuses_staging_for_partial_updates() {
        use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_WARP;
        use windows::Win32::Graphics::Direct3D11::D3D11_SUBRESOURCE_DATA;

        let (mut device, mut context) = (None, None);
        unsafe {
            D3D11CreateDevice(
                None,
                D3D_DRIVER_TYPE_WARP,
                Default::default(),
                D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                None,
                D3D11_SDK_VERSION,
                Some(&mut device),
                None,
                Some(&mut context),
            )
            .unwrap();
        }
        let (device, context) = (device.unwrap(), context.unwrap());
        let desc = D3D11_TEXTURE2D_DESC {
            Width: 37,
            Height: 13,
            ArraySize: 1,
            MipLevels: 1,
            Format: DXGI_FORMAT_B8G8R8A8_UNORM,
            SampleDesc: DXGI_SAMPLE_DESC {
                Count: 1,
                Quality: 0,
            },
            ..Default::default()
        };
        let mut staging = None;
        let staging_desc = D3D11_TEXTURE2D_DESC {
            Usage: D3D11_USAGE_STAGING,
            CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32,
            ..desc
        };
        unsafe { device.CreateTexture2D(&staging_desc, None, Some(&mut staging)) }.unwrap();
        let staging = staging.unwrap();
        let mut bgra: Vec<u8> = (0..37 * 13 * 4).map(|i| (i % 251) as u8).collect();
        let mut rgba = Vec::new();
        let damage = [DirtyRect {
            x: 36,
            y: 12,
            width: 1,
            height: 1,
        }];
        for regions in [None, Some(&damage[..])] {
            let data = D3D11_SUBRESOURCE_DATA {
                pSysMem: bgra.as_ptr().cast(),
                SysMemPitch: 37 * 4,
                SysMemSlicePitch: 0,
            };
            let mut texture = None;
            unsafe { device.CreateTexture2D(&desc, Some(&data), Some(&mut texture)) }.unwrap();
            read_desktop_texture(
                &context,
                &staging,
                &texture.unwrap(),
                (37, 13),
                regions,
                &mut rgba,
            )
            .unwrap();
            assert_eq!(rgba, bgra_to_rgba_crop_scale(&bgra, 37, 13, None, 37, 13));
            bgra[(37 * 13 - 1) * 4] ^= 0xff;
        }
    }

    #[test]
    fn scaled_moves_cover_both_ends_and_last_pixel() {
        let moves = [movement(0, 0, rect(31, 15, 33, 17))];
        let damage = map_damage(&moves, &[], (33, 17), (16, 8)).unwrap();
        assert_eq!(
            damage,
            [
                DirtyRect {
                    x: 0,
                    y: 0,
                    width: 1,
                    height: 1
                },
                DirtyRect {
                    x: 15,
                    y: 7,
                    width: 1,
                    height: 1
                },
            ]
        );
    }

    #[test]
    fn incomplete_or_invalid_metadata_forces_full_comparison() {
        let size = (64, 32);
        let dirty = [rect(1, 1, 2, 2)];
        for bad in [
            movement(-1, 0, rect(3, 4, 5, 6)),
            movement(63, 0, rect(3, 4, 5, 6)),
            movement(0, 0, rect(64, 0, 65, 3)),
            movement(0, 0, rect(1, 9, 3, 9)),
            movement(0, 0, rect(i32::MIN, 0, i32::MAX, 1)),
        ] {
            assert_eq!(map_damage(&[bad], &dirty, size, size), None);
        }
        assert_eq!(map_damage(&[], &[], size, size), None);
        assert_eq!(
            map_damage(&[], &[dirty[0], rect(2, 3, 1, 4)], size, size),
            None
        );
        for reported in [1, 15, 17, 32] {
            assert!(read_rects::<RECT>(16, |_, n| {
                *n = reported;
                Ok(())
            })
            .is_none());
        }
        assert!(read_rects::<RECT>(16, |_, _| Err(windows::core::Error::empty())).is_none());
    }

    #[test]
    fn only_unambiguous_pointer_updates_can_skip_a_desktop_read() {
        let mut info = DXGI_OUTDUPL_FRAME_INFO::default();
        assert!(!pointer_only(&info));
        info.LastMouseUpdateTime = 12;
        assert!(pointer_only(&info));
        info.LastPresentTime = 11;
        assert!(!pointer_only(&info));
        info.LastPresentTime = 0;
        info.AccumulatedFrames = 1;
        assert!(!pointer_only(&info));
        info.AccumulatedFrames = 0;
        info.TotalMetadataBufferSize = 16;
        assert!(!pointer_only(&info));
    }

    #[test]
    fn overlapping_scroll_and_repaint_match_full_scaling_and_zpng_seek() {
        let src = (201u32, 101u32);
        let dst = (128u32, 64u32);
        let stride = src.0 as usize * 4;
        let mut bgra: Vec<u8> = (0..stride * src.1 as usize)
            .map(|i| (i % 251) as u8)
            .collect();
        let mut rgba = Vec::new();
        let full =
            |pixels: &[u8]| bgra_to_rgba_crop_scale(pixels, src.0, src.1, None, dst.0, dst.1);
        update_rgba(src, dst, None, &mut rgba, |y| &bgra[y * stride..][..stride]);
        let first = full(&bgra);
        assert_eq!(rgba, first);

        let dir = tempfile::tempdir().unwrap();
        let mut writer = CvcapWriter::create(
            dir.path(),
            CvcapWriterConfig {
                width: dst.0,
                height: dst.1,
                tile_size: 16,
                encoding: TileEncoding::Zpng,
                mode: "display".into(),
                ..Default::default()
            },
        )
        .unwrap();
        writer.set_capture_source("dxgi-dd", "dxgi-dd");
        writer.write_frame_rgba(0, &rgba).unwrap();

        // The desktop contains final pixels; both move sources belong to the old frame.
        let moves = [
            movement(5, 4, rect(5, 12, 37, 36)),
            movement(5, 12, rect(45, 8, 77, 32)),
        ];
        let old = bgra.clone();
        for m in &moves {
            let r = m.DestinationRect;
            for row in 0..r.bottom - r.top {
                let from = (m.SourcePoint.y + row) as usize * stride + m.SourcePoint.x as usize * 4;
                let to = (r.top + row) as usize * stride + r.left as usize * 4;
                let bytes = (r.right - r.left) as usize * 4;
                bgra[to..to + bytes].copy_from_slice(&old[from..from + bytes]);
            }
        }
        bgra[6 * stride + 24..6 * stride + 28].fill(23);
        bgra[15 * stride + 40..15 * stride + 44].fill(219);
        bgra[99 * stride + 796..99 * stride + 800].fill(98);
        let dirty = [rect(10, 15, 11, 16), rect(199, 99, 201, 101)];
        let damage = map_damage(&moves, &dirty, src, dst).unwrap();
        update_rgba(src, dst, Some(&damage), &mut rgba, |y| {
            &bgra[y * stride..][..stride]
        });
        let second = full(&bgra);
        assert_eq!(rgba, second);
        assert_eq!(rgba[(4 * 128 + 4) * 4], 23);
        assert_eq!(rgba[(10 * 128 + 7) * 4], 219);
        assert_eq!(rgba[(64 * 128 - 1) * 4], 98);
        assert_eq!(
            writer
                .write_frame_rgba_with_dirty_regions(16, &rgba, Some(&damage))
                .unwrap(),
            FrameKind::DeltaTiles
        );
        update_rgba(src, dst, Some(&[]), &mut rgba, |_| {
            panic!("SKIP read a row")
        });
        assert_eq!(
            writer
                .write_frame_rgba_with_dirty_regions(33, &rgba, Some(&[]))
                .unwrap(),
            FrameKind::Skip
        );

        // Fall back to a full read after malformed metadata. The previous desktop
        // remains the writer reference for detecting the change.
        bgra[0] ^= 0xff;
        let invalid = map_damage(&moves, &[rect(0, -1, 1, 1)], src, dst);
        update_rgba(src, dst, invalid.as_deref(), &mut rgba, |y| {
            &bgra[y * stride..][..stride]
        });
        writer
            .write_frame_rgba_with_dirty_regions(50, &rgba, invalid.as_deref())
            .unwrap();
        writer.finish(Some(67), false).unwrap();
        let mut reader = CvcapReader::open(dir.path(), 4).unwrap();
        assert_eq!(
            reader.manifest.source.compositor.as_deref(),
            Some("dxgi-dd")
        );
        assert_eq!(
            reader.manifest.video.dirty_source.as_deref(),
            Some("dxgi-dd")
        );
        assert_eq!(reader.entries()[2].length, 0);
        assert_eq!(reader.get_frame_at(50).unwrap(), full(&bgra));
        assert_eq!(reader.get_frame_at(33).unwrap(), second);
        assert_eq!(reader.get_frame_at(0).unwrap(), first);
        assert_eq!(reader.get_frame_at(16).unwrap(), second);
    }
}
