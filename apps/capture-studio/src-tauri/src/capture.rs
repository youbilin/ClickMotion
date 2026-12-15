use serde::{Deserialize, Serialize};

/// Limit the *pixel count* so a portrait or ultrawide desktop can keep its
/// native grid within the same memory budget as a 3840 x 2160 display.
const MAX_OUTPUT_PIXELS: u64 = 3840 * 2160;
const MAX_OUTPUT_SIDE: u32 = 8192;

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CaptureResolution {
    #[default]
    Standard,
    Native,
}

impl CaptureResolution {
    pub fn dimensions(self, rect: PhysicalRect) -> Result<(u32, u32), String> {
        if !rect.is_capturable() {
            return Err("Invalid or oversized capture surface".into());
        }
        let (w, h) = (rect.width as u32, rect.height as u32);
        let max_width = match self {
            Self::Standard => 1920,
            Self::Native => MAX_OUTPUT_SIDE,
        };
        let scale = 1.0_f64
            .min(max_width as f64 / w as f64)
            .min(MAX_OUTPUT_SIDE as f64 / h as f64)
            .min((MAX_OUTPUT_PIXELS as f64 / (w as f64 * h as f64)).sqrt());
        // Preserve the existing even dimensions for downstream video encoders.
        let even = |v: f64| (v as u32).max(2) & !1;
        let width = even((w as f64 * scale).round());
        let height = even((h as f64 * scale).round())
            .min((MAX_OUTPUT_PIXELS / width as u64) as u32 & !1);
        Ok((width, height))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PhysicalRect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

impl PhysicalRect {
    pub fn is_valid(&self) -> bool {
        self.width > 0 && self.height > 0
            && self.x.checked_add(self.width).is_some()
            && self.y.checked_add(self.height).is_some()
    }

    // GDI and WGC may allocate the unscaled input before resizing. Allow an
    // 8K desktop, but reject implausible dimensions before native allocation.
    pub fn is_capturable(&self) -> bool {
        self.is_valid() && self.width <= 16384 && self.height <= 16384
            && i64::from(self.width) * i64::from(self.height) <= 7680 * 4320
    }

    pub fn contains_point(&self, px: i32, py: i32) -> bool {
        self.is_valid()
            && px >= self.x
            && py >= self.y
            && px < self.x + self.width
            && py < self.y + self.height
    }

    /// Maps an absolute physical screen coordinate into normalized 0..1 coordinates
    /// inside this capture rectangle (supports negative multi-monitor origins).
    pub fn normalize_point(&self, px: i32, py: i32) -> (f64, f64) {
        let w = (self.width.max(1)) as f64;
        let h = (self.height.max(1)) as f64;
        let nx = ((px - self.x) as f64 / w).clamp(0.0, 1.0);
        let ny = ((py - self.y) as f64 / h).clamp(0.0, 1.0);
        ((nx * 100_000.0).round() / 100_000.0, (ny * 100_000.0).round() / 100_000.0)
    }
}

pub fn capture_dpi_scale(rect: PhysicalRect) -> f64 {
    #[cfg(windows)]
    let monitors = win::list_monitors();
    #[cfg(not(windows))]
    let monitors = Vec::new();
    monitor_scale(rect, &monitors)
}

fn monitor_scale(rect: PhysicalRect, monitors: &[MonitorInfo]) -> f64 {
    let overlap = |a: i32, w: i32, b: i32, v: i32| {
        let end = (i64::from(a) + i64::from(w)).min(i64::from(b) + i64::from(v));
        (end - i64::from(a.max(b))).max(0)
    };
    monitors.iter().filter_map(|m| {
        let area = overlap(rect.x, rect.width, m.x, m.width)
            * overlap(rect.y, rect.height, m.y, m.height);
        (area > 0 && m.scale_factor.is_finite() && m.scale_factor > 0.0)
            .then_some((area, m.scale_factor))
    }).max_by_key(|(area, _)| *area).map_or(1.0, |(_, scale)| scale)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitorInfo {
    pub id: String,
    pub name: String,
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub is_primary: bool,
    pub scale_factor: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowTarget {
    pub hwnd: u64,
    pub pid: u32,
    pub title: String,
    pub app_name: String,
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub elevated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureTargetsSnapshot {
    pub virtual_screen: PhysicalRect,
    pub monitors: Vec<MonitorInfo>,
    pub windows: Vec<WindowTarget>,
}

#[cfg(target_os = "windows")]
mod win {
    use super::*;
    use std::ffi::c_void;
    use std::mem::{size_of, zeroed};
    use windows::core::{BOOL, PWSTR};
    use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, POINT, RECT};
    use windows::Win32::Graphics::Dwm::{
        DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS,
    };
    use windows::Win32::Graphics::Gdi::{
        BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject,
        EnumDisplayMonitors, GetDC, GetDIBits, GetMonitorInfoW, ReleaseDC, SelectObject,
        BITMAPINFO, BITMAPINFOHEADER, BI_RGB, CAPTUREBLT, DIB_RGB_COLORS, HBITMAP, HDC, HGDIOBJ,
        HMONITOR, MONITORINFO, MONITORINFOEXW, SRCCOPY,
    };
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetCursorPos, GetSystemMetrics, GetWindowLongW, GetWindowRect,
        GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId, IsIconic, IsWindowVisible,
        SetWindowDisplayAffinity, GWL_EXSTYLE, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN,
        SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN, WDA_EXCLUDEFROMCAPTURE, WS_EX_TOOLWINDOW,
    };

    struct ScreenDcGuard(HDC);
    impl Drop for ScreenDcGuard {
        fn drop(&mut self) {
            if !self.0.is_invalid() {
                unsafe {
                    let _ = ReleaseDC(None, self.0);
                }
            }
        }
    }

    struct MemDcGuard(HDC);
    impl Drop for MemDcGuard {
        fn drop(&mut self) {
            if !self.0.is_invalid() {
                unsafe {
                    let _ = DeleteDC(self.0);
                }
            }
        }
    }

    struct BitmapGuard(HBITMAP);
    impl Drop for BitmapGuard {
        fn drop(&mut self) {
            if !self.0.is_invalid() {
                unsafe {
                    let _ = DeleteObject(HGDIOBJ(self.0 .0));
                }
            }
        }
    }

    pub fn set_window_exclude_from_capture(hwnd_raw: isize) -> Result<(), String> {
        let hwnd = HWND(hwnd_raw as *mut c_void);
        unsafe { SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE) }
            .map_err(|e| format!("SetWindowDisplayAffinity failed: {e}"))
    }

    pub fn get_virtual_screen_rect() -> PhysicalRect {
        unsafe {
            PhysicalRect {
                x: GetSystemMetrics(SM_XVIRTUALSCREEN),
                y: GetSystemMetrics(SM_YVIRTUALSCREEN),
                width: GetSystemMetrics(SM_CXVIRTUALSCREEN).max(1),
                height: GetSystemMetrics(SM_CYVIRTUALSCREEN).max(1),
            }
        }
    }

    pub fn get_cursor_position() -> Option<(i32, i32)> {
        unsafe {
            let mut pt = POINT::default();
            if GetCursorPos(&mut pt).is_ok() {
                Some((pt.x, pt.y))
            } else {
                None
            }
        }
    }

    fn read_window_rect(hwnd: HWND) -> Option<PhysicalRect> {
        unsafe {
            let mut rect = RECT::default();
            let dwm_ok = DwmGetWindowAttribute(
                hwnd,
                DWMWA_EXTENDED_FRAME_BOUNDS,
                &mut rect as *mut RECT as *mut c_void,
                size_of::<RECT>() as u32,
            )
            .is_ok();
            if !dwm_ok && GetWindowRect(hwnd, &mut rect).is_err() {
                return None;
            }
            let pr = PhysicalRect {
                x: rect.left,
                y: rect.top,
                width: rect.right - rect.left,
                height: rect.bottom - rect.top,
            };
            pr.is_valid().then_some(pr)
        }
    }

    pub fn get_window_rect_live(hwnd_raw: u64) -> Option<PhysicalRect> {
        let hwnd = HWND(hwnd_raw as usize as *mut c_void);
        unsafe {
            if !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() {
                return None;
            }
        }
        read_window_rect(hwnd)
    }

    fn read_window_title(hwnd: HWND) -> String {
        unsafe {
            let len = GetWindowTextLengthW(hwnd);
            if len <= 0 {
                return String::new();
            }
            let mut buf = vec![0u16; (len as usize) + 1];
            let written = GetWindowTextW(hwnd, &mut buf);
            if written <= 0 {
                return String::new();
            }
            String::from_utf16_lossy(&buf[..written as usize])
                .trim()
                .to_string()
        }
    }

    fn query_process_name(pid: u32) -> (String, bool) {
        if pid == 0 {
            return (String::new(), false);
        }
        unsafe {
            let Ok(handle) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else {
                return (String::new(), true);
            };
            let mut buf = vec![0u16; 512];
            let mut size = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(
                handle,
                PROCESS_NAME_WIN32,
                PWSTR(buf.as_mut_ptr()),
                &mut size,
            )
            .is_ok();
            let _ = CloseHandle(handle);
            if !ok || size == 0 {
                return (String::new(), false);
            }
            let full = String::from_utf16_lossy(&buf[..size as usize]);
            let name = std::path::Path::new(&full)
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("")
                .to_string();
            (name, false)
        }
    }

    pub fn list_monitors() -> Vec<MonitorInfo> {
        unsafe extern "system" fn enum_proc(
            hmonitor: HMONITOR,
            _hdc: HDC,
            _rect: *mut RECT,
            lparam: LPARAM,
        ) -> BOOL {
            let list = &mut *(lparam.0 as *mut Vec<MonitorInfo>);
            let mut info: MONITORINFOEXW = zeroed();
            info.monitorInfo.cbSize = size_of::<MONITORINFOEXW>() as u32;
            if GetMonitorInfoW(hmonitor, &mut info as *mut MONITORINFOEXW as *mut MONITORINFO)
                .as_bool()
            {
                let r = info.monitorInfo.rcMonitor;
                let width = r.right - r.left;
                let height = r.bottom - r.top;
                let is_primary = (info.monitorInfo.dwFlags & 1) != 0;
                let mut dpi_x = 96u32;
                let mut dpi_y = 96u32;
                let _ = GetDpiForMonitor(hmonitor, MDT_EFFECTIVE_DPI, &mut dpi_x, &mut dpi_y);
                let scale_factor = ((dpi_x as f64) / 96.0 * 100.0).round() / 100.0;
                let idx = list.len() + 1;
                let name = if is_primary {
                    format!("显示器 {idx} · 主屏 ({width}×{height})")
                } else {
                    format!("显示器 {idx} ({width}×{height})")
                };
                list.push(MonitorInfo {
                    id: format!("display_{idx}"),
                    name,
                    x: r.left,
                    y: r.top,
                    width,
                    height,
                    is_primary,
                    scale_factor,
                });
            }
            BOOL::from(true)
        }

        let mut monitors: Vec<MonitorInfo> = Vec::new();
        unsafe {
            let _ = EnumDisplayMonitors(
                None,
                None,
                Some(enum_proc),
                LPARAM(&mut monitors as *mut Vec<MonitorInfo> as isize),
            );
        }
        monitors.sort_by(|a, b| b.is_primary.cmp(&a.is_primary));
        monitors
    }

    pub fn list_windows() -> Vec<WindowTarget> {
        struct EnumCtx {
            self_pid: u32,
            out: Vec<WindowTarget>,
        }

        unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
            let ctx = &mut *(lparam.0 as *mut EnumCtx);
            if !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() {
                return BOOL::from(true);
            }
            let ex_style = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
            if (ex_style & WS_EX_TOOLWINDOW.0) != 0 {
                return BOOL::from(true);
            }
            let mut cloaked: u32 = 0;
            let _ = DwmGetWindowAttribute(
                hwnd,
                DWMWA_CLOAKED,
                &mut cloaked as *mut u32 as *mut c_void,
                size_of::<u32>() as u32,
            );
            if cloaked != 0 {
                return BOOL::from(true);
            }

            let mut pid = 0u32;
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
            if pid == 0 || pid == ctx.self_pid {
                return BOOL::from(true);
            }

            let title = read_window_title(hwnd);
            if title.is_empty() || title == "Program Manager" {
                return BOOL::from(true);
            }
            let Some(rect) = read_window_rect(hwnd) else {
                return BOOL::from(true);
            };
            if rect.width < 120 || rect.height < 80 {
                return BOOL::from(true);
            }

            let (app_name, elevated) = query_process_name(pid);
            ctx.out.push(WindowTarget {
                hwnd: hwnd.0 as usize as u64,
                pid,
                title,
                app_name,
                x: rect.x,
                y: rect.y,
                width: rect.width,
                height: rect.height,
                elevated,
            });
            BOOL::from(true)
        }

        let mut ctx = EnumCtx {
            self_pid: std::process::id(),
            out: Vec::new(),
        };
        unsafe {
            let _ = EnumWindows(
                Some(enum_proc),
                LPARAM(&mut ctx as *mut EnumCtx as isize),
            );
        }
        ctx.out
    }

    #[link(name = "user32")]
    extern "system" {
        fn PrintWindow(hwnd: *mut c_void, hdc_blt: *mut c_void, n_flags: u32) -> i32;
    }

    pub fn capture_window_surface_rgba(hwnd_val: u64) -> Result<(Vec<u8>, u32, u32), String> {
        if hwnd_val == 0 {
            return Err("Invalid window handle".to_string());
        }
        unsafe {
            let hwnd = HWND(hwnd_val as *mut c_void);
            let mut wr = RECT::default();
            if GetWindowRect(hwnd, &mut wr).is_err() {
                return Err("GetWindowRect failed".to_string());
            }
            let w = wr.right.saturating_sub(wr.left);
            let h = wr.bottom.saturating_sub(wr.top);
            if !(PhysicalRect { x: wr.left, y: wr.top, width: w, height: h }).is_capturable() {
                return Err("Invalid window dimensions".to_string());
            }
            let screen_dc = GetDC(None);
            if screen_dc.is_invalid() {
                return Err("GetDC failed".to_string());
            }
            let _screen_guard = ScreenDcGuard(screen_dc);
            let mem_dc = CreateCompatibleDC(Some(screen_dc));
            if mem_dc.is_invalid() {
                return Err("CreateCompatibleDC failed".to_string());
            }
            let _mem_guard = MemDcGuard(mem_dc);
            let bitmap = CreateCompatibleBitmap(screen_dc, w, h);
            if bitmap.is_invalid() {
                return Err("CreateCompatibleBitmap failed".to_string());
            }
            let _bmp_guard = BitmapGuard(bitmap);
            let old_obj = SelectObject(mem_dc, HGDIOBJ(bitmap.0));
            let ok = PrintWindow(hwnd.0, mem_dc.0, 2) != 0;
            if !ok {
                let _ = SelectObject(mem_dc, old_obj);
                return Err("PrintWindow failed".to_string());
            }
            let mut bmi = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: w,
                    biHeight: -h,
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..zeroed()
                },
                ..zeroed()
            };
            let mut pixels = vec![0u8; (w as usize) * (h as usize) * 4];
            let lines = GetDIBits(
                mem_dc,
                bitmap,
                0,
                h as u32,
                Some(pixels.as_mut_ptr() as *mut c_void),
                &mut bmi,
                DIB_RGB_COLORS,
            );
            let _ = SelectObject(mem_dc, old_obj);
            if lines == 0 {
                return Err("GetDIBits returned 0 scanlines".to_string());
            }
            for px in pixels.chunks_exact_mut(4) {
                px.swap(0, 2);
                px[3] = 255;
            }
            Ok((pixels, w as u32, h as u32))
        }
    }

    pub fn capture_rect_rgba(rect: PhysicalRect) -> Result<(Vec<u8>, u32, u32), String> {
        if !rect.is_capturable() {
            return Err("Invalid capture rectangle dimensions".to_string());
        }
        let w = rect.width;
        let h = rect.height;
        unsafe {
            let screen_dc = GetDC(None);
            if screen_dc.is_invalid() {
                return Err("GetDC failed".to_string());
            }
            let _screen_guard = ScreenDcGuard(screen_dc);
            let mem_dc = CreateCompatibleDC(Some(screen_dc));
            if mem_dc.is_invalid() {
                return Err("CreateCompatibleDC failed".to_string());
            }
            let _mem_guard = MemDcGuard(mem_dc);
            let bitmap = CreateCompatibleBitmap(screen_dc, w, h);
            if bitmap.is_invalid() {
                return Err("CreateCompatibleBitmap failed".to_string());
            }
            let _bmp_guard = BitmapGuard(bitmap);
            let old_obj = SelectObject(mem_dc, HGDIOBJ(bitmap.0));
            let blt_res = BitBlt(
                mem_dc,
                0,
                0,
                w,
                h,
                Some(screen_dc),
                rect.x,
                rect.y,
                SRCCOPY | CAPTUREBLT,
            );
            if let Err(err) = blt_res {
                let _ = SelectObject(mem_dc, old_obj);
                return Err(format!("BitBlt failed: {err}"));
            }
            let mut bmi = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: w,
                    biHeight: -h,
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..zeroed()
                },
                ..zeroed()
            };
            let mut pixels = vec![0u8; (w as usize) * (h as usize) * 4];
            let lines = GetDIBits(
                mem_dc,
                bitmap,
                0,
                h as u32,
                Some(pixels.as_mut_ptr() as *mut c_void),
                &mut bmi,
                DIB_RGB_COLORS,
            );
            let _ = SelectObject(mem_dc, old_obj);
            if lines == 0 {
                return Err("GetDIBits returned 0 scanlines".to_string());
            }
            for px in pixels.chunks_exact_mut(4) {
                px.swap(0, 2);
                px[3] = 255;
            }
            Ok((pixels, w as u32, h as u32))
        }
    }
}

pub fn scale_rgba_nearest_or_crop(
    rgba: &[u8],
    src_w: u32,
    src_h: u32,
    dst_w: u32,
    dst_h: u32,
) -> Vec<u8> {
    if src_w == dst_w && src_h == dst_h && rgba.len() == (dst_w as usize) * (dst_h as usize) * 4 {
        return rgba.to_vec();
    }
    let dw = dst_w.max(2) as usize;
    let dh = dst_h.max(2) as usize;
    let sw = src_w.max(1) as usize;
    let sh = src_h.max(1) as usize;
    let mut out = vec![0u8; dw * dh * 4];
    for dy in 0..dh {
        let sy = (dy * sh) / dh;
        for dx in 0..dw {
            let sx = (dx * sw) / dw;
            let si = (sy * sw + sx) * 4;
            let di = (dy * dw + dx) * 4;
            if si + 3 < rgba.len() {
                out[di..di + 4].copy_from_slice(&rgba[si..si + 4]);
            }
        }
    }
    out
}

#[cfg(target_os = "windows")]
pub fn list_capture_targets() -> CaptureTargetsSnapshot {
    CaptureTargetsSnapshot {
        virtual_screen: win::get_virtual_screen_rect(),
        monitors: win::list_monitors(),
        windows: win::list_windows(),
    }
}

#[cfg(not(target_os = "windows"))]
pub fn list_capture_targets() -> CaptureTargetsSnapshot {
    CaptureTargetsSnapshot {
        virtual_screen: PhysicalRect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
        },
        monitors: Vec::new(),
        windows: Vec::new(),
    }
}

#[cfg(target_os = "windows")]
pub fn get_virtual_screen_rect() -> PhysicalRect {
    win::get_virtual_screen_rect()
}

#[cfg(not(target_os = "windows"))]
pub fn get_virtual_screen_rect() -> PhysicalRect {
    PhysicalRect {
        x: 0,
        y: 0,
        width: 1920,
        height: 1080,
    }
}

#[cfg(target_os = "windows")]
pub fn get_cursor_position() -> Option<(i32, i32)> {
    win::get_cursor_position()
}

#[cfg(not(target_os = "windows"))]
pub fn get_cursor_position() -> Option<(i32, i32)> {
    None
}

#[cfg(target_os = "windows")]
pub fn get_window_rect_live(hwnd: u64) -> Option<PhysicalRect> {
    win::get_window_rect_live(hwnd)
}

#[cfg(not(target_os = "windows"))]
pub fn get_window_rect_live(_hwnd: u64) -> Option<PhysicalRect> {
    None
}

#[cfg(target_os = "windows")]
pub fn set_window_exclude_from_capture(hwnd: isize) -> Result<(), String> {
    win::set_window_exclude_from_capture(hwnd)
}

#[cfg(not(target_os = "windows"))]
pub fn set_window_exclude_from_capture(_hwnd: isize) -> Result<(), String> {
    Ok(())
}

#[cfg(target_os = "windows")]
pub fn capture_window_or_rect_rgba_exact(
    hwnd: Option<u64>,
    rect: PhysicalRect,
    dst_w: u32,
    dst_h: u32,
) -> Result<Vec<u8>, String> {
    let (rgba, sw, sh) = if let Some(h) = hwnd.filter(|v| *v != 0) {
        win::capture_window_surface_rgba(h).or_else(|_| win::capture_rect_rgba(rect))?
    } else {
        win::capture_rect_rgba(rect)?
    };
    if (sw, sh) == (dst_w, dst_h) {
        return Ok(rgba);
    }
    Ok(scale_rgba_nearest_or_crop(&rgba, sw, sh, dst_w, dst_h))
}

#[cfg(not(target_os = "windows"))]
pub fn capture_window_or_rect_rgba_exact(
    _hwnd: Option<u64>,
    _rect: PhysicalRect,
    _dst_w: u32,
    _dst_h: u32,
) -> Result<Vec<u8>, String> {
    Err("Screen capture is only supported on Windows".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(width: i32, height: i32) -> PhysicalRect {
        PhysicalRect { x: -3840, y: -80, width, height }
    }

    #[test]
    fn resolution_preserves_native_grids_and_bounds_allocations() {
        let native = |w, h| CaptureResolution::Native.dimensions(rect(w, h)).unwrap();
        assert_eq!(CaptureResolution::default().dimensions(rect(3840, 2160)).unwrap(), (1920, 1080));
        assert_eq!(native(3840, 2160), (3840, 2160));
        assert_eq!(native(2160, 3840), (2160, 3840));
        assert_eq!(native(5120, 1440), (5120, 1440));
        assert_eq!(native(7680, 4320), (3840, 2160));
        assert_eq!(native(801, 503), (800, 502));
        for (w, h) in [(4096, 2160), (16384, 48), (101, 16384), (5120, 2880), (1, 1)] {
            let (x, y) = native(w, h);
            assert!((2..=8192).contains(&x) && (2..=8192).contains(&y));
            assert_eq!((x | y) % 2, 0);
            assert!(u64::from(x) * u64::from(y) <= MAX_OUTPUT_PIXELS);
        }
        for r in [rect(0, 4), rect(16384, 16384), rect(i32::MAX, 2),
                  PhysicalRect { x: i32::MAX, ..rect(2, 2) }] {
            assert!(CaptureResolution::Native.dimensions(r).is_err());
        }
        assert!(serde_json::from_str::<CaptureResolution>("\"4k\"").is_err());
    }

    #[test]
    fn mixed_dpi_uses_largest_intersection_without_rescaling_input() {
        let display = |x, scale_factor| MonitorInfo {
            id: String::new(), name: String::new(), is_primary: x == 0,
            x, y: -80, width: 3840, height: 2160, scale_factor,
        };
        let monitors = [display(0, 1.0), display(-3840, 1.5)];
        let area = PhysicalRect { x: -600, ..rect(800, 500) };
        assert_eq!(monitor_scale(area, &monitors), 1.5);
        assert_eq!(area.normalize_point(-200, 170), (0.5, 0.5));
        assert_eq!(monitor_scale(area, &[]), 1.0);
    }
}
