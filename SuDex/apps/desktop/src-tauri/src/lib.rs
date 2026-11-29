mod window_state;

use std::sync::Arc;
use window_state::WindowStateManager;
use sudex_local_tools::LocalCodingToolProvider;
use sudex_protocol::{
    AllowedPrefixesOverview, ApplyFileContentInput, ApplyFileContentResult, BackgroundProcessInfo,
    CancelQueuedPromptInput, CompactThreadInput, CompactThreadResult, CreateThreadInput,
    EnqueuePromptInput, ExportMarkdownInput, ExportMarkdownResult, FetchModelsResult,
    FetchProviderModelsInput, FilePreviewResult, ForkThreadInput, GitCommitInput, GitCommitResult,
    GitWorkingTreeOverview, HistoryOverview, HistorySearchResult, ImageAttachmentInput,
    ImportCodexConfigResult, ImportCodexMcpResult, InspectGitWorkingTreeInput,
    IsolateThreadWorktreeInput, McpServerProfile, McpServerTestResult, MergeThreadWorktreeInput,
    MergeThreadWorktreeResult, PreviewFileApplyInput, PreviewFileApplyResult, PromptsOverview,
    ProviderProfile, ProviderTestResult, ReadFilePreviewInput, RenameThreadInput,
    RespondApprovalInput, RespondUserInput, RevertFileInput, RevertFileResult, RuntimeEvent,
    SaveMcpServerInput, SavePromptPresetInput, SaveProviderInput, SelectModelInput,
    SelectModelResult, SetThreadPinnedInput, SetWorkspaceInput, SkillsOverview, StartTurnInput,
    StartTurnOutcome, StopBackgroundProcessInput, TestProviderDraftInput, TextAttachmentInput,
    ThreadSnapshot, ThreadSummary, UndoActionInput, UndoTurnInput, UndoTurnResult,
    UpdateAllowedPrefixInput, UpdateThreadSettingsInput, WorkspaceInfo, WorkspaceScopeInput,
};
use sudex_runtime::attachments::{
    validate_and_encode_image_bytes, MAX_ATTACHMENTS_PER_TURN, MAX_IMAGE_ATTACHMENT_BYTES,
};
use sudex_runtime::credentials::SecretStore;
use sudex_runtime::skills::default_global_skill_roots;
use sudex_runtime::{
    is_forbidden_text_attachment_filename, SuDexRuntime, SuDexRuntimeConfig,
    MAX_TEXT_ATTACHMENTS_PER_TURN, MAX_TEXT_ATTACHMENT_BYTES,
};
use tauri::{Emitter, Manager, RunEvent, State};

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
    workspace_root: Option<String>,
) -> Result<HistorySearchResult, String> {
    runtime.search_history_in_workspace(&query, workspace_root.as_deref())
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
fn sudex_set_thread_pinned(
    runtime: State<'_, Arc<SuDexRuntime>>,
    input: SetThreadPinnedInput,
) -> Result<ThreadSummary, String> {
    runtime.set_thread_pinned(input)
}

#[tauri::command]
fn sudex_rename_thread(
    runtime: State<'_, Arc<SuDexRuntime>>,
    input: RenameThreadInput,
) -> Result<ThreadSummary, String> {
    runtime.rename_thread(input)
}

#[tauri::command]
async fn sudex_start_turn(
    runtime: State<'_, Arc<SuDexRuntime>>,
    input: StartTurnInput,
) -> Result<StartTurnOutcome, String> {
    runtime.inner().start_turn(input)
}

#[tauri::command]
async fn sudex_enqueue_prompt(
    runtime: State<'_, Arc<SuDexRuntime>>,
    input: EnqueuePromptInput,
) -> Result<ThreadSnapshot, String> {
    runtime.inner().enqueue_prompt(input)
}

#[tauri::command]
fn sudex_cancel_queued_prompt(
    runtime: State<'_, Arc<SuDexRuntime>>,
    input: CancelQueuedPromptInput,
) -> Result<ThreadSnapshot, String> {
    runtime.cancel_queued_prompt(input)
}

#[tauri::command]
fn sudex_fork_thread(
    runtime: State<'_, Arc<SuDexRuntime>>,
    input: ForkThreadInput,
) -> Result<ThreadSnapshot, String> {
    runtime.fork_thread(input)
}

#[tauri::command]
fn sudex_isolate_thread_worktree(
    runtime: State<'_, Arc<SuDexRuntime>>,
    input: IsolateThreadWorktreeInput,
) -> Result<ThreadSnapshot, String> {
    runtime.isolate_thread_worktree(input)
}

#[tauri::command]
fn sudex_interrupt_turn(
    runtime: State<'_, Arc<SuDexRuntime>>,
    thread_id: String,
) -> Result<ThreadSnapshot, String> {
    runtime.interrupt_turn(&thread_id)
}

#[tauri::command]
fn sudex_respond_approval(
    runtime: State<'_, Arc<SuDexRuntime>>,
    input: RespondApprovalInput,
) -> Result<ThreadSnapshot, String> {
    runtime.respond_approval(input)
}

#[tauri::command]
fn sudex_respond_user_input(
    runtime: State<'_, Arc<SuDexRuntime>>,
    input: RespondUserInput,
) -> Result<ThreadSnapshot, String> {
    runtime.respond_user_input(input)
}

#[tauri::command]
fn sudex_get_workspace(runtime: State<'_, Arc<SuDexRuntime>>) -> WorkspaceInfo {
    runtime.get_workspace()
}

#[tauri::command]
fn sudex_set_workspace(
    runtime: State<'_, Arc<SuDexRuntime>>,
    input: SetWorkspaceInput,
) -> Result<WorkspaceInfo, String> {
    runtime.set_workspace(input)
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
async fn sudex_test_provider_draft(
    runtime: State<'_, Arc<SuDexRuntime>>,
    input: TestProviderDraftInput,
) -> Result<ProviderTestResult, String> {
    runtime.test_provider_draft(input).await
}

#[tauri::command]
async fn sudex_fetch_provider_models(
    runtime: State<'_, Arc<SuDexRuntime>>,
    input: FetchProviderModelsInput,
) -> Result<FetchModelsResult, String> {
    runtime.fetch_provider_models(input).await
}

#[tauri::command]
fn sudex_import_codex_config(
    runtime: State<'_, Arc<SuDexRuntime>>,
) -> Result<ImportCodexConfigResult, String> {
    runtime.import_codex_config()
}

#[tauri::command]
fn sudex_update_thread_settings(
    runtime: State<'_, Arc<SuDexRuntime>>,
    input: UpdateThreadSettingsInput,
) -> Result<ThreadSnapshot, String> {
    runtime.update_thread_settings(input)
}

#[tauri::command]
async fn sudex_pick_workspace_folder(
    window: tauri::WebviewWindow,
) -> Result<Option<String>, String> {
    let picker = rfd::FileDialog::new()
        .set_parent(&window)
        .set_title("选择本地工程目录");
    tauri::async_runtime::spawn_blocking(move || {
        picker
            .pick_folder()
            .map(|p| p.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| format!("打开系统文件夹选择对话框失败：{e}"))
}

#[tauri::command]
async fn sudex_compact_thread(
    runtime: State<'_, Arc<SuDexRuntime>>,
    input: CompactThreadInput,
) -> Result<CompactThreadResult, String> {
    runtime.compact_thread(input).await
}

#[tauri::command]
fn sudex_list_workspace_files(
    runtime: State<'_, Arc<SuDexRuntime>>,
    query: String,
    limit: Option<usize>,
    scope: Option<WorkspaceScopeInput>,
) -> Result<Vec<String>, String> {
    runtime.list_workspace_files_in_scope(&query, limit.unwrap_or(20), scope)
}

#[tauri::command]
async fn sudex_pick_image_files(
    window: tauri::WebviewWindow,
) -> Result<Vec<ImageAttachmentInput>, String> {
    let picker = rfd::FileDialog::new()
        .set_parent(&window)
        .set_title("选择图片附件")
        .add_filter("图片", &["png", "jpg", "jpeg", "webp", "gif"]);
    tauri::async_runtime::spawn_blocking(move || {
        let Some(paths) = picker.pick_files() else {
            return Ok(Vec::new());
        };
        if paths.len() > MAX_ATTACHMENTS_PER_TURN {
            return Err(format!(
                "单次最多选择 {MAX_ATTACHMENTS_PER_TURN} 张图片，请重新选择"
            ));
        }
        let mut results = Vec::with_capacity(paths.len());
        for path in paths {
            let name = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("image.png")
                .to_string();
            let meta = std::fs::metadata(&path)
                .map_err(|e| format!("读取图片元数据失败（{name}）：{e}"))?;
            if meta.len() > MAX_IMAGE_ATTACHMENT_BYTES as u64 {
                return Err(format!(
                    "图片「{name}」超过 4 MiB 安全上限，已跳过上传"
                ));
            }
            let bytes = std::fs::read(&path)
                .map_err(|e| format!("读取图片文件失败（{name}）：{e}"))?;
            results.push(validate_and_encode_image_bytes(name, &bytes)?);
        }
        Ok(results)
    })
    .await
    .map_err(|e| format!("打开系统图片选择对话框失败：{e}"))?
}

#[tauri::command]
async fn sudex_pick_text_files(
    window: tauri::WebviewWindow,
) -> Result<Vec<TextAttachmentInput>, String> {
    let picker = rfd::FileDialog::new()
        .set_parent(&window)
        .set_title("选择文本或日志文件（单次最多 4 个，单文件 ≤ 512 KiB）")
        .add_filter(
            "文本与日志文件",
            &[
                "log", "txt", "md", "json", "jsonl", "diff", "patch", "csv", "toml", "yaml",
                "yml", "xml", "ini", "conf", "rs", "ts", "tsx", "js", "py", "ps1", "sh", "sql",
                "html", "css",
            ],
        );
    tauri::async_runtime::spawn_blocking(move || {
        let Some(paths) = picker.pick_files() else {
            return Ok(Vec::new());
        };
        if paths.len() > MAX_TEXT_ATTACHMENTS_PER_TURN {
            return Err(format!(
                "单次最多选择 {MAX_TEXT_ATTACHMENTS_PER_TURN} 个文本或日志文件，请重新选择"
            ));
        }
        let mut results = Vec::with_capacity(paths.len());
        for path in paths {
            let name = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("attachment.txt")
                .to_string();
            if is_forbidden_text_attachment_filename(&name) {
                return Err(format!(
                    "安全拦截：禁止附加疑似密钥或敏感凭据文件「{name}」"
                ));
            }
            let meta = std::fs::metadata(&path)
                .map_err(|e| format!("读取文本附件元数据失败（{name}）：{e}"))?;
            if meta.len() == 0 {
                return Err(format!("文件「{name}」为空，已跳过上传"));
            }
            if meta.len() > MAX_TEXT_ATTACHMENT_BYTES as u64 {
                return Err(format!(
                    "文件「{name}」超过 512 KiB 安全上限，请截取关键段落后再附加"
                ));
            }
            let bytes = std::fs::read(&path)
                .map_err(|e| format!("读取文本文件失败（{name}）：{e}"))?;
            if bytes.contains(&0) {
                return Err(format!(
                    "安全拒绝：文件「{name}」包含二进制数据，仅支持纯文本与日志文件"
                ));
            }
            let content = std::str::from_utf8(&bytes)
                .map_err(|_| format!("文件「{name}」不是有效 UTF-8 编码文本"))?
                .to_string();
            results.push(TextAttachmentInput { name, content });
        }
        Ok(results)
    })
    .await
    .map_err(|e| format!("打开系统文本文件选择对话框失败：{e}"))?
}

#[tauri::command]
async fn sudex_export_markdown_file(
    window: tauri::WebviewWindow,
    input: ExportMarkdownInput,
) -> Result<ExportMarkdownResult, String> {
    let raw_name = input.suggested_filename.trim();
    let mut safe_name: String = raw_name
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '-',
            ch if ch.is_control() => ' ',
            ch => ch,
        })
        .collect::<String>()
        .trim()
        .to_string();
    if safe_name.is_empty() {
        safe_name = "sudex-session.md".to_string();
    } else if !safe_name.to_ascii_lowercase().ends_with(".md") {
        safe_name.push_str(".md");
    }
    let content = input.content;
    let saver = rfd::FileDialog::new()
        .set_parent(&window)
        .set_title("导出会话为 Markdown 文件")
        .add_filter("Markdown 文档", &["md"])
        .set_file_name(&safe_name);
    tauri::async_runtime::spawn_blocking(move || {
        let Some(target_path) = saver.save_file() else {
            return Ok(ExportMarkdownResult {
                saved: false,
                saved_path: None,
            });
        };
        std::fs::write(&target_path, content.as_bytes())
            .map_err(|e| format!("写入导出文件失败（{}）：{e}", target_path.display()))?;
        Ok(ExportMarkdownResult {
            saved: true,
            saved_path: Some(target_path.to_string_lossy().to_string()),
        })
    })
    .await
    .map_err(|e| format!("打开系统保存文件对话框失败：{e}"))?
}

#[tauri::command]
fn sudex_undo_action_edit(
    runtime: State<'_, Arc<SuDexRuntime>>,
    input: UndoActionInput,
) -> Result<ThreadSnapshot, String> {
    runtime.undo_action_edit(input)
}

#[tauri::command]
fn sudex_revert_file(
    runtime: State<'_, Arc<SuDexRuntime>>,
    input: RevertFileInput,
) -> Result<RevertFileResult, String> {
    runtime.revert_file_changes(input)
}

#[tauri::command]
fn sudex_undo_turn_edits(
    runtime: State<'_, Arc<SuDexRuntime>>,
    input: UndoTurnInput,
) -> Result<UndoTurnResult, String> {
    runtime.undo_turn_edits(input)
}

#[tauri::command]
fn sudex_read_file_preview(
    runtime: State<'_, Arc<SuDexRuntime>>,
    input: ReadFilePreviewInput,
) -> Result<FilePreviewResult, String> {
    runtime.read_file_preview(input)
}

#[tauri::command]
fn sudex_events_after(
    runtime: State<'_, Arc<SuDexRuntime>>,
    thread_id: Option<String>,
    after_seq: u64,
) -> Vec<RuntimeEvent> {
    runtime.events_after(thread_id.as_deref(), after_seq)
}

#[tauri::command]
fn sudex_list_skills(
    runtime: State<'_, Arc<SuDexRuntime>>,
    scope: Option<WorkspaceScopeInput>,
) -> Result<SkillsOverview, String> {
    runtime.list_skills_in_scope(scope)
}

#[tauri::command]
fn sudex_set_skill_enabled(
    runtime: State<'_, Arc<SuDexRuntime>>,
    skill_id: String,
    enabled: bool,
    scope: Option<WorkspaceScopeInput>,
) -> Result<SkillsOverview, String> {
    runtime.set_skill_enabled_in_scope(&skill_id, enabled, scope)
}

#[tauri::command]
fn sudex_list_prompts(
    runtime: State<'_, Arc<SuDexRuntime>>,
    scope: Option<WorkspaceScopeInput>,
) -> Result<PromptsOverview, String> {
    runtime.list_prompts_in_scope(scope)
}

#[tauri::command]
fn sudex_save_prompt_preset(
    runtime: State<'_, Arc<SuDexRuntime>>,
    input: SavePromptPresetInput,
) -> Result<PromptsOverview, String> {
    runtime.save_prompt_preset(input)
}

#[tauri::command]
fn sudex_delete_prompt_preset(
    runtime: State<'_, Arc<SuDexRuntime>>,
    preset_id: String,
) -> Result<PromptsOverview, String> {
    runtime.delete_prompt_preset(&preset_id)
}

#[tauri::command]
fn sudex_set_active_prompt_preset(
    runtime: State<'_, Arc<SuDexRuntime>>,
    preset_id: Option<String>,
) -> Result<PromptsOverview, String> {
    runtime.set_active_prompt_preset(preset_id)
}

#[tauri::command]
fn sudex_list_mcp_servers(
    runtime: State<'_, Arc<SuDexRuntime>>,
) -> Result<Vec<McpServerProfile>, String> {
    runtime.list_mcp_servers()
}

#[tauri::command]
fn sudex_save_mcp_server(
    runtime: State<'_, Arc<SuDexRuntime>>,
    input: SaveMcpServerInput,
) -> Result<McpServerProfile, String> {
    runtime.save_mcp_server(input)
}

#[tauri::command]
fn sudex_delete_mcp_server(
    runtime: State<'_, Arc<SuDexRuntime>>,
    server_id: String,
) -> Result<(), String> {
    runtime.delete_mcp_server(&server_id)
}

#[tauri::command]
async fn sudex_test_mcp_server(
    runtime: State<'_, Arc<SuDexRuntime>>,
    server_id: String,
) -> Result<McpServerTestResult, String> {
    runtime.test_mcp_server(&server_id).await
}

static SUDEX_MAIN_REVEALED: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

fn reveal_sudex_main_once(app: &tauri::AppHandle) {
    if SUDEX_MAIN_REVEALED.load(std::sync::atomic::Ordering::Acquire) {
        return;
    }
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if SUDEX_MAIN_REVEALED.swap(true, std::sync::atomic::Ordering::AcqRel) {
            return;
        }
        if let Some(main) = handle.get_webview_window("main") {
            let _ = main.show();
            let _ = main.set_focus();
            if let Some(win_mgr) = handle.try_state::<Arc<WindowStateManager>>() {
                win_mgr.seed_if_empty(&main);
            }
        }
    });
}

#[tauri::command]
fn sudex_window_ready(window: tauri::WebviewWindow) {
    if window.label() == "main" {
        reveal_sudex_main_once(window.app_handle());
    }
}

#[tauri::command]
fn sudex_import_codex_mcp(
    runtime: State<'_, Arc<SuDexRuntime>>,
    scope: Option<WorkspaceScopeInput>,
) -> Result<ImportCodexMcpResult, String> {
    runtime.import_codex_mcp_in_scope(scope)
}

#[tauri::command]
fn sudex_inspect_git_working_tree(
    runtime: State<'_, Arc<SuDexRuntime>>,
    input: InspectGitWorkingTreeInput,
) -> Result<GitWorkingTreeOverview, String> {
    runtime.inspect_git_working_tree(input)
}

#[tauri::command]
fn sudex_commit_git_changes(
    runtime: State<'_, Arc<SuDexRuntime>>,
    input: GitCommitInput,
) -> Result<GitCommitResult, String> {
    runtime.commit_git_changes(input)
}

#[tauri::command]
fn sudex_merge_thread_worktree(
    runtime: State<'_, Arc<SuDexRuntime>>,
    input: MergeThreadWorktreeInput,
) -> Result<MergeThreadWorktreeResult, String> {
    runtime.merge_thread_worktree(input)
}

#[tauri::command]
fn sudex_list_allowed_command_prefixes(
    runtime: State<'_, Arc<SuDexRuntime>>,
    input: WorkspaceScopeInput,
) -> Result<AllowedPrefixesOverview, String> {
    runtime.list_allowed_command_prefixes(input)
}

#[tauri::command]
fn sudex_add_allowed_command_prefix(
    runtime: State<'_, Arc<SuDexRuntime>>,
    input: UpdateAllowedPrefixInput,
) -> Result<AllowedPrefixesOverview, String> {
    runtime.add_allowed_command_prefix(input)
}

#[tauri::command]
fn sudex_remove_allowed_command_prefix(
    runtime: State<'_, Arc<SuDexRuntime>>,
    input: UpdateAllowedPrefixInput,
) -> Result<AllowedPrefixesOverview, String> {
    runtime.remove_allowed_command_prefix(input)
}

#[tauri::command]
fn sudex_clear_allowed_command_prefixes(
    runtime: State<'_, Arc<SuDexRuntime>>,
    input: WorkspaceScopeInput,
) -> Result<AllowedPrefixesOverview, String> {
    runtime.clear_allowed_command_prefixes(input)
}

#[tauri::command]
fn sudex_list_background_processes(
    runtime: State<'_, Arc<SuDexRuntime>>,
    input: WorkspaceScopeInput,
) -> Result<Vec<BackgroundProcessInfo>, String> {
    runtime.list_background_processes(input)
}

#[tauri::command]
async fn sudex_stop_background_process(
    runtime: State<'_, Arc<SuDexRuntime>>,
    input: StopBackgroundProcessInput,
) -> Result<BackgroundProcessInfo, String> {
    runtime.stop_background_process(input).await
}

#[tauri::command]
fn sudex_preview_file_apply(
    runtime: State<'_, Arc<SuDexRuntime>>,
    input: PreviewFileApplyInput,
) -> Result<PreviewFileApplyResult, String> {
    runtime.preview_workspace_file_apply(input)
}

#[tauri::command]
fn sudex_apply_file_content(
    runtime: State<'_, Arc<SuDexRuntime>>,
    input: ApplyFileContentInput,
) -> Result<ApplyFileContentResult, String> {
    runtime.apply_workspace_file_content(input)
}

pub fn run() {
    let app = tauri::Builder::default()
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            if !SUDEX_MAIN_REVEALED.load(std::sync::atomic::Ordering::Acquire) {
                return;
            }
            let app_handle = window.app_handle();
            let Some(win_mgr) = app_handle.try_state::<Arc<WindowStateManager>>() else {
                return;
            };
            let Some(main) = app_handle.get_webview_window("main") else {
                return;
            };
            match event {
                tauri::WindowEvent::Resized(_) | tauri::WindowEvent::Moved(_) => {
                    if win_mgr.capture_from_window(&main) {
                        win_mgr.schedule_debounced_save();
                    }
                }
                tauri::WindowEvent::CloseRequested { .. } => {
                    let _ = win_mgr.capture_from_window(&main);
                    win_mgr.flush_sync();
                }
                _ => {}
            }
        })
        .setup(|app| {
            let data_dir = app
                .path()
                .app_local_data_dir()
                .map_err(|e| format!("无法获取应用本地数据目录：{e}"))?;
            let window_state_mgr =
                Arc::new(WindowStateManager::load(data_dir.join("window-state-v1.json")));
            if let Some(main) = app.get_webview_window("main") {
                window_state_mgr.restore_to_window(&main);
            }
            app.manage(window_state_mgr);

            let db_path = data_dir.join("sudex-history.sqlite3");
            let shared_root = data_dir
                .parent()
                .unwrap_or(data_dir.as_path())
                .join("SuDex");
            let shared_providers_path = shared_root.join("providers-v1.json");
            let extensions_path = shared_root.join("extensions-v1.json");
            let runtime = SuDexRuntime::open_with_config(
                &db_path,
                SuDexRuntimeConfig {
                    shared_providers_path: Some(shared_providers_path),
                    extensions_path: Some(extensions_path),
                    global_skill_roots: Some(default_global_skill_roots()),
                    worktrees_dir: None,
                },
                default_secret_store(),
                Arc::new(LocalCodingToolProvider::default()),
            )?;

            let mut rx = runtime.subscribe();
            let runtime_for_events = Arc::clone(&runtime);
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let mut last_forwarded_seq = 0u64;
                loop {
                    match rx.recv().await {
                        Ok(ev) => {
                            last_forwarded_seq = last_forwarded_seq.max(ev.seq);
                            let _ = handle.emit("sudex://runtime-event", &ev);
                        }
                        Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                            for missed in runtime_for_events.events_after(None, last_forwarded_seq)
                            {
                                last_forwarded_seq = last_forwarded_seq.max(missed.seq);
                                let _ = handle.emit("sudex://runtime-event", &missed);
                            }
                        }
                        Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                    }
                }
            });

            app.manage(runtime);
            let reveal_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_millis(400)).await;
                reveal_sudex_main_once(&reveal_handle);
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            sudex_window_ready,
            sudex_list_threads,
            sudex_history_overview,
            sudex_search_history,
            sudex_create_thread,
            sudex_open_thread,
            sudex_delete_thread,
            sudex_set_thread_pinned,
            sudex_rename_thread,
            sudex_start_turn,
            sudex_enqueue_prompt,
            sudex_cancel_queued_prompt,
            sudex_fork_thread,
            sudex_isolate_thread_worktree,
            sudex_interrupt_turn,
            sudex_respond_approval,
            sudex_respond_user_input,
            sudex_get_workspace,
            sudex_set_workspace,
            sudex_select_model,
            sudex_grant_external_destination,
            sudex_list_providers,
            sudex_save_provider,
            sudex_delete_provider,
            sudex_test_provider,
            sudex_test_provider_draft,
            sudex_fetch_provider_models,
            sudex_import_codex_config,
            sudex_update_thread_settings,
            sudex_pick_workspace_folder,
            sudex_compact_thread,
            sudex_list_workspace_files,
            sudex_pick_image_files,
            sudex_pick_text_files,
            sudex_export_markdown_file,
            sudex_undo_action_edit,
            sudex_revert_file,
            sudex_undo_turn_edits,
            sudex_read_file_preview,
            sudex_events_after,
            sudex_list_skills,
            sudex_set_skill_enabled,
            sudex_list_prompts,
            sudex_save_prompt_preset,
            sudex_delete_prompt_preset,
            sudex_set_active_prompt_preset,
            sudex_list_mcp_servers,
            sudex_save_mcp_server,
            sudex_delete_mcp_server,
            sudex_test_mcp_server,
            sudex_import_codex_mcp,
            sudex_inspect_git_working_tree,
            sudex_commit_git_changes,
            sudex_merge_thread_worktree,
            sudex_list_allowed_command_prefixes,
            sudex_add_allowed_command_prefix,
            sudex_remove_allowed_command_prefix,
            sudex_clear_allowed_command_prefixes,
            sudex_list_background_processes,
            sudex_stop_background_process,
            sudex_preview_file_apply,
            sudex_apply_file_content,
        ])
        .build(tauri::generate_context!())
        .expect("error while building SuDex application");

    app.run(|app_handle, event| {
        if matches!(event, RunEvent::Exit | RunEvent::ExitRequested { .. }) {
            if let Some(win_mgr) = app_handle.try_state::<Arc<WindowStateManager>>() {
                if SUDEX_MAIN_REVEALED.load(std::sync::atomic::Ordering::Acquire) {
                    if let Some(main) = app_handle.get_webview_window("main") {
                        let _ = win_mgr.capture_from_window(&main);
                    }
                }
                win_mgr.flush_sync();
            }
            if let Some(runtime) = app_handle.try_state::<Arc<SuDexRuntime>>() {
                runtime.interrupt_all_running_turns();
                runtime.shutdown_mcp_servers();
                runtime.shutdown_background_processes();
            }
        }
    });
}
