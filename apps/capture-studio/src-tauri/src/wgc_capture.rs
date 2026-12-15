//! Hardware-accelerated Windows Graphics Capture (WGC) 60fps cursor-free capturer.
//!
//! Strictly enforces `SetIsCursorCaptureEnabled(false)` and `SetIsBorderRequired(false)`
//! so `.cvcap` frames remain 100% cursor-free and borderless.

use crate::capture::PhysicalRect;
use crate::capture_capabilities::{self, DirtyRegionStrategy};
use crate::session::CaptureTarget;
use cvcap::DirtyRect;

pub const WGC_CURSOR_CAPTURE_ENABLED: bool = false;
pub const WGC_BORDER_REQUIRED: bool = false;

#[cfg(target_os = "windows")]
mod win_impl {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};
    use windows::core::Interface;
    use windows::Foundation::TypedEventHandler;
    use windows::Graphics::Capture::{
        Direct3D11CaptureFramePool, GraphicsCaptureDirtyRegionMode, GraphicsCaptureItem,
        GraphicsCaptureSession,
    };
    use windows::Graphics::DirectX::Direct3D11::IDirect3DDevice;
    use windows::Graphics::DirectX::DirectXPixelFormat;
    use windows::Win32::Foundation::{HWND, RECT};
    use windows::Win32::Graphics::Direct3D::{D3D_DRIVER_TYPE_HARDWARE, D3D_FEATURE_LEVEL_11_0};
    use windows::Win32::Graphics::Direct3D11::{
        D3D11CreateDevice, ID3D11Device, ID3D11DeviceContext, ID3D11Texture2D,
        D3D11_CPU_ACCESS_READ, D3D11_CREATE_DEVICE_BGRA_SUPPORT, D3D11_MAPPED_SUBRESOURCE,
        D3D11_MAP_READ, D3D11_SDK_VERSION, D3D11_TEXTURE2D_DESC, D3D11_USAGE_STAGING,
    };
    use windows::Win32::Graphics::Dxgi::IDXGIDevice;
    use windows::Win32::Graphics::Gdi::{MonitorFromRect, HMONITOR, MONITOR_DEFAULTTONEAREST};
    use windows::Win32::System::WinRT::Direct3D11::{
        CreateDirect3D11DeviceFromDXGIDevice, IDirect3DDxgiInterfaceAccess,
    };
    use windows::Win32::System::WinRT::Graphics::Capture::IGraphicsCaptureItemInterop;
    use windows::Win32::System::WinRT::{RoInitialize, RO_INIT_MULTITHREADED};

    pub fn is_supported() -> bool {
        unsafe {
            let _ = RoInitialize(RO_INIT_MULTITHREADED);
        }
        GraphicsCaptureSession::IsSupported().unwrap_or(false)
    }

    pub struct WgcSession {
        _device: ID3D11Device,
        _context: ID3D11DeviceContext,
        pool: Direct3D11CaptureFramePool,
        session: GraphicsCaptureSession,
        latest: Arc<Mutex<Option<(Vec<u8>, u32, u32, Option<Vec<DirtyRect>>)>>>,
        closed: Arc<AtomicBool>,
        crop_origin: (i32, i32),
        crop_rect: Option<PhysicalRect>,
        dirty_regions_enabled: bool,
    }

    impl WgcSession {
        pub fn start(target: &CaptureTarget) -> Result<Self, String> {
            if !is_supported() {
                return Err("Windows Graphics Capture is not supported on this OS.".to_string());
            }

            let mut d3d_device: Option<ID3D11Device> = None;
            let mut d3d_context: Option<ID3D11DeviceContext> = None;
            let feature_levels = [D3D_FEATURE_LEVEL_11_0];
            unsafe {
                D3D11CreateDevice(
                    None,
                    D3D_DRIVER_TYPE_HARDWARE,
                    Default::default(),
                    D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                    Some(&feature_levels),
                    D3D11_SDK_VERSION,
                    Some(&mut d3d_device),
                    None,
                    Some(&mut d3d_context),
                )
                .map_err(|e| format!("D3D11CreateDevice failed: {e}"))?;
            }
            let device = d3d_device.ok_or_else(|| "D3D11 device missing".to_string())?;
            let context = d3d_context.ok_or_else(|| "D3D11 context missing".to_string())?;
            let dxgi_device: IDXGIDevice = device
                .cast()
                .map_err(|e| format!("Cast IDXGIDevice failed: {e}"))?;
            let inspectable = unsafe {
                CreateDirect3D11DeviceFromDXGIDevice(&dxgi_device)
                    .map_err(|e| format!("CreateDirect3D11DeviceFromDXGIDevice failed: {e}"))?
            };
            let winrt_device: IDirect3DDevice = inspectable
                .cast()
                .map_err(|e| format!("Cast IDirect3DDevice failed: {e}"))?;

            let interop =
                windows::core::factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>()
                    .map_err(|e| format!("IGraphicsCaptureItemInterop unavailable: {e}"))?;

            let (item, crop_origin, crop_rect) = match target {
                CaptureTarget::Window { hwnd, .. } => {
                    let h = HWND(*hwnd as *mut core::ffi::c_void);
                    let item: GraphicsCaptureItem = unsafe {
                        interop
                            .CreateForWindow(h)
                            .map_err(|e| format!("WGC CreateForWindow failed: {e}"))?
                    };
                    (item, (0, 0), None)
                }
                CaptureTarget::Display { rect, .. } => {
                    let hmon = monitor_for_rect(*rect);
                    let item: GraphicsCaptureItem = unsafe {
                        interop
                            .CreateForMonitor(hmon)
                            .map_err(|e| format!("WGC CreateForMonitor failed: {e}"))?
                    };
                    (item, (rect.x, rect.y), None)
                }
                CaptureTarget::Region { rect } => {
                    let hmon = monitor_for_rect(*rect);
                    let mon_origin = monitor_origin(hmon);
                    let item: GraphicsCaptureItem = unsafe {
                        interop
                            .CreateForMonitor(hmon)
                            .map_err(|e| format!("WGC CreateForMonitor failed: {e}"))?
                    };
                    (item, mon_origin, Some(*rect))
                }
            };

            let item_size = item
                .Size()
                .map_err(|e| format!("WGC item size failed: {e}"))?;
            let bounds = PhysicalRect {
                x: crop_origin.0,
                y: crop_origin.1,
                width: item_size.Width,
                height: item_size.Height,
            };
            if !bounds.is_capturable() {
                return Err("Invalid WGC surface dimensions".to_string());
            }
            if let Some(r) = crop_rect {
                if !r.is_capturable()
                    || !bounds.contains_point(r.x, r.y)
                    || !bounds.contains_point(r.x + r.width - 1, r.y + r.height - 1)
                {
                    return Err("WGC region extends beyond a single display".into());
                }
            }

            let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(
                &winrt_device,
                DirectXPixelFormat::B8G8R8A8UIntNormalized,
                2,
                item_size,
            )
            .map_err(|e| format!("WGC CreateFreeThreaded failed: {e}"))?;

            let session = pool
                .CreateCaptureSession(&item)
                .map_err(|e| format!("WGC CreateCaptureSession failed: {e}"))?;

            // V2 invariant: cursor-free & borderless frames
            let _ = session.SetIsBorderRequired(WGC_BORDER_REQUIRED);
            session
                .SetIsCursorCaptureEnabled(WGC_CURSOR_CAPTURE_ENABLED)
                .map_err(|e| format!("WGC could not exclude the system cursor: {e}"))?;

            let dirty_regions_enabled = capture_capabilities::preferred_strategy(target.mode_str())
                == DirtyRegionStrategy::WgcDirtyRegions
                && session
                    .SetDirtyRegionMode(GraphicsCaptureDirtyRegionMode::ReportOnly)
                    .is_ok();

            let latest: Arc<Mutex<Option<(Vec<u8>, u32, u32, Option<Vec<DirtyRect>>)>>> =
                Arc::new(Mutex::new(None));
            let closed = Arc::new(AtomicBool::new(false));
            let dev_clone = device.clone();
            let ctx_clone = context.clone();
            let latest_clone = Arc::clone(&latest);
            let closed_clone = Arc::clone(&closed);
            let staging = Mutex::new(None);

            let handler = TypedEventHandler::<
                Direct3D11CaptureFramePool,
                windows::core::IInspectable,
            >::new(move |pool_opt, _| {
                if closed_clone.load(Ordering::Relaxed) {
                    return Ok(());
                }
                let Ok(pool_ref) = pool_opt.ok() else {
                    return Ok(());
                };
                if let Ok(frame) = pool_ref.TryGetNextFrame() {
                    let captured = (|| {
                        let access = frame
                            .Surface()
                            .ok()?
                            .cast::<IDirect3DDxgiInterfaceAccess>()
                            .ok()?;
                        let tex = unsafe { access.GetInterface::<ID3D11Texture2D>() }.ok()?;
                        let mut staging = staging.lock().ok()?;
                        read_texture_bgra(&dev_clone, &ctx_clone, &tex, &mut staging).ok()
                    })();
                    if let Ok(mut guard) = latest_clone.lock() {
                        // A lost surface, resize or backend change breaks the metadata chain.
                        // Keep the next complete frame on pixel diff until it is consumed.
                        *guard = captured.map(|(pixels, w, h)| {
                            let dirty = (|| {
                                let (_, prev_w, prev_h, pending) = guard.as_mut()?;
                                if !dirty_regions_enabled
                                    || (w, h) != (*prev_w, *prev_h)
                                    || frame.DirtyRegionMode().ok()?
                                        != GraphicsCaptureDirtyRegionMode::ReportOnly
                                {
                                    return None;
                                }
                                let mut combined = pending.take()?;
                                let regions = frame.DirtyRegions().ok()?;
                                let count = regions.Size().ok()?;
                                if combined.len() + count as usize > 16384 {
                                    return None;
                                }
                                for i in 0..count {
                                    let r = regions.GetAt(i).ok()?;
                                    combined.push(capture_capabilities::checked_rect(
                                        r.X,
                                        r.Y,
                                        r.Width,
                                        r.Height,
                                        (w, h),
                                    )?);
                                }
                                Some(combined)
                            })();
                            (pixels, w, h, dirty)
                        });
                    }
                    let _ = frame.Close();
                }
                Ok(())
            });
            pool.FrameArrived(&handler)
                .map_err(|e| format!("WGC FrameArrived failed: {e}"))?;
            session
                .StartCapture()
                .map_err(|e| format!("WGC StartCapture failed: {e}"))?;

            let wait_start = Instant::now();
            while wait_start.elapsed() < Duration::from_millis(600) {
                if latest
                    .lock()
                    .ok()
                    .and_then(|g| g.as_ref().map(|_| ()))
                    .is_some()
                {
                    break;
                }
                std::thread::sleep(Duration::from_millis(12));
            }
            if latest
                .lock()
                .ok()
                .and_then(|g| g.as_ref().map(|_| ()))
                .is_none()
            {
                closed.store(true, Ordering::SeqCst);
                let _ = session.Close();
                let _ = pool.Close();
                return Err("WGC did not deliver an initial frame in time.".to_string());
            }

            Ok(Self {
                _device: device,
                _context: context,
                pool,
                session,
                latest,
                closed,
                crop_origin,
                crop_rect,
                dirty_regions_enabled,
            })
        }

        pub fn latest_rgba_scaled(&self, dst_w: u32, dst_h: u32) -> Option<Vec<u8>> {
            self.latest_rgba_scaled_with_dirty(dst_w, dst_h)
                .map(|(rgba, _)| rgba)
        }

        pub fn dirty_regions_enabled(&self) -> bool {
            self.dirty_regions_enabled
        }

        pub fn latest_rgba_scaled_with_dirty(
            &self,
            dst_w: u32,
            dst_h: u32,
        ) -> Option<(Vec<u8>, Option<Vec<DirtyRect>>)> {
            let mut rgba = Vec::new();
            let dirty = self.update_rgba_scaled(dst_w, dst_h, &mut rgba)?;
            Some((rgba, dirty))
        }

        /// The recorder passes the last complete image for this session.
        pub fn update_rgba_scaled(
            &self,
            dst_w: u32,
            dst_h: u32,
            rgba: &mut Vec<u8>,
        ) -> Option<Option<Vec<DirtyRect>>> {
            let mut guard = self.latest.lock().ok()?;
            let (bgra, src_w, src_h, dirty_pending) = guard.as_mut()?;
            let dirty = if self.dirty_regions_enabled {
                let dirty = dirty_pending.take();
                *dirty_pending = Some(Vec::new());
                dirty
            } else {
                None
            };
            let crop = self.crop_rect.map(|r| {
                let cx = (r.x - self.crop_origin.0).max(0) as u32;
                let cy = (r.y - self.crop_origin.1).max(0) as u32;
                (cx, cy, r.width.max(1) as u32, r.height.max(1) as u32)
            });
            let dirty = dirty
                .as_ref()
                .filter(|_| rgba.len() == dst_w as usize * dst_h as usize * 4)
                .map(|regions| {
                    capture_capabilities::scale_dirty_regions(
                        regions, *src_w, *src_h, crop, dst_w, dst_h,
                    )
                });
            update_bgra(
                bgra,
                (*src_w, *src_h),
                crop,
                (dst_w, dst_h),
                dirty.as_deref(),
                rgba,
            );
            Some(dirty)
        }
    }

    impl Drop for WgcSession {
        fn drop(&mut self) {
            self.closed.store(true, Ordering::SeqCst);
            let _ = self.session.Close();
            let _ = self.pool.Close();
        }
    }

    fn monitor_for_rect(rect: PhysicalRect) -> HMONITOR {
        let rc = RECT {
            left: rect.x,
            top: rect.y,
            right: rect.x + rect.width.max(1),
            bottom: rect.y + rect.height.max(1),
        };
        unsafe { MonitorFromRect(&rc, MONITOR_DEFAULTTONEAREST) }
    }

    fn monitor_origin(hmon: HMONITOR) -> (i32, i32) {
        use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, MONITORINFO};
        let mut info = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        if unsafe { GetMonitorInfoW(hmon, &mut info).as_bool() } {
            (info.rcMonitor.left, info.rcMonitor.top)
        } else {
            (0, 0)
        }
    }

    fn read_texture_bgra(
        device: &ID3D11Device,
        context: &ID3D11DeviceContext,
        texture: &ID3D11Texture2D,
        cached: &mut Option<ID3D11Texture2D>,
    ) -> Result<(Vec<u8>, u32, u32), String> {
        let mut desc = D3D11_TEXTURE2D_DESC::default();
        unsafe { texture.GetDesc(&mut desc) };
        let w = desc.Width;
        let h = desc.Height;
        if w == 0 || h == 0 {
            return Err("Empty D3D11 texture".to_string());
        }
        let mut staging_desc = desc;
        staging_desc.Usage = D3D11_USAGE_STAGING;
        staging_desc.BindFlags = 0;
        staging_desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ.0 as u32;
        staging_desc.MiscFlags = 0;

        if !cached.as_ref().is_some_and(|tex| {
            let mut previous = D3D11_TEXTURE2D_DESC::default();
            unsafe { tex.GetDesc(&mut previous) };
            previous == staging_desc
        }) {
            let mut staging = None;
            unsafe {
                device
                    .CreateTexture2D(&staging_desc, None, Some(&mut staging))
                    .map_err(|e| format!("CreateTexture2D staging failed: {e}"))?;
            }
            *cached = staging;
        }
        let staging = cached.as_ref().ok_or_else(|| "Staging texture missing".to_string())?;
        unsafe { context.CopyResource(staging, texture) };

        let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
        unsafe {
            context
                .Map(staging, 0, D3D11_MAP_READ, 0, Some(&mut mapped))
                .map_err(|e| format!("Map staging texture failed: {e}"))?;
        }
        let row_bytes = (w as usize) * 4;
        let pitch = mapped.RowPitch as usize;
        let mut out = vec![0u8; row_bytes * (h as usize)];
        unsafe {
            let src_ptr = mapped.pData as *const u8;
            for y in 0..(h as usize) {
                let src_row = std::slice::from_raw_parts(src_ptr.add(y * pitch), row_bytes);
                out[y * row_bytes..(y + 1) * row_bytes].copy_from_slice(src_row);
            }
            context.Unmap(staging, 0);
        }
        Ok((out, w, h))
    }
}

#[cfg(target_os = "windows")]
pub use win_impl::{is_supported as is_wgc_supported, WgcSession};

#[cfg(not(target_os = "windows"))]
pub fn is_wgc_supported() -> bool {
    false
}

#[cfg(not(target_os = "windows"))]
pub struct WgcSession;

#[cfg(not(target_os = "windows"))]
impl WgcSession {
    pub fn update_rgba_scaled(
        &self,
        _dst_w: u32,
        _dst_h: u32,
        _rgba: &mut Vec<u8>,
    ) -> Option<Option<Vec<DirtyRect>>> {
        None
    }
    pub fn dirty_regions_enabled(&self) -> bool {
        false
    }

    pub fn start(_target: &CaptureTarget) -> Result<Self, String> {
        Err("WGC is only available on Windows.".to_string())
    }
    pub fn latest_rgba_scaled(&self, _dst_w: u32, _dst_h: u32) -> Option<Vec<u8>> {
        None
    }
    pub fn latest_rgba_scaled_with_dirty(
        &self,
        _dst_w: u32,
        _dst_h: u32,
    ) -> Option<(Vec<u8>, Option<Vec<DirtyRect>>)> {
        None
    }
}

/// Converts a BGRA frame (optionally cropped) into a crisp RGBA buffer scaled to `(dst_w, dst_h)`.
pub fn bgra_to_rgba_crop_scale(
    bgra: &[u8],
    src_w: u32,
    src_h: u32,
    crop: Option<(u32, u32, u32, u32)>,
    dst_w: u32,
    dst_h: u32,
) -> Vec<u8> {
    let mut out = Vec::new();
    update_bgra(bgra, (src_w, src_h), crop, (dst_w, dst_h), None, &mut out);
    out
}

fn update_bgra(
    bgra: &[u8],
    (src_w, src_h): (u32, u32),
    crop: Option<(u32, u32, u32, u32)>,
    (dst_w, dst_h): (u32, u32),
    dirty: Option<&[DirtyRect]>,
    out: &mut Vec<u8>,
) {
    let dst_w = dst_w.max(2) as usize;
    let dst_h = dst_h.max(2) as usize;
    let full = [DirtyRect {
        x: 0,
        y: 0,
        width: dst_w as u32,
        height: dst_h as u32,
    }];
    let len = dst_w * dst_h * 4;
    let regions = if out.len() == len {
        dirty.unwrap_or(&full)
    } else {
        &full
    };
    out.resize(len, 0);
    if src_w == 0 || src_h == 0 || bgra.len() < (src_w as usize) * (src_h as usize) * 4 {
        out.fill(0);
        return;
    }
    let (cx, cy, cw, ch) = capture_capabilities::effective_crop(src_w, src_h, crop);
    let (cx, cy, cw, ch) = (
        cx as usize,
        cy as usize,
        cw.max(1) as usize,
        ch.max(1) as usize,
    );
    let sw = src_w as usize;
    for rect in regions {
        let left = rect.x as usize;
        let right = rect.x.saturating_add(rect.width).min(dst_w as u32) as usize;
        if left >= right {
            continue;
        }
        let bottom = rect.y.saturating_add(rect.height).min(dst_h as u32) as usize;
        for dy in rect.y as usize..bottom {
            let sy = cy + (dy * ch) / dst_h;
            let src = &bgra[(sy * sw + cx) * 4..];
            let row = &mut out[(dy * dst_w + left) * 4..(dy * dst_w + right) * 4];
            if cw == dst_w {
                for (pixel, input) in row
                    .chunks_exact_mut(4)
                    .zip(src[left * 4..right * 4].chunks_exact(4))
                {
                    pixel.copy_from_slice(&[input[2], input[1], input[0], 255]);
                }
            } else {
                for (i, pixel) in row.chunks_exact_mut(4).enumerate() {
                    let s = ((left + i) * cw / dst_w) * 4;
                    pixel.copy_from_slice(&[src[s + 2], src[s + 1], src[s], 255]);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn incremental_wgc_matches_full_crop_and_resize() {
        for size in [(8, 6), (5, 4), (13, 9)] {
            let mut src = [30, 20, 10, 0].repeat(10 * 8);
            let crop = Some((1, 1, 8, 6));
            let mut frame = bgra_to_rgba_crop_scale(&src, 10, 8, crop, size.0, size.1);
            let region = DirtyRect {
                x: 3,
                y: 2,
                width: 6,
                height: 5,
            };
            for y in 2..7 {
                src[(y * 10 + 3) * 4..(y * 10 + 9) * 4].fill(88);
            }
            let dirty =
                capture_capabilities::scale_dirty_regions(&[region], 10, 8, crop, size.0, size.1);
            let ptr = frame.as_ptr();
            update_bgra(&src, (10, 8), crop, size, Some(&dirty), &mut frame);
            assert_eq!(frame.as_ptr(), ptr);
            assert_eq!(
                frame,
                bgra_to_rgba_crop_scale(&src, 10, 8, crop, size.0, size.1)
            );
            let original = frame.clone();
            src.fill(0);
            update_bgra(&src, (10, 8), crop, size, Some(&[]), &mut frame);
            assert_eq!(frame, original);
        }
    }

    #[test]
    fn wgc_cursor_and_border_disabled_by_spec() {
        assert!(!WGC_CURSOR_CAPTURE_ENABLED);
        assert!(!WGC_BORDER_REQUIRED);
    }

    #[test]
    fn bgra_to_rgba_crop_scale_swaps_channels_and_crops() {
        let mut bgra = vec![0u8; 4 * 2 * 4];
        for y in 0..2 {
            for x in 0..4 {
                let i = (y * 4 + x) * 4;
                if x >= 2 {
                    bgra[i] = 10;
                    bgra[i + 1] = 20;
                    bgra[i + 2] = 240;
                    bgra[i + 3] = 255;
                } else {
                    bgra[i] = 200;
                    bgra[i + 1] = 30;
                    bgra[i + 2] = 5;
                    bgra[i + 3] = 255;
                }
            }
        }
        let cropped = bgra_to_rgba_crop_scale(&bgra, 4, 2, Some((2, 0, 2, 2)), 2, 2);
        assert_eq!(cropped.len(), 2 * 2 * 4);
        assert_eq!(&cropped[0..4], &[240, 20, 10, 255]);
    }
}
