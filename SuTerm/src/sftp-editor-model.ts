export const SFTP_EDITOR_FILE_LIMIT = 2 * 1024 * 1024;
export const SFTP_EDITOR_DRAFT_LIMIT = 8 * 1024 * 1024;
export const SFTP_EDITOR_NEWLINE_EDITS_LIMIT = 30_000;

export interface SftpEditorPatch {
  docId: string;
  baseVersion: number;
  sequence: number;
  start: number;
  deleteCount: number;
  text: string;
  newlineEdits?: number[];
  undoOf?: number;
  redoOf?: number;
}
export interface SftpEditorAck { docId: string; version: number; sequence: number; canUndo: boolean; canRedo: boolean }
export interface SftpEditorInitial extends SftpEditorAck { text: string }
export interface SftpEditorHistoryStep extends SftpEditorAck { edit: TextEdit; historyId: number }
export interface SftpEditorTarget {
  hostId: string; address: string; port: number; user: string; sshAlias: string; auth: string; keyPath: string; commonKeyPath: string;
  configRevision: string | null;
  securityContext?: string;
  effectiveTarget?: string;
}
export interface SftpEditorMetadata {
  docId: string;
  jobId: string;
  version: number;
  hostLabel: string;
  path: string;
  encoding: string;
  bom: boolean;
  newlines: string;
  permissions: number | null;
  dirty: boolean;
  saving: boolean;
  restored: boolean;
  error: string;
  uncertainPath: string | null;
  target: SftpEditorTarget;
}
export interface SftpEditorOpenResult {
  path: string; text: string; encoding: string; bom: boolean; sha: string; permissions: number | null; bytes: number;
}
export interface SftpEditorSaveResult { state: string; sha?: string; message?: string; path?: string; temporary?: string | null }
export type SftpMaintenanceInvoke = <T>(jobId: string, request: Record<string, unknown>) => Promise<T>;

interface Document {
  metadata: SftpEditorMetadata;
  text: string;
  original: string;
  sha: string;
  sequence: number;
  lastPatch: SftpEditorPatch | null;
  persistedVersion: number;
  bytes: number;
  endings: SftpNewline[];
  originalEndings: string[];
  defaultEnding: string;
  history: Map<number, HistoryEntry>;
  historyOrder: number[];
  redoOrder: number[];
  historyBytes: number;
}
type TextEdit = Pick<SftpEditorPatch, "start" | "deleteCount" | "text">;
interface HistoryEntry { forward: TextEdit; backward: TextEdit; removedEndings: string[]; insertedEndings: string[]; bytes: number }
export interface SftpNewline { offset: number; value: string }
export interface SavedSftpDraft { version: 1; document: Omit<Document, "lastPatch" | "persistedVersion" | "history" | "historyOrder" | "redoOrder" | "historyBytes"> }
export interface SftpDraftPersistence {
  read(): Promise<SavedSftpDraft[]>;
  write(value: SavedSftpDraft | null, docId: string): Promise<void>;
}

function newlines(text: string): string {
  let lf = false, crlf = false, cr = false;
  for (let index = 0; index < text.length; index++) {
    if (text.charCodeAt(index) === 13) {
      if (text.charCodeAt(index + 1) === 10) { crlf = true; index++; }
      else cr = true;
    } else if (text.charCodeAt(index) === 10) lf = true;
    if (lf && crlf && cr) break;
  }
  return [crlf && "CRLF", lf && "LF", cr && "CR"].filter(Boolean).join(" / ") || "无换行";
}
export function parseSftpEditorText(raw: string): { text: string; endings: SftpNewline[]; defaultEnding: string } {
  const endings: SftpNewline[] = [];
  const parts: string[] = [];
  const counts = new Map<string, number>();
  let last = 0, removed = 0;
  for (const match of raw.matchAll(/\r\n|\r|\n/gu)) {
    const offset = match.index!;
    parts.push(raw.slice(last, offset), "\n");
    endings.push({ offset: offset - removed, value: match[0] });
    removed += match[0].length - 1;
    counts.set(match[0], (counts.get(match[0]) ?? 0) + 1);
    last = offset + match[0].length;
  }
  parts.push(raw.slice(last));
  const defaultEnding = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "\n";
  return { text: parts.join(""), endings, defaultEnding };
}
export function serializeSftpEditorText(text: string, endings: readonly SftpNewline[]): string {
  const parts: string[] = [];
  let start = 0;
  for (const ending of endings) { parts.push(text.slice(start, ending.offset), ending.value); start = ending.offset + 1; }
  parts.push(text.slice(start));
  return parts.join("");
}
function newlineIndex(endings: readonly SftpNewline[], offset: number): number {
  let low = 0, high = endings.length;
  while (low < high) { const middle = (low + high) >>> 1; if (endings[middle].offset < offset) low = middle + 1; else high = middle; }
  return low;
}
export function editorNewlineEditsValid(value: unknown): value is number[] {
  return Array.isArray(value) && value.length <= SFTP_EDITOR_NEWLINE_EDITS_LIMIT && value.length % 3 === 0
    && value.every(item => Number.isSafeInteger(item) && item >= 0 && item <= SFTP_EDITOR_FILE_LIMIT);
}

function preservedNewlines(edits: number[], original: string[], inserted: number): (string | undefined)[] {
  const result: (string | undefined)[] = [];
  let cursor = 0;
  for (let index = 0; index < edits.length; index += 3) {
    const [retain, remove, insert] = [edits[index], edits[index + 1], edits[index + 2]];
    if (cursor + retain + remove > original.length || result.length + retain + insert > inserted || remove === insert) {
      throw new Error("替换操作的换行范围无效。");
    }
    for (let line = 0; line < retain; line++) result.push(original[cursor++]);
    for (let line = 0; line < insert; line++) result.push(undefined);
    cursor += remove;
  }
  if (result.length + original.length - cursor !== inserted) throw new Error("替换操作的换行范围无效。");
  while (cursor < original.length) result.push(original[cursor++]);
  return result;
}
export function editorEncodedBytes(text: string, encoding: string, bom: boolean): number {
  if (encoding !== "utf8") return text.length * 2 + (bom ? 2 : 0);
  let bytes = bom ? 3 : 0;
  for (let index = 0; index < text.length; index++) {
    const unit = text.charCodeAt(index);
    if (unit < 0x80) bytes++;
    else if (unit < 0x800) bytes += 2;
    else if (unit >= 0xd800 && unit <= 0xdbff && text.charCodeAt(index + 1) >= 0xdc00 && text.charCodeAt(index + 1) <= 0xdfff) { bytes += 4; index++; }
    else bytes += 3;
  }
  return bytes;
}
export function editorTextPatch(before: string, after: string): Pick<SftpEditorPatch, "start" | "deleteCount" | "text"> {
  let start = 0;
  const length = Math.min(before.length, after.length);
  while (start < length && before.charCodeAt(start) === after.charCodeAt(start)) start++;
  let oldEnd = before.length, newEnd = after.length;
  while (oldEnd > start && newEnd > start && before.charCodeAt(oldEnd - 1) === after.charCodeAt(newEnd - 1)) { oldEnd--; newEnd--; }
  return { start, deleteCount: oldEnd - start, text: after.slice(start, newEnd) };
}
export function editorPatchedBytes(before: string, bytes: number, patch: Pick<SftpEditorPatch, "start" | "deleteCount" | "text">, encoding: string): number {
  const regionStart = Math.max(0, patch.start - 1);
  const regionEnd = Math.min(before.length, patch.start + patch.deleteCount + 1);
  const oldRegion = before.slice(regionStart, regionEnd);
  const newRegion = before.slice(regionStart, patch.start) + patch.text + before.slice(patch.start + patch.deleteCount, regionEnd);
  return bytes - editorEncodedBytes(oldRegion, encoding, false) + editorEncodedBytes(newRegion, encoding, false);
}

class DraftStore {
  private database: Promise<IDBDatabase> | null = null;
  private open(): Promise<IDBDatabase> {
    if (typeof indexedDB === "undefined") return Promise.reject(new Error("此环境无法持久保存编辑稿"));
    return this.database ??= new Promise((resolve, reject) => {
      const request = indexedDB.open("suterm-sftp-editor-v1", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("drafts", { keyPath: "document.metadata.docId" });
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error("编辑稿数据库无法打开"));
    });
  }
  async read(): Promise<SavedSftpDraft[]> {
    const database = await this.open();
    return new Promise((resolve, reject) => {
      const request = database.transaction("drafts", "readonly").objectStore("drafts").getAll();
      request.onsuccess = () => resolve(request.result as SavedSftpDraft[]);
      request.onerror = () => reject(request.error);
    });
  }
  async write(value: SavedSftpDraft | null, docId: string): Promise<void> {
    const database = await this.open();
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction("drafts", "readwrite");
      const store = transaction.objectStore("drafts");
      if (value) store.put(value); else store.delete(docId);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error("编辑稿保存失败"));
      transaction.onabort = () => reject(transaction.error ?? new Error("编辑稿保存已中止"));
    });
  }
}

/** Main-window owner. Snapshots contain metadata. Text crosses only the editor channel. */
export class SftpEditorDocuments {
  private readonly documents = new Map<string, Document>();
  private readonly listeners = new Set<() => void>();
  private readonly writes = new Map<string, Promise<void>>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private snapshot: readonly SftpEditorMetadata[] = [];
  private restorePromise: Promise<void>;
  private readonly invoke: SftpMaintenanceInvoke;
  private readonly store: SftpDraftPersistence;
  constructor(invoke: SftpMaintenanceInvoke, store: SftpDraftPersistence = new DraftStore()) {
    this.invoke = invoke;
    this.store = store;
    this.restorePromise = this.restore();
  }
  getSnapshot = (): readonly SftpEditorMetadata[] => this.snapshot;
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => this.listeners.delete(listener); };
  hasDirty = (): boolean => this.snapshot.some(document => document.dirty || document.saving);
  private publish(): void {
    this.snapshot = [...this.documents.values()].map(document => document.metadata);
    for (const listener of this.listeners) listener();
  }
  private find(docId: string): Document {
    const document = this.documents.get(docId);
    if (!document) throw new Error("编辑稿已关闭，请重新打开文件。");
    return document;
  }
  private update(document: Document, patch: Partial<SftpEditorMetadata>): void {
    document.metadata = { ...document.metadata, ...patch };
    this.publish();
  }
  private async restore(): Promise<void> {
    try {
      for (const saved of await this.store.read()) {
        const document = saved?.document;
        if (saved.version !== 1 || !document || !document.metadata?.docId || typeof document.text !== "string" || typeof document.original !== "string" || typeof document.sha !== "string") continue;
        if (!Array.isArray(document.endings) || !Array.isArray(document.originalEndings) || !["\n", "\r\n", "\r"].includes(document.defaultEnding)) continue;
        if (editorEncodedBytes(document.text, document.metadata.encoding, document.metadata.bom) > SFTP_EDITOR_FILE_LIMIT) continue;
        if (this.draftBytes() + editorEncodedBytes(document.text, document.metadata.encoding, document.metadata.bom) > SFTP_EDITOR_DRAFT_LIMIT) continue;
        if (this.documents.has(document.metadata.docId)) continue;
        const target = { ...document.metadata.target };
        if (typeof target.securityContext !== "string" || !target.securityContext || target.securityContext.length > 256) delete target.securityContext;
        if (typeof target.effectiveTarget !== "string" || !target.effectiveTarget || target.effectiveTarget.length > 4096) delete target.effectiveTarget;
        this.documents.set(document.metadata.docId, { ...document, history: new Map(), historyOrder: [], redoOrder: [], historyBytes: 0, bytes: editorEncodedBytes(serializeSftpEditorText(document.text, document.endings), document.metadata.encoding, document.metadata.bom), lastPatch: null, persistedVersion: document.metadata.version, metadata: { ...document.metadata, target, saving: false, restored: true, dirty: document.text !== document.original || document.endings.some((ending, index) => ending.value !== document.originalEndings[index]), error: "已恢复本地编辑稿。请手动连接原主机并重新绑定后保存。" } });
      }
      this.publish();
    } catch {
      // A failure becomes visible when the user starts a draft and its write fails.
    }
  }
  private draftBytes(except?: string): number {
    let bytes = 0;
    for (const document of this.documents.values()) if (document.metadata.docId !== except) bytes += document.bytes;
    return bytes;
  }
  async open(jobId: string, path: string, hostLabel: string, target: SftpEditorTarget): Promise<string> {
    await this.restorePromise;
    const existing = [...this.documents.values()].find(document => document.metadata.jobId === jobId && document.metadata.path === path);
    if (existing) return existing.metadata.docId;
    const value = await this.invoke<SftpEditorOpenResult>(jobId, { type: "open", path });
    if (this.draftBytes() + value.bytes > SFTP_EDITOR_DRAFT_LIMIT) throw new Error("全部编辑稿超过8MiB预算，请先关闭部分编辑稿。");
    const docId = crypto.randomUUID();
    const parsed = parseSftpEditorText(value.text);
    const metadata: SftpEditorMetadata = { docId, jobId, version: 0, hostLabel, path: value.path, encoding: value.encoding, bom: value.bom, newlines: newlines(value.text), permissions: value.permissions, dirty: false, saving: false, restored: false, error: "", uncertainPath: null, target: { ...target } };
    this.documents.set(docId, { metadata, text: parsed.text, original: parsed.text, sha: value.sha, sequence: 0, lastPatch: null, persistedVersion: -1, bytes: value.bytes, endings: parsed.endings, originalEndings: parsed.endings.map(ending => ending.value), defaultEnding: parsed.defaultEnding, history: new Map(), historyOrder: [], redoOrder: [], historyBytes: 0 });
    this.publish();
    return docId;
  }
  read(docId: string): SftpEditorInitial {
    const document = this.find(docId);
    return { ...this.ack(document), text: document.text };
  }
  private ack(document: Document): SftpEditorAck {
    return { docId: document.metadata.docId, version: document.metadata.version, sequence: document.sequence,
      canUndo: document.historyOrder.length > 0, canRedo: document.redoOrder.length > 0 };
  }
  private readHistory(docId: string, backward: boolean): SftpEditorHistoryStep | null {
    const document = this.find(docId);
    const historyId = (backward ? document.historyOrder : document.redoOrder).at(-1);
    const history = historyId === undefined ? undefined : document.history.get(historyId);
    return history && historyId !== undefined ? { ...this.ack(document), historyId, edit: { ...(backward ? history.backward : history.forward) } } : null;
  }
  bindDocument(docId: string) {
    const metadata = this.find(docId).metadata;
    const assert = (payloadId: string) => {
      const current = this.find(docId).metadata;
      if (payloadId !== docId || current.jobId !== metadata.jobId || JSON.stringify(current.target) !== JSON.stringify(metadata.target)) throw new Error("编辑能力的原文档或连接归属已变化，请重新打开编辑窗。");
    };
    return {
      assert,
      read: () => { assert(docId); return this.read(docId); },
      readHistory: (backward: boolean) => { assert(docId); return this.readHistory(docId, backward); },
      patch: (patch: SftpEditorPatch) => { assert(patch.docId); return this.patch(patch); },
      save: async (id: string, sequence: number) => { assert(id); await this.save(id, sequence); },
    };
  }
  patch(patch: SftpEditorPatch): SftpEditorAck {
    const document = this.find(patch.docId);
    if (document.metadata.saving) throw new Error("正在保存，请等待结果。");
    const previous = document.lastPatch;
    if (previous && patch.sequence === previous.sequence && JSON.stringify(patch) === JSON.stringify(previous)) return this.ack(document);
    if (patch.baseVersion !== document.metadata.version || patch.sequence !== document.sequence + 1) throw new Error("编辑顺序已变化，请重新读取编辑稿，保留当前输入供合并。");
    if (!Number.isInteger(patch.start) || !Number.isInteger(patch.deleteCount) || patch.start < 0 || patch.deleteCount < 0 || patch.start + patch.deleteCount > document.text.length || typeof patch.text !== "string") throw new Error("编辑范围无效。");
    if (patch.text.includes("\r")) throw new Error("编辑通道要求使用LF逻辑换行，原始换行由文档所有者保留。");
    if (patch.undoOf !== undefined && patch.redoOf !== undefined) throw new Error("撤销与重做意图不能同时提交。");
    const historyId = patch.undoOf ?? patch.redoOf;
    if (patch.newlineEdits !== undefined && (historyId !== undefined || !editorNewlineEditsValid(patch.newlineEdits))) throw new Error("替换操作的换行范围无效。");
    const originalEdit = historyId === undefined ? null : document.history.get(historyId);
    if (historyId !== undefined) {
      const expected = patch.undoOf !== undefined ? originalEdit?.backward : originalEdit?.forward;
      const stack = patch.undoOf !== undefined ? document.historyOrder : document.redoOrder;
      if (!Number.isSafeInteger(historyId) || historyId < 1 || stack.at(-1) !== historyId || !expected || expected.start !== patch.start || expected.deleteCount !== patch.deleteCount || expected.text !== patch.text) throw new Error("撤销或重做与当前文档历史不匹配。");
    }
    const firstEnding = newlineIndex(document.endings, patch.start);
    const lastEnding = newlineIndex(document.endings, patch.start + patch.deleteCount);
    const insertedEndings: SftpNewline[] = [];
    const removedEndings = document.endings.slice(firstEnding, lastEnding).map(ending => ending.value);
    for (let index = patch.text.indexOf("\n"); index >= 0; index = patch.text.indexOf("\n", index + 1)) insertedEndings.push({ offset: patch.start + index, value: document.defaultEnding });
    const restoredEndings = patch.undoOf !== undefined ? originalEdit!.removedEndings : patch.redoOf !== undefined ? originalEdit!.insertedEndings
      : patch.newlineEdits ? preservedNewlines(patch.newlineEdits, removedEndings, insertedEndings.length) : null;
    if (restoredEndings) insertedEndings.forEach((ending, index) => { ending.value = restoredEndings[index] ?? document.defaultEnding; });
    const multiplier = document.metadata.encoding === "utf8" ? 1 : 2;
    let newlineBytes = insertedEndings.reduce((bytes, ending) => bytes + (ending.value.length - 1) * multiplier, 0);
    for (let index = firstEnding; index < lastEnding; index++) newlineBytes -= (document.endings[index].value.length - 1) * multiplier;
    const bytes = editorPatchedBytes(document.text, document.bytes, patch, document.metadata.encoding) + newlineBytes;
    if (bytes > SFTP_EDITOR_FILE_LIMIT || this.draftBytes(patch.docId) + bytes > SFTP_EDITOR_DRAFT_LIMIT) throw new Error("编辑超过单文件2MiB或全部编辑稿8MiB预算，已保留输入，请缩小内容。");
    if (patch.undoOf !== undefined) { document.historyOrder.pop(); document.redoOrder.push(patch.undoOf); }
    else if (patch.redoOf !== undefined) { document.redoOrder.pop(); document.historyOrder.push(patch.redoOf); }
    else {
      for (const id of document.redoOrder) { document.historyBytes -= document.history.get(id)?.bytes ?? 0; document.history.delete(id); }
      document.redoOrder = [];
      const backward = { start: patch.start, deleteCount: patch.text.length, text: document.text.slice(patch.start, patch.start + patch.deleteCount) };
      const historyBytes = (patch.text.length + backward.text.length) * 2;
      document.history.set(patch.sequence, { forward: { start: patch.start, deleteCount: patch.deleteCount, text: patch.text }, backward, removedEndings, insertedEndings: insertedEndings.map(ending => ending.value), bytes: historyBytes });
      document.historyOrder.push(patch.sequence); document.historyBytes += historyBytes;
      while (document.historyOrder.length > 128 || document.historyBytes > SFTP_EDITOR_DRAFT_LIMIT) {
        const id = document.historyOrder.shift()!;
        document.historyBytes -= document.history.get(id)!.bytes; document.history.delete(id);
      }
    }
    const text = document.text.slice(0, patch.start) + patch.text + document.text.slice(patch.start + patch.deleteCount);
    document.text = text;
    document.bytes = bytes;
    if (insertedEndings.length < 1024) document.endings.splice(firstEnding, lastEnding - firstEnding, ...insertedEndings);
    else document.endings = [...document.endings.slice(0, firstEnding), ...insertedEndings, ...document.endings.slice(lastEnding)];
    const delta = patch.text.length - patch.deleteCount;
    for (let index = firstEnding + insertedEndings.length; index < document.endings.length; index++) document.endings[index].offset += delta;
    document.sequence = patch.sequence;
    document.lastPatch = { ...patch };
    this.update(document, { version: document.metadata.version + 1, dirty: text !== document.original || document.endings.length !== document.originalEndings.length || document.endings.some((ending, index) => ending.value !== document.originalEndings[index]), error: "" });
    this.schedulePersist(document);
    return this.ack(document);
  }
  private schedulePersist(document: Document): void {
    const { docId } = document.metadata;
    const previous = this.timers.get(docId);
    if (previous) clearTimeout(previous);
    this.timers.set(docId, setTimeout(() => { this.timers.delete(docId); void this.persist(docId).catch(() => {}); }, 350));
  }
  async persist(docId: string): Promise<void> {
    const timer = this.timers.get(docId);
    if (timer) { clearTimeout(timer); this.timers.delete(docId); }
    const document = this.find(docId);
    const version = document.metadata.version;
    const saved: SavedSftpDraft | null = document.metadata.dirty || document.metadata.uncertainPath ? { version: 1, document: { metadata: document.metadata, text: document.text, original: document.original, sha: document.sha, sequence: document.sequence, bytes: document.bytes, endings: document.endings.map(ending => ({ ...ending })), originalEndings: document.originalEndings, defaultEnding: document.defaultEnding } } : null;
    const write = (this.writes.get(docId) ?? Promise.resolve()).catch(() => {}).then(() => this.store.write(saved, docId));
    this.writes.set(docId, write);
    try { await write; document.persistedVersion = version; }
    catch (error) { this.update(document, { error: `本地编辑稿持久化失败，刷新前请保存或保留内容。${String(error)}` }); throw error; }
    finally { if (this.writes.get(docId) === write) this.writes.delete(docId); }
  }
  async save(docId: string, sequence?: number): Promise<void> {
    const document = this.find(docId);
    if (sequence !== undefined && sequence !== document.sequence) throw new Error("最后输入尚未进入主窗，请等待编辑同步完成。");
    if (document.metadata.saving) throw new Error("正在保存，请等待回执。");
    if (document.metadata.restored) throw new Error("请先将恢复稿重新绑定原主机连接。");
    if (document.metadata.uncertainPath) throw new Error("上次发布结果未确定，请先人工核实精确目标与临时路径，再重新打开目标并合并草稿。");
    this.update(document, { saving: true, error: "" });
    try {
      await this.persist(docId);
      const serialized = serializeSftpEditorText(document.text, document.endings);
      const result = await this.invoke<SftpEditorSaveResult>(document.metadata.jobId, { type: "save", path: document.metadata.path, baselineSha: document.sha, text: serialized, encoding: document.metadata.encoding, bom: document.metadata.bom });
      if (result.state !== "completed" || !result.sha) {
        this.update(document, { saving: false, dirty: true, uncertainPath: result.state === "uncertain" ? result.temporary ?? result.path ?? document.metadata.path : null, error: result.message ?? "保存未完成，草稿保留。" });
        await this.persist(docId);
        throw new Error(document.metadata.error);
      }
      document.original = document.text;
      document.originalEndings = document.endings.map(ending => ending.value);
      document.sha = result.sha;
      this.update(document, { dirty: false, saving: false, error: "", newlines: newlines(serialized) });
      await this.persist(docId);
    } catch (error) {
      this.update(document, { saving: false, error: String(error) });
      await this.persist(docId).catch(() => {});
      throw error;
    }
  }
  /** Rebinding carries the original target identity from the connection owner. */
  rebind(docId: string, jobId: string, target: SftpEditorTarget, approvedSecurityContext?: string): void {
    const document = this.find(docId);
    if (document.metadata.saving) throw new Error("保存正在进行，请等待回执后重新绑定连接。");
    const { securityContext: originalContext, effectiveTarget: _originalTarget, ...originalIdentity } = document.metadata.target;
    const { securityContext: currentContext, effectiveTarget: _currentTarget, ...currentIdentity } = target;
    if (JSON.stringify(originalIdentity) !== JSON.stringify(currentIdentity)) throw new Error("恢复稿的原主机、账户或认证配置与所选连接不匹配。");
    if (originalContext !== currentContext && (!currentContext || approvedSecurityContext !== currentContext)) throw new Error("实际 SSH 目标或安全代际已变化，请核对当前连接并明确允许此编辑稿采用该代际。");
    this.update(document, { jobId, target: { ...target }, restored: false, error: "已重新绑定连接，保存仍须完整SHA预检。" });
    this.schedulePersist(document);
  }
  async discard(docId: string): Promise<void> {
    const document = this.find(docId);
    if (document.metadata.saving) throw new Error("保存进行中，请等待回执后关闭。");
    const timer = this.timers.get(docId);
    if (timer) clearTimeout(timer);
    this.timers.delete(docId);
    await (this.writes.get(docId) ?? Promise.resolve()).catch(() => {});
    await this.store.write(null, docId);
    this.documents.delete(docId);
    this.publish();
  }
  async close(docId: string, decision: "save" | "discard" | "cancel", sequence?: number): Promise<boolean> {
    const document = this.find(docId);
    if (sequence !== undefined && document.sequence !== sequence) throw new Error("最后输入尚未进入主窗，请等待同步完成。");
    if (decision === "cancel") return false;
    if (decision === "save" && document.metadata.dirty) await this.save(docId, sequence);
    await this.discard(docId);
    return true;
  }
  async saveAll(): Promise<void> { await this.restorePromise; for (const document of [...this.documents.values()]) if (document.metadata.dirty) await this.save(document.metadata.docId); }
  async discardAll(options: { allowPersistenceFailure?: boolean } = {}): Promise<string[]> {
    await this.restorePromise;
    const failures: string[] = [];
    for (const docId of [...this.documents.keys()]) {
      const document = this.find(docId);
      if (document.metadata.saving) throw new Error("保存进行中，请等待回执后关闭。");
      try { await this.discard(docId); }
      catch (error) {
        if (!options.allowPersistenceFailure) throw error;
        const timer = this.timers.get(docId);
        if (timer) clearTimeout(timer);
        this.timers.delete(docId);
        failures.push(`${document.metadata.hostLabel} · ${document.metadata.path}`);
        this.documents.delete(docId);
      }
    }
    this.publish();
    return failures;
  }
  async persistAll(): Promise<void> { for (const docId of [...this.documents.keys()]) await this.persist(docId); }
}
