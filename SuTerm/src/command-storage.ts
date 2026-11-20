import type { ShellKind } from "./shell-integration.ts";

export const commandStorageKey = "suterm.commands.v1";
export const commandRepositoryLimit = 2_000;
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
  return Object.keys(command).every(key => ["id", "name", "group", "description", "template", "pinned", "hostIds", "hostGroups", "parameters"].includes(key))
    && boundedText(command.id, 256) && !!command.id && boundedText(command.name, 256) && !!command.name.trim()
    && boundedText(command.group, 256) && boundedText(command.description, 4_096)
    && boundedText(command.template, 65_536) && !!command.template.trim() && typeof command.pinned === "boolean"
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
    const next = parseCommandStorage(exportCommands(commands));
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
    if (merged.has(command.id)) {
      if (conflicts === "reject") throw new Error(`命令 ID 冲突 ${command.name}，请选择替换或另存副本。`);
      if (conflicts === "copy") { const copy = { ...command, id: crypto.randomUUID() }; merged.set(copy.id, copy); continue; }
    }
    merged.set(command.id, command);
  }
  if (merged.size > commandRepositoryLimit) throw new Error("导入后超过 2,000 条命令，尚未保存。 ");
  return [...merged.values()];
}

export function commandApplies(command: SavedCommand, target: { hostId: string; group: string }): boolean {
  return !command.hostIds.length && !command.hostGroups.length
    || command.hostIds.includes(target.hostId) || command.hostGroups.includes(target.group);
}

export function searchCommands(commands: readonly SavedCommand[], query: string, group = ""): SavedCommand[] {
  const words = query.trim().toLocaleLowerCase().split(/\s+/u).filter(Boolean);
  return commands.filter(command => (!group || command.group === group)
    && words.every(word => `${command.name}\n${command.description}\n${command.group}\n${command.template}`.toLocaleLowerCase().includes(word)))
    .sort((left, right) => Number(right.pinned) - Number(left.pinned) || left.name.localeCompare(right.name));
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
  private listeners = new Set<() => void>();
  private changed = (event: StorageEvent) => { if (event.key === null || event.key === commandStorageKey) this.reload(); };
  private readonly access: CommandStorageAccess;
  constructor(access: CommandStorageAccess = {}) {
    this.access = access;
    this.snapshot = readCommandStorage(access);
    if (typeof window !== "undefined") window.addEventListener("storage", this.changed);
  }
  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  reload() { this.snapshot = readCommandStorage(this.access); for (const listener of this.listeners) listener(); }
  async save(commands: SavedCommand[], sourceRaw: string | null) {
    const result = await saveCommands(commands, sourceRaw, this.access);
    if (result.ok) { this.snapshot = result.snapshot; for (const listener of this.listeners) listener(); }
    return result;
  }
  async repair(raw: string, sourceRaw: string) {
    const result = await repairCommandStorage(raw, sourceRaw, this.access);
    if (result.ok) { this.snapshot = result.snapshot; for (const listener of this.listeners) listener(); }
    return result;
  }
  dispose() {
    if (typeof window !== "undefined") window.removeEventListener("storage", this.changed);
    this.listeners.clear();
  }
}
