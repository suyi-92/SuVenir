mod commands;
mod deployment;
mod jobs;
mod preferences;
mod state;
mod status;
mod window;

use state::AppState;
use tauri::Manager;

pub fn run() {
    tauri::Builder::default()
        .manage(AppState::default())
        .setup(|app| {
            if let Some(main) = app.get_webview_window("main") {
                window::fit(&main)?;
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::read_config,
            commands::list_adapters,
            commands::list_profiles,
            commands::read_link,
            commands::scan_signals,
            commands::probe_target,
            commands::read_status,
            commands::read_diagnostics,
            commands::validate_apply,
            commands::apply_settings,
            commands::remove_service,
            commands::read_ui_preferences,
            commands::save_ui_preferences,
            commands::cancel_job,
        ])
        .on_window_event(|window, event| {
            if window.label() == "main"
                && matches!(
                    event,
                    tauri::WindowEvent::CloseRequested { .. } | tauri::WindowEvent::Destroyed
                )
            {
                window.state::<AppState>().close();
            }
        })
        .on_page_load(|webview, payload| {
            if webview.label() != "main" {
                return;
            }
            if payload.event() == tauri::webview::PageLoadEvent::Started {
                webview.state::<AppState>().reload();
            } else {
                window::show_when_ready(webview.clone());
            }
        })
        .run(tauri::generate_context!())
        .expect("SuWifi 启动失败");
}
