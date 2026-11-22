import { useEffect, useSyncExternalStore } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import type { CustomSlashTemplateItem } from "./ai-assistant";
import { assistantErrorText } from "./assistant-profile";

export type { CustomSlashTemplateItem };

export interface UserMemoryItem {
  id: string;
  content: string;
  enabled: boolean;
  updatedAt: number;
}

export interface AssistantMemorySnapshot {
  memoryEnabled: boolean;
  memories: UserMemoryItem[];
  templates: CustomSlashTemplateItem[];
}

export const defaultAssistantMemorySnapshot: AssistantMemorySnapshot = {
  memoryEnabled: true,
  memories: [],
  templates: [],
};

function normalizeMemorySnapshot(raw: unknown): AssistantMemorySnapshot {
  if (!raw || typeof raw !== "object") {
    return defaultAssistantMemorySnapshot;
  }
  const record = raw as Record<string, unknown>;
  const memories = Array.isArray(record.memories)
    ? record.memories
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
        .map(item => ({
          id: typeof item.id === "string" ? item.id : "",
          content: typeof item.content === "string" ? item.content : "",
          enabled: typeof item.enabled === "boolean" ? item.enabled : true,
          updatedAt: typeof item.updatedAt === "number" ? item.updatedAt : 0,
        }))
        .filter(item => Boolean(item.id && item.content))
    : [];
  const templates = Array.isArray(record.templates)
    ? record.templates
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
        .map(item => ({
          id: typeof item.id === "string" ? item.id : "",
          command: typeof item.command === "string" ? item.command : "",
          title: typeof item.title === "string" ? item.title : "",
          description: typeof item.description === "string" ? item.description : "",
          prompt: typeof item.prompt === "string" ? item.prompt : "",
          updatedAt: typeof item.updatedAt === "number" ? item.updatedAt : 0,
        }))
        .filter(item => Boolean(item.id && item.command && item.title && item.prompt))
    : [];
  return {
    memoryEnabled: typeof record.memoryEnabled === "boolean" ? record.memoryEnabled : true,
    memories,
    templates,
  };
}

const listeners = new Set<() => void>();
let stateSnapshot = {
  snapshot: defaultAssistantMemorySnapshot,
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
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot() {
  return stateSnapshot;
}

function publish(next: typeof stateSnapshot) {
  stateSnapshot = next;
  for (const listener of listeners) listener();
}

export function refreshAssistantMemory() {
  if (!isTauri()) return Promise.resolve();
  if (pendingRead) return pendingRead;
  const version = writes;
  publish({ ...stateSnapshot, loading: true, error: "" });
  pendingRead = invoke<unknown>("assistant_memory_get")
    .then(
      raw => {
        loaded = true;
        if (writes === version) {
          publish({
            snapshot: normalizeMemorySnapshot(raw),
            loading: false,
            loaded: true,
            error: "",
          });
        }
      },
      reason => {
        loaded = true;
        if (writes === version) {
          publish({
            ...stateSnapshot,
            loading: false,
            loaded: true,
            error: assistantErrorText(reason),
          });
        }
      },
    )
    .finally(() => {
      pendingRead = null;
    });
  return pendingRead;
}

export function useAssistantMemory(enabled = true) {
  const state = useSyncExternalStore(subscribe, getSnapshot);
  useEffect(() => {
    if (enabled && !loaded) void refreshAssistantMemory();
  }, [enabled]);
  return state;
}

function mutateMemorySnapshot(operationFn: () => Promise<unknown>) {
  const op = mutationQueue.then(async () => {
    const raw = await operationFn();
    if (!raw || typeof raw !== "object") {
      throw new Error("无法保存长期偏好与快捷模板。");
    }
    const next = normalizeMemorySnapshot(raw);
    writes++;
    loaded = true;
    publish({ snapshot: next, loading: false, loaded: true, error: "" });
    return next;
  });
  mutationQueue = op.then(() => undefined, () => undefined);
  return op;
}

export function setAssistantMemoryEnabled(enabled: boolean) {
  return mutateMemorySnapshot(() =>
    invoke<unknown>("assistant_memory_set_enabled", { enabled }),
  );
}

export function saveAssistantMemoryItem(input: {
  id?: string | null;
  content: string;
  enabled: boolean;
}) {
  return mutateMemorySnapshot(() =>
    invoke<unknown>("assistant_memory_save_item", {
      input: {
        ...(input.id ? { id: input.id } : {}),
        content: input.content,
        enabled: input.enabled,
      },
    }),
  );
}

export function deleteAssistantMemoryItem(id: string) {
  return mutateMemorySnapshot(() =>
    invoke<unknown>("assistant_memory_delete_item", { id }),
  );
}

export function clearAssistantMemoryItems() {
  return mutateMemorySnapshot(() =>
    invoke<unknown>("assistant_memory_clear_items"),
  );
}

export function saveAssistantSlashTemplate(input: {
  id?: string | null;
  command: string;
  title: string;
  description?: string;
  prompt: string;
}) {
  return mutateMemorySnapshot(() =>
    invoke<unknown>("assistant_slash_template_save", {
      input: {
        ...(input.id ? { id: input.id } : {}),
        command: input.command,
        title: input.title,
        ...(input.description !== undefined ? { description: input.description } : {}),
        prompt: input.prompt,
      },
    }),
  );
}

export function deleteAssistantSlashTemplate(id: string) {
  return mutateMemorySnapshot(() =>
    invoke<unknown>("assistant_slash_template_delete", { id }),
  );
}
