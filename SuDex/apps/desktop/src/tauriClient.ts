import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  createInMemorySuDexClient,
  createReplayEventSequencer,
  type AllowedPrefixesOverview,
  type ApplyFileContentInput,
  type ApplyFileContentResult,
  type BackgroundProcessInfo,
  type CancelQueuedPromptInput,
  type CompactThreadInput,
  type CompactThreadResult,
  type CreateThreadInput,
  type EnqueuePromptInput,
  type ExportMarkdownInput,
  type ExportMarkdownResult,
  type FetchModelsResult,
  type FetchProviderModelsInput,
  type FilePreviewResult,
  type ForkThreadInput,
  type GitCommitInput,
  type GitCommitResult,
  type GitWorkingTreeOverview,
  type HistoryOverview,
  type HistorySearchResult,
  type ImageAttachmentInput,
  type ImportCodexConfigResult,
  type ImportCodexMcpResult,
  type InspectGitWorkingTreeInput,
  type IsolateThreadWorktreeInput,
  type McpServerProfile,
  type McpServerTestResult,
  type MergeThreadWorktreeInput,
  type MergeThreadWorktreeResult,
  type PreviewFileApplyInput,
  type PreviewFileApplyResult,
  type PromptsOverview,
  type ProviderProfile,
  type ProviderTestResult,
  type ReadFilePreviewInput,
  type RenameThreadInput,
  type RespondApprovalInput,
  type RespondUserInput,
  type RevertFileInput,
  type RevertFileResult,
  type RuntimeEvent,
  type SaveMcpServerInput,
  type SavePromptPresetInput,
  type SaveProviderInput,
  type SelectModelInput,
  type SelectModelResult,
  type SetThreadPinnedInput,
  type SetWorkspaceInput,
  type SkillsOverview,
  type StartTurnInput,
  type StartTurnOutcome,
  type StopBackgroundProcessInput,
  type SubscribeOptions,
  type SuDexClient,
  type TestProviderDraftInput,
  type TextAttachmentInput,
  type ThreadSnapshot,
  type ThreadSummary,
  type UndoActionInput,
  type UndoTurnInput,
  type UndoTurnResult,
  type UpdateAllowedPrefixInput,
  type UpdateThreadSettingsInput,
  type WorkspaceInfo,
  type WorkspaceScopeInput,
} from '@sudex/ui';

export function isTauriEnvironment(): boolean {
  return (
    typeof window !== 'undefined' &&
    '__TAURI_INTERNALS__' in (window as unknown as Record<string, unknown>)
  );
}

export function createTauriSuDexClient(): SuDexClient {
  return {
    listThreads() {
      return invoke<ThreadSummary[]>('sudex_list_threads');
    },
    historyOverview() {
      return invoke<HistoryOverview>('sudex_history_overview');
    },
    searchHistory(query: string, workspaceRoot?: string | null) {
      return invoke<HistorySearchResult>('sudex_search_history', {
        query,
        workspaceRoot: workspaceRoot ?? null,
      });
    },
    createThread(input: CreateThreadInput = {}) {
      return invoke<ThreadSnapshot>('sudex_create_thread', { input });
    },
    openThread(threadId: string) {
      return invoke<ThreadSnapshot>('sudex_open_thread', { threadId });
    },
    deleteThread(threadId: string) {
      return invoke<void>('sudex_delete_thread', { threadId });
    },
    setThreadPinned(input: SetThreadPinnedInput) {
      return invoke<ThreadSummary>('sudex_set_thread_pinned', { input });
    },
    renameThread(input: RenameThreadInput) {
      return invoke<ThreadSummary>('sudex_rename_thread', { input });
    },
    startTurn(input: StartTurnInput) {
      return invoke<StartTurnOutcome>('sudex_start_turn', { input });
    },
    enqueuePrompt(input: EnqueuePromptInput) {
      return invoke<ThreadSnapshot>('sudex_enqueue_prompt', { input });
    },
    cancelQueuedPrompt(input: CancelQueuedPromptInput) {
      return invoke<ThreadSnapshot>('sudex_cancel_queued_prompt', { input });
    },
    forkThread(input: ForkThreadInput) {
      return invoke<ThreadSnapshot>('sudex_fork_thread', { input });
    },
    isolateThreadWorktree(input: IsolateThreadWorktreeInput) {
      return invoke<ThreadSnapshot>('sudex_isolate_thread_worktree', { input });
    },
    mergeThreadWorktree(input: MergeThreadWorktreeInput) {
      return invoke<MergeThreadWorktreeResult>('sudex_merge_thread_worktree', { input });
    },
    inspectGitWorkingTree(input: InspectGitWorkingTreeInput = {}) {
      return invoke<GitWorkingTreeOverview>('sudex_inspect_git_working_tree', { input });
    },
    commitGitChanges(input: GitCommitInput) {
      return invoke<GitCommitResult>('sudex_commit_git_changes', { input });
    },
    listAllowedCommandPrefixes(input: WorkspaceScopeInput = {}) {
      return invoke<AllowedPrefixesOverview>('sudex_list_allowed_command_prefixes', { input });
    },
    addAllowedCommandPrefix(input: UpdateAllowedPrefixInput) {
      return invoke<AllowedPrefixesOverview>('sudex_add_allowed_command_prefix', { input });
    },
    removeAllowedCommandPrefix(input: UpdateAllowedPrefixInput) {
      return invoke<AllowedPrefixesOverview>('sudex_remove_allowed_command_prefix', { input });
    },
    clearAllowedCommandPrefixes(input: WorkspaceScopeInput = {}) {
      return invoke<AllowedPrefixesOverview>('sudex_clear_allowed_command_prefixes', { input });
    },
    listBackgroundProcesses(input: WorkspaceScopeInput = {}) {
      return invoke<BackgroundProcessInfo[]>('sudex_list_background_processes', { input });
    },
    stopBackgroundProcess(input: StopBackgroundProcessInput) {
      return invoke<BackgroundProcessInfo>('sudex_stop_background_process', { input });
    },
    interruptTurn(threadId: string) {
      return invoke<ThreadSnapshot>('sudex_interrupt_turn', { threadId });
    },
    respondApproval(input: RespondApprovalInput) {
      return invoke<ThreadSnapshot>('sudex_respond_approval', { input });
    },
    respondUserInput(input: RespondUserInput) {
      return invoke<ThreadSnapshot>('sudex_respond_user_input', { input });
    },
    getWorkspace() {
      return invoke<WorkspaceInfo>('sudex_get_workspace');
    },
    setWorkspace(input: SetWorkspaceInput) {
      return invoke<WorkspaceInfo>('sudex_set_workspace', { input });
    },
    pickWorkspaceFolder() {
      return invoke<string | null>('sudex_pick_workspace_folder');
    },
    listWorkspaceFiles(query: string, limit = 20, scope?: WorkspaceScopeInput) {
      return invoke<string[]>('sudex_list_workspace_files', { query, limit, scope });
    },
    pickImageFiles() {
      return invoke<ImageAttachmentInput[]>('sudex_pick_image_files');
    },
    pickTextFiles() {
      return invoke<TextAttachmentInput[]>('sudex_pick_text_files');
    },
    exportMarkdownFile(input: ExportMarkdownInput) {
      return invoke<ExportMarkdownResult>('sudex_export_markdown_file', { input });
    },
    compactThread(input: CompactThreadInput) {
      return invoke<CompactThreadResult>('sudex_compact_thread', { input });
    },
    undoActionEdit(input: UndoActionInput) {
      return invoke<ThreadSnapshot>('sudex_undo_action_edit', { input });
    },
    revertFile(input: RevertFileInput) {
      return invoke<RevertFileResult>('sudex_revert_file', { input });
    },
    undoTurnEdits(input: UndoTurnInput) {
      return invoke<UndoTurnResult>('sudex_undo_turn_edits', { input });
    },
    readFilePreview(input: ReadFilePreviewInput) {
      return invoke<FilePreviewResult>('sudex_read_file_preview', { input });
    },
    previewFileApply(input: PreviewFileApplyInput) {
      return invoke<PreviewFileApplyResult>('sudex_preview_file_apply', { input });
    },
    applyFileContent(input: ApplyFileContentInput) {
      return invoke<ApplyFileContentResult>('sudex_apply_file_content', { input });
    },
    selectModel(input: SelectModelInput) {
      return invoke<SelectModelResult>('sudex_select_model', { input });
    },
    updateThreadSettings(input: UpdateThreadSettingsInput) {
      return invoke<ThreadSnapshot>('sudex_update_thread_settings', { input });
    },
    grantExternalDestination(providerId: string) {
      return invoke<ProviderProfile>('sudex_grant_external_destination', {
        providerId,
      });
    },
    listProviders() {
      return invoke<ProviderProfile[]>('sudex_list_providers');
    },
    saveProvider(input: SaveProviderInput) {
      return invoke<ProviderProfile>('sudex_save_provider', { input });
    },
    deleteProvider(providerId: string) {
      return invoke<void>('sudex_delete_provider', { providerId });
    },
    testProvider(providerId: string) {
      return invoke<ProviderTestResult>('sudex_test_provider', { providerId });
    },
    testProviderDraft(input: TestProviderDraftInput) {
      return invoke<ProviderTestResult>('sudex_test_provider_draft', { input });
    },
    fetchProviderModels(input: FetchProviderModelsInput) {
      return invoke<FetchModelsResult>('sudex_fetch_provider_models', { input });
    },
    importCodexConfig() {
      return invoke<ImportCodexConfigResult>('sudex_import_codex_config');
    },
    listSkills(scope?: WorkspaceScopeInput) {
      return invoke<SkillsOverview>('sudex_list_skills', { scope });
    },
    setSkillEnabled(skillId: string, enabled: boolean, scope?: WorkspaceScopeInput) {
      return invoke<SkillsOverview>('sudex_set_skill_enabled', { skillId, enabled, scope });
    },
    listPrompts(scope?: WorkspaceScopeInput) {
      return invoke<PromptsOverview>('sudex_list_prompts', { scope });
    },
    savePromptPreset(input: SavePromptPresetInput) {
      return invoke<PromptsOverview>('sudex_save_prompt_preset', { input });
    },
    deletePromptPreset(presetId: string) {
      return invoke<PromptsOverview>('sudex_delete_prompt_preset', { presetId });
    },
    setActivePromptPreset(presetId: string | null) {
      return invoke<PromptsOverview>('sudex_set_active_prompt_preset', { presetId });
    },
    listMcpServers() {
      return invoke<McpServerProfile[]>('sudex_list_mcp_servers');
    },
    saveMcpServer(input: SaveMcpServerInput) {
      return invoke<McpServerProfile>('sudex_save_mcp_server', { input });
    },
    deleteMcpServer(serverId: string) {
      return invoke<void>('sudex_delete_mcp_server', { serverId });
    },
    testMcpServer(serverId: string) {
      return invoke<McpServerTestResult>('sudex_test_mcp_server', { serverId });
    },
    importCodexMcp(scope?: WorkspaceScopeInput) {
      return invoke<ImportCodexMcpResult>('sudex_import_codex_mcp', { scope });
    },
    subscribe(options: SubscribeOptions) {
      let disposed = false;
      let unlistenFn: (() => void) | null = null;
      const sequencer = createReplayEventSequencer({
        afterSeq: options.afterSeq,
        threadId: options.threadId,
        onEvent: options.onEvent,
      });

      void (async () => {
        const unlisten = await listen<RuntimeEvent>('sudex://runtime-event', (event) => {
          sequencer.pushLive(event.payload);
        });
        if (disposed) {
          unlisten();
          return;
        }
        unlistenFn = unlisten;

        if (typeof options.afterSeq === 'number') {
          try {
            const missed = await invoke<RuntimeEvent[]>('sudex_events_after', {
              threadId: options.threadId ?? null,
              afterSeq: options.afterSeq,
            });
            sequencer.completeReplay(missed);
          } catch {
            sequencer.failReplay();
          }
        }
      })();

      return () => {
        disposed = true;
        sequencer.dispose();
        unlistenFn?.();
      };
    },
  };
}

export function createDefaultDesktopClient(): SuDexClient {
  const params =
    typeof window !== 'undefined'
      ? new URLSearchParams(window.location.search)
      : new URLSearchParams();
  if (isTauriEnvironment() && params.get('mock') !== '1') {
    return createTauriSuDexClient();
  }
  const rawDelay = Number(params.get('streamDelay'));
  const chunkDelayMs = Number.isFinite(rawDelay) && rawDelay >= 5 ? rawDelay : 35;
  const initialWorkspacePath = params.get('workspace');
  const seedMissingWorkspace = params.get('seedMissingWorkspace') === '1';
  const emptyProjects = params.get('emptyProjects') === '1';
  return createInMemorySuDexClient({
    chunkDelayMs,
    seedSampleHistory: true,
    initialWorkspacePath,
    seedMissingWorkspace,
    emptyProjects,
  });
}
