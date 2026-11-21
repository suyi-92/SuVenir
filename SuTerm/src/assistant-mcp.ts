import { useEffect, useSyncExternalStore } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { assistantErrorText, type AssistantProxyMode } from "./assistant-profile";

export type AssistantMcpTransport = "stdio" | "http";

export interface AssistantMcpEnvEntry {
  key: string;
  value: string;
}

export interface AssistantMcpToolInfo {
  name: string;
  wireName: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

export interface AssistantMcpServer {
  id: string;
  name: string;
  enabled: boolean;
  transport: AssistantMcpTransport;
  command: string;
  args: string[];
  env: AssistantMcpEnvEntry[];
  endpoint: string;
  proxyMode: AssistantProxyMode;
  hasToken: boolean;
  revision: string;
  connectionRevision: string;
  tools: AssistantMcpToolInfo[];
}

export interface AssistantMcpServerCollection {
  servers: AssistantMcpServer[];
}

export interface AssistantMcpServerInput {
  id: string | null;
  name: string;
  enabled: boolean;
  transport: AssistantMcpTransport;
  command?: string;
  args?: string[];
  env?: AssistantMcpEnvEntry[];
  endpoint?: string;
  proxyMode?: AssistantProxyMode;
  expectedRevision: string | null;
  tokenAction?: "keep" | "replace" | "remove";
  bearerToken?: string;
}

export interface AssistantMcpProbeResult {
  serverInfoName?: string | null;
  protocolVersion: string;
  tools: AssistantMcpToolInfo[];
  persisted: boolean;
  servers?: AssistantMcpServer[] | null;
}

export interface AssistantMcpCallOutcome {
  serverId: string;
  serverName: string;
  toolName: string;
  isError: boolean;
  output: string;
  truncated: boolean;
}

const listeners = new Set<() => void>();
let snapshot = {
  servers: [] as AssistantMcpServer[],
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

async function readNativeServers(command: string, args?: Record<string, unknown>) {
  const collection = await invoke<AssistantMcpServerCollection | null>(command, args);
  if (!collection || !Array.isArray(collection.servers)) {
    throw new Error("无法读取 MCP 服务配置列表。");
  }
  return collection.servers;
}

export function refreshAssistantMcpServers() {
  if (!isTauri()) return Promise.resolve();
  if (pendingRead) return pendingRead;
  const version = writes;
  publish({ ...snapshot, loading: true, error: "" });
  pendingRead = readNativeServers("assistant_mcp_servers_get")
    .then(
      servers => {
        loaded = true;
        if (writes === version) publish({ servers, loading: false, loaded: true, error: "" });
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

export function useAssistantMcpServers(enabled = true) {
  const state = useSyncExternalStore(subscribe, getSnapshot);
  useEffect(() => {
    if (enabled && !loaded) void refreshAssistantMcpServers();
  }, [enabled]);
  return state;
}

function mutateServers(command: string, args: Record<string, unknown>) {
  const operation = mutationQueue.then(async () => {
    const servers = await readNativeServers(command, args);
    writes++;
    loaded = true;
    publish({ servers, loading: false, loaded: true, error: "" });
    return servers;
  });
  mutationQueue = operation.then(() => undefined, () => undefined);
  return operation;
}

export function saveAssistantMcpServer(server: AssistantMcpServerInput) {
  return mutateServers("assistant_mcp_server_save", { server });
}

export function deleteAssistantMcpServer(serverId: string, expectedRevision: string) {
  return mutateServers("assistant_mcp_server_delete", { serverId, expectedRevision });
}

export async function probeAssistantMcpServer(input: AssistantMcpServerInput) {
  const result = await invoke<AssistantMcpProbeResult>("assistant_mcp_server_probe", { input });
  if (result.persisted && Array.isArray(result.servers)) {
    writes++;
    loaded = true;
    publish({ servers: result.servers, loading: false, loaded: true, error: "" });
  }
  return result;
}

export function callAssistantMcpTool(request: {
  callId: string;
  serverId: string;
  toolName: string;
  arguments: Record<string, unknown>;
}) {
  return invoke<AssistantMcpCallOutcome>("assistant_mcp_call_tool", { request });
}

export function cancelAssistantMcpCall(callId: string) {
  return invoke<void>("assistant_mcp_cancel_call", { callId });
}

export function resolveAssistantMcpWireTool(
  servers: readonly AssistantMcpServer[],
  wireName: string,
): { server: AssistantMcpServer; tool: AssistantMcpToolInfo } | null {
  for (const server of servers) {
    if (!server.enabled) continue;
    const matched = server.tools.find(tool => tool.wireName === wireName);
    if (matched) {
      return { server, tool: matched };
    }
  }
  return null;
}
