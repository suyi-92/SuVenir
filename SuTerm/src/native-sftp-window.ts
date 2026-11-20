import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Host } from "./hosts";
import type { SftpConnection, SftpFilesManager } from "./sftp-files";
import type { SftpFilesPort, SftpInvoke } from "./SftpFiles";
import { sftpRecoveryConnectionEligible, type SftpHistoryTarget } from "./sftp-history";
import type { ToolJobManager, ToolSnapshot } from "./tool-runtime";
import type { ToolRequest } from "./tool-workflow";
import { nativeSftpChunks } from "./native-sftp-transport";

type Session = { ownerEpoch: number; clientEpoch: number };
export type NativeSftpAuthHead = { job: ToolSnapshot; prompt: { id: string; text: string; order?: number } };
export interface NativeSftpContext {
  hosts: readonly Host[]; commonKeyPath: string | null; request?: ToolRequest;
  blocked: boolean; theme: "dark" | "light"; authHead?: NativeSftpAuthHead | null;
}
export interface NativeSftpOwner { publish(): void; show(): Promise<void>; dispose(): void }
const managerOperations = ["start", "disconnect", "list", "mutate", "upload", "download", "copyRemote", "pause", "setTransferLimit", "recover", "uploadDirectories", "downloadTree", "recoverBatch", "pauseBatch", "cancelBatch", "acknowledgeBatch", "showBatchEntries", "cancelTask", "retry", "saveAs"] as const;
type ManagerOperation = typeof managerOperations[number];
const readCommands = {
  sftp_history: "history", sftp_history_acknowledge: "historyAcknowledge", sftp_recoveries: "recoveries",
  sftp_recovery_abandon: "recoveryAbandon", sftp_tree_recoveries: "treeRecoveries",
  sftp_tree_recovery_entries: "treeRecoveryEntries", sftp_tree_recovery_abandon: "treeRecoveryAbandon",
} as const;
type Operation = ManagerOperation | typeof readCommands[keyof typeof readCommands] | "authRespond" | "authCancel" | "presented" | "modal";
type Command = { operation: Operation; args: Record<string, unknown> };
interface WireConnection extends Omit<SftpConnection, "entries" | "directories"> {
  entriesRevision: number; directories?: Array<Omit<NonNullable<SftpConnection["directories"]>[number], "entries"> & { entriesRevision: number }>;
}
interface ViewState {
  hosts: readonly Host[]; connections: readonly WireConnection[]; request?: ToolRequest;
  blocked: boolean; theme: "dark" | "light"; auth: NativeSftpAuthHead | null; busyJobs: readonly string[];
}
export interface NativeSftpView extends Omit<ViewState, "connections"> {
  connections: readonly SftpConnection[]; ready: boolean; error: string; bridgeError: string;
}
type Frame = { type: "data"; key: string; revision: number; part: number; total: number; data: string } | { type: "state"; state: ViewState } | { type: "fault"; message: string };
type Packet = { session: Session; sequence: number; frame: Frame };
const sameSession = (a: Session | null, b: Session) => !!a && a.ownerEpoch === b.ownerEpoch && a.clientEpoch === b.clientEpoch;
const staleMessage = "文件窗口连接已变化，请重新确认目标后操作。已开始的操作可能仍在执行，请核实结果。";
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const string = (value: unknown): string => { if (typeof value !== "string" || value.includes("\0")) throw new Error("文件操作参数无效。"); return value; };
const boolean = (value: unknown): boolean => { if (typeof value !== "boolean") throw new Error("文件操作参数无效。"); return value; };
const number = (value: unknown): number => { if (!Number.isSafeInteger(value) || Number(value) < 0) throw new Error("文件页码无效。"); return Number(value); };
const strings = (value: unknown): string[] => { if (!Array.isArray(value) || value.length > 64) throw new Error("最多选择64个路径。"); return value.map(string); };
function hostEqual(a: Host | undefined, b: Host): boolean {
  return !!a && (["id", "name", "address", "port", "user", "sshAlias", "auth", "keyPath"] as const).every(key => (a[key] ?? "") === (b[key] ?? ""));
}
function requestForChild(request: ToolRequest | undefined): ToolRequest | undefined {
  if (!request) return undefined;
  return { serial: request.serial, hostId: request.hostId, jobId: request.jobId, ruleId: request.ruleId, history: request.history };
}

/** All calls reach existing managers in main, with current target checks. */
export async function createNativeSftpOwner(options: {
  manager: SftpFilesManager; tools: ToolJobManager; getContext(): NativeSftpContext;
  onPresented(request: ToolRequest, error?: string): void; onModalChange(open: boolean): void;
  onError?(message: string): void;
}): Promise<NativeSftpOwner | null> {
  const ownerEpoch = await invoke<number>("native_sftp_owner_register");
  if (ownerEpoch == null) return null; // Browser/native fixtures retain the embedded fallback.
  if (!Number.isSafeInteger(ownerEpoch) || ownerEpoch <= 0) throw new Error("独立 SFTP 窗口服务不可用。");
  let disposed = false, dirty = false, force = false, publishing = false, timer: ReturnType<typeof setTimeout> | undefined;
  let clientEpoch = -1, revision = 0, authShown = "", childModal = false;
  const resources = new Map<string, { entries: SftpConnection["entries"]; revision: number }>();
  const busy = new Set<string>();
  const authInflight = new Set<string>();
  type RecordLease = { command: string; query: Record<string, unknown>; identity: string; target: SftpHistoryTarget | null; clientEpoch: number };
  const records = new Map<string, RecordLease>();
  const show = () => invoke<void>("native_sftp_show");
  const recordIdentity = (record: Record<string, unknown>) => JSON.stringify([record.id, record.target, record.jobId, record.taskId, record.updatedAt, record.state, record.active, record.available, record.retired]);
  const remember = (command: string, query: Record<string, unknown>, value: unknown, epoch: number) => {
    if (!object(value) || !Array.isArray(value.records)) return;
    for (const record of value.records) if (object(record) && typeof record.id === "string") {
      records.set(`${command}:${record.id}`, { command, query, identity: recordIdentity(record), target: object(record.target) ? record.target as unknown as SftpHistoryTarget : null, clientEpoch: epoch });
    }
    while (records.size > 1024) records.delete(records.keys().next().value!);
  };
  const recheckRecord = async (command: string, id: string, epoch: number) => {
    const lease = records.get(`${command}:${id}`);
    if (!lease || lease.clientEpoch !== epoch) throw new Error("资料已失效，请先重新读取这一页并确认目标。");
    const page = await invoke<unknown>(command, lease.query);
    const record = object(page) && Array.isArray(page.records) ? page.records.find(record => object(record) && record.id === id) : null;
    if (!object(record) || recordIdentity(record) !== lease.identity) throw new Error("恢复或历史资料已经变化，请刷新后重新确认。");
    return lease;
  };
  const schedule = (full = false) => {
    if (disposed) return;
    dirty = true; force ||= full;
    if (!timer && !publishing) timer = setTimeout(() => { timer = undefined; void publish(); }, 80);
  };
  const publish = async () => {
    if (publishing || disposed) return;
    publishing = true;
    let publishingSession: Session | undefined;
    try {
      while (dirty && !disposed) {
        dirty = false;
        const expected = await invoke<Session>("native_sftp_owner_status", { ownerEpoch });
        publishingSession = expected;
        const full = force || expected.clientEpoch !== clientEpoch; force = false;
        if (expected.clientEpoch !== clientEpoch) { childModal = false; options.onModalChange(false); }
        clientEpoch = expected.clientEpoch;
        if (clientEpoch <= 0) continue;
        const context = options.getContext();
        const connections = options.manager.getSnapshot();
        const alive = new Set<string>();
        const wire: WireConnection[] = [];
        async function publishEntries(key: string, entries: SftpConnection["entries"]) {
          alive.add(key);
          let resource = resources.get(key);
          const changed = resource?.entries !== entries;
          if (!resource || changed) { resource = { entries, revision: ++revision }; resources.set(key, resource); }
          if (full || changed) {
            const parts = nativeSftpChunks(JSON.stringify(entries));
            for (let part = 0; part < parts.length; part++) {
              await invoke("native_sftp_owner_publish", { expected, frame: { type: "data", key, revision: resource.revision, part, total: parts.length, data: parts[part] } satisfies Frame });
            }
          }
          return resource.revision;
        }
        for (const connection of connections) {
          const { entries, directories, ...summary } = connection;
          const entriesRevision = await publishEntries(connection.jobId, entries);
          const branches: WireConnection["directories"] = [];
          for (const { entries: children, ...branch } of directories ?? []) {
            branches.push({ ...branch, entriesRevision: await publishEntries(connection.jobId + ":" + branch.requestId, children) });
          }
          wire.push({ ...summary, entriesRevision, directories: branches });
        }
        for (const key of resources.keys()) if (!alive.has(key)) resources.delete(key);
        const auth = context.authHead?.job.owner === "sftp" ? context.authHead : null;
        const state: ViewState = { hosts: context.hosts, connections: wire, request: requestForChild(context.request), blocked: context.blocked || !!context.authHead && !auth, theme: context.theme, auth, busyJobs: [...busy] };
        // Summary fields can also contain long POSIX paths. Use the same bounded
        // transport for the state, rather than rejecting an otherwise legal view.
        const parts = nativeSftpChunks(JSON.stringify(state));
        const stateRevision = ++revision;
        for (let part = 0; part < parts.length; part++) await invoke("native_sftp_owner_publish", { expected, frame: { type: "data", key: "$state", revision: stateRevision, part, total: parts.length, data: parts[part] } });
        await invoke("native_sftp_owner_publish", { expected, frame: { type: "commit", revision: stateRevision } });
        const authKey = auth ? `${auth.job.id}:${auth.prompt.id}` : "";
        if (authKey && authKey !== authShown) { authShown = authKey; void show().catch(() => undefined); }
        if (!authKey) authShown = "";
      }
    } catch (cause) {
      // A client refresh/hide revokes the old epoch. Its next handshake always
      // requests a complete view; mutations are never replayed here.
      force = true;
      if (!disposed && !String(cause).includes("文件窗口已重新连接")) {
        const message = `文件窗口更新失败，请重新连接文件视图：${String(cause)}`;
        options.onError?.(message);
        if (publishingSession) await invoke("native_sftp_owner_publish", { expected: publishingSession, frame: { type: "fault", message } }).catch(() => undefined);
      }
    } finally { publishing = false; if (dirty && !disposed) schedule(); }
  };
  const dispatch = async (command: Command, expected: Session): Promise<unknown> => {
    const { operation, args } = command;
    if (!object(args)) throw new Error("文件操作参数无效。");
    const context = options.getContext();
    if (operation === "modal") { childModal = boolean(args.open); options.onModalChange(childModal); return; }
    if (operation === "presented") {
      if (!context.request || context.request.serial !== args.serial) throw new Error("打开请求已过期。");
      options.onPresented(context.request, typeof args.error === "string" ? args.error : undefined); return;
    }
    if (operation === "authRespond" || operation === "authCancel") {
      const head = options.getContext().authHead;
      const jobId = string(args.jobId), promptId = string(args.promptId);
      if (!head || head.job.owner !== "sftp" || head.job.id !== jobId || head.prompt.id !== promptId || head.job.status === "finished" || !options.tools.getSnapshot().some(job => job.id === jobId && job.prompts.some(prompt => prompt.id === promptId))) throw new Error("认证提示已失效。");
      const key = `${jobId}:${promptId}`;
      if (authInflight.has(key)) throw new Error("认证响应正在提交，请等待结果。");
      authInflight.add(key);
      try {
        if (operation === "authCancel") options.tools.cancel(jobId);
        else await options.tools.respond(jobId, promptId, string(args.response));
      } finally { authInflight.delete(key); }
      return;
    }
    const reads: Partial<Record<Operation, string>> = { history: "sftp_history", recoveries: "sftp_recoveries", treeRecoveries: "sftp_tree_recoveries", treeRecoveryEntries: "sftp_tree_recovery_entries" };
    const read = reads[operation];
    if (read) {
      const query = operation === "treeRecoveryEntries" ? { recoveryId: string(args.recoveryId), cursor: number(args.cursor ?? 0), differences: boolean(args.differences) } : { cursor: number(args.cursor ?? 0), ...(operation === "history" ? { attentionOnly: boolean(args.attentionOnly) } : {}) };
      const value = await invoke<unknown>(read, query); remember(read, query, value, expected.clientEpoch); return value;
    }
    if (context.blocked || context.authHead) throw new Error("请先完成当前模态确认或 SSH 认证，再重新提交文件操作。");
    if (operation === "historyAcknowledge" || operation === "recoveryAbandon" || operation === "treeRecoveryAbandon") {
      const id = string(operation === "historyAcknowledge" ? args.id : args.recoveryId);
      const source = operation === "historyAcknowledge" ? "sftp_history" : operation === "recoveryAbandon" ? "sftp_recoveries" : "sftp_tree_recoveries";
      await recheckRecord(source, id, expected.clientEpoch);
      // Authentication or another modal may have appeared during the read.
      if (options.getContext().blocked || options.getContext().authHead) throw new Error("请先完成当前确认或认证。");
      return invoke(operation === "historyAcknowledge" ? "sftp_history_acknowledge" : operation === "recoveryAbandon" ? "sftp_recovery_abandon" : "sftp_tree_recovery_abandon", operation === "historyAcknowledge" ? { id } : { recoveryId: id });
    }
    const values = Array.isArray(args.values) ? args.values : [];
    if (operation === "start") {
      const host = context.hosts.find(host => host.id === string(args.hostId));
      if (!host || !object(args.host) || !hostEqual(host, args.host as unknown as Host)) throw new Error("主机配置已变化，请重新选择主机。");
      options.manager.start(host, context.commonKeyPath); return;
    }
    const jobId = string(args.jobId), hostId = string(args.hostId);
    const connection = options.manager.getSnapshot().find(connection => connection.jobId === jobId && connection.host.id === hostId);
    if (!connection) throw new Error("此连接已被替换或释放，请重新查看当前主机。");
    if (!object(args.host) || !hostEqual(connection.host, args.host as unknown as Host)) throw new Error("原连接的主机目标已变化，请重新查看连接。");
    if (busy.has(jobId)) throw new Error("此连接仍有文件操作等待结果，请勿重复提交。");
    const tracked = !["list", "showBatchEntries", "disconnect"].includes(operation);
    if (tracked) { busy.add(jobId); schedule(); }
    try {
      if (operation === "recover" || operation === "recoverBatch") {
        const lease = await recheckRecord(operation === "recover" ? "sftp_recoveries" : "sftp_tree_recoveries", string(values[0]), expected.clientEpoch);
        const fresh = options.getContext();
        const latest = options.manager.getSnapshot().find(value => value.jobId === jobId);
        if (fresh.blocked || fresh.authHead || !latest || !hostEqual(latest.host, connection.host)) throw new Error("连接或确认状态已变化，请重新确认。");
        if (!lease.target || !sftpRecoveryConnectionEligible(lease.target, latest, fresh.hosts)) throw new Error("恢复记录的目标与当前连接不一致。");
      }
      switch (operation) {
        case "disconnect": return options.manager.disconnect(jobId);
        case "list": return options.manager.list(jobId, string(values[0]), boolean(values[1] ?? false), values[2] == null ? undefined : string(values[2]), boolean(values[3] ?? false));
        case "mutate": {
          if (!object(values[0])) throw new Error("文件操作参数无效。");
          const action = values[0];
          if (action.type === "rename") return await options.manager.mutate(jobId, { type: "rename", path: string(action.path), target: string(action.target) });
          if (action.type !== "mkdir" && action.type !== "remove") throw new Error("文件操作类型无效。");
          return await options.manager.mutate(jobId, { type: action.type, path: string(action.path) });
        }
        case "upload": return await options.manager.upload(jobId, string(values[0]));
        case "download": return await options.manager.download(jobId, strings(values[0]));
        case "copyRemote": return await options.manager.copyRemote(jobId, strings(values[0]), string(values[1]), values[2] == null ? undefined : string(values[2]));
        case "pause": return await options.manager.pause(jobId, boolean(values[0]));
        case "setTransferLimit": return await options.manager.setTransferLimit(jobId, number(values[0]));
        case "recover": return await options.manager.recover(jobId, string(values[0]), boolean(values[1]), boolean(values[2] ?? false), values[3] == null ? null : string(values[3]));
        case "uploadDirectories": return await options.manager.uploadDirectories(jobId, string(values[0]), boolean(values[1] ?? true));
        case "downloadTree": return await options.manager.downloadTree(jobId, strings(values[0]), boolean(values[1] ?? true));
        case "recoverBatch": return await options.manager.recoverBatch(jobId, string(values[0]));
        case "pauseBatch": return await options.manager.pauseBatch(jobId, string(values[0]), boolean(values[1]));
        case "cancelBatch": return await options.manager.cancelBatch(jobId, string(values[0]));
        case "acknowledgeBatch": return await options.manager.acknowledgeBatch(jobId, boolean(values[0] ?? false));
        case "showBatchEntries": return options.manager.showBatchEntries(jobId, values[0] === null ? null : number(values[0]));
        case "cancelTask": return await options.manager.cancelTask(jobId, string(values[0]));
        case "retry": return await options.manager.retry(jobId, string(values[0]), values[1] == null ? null : string(values[1]), boolean(values[2] ?? false));
        case "saveAs": return await options.manager.saveAs(jobId, string(values[0]));
        default: throw new Error("文件窗口不支持此操作。");
      }
    } finally { if (tracked) { busy.delete(jobId); schedule(); } }
  };
  const unlistenRequest = await listen<number>("native-sftp-request", event => {
    if (disposed) return;
    void (async () => {
      // Events carry no executable payload. Only the native pending table can
      // authorize a claim, so a forged event cannot create an operation.
      const claim = await invoke<{ session: Session; command: Command } | null>("native_sftp_owner_claim", { ownerEpoch, id: event.payload });
      if (!claim || disposed) return;
      let value: unknown = null, error: unknown = null;
      try { value = await dispatch(claim.command, claim.session) ?? null; }
      catch (cause) { error = cause instanceof Error ? cause.message : cause ?? "文件操作失败。"; }
      await invoke("native_sftp_owner_respond", { expected: claim.session, id: event.payload, value, error });
      schedule();
    })().catch(() => undefined);
  });
  const unlistenClient = await listen("native-sftp-client", () => schedule(true));
  const unsubscribeFiles = options.manager.subscribe(() => schedule());
  const unsubscribeTools = options.tools.subscribe(() => schedule());
  schedule(true);
  return { publish: () => schedule(), show, dispose: () => { disposed = true; if (timer) clearTimeout(timer); unlistenRequest(); unlistenClient(); unsubscribeFiles(); unsubscribeTools(); options.onModalChange(false); } };
}

/** This proxy owns no jobs, polling timers, authentication queue or local state. */
export class NativeSftpClient {
  private session: Session | null = null;
  private sequence = 0;
  private appliedSequence = 0;
  private listeners = new Set<() => void>();
  private resources = new Map<string, { revision: number; value: unknown }>();
  private chunks = new Map<string, { revision: number; parts: string[]; next: number; total: number }>();
  private cleanup: (() => void)[] = [];
  private attaching: Promise<void> | null = null;
  private disposed = false;
  private snapshot: NativeSftpView = { hosts: [], connections: [], blocked: true, theme: "dark", auth: null, busyJobs: [], ready: false, error: "正在连接主窗口文件服务…", bridgeError: "" };
  private connections: readonly SftpConnection[] = [];
  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private update(patch: Partial<NativeSftpView>) { this.snapshot = { ...this.snapshot, ...patch }; for (const listener of this.listeners) listener(); }
  private fail(error: unknown) { this.update({ bridgeError: String(error) }); }
  private failUpdates(error: unknown) { this.session = null; this.update({ ready: false, blocked: true, auth: null, error: String(error) }); }
  clearError = () => this.update({ bridgeError: "" });
  async connect(): Promise<void> {
    this.cleanup.push(await listen<Packet>("native-sftp-snapshot", event => { void this.receive(event.payload).catch(error => this.failUpdates(error)); }));
    this.cleanup.push(await listen("native-sftp-ready", () => { void this.attach(); }));
    this.cleanup.push(await listen("native-sftp-revoked", () => { this.session = null; this.update({ ready: false, blocked: true, auth: null, error: "文件视图已隐藏或主窗口正在重新连接。" }); }));
    await this.attach();
  }
  reconnect = () => this.attach();
  private attach(): Promise<void> {
    if (this.attaching || this.disposed) return this.attaching ?? Promise.resolve();
    this.update({ ready: false, blocked: true, auth: null, error: "正在连接主窗口文件服务…" });
    this.attaching = (async () => {
      this.session = null;
      this.resources.clear(); this.chunks.clear(); this.sequence = 0; this.appliedSequence = 0;
      this.session = await invoke<Session>("native_sftp_attach");
    })().catch(error => this.update({ error: String(error) })).finally(() => { this.attaching = null; });
    return this.attaching;
  }
  private async receive(packet: Packet): Promise<void> {
    if (this.disposed || !sameSession(this.session, packet.session) || packet.sequence <= this.sequence) return;
    if (this.sequence && packet.sequence !== this.sequence + 1) throw new Error("文件窗口更新有缺失，请重新连接文件视图。");
    this.sequence = packet.sequence;
    const frame = packet.frame as Frame | { type: "commit"; revision: number };
    if (frame.type === "fault") { this.failUpdates(frame.message); return; }
    if (frame.type === "data") {
      if (frame.part === 0) this.chunks.set(frame.key, { revision: frame.revision, parts: [], next: 0, total: frame.total });
      const resource = this.chunks.get(frame.key);
      if (!resource || resource.revision !== frame.revision || resource.next !== frame.part || resource.total !== frame.total || frame.total > 131_072) throw new Error("文件窗口更新不完整，请重新连接视图。");
      resource.parts.push(frame.data); resource.next++;
      if (resource.next === resource.total) { this.resources.set(frame.key, { revision: resource.revision, value: JSON.parse(resource.parts.join("")) }); this.chunks.delete(frame.key); }
      return;
    }
    let state: ViewState;
    if (frame.type === "commit") {
      const resource = this.resources.get("$state");
      if (!resource || resource.revision !== frame.revision) throw new Error("文件窗口摘要不完整，请重新连接视图。");
      state = resource.value as ViewState;
    } else state = frame.state;
    const connections = state.connections.map(connection => {
      const resource = this.resources.get(connection.jobId);
      if (!resource || resource.revision !== connection.entriesRevision || !Array.isArray(resource.value)) throw new Error("目录更新不完整，请重新连接视图。");
      const { entriesRevision: _revision, directories, ...summary } = connection;
      const branches = (directories ?? []).map(({ entriesRevision, ...branch }) => {
        const entries = this.resources.get(connection.jobId + ":" + branch.requestId);
        if (!entries || entries.revision !== entriesRevision || !Array.isArray(entries.value)) throw new Error("目录分支更新不完整。");
        return { ...branch, entries: entries.value };
      });
      return { ...summary, entries: resource.value, directories: branches } as SftpConnection;
    });
    const alive = new Set(["$state", ...connections.flatMap(connection => [connection.jobId, ...(connection.directories ?? []).map(branch => connection.jobId + ":" + branch.requestId)])]);
    for (const key of this.resources.keys()) if (!alive.has(key)) this.resources.delete(key);
    const current = this.session!;
    await invoke("native_sftp_client_ready", { expected: current });
    if (!sameSession(this.session, current) || packet.sequence <= this.appliedSequence) return;
    this.appliedSequence = packet.sequence;
    this.connections = connections;
    this.update({ ...state, connections, ready: true, error: "" });
  }
  private request<T>(operation: Operation, args: Record<string, unknown>): Promise<T> {
    if (!this.session || !this.snapshot.ready) return Promise.reject(new Error("请等待文件窗口完成连接后再操作。"));
    const expected = this.session;
    return invoke<{ ok: boolean; value: T; error?: unknown }>("native_sftp_request", { expected, command: { operation, args } }).then(reply => {
      if (!sameSession(this.session, expected)) throw new Error(staleMessage);
      if (!reply.ok) throw reply.error;
      return reply.value;
    });
  }
  private managerRequest(operation: ManagerOperation, jobId: string, values: unknown[]): Promise<void> {
    const connection = this.connections.find(connection => connection.jobId === jobId);
    if (!connection) return Promise.reject(new Error("此连接已被替换或释放。"));
    return this.request(operation, { jobId, hostId: connection.host.id, host: connection.host, values });
  }
  readonly manager: SftpFilesPort = {
    getSnapshot: () => this.connections, subscribe: this.subscribe,
    start: host => { void this.request("start", { hostId: host.id, host }).catch(error => this.fail(error)); },
    disconnect: jobId => { void this.managerRequest("disconnect", jobId, []).catch(error => this.fail(error)); },
    list: (jobId, ...values) => { void this.managerRequest("list", jobId, values).catch(error => this.fail(error)); },
    showBatchEntries: (jobId, ...values) => { void this.managerRequest("showBatchEntries", jobId, values).catch(error => this.fail(error)); },
    mutate: (jobId, ...values) => this.managerRequest("mutate", jobId, values),
    upload: (jobId, ...values) => this.managerRequest("upload", jobId, values),
    download: (jobId, ...values) => this.managerRequest("download", jobId, values),
    copyRemote: (jobId, ...values) => this.managerRequest("copyRemote", jobId, values),
    pause: (jobId, ...values) => this.managerRequest("pause", jobId, values),
    setTransferLimit: (jobId, ...values) => this.managerRequest("setTransferLimit", jobId, values),
    recover: (jobId, ...values) => this.managerRequest("recover", jobId, values),
    uploadDirectories: (jobId, ...values) => this.managerRequest("uploadDirectories", jobId, values),
    downloadTree: (jobId, ...values) => this.managerRequest("downloadTree", jobId, values),
    recoverBatch: (jobId, ...values) => this.managerRequest("recoverBatch", jobId, values),
    pauseBatch: (jobId, ...values) => this.managerRequest("pauseBatch", jobId, values),
    cancelBatch: (jobId, ...values) => this.managerRequest("cancelBatch", jobId, values),
    acknowledgeBatch: (jobId, ...values) => this.managerRequest("acknowledgeBatch", jobId, values),
    cancelTask: (jobId, ...values) => this.managerRequest("cancelTask", jobId, values),
    retry: (jobId, ...values) => this.managerRequest("retry", jobId, values),
    saveAs: (jobId, ...values) => this.managerRequest("saveAs", jobId, values),
  };
  readonly invoke: SftpInvoke = <T>(command: string, args?: Record<string, unknown>): Promise<T> => {
    if (!Object.hasOwn(readCommands, command)) return Promise.reject(new Error("文件窗口不支持此原生命令。"));
    return this.request<T>(readCommands[command as keyof typeof readCommands], args ?? {});
  };
  respond = (jobId: string, promptId: string, response: string) => this.request<void>("authRespond", { jobId, promptId, response });
  cancel = (jobId: string) => { const auth = this.snapshot.auth; if (auth?.job.id === jobId) void this.request("authCancel", { jobId, promptId: auth.prompt.id }).catch(error => this.fail(error)); };
  presented = (request: ToolRequest, error?: string) => { void this.request("presented", { serial: request.serial, error }).catch(error => this.fail(error)); };
  modal = (open: boolean) => { if (this.snapshot.ready) void this.request("modal", { open }).catch(error => this.fail(error)); };
  hide = () => { void invoke("native_sftp_hide").catch(error => this.fail(error)); };
  dispose() { this.disposed = true; for (const cleanup of this.cleanup) cleanup(); this.listeners.clear(); this.session = null; }
}
