import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import type { Host, SshConfigHost } from "./hosts";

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
  hosts: SshConfigHost[];
  configMessage: string;
  configComplete?: boolean;
}

export type SshEvent =
  | { type: "data"; data: number[]; sequence?: number }
  | { type: "status"; status: SshStatus; message?: string; windowsPty?: { backend: "conpty"; buildNumber?: number } };

export const desktopRequiredMessage = "真实 SSH 连接需要使用 SuTerm 桌面应用。";

export function isDesktop(): boolean {
  return isTauri();
}

export async function getSshEnvironment(): Promise<SshEnvironment> {
  if (!isDesktop()) {
    return {
      available: false, sshDirectory: null, keys: [], message: desktopRequiredMessage,
      configPath: null, hosts: [], configMessage: "", configComplete: false,
    };
  }
  return invoke<SshEnvironment>("ssh_environment");
}

export async function connectSsh(options: {
  sessionId: string;
  host: Host;
  commonKeyPath: string | null;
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

export function writeSsh(sessionId: string, data: string | Uint8Array): Promise<void> {
  return invoke("ssh_write", { sessionId, data: typeof data === "string" ? data : Array.from(data) });
}

export function ackSsh(sessionId: string, sequence: number): Promise<void> {
  return invoke("ssh_ack", { sessionId, sequence });
}

export function resizeSsh(sessionId: string, cols: number, rows: number): Promise<void> {
  return invoke("ssh_resize", { sessionId, cols, rows });
}

export function disconnectSsh(sessionId: string): Promise<void> {
  if (!isDesktop()) return Promise.resolve();
  return invoke("ssh_disconnect", { sessionId });
}
