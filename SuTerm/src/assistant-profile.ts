import { useEffect, useSyncExternalStore } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";

export interface AssistantProfile {
  endpoint: string;
  model: string;
  revision: string;
  hasKey: boolean;
}

export interface AssistantProfileUpdate {
  endpoint: string;
  model: string;
  expectedRevision: string | null;
  keyAction: "keep" | "replace" | "remove";
  apiKey?: string;
}

export type AssistantModelQuery = Omit<AssistantProfileUpdate, "model">;

const listeners = new Set<() => void>();
let snapshot: { profile: AssistantProfile | null; loading: boolean; error: string } = { profile: null, loading: false, error: "" };
let pendingRead: Promise<void> | null = null;
let loaded = false;
let writes = 0;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function getSnapshot() { return snapshot; }

function publish(next: typeof snapshot) {
  snapshot = next;
  for (const listener of listeners) listener();
}

export function assistantErrorText(reason: unknown) {
  return reason instanceof Error ? reason.message : typeof reason === "string" ? reason : "助手操作未完成。";
}

export function refreshAssistantProfile() {
  if (!isTauri()) return Promise.resolve();
  if (pendingRead) return pendingRead;
  const version = writes;
  publish({ ...snapshot, loading: true, error: "" });
  pendingRead = invoke<AssistantProfile | null>("assistant_profile_get").then(profile => {
    if (writes === version) publish({ profile, loading: false, error: "" });
  }, reason => {
    if (writes === version) publish({ ...snapshot, loading: false, error: assistantErrorText(reason) });
  }).finally(() => { pendingRead = null; loaded = true; });
  return pendingRead;
}

export function useAssistantProfile(enabled = true) {
  const state = useSyncExternalStore(subscribe, getSnapshot);
  useEffect(() => { if (enabled && !loaded) void refreshAssistantProfile(); }, [enabled]);
  return state;
}

export async function saveAssistantProfile(profile: AssistantProfileUpdate) {
  const saved = await invoke<AssistantProfile>("assistant_profile_save", { profile });
  writes++;
  loaded = true;
  publish({ profile: saved, loading: false, error: "" });
  return saved;
}

export function testAssistantProfile(revision: string) {
  return invoke<void>("assistant_profile_test", { revision });
}

export function queryAssistantModels(input: AssistantModelQuery) {
  return invoke<string[]>("assistant_profile_models", { input });
}
