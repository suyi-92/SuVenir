import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  createInMemorySuDexClient,
  createReplayEventSequencer,
  type CompactThreadInput,
  type CompactThreadResult,
  type CreateThreadInput,
  type FetchModelsResult,
  type FetchProviderModelsInput,
  type HistoryOverview,
  type HistorySearchResult,
  type ImageAttachmentInput,
  type ImportCodexConfigResult,
  type ProviderProfile,
  type ProviderTestResult,
  type RespondApprovalInput,
  type RuntimeEvent,
  type SaveProviderInput,
  type SelectModelInput,
  type SelectModelResult,
  type SetWorkspaceInput,
  type StartTurnInput,
  type StartTurnOutcome,
  type SubscribeOptions,
  type SuDexClient,
  type TestProviderDraftInput,
  type ThreadSnapshot,
  type ThreadSummary,
  type UndoActionInput,
  type UpdateThreadSettingsInput,
  type WorkspaceInfo,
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
    searchHistory(query: string) {
      return invoke<HistorySearchResult>('sudex_search_history', { query });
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
    startTurn(input: StartTurnInput) {
      return invoke<StartTurnOutcome>('sudex_start_turn', { input });
    },
    interruptTurn(threadId: string) {
      return invoke<ThreadSnapshot>('sudex_interrupt_turn', { threadId });
    },
    respondApproval(input: RespondApprovalInput) {
      return invoke<ThreadSnapshot>('sudex_respond_approval', { input });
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
    listWorkspaceFiles(query: string, limit = 20) {
      return invoke<string[]>('sudex_list_workspace_files', { query, limit });
    },
    pickImageFiles() {
      return invoke<ImageAttachmentInput[]>('sudex_pick_image_files');
    },
    compactThread(input: CompactThreadInput) {
      return invoke<CompactThreadResult>('sudex_compact_thread', { input });
    },
    undoActionEdit(input: UndoActionInput) {
      return invoke<ThreadSnapshot>('sudex_undo_action_edit', { input });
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
  if (isTauriEnvironment()) {
    return createTauriSuDexClient();
  }
  const params =
    typeof window !== 'undefined'
      ? new URLSearchParams(window.location.search)
      : new URLSearchParams();
  const rawDelay = Number(params.get('streamDelay'));
  const chunkDelayMs = Number.isFinite(rawDelay) && rawDelay >= 5 ? rawDelay : 35;
  const initialWorkspacePath = params.get('workspace');
  const seedMissingWorkspace = params.get('seedMissingWorkspace') === '1';
  return createInMemorySuDexClient({
    chunkDelayMs,
    seedSampleHistory: true,
    initialWorkspacePath,
    seedMissingWorkspace,
  });
}
