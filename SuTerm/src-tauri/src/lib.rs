mod port_forward;
mod ssh;
mod startup;
mod config_webdav;
mod ai_assistant;
mod ai_assistant_history;
mod ai_assistant_knowledge;
mod ai_assistant_memory;
mod sftp_protocol;
mod sftp_files;
mod sftp_drop;
mod sftp_local;
mod sftp_journal;
mod sftp_recovery_read;
mod sftp_resume;
mod sftp_tree_resume;
mod tool_jobs;
mod native_sftp_window;
mod native_windows;
mod lifecycle;
mod session_recovery;
mod monitor_history;
mod ssh_shared;
#[cfg(windows)]
mod ssh_local_proxy;
mod terminal_transfer;
mod terminal_recording;
mod terminal_actions;
mod terminal_clipboard;
mod terminal_links;
mod remote_desktop;
#[cfg(windows)]
mod terminal_ime;
#[cfg(windows)]
mod context_menu;
#[cfg(windows)]
mod workbench_titlebar;
pub use tool_jobs::askpass_mode as tool_askpass_mode;
#[cfg(windows)]
pub use ssh_local_proxy::helper_mode as ssh_local_proxy_mode;

use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::time::Duration;
use tauri::Manager;

fn finish_shutdown() -> ! {
    #[cfg(windows)]
    unsafe {
        #[link(name = "kernel32")]
        extern "system" {
            fn GetCurrentProcess() -> *mut std::ffi::c_void;
            fn TerminateProcess(process: *mut std::ffi::c_void, exit_code: u32) -> i32;
        }
        // A stuck WebView2 DLL detach can also block ExitProcess. This fallback
        // only targets this process after its SSH cleanup completed.
        TerminateProcess(GetCurrentProcess(), 0);
    }
    std::process::exit(0);
}

fn begin_shutdown(app: &tauri::AppHandle, started: &AtomicBool, complete: &Arc<AtomicBool>) {
    if started.swap(true, Ordering::AcqRel) {
        return;
    }
    native_windows::shutdown(app);
    app.state::<ai_assistant::Requests>().cancel_all();
    app.state::<ai_assistant::mcp::McpManager>().shutdown();
    let sessions = app.state::<ssh::SshSessions>().inner().clone();
    let tools = app.state::<tool_jobs::ToolJobs>().inner().clone();
    let handle = app.clone();
    let complete = complete.clone();
    std::thread::spawn(move || {
        // Pending native launches must be reaped before the process can exit.
        sessions.shutdown();
        tools.shutdown();
        handle.state::<terminal_transfer::TerminalTransfers>().shutdown();
        handle.state::<terminal_recording::TerminalRecordings>().shutdown();
        handle.state::<terminal_actions::TerminalActions>().shutdown();
        while !handle.state::<terminal_actions::TerminalActions>().is_idle() { std::thread::sleep(Duration::from_millis(20)); }
        while !sessions.shutdown_and_wait(Duration::from_secs(1)) {}
        while !tools.shutdown_and_wait(Duration::from_secs(1)) {}
        complete.store(true, Ordering::Release);
        std::thread::spawn(|| {
            std::thread::sleep(Duration::from_secs(3));
            finish_shutdown();
        });
        handle.exit(0);
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .manage(ssh::SshSessions::default())
        .manage(ai_assistant::Requests::default())
        .manage(ai_assistant::mcp::McpManager::default())
        .manage(ai_assistant_history::AssistantHistory::default())
        .manage(ai_assistant_knowledge::AssistantKnowledge::default())
        .manage(ai_assistant_memory::AssistantMemory::default())
        .manage(tool_jobs::ToolJobs::default())
        .manage(sftp_drop::Drops::default())
        .manage(sftp_files::workspace::LocalWorkspace::default())
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::DragDrop(event) = event { sftp_drop::event(window, event); }
        })
        .manage(native_sftp_window::Broker::default())
        .manage(native_windows::Broker::default())
        .manage(lifecycle::Lifecycle::default())
        .manage(monitor_history::MonitorHistory::default())
        .manage(terminal_transfer::TerminalTransfers::default())
        .manage(terminal_recording::TerminalRecordings::default())
        .manage(terminal_actions::TerminalActions::default())
        .manage(remote_desktop::VncViewer::default())
        .on_page_load(|webview, payload| {
            if webview.label() == "main"
                && matches!(payload.event(), tauri::webview::PageLoadEvent::Started)
            {
                webview.state::<lifecycle::Lifecycle>().reset();
                webview.state::<ai_assistant::Requests>().cancel_all();
                webview.state::<ai_assistant::mcp::McpManager>().shutdown();
                webview.state::<sftp_drop::Drops>().reset();
                webview.state::<sftp_files::workspace::LocalWorkspace>().reset();
                native_sftp_window::reset_owner(webview.app_handle());
                native_windows::reset_owner(webview.app_handle());
                webview.state::<ssh::SshSessions>().reset_page();
                webview.state::<tool_jobs::ToolJobs>().reset_page();
                webview.state::<terminal_transfer::TerminalTransfers>().shutdown();
                webview.state::<terminal_recording::TerminalRecordings>().shutdown();
                webview.state::<terminal_actions::TerminalActions>().reset_page();
            } else if matches!(payload.event(), tauri::webview::PageLoadEvent::Started) {
                native_windows::child_reloading(webview.app_handle(), webview.label());
            }
        })
        .setup(|app| {
            #[cfg(windows)]
            ssh_shared::register_app(app.handle().clone());
            let _ = ai_assistant::initialize_profiles(app.handle(), &app.state::<ai_assistant::Requests>());
            let ai_history_path = std::env::var_os("SUTERM_AI_HISTORY_PATH").map(std::path::PathBuf::from)
                .map(Ok).unwrap_or_else(|| app.path().app_data_dir().map(|p| p.join("ai-assistant-history-v1.sqlite3")).map_err(|e| e.to_string()));
            app.state::<ai_assistant_history::AssistantHistory>().configure(ai_history_path);
            let ai_knowledge_path = std::env::var_os("SUTERM_AI_KNOWLEDGE_PATH").map(std::path::PathBuf::from)
                .map(Ok).unwrap_or_else(|| app.path().app_data_dir().map(|p| p.join("ai-assistant-knowledge-v1.sqlite3")).map_err(|e| e.to_string()));
            app.state::<ai_assistant_knowledge::AssistantKnowledge>().configure(ai_knowledge_path);
            let ai_memory_path = std::env::var_os("SUTERM_AI_MEMORY_PATH").map(std::path::PathBuf::from)
                .map(Ok).unwrap_or_else(|| app.path().app_data_dir().map(|p| p.join("ai-assistant-memory-v1.json")).map_err(|e| e.to_string()));
            app.state::<ai_assistant_memory::AssistantMemory>().configure(ai_memory_path);
            let root = std::env::var_os("SUTERM_SFTP_JOURNAL_DIR").map(std::path::PathBuf::from)
                .map(Ok).unwrap_or_else(|| app.path().app_data_dir().map(|p|p.join("sftp-history-v1")).map_err(|e|e.to_string()));
            app.state::<tool_jobs::ToolJobs>().configure_journal(root.and_then(sftp_journal::Store::open));
            let monitor_path = std::env::var_os("SUTERM_MONITOR_HISTORY_PATH").map(std::path::PathBuf::from)
                .map(Ok).unwrap_or_else(|| app.path().app_data_dir().map(|p| p.join("monitor-history-v1.sqlite3")).map_err(|e| e.to_string()));
            app.state::<monitor_history::MonitorHistory>().configure(monitor_path);
            let recording_path = std::env::var_os("SUTERM_RECORDING_PATH").map(std::path::PathBuf::from)
                .map(Ok).unwrap_or_else(|| app.path().app_data_dir().map(|p|p.join("terminal-recordings-v1.sqlite3")).map_err(|e|e.to_string()));
            app.state::<terminal_recording::TerminalRecordings>().configure(recording_path);
            let _main = startup::create_main_window(app.handle())?;
            #[cfg(windows)]
            context_menu::install(&_main);
            #[cfg(windows)]
            if let Err(error) = workbench_titlebar::install(&_main) {
                eprintln!("无法扩展工作台标题栏：{error}");
            }
            #[cfg(windows)]
            if let Err(error) = terminal_ime::install(&_main) {
                eprintln!("无法读取终端输入法窗口状态：{error}");
            }
            Ok(())
        })
        .invoke_handler(|invoke: tauri::ipc::Invoke<tauri::Wry>| {
            if invoke.message.webview_ref().label() != "main"
                && !(invoke.message.webview_ref().label() == "sftp" && native_sftp_window::child_command_allowed(invoke.message.command()))
                && !native_windows::child_command_allowed(invoke.message.webview_ref().label(), invoke.message.command())
            {
                invoke.resolver.reject("此窗口不能直接访问主窗口运行时。");
                return true;
            }
            let handler: fn(tauri::ipc::Invoke<tauri::Wry>) -> bool = tauri::generate_handler![
            startup::workbench_caption,
            startup::workbench_titlebar_bounds,
            config_webdav::config_webdav_fetch,
            config_webdav::config_webdav_publish,
            ai_assistant::assistant_profiles_get,
            ai_assistant::assistant_profile_save,
            ai_assistant::assistant_profile_delete,
            ai_assistant::assistant_profile_set_default,
            ai_assistant::assistant_profile_activate,
            ai_assistant::assistant_profile_models,
            ai_assistant::assistant_profile_test,
            ai_assistant::assistant_chat_stream,
            ai_assistant::assistant_chat_cancel,
            ai_assistant::mcp::assistant_mcp_servers_get,
            ai_assistant::mcp::assistant_mcp_server_save,
            ai_assistant::mcp::assistant_mcp_server_delete,
            ai_assistant::mcp::assistant_mcp_server_probe,
            ai_assistant::mcp::assistant_mcp_call_tool,
            ai_assistant::mcp::assistant_mcp_cancel_call,
            ai_assistant_history::assistant_history_status,
            ai_assistant_history::assistant_history_settings_update,
            ai_assistant_history::assistant_history_list,
            ai_assistant_history::assistant_history_get,
            ai_assistant_history::assistant_history_record_turn,
            ai_assistant_history::assistant_history_rename,
            ai_assistant_history::assistant_history_delete,
            ai_assistant_history::assistant_history_clear,
            ai_assistant_history::assistant_history_retry,
            ai_assistant_knowledge::assistant_knowledge_status,
            ai_assistant_knowledge::assistant_knowledge_settings_update,
            ai_assistant_knowledge::assistant_knowledge_embedding_settings_update,
            ai_assistant_knowledge::assistant_knowledge_rebuild_embeddings,
            ai_assistant_knowledge::assistant_knowledge_import_file,
            ai_assistant_knowledge::assistant_knowledge_save_note,
            ai_assistant_knowledge::assistant_knowledge_get_document,
            ai_assistant_knowledge::assistant_knowledge_toggle_document,
            ai_assistant_knowledge::assistant_knowledge_delete_document,
            ai_assistant_knowledge::assistant_knowledge_clear,
            ai_assistant_knowledge::assistant_knowledge_search,
            ai_assistant_knowledge::assistant_knowledge_extract_attachment,
            ai_assistant_memory::assistant_memory_get,
            ai_assistant_memory::assistant_memory_set_enabled,
            ai_assistant_memory::assistant_memory_save_item,
            ai_assistant_memory::assistant_memory_delete_item,
            ai_assistant_memory::assistant_memory_clear_items,
            ai_assistant_memory::assistant_slash_template_save,
            ai_assistant_memory::assistant_slash_template_delete,
            terminal_clipboard::terminal_read_clipboard,
            terminal_links::open_terminal_link,
            remote_desktop::pick_vnc_viewer,
            remote_desktop::launch_remote_desktop,
            native_windows::native_windows_owner_register,
            lifecycle::lifecycle_register,
            lifecycle::lifecycle_request,
            lifecycle::lifecycle_cancel,
            lifecycle::lifecycle_confirm,
            native_windows::native_windows_owner_status,
            native_windows::native_windows_show,
            native_windows::native_windows_update,
            native_windows::native_windows_hide,
            native_windows::native_windows_owner_claim,
            native_windows::native_windows_owner_respond,
            native_windows::native_windows_owner_publish,
            native_windows::native_windows_picker_owner,
            native_windows::native_windows_pick_repair,
            native_windows::native_window_attach,
            native_windows::native_window_client_ready,
            native_windows::native_window_request,
            native_windows::native_window_close,
            native_windows::native_window_status,
            native_windows::native_window_flush_ack,
            native_windows::native_window_prepare_reload,
            native_sftp_window::native_sftp_owner_register,
            native_sftp_window::native_sftp_owner_status,
            native_sftp_window::native_sftp_attach,
            native_sftp_window::native_sftp_client_ready,
            native_sftp_window::native_sftp_request,
            native_sftp_window::native_sftp_owner_claim,
            native_sftp_window::native_sftp_owner_respond,
            native_sftp_window::native_sftp_owner_publish,
            native_sftp_window::native_sftp_show,
            native_sftp_window::native_sftp_hide,
            ssh::ssh_environment,
            ssh::ssh_config_snapshot,
            ssh::ssh_config_write,
            ssh::ssh_config_prepare,
            ssh::ssh_config_open_source,
            ssh::known_hosts::ssh_known_hosts_preview,
            ssh::known_hosts::ssh_known_hosts_forget,
            ssh::ssh_pick_identity,
            ssh::config_preview::ssh_resolve_config,
            ssh::config_preview::ssh_cancel_config_preview,
            ssh::config_preview::ssh_config_preview_current,
            ssh::ssh_connect,
            ssh::ssh_local_shells,
            ssh::local_powershell_connect,
            ssh::ssh_write,
            ssh::ssh_resize,
            ssh::ssh_signal,
            ssh::ssh_break,
            ssh::ssh_disconnect,
            ssh::ssh_ack,
            ssh_shared::ssh_shared_auth_state,
            ssh_shared::ssh_shared_transport_state,
            ssh_shared::ssh_shared_new_generation,
            ssh_shared::ssh_shared_transport_expire,
            ssh_shared::ssh_shared_auth_respond,
            ssh_shared::ssh_saved_passwords_list,
            ssh_shared::ssh_saved_password_forget,
            ssh_shared::ssh_shared_auth_cancel,
            ssh_shared::ssh_shared_auth_cancel_consumer,
            terminal_transfer::terminal_transfer_begin,
            terminal_transfer::terminal_transfer_pick_upload,
            terminal_transfer::terminal_transfer_pick_download,
            terminal_transfer::terminal_transfer_read,
            terminal_transfer::terminal_transfer_create,
            terminal_transfer::terminal_transfer_write,
            terminal_transfer::terminal_transfer_finish,
            terminal_transfer::terminal_transfer_upload_finish,
            terminal_transfer::terminal_transfer_upload_started,
            terminal_recording::terminal_recording_begin,
            terminal_recording::terminal_recording_append,
            terminal_recording::terminal_recording_stop,
            terminal_recording::terminal_recording_list,
            terminal_recording::terminal_recording_page,
            terminal_recording::terminal_recording_remove,
            terminal_recording::terminal_recording_import,
            terminal_recording::terminal_recording_export,
            terminal_recording::terminal_recording_settings,
            terminal_recording::terminal_recording_settings_save,
            terminal_recording::terminal_recording_lease,
            terminal_actions::terminal_action_epoch,
            terminal_actions::terminal_action_run,
            terminal_actions::terminal_action_cancel,
            terminal_transfer::terminal_transfer_end,
            tool_jobs::tool_start,
            tool_jobs::tool_cancel,
            tool_jobs::tool_respond,
            tool_jobs::tool_ack,
            sftp_files::sftp_action,
            sftp_files::maintenance::sftp_maintenance_request,
            sftp_files::maintenance::sftp_maintenance_cancel,
            sftp_files::maintenance::sftp_maintenance_plans,
            sftp_files::maintenance::sftp_maintenance_forget,
            monitor_history::monitor_history_write,
            monitor_history::monitor_history_query,
            monitor_history::monitor_history_targets,
            monitor_history::monitor_history_retry,
            sftp_files::sftp_tasks,
            sftp_journal::sftp_history,
            sftp_journal::sftp_history_acknowledge,
            sftp_files::sftp_pause,
            sftp_files::sftp_transfer_limit,
            sftp_files::sftp_upload_retry,
            sftp_files::sftp_recover,
            sftp_resume::sftp_recoveries,
            sftp_resume::sftp_recovery_abandon,
            sftp_files::sftp_upload,
            sftp_files::workspace::sftp_workspace_pick,
            sftp_files::workspace::sftp_workspace_browse,
            sftp_files::workspace::sftp_workspace_release,
            sftp_files::workspace::sftp_workspace_upload,
            sftp_files::workspace::sftp_workspace_download,
            sftp_drop::sftp_claim_drop,
            sftp_files::sftp_download,
            sftp_files::relay::sftp_copy_remote,
            sftp_files::sftp_download_retry,
            sftp_files::tree::sftp_upload_directories,
            sftp_files::tree::sftp_download_tree,
            sftp_files::tree::sftp_batch_status,
            sftp_files::tree::sftp_batch_entries,
            sftp_files::tree::sftp_cancel_batch,
            sftp_files::tree::sftp_acknowledge_batch,
            sftp_files::tree::recovery::sftp_pause_batch,
            sftp_files::tree::recovery::sftp_tree_recoveries,
            sftp_files::tree::recovery::sftp_tree_recovery_entries,
            sftp_files::tree::recovery::sftp_tree_recovery_abandon,
            sftp_files::tree::recovery::sftp_recover_batch,
        ];
            handler(invoke)
        })
        .build(tauri::generate_context!())
        .expect("Failed to build SuTerm");
    let shutdown_started = Arc::new(AtomicBool::new(false));
    let shutdown_complete = Arc::new(AtomicBool::new(false));
    app.run(move |app, event| {
        if let tauri::RunEvent::WindowEvent { label, event: tauri::WindowEvent::CloseRequested { api, .. }, .. } = &event {
            if label == "main" {
                api.prevent_close();
                let lifecycle = app.state::<lifecycle::Lifecycle>();
                if !lifecycle.request(app, "close") { begin_shutdown(app, &shutdown_started, &shutdown_complete); }
            }
            if label.starts_with("app-") {
                api.prevent_close();
                native_windows::request_close(app, label);
            }
            if label == "sftp" {
                api.prevent_close();
                if let Some(window) = app.get_webview_window("sftp") { let _ = window.hide(); }
                native_sftp_window::child_hidden(app);
            }
        }
        if let tauri::RunEvent::ExitRequested { api, .. } = event {
            if !shutdown_complete.load(Ordering::Acquire) {
                api.prevent_exit();
                let lifecycle = app.state::<lifecycle::Lifecycle>();
                if lifecycle.exit_allowed() || !lifecycle.request(app, "close") {
                    begin_shutdown(app, &shutdown_started, &shutdown_complete);
                }
            }
        }
    });
}
