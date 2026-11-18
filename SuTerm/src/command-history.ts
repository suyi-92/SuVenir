import type { ShellBinding, ShellIntegrationEvent, ShellIntegrationSession } from "./shell-integration.ts";
import { quoteShellArgument, type CommandStorageAccess, type PreparedCommand } from "./command-storage.ts";

export const commandHistoryKey = "suterm.command-history.v1";
export const commandHistoryLimits = { perConnection: 10_000, bytes: 20 * 1024 * 1024, days: 30 } as const;
export interface CommandHistoryRecord {
  id: string;
  connectionId: string;
  hostId: string;
  channelId: string;
  attempt: string;
  generation: string;
  sequence: number;
  command: string;
  cwd: string;
  startedAt: number;
  finishedAt: number | null;
  exitCode: number | null;
  redacted: boolean;
  textAvailable?: boolean;
}
export interface CommandHistorySnapshot {
  records: readonly CommandHistoryRecord[];
  persistentConnections: readonly string[];
  message: string;
  status: "ready" | "invalid" | "unavailable";
  raw: string | null;
}
interface HistoryDocument { version: 1; persistentConnections: string[]; records: CommandHistoryRecord[] }
function isHistoryRecord(value: unknown): value is CommandHistoryRecord {
  if (!value || typeof value !== "object") return false;
  const record = value as CommandHistoryRecord;
  return [record.id, record.connectionId, record.hostId, record.channelId, record.attempt, record.generation].every(text => typeof text === "string" && text.length > 0 && text.length <= 4_096)
    && typeof record.command === "string" && record.command.length <= 65_536 && !record.command.includes("\0")
    && typeof record.cwd === "string" && record.cwd.length <= 16_384 && !record.cwd.includes("\0")
    && Number.isSafeInteger(record.sequence) && record.sequence > 0 && Number.isSafeInteger(record.startedAt) && record.startedAt >= 0
    && (record.finishedAt === null || Number.isSafeInteger(record.finishedAt) && record.finishedAt >= record.startedAt)
    && (record.exitCode === null || Number.isSafeInteger(record.exitCode)) && typeof record.redacted === "boolean"
    && (record.textAvailable === undefined || typeof record.textAvailable === "boolean");
}
export function parseCommandHistory(raw: string | null): CommandHistorySnapshot {
  if (raw === null) return { records: [], persistentConnections: [], status: "ready", message: "", raw };
  try {
    if (new TextEncoder().encode(raw).length > commandHistoryLimits.bytes) throw new Error("budget");
    const value = JSON.parse(raw) as HistoryDocument;
    if (value?.version === 1 && Array.isArray(value.persistentConnections) && value.persistentConnections.length <= 2_000
      && value.persistentConnections.every(id => typeof id === "string" && id.length > 0 && id.length <= 4_096)
      && new Set(value.persistentConnections).size === value.persistentConnections.length
      && Array.isArray(value.records) && value.records.length <= 100_000 && value.records.every(isHistoryRecord)
      && new Set(value.records.map(record => record.id)).size === value.records.length
      && value.records.every(record => value.persistentConnections.includes(record.connectionId))) {
      return { status: "ready", raw, message: "", records: value.records, persistentConnections: value.persistentConnections };
    }
  } catch { /* Preserve the complete source when the document cannot be read. */ }
  return { records: [], persistentConnections: [], status: "invalid", raw, message: "命令历史损坏、超出容量或版本较新，原文已保留，持久保存已暂停。" };
}
export function pruneCommandHistory(records: readonly CommandHistoryRecord[], now = Date.now(), byteBudget = commandHistoryLimits.bytes): CommandHistoryRecord[] {
  const cutoff = now - commandHistoryLimits.days * 86_400_000;
  const counts = new Map<string, number>();
  const result: CommandHistoryRecord[] = [];
  let bytes = 256;
  for (const record of [...records].sort((left, right) => right.startedAt - left.startedAt || right.id.localeCompare(left.id))) {
    const count = counts.get(record.connectionId) ?? 0;
    if (record.startedAt < cutoff || count >= commandHistoryLimits.perConnection) continue;
    const size = new TextEncoder().encode(JSON.stringify(record)).length + 1;
    if (bytes + size > byteBudget) continue;
    counts.set(record.connectionId, count + 1); bytes += size; result.push(record);
  }
  return result.reverse();
}

/** Values enter structured history only after secret replacement. */
export class CommandHistoryStore {
  private snapshot: CommandHistorySnapshot;
  private listeners = new Set<() => void>();
  private redactors = new Map<string, { values: Set<string>; wholeCommands: Map<string, string>; redactAll: boolean }>();
  private pending = new Map<string, string>();
  private writing: Promise<void> = Promise.resolve();
  private disposed = false;
  private storageListener = (event: StorageEvent) => { if (event.key === null || event.key === commandHistoryKey) this.reload(); };
  private readonly access: CommandStorageAccess;
  private readonly now: () => number;
  constructor(access: CommandStorageAccess = {}, now = Date.now) {
    this.access = access; this.now = now;
    this.snapshot = this.read();
    this.snapshot = { ...this.snapshot, records: pruneCommandHistory(this.snapshot.records, this.now()) };
    if (typeof window !== "undefined") window.addEventListener("storage", this.storageListener);
  }
  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private publish(snapshot: CommandHistorySnapshot) { this.snapshot = snapshot; for (const listener of this.listeners) listener(); }
  private read(): CommandHistorySnapshot {
    try { return parseCommandHistory((this.access.storage ?? localStorage).getItem(commandHistoryKey)); }
    catch { return { status: "unavailable", raw: null, records: [], persistentConnections: [], message: "命令历史存储无法读取，本次运行中的历史继续保留。" }; }
  }
  reload() {
    const disk = this.read();
    if (disk.status !== "ready") { this.publish({ ...this.snapshot, status: disk.status, raw: disk.raw, message: disk.message }); return; }
    const records = new Map(this.snapshot.records.filter(record => !disk.persistentConnections.includes(record.connectionId)
      || this.pending.get(this.bindingKey(record)) === record.id).map(record => [record.id, record]));
    for (const record of disk.records) if (this.pending.get(this.bindingKey(record)) !== record.id) records.set(record.id, record);
    this.publish({ ...disk, records: pruneCommandHistory([...records.values()], this.now()) });
  }
  private bindingKey(binding: Pick<ShellBinding, "channelId" | "attempt" | "generation">) { return JSON.stringify([binding.channelId, binding.attempt, binding.generation]); }
  registerPreparedCommand(binding: ShellBinding, command: PreparedCommand) {
    const key = this.bindingKey(binding);
    const redactor = this.redactors.get(key) ?? { values: new Set<string>(), wholeCommands: new Map<string, string>(), redactAll: false };
    if (redactor.redactAll) return;
    if (command.secretValues.length) redactor.wholeCommands.set(command.text, command.redactedText);
    for (const secret of command.secretValues) {
      if (!secret) continue;
      redactor.values.add(secret);
      for (const shell of ["bash", "zsh", "fish", "nushell", "powershell"] as const) redactor.values.add(quoteShellArgument(secret, shell));
    }
    const retainedCharacters = [...redactor.values].reduce((sum, value) => sum + value.length, 0)
      + [...redactor.wholeCommands].reduce((sum, pair) => sum + pair[0].length + pair[1].length, 0);
    if (retainedCharacters > 1_048_576) { redactor.redactAll = true; redactor.values.clear(); redactor.wholeCommands.clear(); }
    this.redactors.set(key, redactor);
  }
  redact(binding: ShellBinding, text: string): { text: string; redacted: boolean } {
    const redactor = this.redactors.get(this.bindingKey(binding));
    if (!redactor) return { text, redacted: false };
    if (redactor.redactAll) return { text: "<secret>", redacted: true };
    const original = text;
    text = redactor.wholeCommands.get(text) ?? text;
    for (const value of [...redactor.values].sort((left, right) => right.length - left.length)) text = text.split(value).join("<secret>");
    return { text, redacted: text !== original };
  }
  attach(connectionId: string, session: ShellIntegrationSession): () => void {
    const remove = session.onEvent(event => this.accept(connectionId, event));
    return () => { remove(); this.pending.delete(this.bindingKey(session.binding)); this.redactors.delete(this.bindingKey(session.binding)); this.cwd.delete(this.bindingKey(session.binding)); };
  }
  accept(connectionId: string, event: ShellIntegrationEvent) {
    if (this.disposed) return;
    const key = this.bindingKey(event.binding);
    if (event.kind === "command" || event.kind === "command-unavailable") {
      const safe = this.redact(event.binding, event.kind === "command-unavailable" ? "<命令文本因 Shell 历史策略不可用>" : event.text);
      const record: CommandHistoryRecord = {
        id: JSON.stringify([event.binding.hostId, event.binding.channelId, event.binding.attempt, event.binding.generation, event.sequence]),
        connectionId, hostId: event.binding.hostId, channelId: event.binding.channelId, attempt: event.binding.attempt,
        generation: event.binding.generation, sequence: event.sequence, command: safe.text, cwd: this.cwd.get(key) ?? "", startedAt: event.time,
        finishedAt: null, exitCode: null, redacted: safe.redacted, textAvailable: event.kind === "command",
      };
      if (this.snapshot.records.some(item => item.id === record.id)) return;
      this.pending.set(key, record.id);
      this.publish({ ...this.snapshot, records: pruneCommandHistory([...this.snapshot.records, record], this.now()) });
      void this.persist(connectionId, record, true);
    } else if (event.kind === "cwd") {
      this.cwd.set(key, this.redact(event.binding, event.text).text);
    } else if (event.kind === "finished") {
      const id = this.pending.get(key);
      this.pending.delete(key);
      if (!id) return;
      const original = this.snapshot.records.find(record => record.id === id);
      if (!original) return;
      const finished = { ...original, finishedAt: Math.max(original.startedAt, event.time), exitCode: event.exitCode ?? null };
      this.publish({ ...this.snapshot, records: this.snapshot.records.map(record => record.id === id ? finished : record) });
      void this.persist(connectionId, finished, false);
    }
  }
  private cwd = new Map<string, string>();
  async setPersistent(connectionId: string, enabled: boolean): Promise<boolean> {
    return this.mutateDisk(document => {
      const selected = new Set(document.persistentConnections);
      if (enabled) selected.add(connectionId); else selected.delete(connectionId);
      return { ...document, persistentConnections: [...selected], records: document.records.filter(record => selected.has(record.connectionId)) };
    }, connectionId, enabled);
  }
  async remove(connectionId: string, id?: string): Promise<boolean> {
    const remove = (record: CommandHistoryRecord) => record.connectionId === connectionId && (id === undefined || record.id === id);
    const previous = this.snapshot.records;
    const okay = await this.mutateDisk(document => ({ ...document, records: document.records.filter(record => !remove(record)) }));
    if (okay) this.publish({ ...this.snapshot, records: this.snapshot.records.filter(record => !remove(record)) });
    else if (!this.snapshot.persistentConnections.includes(connectionId)) { this.publish({ ...this.snapshot, records: previous.filter(record => !remove(record)) }); return true; }
    return okay;
  }
  private persist(connectionId: string, record: CommandHistoryRecord, insert: boolean) {
    if (!this.snapshot.persistentConnections.includes(connectionId)) return Promise.resolve(true);
    return this.mutateDisk(document => {
      if (!document.persistentConnections.includes(connectionId)) return document;
      const records = new Map(document.records.map(item => [item.id, item]));
      if (insert || records.has(record.id)) records.set(record.id, record);
      return { ...document, records: [...records.values()] };
    });
  }
  private async mutateDisk(update: (document: HistoryDocument) => HistoryDocument, connectionId?: string, enabled?: boolean): Promise<boolean> {
    let succeeded = false;
    const operation = async () => {
      const commit = () => {
        const disk = this.read();
        if (disk.status !== "ready") { this.publish({ ...this.snapshot, status: disk.status, raw: disk.raw, message: disk.message }); return; }
        const next = update({ version: 1, records: [...disk.records], persistentConnections: [...disk.persistentConnections] });
        if (enabled && connectionId) next.records.push(...this.snapshot.records.filter(record => record.connectionId === connectionId && !next.records.some(item => item.id === record.id)));
        const preferenceBytes = new TextEncoder().encode(JSON.stringify(next.persistentConnections)).length;
        next.records = pruneCommandHistory(next.records, this.now(), commandHistoryLimits.bytes - preferenceBytes - 256);
        const raw = JSON.stringify(next);
        if (parseCommandHistory(raw).status !== "ready") throw new Error("命令历史配置或容量超限。");
        (this.access.storage ?? localStorage).setItem(commandHistoryKey, raw);
        this.publish({ ...this.snapshot, status: "ready", raw, persistentConnections: next.persistentConnections, message: "" });
        succeeded = true;
      };
      try {
        if (this.access.withLock) await this.access.withLock(commit);
        else if (typeof navigator !== "undefined" && navigator.locks) await navigator.locks.request(commandHistoryKey, commit);
        else throw new Error("当前环境无法取得跨窗口保存锁。");
      } catch (error) { this.publish({ ...this.snapshot, message: `历史保存失败，本次运行记录已保留。${String(error)}` }); }
    };
    this.writing = this.writing.then(operation, operation);
    await this.writing;
    return succeeded;
  }
  flush() { return this.writing; }
  dispose() {
    this.disposed = true;
    if (typeof window !== "undefined") window.removeEventListener("storage", this.storageListener);
    this.redactors.clear(); this.pending.clear(); this.cwd.clear(); this.listeners.clear();
  }
}

export function searchCommandHistory(records: readonly CommandHistoryRecord[], connectionId: string, query: string): CommandHistoryRecord[] {
  const words = query.trim().toLocaleLowerCase().split(/\s+/u).filter(Boolean);
  return records.filter(record => record.connectionId === connectionId && words.every(word => `${record.command}\n${record.cwd}`.toLocaleLowerCase().includes(word)))
    .sort((left, right) => right.startedAt - left.startedAt);
}
