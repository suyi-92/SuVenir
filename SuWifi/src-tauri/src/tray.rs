use crate::{preferences::CloseAction, window};
use serde::{Deserialize, Serialize};
use std::{
    cell::RefCell,
    ptr::{null, null_mut},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
};
use suwifi_core::{error::CoreError, setup::Result};
use tauri::{Emitter, Manager, WebviewWindow};
use windows_sys::{
    core::w,
    Win32::{
        Foundation::{HWND, LPARAM, LRESULT, POINT, WPARAM},
        UI::{
            Shell::{
                DefSubclassProc, SetWindowSubclass, Shell_NotifyIconW, NIF_ICON, NIF_MESSAGE,
                NIF_TIP, NIM_ADD, NIM_DELETE, NIM_MODIFY, NOTIFYICONDATAW,
            },
            WindowsAndMessaging::*,
        },
    },
};

const CALLBACK: u32 = WM_APP + 1;
const SHOW: usize = 1;
const TRAY: usize = 2;
const EXIT: usize = 3;
const QUIT: usize = 4;

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TrayState {
    service_summary: String,
    link_summary: String,
    close_action: CloseAction,
    #[serde(default)]
    protect_close: bool,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
struct CloseActionEvent {
    action: CloseAction,
    op_id: u64,
}

struct Tray {
    hwnd: isize,
    recreated: u32,
    synced: AtomicBool,
    state: Mutex<TrayState>,
}

thread_local! {
    static MAIN: RefCell<Option<WebviewWindow>> = const { RefCell::new(None) };
}

fn tooltip(state: &TrayState) -> [u16; 128] {
    let text = format!(
        "SuWifi\n守护服务：{}\n当前无线：{}",
        state.service_summary, state.link_summary
    );
    let mut tip = [0; 128];
    let mut end = 0;
    for ch in text.chars() {
        if end + ch.len_utf16() >= tip.len() {
            break;
        }
        end += ch.encode_utf16(&mut tip[end..]).len();
    }
    tip
}

fn icon() -> Option<HICON> {
    let size = unsafe { GetSystemMetrics(SM_CXSMICON) };
    let icons =
        ico::IconDir::read(std::io::Cursor::new(include_bytes!("../icons/icon.ico"))).ok()?;
    let image = icons
        .entries()
        .iter()
        .min_by_key(|entry| entry.width().abs_diff(size as u32))?
        .data();
    let handle = unsafe {
        CreateIconFromResourceEx(
            image.as_ptr(),
            image.len() as u32,
            1,
            0x30000,
            size,
            size,
            LR_DEFAULTCOLOR,
        )
    };
    (!handle.is_null()).then_some(handle)
}

impl Tray {
    fn data(&self) -> NOTIFYICONDATAW {
        NOTIFYICONDATAW {
            cbSize: size_of::<NOTIFYICONDATAW>() as u32,
            hWnd: self.hwnd as HWND,
            uID: 1,
            ..Default::default()
        }
    }

    fn publish(&self, refresh_icon: bool) -> Result<()> {
        let mut data = self.data();
        data.uFlags = NIF_MESSAGE | NIF_TIP;
        data.uCallbackMessage = CALLBACK;
        data.szTip = tooltip(&self.state.lock().unwrap());
        if !refresh_icon && unsafe { Shell_NotifyIconW(NIM_MODIFY, &data) } != 0 {
            return Ok(());
        }
        let icon = icon().ok_or_else(unavailable)?;
        data.uFlags |= NIF_ICON;
        data.hIcon = icon;
        let ok = unsafe {
            let ok =
                Shell_NotifyIconW(NIM_MODIFY, &data) != 0 || Shell_NotifyIconW(NIM_ADD, &data) != 0;
            DestroyIcon(icon);
            ok
        };
        if ok {
            Ok(())
        } else {
            Err(unavailable())
        }
    }
}

fn unavailable() -> CoreError {
    CoreError::new("tray", "系统托盘暂不可用，请在主题菜单中选择直接退出。")
}

fn menu(hwnd: HWND, state: &TrayState) -> usize {
    let mut point = POINT::default();
    if unsafe { GetCursorPos(&mut point) } == 0 {
        return 0;
    }
    let menu = unsafe { CreatePopupMenu() };
    if menu.is_null() {
        return 0;
    }
    let item = |flags, id, text: &str| {
        let label: Vec<_> = text.replace('&', "&&").encode_utf16().chain([0]).collect();
        unsafe {
            AppendMenuW(menu, flags, id, label.as_ptr());
        }
    };
    item(
        MF_GRAYED,
        0,
        &format!("守护服务：{}", state.service_summary),
    );
    item(MF_GRAYED, 0, &format!("当前无线：{}", state.link_summary));
    item(MF_SEPARATOR, 0, "");
    item(MF_STRING, SHOW, "显示主窗口");
    item(MF_SEPARATOR, 0, "");
    let checked = |action| {
        if state.close_action == action {
            MF_CHECKED
        } else {
            MF_UNCHECKED
        }
    };
    item(checked(CloseAction::Tray), TRAY, "点 × 最小化到托盘");
    item(checked(CloseAction::Exit), EXIT, "点 × 直接退出");
    item(MF_SEPARATOR, 0, "");
    item(MF_STRING, QUIT, "彻底退出界面");
    unsafe {
        SetMenuDefaultItem(menu, SHOW as u32, 0);
        SetForegroundWindow(hwnd);
        let selected = TrackPopupMenu(
            menu,
            TPM_RETURNCMD | TPM_RIGHTBUTTON,
            point.x,
            point.y,
            0,
            hwnd,
            null(),
        );
        PostMessageW(hwnd, WM_NULL, 0, 0);
        DestroyMenu(menu);
        selected as usize
    }
}

unsafe extern "system" fn messages(
    hwnd: HWND,
    msg: u32,
    w: WPARAM,
    l: LPARAM,
    _: usize,
    _: usize,
) -> LRESULT {
    let main = MAIN.with(|main| main.borrow().clone());
    if let Some(main) = main {
        let tray = main.state::<Tray>();
        if msg == CALLBACK {
            match l as u32 {
                WM_LBUTTONUP | WM_LBUTTONDBLCLK => window::restore(&main),
                WM_RBUTTONUP => {
                    // TrackPopupMenu pumps messages, including IPC from the main window.
                    let snapshot = tray.state.lock().unwrap().clone();
                    match menu(hwnd, &snapshot) {
                        SHOW => window::restore(&main),
                        id @ (TRAY | EXIT) => {
                            let action = if id == TRAY {
                                CloseAction::Tray
                            } else {
                                CloseAction::Exit
                            };
                            tray.state.lock().unwrap().close_action = action;
                            let op_id = window::next_ui_op_id();
                            let emitted = main
                                .emit("suwifi://close-action", CloseActionEvent { action, op_id })
                                .is_ok();
                            let action_lit = match action {
                                CloseAction::Tray => "tray",
                                CloseAction::Exit => "exit",
                            };
                            if emitted {
                                let _ = main.eval(format!(
                                    "window.__SUWIFI_FALLBACK_CLOSE_ACTION__?.('{action_lit}', {op_id})"
                                ));
                            } else {
                                let _ = main.eval(format!(
                                    "typeof window.__SUWIFI_FALLBACK_CLOSE_ACTION__ === 'function' ? window.__SUWIFI_FALLBACK_CLOSE_ACTION__('{action_lit}', {op_id}) : window.dispatchEvent(new CustomEvent('suwifi://native-close-action-fallback', {{ detail: {{ action: '{action_lit}', opId: {op_id} }} }}))"
                                ));
                            }
                        }
                        QUIT => {
                            if !window::is_close_handler_ready() {
                                if let Ok(gate) =
                                    main.state::<crate::state::AppState>().try_begin_close()
                                {
                                    if main.destroy().is_ok() {
                                        gate.commit();
                                    }
                                }
                            } else {
                                let op_id = window::next_ui_op_id();
                                let emitted = main.emit("suwifi://exit", op_id).is_ok();
                                let evaled = if emitted {
                                    main.eval(format!("window.__SUWIFI_FALLBACK_EXIT__?.({op_id})"))
                                        .is_ok()
                                } else {
                                    main.eval(format!(
                                        "typeof window.__SUWIFI_FALLBACK_EXIT__ === 'function' ? window.__SUWIFI_FALLBACK_EXIT__({op_id}) : window.dispatchEvent(new CustomEvent('suwifi://native-exit-fallback', {{ detail: {op_id} }}))"
                                    ))
                                    .is_ok()
                                };
                                if !emitted && !evaled {
                                    // F-02: without fresh frontend confirmation, never destructively destroy
                                    // a mounted document; restore the window so drafts remain visible and safe.
                                    window::restore(&main);
                                }
                            }
                        }
                        _ => {}
                    }
                }
                _ => {}
            }
            return 0;
        }
        if (tray.recreated != 0 && msg == tray.recreated)
            || matches!(msg, WM_DPICHANGED | WM_SETTINGCHANGE)
        {
            let _ = tray.publish(true);
        }
    }
    DefSubclassProc(hwnd, msg, w, l)
}

pub fn setup(main: &WebviewWindow) {
    // TaskbarCreated is broadcast only to top-level windows.
    let hwnd = unsafe {
        CreateWindowExW(
            WS_EX_TOOLWINDOW,
            w!("STATIC"),
            null(),
            WS_POPUP,
            0,
            0,
            0,
            0,
            null_mut(),
            null_mut(),
            null_mut(),
            null(),
        )
    };
    if hwnd.is_null() {
        return;
    }
    if unsafe { SetWindowSubclass(hwnd, Some(messages), 1, 0) } == 0 {
        unsafe {
            DestroyWindow(hwnd);
        }
        return;
    }
    main.manage(Tray {
        hwnd: hwnd as isize,
        recreated: unsafe { RegisterWindowMessageW(w!("TaskbarCreated")) },
        synced: AtomicBool::new(false),
        state: Mutex::new(TrayState {
            service_summary: "正在读取".into(),
            link_summary: "正在读取".into(),
            close_action: CloseAction::Tray,
            protect_close: false,
        }),
    });
    MAIN.with(|slot| slot.replace(Some(main.clone())));
    let _ = main.state::<Tray>().publish(true);
}

pub fn reset_sync(main: &tauri::Webview) {
    if let Some(tray) = main.try_state::<Tray>() {
        tray.synced.store(false, Ordering::Release);
    }
}

pub fn close_policy(main: &WebviewWindow) -> (bool, Option<CloseAction>, bool) {
    let Some(tray) = main.try_state::<Tray>() else {
        return (false, None, false);
    };
    let synced = tray.synced.load(Ordering::Acquire);
    let snap = tray.state.lock().unwrap();
    (synced, Some(snap.close_action), snap.protect_close)
}

pub fn sync(main: &WebviewWindow, state: TrayState) -> Result<()> {
    let tray = main.try_state::<Tray>().ok_or_else(unavailable)?;
    *tray.state.lock().unwrap() = state;
    tray.synced.store(true, Ordering::Release);
    tray.publish(false)
}

pub fn hide(main: &WebviewWindow) -> Result<()> {
    main.try_state::<Tray>()
        .ok_or_else(unavailable)?
        .publish(false)?;
    main.hide()
        .map_err(|e| CoreError::new("window", e.to_string()))
}

pub fn destroy() {
    if let Some(main) = MAIN.with(|slot| slot.take()) {
        let tray = main.state::<Tray>();
        unsafe {
            Shell_NotifyIconW(NIM_DELETE, &tray.data());
            DestroyWindow(tray.hwnd as HWND);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tooltip_terminates_on_a_complete_utf16_character() {
        let mut state = TrayState {
            service_summary: "运行中".into(),
            link_summary: "无线".into(),
            close_action: CloseAction::Tray,
            protect_close: false,
        };
        let text = |s: &TrayState| {
            let tip = tooltip(s);
            String::from_utf16(&tip[..tip.iter().position(|c| *c == 0).unwrap()]).unwrap()
        };
        assert_eq!(text(&state), "SuWifi\n守护服务：运行中\n当前无线：无线");
        state.link_summary = "📡".repeat(100);
        assert!((126..=127).contains(&text(&state).encode_utf16().count()));
        assert!(text(&state).ends_with('📡'));
    }
}
