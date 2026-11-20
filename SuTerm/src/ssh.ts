import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { readHostStorage } from "./host-storage";
import type { Host, SshConfigHost } from "./hosts";
import { localSshShells, type DetectedLocalSshShell, type LocalSshShell } from "./session-source";
import type { ManagedSession } from "./session-recovery";

export type SshStatus = "connecting" | "running" | "connected" | "disconnected" | "error";

export function isSessionActive(status: SshStatus | undefined): boolean {
  return status === "running" || status === "connected";
}

export interface SshEnvironment {
  available: boolean;
  sshDirectory: string | null;
  keys: Array<{ name: string; path: string }>;
  message: string;
  configPath: string | null;
  explicitConfigPath?: string | null;
  hosts: SshConfigHost[];
  configMessage: string;
  configComplete?: boolean;
  configRevision?: string;
  configTargetRevisions?: Record<string,string>;
  configSourceDigests?: Record<string,string>;
}

export interface ConfigSnapshot {
  path: string | null;
  hosts: SshConfigHost[];
  message: string;
  complete: boolean;
  revision: string;
  writable: boolean;
  targetRevisions?: Record<string,string>;
  originalNameTargets?: string[];
  sourceDigests?: Record<string,string>;
}

export function configEnvironment(previous: SshEnvironment, config: ConfigSnapshot): SshEnvironment {
  return {...previous, configPath: config.path, hosts: config.hosts, configMessage: config.message,
    configComplete: config.complete, configRevision: config.revision,configTargetRevisions: config.targetRevisions,configSourceDigests:config.sourceDigests};
}

export type SshEvent =
  | { type: "localShellInfo"; shellVersion: string }
  | { type: "data"; data: number[]; sequence?: number; origin?: "remote" | "localCommand" | "localShell" }
  | { type: "transport"; transportId: string; epoch: string; channelId: number; pid: number; backend: "raw"; securityContext?: string; effectiveConfig?: Record<string, string[]> }
  | { type: "status"; status: SshStatus; phase?: "process" | "authenticated" | "session-ready" | "shared-channel" | "transport-lost" | "local-command"; message?: string; windowsPty?: { backend: "conpty"; buildNumber?: number } };

export interface SharedAuthPrompt {
  transportId: string;
  epoch: string;
  promptId: string;
  text: string;
  target: string;
  canRememberPassword?: boolean;
  waitingConsumers: string[];
  consumerLabels: Record<string, string>;
  waitingToolJobIds?: string[];
}

export function newSharedConnectionGeneration(hostId: string): Promise<string> { return invoke("ssh_shared_new_generation", { hostId }); }

export function sharedAuthState(): Promise<SharedAuthPrompt[]> { return invoke("ssh_shared_auth_state"); }
export function sharedAuthRespond(transportId: string, promptId: string, response: string, rememberPassword = false): Promise<void> {
  return invoke("ssh_shared_auth_respond", { transportId, promptId, response, rememberPassword });
}
export function sharedAuthCancel(transportId: string): Promise<void> { return invoke("ssh_shared_auth_cancel", { transportId }); }

export function sharedAuthCancelConsumer(transportId: string, consumerId: string): Promise<SharedAuthPrompt[]> {
  return invoke("ssh_shared_auth_cancel_consumer", { transportId, consumerId });
}

export interface SavedSshPassword {
  id: string;
  host: string;
  port: number;
  user: string;
}

export function listSavedSshPasswords(): Promise<SavedSshPassword[]> {
  return invoke("ssh_saved_passwords_list");
}

export function forgetSavedSshPassword(id: string): Promise<void> {
  return invoke("ssh_saved_password_forget", { id });
}

export const desktopRequiredMessage = "真实 SSH 连接需要使用 SuTerm 桌面应用。";

export function isDesktop(): boolean {
  return isTauri();
}

export function configTargets(): string[] {
  return [...new Set(readHostStorage().hosts.filter(host=>!host.removed && (host.auth ?? "default") === "default").map(host=>host.sshAlias ?? host.address))].sort();
}

export async function getSshEnvironment(): Promise<SshEnvironment> {
  if (!isDesktop()) {
    return {
      available: false, sshDirectory: null, keys: [], message: desktopRequiredMessage,
      configPath: null, hosts: [], configMessage: "", configComplete: false,
    };
  }
  return invoke<SshEnvironment>("ssh_environment",{targets:configTargets()});
}

export interface LocalSshShellAvailability {
  id: DetectedLocalSshShell;
  available: boolean;
  reason?: string;
}

export async function getLocalSshShells(): Promise<LocalSshShellAvailability[]> {
  if (!isDesktop()) return localSshShells.map(id => ({ id, available: false, reason: "需要 Windows 桌面应用" }));
  const options = await invoke<Array<{ id: string; available: boolean; reason?: string }>>("ssh_local_shells");
  if (!Array.isArray(options)) throw new Error("无法读取本机终端列表");
  return localSshShells.map(id => {
    const option = options.find(option => option?.id === id);
    const available = option?.available === true;
    return { id, available, ...(!available ? { reason: option?.reason || "未检测到可启动的终端" } : {}) };
  });
}

export async function connectSsh(options: {
  sessionId: string;
  host: Host;
  commonKeyPath: string | null;
  managedSession?: ManagedSession;
  expectedConfigRevision?: string;
  expectedSecurityContext?: string;
  localShell?: LocalSshShell;
  cols: number;
  rows: number;
  onEvent: (event: SshEvent) => void;
}): Promise<void> {
  if (!isDesktop()) throw new Error(desktopRequiredMessage);
  const onEvent = new Channel<SshEvent>();
  onEvent.onmessage = options.onEvent;
  const { onEvent: _callback, ...connection } = options;
  return invoke("ssh_connect", { ...connection, onEvent });
}

export async function startLocalShell(options: {
  sessionId: string; cols: number; rows: number; localShell?: LocalSshShell; onEvent: (event: SshEvent) => void;
}): Promise<void> {
  if (!isDesktop()) throw new Error("本地终端需要使用 Windows 桌面应用。");
  const onEvent = new Channel<SshEvent>();
  onEvent.onmessage = options.onEvent;
  const { sessionId, cols, rows, localShell } = options;
  return invoke("local_powershell_connect", { sessionId, cols, rows, ...(localShell ? { shell: localShell } : {}), onEvent });
}

export function writeSsh(sessionId: string, data: string | Uint8Array, localCommandOnly = false): Promise<void> {
  return invoke("ssh_write", { sessionId, data: typeof data === "string" ? data : Array.from(data), ...(localCommandOnly ? { localCommandOnly: true } : {}) });
}

export function ackSsh(sessionId: string, sequence: number): Promise<void> {
  return invoke("ssh_ack", { sessionId, sequence });
}

export function resizeSsh(sessionId: string, cols: number, rows: number): Promise<void> {
  return invoke("ssh_resize", { sessionId, cols, rows });
}

export function sendSshSignal(sessionId: string, signal: string): Promise<void> {
  return invoke("ssh_signal", { sessionId, signal });
}

export function sendSshBreak(sessionId: string, durationMs = 500): Promise<void> {
  return invoke("ssh_break", { sessionId, durationMs });
}

export function disconnectSsh(sessionId: string): Promise<void> {
  if (!isDesktop()) return Promise.resolve();
  return invoke("ssh_disconnect", { sessionId });
}

export interface SshConfigPreviewResult {
  requestId: string;
  input: string;
  arguments: string[];
  source: "managed-openssh-effective-config";
  clientVersion: string;
  resolvedAt: number;
  values: Record<string, string[]>;
  sources: Array<{path: string; sha256: string}>;
  warnings: string[];
  overrides?: Record<string, string>;
  overrideReason?: string;
}

export async function resolveSshConfig(requestId: string, host: Host, commonKeyPath: string | null): Promise<SshConfigPreviewResult> {
  if (!isDesktop()) throw new Error(desktopRequiredMessage);
  return invoke("ssh_resolve_config", { requestId, host, commonKeyPath });
}

export function cancelSshConfigPreview(requestId: string): Promise<void> {
  if (!isDesktop()) return Promise.resolve();
  return invoke("ssh_cancel_config_preview", { requestId });
}

export function sshConfigPreviewCurrent(requestId: string): Promise<boolean> {
  if (!isDesktop()) return Promise.resolve(false);
  return invoke("ssh_config_preview_current", { requestId });
}
