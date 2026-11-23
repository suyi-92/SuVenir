use std::sync::Arc;
use sudex_protocol::{
    CreateThreadInput, HistoryOverview, HistorySearchResult, ProviderProfile, ProviderTestResult,
    RuntimeEvent, SaveProviderInput, SelectModelInput, SelectModelResult, StartTurnInput,
    StartTurnOutcome, ThreadSnapshot, ThreadSummary,
};
use sudex_runtime::credentials::SecretStore;
use sudex_runtime::tools::NoopToolProvider;
use sudex_runtime::SuDexRuntime;
use tauri::{Emitter, Manager, State};

#[cfg(windows)]
fn default_secret_store() -> Arc<dyn SecretStore> {
    Arc::new(sudex_runtime::credentials::WinCredSecretStore::new())
}

#[cfg(not(windows))]
fn default_secret_store() -> Arc<dyn SecretStore> {
    Arc::new(sudex_runtime::credentials::MemorySecretStore::new())
}

#[tauri::command]
fn sudex_list_threads(runtime: State<'_, Arc<SuDexRuntime>>) -> Result<Vec<ThreadSummary>, String> {
    runtime.list_threads()
}

#[tauri::command]
fn sudex_history_overview(runtime: State<'_, Arc<SuDexRuntime>>) -> Result<HistoryOverview, String> {
    runtime.history_overview()
}

#[tauri::command]
fn sudex_search_history(
    runtime: State<'_, Arc<SuDexRuntime>>,
    query: String,
) -> Result<HistorySearchResult, String> {
    runtime.search_history(&query)
}

#[tauri::command]
fn sudex_create_thread(
    runtime: State<'_, Arc<SuDexRuntime>>,
    input: CreateThreadInput,
) -> Result<ThreadSnapshot, String> {
    runtime.create_thread(input)
}

#[tauri::command]
fn sudex_open_thread(
    runtime: State<'_, Arc<SuDexRuntime>>,
    thread_id: String,
) -> Result<ThreadSnapshot, String> {
    runtime.open_thread(&thread_id)
}

#[tauri::command]
fn sudex_delete_thread(
    runtime: State<'_, Arc<SuDexRuntime>>,
    thread_id: String,
) -> Result<(), String> {
    runtime.delete_thread(&thread_id)
}

#[tauri::command]
async fn sudex_start_turn(
    runtime: State<'_, Arc<SuDexRuntime>>,
    input: StartTurnInput,
) -> Result<StartTurnOutcome, String> {
    runtime.inner().start_turn(input)
}

#[tauri::command]
fn sudex_interrupt_turn(
    runtime: State<'_, Arc<SuDexRuntime>>,
    thread_id: String,
) -> Result<ThreadSnapshot, String> {
    runtime.interrupt_turn(&thread_id)
}

#[tauri::command]
fn sudex_select_model(
    runtime: State<'_, Arc<SuDexRuntime>>,
    input: SelectModelInput,
) -> Result<SelectModelResult, String> {
    runtime.select_model(input)
}

#[tauri::command]
fn sudex_grant_external_destination(
    runtime: State<'_, Arc<SuDexRuntime>>,
    provider_id: String,
) -> Result<ProviderProfile, String> {
    runtime.grant_external_destination(&provider_id)
}

#[tauri::command]
fn sudex_list_providers(
    runtime: State<'_, Arc<SuDexRuntime>>,
) -> Result<Vec<ProviderProfile>, String> {
    runtime.list_providers()
}

#[tauri::command]
fn sudex_save_provider(
    runtime: State<'_, Arc<SuDexRuntime>>,
    input: SaveProviderInput,
) -> Result<ProviderProfile, String> {
    runtime.save_provider(input)
}

#[tauri::command]
fn sudex_delete_provider(
    runtime: State<'_, Arc<SuDexRuntime>>,
    provider_id: String,
) -> Result<(), String> {
    runtime.delete_provider(&provider_id)
}

#[tauri::command]
async fn sudex_test_provider(
    runtime: State<'_, Arc<SuDexRuntime>>,
    provider_id: String,
) -> Result<ProviderTestResult, String> {
    runtime.test_provider(&provider_id).await
}

#[tauri::command]
fn sudex_events_after(
    runtime: State<'_, Arc<SuDexRuntime>>,
    thread_id: Option<String>,
    after_seq: u64,
) -> Vec<RuntimeEvent> {
    runtime.events_after(thread_id.as_deref(), after_seq)
}

pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let data_dir = app
                .path()
                .app_local_data_dir()
                .map_err(|e| format!("无法获取应用本地数据目录：{e}"))?;
            let db_path = data_dir.join("sudex-history.sqlite3");
            let runtime = SuDexRuntime::open(
                &db_path,
                default_secret_store(),
                Arc::new(NoopToolProvider),
            )?;

            let mut rx = runtime.subscribe();
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    match rx.recv().await {
                        Ok(ev) => {
                            let _ = handle.emit("sudex://runtime-event", &ev);
                        }
                        Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                        Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                    }
                }
            });

            app.manage(runtime);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            sudex_list_threads,
            sudex_history_overview,
            sudex_search_history,
            sudex_create_thread,
            sudex_open_thread,
            sudex_delete_thread,
            sudex_start_turn,
            sudex_interrupt_turn,
            sudex_select_model,
            sudex_grant_external_destination,
            sudex_list_providers,
            sudex_save_provider,
            sudex_delete_provider,
            sudex_test_provider,
            sudex_events_after,
        ])
        .run(tauri::generate_context!())
        .expect("error while running SuDex application");
}
