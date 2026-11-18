/// Non-Windows webviews use their platform Clipboard API.
#[tauri::command]
pub async fn terminal_read_clipboard(
    window: tauri::WebviewWindow,
) -> Result<Option<String>, String> {
    if window.label() != "main" {
        return Err("只有主窗口可以读取终端剪贴板。".into());
    }
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(win32::read_text)
            .await
            .map_err(|e| format!("读取系统剪贴板失败：{e}"))?
            .map(Some)
    }
    #[cfg(not(windows))]
    Ok(None)
}

#[cfg(windows)]
mod win32 {
    use std::{ffi::c_void, io, ptr, slice, thread, time::Duration};

    const CF_UNICODETEXT: u32 = 13;

    #[link(name = "user32")]
    extern "system" {
        fn OpenClipboard(owner: *mut c_void) -> i32;
        fn CloseClipboard() -> i32;
        fn IsClipboardFormatAvailable(format: u32) -> i32;
        fn GetClipboardData(format: u32) -> *mut c_void;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GlobalSize(memory: *mut c_void) -> usize;
        fn GlobalLock(memory: *mut c_void) -> *const u16;
        fn GlobalUnlock(memory: *mut c_void) -> i32;
    }

    struct Clipboard;
    impl Clipboard {
        fn open() -> Result<Self, String> {
            // Clipboard ownership is shared with other processes. A copy that just
            // finished in the WebView or a clipboard manager can hold it briefly.
            for attempt in 0..10 {
                if unsafe { OpenClipboard(ptr::null_mut()) } != 0 {
                    return Ok(Self);
                }
                let error = io::Error::last_os_error();
                if error.raw_os_error() != Some(5) || attempt == 9 {
                    return Err(format!("无法打开系统剪贴板，请重试：{error}"));
                }
                thread::sleep(Duration::from_millis(12));
            }
            unreachable!()
        }
    }
    impl Drop for Clipboard {
        fn drop(&mut self) {
            unsafe {
                CloseClipboard();
            }
        }
    }

    struct LockedText(*mut c_void);
    impl Drop for LockedText {
        fn drop(&mut self) {
            unsafe {
                GlobalUnlock(self.0);
            }
        }
    }

    pub fn read_text() -> Result<String, String> {
        let _clipboard = Clipboard::open()?;
        unsafe {
            if IsClipboardFormatAvailable(CF_UNICODETEXT) == 0 {
                return Ok(String::new());
            }
            let handle = GetClipboardData(CF_UNICODETEXT);
            if handle.is_null() {
                return Err(format!(
                    "无法读取剪贴板文本：{}",
                    io::Error::last_os_error()
                ));
            }
            let bytes = GlobalSize(handle);
            if bytes < 2 || bytes > isize::MAX as usize {
                return Err("剪贴板文本缓冲区大小无效。".into());
            }
            let text = GlobalLock(handle);
            if text.is_null() {
                return Err(format!(
                    "无法锁定剪贴板文本：{}",
                    io::Error::last_os_error()
                ));
            }
            let _locked = LockedText(handle);
            // The allocation may be rounded up. Only read through the first UTF-16
            // terminator and copy the text before unlocking and closing the clipboard.
            let len = (0..bytes / 2)
                .find(|&i| *text.add(i) == 0)
                .ok_or_else(|| "剪贴板文本缺少结束符。".to_owned())?;
            Ok(String::from_utf16_lossy(slice::from_raw_parts(text, len)))
        }
    }
}
