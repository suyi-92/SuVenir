import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { createReplayEventSequencer } from "../../SuDex/packages/ui/src/eventSequencer.ts";
import { createInMemorySuDexClient } from "../../SuDex/packages/ui/src/mockClient.ts";
import type {
  CreateThreadInput,
  HistoryOverview,
  HistorySearchResult,
  ProviderProfile,
  ProviderTestResult,
  RespondApprovalInput,
  RuntimeEvent,
  SaveProviderInput,
  SelectModelInput,
  SelectModelResult,
  SetWorkspaceInput,
  StartTurnInput,
  StartTurnOutcome,
  SubscribeOptions,
  SuDexClient,
  ThreadSnapshot,
  ThreadSummary,
  WorkspaceInfo,
} from "../../SuDex/packages/ui/src/types.ts";
import type { Host } from "./hosts.ts";
import { terminalEndpoint, type SessionSource } from "./session-source.ts";

export const sudexOpenPreferenceKey = "suterm.sudex-open.v1";

export function readSudexOpenPreference(): boolean {
  try {
    return localStorage.getItem(sudexOpenPreferenceKey) === "true";
  } catch {
    return false;
  }
}

export function saveSudexOpenPreference(open: boolean): void {
  try {
    localStorage.setItem(sudexOpenPreferenceKey, open ? "true" : "false");
  } catch {
    // Ignore restricted storage environments; runtime state still toggles cleanly.
  }
}

export function isTauriEnvironment(): boolean {
  return (
    typeof window !== "undefined" &&
    "__TAURI_INTERNALS__" in (window as unknown as Record<string, unknown>)
  );
}

export interface SyncedTerminalSession {
  sessionId: string;
  hostId: string;
  hostName: string;
  addressLabel: string;
  status: string;
  attempt: number;
  epoch: string | null;
  paneId: string | null;
  cwd: string | null;
  shellKind: string | null;
  recentTail: string | null;
  selectionText: string | null;
}

export interface SyncedSftpEntry {
  name: string;
  kind: string;
  size: number | null;
  modified: number | null;
}

export interface SyncedSftpDirectory {
  path: string;
  entries: SyncedSftpEntry[];
}

export interface SyncedSftpView {
  jobId: string;
  hostId: string;
  hostName: string;
  remotePath: string;
  ready: boolean;
  cachedEntries: SyncedSftpEntry[];
  cachedDirectories: SyncedSftpDirectory[];
}

export interface SyncedWorkbenchContext {
  activeSessionId: string | null;
  contextAttached: boolean;
  sessions: SyncedTerminalSession[];
  activeSftpJobId: string | null;
  sftpViews: SyncedSftpView[];
}

export interface TerminalTailRequestPayload {
  requestId: string;
  sessionId: string;
  attempt: number;
  epoch: string | null;
  paneId: string | null;
  maxLines: number;
}

export interface TerminalTailResponseInput {
  requestId: string;
  sessionId: string;
  attempt: number | null;
  epoch: string | null;
  paneId: string | null;
  recentTail: string | null;
  selectionText: string | null;
  cwd: string | null;
  shellKind: string | null;
}

export interface SessionRuntimeReader {
  getSnapshot(): {
    attempt: number;
    epoch?: string;
    status: string;
    shellKind?: string;
    knownShellKind?: string;
    shellIntegration?: { cwd?: string };
  };
  getActivePaneId(): string | undefined;
  getPaneShellKind(paneId?: string): string | undefined;
  readAssistantTail(): string;
  getSelection(): string;
}

export interface SessionSnapshotLike {
  sessionId: string;
  source: SessionSource;
  host: Host;
  status: string;
  attempt: number;
  epoch?: string;
  effectiveConfig?: Record<string, string[]>;
  shellKind?: string;
  knownShellKind?: string;
  shellIntegration?: { cwd?: string };
}

export interface WorkbenchSessionManagerLike {
  getSnapshot(): readonly SessionSnapshotLike[];
  get(sessionId: string): SessionRuntimeReader | undefined;
}

export interface SftpConnectionLike {
  jobId: string;
  host: Host;
  job: { status: string } | null;
  ready: boolean;
  finalizing: boolean;
  error: string;
  path: string;
  entries: ReadonlyArray<{
    name: string;
    kind: string;
    size: number | null;
    modified: number | null;
  }>;
  directories?: ReadonlyArray<{
    path: string;
    entries: ReadonlyArray<{
      name: string;
      kind: string;
      size: number | null;
      modified: number | null;
    }>;
  }>;
}

export interface WorkbenchSftpManagerLike {
  getSnapshot(): readonly SftpConnectionLike[];
}

function isSftpConnectionActive(value?: SftpConnectionLike): boolean {
  return Boolean(
    value &&
      (value.finalizing || (value.job ? value.job.status !== "finished" : !value.error)),
  );
}

const MAX_TAIL_LINES = 120;
const MAX_TAIL_BYTES = 12 * 1024;
const MAX_SELECTION_BYTES = 4 * 1024;

// Strip ANSI CSI/OSC sequences and control characters before sending read-only excerpts.
const ANSI_ESCAPE_RE =
  // eslint-disable-next-line no-control-regex
  /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-_]/gu;
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu;

export function sanitizeClientTerminalExcerpt(
  raw: string,
  maxLines = MAX_TAIL_LINES,
  maxBytes = MAX_TAIL_BYTES,
): string {
  if (!raw || maxLines <= 0 || maxBytes <= 0) return "";
  const normalized = raw
    .replace(/\r\n/gu, "\n")
    .replace(/\r/gu, "\n")
    .replace(ANSI_ESCAPE_RE, "")
    .replace(CONTROL_CHAR_RE, "");
  const lines = normalized.split("\n").map(line => line.trimEnd());
  const sliced = lines.slice(Math.max(0, lines.length - maxLines)).join("\n").trim();
  if (!sliced) return "";
  const encoder = new TextEncoder();
  const encoded = encoder.encode(sliced);
  if (encoded.byteLength <= maxBytes) return sliced;

  // Advance to a clean UTF-8 leading byte boundary so multi-byte characters never become U+FFFD.
  let start = encoded.byteLength - maxBytes;
  while (start < encoded.byteLength && (encoded[start] & 0b1100_0000) === 0b1000_0000) {
    start++;
  }
  const decoder = new TextDecoder("utf-8", { fatal: false });
  return decoder.decode(encoded.subarray(start)).trimStart();
}

export interface WorkbenchContextSource {
  sessionManager: WorkbenchSessionManagerLike;
  sftpManager: WorkbenchSftpManagerLike;
  activeSessionId: string | null;
  contextAttached: boolean;
}

export function buildSyncedWorkbenchContext(
  source: WorkbenchContextSource,
): SyncedWorkbenchContext {
  const { sessionManager, sftpManager, activeSessionId, contextAttached } = source;
  const sessionSnapshots = sessionManager.getSnapshot();
  const activeSnapshot = activeSessionId
    ? sessionSnapshots.find(item => item.sessionId === activeSessionId) ?? null
    : null;

  const sessions: SyncedTerminalSession[] = sessionSnapshots.map(item => {
    const runtime = sessionManager.get(item.sessionId);
    const paneId = runtime?.getActivePaneId() ?? null;
    const endpoint = terminalEndpoint(item.host, item.effectiveConfig);
    const addressLabel =
      item.source === "local-powershell"
        ? item.host.name
        : endpoint.label || `${item.host.user}@${item.host.address}:${item.host.port}`;
    const cwd = item.shellIntegration?.cwd ?? null;
    const shellKind =
      runtime?.getPaneShellKind(paneId ?? undefined) ??
      item.shellKind ??
      item.knownShellKind ??
      null;

    let recentTail: string | null = null;
    let selectionText: string | null = null;
    const isLiveConnectedActive =
      contextAttached &&
      item.sessionId === activeSessionId &&
      item.status === "connected" &&
      item.attempt >= 0 &&
      Boolean(runtime);

    if (isLiveConnectedActive && runtime) {
      const rawTail = sanitizeClientTerminalExcerpt(
        runtime.readAssistantTail(),
        MAX_TAIL_LINES,
        MAX_TAIL_BYTES,
      );
      const rawSelection = sanitizeClientTerminalExcerpt(
        runtime.getSelection(),
        60,
        MAX_SELECTION_BYTES,
      );
      recentTail = rawTail || null;
      selectionText = rawSelection || null;
    }

    return {
      sessionId: item.sessionId,
      hostId: item.host.id,
      hostName: item.host.name,
      addressLabel,
      status: item.status,
      attempt: item.attempt,
      epoch: item.epoch ?? null,
      paneId,
      cwd,
      shellKind,
      recentTail,
      selectionText,
    };
  });

  const activeSftpConnections = sftpManager
    .getSnapshot()
    .filter(conn => isSftpConnectionActive(conn));
  const preferredSftp =
    (activeSnapshot
      ? activeSftpConnections.find(
          conn => conn.host.id === activeSnapshot.host.id && conn.ready,
        )
      : undefined) ??
    activeSftpConnections.find(conn => conn.ready) ??
    activeSftpConnections[0];

  const sftpViews: SyncedSftpView[] = activeSftpConnections.map(conn => ({
    jobId: conn.jobId,
    hostId: conn.host.id,
    hostName: conn.host.name,
    remotePath: conn.path || "/",
    ready: conn.ready,
    cachedEntries: conn.entries.slice(0, 256).map(entry => ({
      name: entry.name,
      kind: entry.kind,
      size: entry.size,
      modified: entry.modified,
    })),
    cachedDirectories: (conn.directories ?? []).slice(0, 16).map(dir => ({
      path: dir.path,
      entries: dir.entries.slice(0, 256).map(entry => ({
        name: entry.name,
        kind: entry.kind,
        size: entry.size,
        modified: entry.modified,
      })),
    })),
  }));

  return {
    activeSessionId,
    contextAttached,
    sessions,
    activeSftpJobId: preferredSftp?.jobId ?? null,
    sftpViews,
  };
}

export interface SuTermSuDexBridge {
  client: SuDexClient;
  syncWorkbenchNow: (overrideContextAttached?: boolean) => Promise<void>;
  bindTailResponder: () => () => void;
}

export function createSuTermSuDexBridge(
  getSource: () => WorkbenchContextSource,
): SuTermSuDexBridge {
  if (!isTauriEnvironment()) {
    return {
      client: createInMemorySuDexClient(),
      syncWorkbenchNow: async () => undefined,
      bindTailResponder: () => () => undefined,
    };
  }

  const syncWorkbenchNow = async (overrideContextAttached?: boolean): Promise<void> => {
    const base = getSource();
    const context = buildSyncedWorkbenchContext({
      ...base,
      contextAttached:
        typeof overrideContextAttached === "boolean"
          ? overrideContextAttached
          : base.contextAttached,
    });
    try {
      await invoke<void>("sudex_sync_workbench_context", { context });
    } catch {
      // Non-fatal during window teardown or mock initialization.
    }
  };

  const bindTailResponder = (): (() => void) => {
    let disposed = false;
    let unlistenFn: (() => void) | null = null;

    void (async () => {
      try {
        const unlisten = await listen<TerminalTailRequestPayload>(
          "sudex://request-terminal-tail",
          event => {
            const payload = event.payload;
            const { sessionManager } = getSource();
            const runtime = sessionManager.get(payload.sessionId);
            const snap = runtime?.getSnapshot();
            const paneId = runtime?.getActivePaneId() ?? null;
            const currentAttempt = snap?.attempt ?? null;
            const currentEpoch = snap?.epoch ?? null;
            const generationMatches =
              Boolean(runtime && snap && snap.attempt >= 0) &&
              currentAttempt === payload.attempt &&
              currentEpoch === (payload.epoch ?? null) &&
              paneId === (payload.paneId ?? null);

            const maxLines = Math.max(1, Math.min(MAX_TAIL_LINES, payload.maxLines || 80));
            const recentTail =
              generationMatches && runtime
                ? sanitizeClientTerminalExcerpt(
                    runtime.readAssistantTail(),
                    maxLines,
                    MAX_TAIL_BYTES,
                  ) || null
                : null;
            const selectionText =
              generationMatches && runtime
                ? sanitizeClientTerminalExcerpt(
                    runtime.getSelection(),
                    60,
                    MAX_SELECTION_BYTES,
                  ) || null
                : null;
            const response: TerminalTailResponseInput = {
              requestId: payload.requestId,
              sessionId: payload.sessionId,
              attempt: currentAttempt,
              epoch: currentEpoch,
              paneId,
              recentTail,
              selectionText,
              cwd: generationMatches ? snap?.shellIntegration?.cwd ?? null : null,
              shellKind: generationMatches
                ? runtime?.getPaneShellKind(paneId ?? undefined) ??
                  snap?.shellKind ??
                  snap?.knownShellKind ??
                  null
                : null,
            };
            void invoke<void>("sudex_provide_terminal_tail", { response }).catch(
              () => undefined,
            );
          },
        );
        if (disposed) {
          unlisten();
          return;
        }
        unlistenFn = unlisten;
      } catch {
        // Ignore if event bridge is unavailable.
      }
    })();

    return () => {
      disposed = true;
      if (unlistenFn) {
        unlistenFn();
        unlistenFn = null;
      }
    };
  };

  const client: SuDexClient = {
    listThreads() {
      return invoke<ThreadSummary[]>("sudex_list_threads");
    },
    historyOverview() {
      return invoke<HistoryOverview>("sudex_history_overview");
    },
    searchHistory(query: string) {
      return invoke<HistorySearchResult>("sudex_search_history", { query });
    },
    createThread(input: CreateThreadInput = {}) {
      return invoke<ThreadSnapshot>("sudex_create_thread", { input });
    },
    openThread(threadId: string) {
      return invoke<ThreadSnapshot>("sudex_open_thread", { threadId });
    },
    deleteThread(threadId: string) {
      return invoke<void>("sudex_delete_thread", { threadId });
    },
    async startTurn(input: StartTurnInput) {
      const hasContext = Boolean(input.contextLabel && input.contextLabel.trim());
      await syncWorkbenchNow(hasContext);
      return invoke<StartTurnOutcome>("sudex_start_turn", { input });
    },
    interruptTurn(threadId: string) {
      return invoke<ThreadSnapshot>("sudex_interrupt_turn", { threadId });
    },
    respondApproval(input: RespondApprovalInput) {
      return invoke<ThreadSnapshot>("sudex_respond_approval", { input });
    },
    getWorkspace() {
      return invoke<WorkspaceInfo>("sudex_get_workspace");
    },
    setWorkspace(input: SetWorkspaceInput) {
      return invoke<WorkspaceInfo>("sudex_set_workspace", { input });
    },
    selectModel(input: SelectModelInput) {
      return invoke<SelectModelResult>("sudex_select_model", { input });
    },
    grantExternalDestination(providerId: string) {
      return invoke<ProviderProfile>("sudex_grant_external_destination", {
        providerId,
      });
    },
    listProviders() {
      return invoke<ProviderProfile[]>("sudex_list_providers");
    },
    saveProvider(input: SaveProviderInput) {
      return invoke<ProviderProfile>("sudex_save_provider", { input });
    },
    deleteProvider(providerId: string) {
      return invoke<void>("sudex_delete_provider", { providerId });
    },
    testProvider(providerId: string) {
      return invoke<ProviderTestResult>("sudex_test_provider", { providerId });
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
        const unlisten = await listen<RuntimeEvent>("sudex://runtime-event", event => {
          sequencer.pushLive(event.payload);
        });
        if (disposed) {
          unlisten();
          return;
        }
        unlistenFn = unlisten;

        if (typeof options.afterSeq === "number") {
          try {
            const missed = await invoke<RuntimeEvent[]>("sudex_events_after", {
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
        if (unlistenFn) {
          unlistenFn();
          unlistenFn = null;
        }
      };
    },
  };

  return {
    client,
    syncWorkbenchNow,
    bindTailResponder,
  };
}
