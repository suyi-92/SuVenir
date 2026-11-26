import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { readHostStorage } from "./host-storage.ts";
import type { Host, SshConfigHost } from "./hosts.ts";
import { localSshShells, type DetectedLocalSshShell, type LocalSshShell } from "./session-source.ts";
import type { ManagedSession } from "./session-recovery.ts";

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

export type SshDataPayload = {
  dataBase64?: string;
  data?: number[] | Uint8Array;
};

export type SshEvent =
  | { type: "localShellInfo"; shellVersion: string }
  | ({ type: "data"; sequence?: number; origin?: "remote" | "localCommand" | "localShell" } & SshDataPayload)
  | { type: "transport"; transportId: string; epoch: string; channelId: number; pid: number; backend: "raw"; securityContext?: string; effectiveConfig?: Record<string, string[]> }
  | { type: "status"; status: SshStatus; phase?: "process" | "authenticated" | "session-ready" | "shared-channel" | "transport-lost" | "local-command"; message?: string; windowsPty?: { backend: "conpty"; buildNumber?: number } };

const BASE64_DECODE_TABLE = (() => {
  const table = new Uint8Array(256);
  table.fill(255);
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  for (let i = 0; i < alphabet.length; i++) {
    table[alphabet.charCodeAt(i)] = i;
  }
  return table;
})();

export function decodeBase64ToBytes(encoded: string): Uint8Array {
  const len = encoded.length;
  if (len === 0) return new Uint8Array(0);
  if ((len & 3) !== 0) {
    throw new Error("SSH 输出 Base64 长度无效");
  }
  let padding = 0;
  if (encoded.charCodeAt(len - 1) === 0x3d) {
    padding++;
    if (encoded.charCodeAt(len - 2) === 0x3d) padding++;
  }
  const outLen = (len >> 2) * 3 - padding;
  const out = new Uint8Array(outLen);
  const fullGroupsEnd = padding > 0 ? len - 4 : len;
  let inIdx = 0;
  let outIdx = 0;
  while (inIdx < fullGroupsEnd) {
    const c0 = encoded.charCodeAt(inIdx);
    const c1 = encoded.charCodeAt(inIdx + 1);
    const c2 = encoded.charCodeAt(inIdx + 2);
    const c3 = encoded.charCodeAt(inIdx + 3);
    const b0 = c0 < 256 ? BASE64_DECODE_TABLE[c0]! : 255;
    const b1 = c1 < 256 ? BASE64_DECODE_TABLE[c1]! : 255;
    const b2 = c2 < 256 ? BASE64_DECODE_TABLE[c2]! : 255;
    const b3 = c3 < 256 ? BASE64_DECODE_TABLE[c3]! : 255;
    if ((b0 | b1 | b2 | b3) === 255) {
      throw new Error("SSH 输出 Base64 包含无效字符");
    }
    const triple = (b0 << 18) | (b1 << 12) | (b2 << 6) | b3;
    out[outIdx] = (triple >> 16) & 0xff;
    out[outIdx + 1] = (triple >> 8) & 0xff;
    out[outIdx + 2] = triple & 0xff;
    inIdx += 4;
    outIdx += 3;
  }
  if (padding > 0) {
    const c0 = encoded.charCodeAt(inIdx);
    const c1 = encoded.charCodeAt(inIdx + 1);
    const b0 = c0 < 256 ? BASE64_DECODE_TABLE[c0]! : 255;
    const b1 = c1 < 256 ? BASE64_DECODE_TABLE[c1]! : 255;
    if ((b0 | b1) === 255) {
      throw new Error("SSH 输出 Base64 尾组无效");
    }
    if (padding === 2) {
      out[outIdx] = ((b0 << 2) | (b1 >> 4)) & 0xff;
    } else {
      const c2 = encoded.charCodeAt(inIdx + 2);
      const b2 = c2 < 256 ? BASE64_DECODE_TABLE[c2]! : 255;
      if (b2 === 255) {
        throw new Error("SSH 输出 Base64 尾组无效");
      }
      const triple = (b0 << 18) | (b1 << 12) | (b2 << 6);
      out[outIdx] = (triple >> 16) & 0xff;
      out[outIdx + 1] = (triple >> 8) & 0xff;
    }
  }
  return out;
}

export function decodeSshEventData(event: SshDataPayload): Uint8Array {
  if (typeof event.dataBase64 === "string") {
    return decodeBase64ToBytes(event.dataBase64);
  }
  if (event.data instanceof Uint8Array) {
    return event.data;
  }
  if (Array.isArray(event.data)) {
    return new Uint8Array(event.data);
  }
  return new Uint8Array(0);
}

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
  version?: string;
  reason?: string;
}

export async function getLocalSshShells(): Promise<LocalSshShellAvailability[]> {
  if (!isDesktop()) {
    return localSshShells.map(id => ({
      id,
      available: false,
      ...(id === "powerShell7" ? { version: "7.x" } : id === "windowsPowerShell" ? { version: "5.1" } : {}),
      reason: "需要 Windows 桌面应用",
    }));
  }
  const options = await invoke<Array<{ id: string; available: boolean; version?: string; reason?: string }>>("ssh_local_shells");
  if (!Array.isArray(options)) throw new Error("无法读取本机终端列表");
  return localSshShells.map(id => {
    const option = options.find(option => option?.id === id);
    const available = option?.available === true;
    const rawVersion = typeof option?.version === "string" && option.version.trim() ? option.version.trim() : undefined;
    const version = rawVersion ?? (available
      ? (id === "powerShell7" ? "7.x" : id === "windowsPowerShell" ? "5.1" : undefined)
      : undefined);
    return {
      id,
      available,
      ...(version ? { version } : {}),
      ...(!available ? { reason: option?.reason || "未检测到可启动的终端" } : {}),
    };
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
