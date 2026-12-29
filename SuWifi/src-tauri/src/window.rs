use suwifi_core::{error::CoreError, setup::Result};
use tauri::{PhysicalPosition, PhysicalSize, Webview, WebviewWindow};

pub fn authorize(label: &str) -> Result<()> {
    if label == "main" {
        Ok(())
    } else {
        Err(CoreError::new("forbidden", "仅主窗口可以执行此操作。"))
    }
}

fn dimensions(work: u32, frame: u32, scale: f64, initial: f64, minimum: f64) -> (u32, u32) {
    let available = work.saturating_sub(frame).max(1);
    let clamp = |logical: f64| ((logical * scale).round() as u32).clamp(1, available);
    (clamp(initial), clamp(minimum))
}
pub fn fit(window: &WebviewWindow) -> tauri::Result<()> {
    let Some(monitor) = window.current_monitor()?.or(window.primary_monitor()?) else {
        return Ok(());
    };
    let area = monitor.work_area();
    let scale = monitor.scale_factor();
    let outer = window.outer_size()?;
    let inner = window.inner_size()?;
    let frame_x = outer.width.saturating_sub(inner.width);
    let frame_y = outer.height.saturating_sub(inner.height);
    let (width, min_width) = dimensions(area.size.width, frame_x, scale, 1680., 920.);
    let (height, min_height) = dimensions(area.size.height, frame_y, scale, 1120., 640.);
    window.set_min_size(Some(PhysicalSize::new(min_width, min_height)))?;
    window.set_size(PhysicalSize::new(width, height))?;
    window.set_position(PhysicalPosition::new(
        area.position.x + (area.size.width.saturating_sub(width + frame_x) / 2) as i32,
        area.position.y + (area.size.height.saturating_sub(height + frame_y) / 2) as i32,
    ))
}

pub fn show_when_ready(webview: Webview) {
    tauri::async_runtime::spawn(async move {
        // Module loading can finish before the asynchronous theme read and React mount.
        for _ in 0..80 {
            let (tx, mut rx) = tokio::sync::mpsc::channel(1);
            if webview
                .eval_with_callback(
                    "!!document.getElementById('root')?.firstElementChild",
                    move |s| {
                        let _ = tx.try_send(s);
                    },
                )
                .is_err()
            {
                break;
            }
            let pause = std::time::Duration::from_millis(50);
            if matches!(tokio::time::timeout(pause,rx.recv()).await,Ok(Some(v)) if v=="true") {
                break;
            }
            tokio::time::sleep(pause).await;
        }
        let _ = webview.window().show();
    });
}

#[cfg(test)]
#[path = "../../tests/native/desktop_window.rs"]
mod tests;
