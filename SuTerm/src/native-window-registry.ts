/** The complete application-window inventory. Popovers and embedded panels are not windows. */
export const nativeWindowKinds = ["hub", "sftp", "monitor", "forward", "check", "paste", "repair", "details", "host", "host-support", "terminal-settings", "replacement", "reload-workspace", "ssh-settings", "help", "auth", "sftp-properties", "sftp-confirm", "sftp-history", "sftp-tree-recovery", "sftp-recovery", "sftp-editor", "sftp-maintenance", "session-recovery", "ssh-config-preview", "app-exit", "sftp-editor-close", "shell-commands", "terminal-workflow", "terminal-recordings", "shared-recovery"] as const;
export type NativeWindowKind = typeof nativeWindowKinds[number];
export const toolWindowKinds: readonly NativeWindowKind[] = ["hub", "sftp", "monitor", "forward", "check", "sftp-properties", "sftp-editor", "session-recovery", "ssh-config-preview", "shell-commands", "terminal-workflow", "terminal-recordings", "shared-recovery"];
export const mainModalKinds: readonly NativeWindowKind[] = ["paste", "repair", "details", "host", "host-support", "terminal-settings", "replacement", "reload-workspace", "ssh-settings", "help", "app-exit"];
export const fileModalKinds: readonly NativeWindowKind[] = ["sftp-confirm", "sftp-history", "sftp-tree-recovery", "sftp-recovery", "sftp-maintenance", "sftp-editor-close"];
export interface NativeModalState { mainBlocked: boolean; toolsBlocked: boolean; fileInterrupted: boolean; authOwner: string | null; mainModal: NativeWindowKind | null; fileModal: NativeWindowKind | null; }
export function nativeModalState(open: readonly { kind: NativeWindowKind; authOwner?: string }[]): NativeModalState {
  const hostOpen = open.some(record => record.kind === "host");
  const hostSupportOpen = hostOpen && open.some(record => record.kind === "host-support");
  const topMainModal = [...open].reverse().find(record => mainModalKinds.includes(record.kind) && (record.kind !== "host-support" || hostSupportOpen))?.kind ?? null;
  const mainModal = topMainModal === "host" && hostSupportOpen ? "host-support" : topMainModal;
  const auth = open.find(record => record.kind === "auth");
  return { mainModal, fileModal: [...open].reverse().find(record => fileModalKinds.includes(record.kind))?.kind ?? null, authOwner: auth?.authOwner ?? null,
    mainBlocked: !!mainModal || !!auth && auth.authOwner !== "sftp",
    toolsBlocked: !!mainModal || !!auth || open.some(record => fileModalKinds.includes(record.kind)),
    fileInterrupted: !!mainModal || !!auth };
}
export function nativeWindowBlocked(kind: NativeWindowKind, state: NativeModalState): boolean {
  if (kind === "auth") return false;
  if (mainModalKinds.includes(kind)) return state.mainModal !== null && state.mainModal !== kind || state.authOwner !== null && state.authOwner !== "sftp";
  if (fileModalKinds.includes(kind)) return state.fileInterrupted;
  return state.toolsBlocked;
}
