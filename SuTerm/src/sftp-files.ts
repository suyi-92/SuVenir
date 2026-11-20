import { invoke } from "@tauri-apps/api/core";
import type { Host } from "./hosts";
import type { ToolEvent, ToolJobManager, ToolSnapshot } from "./tool-runtime";
import { sameSftpPhaseProgress, validSftpPhaseProgress, type SftpPhaseProgress } from "./sftp-phase-progress";
import { displayRemote } from "./sftp-display";
import { isQuickSftpHost, sftpEndpoint, sftpEndpointText } from "./sftp-target";
import { SftpEditorDocuments, type SftpEditorTarget } from "./sftp-editor-model";
import type { SftpMaintenancePage, SftpMaintenancePlansPage } from "./sftp-maintenance";
export { displayRemote } from "./sftp-display";

export interface SftpEntry { name: string; kind: string; size: number | null; modified: number | null; permissions: number | null }
export type SftpEvent =
  | { type: "ready"; path: string; hardlink: boolean; posixRename: boolean }
  | { type: "queue"; state: SftpPauseState }
  | { type: "directory"; requestId: string; path: string; entries: SftpEntry[]; more: boolean; append: boolean }
  | ({ type: "operation" } & SftpOperation)
  | { type: "error"; message: string };
export interface SftpTask { id: string; name: string; path: string; direction: "upload" | "download"; state: string; bytes: number; total: number | null; speed: number; message: string; residual: string | null; destinationLabel?: string | null; phaseProgress: SftpPhaseProgress | null; remoteCopy?: "source" | "destination" }
export interface SftpOperation { requestId: string; path: string; outcome: string; message: string }
export interface SftpBatch {
  id: string; name: string; direction: "upload" | "download";
  state: "scanning" | "baselining" | "preflighting" | "queued" | "transferring" | "completed" | "partial" | "cancelled" | "paused" | "interrupted" | "failed" | "uncertain";
  version: number; totalItems: number; completed: number; skipped: number; failed: number; bytes: number; totalBytes: number | null;
  currentPath: string | null; message: string; uncertainPath: string | null; residual: string | null; verified: boolean;
  recoverable: boolean; pauseState: SftpPauseState; phase: string; sealed: boolean; recoveryId: string | null;
  phaseProgress: SftpPhaseProgress | null;
}
export interface SftpBatchEntry { index: number; path: string; kind: string; state: string; bytes: number; total: number | null; message: string; residual: string | null }
export interface SftpBatchPage { batchId: string; version: number; entries: readonly SftpBatchEntry[]; next: number | null }
export interface SftpDirectory {
  path: string; entries: readonly SftpEntry[]; more: boolean; listing: boolean; directoryValid: boolean; requestId: string; error?: string;
}
export function directoryAt(connection: SftpConnection, path: string): SftpDirectory | undefined {
  return connection.path === path ? connection : connection.directories?.find(directory => directory.path === path);
}
export interface SftpConnection extends SftpDirectory {
  directories?: readonly SftpDirectory[];
  recoveryStopped?: boolean;
  commonKeyPath?: string | null;
  configRevision?: string;
  legacyConfigRevision?: string;
  jobId: string; host: Host; job: ToolSnapshot | null; ready: boolean; finalizing: boolean; error: string;
  hardlink: boolean; posixRename: boolean; tasks: readonly SftpTask[]; previousTasks: readonly SftpTask[];
  pauseState: SftpPauseState;
  transferLimit?: number;
  notices: ReadonlyArray<{ message: string; uncertain: boolean; positive?: boolean }>; pollingError: string;
  batch: SftpBatch | null; previousBatch: SftpBatch | null; previousBatchJobId: string | null; batchPollingError: string; batchStarting: boolean;
  batchCursor: number | null; batchPage: SftpBatchPage | null; batchPageLoading: boolean; batchPageError: string; batchPageHistory: readonly number[];
}
export type SftpPauseState = "running" | "pausing" | "paused";
interface Attempt { view: SftpConnection; timer?: ReturnType<typeof setTimeout>; polling: boolean; finalPoll: boolean; complete: boolean; finalRetries: number; operations: Set<string>; listingRequests: Set<string>; pageGeneration: number; queueGeneration: number; pageRequest?: { key: string; promise: Promise<void> }; batchRequestPending: boolean; uploadBatchRefresh?: { directory: string; previousId?: string }; transferLimitWrite?: Promise<void> }
interface Pending { attempt: Attempt; path: string; resolve: () => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }
type Mutation = { type: "mkdir" | "remove"; path: string } | { type: "rename"; path: string; target: string };

export function sftpActive(value?: SftpConnection): boolean { return !!value && (value.finalizing || (value.job ? value.job.status !== "finished" : !value.error)); }
export function sftpConnected(value?: SftpConnection): boolean { return !!value?.ready && value.job?.status === "running"; }
export function sftpTaskActive(task: SftpTask): boolean { return ["queued", "verifying", "transferring", "completing", "paused"].includes(task.state); }
export function sftpBatchActive(batch?: SftpBatch | null): boolean { return !!batch && (["scanning", "baselining", "preflighting", "queued", "transferring"].includes(batch.state) || batch.state === "paused" && batch.recoverable); }
export function sftpBatchUnverified(batch?: SftpBatch | null): boolean { return batch?.state === "uncertain" && !batch.verified; }
export function sftpBatchUsesSlot(connection: SftpConnection): boolean { return connection.batchStarting || sftpBatchActive(connection.batch) || sftpBatchUnverified(connection.batch) || sftpBatchUnverified(connection.previousBatch); }
export function remoteJoin(directory: string, name: string): string {
  if (!name || name === "." || name === ".." || /[\0/]/u.test(name)) throw new Error("名称不能为空、含 / 或 NUL，或使用 . 和 ..。");
  return `${directory === "/" ? "" : directory.replace(/\/$/u, "")}/${name}`;
}
export function remoteParent(path: string): string { const trimmed = path.replace(/\/+$/u, ""); return trimmed.slice(0, trimmed.lastIndexOf("/")) || "/"; }
export function sftpEditorTarget(connection: SftpConnection): SftpEditorTarget {
  const { host, job } = connection;
  const effective = job?.effectiveConfig;
  const endpoint = sftpEndpoint(host, effective);
  return {
    hostId: host.id, address: endpoint?.address ?? host.address, port: endpoint?.port ?? host.port, user: endpoint?.user ?? host.user,
    sshAlias: endpoint?.sshAlias ?? host.sshAlias ?? "", auth: host.auth ?? "default", keyPath: host.keyPath ?? "",
    commonKeyPath: connection.commonKeyPath ?? "", configRevision: connection.configRevision ?? null,
    securityContext: job?.securityContext,
    effectiveTarget: isQuickSftpHost(host) ? sftpEndpointText(host, effective) :
      `${effective?.user?.[0] ?? host.user}@${effective?.hostname?.[0] ?? host.address}:${effective?.port?.[0] ?? host.port}`,
  };
}
/** Application-owned: hiding a window or closing a terminal never stops polling. */
export class SftpFilesManager {
  private configRevision: string | undefined;
  configureConfigRevision(revision: string | undefined): void { this.configRevision = revision; }
  readonly editorDocuments = new SftpEditorDocuments(<T>(jobId: string, request: Record<string, unknown>) => this.maintenance<T>(jobId, request));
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
  start(host: Host, commonKeyPath: string | null, recovery?: { expectedSecurityContext?: string }): string {
    if (this.disposed) throw new Error("文件服务已结束，请重新打开应用。");
    const previous = this.attempts.get(host.id);
    if (sftpActive(previous?.view)) throw new Error("请先断开此主机并等待清理完成。");
    if (previous?.timer) clearTimeout(previous.timer);
    const jobId = crypto.randomUUID();
    const configRevision = (host.auth ?? "default") === "default" ? host.targetRevision ?? this.configRevision : undefined;
    const preservePrevious = sftpBatchUnverified(previous?.view.previousBatch);
    const previousBatch = preservePrevious ? previous!.view.previousBatch : previous?.view.batch ?? previous?.view.previousBatch ?? null;
    const previousBatchJobId = preservePrevious ? previous!.view.previousBatchJobId : previous?.view.batch ? previous.view.jobId : previous?.view.previousBatchJobId ?? null;
    const attempt: Attempt = { polling: false, finalPoll: false, complete: false, finalRetries: 0, operations: new Set(), listingRequests: new Set(), pageGeneration: 0, queueGeneration: 0, batchRequestPending: false, view: {
      recoveryStopped: false, jobId, host: { ...host }, commonKeyPath, configRevision, legacyConfigRevision:this.configRevision, job: null, ready: false, finalizing: false, error: "", path: "", entries: [], more: false, listing: false,
      directoryValid: false, requestId: "", hardlink: false, posixRename: false, tasks: [], pollingError: "", notices: [],
      pauseState: "running",
      previousTasks: [...previous?.view.previousTasks ?? [], ...previous?.view.tasks ?? []].slice(-128),
      batch: null, previousBatch, previousBatchJobId, batchPollingError: "", batchStarting: false, batchCursor: null, batchPage: null, batchPageLoading: false, batchPageError: "", batchPageHistory: [],
    } };
    attempt.view.notices = previous?.view.notices.filter(value => value.uncertain).slice(-128) ?? [];
    if (previous?.view.pollingError) attempt.view.notices = [...attempt.view.notices, { message: `上次连接的最终状态未读取，请人工核实：${previous.view.pollingError}`, uncertain: true }].slice(-128);
    if (previous?.view.batchPollingError) attempt.view.notices = [...attempt.view.notices, { message: `上次连接的目录批次最终状态未读取，请人工核实：${previous.view.batchPollingError}`, uncertain: true }].slice(-128);
    if (previous?.view.batchPageError) attempt.view.notices = [...attempt.view.notices, { message: `上次连接的目录批次明细未读取，请人工核实：${previous.view.batchPageError}`, uncertain: true }].slice(-128);
    this.attempts.set(host.id, attempt);
    try { this.tools.startSftp(host, commonKeyPath, { id: jobId, expectedConfigRevision: configRevision, expectedSecurityContext: recovery?.expectedSecurityContext, onEvent: event => this.receive(attempt, event) }); }
    catch (error) { this.patch(attempt, { error: String(error) }); }
    this.pruneFinished(host.id);
    this.publish(); return jobId;
  }
  disconnect(jobId: string): void { const attempt = this.find(jobId); this.patch(attempt, { recoveryStopped: true }); this.tools.cancel(attempt.view.jobId); }
  list(jobId: string, path: string, more = false, expectedRequestId?: string, branch = false): void {
    const attempt = this.connected(jobId);
    const current = directoryAt(attempt.view, path);
    if (more && (!current || current.listing || !current.more || expectedRequestId !== current.requestId)) return;
    if (!path || path.includes("\0")) throw new Error("请输入有效的远端 POSIX 路径。");
    const requestId = more ? current!.requestId : crypto.randomUUID();
    attempt.listingRequests.add(requestId);
    while (attempt.listingRequests.size > 128) attempt.listingRequests.delete(attempt.listingRequests.values().next().value!);
    if (branch && path !== attempt.view.path) {
      const others = (attempt.view.directories ?? []).filter(directory => directory.path !== path);
      const next: SftpDirectory = { path, entries: more ? current!.entries : [], more: more && !!current?.more,
        listing: true, directoryValid: more, requestId };
      // Bound retained metadata independently of server handles.
      if (others.length >= 128) {
        const oldest = others.findIndex(directory => !directory.listing);
        if (oldest < 0) throw new Error("目录读取繁忙，请稍后重试。");
        others.splice(oldest, 1);
      }
      this.patch(attempt, { directories: [...others, next] });
    } else {
      this.patch(attempt, { requestId, listing: true, error: "", ...(more ? {} : { path, entries: [], more: false, directoryValid: false, ...(path !== attempt.view.path ? { directories: [] } : {}) }) });
    }
    void invoke("sftp_action", { jobId, action: { type: "list", requestId, path, more } }).catch(error => {
      if (this.current(attempt)) this.finishDirectory(attempt, requestId, { listing: false, error: String(error), directoryValid: false });
    });
  }
  private finishDirectory(attempt: Attempt, requestId: string, change: Partial<SftpDirectory>) {
    if (attempt.view.requestId === requestId) {
      this.patch(attempt, change);
    } else if (attempt.view.directories?.some(directory => directory.requestId === requestId)) {
      const updated = attempt.view.directories.map(directory => directory.requestId === requestId ? { ...directory, ...change } : directory);
      let total = updated.reduce((count, directory) => count + directory.entries.length, 0);
      const directories = updated.filter(directory => {
        if (total <= 60_000 || directory.requestId === requestId || directory.listing) return true;
        total -= directory.entries.length;
        return false;
      });
      this.patch(attempt, { directories });
    }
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
    if (action.type === "remove" || action.type === "rename") this.patch(attempt, {
      directories: attempt.view.directories?.filter(directory => directory.path !== action.path && !directory.path.startsWith(action.path + "/"))
    });
  }
  private refreshUploaded(attempt: Attempt, path: string) {
    const dir = directoryAt(attempt.view, path);
    if (sftpConnected(attempt.view) && dir?.directoryValid && !dir.listing) this.list(attempt.view.jobId, path, false, undefined, path !== attempt.view.path);
  }
  async upload(jobId: string, directory: string, dropId?: number): Promise<void> {
    this.connected(jobId);
    await invoke("sftp_upload", { jobId, directory, dropId });
  }
  async dropUpload(jobId: string, directory: string, id: number, recoverable: boolean): Promise<string> {
    this.connected(jobId);
    const { files, folders } = await invoke<{ files: number; folders: number }>("sftp_claim_drop", { id, jobId, directory });
    const results: string[] = [];
    let rejected = false;
    if (files) {
      try { await this.upload(jobId, directory, id); results.push(`${files} 个文件已入队`); }
      catch (reason) { rejected = true; results.push(`${files} 个文件未入队：${String(reason)}`); }
    }
    if (folders) {
      try { await this.uploadDirectories(jobId, directory, recoverable, id); results.push(`${folders} 个目录已提交`); }
      catch (reason) { rejected = true; results.push(`${folders} 个目录未提交：${String(reason)}`); }
    }
    const message = results.join("；");
    if (rejected) throw new Error(message);
    return message;
  }
  async download(jobId: string, paths: string[]): Promise<void> { this.connected(jobId); await invoke("sftp_download", { jobId, paths }); }
  async copyRemote(jobId: string, paths: string[], directory: string, destinationJobId = jobId): Promise<void> {
    this.connected(jobId);
    const target = this.connected(destinationJobId).view;
    const listing = directoryAt(target, directory);
    if (!listing?.directoryValid || listing.listing) throw new Error("请先读取并核实复制目标目录。");
    if (!target.hardlink) throw new Error("目标服务器不支持安全的新文件发布。");
    await invoke("sftp_copy_remote", { jobId, paths, directory, destinationJobId });
  }
  async maintenance<T = unknown>(jobId: string, request: Record<string, unknown>): Promise<T> {
    this.connected(jobId);
    return await invoke<T>("sftp_maintenance_request", { jobId, request });
  }
  async cancelMaintenance(jobId: string): Promise<void> { this.connected(jobId); await invoke("sftp_maintenance_cancel", { jobId }); }
  async maintenancePlans(cursor = 0): Promise<SftpMaintenancePlansPage> { return await invoke("sftp_maintenance_plans", { planId: null, cursor }); }
  async maintenancePlanPage(planId: string, cursor: number, extrasOnly = false): Promise<SftpMaintenancePage> { return await invoke("sftp_maintenance_plans", { planId, cursor, extrasOnly }); }
  async forgetMaintenance(planId: string): Promise<void> { await invoke("sftp_maintenance_forget", { planId }); }
  async openEditor(jobId: string, path: string): Promise<string> {
    const attempt = this.connected(jobId);
    const host = attempt.view.host;
    if (!sftpEndpoint(host, attempt.view.job?.effectiveConfig)) throw new Error("尚未取得此 SFTP 连接的实际目标。");
    return await this.editorDocuments.open(jobId, path, `${host.name} · ${sftpEndpointText(host, attempt.view.job?.effectiveConfig)}${host.sshAlias ? ` · ${host.sshAlias}` : ""}`, sftpEditorTarget(attempt.view));
  }
  async rebindEditor(docId: string, jobId: string, approvedSecurityContext?: string): Promise<void> {
    const attempt = this.connected(jobId);
    this.editorDocuments.rebind(docId, jobId, sftpEditorTarget(attempt.view), approvedSecurityContext);
    await this.editorDocuments.persist(docId);
  }
  async pause(jobId: string, paused: boolean): Promise<void> {
    const attempt = this.connected(jobId);
    if (paused && (attempt.view.batchStarting || sftpBatchActive(attempt.view.batch))) throw new Error("目录批次正在选择、启动或执行，不能暂停普通文件队列。");
    if (attempt.view.pauseState === "pausing") throw new Error("正在等待传输回执及保存恢复检查点，请稍候。");
    const previous = attempt.view.pauseState;
    const generation = ++attempt.queueGeneration;
    if (paused) this.patch(attempt, { pauseState: "pausing" });
    try { await invoke("sftp_pause", { jobId, paused }); }
    catch (error) { if (attempt.queueGeneration === generation) this.patch(attempt, { pauseState: previous }); throw error; }
  }
  async setTransferLimit(jobId: string, mibPerSecond: number): Promise<void> {
    const attempt = this.connected(jobId);
    const save = async () => {
      this.connected(jobId);
      await invoke("sftp_transfer_limit", { jobId, mibPerSecond });
      if (this.current(attempt)) this.patch(attempt, { transferLimit: mibPerSecond });
    };
    const write = attempt.transferLimitWrite ? attempt.transferLimitWrite.then(save, save) : save();
    attempt.transferLimitWrite = write;
    try { await write; }
    finally { if (attempt.transferLimitWrite === write) attempt.transferLimitWrite = undefined; }
  }
  async recover(jobId: string, recoveryId: string, restart: boolean, overwrite = false, overwriteTarget: string | null = null): Promise<void> {
    this.connected(jobId); await invoke("sftp_recover", { jobId, recoveryId, restart, overwrite, overwriteTarget });
  }
  async uploadDirectories(jobId: string, directory: string, recoverable = true, dropId?: number): Promise<void> {
    const attempt = this.batchReady(jobId);
    attempt.uploadBatchRefresh = { directory, previousId: attempt.view.batch?.id };
    try { await this.startBatch(jobId, () => invoke("sftp_upload_directories", { jobId, directory, recoverable, dropId })); }
    catch (reason) { attempt.uploadBatchRefresh = undefined; throw reason; }
  }
  async downloadTree(jobId: string, paths: string[], recoverable = true): Promise<void> {
    await this.startBatch(jobId, () => invoke("sftp_download_tree", { jobId, paths, recoverable }));
  }
  async downloadWorkspace(jobId: string, paths: string[], grantId: string, revision: number, recoverable: boolean): Promise<void> {
    await this.startBatch(jobId, () => invoke("sftp_workspace_download", { jobId, paths, grantId, revision, recoverable }));
  }
  async recoverBatch(jobId: string, recoveryId: string): Promise<void> {
    await this.startBatch(jobId, () => invoke("sftp_recover_batch", { jobId, recoveryId }));
  }
  async pauseBatch(jobId: string, batchId: string, paused: boolean): Promise<void> {
    const attempt = this.connected(jobId);
    if (attempt.view.batch?.id !== batchId || !sftpBatchActive(attempt.view.batch)) throw new Error("目录批次已变化或已结束，请核实最新状态。");
    if (!attempt.view.batch.recoverable) throw new Error("此目录批次仅支持本次传输，不支持安全暂停及恢复。");
    if (attempt.view.batch.pauseState === "pausing") throw new Error("目录批次正在等待回执及保存检查点，请稍候。");
    await invoke("sftp_pause_batch", { jobId, batchId, paused });
    await this.pullBatch(attempt, false);
  }
  async cancelBatch(jobId: string, batchId: string): Promise<void> {
    const attempt = this.connected(jobId);
    if (attempt.view.batch?.id !== batchId || !sftpBatchActive(attempt.view.batch)) throw new Error("目录批次已变化或已结束，请核实最新状态。");
    await invoke("sftp_cancel_batch", { jobId, batchId });
  }
  async acknowledgeBatch(jobId: string, archived = false): Promise<void> {
    const attempt = this.find(jobId); const batch = archived ? attempt.view.previousBatch : attempt.view.batch;
    const owner = archived ? attempt.view.previousBatchJobId : jobId;
    if (!batch || !owner || !sftpBatchUnverified(batch)) throw new Error("此批次无需核实，或摘要已变化。");
    try { await invoke("sftp_acknowledge_batch", { jobId: owner, batchId: batch.id }); }
    catch (error) {
      if (!(archived || attempt.view.job?.status === "finished") || !String(error).includes("SFTP_BATCH_RELEASED:")) throw error;
      this.notice(attempt, `原目录批次快照已释放；已按您的人工核实标记记录结果：${displayRemote(batch.uncertainPath ?? batch.name)}`, false, true);
    }
    if (!this.current(attempt)) return;
    if (archived && attempt.view.previousBatch?.id === batch.id && attempt.view.previousBatchJobId === owner) this.patch(attempt, { previousBatch: { ...attempt.view.previousBatch, verified: true } });
    else if (!archived && attempt.view.batch?.id === batch.id) this.patch(attempt, { batch: { ...attempt.view.batch, verified: true } });
    if (this.pruneFinished(attempt.view.host.id)) this.publish();
  }
  showBatchEntries(jobId: string, cursor: number | null): void {
    const attempt = this.find(jobId); const batch = attempt.view.batch;
    if (!batch) throw new Error("目录批次已变化，请读取最新摘要。");
    if (cursor !== null && (!Number.isInteger(cursor) || cursor < 0 || cursor >= 20_000)) throw new Error("目录批次页码无效。");
    const generation = ++attempt.pageGeneration;
    const oldHistory = attempt.view.batchPageHistory;
    const priorIndex = cursor === null ? -1 : oldHistory.indexOf(cursor);
    const batchPageHistory = cursor === null ? [] : priorIndex >= 0 ? oldHistory.slice(0, priorIndex + 1) : attempt.view.batchPage?.next === cursor ? [...oldHistory, cursor] : [cursor];
    this.patch(attempt, { batchCursor: cursor, batchPage: null, batchPageError: "", batchPageLoading: cursor !== null, batchPageHistory });
    if (cursor !== null) void this.pullBatchPage(attempt, batch.id, cursor, generation);
  }
  async cancelTask(jobId: string, taskId: string): Promise<void> { this.connected(jobId); await invoke("sftp_action", { jobId, action: { type: "cancel", taskId } }); }
  async retry(jobId: string, taskId: string, name: string | null = null, overwrite = false): Promise<void> {
    const attempt = this.connected(jobId); const task = attempt.view.tasks.find(value => value.id === taskId);
    if (!task || task.remoteCopy || !["failed", "cancelled"].includes(task.state)) throw new Error("此任务不能重试；结果未确定时请先人工核实。");
    if (task.direction === "upload") await invoke("sftp_upload_retry", { jobId, taskId, name, overwrite });
    else await invoke("sftp_action", { jobId, action: { type: "retry", taskId, name, overwrite } });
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
    } else if (value.type === "queue") {
      if (!["running", "pausing", "paused"].includes(value.state)) throw new Error("普通文件队列状态无效。");
      ++attempt.queueGeneration;
      this.patch(attempt, { pauseState: value.state });
    } else if (value.type === "directory") {
      const current = attempt.view.requestId === value.requestId ? attempt.view : attempt.view.directories?.find(directory => directory.requestId === value.requestId);
      if (!current || !current.listing) return;
      if (value.entries.some(entry => !entry.name || entry.name === "." || entry.name === ".." || /[\0/]/u.test(entry.name))) throw new Error("目录包含无效条目，请刷新并核实服务端编码。");
      if (current !== attempt.view && current.path !== value.path) {
        this.finishDirectory(attempt, value.requestId, { listing: false, directoryValid: false, error: "此目录已变为链接，刷新父目录后确认目标。" });
        return;
      }
      const entries = value.append ? [...current.entries, ...value.entries] : value.entries;
      if (entries.length > 20_000) throw new Error("目录条目超过显示上限。");
      this.finishDirectory(attempt, value.requestId, { path: value.path, entries, more: value.more, listing: false, directoryValid: true, error: "" });
    } else if (value.type === "operation") {
      this.operation(attempt, value);
    } else if (value.type === "error") this.notice(attempt, value.message, false);
  }
  private operation(attempt: Attempt, value: SftpOperation, recovered = false): void {
    if (attempt.listingRequests.has(value.requestId) || attempt.view.directories?.some(directory => directory.requestId === value.requestId)) {
      if (value.outcome !== "completed") this.finishDirectory(attempt, value.requestId, { listing: false, error: value.message, directoryValid: false });
      return;
    }
    if (attempt.operations.has(value.requestId)) return;
    attempt.operations.add(value.requestId);
    while (attempt.operations.size > 128) attempt.operations.delete(attempt.operations.values().next().value!);
    if (attempt.listingRequests.has(value.requestId) && value.requestId !== attempt.view.requestId) return;
    const pending = this.pending.get(value.requestId);
    if (pending?.attempt === attempt) { clearTimeout(pending.timer); this.pending.delete(value.requestId); if (value.outcome === "completed") pending.resolve(); else pending.reject(new Error(value.message)); }
    if (value.requestId === attempt.view.requestId && value.outcome !== "completed") this.patch(attempt, { listing: false, entries: [], more: false, directoryValid: false });
    const path = value.path || pending?.path;
    if (value.outcome !== "completed") this.notice(attempt, `${path ? displayRemote(path) + "：" : ""}${value.message}`, value.outcome === "uncertain");
    else if (value.requestId.startsWith("remote-copy-")) this.notice(attempt, value.message, false, true);
    else if (recovered && !pending && attempt.view.job?.status === "finished" && !attempt.listingRequests.has(value.requestId)) {
      this.notice(attempt, `已确认完成：${path ? displayRemote(path) + "：" : ""}${value.message}`, false, true);
    }
  }
  private async poll(attempt: Attempt): Promise<void> {
    if (!this.current(attempt) || attempt.polling || attempt.complete) return;
    attempt.polling = true; const final = attempt.finalPoll; const queueGeneration = attempt.queueGeneration; attempt.finalPoll = false;
    let stale = false;
    let relayPending = false;
    try {
      const tasks = new Map<string, SftpTask>(); let cursor: number | null = 0; let pages = 0; const cursors = new Set<number>([0]);
      do {
        const page: { tasks: SftpTask[]; operations?: SftpOperation[]; next: number | null; pauseState: SftpPauseState; relayPending?: boolean } = await invoke("sftp_tasks", { jobId: attempt.view.jobId, cursor });
        if (!this.current(attempt)) return;
        if (!page || !Array.isArray(page.tasks) || page.tasks.length + (page.operations?.length ?? 0) > 16 || ++pages > 321) throw new Error("任务快照无效或超过分页上限。");
        if (cursor === 0) relayPending = page.relayPending === true;
        if (!["running", "pausing", "paused"].includes(page.pauseState)) throw new Error("普通文件队列状态无效。");
        if (attempt.queueGeneration === queueGeneration && attempt.view.pauseState !== page.pauseState) {
          this.patch(attempt, { pauseState: page.pauseState });
        }
        if (cursor !== 0 && !page.tasks.length && !page.operations?.length && page.next === null) { stale = true; throw new Error("任务快照已更新，正在重新读取。"); }
        for (const task of page.tasks) {
          if (!task || !validSftpPhaseProgress(task.phaseProgress)) throw new Error("任务阶段进度无效，请核实最新状态。");
          tasks.set(task.id, task);
        }
        for (const operation of page.operations ?? []) this.operation(attempt, operation, true);
        if (tasks.size > 193 || page.next !== null && (!Number.isInteger(page.next) || cursors.has(page.next))) throw new Error("任务快照超过有界范围。");
        if (page.next !== null) cursors.add(page.next);
        cursor = page.next;
      } while (cursor !== null);
      const next = [...tasks.values()];
      const refreshed = new Set(next.filter(task => task.direction === "upload" && task.state === "completed"
        && !attempt.view.tasks.some(old => old.id === task.id && old.state === "completed")).map(task => remoteParent(task.path)));
      for (const path of refreshed) this.refreshUploaded(attempt, path);
      const keys: Array<keyof SftpTask> = ["id", "state", "bytes", "total", "speed", "message", "residual", "name", "path", "direction", "destinationLabel", "remoteCopy"];
      if (attempt.view.pollingError || next.length !== attempt.view.tasks.length || next.some((task, index) => keys.some(key => task[key] !== attempt.view.tasks[index][key]) || !sameSftpPhaseProgress(task.phaseProgress, attempt.view.tasks[index].phaseProgress))) this.patch(attempt, { tasks: next, pollingError: "" });
    } catch (error) {
      if (final && stale && attempt.finalRetries++ < 2) attempt.finalPoll = true;
      if (this.current(attempt) && attempt.view.ready) this.patch(attempt, { pollingError: `任务状态读取失败：${String(error)}` });
    }
    finally {
      // A final task snapshot alone is insufficient: the actor may have just paused
      // a directory batch or lost its publication acknowledgement during cleanup.
      if (this.current(attempt)) await this.pullBatch(attempt, final);
      attempt.polling = false;
      if (this.current(attempt)) {
        if (final && relayPending) { attempt.finalPoll = true; attempt.timer = setTimeout(() => void this.poll(attempt), 250); }
        else if (final && !attempt.finalPoll) { attempt.complete = true; this.patch(attempt, { finalizing: false }); if (this.pruneFinished(attempt.view.host.id)) this.publish(); }
        else if (attempt.finalPoll) void this.poll(attempt);
        else if (sftpActive(attempt.view)) attempt.timer = setTimeout(() => void this.poll(attempt), 250);
      }
    }
  }
  private async pullBatch(attempt: Attempt, final: boolean): Promise<void> {
    const submittedStart = attempt.view.batchStarting && !attempt.batchRequestPending;
    try {
      const result: { batch: SftpBatch | null } = await invoke("sftp_batch_status", { jobId: attempt.view.jobId });
      if (!this.current(attempt)) return;
      if (!result || !("batch" in result)) throw new Error("目录批次摘要无效。");
      const batch = result.batch; const previous = attempt.view.batch;
      if (batch) {
        const counters = [batch.version, batch.totalItems, batch.completed, batch.skipped, batch.failed, batch.bytes];
        if (!batch.id || typeof batch.name !== "string" || !["upload", "download"].includes(batch.direction) ||
          !["scanning", "baselining", "preflighting", "queued", "transferring", "completed", "partial", "cancelled", "paused", "interrupted", "failed", "uncertain"].includes(batch.state) ||
          typeof batch.recoverable !== "boolean" || !["running", "pausing", "paused"].includes(batch.pauseState) || typeof batch.phase !== "string" || typeof batch.sealed !== "boolean" ||
          batch.recoveryId !== null && typeof batch.recoveryId !== "string" ||
          !validSftpPhaseProgress(batch.phaseProgress) ||
          counters.some(value => !Number.isSafeInteger(value) || value < 0) || batch.totalItems > 20_000 ||
          batch.totalBytes !== null && (!Number.isSafeInteger(batch.totalBytes) || batch.totalBytes < 0) || typeof batch.message !== "string" ||
          [batch.currentPath, batch.uncertainPath, batch.residual].some(value => value !== null && typeof value !== "string")) throw new Error("目录批次摘要无效或超过有界范围。");
        if (previous?.id !== batch.id) {
          if (sftpBatchActive(previous) || sftpBatchUnverified(previous)) throw new Error("服务端在旧目录批次结束或核实前替换了批次，请人工核实。");
          ++attempt.pageGeneration;
          this.patch(attempt, { batch, batchCursor: null, batchPage: null, batchPageLoading: false, batchPageError: "", batchPageHistory: [], batchPollingError: "" });
        } else if (!previous || batch.version >= previous.version) {
          this.patch(attempt, { batch: { ...batch, verified: !!batch.verified || !!previous?.verified }, batchPollingError: "" });
        }
      } else {
        if (previous) throw new Error("目录批次摘要丢失，请人工核实原批次结果。");
        if (attempt.view.batchPollingError) this.patch(attempt, { batchPollingError: "" });
      }
      if (attempt.uploadBatchRefresh && attempt.view.batch?.direction === "upload" && attempt.view.batch.id !== attempt.uploadBatchRefresh.previousId && !sftpBatchActive(attempt.view.batch)) {
        this.refreshUploaded(attempt, attempt.uploadBatchRefresh.directory); attempt.uploadBatchRefresh = undefined;
      }
      if (final && sftpBatchActive(attempt.view.batch)) throw new Error("连接已结束，但目录批次尚未返回最终状态，请人工核实。");
      if (submittedStart) this.patch(attempt, { batchStarting: false });
    } catch (error) {
      if (this.current(attempt)) this.patch(attempt, { batchPollingError: `目录批次状态读取失败：${String(error)}` });
    }
    // Follow the currently open page, including a page changed while another
    // request was in flight. Only this page is retained, never the full manifest.
    let generation: number;
    do {
      generation = attempt.pageGeneration;
      const { batch, batchCursor } = attempt.view;
      if (!this.current(attempt) || !batch || batchCursor === null) return;
      await this.pullBatchPage(attempt, batch.id, batchCursor, generation);
    } while (final && this.current(attempt) && generation !== attempt.pageGeneration);
  }
  private pullBatchPage(attempt: Attempt, batchId: string, cursor: number, generation: number): Promise<void> {
    const key = `${batchId}:${cursor}:${generation}`;
    const matches = () => this.current(attempt) && attempt.view.batch?.id === batchId && attempt.view.batchCursor === cursor && attempt.pageGeneration === generation;
    if (attempt.pageRequest?.key === key) return attempt.pageRequest.promise;
    if (attempt.pageRequest) return attempt.pageRequest.promise.then(() => matches() ? this.pullBatchPage(attempt, batchId, cursor, generation) : undefined);
    const promise = (async () => {
      try {
        const page: SftpBatchPage = await invoke("sftp_batch_entries", { jobId: attempt.view.jobId, batchId, cursor });
        if (!matches()) return;
        if (!page || page.batchId !== batchId || !Number.isSafeInteger(page.version) || page.version < 0 || !Array.isArray(page.entries) || page.entries.length > 64 || cursor + page.entries.length > 20_000 ||
          page.entries.some((entry, index) => entry.index !== cursor + index || typeof entry.path !== "string" || typeof entry.kind !== "string" || typeof entry.state !== "string" || typeof entry.message !== "string" ||
            !Number.isSafeInteger(entry.bytes) || entry.bytes < 0 || entry.total !== null && (!Number.isSafeInteger(entry.total) || entry.total < 0) || entry.residual !== null && typeof entry.residual !== "string") ||
          page.next !== null && (!Number.isInteger(page.next) || page.next !== cursor + page.entries.length || page.next <= cursor || page.next >= 20_000)) throw new Error("目录批次明细无效或超过单页 64 项上限。");
        if (!attempt.view.batchPage || page.version >= attempt.view.batchPage.version) this.patch(attempt, { batchPage: page, batchPageLoading: false, batchPageError: "" });
      } catch (error) {
        if (matches()) this.patch(attempt, { batchPageLoading: false, batchPageError: `目录批次明细读取失败：${String(error)}` });
      }
    })();
    attempt.pageRequest = { key, promise };
    void promise.finally(() => { if (attempt.pageRequest?.promise === promise) attempt.pageRequest = undefined; });
    return promise;
  }
  private batchReady(jobId: string): Attempt {
    const attempt = this.connected(jobId);
    if (attempt.view.pauseState !== "running") throw new Error("普通文件队列正在暂停或已暂停，请继续队列后再开始目录批次。");
    if (sftpBatchUnverified(attempt.view.batch) || sftpBatchUnverified(attempt.view.previousBatch)) throw new Error("目录批次结果未确定，请先人工核实精确路径，并标记已核实后再开始新目录批次。");
    if (attempt.view.batchStarting || sftpBatchActive(attempt.view.batch)) throw new Error("已有目录批次正在运行或等待系统选择器，请等待结束或取消整批。");
    if ([...this.attempts.values()].filter(value => sftpBatchUsesSlot(value.view)).length >= 16) throw new Error("已有 16 项活动、待启动或结果未核实的目录批次，请先结束或人工核实已有批次；普通文件传输和目录浏览仍可使用。");
    return attempt;
  }
  private async startBatch(jobId: string, action: () => Promise<unknown>): Promise<void> {
    const attempt = this.batchReady(jobId);
    attempt.batchRequestPending = true;
    this.patch(attempt, { batchStarting: true });
    try {
      await action();
      attempt.batchRequestPending = false;
      if (!this.current(attempt)) return;
      this.closeOldBatchPage(attempt);
      await this.pullBatch(attempt, false);
    } catch (error) { this.patch(attempt, { batchStarting: false }); throw error; }
    finally { attempt.batchRequestPending = false; }
  }
  private closeOldBatchPage(attempt: Attempt): void {
    ++attempt.pageGeneration;
    this.patch(attempt, { batchCursor: null, batchPage: null, batchPageLoading: false, batchPageError: "", batchPageHistory: [] });
  }
  private pruneFinished(preserveHostId: string): boolean {
    const finished = [...this.attempts.entries()].filter(([, value]) => !sftpActive(value.view) && !sftpBatchUsesSlot(value.view));
    const expired = finished.filter(([id]) => id !== preserveHostId).slice(0, Math.max(0, finished.length - 16));
    for (const [id] of expired) this.attempts.delete(id);
    return expired.length > 0;
  }
  private find(jobId: string): Attempt { const attempt = [...this.attempts.values()].find(value => value.view.jobId === jobId); if (!attempt || !this.current(attempt)) throw new Error("连接已变化，请重新选择主机。"); return attempt; }
  private connected(jobId: string): Attempt { const attempt = this.find(jobId); if (!sftpConnected(attempt.view)) throw new Error("SFTP 尚未就绪或已断开，请重新连接。"); return attempt; }
  private current(attempt: Attempt): boolean { return !this.disposed && this.attempts.get(attempt.view.host.id) === attempt; }
  private notice(attempt: Attempt, message: string, uncertain: boolean, positive = false): void { this.patch(attempt, { notices: [...attempt.view.notices, { message, uncertain, positive }].slice(-128) }); }
  private patch(attempt: Attempt, update: Partial<SftpConnection>): void { if (this.current(attempt)) { attempt.view = { ...attempt.view, ...update }; this.publish(); } }
  private publish(): void { this.snapshot = [...this.attempts.values()].map(value => value.view); for (const listener of this.listeners) listener(); }
}
