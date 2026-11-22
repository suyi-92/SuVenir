import { useEffect, useSyncExternalStore } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { uint8ArrayToBase64 } from "./ai-assistant";
import { assistantErrorText } from "./assistant-profile";

export { uint8ArrayToBase64 };

export interface AssistantKnowledgeDocumentSummary {
  id: string;
  title: string;
  fileName: string;
  fileType: string;
  enabled: boolean;
  charCount: number;
  chunkCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface AssistantKnowledgeDocumentDetail {
  summary: AssistantKnowledgeDocumentSummary;
  content: string;
  truncated: boolean;
}

export interface AssistantKnowledgeStatus {
  autoRag: boolean;
  documentCount: number;
  enabledCount: number;
  chunkCount: number;
  databaseBytes: number;
  budgetBytes: number;
  documents: AssistantKnowledgeDocumentSummary[];
}

export interface AssistantKnowledgeImportResult {
  document: AssistantKnowledgeDocumentSummary;
  status: AssistantKnowledgeStatus;
}

export interface AssistantKnowledgeHit {
  chunkId: number;
  docId: string;
  docTitle: string;
  fileName: string;
  fileType: string;
  chunkIndex: number;
  sectionTitle: string;
  snippet: string;
  score: number;
}

export interface AssistantExtractedAttachment {
  label: string;
  fileType: string;
  text: string;
  sourceNote?: string;
}

const defaultStatus: AssistantKnowledgeStatus = {
  autoRag: true,
  documentCount: 0,
  enabledCount: 0,
  chunkCount: 0,
  databaseBytes: 0,
  budgetBytes: 64 * 1024 * 1024,
  documents: [],
};

const listeners = new Set<() => void>();
let snapshot = {
  status: defaultStatus,
  loading: false,
  loaded: false,
  error: "",
};
let pendingRead: Promise<void> | null = null;
let mutationQueue = Promise.resolve();
let loaded = false;
let writes = 0;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function getSnapshot() {
  return snapshot;
}

function publish(next: typeof snapshot) {
  snapshot = next;
  for (const listener of listeners) listener();
}

export function refreshAssistantKnowledge() {
  if (!isTauri()) return Promise.resolve();
  if (pendingRead) return pendingRead;
  const version = writes;
  publish({ ...snapshot, loading: true, error: "" });
  pendingRead = invoke<AssistantKnowledgeStatus | null>("assistant_knowledge_status")
    .then(
      status => {
        loaded = true;
        const safeStatus = status && typeof status === "object" ? status : defaultStatus;
        if (writes === version) publish({ status: safeStatus, loading: false, loaded: true, error: "" });
      },
      reason => {
        loaded = true;
        if (writes === version) {
          publish({ ...snapshot, loading: false, loaded: true, error: assistantErrorText(reason) });
        }
      },
    )
    .finally(() => {
      pendingRead = null;
    });
  return pendingRead;
}

export function useAssistantKnowledge(enabled = true) {
  const state = useSyncExternalStore(subscribe, getSnapshot);
  useEffect(() => {
    if (enabled && !loaded) void refreshAssistantKnowledge();
  }, [enabled]);
  return state;
}

function mutateStatus(operationFn: () => Promise<AssistantKnowledgeStatus>) {
  const op = mutationQueue.then(async () => {
    const status = await operationFn();
    writes++;
    loaded = true;
    publish({ status, loading: false, loaded: true, error: "" });
    return status;
  });
  mutationQueue = op.then(() => undefined, () => undefined);
  return op;
}

export function setAssistantKnowledgeAutoRag(autoRag: boolean) {
  return mutateStatus(() =>
    invoke<AssistantKnowledgeStatus>("assistant_knowledge_settings_update", { autoRag }),
  );
}

export async function importAssistantKnowledgeFile(input: {
  fileName: string;
  bytes: Uint8Array;
  title?: string;
}) {
  const bytesBase64 = uint8ArrayToBase64(input.bytes);
  const op = mutationQueue.then(async () => {
    const result = await invoke<AssistantKnowledgeImportResult>("assistant_knowledge_import_file", {
      input: {
        fileName: input.fileName,
        bytesBase64,
        ...(input.title ? { title: input.title } : {}),
      },
    });
    writes++;
    loaded = true;
    publish({ status: result.status, loading: false, loaded: true, error: "" });
    return result;
  });
  mutationQueue = op.then(() => undefined, () => undefined);
  return op;
}

export async function saveAssistantKnowledgeNote(input: {
  id?: string | null;
  title: string;
  content: string;
}) {
  const op = mutationQueue.then(async () => {
    const result = await invoke<AssistantKnowledgeImportResult>("assistant_knowledge_save_note", {
      input: {
        ...(input.id ? { id: input.id } : {}),
        title: input.title,
        content: input.content,
      },
    });
    writes++;
    loaded = true;
    publish({ status: result.status, loading: false, loaded: true, error: "" });
    return result;
  });
  mutationQueue = op.then(() => undefined, () => undefined);
  return op;
}

export function getAssistantKnowledgeDocument(docId: string, maxChars?: number) {
  return invoke<AssistantKnowledgeDocumentDetail | null>("assistant_knowledge_get_document", {
    docId,
    ...(maxChars !== undefined ? { maxChars } : {}),
  });
}

export function toggleAssistantKnowledgeDocument(docId: string, enabled: boolean) {
  return mutateStatus(() =>
    invoke<AssistantKnowledgeStatus>("assistant_knowledge_toggle_document", { docId, enabled }),
  );
}

export function deleteAssistantKnowledgeDocument(docId: string) {
  return mutateStatus(() =>
    invoke<AssistantKnowledgeStatus>("assistant_knowledge_delete_document", { docId }),
  );
}

export function clearAssistantKnowledge() {
  return mutateStatus(() =>
    invoke<AssistantKnowledgeStatus>("assistant_knowledge_clear"),
  );
}

export function searchAssistantKnowledge(query: string, topK = 5, docId?: string) {
  return invoke<AssistantKnowledgeHit[]>("assistant_knowledge_search", {
    input: {
      query,
      topK,
      ...(docId ? { docId } : {}),
    },
  });
}

export function extractAssistantDocumentAttachment(fileName: string, bytes: Uint8Array) {
  return invoke<AssistantExtractedAttachment>("assistant_knowledge_extract_attachment", {
    fileName,
    bytesBase64: uint8ArrayToBase64(bytes),
  });
}
