use sumemo_protocol::PinLayer;

/// Clamp a sticky window top-left coordinate into a visible monitor work area.
pub fn clamp_rect_to_work_area(
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    work_left: i32,
    work_top: i32,
    work_right: i32,
    work_bottom: i32,
) -> (i32, i32) {
    let max_x = (work_right - width).max(work_left);
    let max_y = (work_bottom - height).max(work_top);
    (x.clamp(work_left, max_x), y.clamp(work_top, max_y))
}

#[cfg(windows)]
mod imp {
    use super::*;
    use std::ffi::c_void;
    use std::thread;
    use windows::core::w;
    use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, POINT, WPARAM};
    use windows::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_COLOR_NONE,
    };
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, RegisterHotKey, UnregisterHotKey, MOD_ALT, MOD_CONTROL, MOD_NOREPEAT,
        MOD_SHIFT, VK_LBUTTON,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        FindWindowW, GetCursorPos, GetMessageW, GetWindowLongPtrW, SendMessageTimeoutW,
        SetLayeredWindowAttributes, SetWindowLongPtrW, SetWindowPos, GWL_EXSTYLE, HWND_BOTTOM,
        HWND_NOTOPMOST, HWND_TOPMOST, LWA_ALPHA, MSG, SMTO_NORMAL, SWP_FRAMECHANGED,
        SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, WM_HOTKEY, WS_EX_APPWINDOW, WS_EX_LAYERED,
        WS_EX_TOOLWINDOW, WS_EX_TRANSPARENT,
    };

    const HOTKEY_NEW_STICKY: i32 = 1001;
    const HOTKEY_TOGGLE_MAIN: i32 = 1002;
    const VK_M: u32 = 0x4D;
    const VK_N: u32 = 0x4E;

    fn hwnd_from_raw(raw: isize) -> HWND {
        HWND(raw as *mut c_void)
    }

    /// Ping Progman so Windows ensures the desktop WorkerW shell layer is initialized.
    /// We keep sticky windows top-level with WS_EX_TOOLWINDOW + HWND_BOTTOM so WebView2
    /// retains full IME/keyboard editing across both Windows 10 and Windows 11 24H2+.
    fn notify_desktop_shell() {
        unsafe {
            if let Ok(progman) = FindWindowW(w!("Progman"), None) {
                let mut _result = 0usize;
                let _ = SendMessageTimeoutW(
                    progman,
                    0x052C,
                    WPARAM(0),
                    LPARAM(0),
                    SMTO_NORMAL,
                    120,
                    Some(&mut _result),
                );
            }
        }
    }

    pub fn apply_pin_layer(hwnd_raw: isize, layer: PinLayer) -> Result<(), String> {
        if hwnd_raw == 0 {
            return Err("Invalid HWND (0)".to_string());
        }
        let hwnd = hwnd_from_raw(hwnd_raw);
        unsafe {
            // Suppress Windows 11 DWM 1px system outer frame so transparent stickies leave zero frame residue
            let border_none: u32 = DWMWA_COLOR_NONE;
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_BORDER_COLOR,
                (&border_none as *const u32).cast::<c_void>(),
                std::mem::size_of::<u32>() as u32,
            );

            let ex_style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            let mut next_ex = ex_style;
            match layer {
                PinLayer::DesktopEmbed => {
                    notify_desktop_shell();
                    next_ex |= WS_EX_TOOLWINDOW.0 as isize;
                    next_ex &= !(WS_EX_APPWINDOW.0 as isize);
                }
                PinLayer::Normal | PinLayer::AlwaysOnTop => {
                    next_ex |= WS_EX_TOOLWINDOW.0 as isize;
                    next_ex &= !(WS_EX_APPWINDOW.0 as isize);
                }
            }
            if next_ex != ex_style {
                SetWindowLongPtrW(hwnd, GWL_EXSTYLE, next_ex);
            }
            let z_order = match layer {
                PinLayer::DesktopEmbed => HWND_BOTTOM,
                PinLayer::Normal => HWND_NOTOPMOST,
                PinLayer::AlwaysOnTop => HWND_TOPMOST,
            };
            SetWindowPos(
                hwnd,
                Some(z_order),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            )
            .map_err(|e| format!("SetWindowPos failed for {layer:?}: {e}"))?;
        }
        Ok(())
    }

    pub fn apply_click_through(hwnd_raw: isize, enabled: bool) -> Result<(), String> {
        if hwnd_raw == 0 {
            return Err("Invalid HWND (0)".to_string());
        }
        let hwnd = hwnd_from_raw(hwnd_raw);
        unsafe {
            // Suppress Windows 11 DWM 1px system outer frame so transparent stickies leave zero frame residue
            let border_none: u32 = DWMWA_COLOR_NONE;
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_BORDER_COLOR,
                (&border_none as *const u32).cast::<c_void>(),
                std::mem::size_of::<u32>() as u32,
            );

            let ex_style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            let next_ex = if enabled {
                ex_style | (WS_EX_LAYERED.0 as isize) | (WS_EX_TRANSPARENT.0 as isize)
            } else {
                ex_style & !(WS_EX_TRANSPARENT.0 as isize)
            };
            if next_ex != ex_style {
                SetWindowLongPtrW(hwnd, GWL_EXSTYLE, next_ex);
                let _ = SetWindowPos(
                    hwnd,
                    None,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_FRAMECHANGED,
                );
            }
        }
        Ok(())
    }

    pub fn apply_window_opacity(hwnd_raw: isize, opacity: f64) -> Result<(), String> {
        if hwnd_raw == 0 {
            return Err("Invalid HWND (0)".to_string());
        }
        let clamped = opacity.clamp(0.25, 1.0);
        let alpha = (clamped * 255.0).round() as u8;
        let hwnd = hwnd_from_raw(hwnd_raw);
        unsafe {
            // Suppress Windows 11 DWM 1px system outer frame so transparent stickies leave zero frame residue
            let border_none: u32 = DWMWA_COLOR_NONE;
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_BORDER_COLOR,
                (&border_none as *const u32).cast::<c_void>(),
                std::mem::size_of::<u32>() as u32,
            );

            let ex_style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            if (ex_style & (WS_EX_LAYERED.0 as isize)) == 0 {
                SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex_style | (WS_EX_LAYERED.0 as isize));
            }
            SetLayeredWindowAttributes(hwnd, COLORREF(0), alpha, LWA_ALPHA)
                .map_err(|e| format!("SetLayeredWindowAttributes failed: {e}"))?;
        }
        Ok(())
    }

    pub fn cursor_screen_pos_and_lbutton() -> Option<(i32, i32, bool)> {
        unsafe {
            let mut pt = POINT::default();
            if GetCursorPos(&mut pt).is_ok() {
                let lbutton_down = (GetAsyncKeyState(VK_LBUTTON.0 as i32) as u16 & 0x8000) != 0;
                Some((pt.x, pt.y, lbutton_down))
            } else {
                None
            }
        }
    }

    pub fn start_global_hotkeys<F1, F2>(on_new_sticky: F1, on_toggle_main: F2)
    where
        F1: Fn() + Send + 'static,
        F2: Fn() + Send + 'static,
    {
        let _ = thread::Builder::new()
            .name("sumemo-hotkeys".to_string())
            .spawn(move || unsafe {
                let reg_new = RegisterHotKey(
                    None,
                    HOTKEY_NEW_STICKY,
                    MOD_ALT | MOD_NOREPEAT,
                    VK_N,
                )
                .is_ok();
                let reg_toggle = RegisterHotKey(
                    None,
                    HOTKEY_TOGGLE_MAIN,
                    MOD_CONTROL | MOD_SHIFT | MOD_NOREPEAT,
                    VK_M,
                )
                .is_ok();
                if !reg_new && !reg_toggle {
                    return;
                }
                let mut msg = MSG::default();
                while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                    if msg.message == WM_HOTKEY {
                        match msg.wParam.0 as i32 {
                            HOTKEY_NEW_STICKY => on_new_sticky(),
                            HOTKEY_TOGGLE_MAIN => on_toggle_main(),
                            _ => {}
                        }
                    }
                }
                if reg_new {
                    let _ = UnregisterHotKey(None, HOTKEY_NEW_STICKY);
                }
                if reg_toggle {
                    let _ = UnregisterHotKey(None, HOTKEY_TOGGLE_MAIN);
                }
            });
    }
}

#[cfg(not(windows))]
mod imp {
    use super::*;

    pub fn apply_pin_layer(_hwnd_raw: isize, _layer: PinLayer) -> Result<(), String> {
        Ok(())
    }

    pub fn apply_click_through(_hwnd_raw: isize, _enabled: bool) -> Result<(), String> {
        Ok(())
    }

    pub fn apply_window_opacity(_hwnd_raw: isize, _opacity: f64) -> Result<(), String> {
        Ok(())
    }

    pub fn cursor_screen_pos_and_lbutton() -> Option<(i32, i32, bool)> {
        None
    }

    pub fn start_global_hotkeys<F1, F2>(_on_new_sticky: F1, _on_toggle_main: F2)
    where
        F1: Fn() + Send + 'static,
        F2: Fn() + Send + 'static,
    {
    }
}

pub use imp::{
    apply_click_through, apply_pin_layer, apply_window_opacity, cursor_screen_pos_and_lbutton,
    start_global_hotkeys,
};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clamps_offscreen_window_back_into_work_area() {
        let (x, y) = clamp_rect_to_work_area(2400, -120, 320, 360, 0, 0, 1920, 1040);
        assert_eq!((x, y), (1600, 0));

        let (x2, y2) = clamp_rect_to_work_area(200, 150, 320, 360, 0, 0, 1920, 1040);
        assert_eq!((x2, y2), (200, 150));
    }
}
