import {
  closeWorkspaceSession,
  createWorkspace,
  MAX_WORKSPACE_DEPTH,
  MAX_WORKSPACE_PANES,
  MAX_WORKSPACE_PANE_NUMBER,
  MAX_WORKSPACE_TABS,
  type SplitNode,
  type Workspace,
} from "./workspace.ts";
import { isTerminalColorPreference, type TerminalColorPreference } from "./terminal-theme.ts";
import { isLocalSshShell, type LocalSshShell, type SessionSource } from "./session-source.ts";

export const workspaceStorageKey = "suterm.workspace.v1";
export const MAX_RECENT_HOSTS = 20;

export interface TerminalSettings {
  fontSize: number;
  lineHeight: number;
  scrollback: number;
  /** Early v1 archives omit this preference and follow the interface theme. */
  colorScheme?: TerminalColorPreference;
}

export const defaultTerminalSettings: Readonly<TerminalSettings> = {
  fontSize: 14,
  lineHeight: 1.55,
  scrollback: 3000,
  colorScheme: "follow",
};

export interface WorkspacePreferences {
  connectionsOpen: boolean;
  commandsOpen: boolean;
}

export type WorkbenchSidebar = "hosts" | "commands" | null;
export const sidebarPreferenceKey = "suterm.sidebar.v1";

// Standalone appearance preference; older versions can still read the workspace archive.
export function readSidebarPreference(read = () => localStorage.getItem(sidebarPreferenceKey)): WorkbenchSidebar | undefined {
  try {
    const value = read();
    if (value === "closed") return null;
    if (value === "commands") return "commands";
    if (value === "hosts" || value === "background") return "hosts";
  } catch { /* Storage can be unavailable during startup. */ }
  return undefined;
}

export type SavedWorkspaceSession = {
  sessionId: string;
  kind?: undefined;
  hostId: string;
  hostName: string;
  fontSize: number;
  localShell?: LocalSshShell;
} | { kind: "local-powershell"; sessionId: string; fontSize: number; localShell?: LocalSshShell };

export interface WorkspaceDocument {
  version: 1;
  workspace: Workspace;
  sessions: SavedWorkspaceSession[];
  recentHostIds: string[];
  terminalSettings: TerminalSettings;
  preferences: WorkspacePreferences;
}

export interface WorkspaceStorageSnapshot {
  status: "missing" | "ready" | "invalid" | "unavailable";
  document: WorkspaceDocument;
  raw: string | null;
  message: string;
}

type WorkspaceStorage = Pick<Storage, "getItem" | "setItem">;
export interface WorkspaceStorageAccess {
  getStorage?: () => WorkspaceStorage;
  withLock?: <T>(action: () => T | Promise<T>) => Promise<T>;
  shouldWrite?: () => boolean;
}

export type WorkspaceWriteResult =
  | { ok: true; snapshot: WorkspaceStorageSnapshot }
  | {
    ok: false;
    reason: "conflict" | "invalid" | "unavailable" | "write" | "lock" | "lock-unavailable" | "cancelled";
    snapshot: WorkspaceStorageSnapshot;
    message: string;
  };

function emptyDocument(): WorkspaceDocument {
  return {
    version: 1,
    workspace: createWorkspace(),
    sessions: [],
    recentHostIds: [],
    terminalSettings: { ...defaultTerminalSettings },
    preferences: { connectionsOpen: true, commandsOpen: false },
  };
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function keys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  return Object.keys(value).length === expected.length
    && expected.every(key => Object.prototype.hasOwnProperty.call(value, key));
}

function text(value: unknown, maximum = 512): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maximum
    && !/[\u0000-\u001f\u007f]/u.test(value);
}

function fontSize(value: unknown): value is number {
  return Number.isInteger(value) && Number(value) >= 10 && Number(value) <= 24;
}

// Legacy host archives accept arbitrary nonblank IDs. References must retain
// them exactly; the total document size is bounded by the parser.
function hostReference(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function isTerminalSettings(value: unknown): value is TerminalSettings {
  return record(value)
    && (keys(value, ["fontSize", "lineHeight", "scrollback"])
      || (keys(value, ["fontSize", "lineHeight", "scrollback", "colorScheme"]) && isTerminalColorPreference(value.colorScheme)))
    && fontSize(value.fontSize)
    && typeof value.lineHeight === "number" && Number.isFinite(value.lineHeight)
    && value.lineHeight >= 1 && value.lineHeight <= 2
    && Number.isInteger(value.scrollback) && Number(value.scrollback) >= 100 && Number(value.scrollback) <= 100_000;
}

function isWorkspaceDocument(value: unknown): value is WorkspaceDocument {
  if (!record(value) || !keys(value, ["version", "workspace", "sessions", "recentHostIds", "terminalSettings", "preferences"])
    || value.version !== 1 || !record(value.workspace)
    || !keys(value.workspace, ["tabs", "activeTabId"])
    || !Array.isArray(value.workspace.tabs) || value.workspace.tabs.length > MAX_WORKSPACE_TABS
    || !Array.isArray(value.sessions) || value.sessions.length > MAX_WORKSPACE_PANES
    || !Array.isArray(value.recentHostIds) || value.recentHostIds.length > MAX_RECENT_HOSTS
    || !value.recentHostIds.every(hostReference)
    || new Set(value.recentHostIds).size !== value.recentHostIds.length
    || !isTerminalSettings(value.terminalSettings)
    || !record(value.preferences) || !keys(value.preferences, ["connectionsOpen", "commandsOpen"])
    || typeof value.preferences.connectionsOpen !== "boolean" || typeof value.preferences.commandsOpen !== "boolean") return false;

  const identities = new Set<string>();
  const sessionIds = new Set<string>();
  let paneCount = 0;
  function identity(id: unknown): id is string {
    if (!text(id, 128) || identities.has(id)) return false;
    identities.add(id);
    return true;
  }
  function node(input: unknown, paneIds: Set<string>, depth: number): boolean {
    if (depth > MAX_WORKSPACE_DEPTH || !record(input)) return false;
    if (input.type === "pane") {
      if (!keys(input, ["type", "pane"]) || !record(input.pane)
        || !keys(input.pane, ["id", "sessionId", "number"])
        || !identity(input.pane.id) || !identity(input.pane.sessionId)
        || !Number.isSafeInteger(input.pane.number) || Number(input.pane.number) < 1
        || Number(input.pane.number) > MAX_WORKSPACE_PANE_NUMBER || ++paneCount > MAX_WORKSPACE_PANES) return false;
      paneIds.add(input.pane.id);
      sessionIds.add(input.pane.sessionId);
      return true;
    }
    return input.type === "split" && keys(input, ["type", "id", "direction", "ratio", "children"])
      && identity(input.id) && (input.direction === "horizontal" || input.direction === "vertical")
      && typeof input.ratio === "number" && Number.isFinite(input.ratio) && input.ratio >= 0 && input.ratio <= 1
      && Array.isArray(input.children) && input.children.length === 2
      && input.children.every(child => node(child, paneIds, depth + 1));
  }

  const tabIds = new Set<string>();
  for (const tab of value.workspace.tabs) {
    if (!record(tab) || !keys(tab, ["id", "root", "activePaneId"]) || !identity(tab.id)) return false;
    const paneIds = new Set<string>();
    if (!node(tab.root, paneIds, 0) || !text(tab.activePaneId, 128) || !paneIds.has(tab.activePaneId)) return false;
    tabIds.add(tab.id);
  }
  if (tabIds.size === 0 ? value.workspace.activeTabId !== null
    : !text(value.workspace.activeTabId, 128) || !tabIds.has(value.workspace.activeTabId)) return false;
  if (value.sessions.length !== sessionIds.size) return false;
  const references = new Set<string>();
  for (const session of value.sessions) {
    if (!record(session) || !text(session.sessionId, 128) || !sessionIds.has(session.sessionId)
      || references.has(session.sessionId) || !fontSize(session.fontSize)) return false;
    const local = session.kind === "local-powershell";
    const fields = local ? ["kind", "sessionId", "fontSize"] : ["sessionId", "hostId", "hostName", "fontSize"];
    if (isLocalSshShell(session.localShell)) fields.push("localShell");
    if (!keys(session, fields) || (!local && (!hostReference(session.hostId) || !text(session.hostName, 256)))) return false;
    references.add(session.sessionId);
  }
  return true;
}

function storageFor(access: WorkspaceStorageAccess): WorkspaceStorage {
  return access.getStorage ? access.getStorage() : localStorage;
}

export function parseWorkspaceStorage(raw: string | null): WorkspaceStorageSnapshot {
  if (raw === null) return { status: "missing", document: emptyDocument(), raw, message: "" };
  try {
    // Bound parse work as well as recursive layout validation.
    if (raw.length <= 1_000_000) {
      const value: unknown = JSON.parse(raw);
      if (isWorkspaceDocument(value)) {
        value.terminalSettings.colorScheme ??= "follow";
        return { status: "ready", document: value, raw, message: "" };
      }
    }
  } catch {
    // Keep the exact original; corrupt and future formats are never migrated implicitly.
  }
  return {
    status: "invalid", document: emptyDocument(), raw,
    message: "工作区存档格式异常或版本不受支持，原始内容已保留，自动保存已暂停。",
  };
}

export function readWorkspaceStorage(access: WorkspaceStorageAccess = {}): WorkspaceStorageSnapshot {
  try {
    return parseWorkspaceStorage(storageFor(access).getItem(workspaceStorageKey));
  } catch {
    return {
      status: "unavailable", document: emptyDocument(), raw: null,
      message: "无法读取工作区存档，自动保存已暂停。请检查存储权限后重新读取。",
    };
  }
}

function copyNode(node: SplitNode): SplitNode {
  if (node.type === "pane") return { type: "pane", pane: { id: node.pane.id, sessionId: node.pane.sessionId, number: node.pane.number } };
  return {
    type: "split", id: node.id, direction: node.direction, ratio: node.ratio,
    children: [copyNode(node.children[0]), copyNode(node.children[1])],
  };
}

/** Select only layout, host references and settings; never persist connection snapshots. */
export function createWorkspaceDocument(
  workspace: Workspace,
  sessions: readonly { sessionId: string; host: { id: string; name: string }; source?: SessionSource; fontSize: number; localShell?: LocalSshShell }[],
  recentHostIds: readonly string[],
  terminalSettings: TerminalSettings,
  preferences: WorkspacePreferences,
): WorkspaceDocument {
  const transient = sessions.filter(session => session.source === "temporary-ssh");
  const layout = transient.reduce((current, session) => closeWorkspaceSession(current, session.sessionId), workspace);
  const excludedRecent = new Set(sessions.filter(session => session.source && session.source !== "saved-ssh").map(session => session.host.id));
  return {
    version: 1,
    workspace: {
      tabs: layout.tabs.map(tab => ({ id: tab.id, root: copyNode(tab.root), activePaneId: tab.activePaneId })),
      activeTabId: layout.activeTabId,
    },
    sessions: sessions.filter(session => session.source !== "temporary-ssh").map(session => {
      if (session.source === "local-powershell") return {
        kind: "local-powershell", sessionId: session.sessionId, fontSize: session.fontSize,
        ...(session.localShell ? { localShell: session.localShell } : {}),
      };
      return {
        sessionId: session.sessionId, hostId: session.host.id,
        hostName: session.host.name.replace(/[\u0000-\u001f\u007f-\u009f]/gu, " ").slice(0, 256).trim() || "未命名主机",
        fontSize: session.fontSize,
        ...(session.localShell ? { localShell: session.localShell } : {}),
      };
    }),
    recentHostIds: [...new Set(recentHostIds)].filter(id => !excludedRecent.has(id)).slice(0, MAX_RECENT_HOSTS),
    terminalSettings: {
      fontSize: terminalSettings.fontSize,
      lineHeight: terminalSettings.lineHeight,
      scrollback: terminalSettings.scrollback,
      colorScheme: terminalSettings.colorScheme ?? "follow",
    },
    preferences: { connectionsOpen: preferences.connectionsOpen, commandsOpen: preferences.commandsOpen },
  };
}

export async function writeWorkspaceStorage(
  document: WorkspaceDocument,
  sourceRaw: string | null,
  access: WorkspaceStorageAccess = {},
): Promise<WorkspaceWriteResult> {
  const write = (): WorkspaceWriteResult => {
    // A reset/unmount can invalidate the request while it waits for another window's lock.
    if (access.shouldWrite && !access.shouldWrite()) {
      return { ok: false, reason: "cancelled", snapshot: readWorkspaceStorage(access), message: "工作区保存请求已取消。" };
    }
    const snapshot = readWorkspaceStorage(access);
    if (snapshot.status === "invalid" || snapshot.status === "unavailable") {
      return { ok: false, reason: snapshot.status, snapshot, message: snapshot.message };
    }
    if (snapshot.raw !== sourceRaw) {
      return { ok: false, reason: "conflict", snapshot, message: "工作区已在其他窗口修改，自动保存已暂停。重新读取前请先保留当前布局。" };
    }
    let raw: string;
    try {
      raw = JSON.stringify(document);
    } catch {
      return { ok: false, reason: "invalid", snapshot, message: "当前工作区数据无效，尚未保存。" };
    }
    const next = parseWorkspaceStorage(raw);
    if (next.status !== "ready") return { ok: false, reason: "invalid", snapshot, message: "当前工作区数据无效，尚未保存。" };
    if (raw === snapshot.raw) return { ok: true, snapshot };
    try {
      storageFor(access).setItem(workspaceStorageKey, raw);
      return { ok: true, snapshot: next };
    } catch {
      return { ok: false, reason: "write", snapshot, message: "工作区保存失败，当前布局与设置仍保留在本窗口。请检查存储空间或权限后重试。" };
    }
  };
  try {
    if (access.withLock) return await access.withLock(write);
    if (typeof navigator !== "undefined" && navigator.locks?.request) {
      return await navigator.locks.request(workspaceStorageKey, write);
    }
    return { ok: false, reason: "lock-unavailable", snapshot: readWorkspaceStorage(access), message: "当前环境不支持工作区安全保存，请使用支持 Web Locks 的桌面或浏览器环境。" };
  } catch {
    return { ok: false, reason: "lock", snapshot: readWorkspaceStorage(access), message: "无法访问工作区存储锁，自动保存已暂停。请检查存储权限后重试。" };
  }
}
