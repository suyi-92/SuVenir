use std::mem::size_of;
use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings9;
use windows::Win32::{
    Foundation::{E_INVALIDARG, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM},
    Graphics::{
        Dwm::{
            DwmDefWindowProc, DwmExtendFrameIntoClientArea, DwmGetWindowAttribute,
            DWMWA_CAPTION_BUTTON_BOUNDS, DWMWA_VISIBLE_FRAME_BORDER_THICKNESS,
        },
        Gdi::{
            ClientToScreen, CreatePolygonRgn, DeleteObject, FillRect, GetMonitorInfoW,
            GetStockObject, MonitorFromRect, ScreenToClient, SetWindowRgn, BLACK_BRUSH, HBRUSH,
            HDC, MONITORINFO, MONITOR_DEFAULTTONEAREST, WINDING,
        },
    },
    UI::{
        Controls::MARGINS,
        HiDpi::{GetDpiForWindow, GetSystemMetricsForDpi},
        Shell::{DefSubclassProc, GetWindowSubclass, RemoveWindowSubclass, SetWindowSubclass},
        WindowsAndMessaging::{
            GetClientRect, GetParent, GetWindowRect, IsIconic, IsWindowVisible, IsZoomed,
            SetWindowPos, HTCLIENT, HTTOP, NCCALCSIZE_PARAMS, SM_CXFRAME, SM_CXPADDEDBORDER,
            SM_CXSIZE, SM_CYCAPTION, SM_CYFRAME, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE,
            SWP_NOSIZE, SWP_NOZORDER, WM_ACTIVATE, WM_DPICHANGED, WM_DWMCOMPOSITIONCHANGED,
            WM_ERASEBKGND, WM_NCCALCSIZE, WM_NCDESTROY, WM_NCHITTEST, WM_SIZE,
        },
    },
};
use windows_core::{Interface, BOOL};

const SUBCLASS_ID: usize = 0x5355_5442;
const TOP_RESIZE_DIPS: u32 = 2;

fn caption_height(hwnd: HWND) -> i32 {
    unsafe { GetSystemMetricsForDpi(SM_CYCAPTION, GetDpiForWindow(hwnd)) }
}

fn top_resize_band(hwnd: HWND) -> i32 {
    unsafe {
        if IsZoomed(hwnd).as_bool() {
            return 0;
        }
        (GetDpiForWindow(hwnd) * TOP_RESIZE_DIPS).div_ceil(96) as i32
    }
}

fn extend(hwnd: HWND) -> windows::core::Result<()> {
    let dpi = unsafe { GetDpiForWindow(hwnd) };
    let top = unsafe {
        GetSystemMetricsForDpi(SM_CYFRAME, dpi) + GetSystemMetricsForDpi(SM_CXPADDEDBORDER, dpi)
    };
    let margins = MARGINS {
        cyTopHeight: caption_height(hwnd) + top,
        ..Default::default()
    };
    unsafe { DwmExtendFrameIntoClientArea(hwnd, &margins) }
}

fn monitor_work_area(rect: &RECT) -> Option<RECT> {
    unsafe {
        let monitor = MonitorFromRect(rect, MONITOR_DEFAULTTONEAREST);
        let mut info = MONITORINFO {
            cbSize: size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        GetMonitorInfoW(monitor, &mut info)
            .as_bool()
            .then_some(info.rcWork)
    }
}

fn inset_client(hwnd: HWND, rect: &mut RECT) {
    unsafe {
        if IsZoomed(hwnd).as_bool() {
            if let Some(work) = monitor_work_area(rect) {
                rect.left = work.left;
                rect.right = work.right;
                rect.bottom = work.bottom;
                return;
            }
        }
        let dpi = GetDpiForWindow(hwnd);
        let padding = GetSystemMetricsForDpi(SM_CXPADDEDBORDER, dpi);
        let horizontal = GetSystemMetricsForDpi(SM_CXFRAME, dpi) + padding;
        let vertical = GetSystemMetricsForDpi(SM_CYFRAME, dpi) + padding;
        rect.left += horizontal;
        rect.right -= horizontal;
        rect.bottom -= vertical;
    }
}

unsafe extern "system" fn window_proc(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    _: usize,
    client_child: usize,
) -> LRESULT {
    unsafe {
        if message == WM_NCDESTROY {
            let _ = RemoveWindowSubclass(hwnd, Some(window_proc), SUBCLASS_ID);
            return DefSubclassProc(hwnd, message, wparam, lparam);
        }
        if message == WM_NCCALCSIZE && wparam.0 != 0 {
            // Let DWM lay out its caption controls over our client area. Calling the default
            // handler first or insetting the top edge disables native caption hit testing.
            let client = &mut (*(lparam.0 as *mut NCCALCSIZE_PARAMS)).rgrc[0];
            inset_client(hwnd, client);
            return LRESULT(0);
        }
        let mut result = LRESULT::default();
        if DwmDefWindowProc(hwnd, message, wparam, lparam, &mut result).as_bool() {
            return result;
        }
        if message == WM_NCHITTEST {
            let get_coord = |shift| (lparam.0 >> shift) as i16 as i32;
            let mut point = POINT {
                x: get_coord(0),
                y: get_coord(16),
            };
            let mut client = RECT::default();
            if ScreenToClient(hwnd, &mut point).as_bool()
                && GetClientRect(hwnd, &mut client).is_ok()
                && (client.left..client.right).contains(&point.x)
                && (client.top..client.bottom).contains(&point.y)
            {
                let hit = if point.y < top_resize_band(hwnd) {
                    HTTOP
                } else {
                    HTCLIENT
                };
                return LRESULT(hit as isize);
            }
        }

        let result = DefSubclassProc(hwnd, message, wparam, lparam);
        if message == WM_ERASEBKGND {
            clear_caption_backing(hwnd, HDC(wparam.0 as *mut _));
        }
        if matches!(
            message,
            WM_ACTIVATE | WM_DPICHANGED | WM_DWMCOMPOSITIONCHANGED
        ) {
            let _ = extend(hwnd);
        }
        if matches!(message, WM_SIZE | WM_ACTIVATE | WM_DPICHANGED) {
            let _ = clip_caption(hwnd, HWND(client_child as *mut _));
        }
        result
    }
}

fn clear_caption_backing(hwnd: HWND, dc: HDC) {
    let mut client = RECT::default();
    if unsafe { GetClientRect(hwnd, &mut client) }.is_err() {
        return;
    }
    let [height, reserve] = caption_size(hwnd);
    let top = top_resize_band(hwnd);
    let left = (client.right - reserve).max(0);
    let height = height.min(client.bottom);
    // DWM adds the GDI backing to its extended-frame colors. Clear the regions exposed
    // by the webview so DWM can paint the configured palette and the native buttons.
    let brush = HBRUSH(unsafe { GetStockObject(BLACK_BRUSH) }.0);
    let clear = |left, top, right, bottom| {
        if left < right && top < bottom {
            let rect = RECT {
                left,
                top,
                right,
                bottom,
            };
            unsafe {
                FillRect(dc, &rect, brush);
            }
        }
    };
    clear(0, 0, client.right, top);
    clear(left, top, client.right, height);
}

pub fn install(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    let parent = window.hwnd()?.0 as usize;
    window.with_webview(move |view| unsafe {
        let controller = view.controller();
        let configure = || -> Result<(), String> {
            let supports_drag = (|| -> windows_core::Result<bool> {
                let settings: ICoreWebView2Settings9 =
                    controller.CoreWebView2()?.Settings()?.cast()?;
                let mut enabled = BOOL::default();
                settings.IsNonClientRegionSupportEnabled(&mut enabled)?;
                Ok(enabled.as_bool())
            })()
            .unwrap_or(false);
            // A fixed older WebView2 runtime may lack CSS non-client regions.
            if !supports_drag {
                return Ok(());
            }
            let mut child = HWND::default();
            controller
                .ParentWindow(&mut child)
                .map_err(|error| error.to_string())?;
            install_frame(HWND(parent as *mut _), child)
        };
        if let Err(error) = configure() {
            eprintln!("无法扩展工作台标题栏：{error}");
        }
    })
}

fn install_frame(hwnd: HWND, child: HWND) -> Result<(), String> {
    if unsafe { GetParent(child) }.ok() != Some(hwnd) {
        return Err("找不到主窗口的 WebView 子窗口".into());
    }
    extend(hwnd).map_err(|error| error.to_string())?;
    unsafe {
        if !SetWindowSubclass(hwnd, Some(window_proc), SUBCLASS_ID, child.0 as usize).as_bool() {
            let _ = DwmExtendFrameIntoClientArea(hwnd, &MARGINS::default());
            return Err("无法注册系统窗口框架回调".into());
        }
        if let Err(error) = refresh_frame(hwnd).and_then(|_| clip_caption(hwnd, child)) {
            let _ = RemoveWindowSubclass(hwnd, Some(window_proc), SUBCLASS_ID);
            let _ = SetWindowRgn(child, None, true);
            let _ = DwmExtendFrameIntoClientArea(hwnd, &MARGINS::default());
            let _ = refresh_frame(hwnd);
            return Err(error.to_string());
        }
    }
    Ok(())
}

fn refresh_frame(hwnd: HWND) -> windows::core::Result<()> {
    unsafe {
        SetWindowPos(
            hwnd,
            None,
            0,
            0,
            0,
            0,
            SWP_FRAMECHANGED | SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER,
        )
    }
}

pub fn is_installed(hwnd: HWND) -> bool {
    unsafe { GetWindowSubclass(hwnd, Some(window_proc), SUBCLASS_ID, None).as_bool() }
}

pub fn refresh(window: &tauri::WebviewWindow) {
    let Ok(parent) = window.hwnd() else { return };
    if !is_installed(parent) {
        return;
    }
    let parent_raw = parent.0 as usize;
    let _ = window.with_webview(move |view| unsafe {
        let hwnd = HWND(parent_raw as *mut _);
        let mut child = HWND::default();
        if view.controller().ParentWindow(&mut child).is_ok() {
            let _ = extend(hwnd);
            let _ = refresh_frame(hwnd);
            let _ = clip_caption(hwnd, child);
        }
    });
}

pub fn caption_bounds(window: &tauri::WebviewWindow) -> Option<[i32; 3]> {
    let hwnd = window.hwnd().ok()?;
    if !is_installed(hwnd) {
        return None;
    }
    unsafe {
        let [height, reserve] = caption_size(hwnd);
        let top = if IsZoomed(hwnd).as_bool() {
            let mut outer = RECT::default();
            GetWindowRect(hwnd, &mut outer)
                .ok()
                .and_then(|_| monitor_work_area(&outer))
                .map_or(0, |work| (work.top - outer.top).max(0))
        } else {
            let mut border = 0u32;
            DwmGetWindowAttribute(
                hwnd,
                DWMWA_VISIBLE_FRAME_BORDER_THICKNESS,
                (&raw mut border).cast(),
                size_of::<u32>() as u32,
            )
            .map_or(0, |_| border as i32)
        };
        Some([height.saturating_sub(top), reserve, top])
    }
}

fn caption_size(hwnd: HWND) -> [i32; 2] {
    let mut bounds = RECT::default();
    let mut outer = RECT::default();
    let mut client = RECT::default();
    let mut origin = POINT::default();
    unsafe {
        if IsWindowVisible(hwnd).as_bool()
            && !IsIconic(hwnd).as_bool()
            && DwmGetWindowAttribute(
                hwnd,
                DWMWA_CAPTION_BUTTON_BOUNDS,
                (&raw mut bounds).cast(),
                size_of::<RECT>() as u32,
            )
            .is_ok()
            && bounds.left < bounds.right
            && GetWindowRect(hwnd, &mut outer).is_ok()
            && GetClientRect(hwnd, &mut client).is_ok()
            && ClientToScreen(hwnd, &mut origin).as_bool()
        {
            return [
                bounds.bottom - (origin.y - outer.top),
                origin.x - outer.left + client.right - bounds.left,
            ];
        }
        [
            caption_height(hwnd),
            3 * GetSystemMetricsForDpi(SM_CXSIZE, GetDpiForWindow(hwnd)),
        ]
    }
}

fn clip_caption(hwnd: HWND, child: HWND) -> windows::core::Result<()> {
    let mut client = RECT::default();
    unsafe {
        if IsIconic(hwnd).as_bool() {
            return Ok(());
        }
        GetClientRect(hwnd, &mut client)?;
    }
    let [height, reserve] = caption_size(hwnd);
    let top = top_resize_band(hwnd);
    let left = client.right - reserve;
    if left <= 0 || reserve <= 0 || height <= top || height >= client.bottom {
        return Err(windows_core::Error::new(
            E_INVALIDARG,
            "系统标题栏区域尺寸无效",
        ));
    }
    // Keep the real caption buttons and the thin top resize edge outside the webview's input region.
    let points = [
        POINT { x: 0, y: top },
        POINT { x: left, y: top },
        POINT { x: left, y: height },
        POINT {
            x: client.right,
            y: height,
        },
        POINT {
            x: client.right,
            y: client.bottom,
        },
        POINT {
            x: 0,
            y: client.bottom,
        },
    ];
    unsafe {
        let region = CreatePolygonRgn(&points, WINDING);
        if region.is_invalid() {
            return Err(windows::core::Error::from_thread());
        }
        if SetWindowRgn(child, Some(region), true) == 0 {
            let _ = DeleteObject(region.into());
            return Err(windows::core::Error::from_thread());
        }
    }
    Ok(())
}
