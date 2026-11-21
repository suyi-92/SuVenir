import { useEffect, useSyncExternalStore } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";

export type AssistantProxyMode = "system" | "local" | "direct";

export const assistantProxyLabels: Record<AssistantProxyMode, string> = {
  system: "系统代理",
  local: "本地 7890 (SOCKS5)",
  direct: "直连",
};

export interface AssistantProfile {
  id: string;
  name: string;
  endpoint: string;
  model: string;
  proxyMode?: AssistantProxyMode;
  revision: string;
  connectionRevision: string;
  hasKey: boolean;
}

export interface AssistantActivation {
  profileId: string;
  epoch: string;
}

export interface AssistantProfileCollection {
  profiles: AssistantProfile[];
  defaultId: string | null;
  active: AssistantActivation | null;
}

export interface AssistantModelQuery {
  id: string | null;
  endpoint: string;
  proxyMode?: AssistantProxyMode;
  expectedRevision: string | null;
  keyAction: "keep" | "replace" | "remove";
  apiKey?: string;
}

export interface AssistantConnectionProbe extends AssistantModelQuery {
  model: string;
}

export interface AssistantProfileUpdate extends AssistantConnectionProbe {
  name: string;
}

const listeners = new Set<() => void>();
let snapshot = { collection: { profiles: [], defaultId: null, active: null } as AssistantProfileCollection, loading: false, loaded: false, error: "" };
let pendingRead: Promise<void> | null = null;
let mutationQueue = Promise.resolve();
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

async function readNativeCollection(command: string, args?: Record<string, unknown>) {
  const collection = await invoke<AssistantProfileCollection | null>(command, args);
  if (!collection || !Array.isArray(collection.profiles)) throw new Error("无法读取助手配置列表。");
  return collection;
}

export function refreshAssistantProfiles() {
  if (!isTauri()) return Promise.resolve();
  if (pendingRead) return pendingRead;
  const version = writes;
  publish({ ...snapshot, loading: true, error: "" });
  pendingRead = readNativeCollection("assistant_profiles_get").then(collection => {
    loaded = true;
    if (writes === version) publish({ collection, loading: false, loaded: true, error: "" });
  }, reason => {
    loaded = true;
    if (writes === version) publish({ ...snapshot, loading: false, loaded: true, error: assistantErrorText(reason) });
  }).finally(() => { pendingRead = null; });
  return pendingRead;
}

export function useAssistantProfiles(enabled = true) {
  const state = useSyncExternalStore(subscribe, getSnapshot);
  useEffect(() => { if (enabled && !loaded) void refreshAssistantProfiles(); }, [enabled]);
  return state;
}

function updateCollection(command: string, args: Record<string, unknown>) {
  // Keep complete native snapshots in IPC submission order across Settings and the sidebar.
  const operation = mutationQueue.then(async () => {
    const collection = await readNativeCollection(command, args);
    writes++;
    loaded = true;
    publish({ collection, loading: false, loaded: true, error: "" });
    return collection;
  });
  mutationQueue = operation.then(() => undefined, () => undefined);
  return operation;
}

export function saveAssistantProfile(profile: AssistantProfileUpdate) {
  return updateCollection("assistant_profile_save", { profile });
}

export function setDefaultAssistantProfile(profileId: string, expectedRevision: string) {
  return updateCollection("assistant_profile_set_default", { profileId, expectedRevision });
}

export function deleteAssistantProfile(profileId: string, expectedRevision: string) {
  return updateCollection("assistant_profile_delete", { profileId, expectedRevision });
}

export function activateAssistantProfile(profileId: string) {
  return updateCollection("assistant_profile_activate", { profileId });
}

export function testAssistantProfile(input: AssistantConnectionProbe) {
  return invoke<void>("assistant_profile_test", { input });
}

export function queryAssistantModels(input: AssistantModelQuery) {
  return invoke<string[]>("assistant_profile_models", { input });
}
