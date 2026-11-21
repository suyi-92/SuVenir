use tauri::{Url, WebviewWindow};

fn parse_terminal_link(text: &str) -> Result<Url, String> {
    let invalid = || "终端链接必须是有效的 HTTP 或 HTTPS 网址。".to_owned();
    let (scheme, address) = text.split_once("://").ok_or_else(invalid)?;
    if !(scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https"))
        || address.starts_with(['/', '?', '#'])
        || text
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || c == '\\')
    {
        return Err(invalid());
    }
    let parsed = Url::parse(text).map_err(|_| invalid())?;
    if !parsed.has_host() {
        return Err(invalid());
    }
    Ok(parsed)
}

#[tauri::command]
pub(crate) fn open_terminal_link(window: WebviewWindow, url: String) -> Result<(), String> {
    if window.label() != "main" {
        return Err("请从 SuTerm 工作台打开终端链接。".into());
    }
    let url = parse_terminal_link(&url)?;
    #[cfg(windows)]
    {
        use windows::core::{w, HSTRING, PCWSTR};
        use windows::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};

        let address = HSTRING::from(url.as_str());
        let null = PCWSTR::null();
        let result = unsafe {
            ShellExecuteW(
                window.hwnd().ok(),
                w!("open"),
                &address,
                null,
                null,
                SW_SHOWNORMAL,
            )
        };
        if result.0 as isize <= 32 {
            return Err("无法使用 Windows 默认浏览器打开终端链接。".into());
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = url;
        Err("请使用 Windows 桌面版。".into())
    }
}

#[cfg(test)]
mod tests {
    use super::parse_terminal_link;

    #[test]
    fn accepts_http_and_https_with_host_port_and_query() {
        for url in [
            "http://127.0.0.1:8765/report?run=42&view=full#summary",
            "https://[2001:db8::1]/report",
        ] {
            assert_eq!(parse_terminal_link(url).unwrap().as_str(), url);
        }
    }

    #[test]
    fn rejects_non_web_schemes_and_malformed_addresses() {
        for url in [
            "file:///C:/Windows/notepad.exe",
            "javascript:alert(1)",
            "custom://example.test",
            "//example.test",
            "https:example.test",
            "https:///example.test",
            "https://?query",
            "https://example.test\\report",
            "https://example.test/\nreport",
            "https://example.test/\0report",
        ] {
            assert!(parse_terminal_link(url).is_err(), "{url:?}");
        }
    }
}
