use serde::Deserialize;
use std::net::IpAddr;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::State;

#[derive(Default)]
pub(crate) struct VncViewer(Mutex<Option<PathBuf>>);

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum DesktopProtocol {
    Rdp,
    Vnc,
}

fn endpoint(host: &str, port: u16, protocol: DesktopProtocol) -> Result<String, String> {
    let host = host.trim();
    let unbracketed = host.strip_prefix('[').and_then(|text| text.strip_suffix(']')).unwrap_or(host);
    let address = match unbracketed.parse::<IpAddr>() {
        Ok(IpAddr::V6(address)) => format!("[{address}]"),
        Ok(IpAddr::V4(address)) => address.to_string(),
        Err(_) if host.len() <= 253 && host.trim_end_matches('.').split('.').all(|label| {
            !label.is_empty() && label.len() <= 63
                && !label.starts_with('-') && !label.ends_with('-')
                && label.bytes().all(|character| character.is_ascii_alphanumeric() || character == b'-')
        }) => host.to_owned(),
        Err(_) => return Err("请输入有效的主机名、IPv4 或 IPv6 地址。".into()),
    };
    if port == 0 {
        return Err("端口必须在 1 到 65535 之间。".into());
    }
    Ok(match protocol {
        DesktopProtocol::Rdp => format!("{address}:{port}"),
        DesktopProtocol::Vnc => format!("{address}::{port}"),
    })
}

fn main_only(window: &tauri::WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Err("请从 SuTerm 工作台打开远程桌面。".into());
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn pick_vnc_viewer(window: tauri::WebviewWindow, viewer: State<'_, VncViewer>) -> Result<Option<String>, String> {
    main_only(&window)?;
    let chosen = tauri::async_runtime::spawn_blocking(|| -> Result<Option<PathBuf>, String> {
        let chosen = rfd::FileDialog::new().set_title("选择 TightVNC 或 TigerVNC 客户端").add_filter("VNC 客户端", &["exe"]).pick_file();
        chosen.map(|path| {
            let name = path.file_name().and_then(|name| name.to_str()).unwrap_or("");
            if !name.eq_ignore_ascii_case("vncviewer.exe") && !name.eq_ignore_ascii_case("tvnviewer.exe") {
                return Err("请选择 TightVNC 或 TigerVNC 的 vncviewer.exe 或 tvnviewer.exe。".into());
            }
            local_viewer(path)
        }).transpose()
    }).await.map_err(|_| "无法选择 VNC 查看器。".to_owned())??;
    let Some(path) = chosen else { return Ok(None); };
    let label = path.display().to_string();
    *viewer.0.lock().map_err(|_| "无法保存本次选择。")? = Some(path);
    Ok(Some(label))
}

#[cfg(windows)]
fn local_viewer(path: PathBuf) -> Result<PathBuf, String> {
    use std::path::{Component, Prefix};
    let resolved = path.canonicalize().map_err(|error| format!("无法读取本机查看器：{error}"))?;
    if !matches!(resolved.components().next(), Some(Component::Prefix(prefix))
        if matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_))) || !resolved.is_file() {
        return Err("请选择安装在本地磁盘上的 VNC 查看器。".into());
    }
    Ok(resolved)
}

#[cfg(not(windows))]
fn local_viewer(_path: PathBuf) -> Result<PathBuf, String> { Err("请使用 Windows 桌面版。".into()) }

#[cfg(windows)]
fn windows_rdp_client() -> Result<PathBuf, String> {
    #[link(name = "kernel32")]
    extern "system" {
        fn GetSystemDirectoryW(buffer: *mut u16, size: u32) -> u32;
    }

    let mut buffer = vec![0u16; 32768];
    let written = unsafe { GetSystemDirectoryW(buffer.as_mut_ptr(), buffer.len() as u32) } as usize;
    if written == 0 || written >= buffer.len() {
        return Err("无法找到 Windows 系统目录。".into());
    }
    use std::os::windows::ffi::OsStringExt;
    Ok(PathBuf::from(std::ffi::OsString::from_wide(&buffer[..written])).join("mstsc.exe"))
}

#[tauri::command]
pub(crate) fn launch_remote_desktop(
    window: tauri::WebviewWindow,
    protocol: DesktopProtocol,
    host: String,
    port: u16,
    viewer: State<'_, VncViewer>,
) -> Result<(), String> {
    main_only(&window)?;
    let target = endpoint(&host, port, protocol)?;
    #[cfg(windows)]
    {
        use std::process::Command;
        let mut command = match protocol {
            DesktopProtocol::Rdp => {
                let mut command = Command::new(windows_rdp_client()?);
                command.arg(format!("/v:{target}")).arg("/prompt");
                command
            }
            DesktopProtocol::Vnc => {
                let executable = viewer.0.lock().map_err(|_| "无法读取本次选择。")?
                    .clone().filter(|path| path.is_absolute() && path.is_file())
                    .ok_or("请重新选择本机安装的 VNC 查看器。")?;
                let mut command = Command::new(executable);
                command.arg(target);
                command
            }
        };
        command.spawn().map_err(|error| format!("无法启动本机的远程桌面客户端：{error}"))?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = (target, viewer);
        Err("请使用 Windows 桌面版。".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn desktop_addresses_preserve_ip_and_port_without_command_syntax() {
        assert_eq!(endpoint("192.0.2.10", 3389, DesktopProtocol::Rdp).unwrap(), "192.0.2.10:3389");
        assert_eq!(endpoint("2001:db8::2", 5900, DesktopProtocol::Vnc).unwrap(), "[2001:db8::2]::5900");
        assert_eq!(endpoint("server.example", 3390, DesktopProtocol::Rdp).unwrap(), "server.example:3390");
        for rejected in ["", "test /admin", "a/../../other", "ssh://host", "-listen", "host:8080", "[not-ip]", "a\ntest", "a;b"] {
            assert!(endpoint(rejected, 3389, DesktopProtocol::Rdp).is_err(), "{rejected}");
        }
        assert!(endpoint("localhost", 0, DesktopProtocol::Vnc).is_err());
    }
}
