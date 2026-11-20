use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::time::Duration;
use tauri::{Manager, WebviewWindow, WebviewWindowBuilder};

const CLOSE_URL: &str = "about:blank#suterm-close";
const LOADING_HTML: &str = r#"<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>SuTerm · 正在启动</title>
<style>
html,body{height:100%;margin:0;background:#14171c;color:#d5dbe6;font-family:'Segoe UI','Microsoft YaHei',sans-serif}
body{display:grid;place-items:center}main{max-width:420px;padding:32px;text-align:center}
h1{font-size:22px;font-weight:600}p{font-size:14px;line-height:1.8;color:#a0adbf}
button{margin-top:16px;padding:8px 20px;border:1px solid #424a58;border-radius:6px;background:#252b34;color:#d5dbe6;cursor:pointer}
button:focus-visible{outline:2px solid #91b4fa;outline-offset:3px}
</style></head><body><main data-suterm-startup>
<h1>正在启动 SuTerm</h1><p>正在初始化本地工作台，请稍候。</p>
<button type="button" onclick="location.href='about:blank#suterm-close'">关闭</button>
</main></body></html>"#;

fn loading_script(target: &tauri::Url) -> String {
    // Url has percent-encoded control characters. Debug quoting provides the
    // double-quoted JavaScript literal escaping for this canonical URL.
    format!(
        "document.open();document.write({LOADING_HTML:?});document.close();\
         (()=>{{let navigated=false;const go=()=>{{if(navigated)return;navigated=true;location.replace({:?});}};\
         requestAnimationFrame(()=>requestAnimationFrame(go));setTimeout(go,100);}})();",
        target.as_str(),
    )
}

pub fn create_main_window(app: &tauri::AppHandle) -> tauri::Result<WebviewWindow> {
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == "main")
        .expect("SuTerm requires its main window configuration");
    let intercepted = Arc::new(AtomicBool::new(false));
    let blank_started = Arc::new(AtomicBool::new(false));
    let pending_target = Arc::new(Mutex::new(None));
    let navigation_handle = app.clone();
    let navigation_intercepted = intercepted.clone();
    let navigation_blank = blank_started.clone();
    let navigation_target = pending_target.clone();

    WebviewWindowBuilder::from_config(app, config)?
        // WebView2 shares this setting with the native child windows in SuTerm's profile.
        .general_autofill_enabled(false)
        .on_navigation(move |url| {
            if url.as_str() == CLOSE_URL {
                let handle = navigation_handle.clone();
                std::thread::spawn(move || handle.exit(0));
                return false;
            }
            if let Some(lifecycle) = navigation_handle.try_state::<crate::lifecycle::Lifecycle>() {
                if !lifecycle.navigation(&navigation_handle) { return false; }
            }
            if url.as_str() == "about:blank" && navigation_intercepted.load(Ordering::Acquire) {
                navigation_blank.store(true, Ordering::Release);
            }
            if matches!(url.scheme(), "http" | "https")
                && !navigation_intercepted.swap(true, Ordering::AcqRel)
            {
                *navigation_target.lock().unwrap() = Some(url.clone());
                let handle = navigation_handle.clone();
                std::thread::spawn(move || {
                    // The navigation callback can precede manager registration.
                    // The window may also have been closed during startup.
                    for _ in 0..200 {
                        if let Some(window) = handle.get_webview_window("main") {
                            let _ = window.navigate(tauri::Url::parse("about:blank").unwrap());
                            return;
                        }
                        std::thread::sleep(Duration::from_millis(10));
                    }
                });
                return false;
            }
            true
        })
        .on_page_load(move |window, payload| {
            if payload.url().as_str() == "about:blank"
                && matches!(payload.event(), tauri::webview::PageLoadEvent::Finished)
                && blank_started.swap(false, Ordering::AcqRel)
            {
                if let Some(target) = pending_target.lock().unwrap().take() {
                    if window.eval(loading_script(&target)).is_err() {
                        let _ = window.navigate(target);
                    }
                }
            }
        })
        .build()
}

/// Keep the system caption and its controls while matching the webview palette.
#[tauri::command]
pub fn workbench_caption(window: tauri::WebviewWindow, theme: Option<tauri::Theme>, background: Option<u32>, foreground: Option<u32>) -> Result<(), String> {
    if window.label() != "main" && !crate::native_windows::child_command_allowed(window.label(), "workbench_caption") {
        return Err("此窗口没有标题栏配置权限。".into());
    }
    // Apply the native theme and caption colors in one UI-thread invocation.
    // None also clears any explicit preference so WebView2 can follow Windows.
    window.set_theme(theme).map_err(|error| error.to_string())?;
    #[cfg(windows)]
    {
        #[link(name = "dwmapi")]
        extern "system" {
            fn DwmSetWindowAttribute(hwnd: isize, attribute: u32, value: *const u32, size: u32) -> i32;
        }
        let hwnd = window.hwnd().map_err(|error| error.to_string())?;
        // The integrated frame has no native title text. The system palette keeps
        // DWM's caption glyphs legible in the extended frame, including when inactive.
        let foreground = if window.label() == "main" && crate::workbench_titlebar::is_installed(hwnd) {
            None
        } else {
            foreground
        };
        const CAPTION_COLOR: u32 = 35;
        const TEXT_COLOR: u32 = 36;
        for (attribute, rgb) in [(CAPTION_COLOR, background), (TEXT_COLOR, foreground)] {
            // Windows COLORREF is 0x00BBGGRR. The default restores system contrast colors.
            let value = rgb.map_or(u32::MAX, |color| color.swap_bytes() >> 8);
            let result = unsafe { DwmSetWindowAttribute(hwnd.0 as isize, attribute, &value, 4) };
            // Earlier Windows builds support the native light/dark theme only.
            if result < 0 && result != 0x80070057u32 as i32 {
                return Err(format!("设置标题栏颜色失败 ({result:#x})"));
            }
        }
    }
    #[cfg(not(windows))]
    let _ = (background, foreground);
    Ok(())
}

#[tauri::command]
pub fn workbench_titlebar_bounds(window: tauri::WebviewWindow) -> Option<[i32; 3]> {
    #[cfg(windows)]
    if window.label() == "main" {
        return crate::workbench_titlebar::caption_bounds(&window);
    }
    let _ = window;
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn startup_script_quotes_the_original_url_without_template_interpolation() {
        let target = tauri::Url::parse("http://tauri.localhost/?value='`$()\\&next=%22").unwrap();
        let script = loading_script(&target);
        assert!(script.contains(&format!("location.replace({:?})", target.as_str())));
        assert!(script.contains("requestAnimationFrame(()=>requestAnimationFrame(go))"));
        assert!(script.contains("setTimeout(go,100)"));
        assert!(script.contains("data-suterm-startup"));
    }
}
