import { invoke } from "@tauri-apps/api/core";
import type { Host } from "./hosts";
import type { ToolEvent, ToolJobManager, ToolSnapshot } from "./tool-runtime";

export interface SftpEntry { name: string; kind: string; size: number | null; modified: number | null; permissions: number | null }
export type SftpEvent =
  | { type: "ready"; path: string; hardlink: boolean; posixRename: boolean }
  | { type: "directory"; requestId: string; path: string; entries: SftpEntry[]; more: boolean; append: boolean }
  | ({ type: "operation" } & SftpOperation)
  | { type: "error"; message: string };
export interface SftpTask { id: string; name: string; path: string; direction: "upload" | "download"; state: string; bytes: number; total: number | null; speed: number; message: string; residual: string | null; destinationLabel?: string | null }
export interface SftpOperation { requestId: string; path: string; outcome: string; message: string }
export interface SftpConnection {
  jobId: string; host: Host; job: ToolSnapshot | null; ready: boolean; finalizing: boolean; error: string;
  path: string; entries: readonly SftpEntry[]; more: boolean; listing: boolean; directoryValid: boolean; requestId: string;
  hardlink: boolean; posixRename: boolean; tasks: readonly SftpTask[]; previousTasks: readonly SftpTask[];
  notices: ReadonlyArray<{ message: string; uncertain: boolean; positive?: boolean }>; pollingError: string;
}
interface Attempt { view: SftpConnection; timer?: ReturnType<typeof setTimeout>; polling: boolean; finalPoll: boolean; complete: boolean; finalRetries: number; operations: Set<string>; listingRequests: Set<string> }
interface Pending { attempt: Attempt; path: string; resolve: () => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }
type Mutation = { type: "mkdir" | "remove"; path: string } | { type: "rename"; path: string; target: string };

export function sftpActive(value?: SftpConnection): boolean { return !!value && (value.finalizing || (value.job ? value.job.status !== "finished" : !value.error)); }
export function sftpConnected(value?: SftpConnection): boolean { return !!value?.ready && value.job?.status === "running"; }
export function sftpTaskActive(task: SftpTask): boolean { return ["queued", "transferring", "completing"].includes(task.state); }
export function remoteJoin(directory: string, name: string): string {
  if (!name || name === "." || name === ".." || /[\0/]/u.test(name)) throw new Error("名称不能为空、含 / 或 NUL，或使用 . 和 ..。");
  return `${directory === "/" ? "" : directory.replace(/\/$/u, "")}/${name}`;
}
export function remoteParent(path: string): string { const trimmed = path.replace(/\/+$/u, ""); return trimmed.slice(0, trimmed.lastIndexOf("/")) || "/"; }
export function displayRemote(text: string): string {
  return text.replace(/[\\\u0000-\u001f\u007f-\u009f]/gu, value => value === "\\" ? "\\\\" : value === "\n" ? "\\n" : value === "\r" ? "\\r" : value === "\t" ? "\\t" : `\\u{${value.codePointAt(0)!.toString(16)}}`);
}

/** Application-owned: hiding a window or closing a terminal never stops polling. */
export class SftpFilesManager {
  private readonly attempts = new Map<string, Attempt>();
  private readonly listeners = new Set<() => void>();
  private readonly pending = new Map<string, Pending>();
  private snapshot: readonly SftpConnection[] = [];
  private disposed = false;
  private unsubscribe: () => void;
  constructor(private tools: ToolJobManager) {
    this.unsubscribe = tools.subscribe(() => {
      let changed = false;
      for (const attempt of this.attempts.values()) {
        const job = tools.getSnapshot().find(value => value.id === attempt.view.jobId);
        if (job && job !== attempt.view.job) { attempt.view = { ...attempt.view, job }; changed = true; }
      }
      if (changed) this.publish();
    });
  }
  getSnapshot = (): readonly SftpConnection[] => this.snapshot;
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => this.listeners.delete(listener); };
  start(host: Host, commonKeyPath: string | null): string {
    if (this.disposed) throw new Error("文件服务已结束，请重新打开应用。");
    const previous = this.attempts.get(host.id);
    if (sftpActive(previous?.view)) throw new Error("请先断开此主机并等待清理完成。");
    if (previous?.timer) clearTimeout(previous.timer);
    const jobId = crypto.randomUUID();
    const attempt: Attempt = { polling: false, finalPoll: false, complete: false, finalRetries: 0, operations: new Set(), listingRequests: new Set(), view: {
      jobId, host: { ...host }, job: null, ready: false, finalizing: false, error: "", path: "", entries: [], more: false, listing: false,
      directoryValid: false, requestId: "", hardlink: false, posixRename: false, tasks: [], pollingError: "", notices: [],
      previousTasks: [...previous?.view.previousTasks ?? [], ...previous?.view.tasks ?? []].slice(-128),
    } };
    attempt.view.notices = previous?.view.notices.filter(value => value.uncertain).slice(-128) ?? [];
    if (previous?.view.pollingError) attempt.view.notices = [...attempt.view.notices, { message: `上次连接的最终状态未读取，请人工核实：${previous.view.pollingError}`, uncertain: true }].slice(-128);
    this.attempts.set(host.id, attempt);
    const finished = [...this.attempts.entries()].filter(([, value]) => !sftpActive(value.view));
    for (const [id] of finished.slice(0, Math.max(0, finished.length - 16))) if (id !== host.id) this.attempts.delete(id);
    try { this.tools.startSftp(host, commonKeyPath, { id: jobId, onEvent: event => this.receive(attempt, event) }); }
    catch (error) { this.patch(attempt, { error: String(error) }); }
    this.publish(); return jobId;
  }
  disconnect(jobId: string): void { const attempt = this.find(jobId); this.tools.cancel(attempt.view.jobId); }
  list(jobId: string, path: string, more = false, expectedRequestId?: string): void {
    const attempt = this.connected(jobId);
    if (more && (attempt.view.listing || !attempt.view.more || path !== attempt.view.path || expectedRequestId !== attempt.view.requestId)) return;
    if (!path || path.includes("\0")) throw new Error("请输入有效的远端 POSIX 路径。");
    const requestId = more ? attempt.view.requestId : crypto.randomUUID();
    attempt.listingRequests.add(requestId);
    while (attempt.listingRequests.size > 128) attempt.listingRequests.delete(attempt.listingRequests.values().next().value!);
    this.patch(attempt, { requestId, listing: true, ...(more ? {} : { entries: [], more: false, directoryValid: false }) });
    void invoke("sftp_action", { jobId, action: { type: "list", requestId, path, more } }).catch(error => {
      if (this.current(attempt) && attempt.view.requestId === requestId) this.patch(attempt, { listing: false, error: String(error), directoryValid: false });
    });
  }
  async mutate(jobId: string, action: Mutation): Promise<void> {
    const attempt = this.connected(jobId); const requestId = crypto.randomUUID();
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(requestId); reject(new Error("操作回执未收到，请刷新并人工核实结果。")); }, 65_000);
      this.pending.set(requestId, { attempt, path: action.path, resolve, reject, timer });
      void invoke("sftp_action", { jobId, action: { ...action, requestId } }).catch(error => {
        const pending = this.pending.get(requestId);
        if (pending) { clearTimeout(pending.timer); this.pending.delete(requestId); reject(new Error(String(error))); }
      });
    });
  }
  async upload(jobId: string, directory: string): Promise<void> { this.connected(jobId); await invoke("sftp_upload", { jobId, directory }); }
  async download(jobId: string, paths: string[]): Promise<void> { this.connected(jobId); await invoke("sftp_download", { jobId, paths }); }
  async cancelTask(jobId: string, taskId: string): Promise<void> { this.connected(jobId); await invoke("sftp_action", { jobId, action: { type: "cancel", taskId } }); }
  async retry(jobId: string, taskId: string, name: string | null = null, overwrite = false): Promise<void> {
    const attempt = this.connected(jobId); const task = attempt.view.tasks.find(value => value.id === taskId);
    if (!task || !["failed", "cancelled"].includes(task.state)) throw new Error("此任务不能重试；结果未确定时请先人工核实。");
    await invoke("sftp_action", { jobId, action: { type: "retry", taskId, name, overwrite } });
  }
  async saveAs(jobId: string, taskId: string): Promise<void> { this.connected(jobId); await invoke("sftp_download_retry", { jobId, taskId, overwrite: false }); }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const attempt of this.attempts.values()) { if (attempt.timer) clearTimeout(attempt.timer); this.tools.cancel(attempt.view.jobId); }
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(new Error("连接已结束")); }
    this.pending.clear(); this.unsubscribe(); this.listeners.clear();
  }
  private receive(attempt: Attempt, event: ToolEvent): void {
    if (!this.current(attempt)) return;
    if (event.type === "finished") {
      for (const [id, pending] of this.pending) if (pending.attempt === attempt) { clearTimeout(pending.timer); pending.reject(new Error("连接已结束，请核实未收到回执的操作。")); this.pending.delete(id); }
      this.patch(attempt, { listing: false, directoryValid: false, finalizing: true });
      attempt.finalPoll = true; if (attempt.timer) clearTimeout(attempt.timer); void this.poll(attempt); return;
    }
    if (event.type !== "sftp") return;
    const value = event.event;
    if (value.type === "ready") {
      this.patch(attempt, { ready: true, path: value.path, hardlink: value.hardlink, posixRename: value.posixRename });
      this.list(attempt.view.jobId, value.path); void this.poll(attempt);
    } else if (value.type === "directory" && value.requestId === attempt.view.requestId) {
      if (value.entries.some(entry => !entry.name || entry.name === "." || entry.name === ".." || /[\0/]/u.test(entry.name))) throw new Error("目录包含无效条目，请刷新并核实服务端编码。");
      const entries = value.append ? [...attempt.view.entries, ...value.entries] : value.entries;
      if (entries.length > 20_000) throw new Error("目录条目超过显示上限。");
      this.patch(attempt, { path: value.path, entries, more: value.more, listing: false, directoryValid: true, error: "" });
    } else if (value.type === "operation") {
      this.operation(attempt, value);
    } else if (value.type === "error") this.notice(attempt, value.message, false);
  }
  private operation(attempt: Attempt, value: SftpOperation, recovered = false): void {
    if (attempt.operations.has(value.requestId)) return;
    attempt.operations.add(value.requestId);
    while (attempt.operations.size > 128) attempt.operations.delete(attempt.operations.values().next().value!);
    if (attempt.listingRequests.has(value.requestId) && value.requestId !== attempt.view.requestId) return;
    const pending = this.pending.get(value.requestId);
    if (pending?.attempt === attempt) { clearTimeout(pending.timer); this.pending.delete(value.requestId); if (value.outcome === "completed") pending.resolve(); else pending.reject(new Error(value.message)); }
    if (value.requestId === attempt.view.requestId && value.outcome !== "completed") this.patch(attempt, { listing: false, entries: [], more: false, directoryValid: false });
    const path = value.path || pending?.path;
    if (value.outcome !== "completed") this.notice(attempt, `${path ? displayRemote(path) + "：" : ""}${value.message}`, value.outcome === "uncertain");
    else if (recovered && !pending && attempt.view.job?.status === "finished" && !attempt.listingRequests.has(value.requestId)) {
      this.notice(attempt, `已确认完成：${path ? displayRemote(path) + "：" : ""}${value.message}`, false, true);
    }
  }
  private async poll(attempt: Attempt): Promise<void> {
    if (!this.current(attempt) || attempt.polling || attempt.complete) return;
    attempt.polling = true; const final = attempt.finalPoll; attempt.finalPoll = false;
    let stale = false;
    try {
      const tasks = new Map<string, SftpTask>(); let cursor: number | null = 0; let pages = 0; const cursors = new Set<number>([0]);
      do {
        const page: { tasks: SftpTask[]; operations?: SftpOperation[]; next: number | null } = await invoke("sftp_tasks", { jobId: attempt.view.jobId, cursor });
        if (!this.current(attempt)) return;
        if (!page || !Array.isArray(page.tasks) || page.tasks.length + (page.operations?.length ?? 0) > 16 || ++pages > 321) throw new Error("任务快照无效或超过分页上限。");
        if (cursor !== 0 && !page.tasks.length && !page.operations?.length && page.next === null) { stale = true; throw new Error("任务快照已更新，正在重新读取。"); }
        for (const task of page.tasks) tasks.set(task.id, task);
        for (const operation of page.operations ?? []) this.operation(attempt, operation, true);
        if (tasks.size > 193 || page.next !== null && (!Number.isInteger(page.next) || cursors.has(page.next))) throw new Error("任务快照超过有界范围。");
        if (page.next !== null) cursors.add(page.next);
        cursor = page.next;
      } while (cursor !== null);
      const next = [...tasks.values()];
      const keys: Array<keyof SftpTask> = ["id", "state", "bytes", "total", "speed", "message", "residual", "name", "path", "direction", "destinationLabel"];
      if (attempt.view.pollingError || next.length !== attempt.view.tasks.length || next.some((task, index) => keys.some(key => task[key] !== attempt.view.tasks[index][key]))) this.patch(attempt, { tasks: next, pollingError: "" });
    } catch (error) {
      if (final && stale && attempt.finalRetries++ < 2) attempt.finalPoll = true;
      if (this.current(attempt) && attempt.view.ready) this.patch(attempt, { pollingError: `任务状态读取失败：${String(error)}` });
    }
    finally {
      attempt.polling = false;
      if (this.current(attempt)) {
        if (final && !attempt.finalPoll) { attempt.complete = true; this.patch(attempt, { finalizing: false }); }
        else if (attempt.finalPoll) void this.poll(attempt);
        else if (sftpActive(attempt.view)) attempt.timer = setTimeout(() => void this.poll(attempt), 250);
      }
    }
  }
  private find(jobId: string): Attempt { const attempt = [...this.attempts.values()].find(value => value.view.jobId === jobId); if (!attempt || !this.current(attempt)) throw new Error("连接已变化，请重新选择主机。"); return attempt; }
  private connected(jobId: string): Attempt { const attempt = this.find(jobId); if (!sftpConnected(attempt.view)) throw new Error("SFTP 尚未就绪或已断开，请重新连接。"); return attempt; }
  private current(attempt: Attempt): boolean { return !this.disposed && this.attempts.get(attempt.view.host.id) === attempt; }
  private notice(attempt: Attempt, message: string, uncertain: boolean, positive = false): void { this.patch(attempt, { notices: [...attempt.view.notices, { message, uncertain, positive }].slice(-128) }); }
  private patch(attempt: Attempt, update: Partial<SftpConnection>): void { if (this.current(attempt)) { attempt.view = { ...attempt.view, ...update }; this.publish(); } }
  private publish(): void { this.snapshot = [...this.attempts.values()].map(value => value.view); for (const listener of this.listeners) listener(); }
}
