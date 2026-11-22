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
  embeddingEnabled: boolean;
  embeddingProfileId: string | null;
  embeddingModel: string;
  embeddedChunkCount: number;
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
  embeddingWarning?: string;
}

export interface AssistantKnowledgeRebuildResult {
  embeddedChunks: number;
  totalChunks: number;
  status: AssistantKnowledgeStatus;
}

export type AssistantKnowledgeMatchSource = "bm25" | "vector" | "hybrid";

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
  matchSource?: AssistantKnowledgeMatchSource;
}

export interface AssistantExtractedAttachment {
  label: string;
  fileType: string;
  text: string;
  sourceNote?: string;
}

const defaultStatus: AssistantKnowledgeStatus = {
  autoRag: true,
  embeddingEnabled: false,
  embeddingProfileId: null,
  embeddingModel: "",
  embeddedChunkCount: 0,
  documentCount: 0,
  enabledCount: 0,
  chunkCount: 0,
  databaseBytes: 0,
  budgetBytes: 64 * 1024 * 1024,
  documents: [],
};

function normalizeKnowledgeStatus(raw: Partial<AssistantKnowledgeStatus> | null | undefined): AssistantKnowledgeStatus {
  if (!raw || typeof raw !== "object") return defaultStatus;
  const rawProfileId = typeof raw.embeddingProfileId === "string" ? raw.embeddingProfileId.trim() : "";
  return {
    autoRag: typeof raw.autoRag === "boolean" ? raw.autoRag : defaultStatus.autoRag,
    embeddingEnabled: Boolean(raw.embeddingEnabled),
    embeddingProfileId: rawProfileId || null,
    embeddingModel: typeof raw.embeddingModel === "string" ? raw.embeddingModel : "",
    embeddedChunkCount: typeof raw.embeddedChunkCount === "number" && Number.isFinite(raw.embeddedChunkCount)
      ? Math.max(0, Math.trunc(raw.embeddedChunkCount))
      : 0,
    documentCount: typeof raw.documentCount === "number" ? raw.documentCount : 0,
    enabledCount: typeof raw.enabledCount === "number" ? raw.enabledCount : 0,
    chunkCount: typeof raw.chunkCount === "number" ? raw.chunkCount : 0,
    databaseBytes: typeof raw.databaseBytes === "number" ? raw.databaseBytes : 0,
    budgetBytes: typeof raw.budgetBytes === "number" ? raw.budgetBytes : defaultStatus.budgetBytes,
    documents: Array.isArray(raw.documents) ? raw.documents : [],
  };
}

const listeners = new Set<() => void>();
let snapshot = {
  status: defaultStatus,
  loading: false,
  rebuildingVectors: false,
  loaded: false,
  error: "",
};
let pendingRead: Promise<void> | null = null;
let mutationQueue = Promise.resolve();
let activeRebuilds = 0;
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
        const safeStatus = normalizeKnowledgeStatus(status);
        if (writes === version) {
          publish({ ...snapshot, status: safeStatus, loading: false, loaded: true, error: "" });
        }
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
    const raw = await operationFn();
    const status = normalizeKnowledgeStatus(raw);
    writes++;
    loaded = true;
    publish({ ...snapshot, status, loading: false, loaded: true, error: "" });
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

export function updateAssistantKnowledgeEmbeddingSettings(input: {
  embeddingEnabled: boolean;
  embeddingProfileId?: string | null;
  embeddingModel: string;
}) {
  const profileId = typeof input.embeddingProfileId === "string" ? input.embeddingProfileId.trim() : "";
  return mutateStatus(() =>
    invoke<AssistantKnowledgeStatus>("assistant_knowledge_embedding_settings_update", {
      input: {
        embeddingEnabled: Boolean(input.embeddingEnabled),
        embeddingProfileId: profileId || null,
        embeddingModel: input.embeddingModel,
      },
    }),
  );
}

export function rebuildAssistantKnowledgeEmbeddings(forceAll = false) {
  activeRebuilds++;
  publish({ ...snapshot, rebuildingVectors: true, error: "" });
  const op = mutationQueue.then(async () => {
    try {
      const result = await invoke<AssistantKnowledgeRebuildResult>("assistant_knowledge_rebuild_embeddings", {
        forceAll,
      });
      const status = normalizeKnowledgeStatus(result.status);
      writes++;
      loaded = true;
      activeRebuilds = Math.max(0, activeRebuilds - 1);
      publish({
        ...snapshot,
        status,
        loading: false,
        rebuildingVectors: activeRebuilds > 0,
        loaded: true,
        error: "",
      });
      return { ...result, status };
    } catch (reason) {
      activeRebuilds = Math.max(0, activeRebuilds - 1);
      publish({
        ...snapshot,
        rebuildingVectors: activeRebuilds > 0,
      });
      throw reason;
    }
  });
  mutationQueue = op.then(() => undefined, () => undefined);
  return op;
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
    const status = normalizeKnowledgeStatus(result.status);
    writes++;
    loaded = true;
    publish({ ...snapshot, status, loading: false, loaded: true, error: "" });
    return { ...result, status };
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
    const status = normalizeKnowledgeStatus(result.status);
    writes++;
    loaded = true;
    publish({ ...snapshot, status, loading: false, loaded: true, error: "" });
    return { ...result, status };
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
