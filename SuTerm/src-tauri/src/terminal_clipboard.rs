const MAX_CLIPBOARD_BYTES: usize = 2 * 1024 * 1024;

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

#[tauri::command]
pub async fn terminal_write_clipboard(
    window: tauri::WebviewWindow,
    text: String,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("只有主窗口可以写入终端剪贴板。".into());
    }
    if text.len() > MAX_CLIPBOARD_BYTES {
        return Err("剪贴板文本超过 2MiB 上限。".into());
    }
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(move || win32::write_text(&text))
            .await
            .map_err(|e| format!("写入系统剪贴板失败：{e}"))?
    }
    #[cfg(not(windows))]
    {
        let _ = text;
        Err("当前平台请使用浏览器剪贴板接口。".into())
    }
}

fn encode_clipboard_utf16(text: &str) -> Result<Vec<u16>, String> {
    if text.len() > MAX_CLIPBOARD_BYTES {
        return Err("剪贴板文本超过 2MiB 上限。".into());
    }
    let mut utf16: Vec<u16> = text.encode_utf16().filter(|&unit| unit != 0).collect();
    utf16.push(0);
    Ok(utf16)
}

#[cfg(windows)]
mod win32 {
    use super::encode_clipboard_utf16;
    use std::{ffi::c_void, io, mem, ptr, slice, thread, time::Duration};

    const CF_UNICODETEXT: u32 = 13;
    const GMEM_MOVEABLE: u32 = 0x0002;

    #[link(name = "user32")]
    extern "system" {
        fn OpenClipboard(owner: *mut c_void) -> i32;
        fn CloseClipboard() -> i32;
        fn EmptyClipboard() -> i32;
        fn IsClipboardFormatAvailable(format: u32) -> i32;
        fn GetClipboardData(format: u32) -> *mut c_void;
        fn SetClipboardData(format: u32, memory: *mut c_void) -> *mut c_void;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GlobalAlloc(flags: u32, bytes: usize) -> *mut c_void;
        fn GlobalFree(memory: *mut c_void) -> *mut c_void;
        fn GlobalSize(memory: *mut c_void) -> usize;
        fn GlobalLock(memory: *mut c_void) -> *mut u16;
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

    pub fn write_text(text: &str) -> Result<(), String> {
        let utf16 = encode_clipboard_utf16(text)?;
        let byte_len = utf16
            .len()
            .checked_mul(mem::size_of::<u16>())
            .ok_or_else(|| "剪贴板文本缓冲区大小溢出。".to_owned())?;
        let _clipboard = Clipboard::open()?;
        unsafe {
            if EmptyClipboard() == 0 {
                return Err(format!(
                    "无法清空系统剪贴板：{}",
                    io::Error::last_os_error()
                ));
            }
            let handle = GlobalAlloc(GMEM_MOVEABLE, byte_len);
            if handle.is_null() {
                return Err(format!(
                    "无法分配剪贴板内存：{}",
                    io::Error::last_os_error()
                ));
            }
            let dst = GlobalLock(handle);
            if dst.is_null() {
                let error = io::Error::last_os_error();
                let _ = GlobalFree(handle);
                return Err(format!("无法锁定剪贴板写入缓冲区：{error}"));
            }
            ptr::copy_nonoverlapping(utf16.as_ptr(), dst, utf16.len());
            let _ = GlobalUnlock(handle);
            if SetClipboardData(CF_UNICODETEXT, handle).is_null() {
                let error = io::Error::last_os_error();
                let _ = GlobalFree(handle);
                return Err(format!("无法写入系统剪贴板：{error}"));
            }
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{encode_clipboard_utf16, MAX_CLIPBOARD_BYTES};

    #[test]
    fn clipboard_utf16_encoding_handles_unicode_vless_nul_and_size_limit() {
        let empty = encode_clipboard_utf16("").expect("empty string should encode");
        assert_eq!(empty, vec![0]);

        let vless = "vless://4f6c8e12-3a9b-4d7e-8c1f-2b5a9e0d3f71@198.51.100.42:443?encryption=none&flow=xtls-rprx-vision&security=reality&sni=www.microsoft.com#SuRelay-%E9%A6%99%E6%B8%AF";
        let vless_utf16 = encode_clipboard_utf16(vless).expect("vless link should encode");
        assert_eq!(vless_utf16.last(), Some(&0));
        assert_eq!(
            String::from_utf16_lossy(&vless_utf16[..vless_utf16.len() - 1]),
            vless
        );

        let unicode_with_nul = "SuTerm 剪贴板 🚀\0第二段中文";
        let unicode_utf16 =
            encode_clipboard_utf16(unicode_with_nul).expect("unicode with NUL should encode");
        assert_eq!(unicode_utf16.last(), Some(&0));
        assert!(!unicode_utf16[..unicode_utf16.len() - 1].contains(&0));
        assert_eq!(
            String::from_utf16_lossy(&unicode_utf16[..unicode_utf16.len() - 1]),
            "SuTerm 剪贴板 🚀第二段中文"
        );

        let oversized = "x".repeat(MAX_CLIPBOARD_BYTES + 1);
        let err = encode_clipboard_utf16(&oversized).expect_err("oversized payload must fail");
        assert!(err.contains("2MiB"));
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "mutates live OS clipboard; run explicitly when needed"]
    fn win32_clipboard_roundtrips_utf8_chinese_and_vless_links() {
        use super::win32::{read_text, write_text};
        use std::sync::Mutex;

        static CLIPBOARD_LOCK: Mutex<()> = Mutex::new(());
        struct RestoreClipboard(Option<String>);
        impl Drop for RestoreClipboard {
            fn drop(&mut self) {
                if let Some(ref saved) = self.0 {
                    let _ = write_text(saved);
                }
            }
        }

        let _guard = CLIPBOARD_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _restore = RestoreClipboard(read_text().ok());

        let samples = [
            "",
            "vless://4f6c8e12-3a9b-4d7e-8c1f-2b5a9e0d3f71@198.51.100.42:443?encryption=none&flow=xtls-rprx-vision&security=reality&sni=www.microsoft.com&fp=chrome&pbk=AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-AbCdE&sid=6ba85179e30d4fc2&type=tcp#SuRelay-%E9%A6%99%E6%B8%AF%E8%8A%82%E7%82%B9-01",
            "SuTerm 终端剪贴板同步测试 🚀\r\n第二行 UTF-8 内容",
        ];
        for sample in samples {
            write_text(sample).expect("write_text should succeed");
            let actual = read_text().expect("read_text should succeed");
            assert_eq!(actual, sample);
        }
    }
}
