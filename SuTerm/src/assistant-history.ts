import { useEffect, useSyncExternalStore } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { assistantErrorText } from "./assistant-profile";
import type { AssistantAttachmentKind } from "./ai-assistant";
import type {
  AssistantStoredSubagentBoard,
  AssistantStoredSubagentTask,
} from "./assistant-multi-agent";

export type { AssistantStoredSubagentBoard, AssistantStoredSubagentTask };

export interface AssistantHistoryStatus {
  enabled: boolean;
  retentionDays: number;
  sessionCount: number;
  databaseBytes: number;
  budgetBytes: number;
}

export interface AssistantHistorySessionSummary {
  id: string;
  title: string;
  profileId: string;
  turnCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface AssistantToolAuditEntry {
  id: string;
  summary: string;
  tone: "neutral" | "success" | "warning";
  command?: string;
}

export interface AssistantStoredTurn {
  id: string;
  question: string;
  answer: string;
  outcome: "complete" | "stopped" | "failed";
  truncated: boolean;
  profileId: string;
  profileRevision: string;
  attachedTerminal: boolean;
  attachmentKind: AssistantAttachmentKind | null;
  attachmentLabel: string | null;
  toolAudit?: AssistantToolAuditEntry[];
  subagentBoard?: AssistantStoredSubagentBoard;
  createdAt: number;
}

export interface AssistantHistorySessionDetail {
  summary: AssistantHistorySessionSummary;
  turns: AssistantStoredTurn[];
}

export interface RecordAssistantTurnInput {
  sessionId: string;
  turnId: string;
  titleHint?: string;
  question: string;
  answer: string;
  outcome: "complete" | "stopped" | "failed";
  truncated: boolean;
  profileId: string;
  profileRevision: string;
  attachedTerminal: boolean;
  attachmentKind?: AssistantAttachmentKind | null;
  attachmentLabel?: string | null;
  toolAudit?: AssistantToolAuditEntry[];
  subagentBoard?: AssistantStoredSubagentBoard;
}

const defaultStatus: AssistantHistoryStatus = {
  enabled: true,
  retentionDays: 30,
  sessionCount: 0,
  databaseBytes: 0,
  budgetBytes: 32 * 1024 * 1024,
};

interface HistoryStoreSnapshot {
  status: AssistantHistoryStatus;
  loading: boolean;
  error: string;
  revision: number;
  clearedVersion: number;
}

const listeners = new Set<() => void>();
let snapshot: HistoryStoreSnapshot = { status: defaultStatus, loading: false, error: "", revision: 0, clearedVersion: 0 };
let pendingStatus: Promise<void> | null = null;
let mutationQueue: Promise<unknown> = Promise.resolve();
let loaded = false;
let writes = 0;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function getSnapshot() {
  return snapshot;
}

function publish(next: HistoryStoreSnapshot) {
  snapshot = next;
  for (const listener of listeners) listener();
}

function enqueueMutation<T>(work: () => Promise<T>): Promise<T> {
  const operation = mutationQueue.then(work, work);
  mutationQueue = operation.then(() => undefined, () => undefined);
  return operation;
}

export function refreshAssistantHistoryStatus() {
  if (!isTauri()) return Promise.resolve();
  if (pendingStatus) return pendingStatus;
  const version = writes;
  publish({ ...snapshot, loading: true, error: "" });
  let stale = false;
  pendingStatus = invoke<AssistantHistoryStatus>("assistant_history_status").then(status => {
    if (writes === version) {
      publish({ ...snapshot, status, loading: false, error: "" });
    } else {
      stale = true;
      publish({ ...snapshot, loading: false });
    }
  }, reason => {
    if (writes === version) {
      publish({ ...snapshot, loading: false, error: assistantErrorText(reason) });
    } else {
      stale = true;
      publish({ ...snapshot, loading: false });
    }
  }).finally(() => {
    pendingStatus = null;
    loaded = true;
    if (stale) void refreshAssistantHistoryStatus();
  });
  return pendingStatus;
}

export function useAssistantHistoryStatus(enabled = true) {
  const state = useSyncExternalStore(subscribe, getSnapshot);
  useEffect(() => {
    if (enabled && !loaded) void refreshAssistantHistoryStatus();
  }, [enabled]);
  return state;
}

export function updateAssistantHistorySettings(settings: { enabled: boolean; retentionDays?: number }) {
  return enqueueMutation(async () => {
    const status = await invoke<AssistantHistoryStatus>("assistant_history_settings_update", { settings });
    writes++;
    loaded = true;
    publish({ ...snapshot, status, loading: false, error: "", revision: snapshot.revision + 1 });
    return status;
  });
}

export function retryAssistantHistory() {
  return enqueueMutation(async () => {
    const status = await invoke<AssistantHistoryStatus>("assistant_history_retry");
    writes++;
    loaded = true;
    publish({ ...snapshot, status, loading: false, error: "", revision: snapshot.revision + 1 });
    return status;
  });
}

export async function listAssistantHistory(limit = 100) {
  return invoke<AssistantHistorySessionSummary[]>("assistant_history_list", { limit });
}

export async function getAssistantHistorySession(sessionId: string) {
  return invoke<AssistantHistorySessionDetail | null>("assistant_history_get", { sessionId });
}

export function recordAssistantHistoryTurn(input: RecordAssistantTurnInput) {
  return enqueueMutation(async () => {
    const saved = await invoke<boolean>("assistant_history_record_turn", { input });
    if (saved) {
      writes++;
      publish({ ...snapshot, loading: false, revision: snapshot.revision + 1 });
      void refreshAssistantHistoryStatus();
    }
    return saved;
  });
}

export function renameAssistantHistorySession(sessionId: string, title: string) {
  return enqueueMutation(async () => {
    const updated = await invoke<AssistantHistorySessionSummary>("assistant_history_rename", { sessionId, title });
    writes++;
    publish({ ...snapshot, loading: false, revision: snapshot.revision + 1 });
    return updated;
  });
}

export function deleteAssistantHistorySession(sessionId: string) {
  return enqueueMutation(async () => {
    await invoke<void>("assistant_history_delete", { sessionId });
    writes++;
    publish({
      ...snapshot,
      loading: false,
      status: { ...snapshot.status, sessionCount: Math.max(0, snapshot.status.sessionCount - 1) },
      revision: snapshot.revision + 1,
    });
    void refreshAssistantHistoryStatus();
  });
}

export function clearAssistantHistory() {
  return enqueueMutation(async () => {
    await invoke<void>("assistant_history_clear");
    writes++;
    loaded = true;
    publish({
      ...snapshot,
      status: { ...snapshot.status, sessionCount: 0 },
      loading: false,
      error: "",
      revision: snapshot.revision + 1,
      clearedVersion: snapshot.clearedVersion + 1,
    });
    void refreshAssistantHistoryStatus();
  });
}

export function formatHistoryBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
