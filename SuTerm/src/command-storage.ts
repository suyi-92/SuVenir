import type { ShellKind } from "./shell-integration.ts";

export const commandStorageKey = "suterm.commands.v1";
export const commandSortPreferenceKey = "suterm.command-sort.v1";
export const commandPreviewPreferenceKey = "suterm.quick-command-preview.v1";
export const commandRepositoryLimit = 2_000;
const commandSortOrders = ["name-asc", "name-desc", "added-newest", "added-oldest", "group", "manual"] as const;
export type CommandSortOrder = typeof commandSortOrders[number];
export type CommandDropPosition = "before" | "after";
export interface CommandGroupSection {
  group: string;
  commands: SavedCommand[];
}
export type CommandSidebarDropTarget =
  | { kind: "command"; id: string; position: CommandDropPosition }
  | { kind: "group"; group: string; position: "start" | "end" };
const defaultCommandSortOrder: CommandSortOrder = "name-asc";
const commandCollator = new Intl.Collator(undefined, { numeric: true });
export interface CommandParameter {
  name: string;
  label: string;
  kind: "text" | "choice" | "secret";
  required: boolean;
  choices?: string[];
  defaultValue?: string;
}
export interface SavedCommand {
  id: string;
  name: string;
  group: string;
  description: string;
  template: string;
  pinned: boolean;
  addedAt?: number;
  hostIds: string[];
  hostGroups: string[];
  parameters: CommandParameter[];
}
export interface CommandRepository {
  status: "ready" | "invalid" | "unavailable";
  raw: string | null;
  commands: SavedCommand[];
  message: string;
}
export interface CommandStorageAccess {
  storage?: Pick<Storage, "getItem" | "setItem">;
  withLock?: <T>(action: () => T) => Promise<T>;
}
const boundedText = (value: unknown, max: number) => typeof value === "string" && value.length <= max && !value.includes("\0");
const uniqueStrings = (value: unknown, max = 256): value is string[] => Array.isArray(value) && value.length <= max
  && value.every(item => boundedText(item, 256) && item.length > 0) && new Set(value).size === value.length;

export function isCommandParameter(value: unknown): value is CommandParameter {
  if (!value || typeof value !== "object") return false;
  const item = value as CommandParameter;
  return Object.keys(item).every(key => ["name", "label", "kind", "required", "choices", "defaultValue"].includes(key))
    && typeof item.name === "string" && /^[A-Za-z][A-Za-z0-9_]{0,63}$/u.test(item.name)
    && boundedText(item.label, 256) && item.label.trim().length > 0 && typeof item.required === "boolean"
    && ["text", "choice", "secret"].includes(item.kind)
    && (item.kind === "choice" ? uniqueStrings(item.choices, 128) && item.choices.length > 0 : item.choices === undefined)
    && (item.kind === "secret" ? item.defaultValue === undefined : item.defaultValue === undefined || boundedText(item.defaultValue, 16_384))
    && (item.kind !== "choice" || item.defaultValue === undefined || item.choices!.includes(item.defaultValue));
}

export function isSavedCommand(value: unknown): value is SavedCommand {
  if (!value || typeof value !== "object") return false;
  const command = value as SavedCommand;
  return Object.keys(command).every(key => ["id", "name", "group", "description", "template", "pinned", "addedAt", "hostIds", "hostGroups", "parameters"].includes(key))
    && boundedText(command.id, 256) && !!command.id && boundedText(command.name, 256) && !!command.name.trim()
    && boundedText(command.group, 256) && boundedText(command.description, 4_096)
    && boundedText(command.template, 65_536) && !!command.template.trim() && typeof command.pinned === "boolean"
    && (command.addedAt === undefined || Number.isInteger(command.addedAt) && command.addedAt >= 0 && command.addedAt <= 8_640_000_000_000_000)
    && uniqueStrings(command.hostIds) && uniqueStrings(command.hostGroups)
    && Array.isArray(command.parameters) && command.parameters.length <= 64 && command.parameters.every(isCommandParameter)
    && new Set(command.parameters.map(parameter => parameter.name)).size === command.parameters.length;
}

export function parseCommandStorage(raw: string | null): CommandRepository {
  if (raw === null) return { status: "ready", raw, commands: defaultCommands(), message: "" };
  try {
    const value = JSON.parse(raw);
    if (value?.version === 1 && Array.isArray(value.commands) && value.commands.length <= commandRepositoryLimit
      && value.commands.every(isSavedCommand) && new Set(value.commands.map((command: SavedCommand) => command.id)).size === value.commands.length) {
      return { status: "ready", raw, commands: value.commands, message: "" };
    }
  } catch { /* Keep the original bytes available for export. */ }
  return { status: "invalid", raw, commands: [], message: "命令仓库存档损坏或版本较新，原文已保留，保存已暂停。" };
}

export function readCommandStorage(access: CommandStorageAccess = {}): CommandRepository {
  try { return parseCommandStorage((access.storage ?? localStorage).getItem(commandStorageKey)); }
  catch { return { status: "unavailable", raw: null, commands: [], message: "无法读取命令仓库，草稿可保留，请检查存储权限后重新读取。" }; }
}

export function exportCommands(commands: readonly SavedCommand[]): string {
  return JSON.stringify({ version: 1, commands }, null, 2);
}

export async function saveCommands(commands: SavedCommand[], sourceRaw: string | null, access: CommandStorageAccess = {}) {
  const commit = () => {
    const current = readCommandStorage(access);
    const fail = (message: string) => ({ ok: false, snapshot: current, message });
    if (current.status !== "ready") return fail(current.message);
    if (current.raw !== sourceRaw) return fail("命令仓库已在其他窗口改变。当前草稿已保留，请重新读取后合并。 ");
    const previous = new Map(current.commands.map(command => [command.id, command]));
    const now = Date.now();
    const dated = commands.map(command => {
      if (!command || command.addedAt !== undefined) return command;
      const existing = previous.get(command.id);
      const addedAt = existing ? existing.addedAt : now;
      return addedAt === undefined ? command : { ...command, addedAt };
    });
    const next = parseCommandStorage(exportCommands(dated));
    if (next.status !== "ready") return fail("命令字段无效、ID 重复或数量超过 2,000，草稿尚未保存。 ");
    try { (access.storage ?? localStorage).setItem(commandStorageKey, next.raw!); }
    catch { return fail("命令保存失败，当前草稿已保留，请检查空间或存储权限后重试。 "); }
    return { ok: true, snapshot: next, message: "" };
  };
  try {
    if (access.withLock) return await access.withLock(commit);
    if (typeof navigator !== "undefined" && navigator.locks) return await navigator.locks.request(commandStorageKey, commit);
  } catch { /* A failed lock never falls through to an unprotected write. */ }
  return { ok: false, snapshot: readCommandStorage(access), message: "无法获得命令仓库保存锁，草稿已保留，请重试。" };
}

export async function repairCommandStorage(raw: string, sourceRaw: string, access: CommandStorageAccess = {}) {
  const commit = () => {
    const current = readCommandStorage(access);
    const fail = (message: string) => ({ ok: false, snapshot: current, message });
    if (current.status !== "invalid" || current.raw !== sourceRaw) return fail("仓库原文已变化，请重新读取并核对后恢复。");
    const candidate = parseCommandStorage(raw);
    if (candidate.status !== "ready") return fail("导入文件不是受支持的命令仓库，原文已保留。");
    try {
      const storage = access.storage ?? localStorage;
      let backupKey: string;
      do { backupKey = `${commandStorageKey}.recovery.${Date.now()}.${crypto.randomUUID()}`; } while (storage.getItem(backupKey) !== null);
      storage.setItem(backupKey, sourceRaw);
      storage.setItem(commandStorageKey, raw);
    } catch { return fail("恢复写入失败。已成功写入的恢复前备份仍会保留，请检查空间和权限后重新读取。"); }
    return { ok: true, snapshot: candidate, message: "仓库已恢复，恢复前原文已保存为独立备份。" };
  };
  try {
    if (access.withLock) return await access.withLock(commit);
    if (typeof navigator !== "undefined" && navigator.locks) return await navigator.locks.request(commandStorageKey, commit);
  } catch { /* Leave both the imported draft and source available for retry. */ }
  return { ok: false, snapshot: readCommandStorage(access), message: "无法获得仓库恢复锁，导入稿与原文已保留。" };
}

export function importCommands(current: readonly SavedCommand[], raw: string, conflicts: "reject" | "replace" | "copy" = "reject"): SavedCommand[] {
  if (raw.length > 8 * 1024 * 1024) throw new Error("导入文件超过 8 MiB。 ");
  const imported = parseCommandStorage(raw);
  if (imported.status !== "ready") throw new Error(imported.message);
  const merged = new Map(current.map(command => [command.id, command]));
  for (const command of imported.commands) {
    const existing = merged.get(command.id);
    if (!existing) {
      merged.set(command.id, command);
      continue;
    }
    if (conflicts === "reject") throw new Error(`命令 ID 冲突 ${command.name}，请选择替换或另存副本。`);
    const { addedAt, ...fields } = command;
    if (conflicts === "copy") {
      const copy = { ...fields, id: crypto.randomUUID() };
      merged.set(copy.id, copy);
    } else {
      merged.set(command.id, existing.addedAt === undefined ? fields : { ...fields, addedAt: existing.addedAt });
    }
  }
  if (merged.size > commandRepositoryLimit) throw new Error("导入后超过 2,000 条命令，尚未保存。 ");
  return [...merged.values()];
}

export function commandApplies(command: SavedCommand, target: { hostId: string; group: string }): boolean {
  return !command.hostIds.length && !command.hostGroups.length
    || command.hostIds.includes(target.hostId) || command.hostGroups.includes(target.group);
}

export function sortCommands(commands: readonly SavedCommand[], order: CommandSortOrder = defaultCommandSortOrder): SavedCommand[] {
  return [...commands].sort((left, right) => {
    if (left.pinned !== right.pinned) return Number(right.pinned) - Number(left.pinned);
    if (order === "manual") return 0;
    if (order === "added-newest" || order === "added-oldest") {
      // Undated commands share one position and keep their storage order.
      const chronology = (left.addedAt ?? -1) - (right.addedAt ?? -1);
      return order === "added-oldest" ? chronology : -chronology;
    }
    if (order === "group") {
      const leftGroup = left.group.trim(), rightGroup = right.group.trim();
      if (leftGroup !== rightGroup) {
        if (!leftGroup || !rightGroup) return leftGroup ? -1 : 1;
        return commandCollator.compare(leftGroup, rightGroup) || (leftGroup < rightGroup ? -1 : 1);
      }
    }
    const names = commandCollator.compare(left.name, right.name);
    return order === "name-desc" ? -names : names;
  });
}

export function reorderVisibleCommands(
  commands: readonly SavedCommand[], order: CommandSortOrder, visibleIds: ReadonlySet<string>,
  sourceId: string, targetId: string, position: CommandDropPosition,
  { keepStoredSlots = false }: { keepStoredSlots?: boolean } = {},
): SavedCommand[] | null {
  if (sourceId === targetId || !visibleIds.has(sourceId) || !visibleIds.has(targetId)) return null;
  const sorted = sortCommands(commands, order);
  const source = sorted.find(command => command.id === sourceId);
  if (!source) return null;

  // Hidden commands keep their slots in the selected baseline. A move also preserves the pinned tier.
  const inLane = (command: SavedCommand) => command.pinned === source.pinned && visibleIds.has(command.id);
  const lane = sorted.filter(inLane);
  const previous = lane.findIndex(command => command.id === sourceId);
  lane.splice(previous, 1);
  const target = lane.findIndex(command => command.id === targetId);
  if (target < 0) return null;
  const next = target + Number(position === "after");
  if (previous === next) return null;
  lane.splice(next, 0, source);
  let index = 0;
  return (keepStoredSlots ? commands : sorted).map(command => inLane(command) ? lane[index++] : command);
}

export function searchCommands(commands: readonly SavedCommand[], query: string, group = "", order?: CommandSortOrder): SavedCommand[] {
  const words = query.trim().toLocaleLowerCase().split(/\s+/u).filter(Boolean);
  return sortCommands(commands.filter(command => (!group || command.group === group)
    && words.every(word => `${command.name}\n${command.description}\n${command.group}\n${command.template}`.toLocaleLowerCase().includes(word))), order);
}

function commandMatchesQuery(command: SavedCommand, words: readonly string[]): boolean {
  if (!words.length) return true;
  const haystack = `${command.name}\n${command.description}\n${command.group}\n${command.template}`.toLocaleLowerCase();
  return words.every(word => haystack.includes(word));
}

function orderedGroupNames(commands: readonly SavedCommand[], order: CommandSortOrder): string[] {
  const names = [...new Set(commands.map(command => command.group.trim()))];
  if (order === "group") {
    names.sort((left, right) => Number(!left) - Number(!right) || commandCollator.compare(left, right) || (left < right ? -1 : 1));
  }
  return names;
}

function buildGroupBuckets(commands: readonly SavedCommand[], order: CommandSortOrder): {
  groupOrder: string[];
  buckets: Map<string, SavedCommand[]>;
} {
  const groupOrder = orderedGroupNames(commands, order);
  const buckets = new Map<string, SavedCommand[]>(groupOrder.map(group => [group, []]));
  const baseline = order === "manual" ? commands : sortCommands(commands, order);
  for (const command of baseline) {
    buckets.get(command.group.trim())?.push(command);
  }
  return { groupOrder, buckets };
}

export function groupSidebarCommands(
  commands: readonly SavedCommand[],
  query: string,
  order: CommandSortOrder = defaultCommandSortOrder,
): CommandGroupSection[] {
  const words = query.trim().toLocaleLowerCase().split(/\s+/u).filter(Boolean);
  const { groupOrder, buckets } = buildGroupBuckets(commands, order);
  return groupOrder.flatMap(group => {
    const matching = (buckets.get(group) ?? []).filter(command => commandMatchesQuery(command, words));
    return matching.length ? [{ group, commands: matching }] : [];
  });
}

export function moveSidebarCommand(
  commands: readonly SavedCommand[],
  order: CommandSortOrder,
  visibleIds: ReadonlySet<string>,
  sourceId: string,
  target: CommandSidebarDropTarget,
): SavedCommand[] | null {
  if (!visibleIds.has(sourceId)) return null;
  const source = commands.find(command => command.id === sourceId);
  if (!source) return null;
  if (target.kind === "command" && (target.id === sourceId || !visibleIds.has(target.id))) return null;

  const { groupOrder, buckets } = buildGroupBuckets(commands, order);
  const sourceGroup = source.group.trim();
  const sourceBucket = buckets.get(sourceGroup);
  if (!sourceBucket) return null;

  const targetGroup = target.kind === "command"
    ? commands.find(command => command.id === target.id)?.group.trim()
    : target.group.trim();
  if (targetGroup === undefined) return null;
  const targetBucket = buckets.get(targetGroup);
  if (!targetBucket) return null;

  const beforeVisibleTarget = sourceGroup === targetGroup
    ? targetBucket.filter(command => visibleIds.has(command.id)).map(command => command.id)
    : null;

  const sourceIndex = sourceBucket.findIndex(command => command.id === sourceId);
  if (sourceIndex < 0) return null;
  sourceBucket.splice(sourceIndex, 1);

  let insertAt: number;
  if (target.kind === "command") {
    const targetIndex = targetBucket.findIndex(command => command.id === target.id);
    if (targetIndex < 0) return null;
    insertAt = targetIndex + Number(target.position === "after");
  } else {
    insertAt = target.position === "start" ? 0 : targetBucket.length;
  }

  const moved = sourceGroup === targetGroup ? source : { ...source, group: targetGroup };
  targetBucket.splice(insertAt, 0, moved);

  if (beforeVisibleTarget) {
    const afterVisibleTarget = targetBucket.filter(command => visibleIds.has(command.id)).map(command => command.id);
    if (beforeVisibleTarget.length === afterVisibleTarget.length
      && beforeVisibleTarget.every((id, index) => id === afterVisibleTarget[index])) {
      return null;
    }
  }

  const next = groupOrder.flatMap(group => buckets.get(group) ?? []);
  if (order === "manual" && next.length === commands.length && next.every((item, index) => item === commands[index])) {
    return null;
  }
  return next;
}

export function reorderSidebarGroups(
  commands: readonly SavedCommand[],
  order: CommandSortOrder,
  visibleGroups: ReadonlySet<string>,
  sourceGroup: string,
  targetGroup: string,
  position: CommandDropPosition,
): SavedCommand[] | null {
  const source = sourceGroup.trim();
  const target = targetGroup.trim();
  if (source === target || !visibleGroups.has(source) || !visibleGroups.has(target)) return null;

  const { groupOrder, buckets } = buildGroupBuckets(commands, order);
  const visibleOrder = groupOrder.filter(group => visibleGroups.has(group));
  const previous = visibleOrder.indexOf(source);
  if (previous < 0) return null;
  visibleOrder.splice(previous, 1);
  const targetIndex = visibleOrder.indexOf(target);
  if (targetIndex < 0) return null;
  const nextIndex = targetIndex + Number(position === "after");
  if (previous === nextIndex) return null;
  visibleOrder.splice(nextIndex, 0, source);

  let visibleCursor = 0;
  const nextGroupOrder = groupOrder.map(group => visibleGroups.has(group) ? visibleOrder[visibleCursor++] : group);
  return nextGroupOrder.flatMap(group => buckets.get(group) ?? []);
}

export function quoteShellArgument(value: string, shell: ShellKind): string {
  if (value.includes("\0")) throw new Error("Shell 参数包含 NUL，无法发送。 ");
  const controls: Record<string, string> = { "\r": "r", "\n": "n", "\t": "t" };
  if (shell === "powershell") {
    if (/[\r\n\t]/u.test(value)) return `"${value.replaceAll("`", "``").replaceAll("$", "`$").replace(/["\u201c\u201d]/gu, character => "`" + character)
      .replace(/[\r\n\t]/gu, character => "`" + controls[character])}"`;
    return `'${value.replace(/['\u2018\u2019]/gu, "$&$&")}'`;
  }
  if (shell === "fish") {
    const escaped = value.replaceAll("\\", "\\\\").replaceAll("'", "\\'")
      .replace(/[\r\n\t]/gu, character => `'\\${controls[character]}'`);
    return `'${escaped}'`;
  }
  if (shell === "nushell") return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("\r", "\\r").replaceAll("\n", "\\n").replaceAll("\t", "\\t")}"`;
  if (/[\r\n\t]/u.test(value)) return `$'${value.replaceAll("\\", "\\\\").replaceAll("'", "\\'").replace(/[\r\n\t]/gu, character => "\\" + controls[character])}'`;
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

export interface PreparedCommand { text: string; redactedText: string; secretValues: string[] }
export function prepareCommand(command: SavedCommand, values: Readonly<Record<string, string>>, shell: ShellKind): PreparedCommand {
  if (!isSavedCommand(command)) throw new Error("命令定义无效。 ");
  const parameters = new Map(command.parameters.map(parameter => [parameter.name, parameter]));
  const secrets: string[] = [];
  const replacements = new Map<string, { value: string; display: string }>();
  for (const parameter of command.parameters) {
    const value = (Object.hasOwn(values, parameter.name) ? values[parameter.name] : undefined) ?? parameter.defaultValue ?? "";
    if (typeof value !== "string") throw new Error(`参数 ${parameter.label} 需要文本值。`);
    if (value.length > 16_384 || value.includes("\0")) throw new Error(`参数 ${parameter.label} 长度超限或包含 NUL。`);
    if (parameter.required && !value) throw new Error(`请填写参数 ${parameter.label}。`);
    if (parameter.kind === "choice" && !parameter.choices!.includes(value)) throw new Error(`参数 ${parameter.label} 不在可选项中。`);
    if (parameter.kind === "secret" && value) secrets.push(value);
    replacements.set(parameter.name, { value: quoteShellArgument(value, shell), display: quoteShellArgument(parameter.kind === "secret" ? "<secret>" : value, shell) });
  }
  let quote = "", escaped = false, cursor = 0, text = "", redactedText = "";
  const expression = /\{\{([A-Za-z][A-Za-z0-9_]*)\}\}/gu;
  for (const match of command.template.matchAll(expression)) {
    const start = match.index;
    const segment = command.template.slice(cursor, start);
    for (const character of segment) {
      if (escaped) { escaped = false; continue; }
      if (character === "\\" && quote !== "'") { escaped = true; continue; }
      if (quote) { if (character === quote) quote = ""; }
      else if (["'", '"', "`"].includes(character)) quote = character;
    }
    const before = command.template[start - 1], after = command.template[start + match[0].length];
    if (quote || escaped || before !== undefined && !/[\s=|&;<>(]/u.test(before) || after !== undefined && !/[\s|&;<>)]/u.test(after)) {
      throw new Error(`参数 {{${match[1]}}} 需放在引号外，作为完整参数。`);
    }
    if (!parameters.has(match[1])) throw new Error(`未定义参数 ${match[1]}。`);
    const replacement = replacements.get(match[1])!;
    text += segment + replacement.value; redactedText += segment + replacement.display;
    cursor = start + match[0].length;
  }
  text += command.template.slice(cursor); redactedText += command.template.slice(cursor);
  if (text.length > 65_536) throw new Error("展开后的命令超过 65,536 字符，请减少参数或模板长度。");
  if (/\{\{|\}\}/u.test(command.template.replace(expression, ""))) throw new Error("模板参数格式应为 {{name}}。 ");
  return { text, redactedText, secretValues: secrets };
}

export function prepareQuickCommand(command: SavedCommand, values: Readonly<Record<string, string>>, shell: ShellKind): PreparedCommand {
  const prepared = prepareCommand(command, values, shell);
  // Only peel away line endings from a printable single line, keeping its spaces intact.
  const singleLine = /^([\r\n]*)([^\x00-\x1f\x7f-\x9f]+)([\r\n]*)$/u.exec(prepared.text);
  if (!singleLine) return prepared;
  const [, leading, text, trailing] = singleLine;
  if ((!leading && !trailing) || !text.trim()) return prepared;
  const redactedText = prepared.redactedText.slice(leading.length, prepared.redactedText.length - trailing.length);
  return { ...prepared, text, redactedText };
}

export function newSavedCommand(): SavedCommand {
  return { id: crypto.randomUUID(), name: "", group: "", description: "", template: "", pinned: false, hostIds: [], hostGroups: [], parameters: [] };
}
function defaultCommands(): SavedCommand[] {
  return [
    { id: "builtin-directory", name: "查看目录", description: "列出当前目录文件", template: "ls -la" },
    { id: "builtin-system", name: "系统信息", description: "查看系统与内核", template: "uname -a" },
    { id: "builtin-uptime", name: "节点状态", description: "查看运行时长与负载", template: "uptime" },
  ].map(command => ({ ...command, group: "常用", pinned: false, hostIds: [], hostGroups: [], parameters: [] }));
}

export class CommandRepositoryStore {
  private snapshot: CommandRepository;
  private sortOrder: CommandSortOrder;
  private previewBeforeFill: boolean;
  private listeners = new Set<() => void>();
  private changed = (event: StorageEvent) => {
    if (event.key === null || event.key === commandSortPreferenceKey) this.sortOrder = this.readSortOrder();
    if (event.key === null || event.key === commandPreviewPreferenceKey) this.previewBeforeFill = this.readPreviewBeforeFill();
    if (event.key === null || event.key === commandStorageKey) this.reload();
    else if (event.key === commandSortPreferenceKey || event.key === commandPreviewPreferenceKey) this.notify();
  };
  private readonly access: CommandStorageAccess;
  constructor(access: CommandStorageAccess = {}) {
    this.access = access;
    this.snapshot = readCommandStorage(access);
    this.sortOrder = this.readSortOrder();
    this.previewBeforeFill = this.readPreviewBeforeFill();
    if (typeof window !== "undefined") window.addEventListener("storage", this.changed);
  }
  getSnapshot = () => this.snapshot;
  getSortOrder = () => this.sortOrder;
  getPreviewBeforeFill = () => this.previewBeforeFill;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private notify() { for (const listener of this.listeners) listener(); }
  private readSortOrder(): CommandSortOrder {
    try {
      const value = (this.access.storage ?? localStorage).getItem(commandSortPreferenceKey);
      return commandSortOrders.find(order => order === value) ?? defaultCommandSortOrder;
    } catch {
      return defaultCommandSortOrder;
    }
  }
  setSortOrder(order: CommandSortOrder) {
    if (order === this.sortOrder || !commandSortOrders.includes(order)) return;
    this.sortOrder = order;
    try { (this.access.storage ?? localStorage).setItem(commandSortPreferenceKey, order); }
    catch { /* Keep the selected order in the current window. */ }
    this.notify();
  }
  private readPreviewBeforeFill(): boolean {
    try { return (this.access.storage ?? localStorage).getItem(commandPreviewPreferenceKey) === "true"; }
    catch { return false; }
  }
  setPreviewBeforeFill(enabled: boolean): boolean {
    if (enabled === this.previewBeforeFill) return true;
    try { (this.access.storage ?? localStorage).setItem(commandPreviewPreferenceKey, String(enabled)); }
    catch { return false; }
    this.previewBeforeFill = enabled;
    this.notify();
    return true;
  }
  reload() {
    this.snapshot = readCommandStorage(this.access);
    this.sortOrder = this.readSortOrder();
    this.previewBeforeFill = this.readPreviewBeforeFill();
    this.notify();
  }
  async save(commands: SavedCommand[], sourceRaw: string | null, nextSortOrder?: CommandSortOrder) {
    const result = await saveCommands(commands, sourceRaw, this.access);
    if (result.ok) {
      this.snapshot = result.snapshot;
      if (nextSortOrder && nextSortOrder !== this.sortOrder && commandSortOrders.includes(nextSortOrder)) {
        this.sortOrder = nextSortOrder;
        try { (this.access.storage ?? localStorage).setItem(commandSortPreferenceKey, nextSortOrder); }
        catch { /* Keep the selected order in the current window. */ }
      }
      this.notify();
    }
    return result;
  }
  async repair(raw: string, sourceRaw: string) {
    const result = await repairCommandStorage(raw, sourceRaw, this.access);
    if (result.ok) { this.snapshot = result.snapshot; this.notify(); }
    return result;
  }
  dispose() {
    if (typeof window !== "undefined") window.removeEventListener("storage", this.changed);
    this.listeners.clear();
  }
}
