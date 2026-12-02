/** The complete application-window inventory. Popovers and embedded panels are not windows. */
export const nativeWindowKinds = ["hub", "sftp", "monitor", "forward", "check", "paste", "repair", "details", "host", "host-support", "terminal-settings", "replacement", "reload-workspace", "ssh-settings", "help", "auth", "sftp-properties", "sftp-confirm", "sftp-history", "sftp-tree-recovery", "sftp-recovery", "sftp-editor", "sftp-maintenance", "session-recovery", "ssh-config-preview", "app-exit", "sftp-editor-close", "shell-commands", "terminal-workflow", "terminal-recordings", "shared-recovery"] as const;
export type NativeWindowKind = typeof nativeWindowKinds[number];
export const toolWindowKinds: readonly NativeWindowKind[] = [
  "hub", "sftp", "monitor", "forward", "check",
  "paste", "details", "host", "host-support", "terminal-settings", "replacement", "ssh-settings", "help",
  "sftp-properties", "sftp-history", "sftp-editor",
  "session-recovery", "ssh-config-preview", "shell-commands", "terminal-workflow", "terminal-recordings", "shared-recovery",
];
export const mainModalKinds: readonly NativeWindowKind[] = ["repair", "reload-workspace", "app-exit"];
export const fileModalKinds: readonly NativeWindowKind[] = ["sftp-confirm", "sftp-tree-recovery", "sftp-recovery", "sftp-maintenance", "sftp-editor-close"];
const sshAuthToolKinds: readonly NativeWindowKind[] = ["sftp", "monitor", "forward", "check", "session-recovery", "shared-recovery"];
const sftpScopedModalKinds: readonly NativeWindowKind[] = ["sftp-confirm", "sftp-tree-recovery", "sftp-recovery", "sftp-maintenance"];

export interface NativeModalState {
  mainBlocked: boolean;
  toolsBlocked: boolean;
  fileInterrupted: boolean;
  hostSupportOpen: boolean;
  editorCloseOpen: boolean;
  sftpModalOpen: boolean;
  authOwner: string | null;
  mainModal: NativeWindowKind | null;
  fileModal: NativeWindowKind | null;
}

export function nativeModalState(open: readonly { kind: NativeWindowKind; authOwner?: string }[]): NativeModalState {
  const hostOpen = open.some(record => record.kind === "host");
  const hostSupportOpen = hostOpen && open.some(record => record.kind === "host-support");
  const mainModal = [...open].reverse().find(record => mainModalKinds.includes(record.kind))?.kind ?? null;
  const fileModal = [...open].reverse().find(record => fileModalKinds.includes(record.kind))?.kind ?? null;
  const editorCloseOpen = open.some(record => record.kind === "sftp-editor-close");
  const sftpModalOpen = open.some(record => sftpScopedModalKinds.includes(record.kind));
  const auth = open.find(record => record.kind === "auth");
  return {
    mainModal,
    fileModal,
    hostSupportOpen,
    editorCloseOpen,
    sftpModalOpen,
    authOwner: auth?.authOwner ?? null,
    mainBlocked: !!mainModal,
    toolsBlocked: !!mainModal,
    fileInterrupted: !!mainModal || !!auth,
  };
}

export function nativeWindowBlocked(kind: NativeWindowKind, state: NativeModalState): boolean {
  if (kind === "auth") return false;
  if (mainModalKinds.includes(kind)) return state.mainModal !== null && state.mainModal !== kind;
  if (state.mainModal !== null) return true;
  if (kind === "host") return state.hostSupportOpen;
  if (kind === "host-support") return false;
  if (fileModalKinds.includes(kind)) return state.fileInterrupted;
  if (kind === "sftp-editor") return state.editorCloseOpen;
  if (kind === "sftp") return state.sftpModalOpen || state.authOwner !== null;
  if (sshAuthToolKinds.includes(kind)) {
    if (state.authOwner === null) return false;
    if (state.authOwner === "shared") return true;
    if (state.authOwner === "recovery") return kind === "session-recovery";
    if (state.authOwner === "tmux-verification") return kind === "shared-recovery";
    return state.authOwner === kind;
  }
  return false;
}
