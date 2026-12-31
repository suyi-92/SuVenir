mod commands;
mod deployment;
mod instance;
mod jobs;
mod preferences;
mod state;
mod status;
mod tray;
mod window;
mod wlan_watch;

use self::commands as ipc;
use state::AppState;
use tauri::Manager;

pub fn run() {
    let Some(wake) =
        instance::claim(r"Local\SuWifi.ManagerWindow").expect("无法创建 SuWifi 窗口事件")
    else {
        return;
    };
    tauri::Builder::default()
        .manage(AppState::default())
        .setup(move |app| {
            if let Some(main) = app.get_webview_window("main") {
                window::setup(&main)?;
                tray::setup(&main);
                wlan_watch::start(app.handle().clone());
                instance::listen(wake, main);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::read_config,
            commands::list_adapters,
            commands::list_profiles,
            commands::read_link,
            commands::connect_profile,
            commands::add_wifi_profile,
            commands::forget_wifi_profile,
            commands::scan_signals,
            commands::probe_target,
            commands::read_status,
            commands::read_diagnostics,
            commands::validate_apply,
            commands::apply_settings,
            commands::remove_service,
            commands::read_ui_preferences,
            commands::save_ui_preferences,
            commands::sync_window_frame,
            commands::sync_tray_state,
            commands::hide_to_tray,
            commands::close_window,
            commands::read_lifecycle_state,
            commands::cancel_job,
        ])
        .on_window_event(|window, event| {
            use tauri::WindowEvent::*;
            if window.label() != "main" {
                return;
            }
            match event {
                CloseRequested { api, .. } => {
                    let state = window.state::<AppState>();
                    if !window::is_close_handler_ready() {
                        match state.try_begin_close() {
                            Ok(gate) => gate.commit(),
                            Err(_) => api.prevent_close(),
                        }
                    } else {
                        api.prevent_close();
                        if let Some(main) = window.get_webview_window("main") {
                            let op_id = window::next_ui_op_id();
                            if main
                                .eval(format!("window.__SUWIFI_FALLBACK_CLOSE__?.({op_id})"))
                                .is_err()
                            {
                                let (synced, action, protect_close) = tray::close_policy(&main);
                                match window::decide_eval_failure_close(
                                    state.is_deploying(),
                                    synced,
                                    action,
                                    protect_close,
                                ) {
                                    window::EvalFailureCloseDecision::HideToTray => {
                                        let _ = tray::hide(&main);
                                    }
                                    window::EvalFailureCloseDecision::PreserveWindow => {}
                                }
                            }
                        }
                    }
                }
                Destroyed => {
                    wlan_watch::stop();
                    tray::destroy();
                    let state = window.state::<AppState>();
                    state.close();
                    let _ = state
                        .ui
                        .flush_shutdown(std::time::Duration::from_millis(150), preferences::save);
                }
                Focused(true) => {
                    if let Some(main) = window.get_webview_window("main") {
                        window::reapply_caption(&main);
                    }
                }
                ScaleFactorChanged { scale_factor, .. } => {
                    if let Some(icon) = window::caption_icon(*scale_factor) {
                        let _ = window.set_icon(icon);
                    }
                    window::recheck(window, true);
                }
                Moved(_) => window::recheck(window, false),
                Resized(_) => window::recheck(window, window::pending_restore()),
                _ => {}
            }
        })
        .on_page_load(|webview, payload| {
            if webview.label() != "main" {
                return;
            }
            match payload.event() {
                tauri::webview::PageLoadEvent::Started => {
                    window::reset_close_handler_ready();
                    tray::reset_sync(webview);
                    webview.state::<AppState>().reload();
                }
                tauri::webview::PageLoadEvent::Finished => {
                    if webview.state::<AppState>().is_deploying() {
                        ipc::sync_native_deploying(webview.app_handle());
                    }
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("SuWifi 启动失败");
}
