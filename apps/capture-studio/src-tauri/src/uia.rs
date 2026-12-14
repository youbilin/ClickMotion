use crate::capture::PhysicalRect;
use crossbeam_channel::{bounded, Sender};
use cvcap::NormRect;
use std::collections::VecDeque;
use std::sync::OnceLock;
use std::thread;
use std::time::Duration;

const UIA_QUERY_TIMEOUT: Duration = Duration::from_millis(80);

#[derive(Debug, Clone, Default)]
pub struct UiaElementInfo {
    pub control_name: String,
    pub control_type: String,
    pub bounding_rect: Option<PhysicalRect>,
    pub is_password: bool,
}

pub fn normalize_uia_rect(element_rect: PhysicalRect, capture_rect: PhysicalRect) -> Option<NormRect> {
    if !element_rect.is_valid() || !capture_rect.is_valid() {
        return None;
    }
    let cap_left = capture_rect.x;
    let cap_top = capture_rect.y;
    let cap_right = capture_rect.x + capture_rect.width;
    let cap_bottom = capture_rect.y + capture_rect.height;

    let left = element_rect.x.max(cap_left).min(cap_right);
    let top = element_rect.y.max(cap_top).min(cap_bottom);
    let right = (element_rect.x + element_rect.width).max(left).min(cap_right);
    let bottom = (element_rect.y + element_rect.height).max(top).min(cap_bottom);

    let w = (right - left) as f64 / (capture_rect.width as f64);
    let h = (bottom - top) as f64 / (capture_rect.height as f64);
    if w < 0.004 || h < 0.004 || (w > 0.92 && h > 0.92) {
        return None;
    }
    let round5 = |v: f64| (v * 100_000.0).round() / 100_000.0;
    Some(NormRect {
        x: round5(((left - cap_left) as f64 / (capture_rect.width as f64)).clamp(0.0, 1.0)),
        y: round5(((top - cap_top) as f64 / (capture_rect.height as f64)).clamp(0.0, 1.0)),
        w: round5(w.clamp(0.002, 1.0)),
        h: round5(h.clamp(0.002, 1.0)),
    })
}

pub fn is_useful_uia_rect(rect: NormRect, control_type: &str) -> bool {
    let area = rect.w * rect.h;
    if !rect.w.is_finite()
        || !rect.h.is_finite()
        || rect.w < 0.004
        || rect.h < 0.004
        || (rect.w > 0.85 && rect.h > 0.75)
        || area > 0.45
    {
        return false;
    }
    if matches!(
        control_type.trim(),
        "" | "Window" | "Document" | "Pane" | "Group" | "Control"
    ) && (area > 0.28 || rect.w > 0.72 || rect.h > 0.55)
    {
        return false;
    }
    true
}

pub fn normalize_uia_control_rect(
    element_rect: PhysicalRect,
    capture_rect: PhysicalRect,
    control_type: &str,
) -> Option<NormRect> {
    normalize_uia_rect(element_rect, capture_rect).filter(|r| is_useful_uia_rect(*r, control_type))
}

#[inline]
fn rgba_rgb(rgba: &[u8], width: u32, x: i32, y: i32) -> [i32; 3] {
    let i = ((y as usize) * (width as usize) + (x as usize)) * 4;
    [rgba[i] as i32, rgba[i + 1] as i32, rgba[i + 2] as i32]
}

#[inline]
fn color_dist(a: [i32; 3], b: [i32; 3]) -> i32 {
    (a[0] - b[0]).abs() + (a[1] - b[1]).abs() + (a[2] - b[2]).abs()
}

pub fn detect_local_contour_rect(
    rgba: &[u8],
    width: u32,
    height: u32,
    nx: f64,
    ny: f64,
) -> Option<NormRect> {
    if width < 32
        || height < 32
        || !nx.is_finite()
        || !ny.is_finite()
        || rgba.len() < (width as usize).saturating_mul(height as usize).saturating_mul(4)
    {
        return None;
    }
    let w_i = width as i32;
    let h_i = height as i32;
    let cx = ((nx.clamp(0.0, 1.0) * width as f64).round() as i32).clamp(0, w_i - 1);
    let cy = ((ny.clamp(0.0, 1.0) * height as f64).round() as i32).clamp(0, h_i - 1);
    let max_dx = ((width as f64) * 0.22).clamp(48.0, 260.0) as i32;
    let max_dy = ((height as f64) * 0.10).clamp(24.0, 96.0) as i32;
    let x0 = (cx - max_dx).max(0);
    let x1 = (cx + max_dx).min(w_i - 1);
    let y0 = (cy - max_dy).max(0);
    let y1 = (cy + max_dy).min(h_i - 1);
    let grid_w = (x1 - x0 + 1) as usize;
    let grid_h = (y1 - y0 + 1) as usize;
    if grid_w < 8 || grid_h < 8 {
        return None;
    }

    let mut rs = Vec::with_capacity(36);
    let mut gs = Vec::with_capacity(36);
    let mut bs = Vec::with_capacity(36);
    let step_x = ((x1 - x0) / 8).max(1);
    let step_y = ((y1 - y0) / 8).max(1);
    let mut push_bg = |px: i32, py: i32| {
        let rgb = rgba_rgb(rgba, width, px, py);
        rs.push(rgb[0]);
        gs.push(rgb[1]);
        bs.push(rgb[2]);
    };
    let mut sx = x0;
    while sx <= x1 {
        push_bg(sx, y0);
        push_bg(sx, y1);
        sx += step_x;
    }
    let mut sy = y0;
    while sy <= y1 {
        push_bg(x0, sy);
        push_bg(x1, sy);
        sy += step_y;
    }
    if rs.is_empty() {
        return None;
    }
    rs.sort_unstable();
    gs.sort_unstable();
    bs.sort_unstable();
    let mid = rs.len() / 2;
    let bg = [rs[mid], gs[mid], bs[mid]];

    let mut visited = vec![false; grid_w * grid_h];
    let mut queue = VecDeque::with_capacity(256);
    for dy in -3..=3 {
        for dx in -3..=3 {
            let px = cx + dx;
            let py = cy + dy;
            if px < x0 || px > x1 || py < y0 || py > y1 {
                continue;
            }
            if color_dist(rgba_rgb(rgba, width, px, py), bg) >= 36 {
                let idx = ((py - y0) as usize) * grid_w + ((px - x0) as usize);
                if !visited[idx] {
                    visited[idx] = true;
                    queue.push_back((px, py));
                }
            }
        }
    }
    if queue.len() < 4 {
        return None;
    }

    let (mut min_x, mut max_x, mut min_y, mut max_y) = (cx, cx, cy, cy);
    let mut expanded = 0usize;
    while let Some((px, py)) = queue.pop_front() {
        min_x = min_x.min(px);
        max_x = max_x.max(px);
        min_y = min_y.min(py);
        max_y = max_y.max(py);
        expanded += 1;
        if expanded >= 28_000 {
            return None;
        }
        for dy in -2..=2 {
            let npy = py + dy;
            if npy < y0 || npy > y1 {
                continue;
            }
            for dx in -2..=2 {
                if dx == 0 && dy == 0 {
                    continue;
                }
                let npx = px + dx;
                if npx < x0 || npx > x1 {
                    continue;
                }
                let idx = ((npy - y0) as usize) * grid_w + ((npx - x0) as usize);
                if visited[idx] {
                    continue;
                }
                if color_dist(rgba_rgb(rgba, width, npx, npy), bg) >= 30 {
                    visited[idx] = true;
                    queue.push_back((npx, npy));
                }
            }
        }
    }

    let touches_all_edges =
        min_x <= x0 + 1 && max_x >= x1 - 1 && min_y <= y0 + 1 && max_y >= y1 - 1;
    let bw = max_x - min_x + 1;
    let bh = max_y - min_y + 1;
    if touches_all_edges
        || ((bw as f64) > (grid_w as f64) * 0.92 && (bh as f64) > (grid_h as f64) * 0.92)
        || bw < 12
        || bh < 10
    {
        return None;
    }

    let left = (min_x - 3).max(0) as f64;
    let top = (min_y - 3).max(0) as f64;
    let right = (max_x + 4).min(w_i) as f64;
    let bottom = (max_y + 4).min(h_i) as f64;
    let round5 = |v: f64| (v * 100_000.0).round() / 100_000.0;
    let nw = round5(((right - left) / width as f64).clamp(0.0, 1.0));
    let nh = round5(((bottom - top) / height as f64).clamp(0.0, 1.0));
    if nw < 0.008 || nh < 0.01 || nw * nh > 0.25 {
        return None;
    }

    Some(NormRect {
        x: round5((left / width as f64).clamp(0.0, 1.0)),
        y: round5((top / height as f64).clamp(0.0, 1.0)),
        w: nw,
        h: nh,
    })
}

pub fn control_type_name(id: i32) -> &'static str {
    match id {
        50000 => "Button",
        50002 => "CheckBox",
        50003 => "ComboBox",
        50004 => "Edit",
        50005 => "Hyperlink",
        50006 => "Image",
        50007 => "ListItem",
        50008 => "List",
        50009 => "Menu",
        50010 => "MenuBar",
        50011 => "MenuItem",
        50013 => "RadioButton",
        50015 => "Slider",
        50018 => "Tab",
        50019 => "TabItem",
        50020 => "Text",
        50021 => "ToolBar",
        50023 => "Tree",
        50024 => "TreeItem",
        50026 => "Group",
        50030 => "Document",
        50031 => "SplitButton",
        50032 => "Window",
        50033 => "Pane",
        _ => "Control",
    }
}

#[cfg(target_os = "windows")]
mod win_uia {
    use super::*;
    use windows::Win32::Foundation::POINT;
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
        COINIT_APARTMENTTHREADED,
    };
    use windows::Win32::UI::Accessibility::{CUIAutomation, IUIAutomation, IUIAutomationElement};

    struct UiaRequest {
        point: Option<POINT>,
        reply: Sender<Option<UiaElementInfo>>,
    }

    static UIA_TX: OnceLock<Sender<UiaRequest>> = OnceLock::new();

    unsafe fn read_uia_element_info(el: &IUIAutomationElement) -> UiaElementInfo {
        let control_name = el
            .CurrentName()
            .map(|b| b.to_string().trim().chars().take(120).collect::<String>())
            .unwrap_or_default();
        let control_type = el
            .CurrentControlType()
            .map(|ct| control_type_name(ct.0).to_string())
            .unwrap_or_else(|_| "Control".to_string());
        let bounding_rect = el.CurrentBoundingRectangle().ok().and_then(|r| {
            let pr = PhysicalRect {
                x: r.left,
                y: r.top,
                width: r.right - r.left,
                height: r.bottom - r.top,
            };
            pr.is_valid().then_some(pr)
        });
        let is_password = el
            .CurrentIsPassword()
            .map(|b| b.as_bool())
            .unwrap_or(false);

        UiaElementInfo {
            control_name,
            control_type,
            bounding_rect,
            is_password,
        }
    }

    fn spawn_uia_worker() -> Sender<UiaRequest> {
        let (tx, rx) = bounded::<UiaRequest>(16);
        let _ = thread::Builder::new()
            .name("clickcapture-uia-sta".to_string())
            .spawn(move || unsafe {
                let com_ok = CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok();
                let automation: Option<IUIAutomation> =
                    CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).ok();

                while let Ok(req) = rx.recv() {
                    let result = automation.as_ref().and_then(|uia| {
                        let el = match req.point {
                            Some(point) => uia.ElementFromPoint(point).ok()?,
                            None => {
                                let focused = uia.GetFocusedElement().ok()?;
                                // Do not fetch text or names when checking shortcut eligibility.
                                let is_password = focused.CurrentIsPassword().ok()?.as_bool();
                                return Some(UiaElementInfo { is_password, ..Default::default() });
                            }
                        };
                        Some(read_uia_element_info(&el))
                    });
                    let _ = req.reply.send(result);
                }

                drop(automation);
                if com_ok {
                    CoUninitialize();
                }
            });
        tx
    }

    pub fn query_element_at_point(px: i32, py: i32) -> Option<UiaElementInfo> {
        query(Some(POINT { x: px, y: py }))
    }

    pub fn public_keyboard_focus() -> bool {
        query(None).is_some_and(|info| !info.is_password)
    }

    fn query(point: Option<POINT>) -> Option<UiaElementInfo> {
        let tx = UIA_TX.get_or_init(spawn_uia_worker);
        let (reply_tx, reply_rx) = bounded(1);
        tx.try_send(UiaRequest {
            point,
            reply: reply_tx,
        })
        .ok()?;
        reply_rx.recv_timeout(UIA_QUERY_TIMEOUT).ok().flatten()
    }
}

#[cfg(target_os = "windows")]
pub fn query_element_at_point(px: i32, py: i32) -> Option<UiaElementInfo> {
    win_uia::query_element_at_point(px, py)
}

#[cfg(not(target_os = "windows"))]
pub fn query_element_at_point(_px: i32, _py: i32) -> Option<UiaElementInfo> {
    None
}

#[cfg(target_os = "windows")]
pub use win_uia::public_keyboard_focus;

#[cfg(not(target_os = "windows"))]
pub fn public_keyboard_focus() -> bool { false }
