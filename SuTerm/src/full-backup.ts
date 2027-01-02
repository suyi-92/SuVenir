import { commandHistoryKey, parseCommandHistory } from "./command-history.ts";
import {
  commandPreviewPreferenceKey,
  commandRepositoryLimit,
  commandSortPreferenceKey,
  commandStorageKey,
  isSavedCommand,
  parseCommandStorage,
  type CommandSortOrder,
  type SavedCommand,
} from "./command-storage.ts";
import { hostStorageKey, isHost, sshRouteKey, type Host } from "./hosts.ts";
import { parseHostStorage, type HostStorageSnapshot } from "./host-storage.ts";
import { isForwardRule, type ForwardRule } from "./port-forward-rules.ts";
import { forwardStorageKey, parseForwardStorage } from "./port-forward-storage.ts";
import {
  validateRecordingSettings,
  type RecordingSettings,
} from "./terminal-recording-model.ts";
import { isTerminalColorPreference } from "./terminal-theme.ts";
import {
  defaultTerminalSettings,
  MAX_RECENT_HOSTS,
  parseWorkspaceStorage,
  sidebarPreferenceKey,
  workspaceStorageKey,
  type TerminalSettings,
  type WorkspaceDocument,
  type WorkspacePreferences,
  type WorkspaceStorageSnapshot,
} from "./workspace-storage.ts";

export const fullBackupFormat = "suterm.full-backup";
export const fullBackupPayloadFormat = "suterm.full-backup-payload";
export const fullBackupVersion = 1;
export const fullBackupPassphraseMinimum = 12;
export const fullBackupPassphraseMaximum = 1024;
export const fullBackupPlaintextLimit = 24 * 1024 * 1024;
export const fullBackupFileLimit = 34 * 1024 * 1024;

const kdfName = "PBKDF2-SHA256";
const kdfIterations = 600_000;
const encoder = new TextEncoder();
const fullBackupAad = encoder.encode(`${fullBackupFormat}:v${fullBackupVersion}:${kdfName}-${kdfIterations}:AES-256-GCM`);

const commonKeyStorageKey = "suterm.ssh.common-key.v1";
const triggerStorageKey = "suterm.terminal-triggers.v1";
const encodingPrefix = "suterm.encoding.";
const sftpBookmarkPrefix = "suterm.sftp.remote-bookmarks.v1:";
const sidebarWidthKey = "suterm.sidebar-width.v1";
const hostSortKey = "suterm.host-sort.v1";
const multilinePasteKey = "suterm.paste.confirm-multiline.v1";
const themeStorageKey = "suterm-theme-v2";
const legacyThemeModeKey = "mono-theme";

const validTerminalEncodings = [
  "utf-8",
  "gb18030",
  "gbk",
  "big5",
  "shift-jis",
  "euc-jp",
  "euc-kr",
  "windows-1252",
] as const;
export type BackupTerminalEncoding = (typeof validTerminalEncodings)[number];

const validCommandSortOrders: readonly CommandSortOrder[] = [
  "name-asc",
  "name-desc",
  "added-newest",
  "added-oldest",
  "group",
  "manual",
];
const validHostSortOrders = ["name-asc", "name-desc", "original"] as const;
export type BackupHostSortOrder = (typeof validHostSortOrders)[number];

const validThemeModes = ["light", "dark", "system"] as const;
export type BackupThemeMode = (typeof validThemeModes)[number];

const portableHostFields = [
  "id", "name", "address", "port", "user", "group", "tags", "note", "auth", "keyPath",
  "useLocalProxy", "sshRoute", "isJumpHost", "jumpDisabled", "routeManaged",
  "sshAlias", "configLinked", "configTarget", "useConfigUser", "useConfigPort",
] as const satisfies readonly (keyof Host)[];
const allowedHostFields = new Set<string>(portableHostFields);

export type RestoreMode = "replace" | "merge";

export interface SshBackupFile {
  relativePath: string;
  isRoot: boolean;
  content: string;
  sha256: string;
}

export interface KnownHostsBackupFile {
  name: string;
  content: string;
  sha256: string;
}

export interface ExternalReference {
  kind: "identity-file" | "proxy-program" | "trigger-program" | "external-include" | "system-config" | string;
  path: string;
  source: string;
}

export interface SshBackupBundle {
  sourceHomePath: string;
  customConfigPath: boolean;
  customKnownHostsPath: boolean;
  configFiles: SshBackupFile[];
  knownHostsFiles: KnownHostsBackupFile[];
  externalReferences: ExternalReference[];
  warnings: string[];
}

export interface ExternalCheckResult {
  kind: string;
  path: string;
  remappedPath: string;
  source: string;
  exists: boolean;
  checkable: boolean;
}

export interface FileRestorePlan {
  kind: string;
  relativePath: string;
  targetPath: string;
  action: "create" | "overwrite" | "merge" | "unchanged" | "skip" | string;
  addedHosts: string[];
  skippedHosts: string[];
  skippedWildcards: number;
  addedKnownHosts: number;
  skippedKnownHosts: number;
  remappedPaths: number;
}

export interface SshRestorePreview {
  targetHomePath: string;
  expectedTargetDigest: string;
  files: FileRestorePlan[];
  externalChecks: ExternalCheckResult[];
  warnings: string[];
  remappedPathCount: number;
}

export interface SshRestoreReport {
  rollbackDir: string | null;
  filesWritten: number;
  addedHosts: number;
  skippedHosts: number;
  addedKnownHosts: number;
  remappedPathCount: number;
}

export interface FullBackupTriggerRule {
  id: string;
  name: string;
  pattern: string;
  regex: boolean;
  hostId: string;
  enabled: boolean;
  action: "notice" | "send" | "command" | "program";
  value: string;
  arguments: string[];
  parameterValues?: Record<string, string>;
  cooldown: number;
  maxHits: number;
}

export interface FullBackupBookmark {
  path: string;
  localHint?: string;
}

export interface FullBackupBookmarkGroup {
  hostId: string;
  address: string;
  port: number;
  user: string;
  sshAlias: string | null;
  bookmarks: FullBackupBookmark[];
}

export interface FullBackupTheme {
  preset: string;
  mode: BackupThemeMode;
}

export interface FullBackupAppData {
  hosts: Host[];
  commonKeyPath?: string;
  commands: SavedCommand[];
  commandSort?: CommandSortOrder;
  quickCommandPreview?: boolean;
  portForwards: ForwardRule[];
  terminalTriggers: FullBackupTriggerRule[];
  hostEncodings: Record<string, BackupTerminalEncoding>;
  sftpBookmarks: FullBackupBookmarkGroup[];
  persistentHistoryHostIds: string[];
  terminalSettings: TerminalSettings;
  recentHostIds: string[];
  workspacePreferences: WorkspacePreferences;
  sidebar?: "hosts" | "commands" | "closed";
  sidebarWidth?: string;
  hostSort?: BackupHostSortOrder;
  multilinePasteConfirm?: boolean;
  theme?: FullBackupTheme;
  recordingSettings?: RecordingSettings;
}

export interface FullBackupPayload {
  format: typeof fullBackupPayloadFormat;
  version: typeof fullBackupVersion;
  createdAt: string;
  appVersion: string;
  sourcePlatform: string;
  app: FullBackupAppData;
  ssh?: SshBackupBundle;
}

export interface FullStorageLike {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface AppRestoreBaselines {
  hostsRaw: string | null;
  commandsRaw: string | null;
  forwardsRaw: string | null;
  triggersRaw: string | null;
  workspaceRaw: string | null;
}

export interface AppRestorePreview {
  mode: RestoreMode;
  hosts: {
    added: Host[];
    skipped: Array<{ host: Host; reason: "id" | "target" }>;
    replacedExisting: number;
  };
  commands: { added: number; skipped: number; total: number };
  portForwards: { added: number; skipped: number; total: number; autoStartCount: number };
  terminalTriggers: { added: number; skipped: number; total: number };
  hostEncodings: { applied: number; skipped: number };
  sftpBookmarks: { addedGroups: number; addedBookmarks: number; skippedBookmarks: number };
  persistentHistoryHosts: { added: number };
  preferencesWillOverwrite: boolean;
  recordingSettingsIncluded: boolean;
  remappedKeyPaths: number;
  baselines: AppRestoreBaselines;
}

export interface AppRestoreResult {
  mode: RestoreMode;
  restoredKeys: string[];
  hostStorage: HostStorageSnapshot;
  workspaceStorage: WorkspaceStorageSnapshot;
  appliedTheme?: FullBackupTheme;
  appliedTerminalSettings?: TerminalSettings;
  appliedSidebar?: "hosts" | "commands" | null;
  recordingSettingsToApply?: RecordingSettings;
  summary: {
    hostsAdded: number;
    hostsSkipped: number;
    commandsAdded: number;
    forwardsAdded: number;
    triggersAdded: number;
    encodingsApplied: number;
    bookmarksAdded: number;
    remappedKeyPaths: number;
  };
}

function getStorage(storage?: FullStorageLike): FullStorageLike {
  if (storage) return storage;
  if (typeof localStorage === "undefined") {
    throw new Error("当前环境无法访问本地存储。");
  }
  return localStorage;
}

function allStorageKeys(storage: FullStorageLike): string[] {
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const k = storage.key(i);
    if (k !== null) keys.push(k);
  }
  return keys;
}

function portableHost(host: Host): Host {
  return Object.fromEntries(
    portableHostFields.flatMap(field => host[field] === undefined ? [] : [[field, host[field]]]),
  ) as unknown as Host;
}

function isPortableHost(value: unknown): value is Host {
  return isHost(value)
    && Object.keys(value).every(field => allowedHostFields.has(field))
    && (value.configLinked === undefined || typeof value.configLinked === "boolean" && (!value.configLinked || !!value.sshAlias))
    && [value.id, value.name, value.address, value.user, value.group].every(text => !/[\u0000-\u001f\u007f]/u.test(text))
    && !value.note.includes("\0");
}

function isValidTriggerRule(value: unknown): value is FullBackupTriggerRule {
  if (!value || typeof value !== "object") return false;
  const rule = value as FullBackupTriggerRule;
  if (![rule.id, rule.name, rule.pattern, rule.hostId, rule.value].every(v => typeof v === "string")
    || !rule.id || !rule.name || !rule.pattern || rule.pattern.length > 256 || rule.value.length > 16384
    || rule.id.length > 256 || rule.name.length > 256 || rule.hostId.length > 4096
    || rule.parameterValues !== undefined && (
      !rule.parameterValues || typeof rule.parameterValues !== "object" || Array.isArray(rule.parameterValues)
      || Object.keys(rule.parameterValues).length > 64
      || Object.entries(rule.parameterValues).some(([k, v]) => !/^[A-Za-z][A-Za-z0-9_]*$/u.test(k) || typeof v !== "string" || v.length > 16384 || v.includes("\0"))
    )
    || typeof rule.enabled !== "boolean" || typeof rule.regex !== "boolean"
    || !["notice", "send", "command", "program"].includes(rule.action)
    || !Array.isArray(rule.arguments) || rule.arguments.length > 64
    || rule.arguments.some(arg => typeof arg !== "string" || arg.length > 4096 || arg.includes("\0"))
    || !Number.isSafeInteger(rule.cooldown) || rule.cooldown < 1000 || rule.cooldown > 86400000
    || !Number.isSafeInteger(rule.maxHits) || rule.maxHits < 1 || rule.maxHits > 100) {
    return false;
  }
  if (rule.regex) {
    try { new RegExp(rule.pattern, "gu"); } catch { return false; }
  }
  if (rule.action === "program" && !/^(?:[A-Za-z]:[\\/]|\\\\)/u.test(rule.value)) return false;
  return true;
}

function isValidTerminalSettings(value: unknown): value is TerminalSettings {
  if (!value || typeof value !== "object") return false;
  const s = value as TerminalSettings;
  return Number.isInteger(s.fontSize) && s.fontSize >= 10 && s.fontSize <= 24
    && typeof s.lineHeight === "number" && Number.isFinite(s.lineHeight) && s.lineHeight >= 1 && s.lineHeight <= 2
    && Number.isInteger(s.scrollback) && s.scrollback >= 100 && s.scrollback <= 100_000
    && (s.colorScheme === undefined || isTerminalColorPreference(s.colorScheme));
}

function isValidBookmark(value: unknown): value is FullBackupBookmark {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<FullBackupBookmark>;
  return typeof item.path === "string" && item.path.startsWith("/") && item.path.length <= 4096 && !item.path.includes("\0")
    && (item.localHint === undefined || typeof item.localHint === "string" && item.localHint.length > 0 && item.localHint.length <= 4096 && !item.localHint.includes("\0"));
}

function isValidBookmarkGroup(value: unknown): value is FullBackupBookmarkGroup {
  if (!value || typeof value !== "object") return false;
  const g = value as FullBackupBookmarkGroup;
  return typeof g.hostId === "string" && g.hostId.length > 0 && g.hostId.length <= 512
    && typeof g.address === "string" && g.address.length > 0 && g.address.length <= 512
    && Number.isInteger(g.port) && g.port >= 1 && g.port <= 65535
    && typeof g.user === "string" && g.user.length > 0 && g.user.length <= 512
    && (g.sshAlias === null || typeof g.sshAlias === "string" && g.sshAlias.length <= 256)
    && Array.isArray(g.bookmarks) && g.bookmarks.length <= 24 && g.bookmarks.every(isValidBookmark);
}

function isValidSshBundle(value: unknown): value is SshBackupBundle {
  if (!value || typeof value !== "object") return false;
  const b = value as SshBackupBundle;
  return typeof b.sourceHomePath === "string" && b.sourceHomePath.length <= 1024
    && typeof b.customConfigPath === "boolean" && typeof b.customKnownHostsPath === "boolean"
    && Array.isArray(b.configFiles) && b.configFiles.length <= 128
    && b.configFiles.every(f => f && typeof f === "object"
      && typeof f.relativePath === "string" && f.relativePath.length > 0 && f.relativePath.length <= 256
      && typeof f.isRoot === "boolean" && typeof f.content === "string"
      && typeof f.sha256 === "string" && /^[0-9a-f]{64}$/u.test(f.sha256))
    && Array.isArray(b.knownHostsFiles) && b.knownHostsFiles.length <= 2
    && b.knownHostsFiles.every(f => f && typeof f === "object"
      && (f.name === "known_hosts" || f.name === "known_hosts2" || f.name === "custom-known-hosts")
      && typeof f.content === "string" && typeof f.sha256 === "string" && /^[0-9a-f]{64}$/u.test(f.sha256))
    && Array.isArray(b.externalReferences) && b.externalReferences.length <= 512
    && b.externalReferences.every(r => r && typeof r === "object"
      && typeof r.kind === "string" && typeof r.path === "string" && typeof r.source === "string")
    && Array.isArray(b.warnings) && b.warnings.every(w => typeof w === "string");
}

function validatePayload(value: unknown): FullBackupPayload {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("全量备份内容格式无效。");
  }
  const payload = value as FullBackupPayload;
  if (payload.format !== fullBackupPayloadFormat || payload.version !== fullBackupVersion) {
    throw new Error("全量备份载荷格式或版本不受支持。");
  }
  if (typeof payload.createdAt !== "string" || typeof payload.appVersion !== "string" || typeof payload.sourcePlatform !== "string") {
    throw new Error("全量备份缺少基本元信息。");
  }
  const app = payload.app;
  if (!app || typeof app !== "object" || Array.isArray(app)) {
    throw new Error("全量备份缺少应用配置部分。");
  }
  if (!Array.isArray(app.hosts) || app.hosts.length > 2000 || !app.hosts.every(isPortableHost)
    || new Set(app.hosts.map(h => h.id)).size !== app.hosts.length) {
    throw new Error("全量备份中的主机配置无效、ID 重复或超出上限。");
  }
  if (app.commonKeyPath !== undefined && (typeof app.commonKeyPath !== "string" || app.commonKeyPath.length > 4096 || /[\u0000-\u001f\u007f]/u.test(app.commonKeyPath))) {
    throw new Error("全量备份中的通用密钥路径无效。");
  }
  if (!Array.isArray(app.commands) || app.commands.length > commandRepositoryLimit || !app.commands.every(isSavedCommand)
    || new Set(app.commands.map(c => c.id)).size !== app.commands.length) {
    throw new Error("全量备份中的常用指令无效或 ID 重复。");
  }
  if (app.commandSort !== undefined && !validCommandSortOrders.includes(app.commandSort)) {
    throw new Error("全量备份中的命令排序偏好无效。");
  }
  if (app.quickCommandPreview !== undefined && typeof app.quickCommandPreview !== "boolean") {
    throw new Error("全量备份中的命令预览开关无效。");
  }
  if (!Array.isArray(app.portForwards) || app.portForwards.length > 256 || !app.portForwards.every(isForwardRule)
    || new Set(app.portForwards.map(r => r.id)).size !== app.portForwards.length) {
    throw new Error("全量备份中的端口转发规则无效或 ID 重复。");
  }
  if (!Array.isArray(app.terminalTriggers) || app.terminalTriggers.length > 100 || !app.terminalTriggers.every(isValidTriggerRule)
    || new Set(app.terminalTriggers.map(r => r.id)).size !== app.terminalTriggers.length) {
    throw new Error("全量备份中的输出触发规则无效或 ID 重复。");
  }
  if (!app.hostEncodings || typeof app.hostEncodings !== "object" || Array.isArray(app.hostEncodings)) {
    throw new Error("全量备份中的主机编码映射无效。");
  }
  for (const [hostId, enc] of Object.entries(app.hostEncodings)) {
    if (!hostId || hostId.length > 512 || !validTerminalEncodings.includes(enc)) {
      throw new Error("全量备份中的主机默认编码项无效。");
    }
  }
  if (!Array.isArray(app.sftpBookmarks) || app.sftpBookmarks.length > 2000 || !app.sftpBookmarks.every(isValidBookmarkGroup)) {
    throw new Error("全量备份中的 SFTP 书签无效。");
  }
  if (!Array.isArray(app.persistentHistoryHostIds) || app.persistentHistoryHostIds.length > 2000
    || !app.persistentHistoryHostIds.every(id => typeof id === "string" && id.length > 0 && id.length <= 4096)) {
    throw new Error("全量备份中的持久历史主机设置无效。");
  }
  if (!isValidTerminalSettings(app.terminalSettings)) {
    throw new Error("全量备份中的终端外观设置无效。");
  }
  if (!Array.isArray(app.recentHostIds) || app.recentHostIds.length > MAX_RECENT_HOSTS
    || !app.recentHostIds.every(id => typeof id === "string" && id.length > 0 && id.length <= 512)) {
    throw new Error("全量备份中的最近主机列表无效。");
  }
  if (!app.workspacePreferences || typeof app.workspacePreferences !== "object"
    || typeof app.workspacePreferences.connectionsOpen !== "boolean"
    || typeof app.workspacePreferences.commandsOpen !== "boolean") {
    throw new Error("全量备份中的工作区面板偏好无效。");
  }
  if (app.sidebar !== undefined && !["hosts", "commands", "closed"].includes(app.sidebar)) {
    throw new Error("全量备份中的侧栏偏好无效。");
  }
  if (app.sidebarWidth !== undefined) {
    const parsedWidth = Number(app.sidebarWidth);
    if (app.sidebarWidth !== "default" && !(Number.isInteger(parsedWidth) && parsedWidth >= 180 && parsedWidth <= 840)) {
      throw new Error("全量备份中的侧栏宽度无效。");
    }
  }
  if (app.hostSort !== undefined && !validHostSortOrders.includes(app.hostSort)) {
    throw new Error("全量备份中的主机排序偏好无效。");
  }
  if (app.multilinePasteConfirm !== undefined && typeof app.multilinePasteConfirm !== "boolean") {
    throw new Error("全量备份中的多行粘贴设置无效。");
  }
  if (app.theme !== undefined) {
    if (!app.theme || typeof app.theme !== "object"
      || typeof app.theme.preset !== "string" || !app.theme.preset.trim() || app.theme.preset.length > 64
      || !validThemeModes.includes(app.theme.mode)) {
      throw new Error("全量备份中的界面主题配置无效。");
    }
  }
  if (app.recordingSettings !== undefined) {
    validateRecordingSettings(app.recordingSettings);
  }
  if (payload.ssh !== undefined && !isValidSshBundle(payload.ssh)) {
    throw new Error("全量备份中的 OpenSSH 配置部分无效。");
  }
  return payload;
}

export function remapPathForHome(
  value: string,
  sourceHome?: string,
  targetHome?: string,
): { path: string; remapped: boolean } {
  const src = sourceHome?.trim().replace(/[\\/]+$/u, "");
  const dst = targetHome?.trim().replace(/[\\/]+$/u, "");
  if (!src || !dst) return { path: value, remapped: false };
  const normSrc = src.replace(/\\/gu, "/");
  const normDst = dst.replace(/\\/gu, "/");
  if (normSrc.toLowerCase() === normDst.toLowerCase()) return { path: value, remapped: false };

  const normValue = value.replace(/\\/gu, "/");
  const lowerValue = normValue.toLowerCase();
  const lowerSrc = normSrc.toLowerCase();
  if (lowerValue === lowerSrc) {
    return { path: value.includes("/") ? normDst : dst.replace(/\//gu, "\\"), remapped: true };
  }
  if (lowerValue.startsWith(`${lowerSrc}/`)) {
    const tail = value.slice(src.length);
    const useForward = value.slice(0, src.length).includes("/") || tail.startsWith("/");
    const replacement = useForward ? normDst : dst.replace(/\//gu, "\\");
    return { path: `${replacement}${tail}`, remapped: true };
  }
  return { path: value, remapped: false };
}

export function collectAppExternalRefs(app: FullBackupAppData): ExternalReference[] {
  const refs: ExternalReference[] = [];
  const seen = new Set<string>();
  const push = (kind: ExternalReference["kind"], path: string | undefined, source: string) => {
    const trimmed = path?.trim();
    if (!trimmed) return;
    const key = `${kind}:${trimmed.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    refs.push({ kind, path: trimmed, source });
  };
  push("identity-file", app.commonKeyPath, "应用通用密钥");
  for (const host of app.hosts) {
    if (host.keyPath?.trim()) {
      push("identity-file", host.keyPath, `主机「${host.name}」专用密钥`);
    }
  }
  for (const rule of app.terminalTriggers) {
    if (rule.action === "program" && rule.value.trim()) {
      push("trigger-program", rule.value, `输出触发规则「${rule.name}」`);
    }
  }
  return refs;
}

export function collectAppBackup(options: {
  storage?: FullStorageLike;
  recordingSettings?: RecordingSettings;
} = {}): { app: FullBackupAppData; extraExternalRefs: ExternalReference[] } {
  const storage = getStorage(options.storage);

  const hostSnapshot = parseHostStorage(storage.getItem(hostStorageKey));
  if (hostSnapshot.status === "invalid" || hostSnapshot.status === "unavailable") {
    throw new Error(`主机配置状态异常，请先修复后再全量备份：${hostSnapshot.message}`);
  }
  const hosts = hostSnapshot.hosts.filter(h => !h.removed).map(portableHost);

  const commandSnapshot = parseCommandStorage(storage.getItem(commandStorageKey));
  if (commandSnapshot.status !== "ready") {
    throw new Error(`常用指令存档异常，请先修复后再全量备份：${commandSnapshot.message}`);
  }

  const forwardSnapshot = parseForwardStorage(storage.getItem(forwardStorageKey));
  if (forwardSnapshot.status !== "ready") {
    throw new Error(`端口转发存档异常，请先修复后再全量备份：${forwardSnapshot.message}`);
  }

  let terminalTriggers: FullBackupTriggerRule[] = [];
  const triggersRaw = storage.getItem(triggerStorageKey);
  if (triggersRaw !== null) {
    let parsed: unknown;
    try { parsed = JSON.parse(triggersRaw); } catch { throw new Error("输出触发规则存档格式异常，无法导出全量备份。"); }
    const doc = parsed as { version?: unknown; rules?: unknown };
    if (doc?.version !== 1 || !Array.isArray(doc.rules) || !doc.rules.every(isValidTriggerRule)) {
      throw new Error("输出触发规则存档格式异常，无法导出全量备份。");
    }
    terminalTriggers = doc.rules;
  }

  const workspaceSnapshot = parseWorkspaceStorage(storage.getItem(workspaceStorageKey));
  if (workspaceSnapshot.status === "invalid" || workspaceSnapshot.status === "unavailable") {
    throw new Error(`工作区设置存档异常，请先修复后再全量备份：${workspaceSnapshot.message}`);
  }

  const historySnapshot = parseCommandHistory(storage.getItem(commandHistoryKey));
  const persistentHistoryHostIds = historySnapshot.status === "ready"
    ? [...historySnapshot.persistentConnections]
    : [];

  const hostEncodings: Record<string, BackupTerminalEncoding> = {};
  const sftpBookmarks: FullBackupBookmarkGroup[] = [];

  for (const key of allStorageKeys(storage)) {
    if (key.startsWith(encodingPrefix)) {
      const hostId = key.slice(encodingPrefix.length);
      const raw = storage.getItem(key);
      if (hostId && raw && validTerminalEncodings.includes(raw as BackupTerminalEncoding)) {
        hostEncodings[hostId] = raw as BackupTerminalEncoding;
      }
    } else if (key.startsWith(sftpBookmarkPrefix)) {
      const rawKey = key.slice(sftpBookmarkPrefix.length);
      const rawVal = storage.getItem(key);
      if (!rawVal) continue;
      try {
        const tuple: unknown = JSON.parse(rawKey);
        const items: unknown = JSON.parse(rawVal);
        if (Array.isArray(tuple) && tuple.length === 5 && Array.isArray(items)) {
          const [hostId, address, port, user, sshAlias] = tuple;
          const bookmarks: FullBackupBookmark[] = items
            .map(item => typeof item === "string" ? { path: item } : item)
            .filter(isValidBookmark);
          const group: FullBackupBookmarkGroup = {
            hostId: String(hostId ?? ""),
            address: String(address ?? ""),
            port: Number(port),
            user: String(user ?? ""),
            sshAlias: sshAlias === null || sshAlias === undefined ? null : String(sshAlias),
            bookmarks,
          };
          if (bookmarks.length > 0 && isValidBookmarkGroup(group)) {
            sftpBookmarks.push(group);
          }
        }
      } catch {
        // Ignore malformed legacy bookmark keys rather than blocking backup.
      }
    }
  }

  const commonKeyRaw = storage.getItem(commonKeyStorageKey)?.trim();
  const commandSortRaw = storage.getItem(commandSortPreferenceKey);
  const commandSort = validCommandSortOrders.find(order => order === commandSortRaw);
  const quickPreviewRaw = storage.getItem(commandPreviewPreferenceKey);
  const quickCommandPreview = quickPreviewRaw === "true" ? true : quickPreviewRaw === "false" ? false : undefined;
  const sidebarRaw = storage.getItem(sidebarPreferenceKey);
  const sidebar = sidebarRaw === "hosts" || sidebarRaw === "commands" || sidebarRaw === "closed"
    ? sidebarRaw
    : sidebarRaw === "background"
      ? "hosts"
      : undefined;
  const sidebarWidthRaw = storage.getItem(sidebarWidthKey);
  const sidebarWidth = sidebarWidthRaw !== null
    && (sidebarWidthRaw === "default" || (Number.isInteger(Number(sidebarWidthRaw)) && Number(sidebarWidthRaw) >= 180 && Number(sidebarWidthRaw) <= 840))
    ? sidebarWidthRaw
    : undefined;
  const hostSortRaw = storage.getItem(hostSortKey);
  const hostSort = validHostSortOrders.find(order => order === hostSortRaw);
  const pasteRaw = storage.getItem(multilinePasteKey);
  const multilinePasteConfirm = pasteRaw === "true" ? true : pasteRaw === "false" ? false : undefined;

  let theme: FullBackupTheme | undefined;
  const themeRaw = storage.getItem(themeStorageKey);
  const legacyModeRaw = storage.getItem(legacyThemeModeKey);
  if (themeRaw !== null) {
    try {
      const parsed = JSON.parse(themeRaw) as { preset?: unknown; mode?: unknown };
      const modeCandidate = validThemeModes.includes(legacyModeRaw as BackupThemeMode)
        ? legacyModeRaw as BackupThemeMode
        : validThemeModes.includes(parsed?.mode as BackupThemeMode)
          ? parsed.mode as BackupThemeMode
          : undefined;
      if (typeof parsed?.preset === "string" && parsed.preset.trim() && modeCandidate) {
        theme = { preset: parsed.preset.trim(), mode: modeCandidate };
      }
    } catch {
      // Ignore malformed theme record.
    }
  }

  if (options.recordingSettings) {
    validateRecordingSettings(options.recordingSettings);
  }

  const app: FullBackupAppData = {
    hosts,
    ...(commonKeyRaw ? { commonKeyPath: commonKeyRaw } : {}),
    commands: commandSnapshot.commands,
    ...(commandSort ? { commandSort } : {}),
    ...(quickCommandPreview !== undefined ? { quickCommandPreview } : {}),
    portForwards: forwardSnapshot.rules,
    terminalTriggers,
    hostEncodings,
    sftpBookmarks,
    persistentHistoryHostIds,
    terminalSettings: { ...workspaceSnapshot.document.terminalSettings },
    recentHostIds: [...workspaceSnapshot.document.recentHostIds],
    workspacePreferences: { ...workspaceSnapshot.document.preferences },
    ...(sidebar ? { sidebar } : {}),
    ...(sidebarWidth ? { sidebarWidth } : {}),
    ...(hostSort ? { hostSort } : {}),
    ...(multilinePasteConfirm !== undefined ? { multilinePasteConfirm } : {}),
    ...(theme ? { theme } : {}),
    ...(options.recordingSettings ? { recordingSettings: { ...options.recordingSettings } } : {}),
  };

  return { app, extraExternalRefs: collectAppExternalRefs(app) };
}

export function createFullBackupPayload(
  app: FullBackupAppData,
  ssh?: SshBackupBundle,
  meta: { appVersion?: string; sourcePlatform?: string; createdAt?: string } = {},
): FullBackupPayload {
  const payload: FullBackupPayload = {
    format: fullBackupPayloadFormat,
    version: fullBackupVersion,
    createdAt: meta.createdAt ?? new Date().toISOString(),
    appVersion: meta.appVersion ?? "0.1.8",
    sourcePlatform: meta.sourcePlatform ?? "windows",
    app,
    ...(ssh ? { ssh } : {}),
  };
  return validatePayload(payload);
}

function encodeBase64(data: Uint8Array): string {
  const blocks: string[] = [];
  for (let at = 0; at < data.length; at += 8192) {
    blocks.push(String.fromCharCode(...data.subarray(at, at + 8192)));
  }
  return btoa(blocks.join(""));
}

function decodeBase64(value: unknown, minimum: number, maximum = minimum): Uint8Array<ArrayBuffer> {
  if (typeof value !== "string" || value.length > 4 * Math.ceil(maximum / 3)
    || value.length % 4 !== 0 || /[^A-Za-z0-9+/=]/u.test(value)) {
    throw new Error("全量备份文件编码无效或超过大小上限。");
  }
  let text: string;
  try { text = atob(value); }
  catch { throw new Error("全量备份文件编码无效。"); }
  if (text.length < minimum || text.length > maximum) throw new Error("全量备份文件编码长度无效。");
  return Uint8Array.from(text, ch => ch.charCodeAt(0));
}

async function deriveFullBackupKey(
  passphrase: string,
  salt: Uint8Array<ArrayBuffer>,
  usage: KeyUsage,
): Promise<CryptoKey> {
  if (!globalThis.crypto?.subtle) {
    throw new Error("当前环境无法使用加密备份，请在桌面应用或受支持的浏览器中打开。");
  }
  if (!passphrase.length || passphrase.length > fullBackupPassphraseMaximum) {
    throw new Error("请输入有效长度的备份口令。");
  }
  const secret = encoder.encode(passphrase);
  try {
    const material = await crypto.subtle.importKey("raw", secret, "PBKDF2", false, ["deriveKey"]);
    return await crypto.subtle.deriveKey(
      { name: "PBKDF2", salt, iterations: kdfIterations, hash: "SHA-256" },
      material,
      { name: "AES-GCM", length: 256 },
      false,
      [usage],
    );
  } finally {
    secret.fill(0);
  }
}

export async function encryptFullBackup(payload: FullBackupPayload, passphrase: string): Promise<string> {
  if (passphrase.length < fullBackupPassphraseMinimum) {
    throw new Error(`备份口令至少需要 ${fullBackupPassphraseMinimum} 个字符。`);
  }
  const validated = validatePayload(payload);
  const plaintext = encoder.encode(JSON.stringify(validated));
  try {
    if (plaintext.length > fullBackupPlaintextLimit) {
      throw new Error("全量备份内容超过 24 MiB 上限。");
    }
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveFullBackupKey(passphrase, salt, "encrypt");
    const ciphertext = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: fullBackupAad },
      key,
      plaintext,
    );
    return JSON.stringify({
      format: fullBackupFormat,
      version: fullBackupVersion,
      kdf: kdfName,
      iterations: kdfIterations,
      salt: encodeBase64(salt),
      iv: encodeBase64(iv),
      ciphertext: encodeBase64(new Uint8Array(ciphertext)),
    });
  } finally {
    plaintext.fill(0);
  }
}

export async function decryptFullBackup(raw: string, passphrase: string): Promise<FullBackupPayload> {
  if (raw.length > fullBackupFileLimit) {
    throw new Error("全量备份文件超过 34 MiB 上限。");
  }
  let parsed: unknown;
  try { parsed = JSON.parse(raw); }
  catch { throw new Error("备份文件不是有效的 JSON 加密归档。"); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("全量备份文件格式无效。");
  }
  const env = parsed as Record<string, unknown>;
  if (env.format === "suterm.host-backup") {
    throw new Error("这是旧版「仅主机资料」备份文件，请在「旧版主机备份」或兼容入口导入。");
  }
  if (env.format !== fullBackupFormat || env.version !== fullBackupVersion
    || env.kdf !== kdfName || env.iterations !== kdfIterations
    || Object.keys(env).length !== 7) {
    throw new Error("全量备份格式或版本无法识别。");
  }
  const salt = decodeBase64(env.salt, 16);
  const iv = decodeBase64(env.iv, 12);
  const ciphertext = decodeBase64(env.ciphertext, 16, fullBackupPlaintextLimit + 16);
  const key = await deriveFullBackupKey(passphrase, salt, "decrypt");
  let plaintext: Uint8Array;
  try {
    const decrypted = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv, additionalData: fullBackupAad },
      key,
      ciphertext,
    );
    plaintext = new Uint8Array(decrypted);
  } catch {
    throw new Error("无法解密全量备份，请核对口令和文件完整性。");
  }
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(plaintext);
    return validatePayload(JSON.parse(text));
  } finally {
    plaintext.fill(0);
  }
}

export function snapshotAppStorage(storage?: FullStorageLike): string {
  const store = getStorage(storage);
  const data: Record<string, string> = {};
  for (const key of allStorageKeys(store).sort()) {
    if (key.startsWith("suterm.") || key === themeStorageKey || key === legacyThemeModeKey) {
      const value = store.getItem(key);
      if (value !== null) data[key] = value;
    }
  }
  return JSON.stringify({
    format: "suterm.app-settings-rollback",
    version: 1,
    capturedAt: new Date().toISOString(),
    entries: data,
  });
}

function hostIdentity(host: Host): string {
  if (host.sshAlias) return JSON.stringify(["alias", host.sshAlias.toLowerCase()]);
  return JSON.stringify([
    host.address.toLowerCase(),
    host.configTarget ?? null,
    host.useConfigPort ? null : host.port,
    host.useConfigUser ? null : host.user,
    host.auth ?? "default",
    host.auth === "dedicated" ? host.keyPath : null,
    sshRouteKey(host),
  ]);
}

function forwardSignature(rule: ForwardRule): string {
  return JSON.stringify([rule.hostId, rule.kind, rule.localPort, rule.target.toLowerCase(), rule.targetPort]);
}

function commandSignature(command: SavedCommand): string {
  return JSON.stringify([command.name.trim(), command.template]);
}

function readBaselines(storage: FullStorageLike): AppRestoreBaselines {
  return {
    hostsRaw: storage.getItem(hostStorageKey),
    commandsRaw: storage.getItem(commandStorageKey),
    forwardsRaw: storage.getItem(forwardStorageKey),
    triggersRaw: storage.getItem(triggerStorageKey),
    workspaceRaw: storage.getItem(workspaceStorageKey),
  };
}

function baselinesEqual(a: AppRestoreBaselines, b: AppRestoreBaselines): boolean {
  return a.hostsRaw === b.hostsRaw
    && a.commandsRaw === b.commandsRaw
    && a.forwardsRaw === b.forwardsRaw
    && a.triggersRaw === b.triggersRaw
    && a.workspaceRaw === b.workspaceRaw;
}

function readCurrentTriggers(storage: FullStorageLike): FullBackupTriggerRule[] {
  const raw = storage.getItem(triggerStorageKey);
  if (raw === null) return [];
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new Error("本机输出触发规则存档格式异常，请先修复。"); }
  const doc = parsed as { version?: unknown; rules?: unknown };
  if (doc?.version !== 1 || !Array.isArray(doc.rules) || !doc.rules.every(isValidTriggerRule)) {
    throw new Error("本机输出触发规则存档格式异常，请先修复。");
  }
  return doc.rules;
}

interface ComputedAppPlan {
  preview: AppRestorePreview;
  nextHosts: Host[];
  nextCommonKeyPath?: string;
  nextCommands: SavedCommand[];
  nextForwards: ForwardRule[];
  nextTriggers: FullBackupTriggerRule[];
  nextEncodings: Record<string, BackupTerminalEncoding>;
  nextBookmarkEntries: Array<{ key: string; bookmarks: FullBackupBookmark[] }>;
  nextPersistentHistoryIds: string[];
  nextRecentHostIds: string[];
  nextTerminalSettings: TerminalSettings;
  nextWorkspacePreferences: WorkspacePreferences;
  scalarWrites: Array<[string, string]>;
  appliedTheme?: FullBackupTheme;
  appliedSidebar?: "hosts" | "commands" | null;
  recordingSettingsToApply?: RecordingSettings;
}

function computeAppPlan(
  payload: FullBackupPayload,
  mode: RestoreMode,
  storage: FullStorageLike,
  targetHomePath?: string,
): ComputedAppPlan {
  const validated = validatePayload(payload);
  const sourceHome = validated.ssh?.sourceHomePath;
  const baselines = readBaselines(storage);

  const currentHostsSnap = parseHostStorage(baselines.hostsRaw);
  const currentCommandsSnap = parseCommandStorage(baselines.commandsRaw);
  const currentForwardsSnap = parseForwardStorage(baselines.forwardsRaw);
  const currentWorkspaceSnap = parseWorkspaceStorage(baselines.workspaceRaw);

  if (mode === "merge") {
    if (currentHostsSnap.status === "invalid" || currentHostsSnap.status === "unavailable") {
      throw new Error(`本机主机配置异常，无法安全合并：${currentHostsSnap.message}`);
    }
    if (currentCommandsSnap.status !== "ready") {
      throw new Error(`本机常用指令异常，无法安全合并：${currentCommandsSnap.message}`);
    }
    if (currentForwardsSnap.status !== "ready") {
      throw new Error(`本机端口转发规则异常，无法安全合并：${currentForwardsSnap.message}`);
    }
    if (currentWorkspaceSnap.status === "invalid" || currentWorkspaceSnap.status === "unavailable") {
      throw new Error(`本机工作区设置异常，无法安全合并：${currentWorkspaceSnap.message}`);
    }
  }
  const currentTriggers = mode === "merge" ? readCurrentTriggers(storage) : [];
  const currentHistory = parseCommandHistory(storage.getItem(commandHistoryKey));

  let remappedKeyPaths = 0;
  const remappedIncomingHosts = validated.app.hosts.map(host => {
    if (!host.keyPath) return { ...host };
    const mapped = remapPathForHome(host.keyPath, sourceHome, targetHomePath);
    if (mapped.remapped) remappedKeyPaths++;
    return { ...host, keyPath: mapped.path };
  });

  let remappedCommonKey = validated.app.commonKeyPath;
  if (remappedCommonKey) {
    const mapped = remapPathForHome(remappedCommonKey, sourceHome, targetHomePath);
    if (mapped.remapped) remappedKeyPaths++;
    remappedCommonKey = mapped.path;
  }

  const hostIdMap = new Map<string, string>();
  const mapHostId = (id: string) => hostIdMap.get(id) ?? id;

  const addedHosts: Host[] = [];
  const skippedHosts: Array<{ host: Host; reason: "id" | "target" }> = [];
  let nextHosts: Host[];

  if (mode === "replace") {
    nextHosts = remappedIncomingHosts;
    addedHosts.push(...remappedIncomingHosts);
    for (const h of remappedIncomingHosts) hostIdMap.set(h.id, h.id);
  } else {
    const existing = currentHostsSnap.hosts;
    const existingIds = new Set(existing.map(h => h.id));
    const existingByTarget = new Map<string, Host>();
    for (const h of existing) {
      if (!h.removed) existingByTarget.set(hostIdentity(h), h);
    }
    nextHosts = [...existing];
    for (const incoming of remappedIncomingHosts) {
      const targetKey = hostIdentity(incoming);
      const matchedByTarget = existingByTarget.get(targetKey);
      if (matchedByTarget) {
        skippedHosts.push({ host: incoming, reason: "target" });
        hostIdMap.set(incoming.id, matchedByTarget.id);
        continue;
      }
      if (existingIds.has(incoming.id)) {
        skippedHosts.push({ host: incoming, reason: "id" });
        hostIdMap.set(incoming.id, incoming.id);
        continue;
      }
      existingIds.add(incoming.id);
      existingByTarget.set(targetKey, incoming);
      hostIdMap.set(incoming.id, incoming.id);
      addedHosts.push(incoming);
      nextHosts.push(incoming);
    }
  }

  // Commands
  let commandsAdded = 0;
  let commandsSkipped = 0;
  let nextCommands: SavedCommand[];
  if (mode === "replace") {
    nextCommands = validated.app.commands.map(c => ({ ...c, hostIds: c.hostIds.map(mapHostId) }));
    commandsAdded = nextCommands.length;
  } else {
    const existing = currentCommandsSnap.commands;
    const existingIds = new Set(existing.map(c => c.id));
    const existingSigs = new Set(existing.map(commandSignature));
    nextCommands = [...existing];
    for (const cmd of validated.app.commands) {
      if (existingIds.has(cmd.id) || existingSigs.has(commandSignature(cmd))) {
        commandsSkipped++;
        continue;
      }
      if (nextCommands.length >= commandRepositoryLimit) {
        commandsSkipped++;
        continue;
      }
      const mapped = { ...cmd, hostIds: [...new Set(cmd.hostIds.map(mapHostId))] };
      existingIds.add(mapped.id);
      existingSigs.add(commandSignature(mapped));
      nextCommands.push(mapped);
      commandsAdded++;
    }
  }

  // Port forwards
  let forwardsAdded = 0;
  let forwardsSkipped = 0;
  let nextForwards: ForwardRule[];
  if (mode === "replace") {
    nextForwards = validated.app.portForwards.map(r => ({ ...r, hostId: mapHostId(r.hostId) }));
    forwardsAdded = nextForwards.length;
  } else {
    const existing = currentForwardsSnap.rules;
    const existingIds = new Set(existing.map(r => r.id));
    const existingSigs = new Set(existing.map(forwardSignature));
    nextForwards = [...existing];
    for (const rule of validated.app.portForwards) {
      const mapped = { ...rule, hostId: mapHostId(rule.hostId) };
      if (existingIds.has(mapped.id) || existingSigs.has(forwardSignature(mapped)) || nextForwards.length >= 256) {
        forwardsSkipped++;
        continue;
      }
      existingIds.add(mapped.id);
      existingSigs.add(forwardSignature(mapped));
      nextForwards.push(mapped);
      forwardsAdded++;
    }
  }

  // Terminal triggers
  let triggersAdded = 0;
  let triggersSkipped = 0;
  let nextTriggers: FullBackupTriggerRule[];
  if (mode === "replace") {
    nextTriggers = validated.app.terminalTriggers.map(r => ({
      ...r,
      hostId: r.hostId ? mapHostId(r.hostId) : "",
    }));
    triggersAdded = nextTriggers.length;
  } else {
    const existingIds = new Set(currentTriggers.map(r => r.id));
    nextTriggers = [...currentTriggers];
    for (const rule of validated.app.terminalTriggers) {
      if (existingIds.has(rule.id) || nextTriggers.length >= 100) {
        triggersSkipped++;
        continue;
      }
      const mapped = { ...rule, hostId: rule.hostId ? mapHostId(rule.hostId) : "" };
      existingIds.add(mapped.id);
      nextTriggers.push(mapped);
      triggersAdded++;
    }
  }

  // Per-host encodings
  const nextEncodings: Record<string, BackupTerminalEncoding> = {};
  let encodingsApplied = 0;
  let encodingsSkipped = 0;
  for (const [oldHostId, encoding] of Object.entries(validated.app.hostEncodings)) {
    const targetId = mapHostId(oldHostId);
    if (mode === "merge" && storage.getItem(`${encodingPrefix}${targetId}`) !== null) {
      encodingsSkipped++;
      continue;
    }
    nextEncodings[targetId] = encoding;
    encodingsApplied++;
  }

  // SFTP bookmarks
  const nextBookmarkEntries: Array<{ key: string; bookmarks: FullBackupBookmark[] }> = [];
  let addedBookmarkGroups = 0;
  let addedBookmarks = 0;
  let skippedBookmarks = 0;
  for (const group of validated.app.sftpBookmarks) {
    const mappedHostId = mapHostId(group.hostId);
    const key = sftpBookmarkPrefix + JSON.stringify([mappedHostId, group.address, group.port, group.user, group.sshAlias]);
    if (mode === "replace") {
      nextBookmarkEntries.push({ key, bookmarks: group.bookmarks });
      addedBookmarkGroups++;
      addedBookmarks += group.bookmarks.length;
    } else {
      let existing: FullBackupBookmark[] = [];
      const raw = storage.getItem(key);
      if (raw) {
        try {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            existing = parsed
              .map(item => typeof item === "string" ? { path: item } : item)
              .filter(isValidBookmark);
          }
        } catch {
          existing = [];
        }
      }
      const seenPaths = new Set(existing.map(b => b.path));
      const merged = [...existing];
      let groupAdded = 0;
      for (const bm of group.bookmarks) {
        if (seenPaths.has(bm.path) || merged.length >= 24) {
          skippedBookmarks++;
          continue;
        }
        seenPaths.add(bm.path);
        merged.push(bm);
        groupAdded++;
        addedBookmarks++;
      }
      if (groupAdded > 0) {
        if (existing.length === 0) addedBookmarkGroups++;
        nextBookmarkEntries.push({ key, bookmarks: merged });
      }
    }
  }

  // Persistent command history host toggles
  const currentPersistent = currentHistory.status === "ready" ? [...currentHistory.persistentConnections] : [];
  let nextPersistentHistoryIds: string[];
  let persistentAdded = 0;
  if (mode === "replace") {
    nextPersistentHistoryIds = [...new Set(validated.app.persistentHistoryHostIds.map(mapHostId))];
    persistentAdded = nextPersistentHistoryIds.length;
  } else {
    const set = new Set(currentPersistent);
    for (const id of validated.app.persistentHistoryHostIds) {
      const mapped = mapHostId(id);
      if (!set.has(mapped)) {
        set.add(mapped);
        persistentAdded++;
      }
    }
    nextPersistentHistoryIds = [...set];
  }

  // Workspace preferences, terminal settings, recent hosts & global scalar settings
  const scalarWrites: Array<[string, string]> = [];
  const maybeSetScalar = (key: string, value: string | undefined) => {
    if (value === undefined) return;
    if (mode === "replace" || storage.getItem(key) === null) {
      scalarWrites.push([key, value]);
    }
  };

  maybeSetScalar(commonKeyStorageKey, remappedCommonKey);
  maybeSetScalar(commandSortPreferenceKey, validated.app.commandSort);
  maybeSetScalar(
    commandPreviewPreferenceKey,
    validated.app.quickCommandPreview !== undefined ? String(validated.app.quickCommandPreview) : undefined,
  );
  maybeSetScalar(sidebarPreferenceKey, validated.app.sidebar);
  maybeSetScalar(sidebarWidthKey, validated.app.sidebarWidth);
  maybeSetScalar(hostSortKey, validated.app.hostSort);
  maybeSetScalar(
    multilinePasteKey,
    validated.app.multilinePasteConfirm !== undefined ? String(validated.app.multilinePasteConfirm) : undefined,
  );

  let appliedTheme: FullBackupTheme | undefined;
  if (validated.app.theme && (mode === "replace" || storage.getItem(themeStorageKey) === null)) {
    appliedTheme = validated.app.theme;
    scalarWrites.push([themeStorageKey, JSON.stringify(validated.app.theme)]);
    scalarWrites.push([legacyThemeModeKey, validated.app.theme.mode]);
  }

  let appliedSidebar: "hosts" | "commands" | null | undefined;
  if (validated.app.sidebar && (mode === "replace" || storage.getItem(sidebarPreferenceKey) === null)) {
    appliedSidebar = validated.app.sidebar === "closed" ? null : validated.app.sidebar;
  }

  const nextTerminalSettings = mode === "replace" || currentWorkspaceSnap.status === "missing"
    ? { ...validated.app.terminalSettings }
    : { ...currentWorkspaceSnap.document.terminalSettings };

  const nextWorkspacePreferences = mode === "replace" || currentWorkspaceSnap.status === "missing"
    ? { ...validated.app.workspacePreferences }
    : { ...currentWorkspaceSnap.document.preferences };

  const mappedBackupRecents = validated.app.recentHostIds.map(mapHostId);
  const nextRecentHostIds = mode === "replace"
    ? [...new Set(mappedBackupRecents)].slice(0, MAX_RECENT_HOSTS)
    : [...new Set([...currentWorkspaceSnap.document.recentHostIds, ...mappedBackupRecents])].slice(0, MAX_RECENT_HOSTS);

  const recordingSettingsToApply = validated.app.recordingSettings && mode === "replace"
    ? { ...validated.app.recordingSettings }
    : validated.app.recordingSettings && mode === "merge"
      ? undefined
      : undefined;

  const preview: AppRestorePreview = {
    mode,
    hosts: {
      added: addedHosts,
      skipped: skippedHosts,
      replacedExisting: mode === "replace" ? currentHostsSnap.hosts.filter(h => !h.removed).length : 0,
    },
    commands: { added: commandsAdded, skipped: commandsSkipped, total: validated.app.commands.length },
    portForwards: {
      added: forwardsAdded,
      skipped: forwardsSkipped,
      total: validated.app.portForwards.length,
      autoStartCount: nextForwards.filter(r => r.autoStart).length,
    },
    terminalTriggers: {
      added: triggersAdded,
      skipped: triggersSkipped,
      total: validated.app.terminalTriggers.length,
    },
    hostEncodings: { applied: encodingsApplied, skipped: encodingsSkipped },
    sftpBookmarks: {
      addedGroups: addedBookmarkGroups,
      addedBookmarks,
      skippedBookmarks,
    },
    persistentHistoryHosts: { added: persistentAdded },
    preferencesWillOverwrite: mode === "replace",
    recordingSettingsIncluded: !!validated.app.recordingSettings,
    remappedKeyPaths,
    baselines,
  };

  return {
    preview,
    nextHosts,
    nextCommonKeyPath: remappedCommonKey,
    nextCommands,
    nextForwards,
    nextTriggers,
    nextEncodings,
    nextBookmarkEntries,
    nextPersistentHistoryIds,
    nextRecentHostIds,
    nextTerminalSettings,
    nextWorkspacePreferences,
    scalarWrites,
    appliedTheme,
    appliedSidebar,
    recordingSettingsToApply,
  };
}

export function previewAppRestore(
  payload: FullBackupPayload,
  mode: RestoreMode,
  options: { storage?: FullStorageLike; targetHomePath?: string } = {},
): AppRestorePreview {
  const storage = getStorage(options.storage);
  return computeAppPlan(payload, mode, storage, options.targetHomePath).preview;
}

export async function applyAppRestore(
  payload: FullBackupPayload,
  mode: RestoreMode,
  options: {
    storage?: FullStorageLike;
    withLock?: <T>(name: string, action: () => T | Promise<T>) => Promise<T>;
    targetHomePath?: string;
    expectedBaselines?: AppRestoreBaselines;
  } = {},
): Promise<AppRestoreResult> {
  const storage = getStorage(options.storage);
  const execute = (): AppRestoreResult => {
    const currentBaselines = readBaselines(storage);
    if (options.expectedBaselines && !baselinesEqual(currentBaselines, options.expectedBaselines)) {
      throw new Error("本机应用配置在预览后已发生变化，请重新核对预览后再确认恢复。");
    }

    const plan = computeAppPlan(payload, mode, storage, options.targetHomePath);
    const restoredKeys = new Set<string>();

    // In replace mode, clear stale dynamic keys first before restoring exact backup set.
    if (mode === "replace") {
      for (const key of allStorageKeys(storage)) {
        if (key.startsWith(encodingPrefix) || key.startsWith(sftpBookmarkPrefix)) {
          storage.removeItem(key);
          restoredKeys.add(key);
        }
      }
      if (!plan.nextCommonKeyPath) {
        storage.removeItem(commonKeyStorageKey);
        restoredKeys.add(commonKeyStorageKey);
      }
    }

    // Core structured stores
    storage.setItem(hostStorageKey, JSON.stringify(plan.nextHosts));
    restoredKeys.add(hostStorageKey);

    storage.setItem(commandStorageKey, JSON.stringify({ version: 1, commands: plan.nextCommands }));
    restoredKeys.add(commandStorageKey);

    storage.setItem(forwardStorageKey, JSON.stringify({ version: 2, rules: plan.nextForwards }));
    restoredKeys.add(forwardStorageKey);

    storage.setItem(triggerStorageKey, JSON.stringify({ version: 1, rules: plan.nextTriggers }));
    restoredKeys.add(triggerStorageKey);

    for (const [hostId, encoding] of Object.entries(plan.nextEncodings)) {
      const key = `${encodingPrefix}${hostId}`;
      storage.setItem(key, encoding);
      restoredKeys.add(key);
    }

    for (const entry of plan.nextBookmarkEntries) {
      storage.setItem(entry.key, JSON.stringify(entry.bookmarks));
      restoredKeys.add(entry.key);
    }

    // Update persistent history connections while preserving existing command records
    const currentHistory = parseCommandHistory(storage.getItem(commandHistoryKey));
    if (currentHistory.status === "ready") {
      const persistentSet = new Set(plan.nextPersistentHistoryIds);
      const preservedRecords = mode === "replace"
        ? currentHistory.records.filter(r => persistentSet.has(r.connectionId))
        : [...currentHistory.records];
      if (plan.nextPersistentHistoryIds.length > 0 || preservedRecords.length > 0 || mode === "replace") {
        storage.setItem(
          commandHistoryKey,
          JSON.stringify({
            version: 1,
            persistentConnections: plan.nextPersistentHistoryIds,
            records: preservedRecords,
          }),
        );
        restoredKeys.add(commandHistoryKey);
      }
    }

    // Scalar preferences & theme
    for (const [key, value] of plan.scalarWrites) {
      storage.setItem(key, value);
      restoredKeys.add(key);
    }

    // Workspace document: preserve live tabs/sessions while restoring settings, preferences & recent hosts
    const currentWs = parseWorkspaceStorage(storage.getItem(workspaceStorageKey));
    const baseDoc: WorkspaceDocument = currentWs.status === "ready"
      ? currentWs.document
      : {
        version: 1,
        workspace: { tabs: [], activeTabId: null },
        sessions: [],
        recentHostIds: [],
        terminalSettings: { ...defaultTerminalSettings },
        preferences: { connectionsOpen: true, commandsOpen: false },
      };
    const nextDoc: WorkspaceDocument = {
      ...baseDoc,
      recentHostIds: plan.nextRecentHostIds,
      terminalSettings: plan.nextTerminalSettings,
      preferences: plan.nextWorkspacePreferences,
    };
    storage.setItem(workspaceStorageKey, JSON.stringify(nextDoc));
    restoredKeys.add(workspaceStorageKey);

    const hostStorage = parseHostStorage(storage.getItem(hostStorageKey));
    const workspaceStorage = parseWorkspaceStorage(storage.getItem(workspaceStorageKey));

    return {
      mode,
      restoredKeys: [...restoredKeys],
      hostStorage,
      workspaceStorage,
      appliedTheme: plan.appliedTheme,
      appliedTerminalSettings: plan.nextTerminalSettings,
      appliedSidebar: plan.appliedSidebar,
      recordingSettingsToApply: plan.recordingSettingsToApply,
      summary: {
        hostsAdded: plan.preview.hosts.added.length,
        hostsSkipped: plan.preview.hosts.skipped.length,
        commandsAdded: plan.preview.commands.added,
        forwardsAdded: plan.preview.portForwards.added,
        triggersAdded: plan.preview.terminalTriggers.added,
        encodingsApplied: plan.preview.hostEncodings.applied,
        bookmarksAdded: plan.preview.sftpBookmarks.addedBookmarks,
        remappedKeyPaths: plan.preview.remappedKeyPaths,
      },
    };
  };

  if (options.withLock) {
    return await options.withLock("suterm.full-backup.restore", execute);
  }
  if (typeof navigator !== "undefined" && navigator.locks) {
    return await navigator.locks.request("suterm.full-backup.restore", execute);
  }
  return execute();
}
