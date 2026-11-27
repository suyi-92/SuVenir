import { invoke, isTauri } from "@tauri-apps/api/core";
import { sshRouteKey, type Host } from "./hosts.ts";
import type { SessionManager, SessionSnapshot } from "./session-runtime";
import type { ToolEvent, ToolJobManager, ToolSnapshot } from "./tool-runtime";
import type { LinuxMonitorManager } from "./linux-monitor-runtime";
import type { SftpConnection, SftpFilesManager } from "./sftp-files";
import type { ForwardAttempt, PortForwardManager } from "./port-forwarding";
import { listTmuxCommand, managedSessionFor, parseTmuxSessions, readRecoveryStorage, targetMatchesRecord, validTmuxIdentity } from "./session-recovery.ts";

export interface SharedTransportHealth {
  transportId: string;
  epoch: string;
  pid: number;
  state: "connecting" | "connected" | "suspect" | "closed";
  target: string;
  consumerCount: number;
  graceRemainingMs: number | null;
  securityContext: string;
}
export type RecoveryKind = "pty" | "tmux" | "monitor" | "sftp" | "forward" | "exec";
export interface SharedRecoveryEntry {
  id: string;
  attempt: string;
  intentId: string;
  target: string;
  kind: RecoveryKind;
  hostId: string;
  label: string;
  state: "online" | "connecting" | "suspect" | "waiting" | "recovering" | "needsAction" | "stopped" | "finished";
  enabled: boolean;
  message: string;
  transportId?: string;
  epoch?: string;
  nextRetryAt?: number;
  failures: number;
}
export interface SharedRecoverySnapshot { entries: readonly SharedRecoveryEntry[]; error: string }
interface Context { hosts: readonly Host[]; commonKeyPath: string | null; configRevision: string }
interface Binding {
  id: string;
  kind: RecoveryKind;
  host: Host;
  label: string;
  attempt: string;
  live: boolean;
  ready: boolean;
  stopped: boolean;
  finished: boolean;
  failed: boolean;
  transportId?: string;
  epoch?: string;
  securityContext?: string;
  effectiveConfig?: Record<string, string[]>;
  session?: SessionSnapshot;
  sftp?: SftpConnection;
  forward?: ForwardAttempt;
  job?: ToolSnapshot | null;
}
interface Entry {
  view: SharedRecoveryEntry;
  binding: Binding;
  identity: string;
  securityContext?: string;
  attempt: string;
  stopObserved: string;
  // External tool starts and the initial lost transport do not advance backoff.
  recoveryAttempt?: string;
  generation: number;
  busy: boolean;
  manualApproval: boolean;
  blocked: boolean;
  actionContext: string;
  abort?: AbortController;
}
interface Dependencies {
  sessions: SessionManager;
  tools: ToolJobManager;
  monitors: LinuxMonitorManager;
  sftp: SftpFilesManager;
  forwards: PortForwardManager;
  health?: () => Promise<SharedTransportHealth[]>;
  terminate?: (transportId: string) => Promise<unknown>;
}
class VerificationCancelled extends Error {}
const activeJob = (job: ToolSnapshot | null | undefined) => !!job && job.status !== "finished";
const terminalLive = (session: SessionSnapshot) => ["connecting", "running", "connected"].includes(session.status);
function connectionIdentity(host: Host, context: Context): string {
  return JSON.stringify([host.id, host.address, host.useConfigPort ? "config" : host.port, host.useConfigUser ? null : host.user, host.auth ?? "default", host.keyPath ?? "", host.sshAlias ?? "", sshRouteKey(host),
    host.auth === "common" ? context.commonKeyPath : null, (host.auth ?? "default") === "default" ? host.targetRevision ?? context.configRevision : ""]);
}
function sideEffects(config?: Record<string, string[]>): boolean {
  const values = (key: string) => config?.[key] ?? [];
  const active = (key: string) => values(key).some(value => !["", "no", "none", "false", "0"].includes(value));
  return active("permitlocalcommand") && active("localcommand") || active("localforward") || active("remoteforward") || active("tunnel");
}

function sameRecoveryEntry(first: SharedRecoveryEntry, second: SharedRecoveryEntry): boolean {
  return first.id === second.id
    && first.attempt === second.attempt
    && first.intentId === second.intentId
    && first.target === second.target
    && first.kind === second.kind
    && first.hostId === second.hostId
    && first.label === second.label
    && first.state === second.state
    && first.enabled === second.enabled
    && first.message === second.message
    && first.transportId === second.transportId
    && first.epoch === second.epoch
    && first.nextRetryAt === second.nextRetryAt
    && first.failures === second.failures;
}

/** Coordinates the live consumers while each manager retains its existing data and stop intent. */
export class SharedRecoveryCoordinator {
  private readonly entries = new Map<string, Entry>();
  private readonly listeners = new Set<() => void>();
  private readonly unsubscribe: Array<() => void> = [];
  private readonly health = new Map<string, SharedTransportHealth>();
  private readonly terminated = new Set<string>();
  private context: Context = { hosts: [], commonKeyPath: null, configRevision: "" };
  private snapshot: SharedRecoverySnapshot = { entries: [], error: "" };
  private lastError = "";
  private timer: ReturnType<typeof setInterval>;
  private disposed = false;
  private scanning = false;
  private configured = false;
  private polling = false;
  private readonly dependencies: Dependencies;
  constructor(dependencies: Dependencies) {
    this.dependencies = dependencies;
    for (const manager of [dependencies.sessions, dependencies.tools, dependencies.monitors, dependencies.sftp, dependencies.forwards]) {
      this.unsubscribe.push(manager.subscribe(() => this.scan()));
    }
    this.timer = setInterval(() => { void this.poll(); this.schedule(); }, 1000);
    this.scan();
    void this.poll();
  }
  getSnapshot = (): SharedRecoverySnapshot => this.snapshot;
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => this.listeners.delete(listener); };
  configureContext(hosts: readonly Host[], commonKeyPath: string | null, configRevision = ""): void {
    this.context = { hosts, commonKeyPath, configRevision };
    if (!this.configured) for (const entry of this.entries.values()) entry.identity = connectionIdentity(entry.binding.host, this.context);
    this.configured = true;
    this.scan();
  }
  setEnabled(id: string, enabled: boolean, expectedIntent: string): void {
    const entry = this.currentAction(id, expectedIntent);
    if (!entry || ["pty", "exec", "forward"].includes(entry.binding.kind)) return;
    entry.view = { ...entry.view, enabled };
    entry.manualApproval = false;
    entry.recoveryAttempt = undefined;
    entry.generation++;
    entry.view = { ...entry.view, intentId: crypto.randomUUID() };
    entry.abort?.abort();
    if (!enabled) entry.view = { ...entry.view, nextRetryAt: undefined };
    this.scan();
    this.publish();
    this.schedule();
  }
  stop(id: string, expectedIntent: string): void {
    const entry = this.currentAction(id, expectedIntent);
    if (!entry) return;
    entry.view = { ...entry.view, enabled: false, state: "stopped", nextRetryAt: undefined, message: "已停止此消费者，本轮自动恢复已关闭。" };
    entry.manualApproval = false;
    entry.recoveryAttempt = undefined;
    entry.generation++;
    entry.view = { ...entry.view, intentId: crypto.randomUUID() };
    entry.abort?.abort();
    this.stopBinding(entry.binding);
    this.publish();
  }
  async resume(id: string, expectedIntent: string): Promise<void> {
    const entry = this.currentAction(id, expectedIntent);
    if (!entry || entry.busy || entry.binding.live) return;
    const host = this.context.hosts.find(host => host.id === entry.binding.host.id);
    if (!host) throw new Error("原主机配置已移除，请先核实目标。");
    entry.identity = connectionIdentity(host, this.context);
    entry.securityContext = undefined;
    entry.recoveryAttempt = undefined;
    entry.manualApproval = true;
    entry.blocked = false;
    entry.generation++;
    entry.view = { ...entry.view, intentId: crypto.randomUUID() };
    await this.recover(entry, true);
  }
  dispose(): void {
    this.disposed = true;
    clearInterval(this.timer);
    for (const unsubscribe of this.unsubscribe) unsubscribe();
    for (const entry of this.entries.values()) { entry.manualApproval = false; entry.abort?.abort(); }
    this.listeners.clear();
  }
  private currentAction(id: string, expectedIntent: string): Entry {
    const entry = this.entries.get(id);
    if (!entry || entry.view.intentId !== expectedIntent) throw new Error("恢复目标或连接尝试已经变化，请核对当前窗口后重试。");
    return entry;
  }
  private bindings(): Binding[] {
    const { sessions, tools, monitors, sftp, forwards } = this.dependencies;
    const jobs = tools.getSnapshot();
    const bindings: Binding[] = [];
    for (const session of sessions.getSnapshot().filter(session => session.attempt >= 0 && session.source !== "local-powershell")) {
      bindings.push({ id: `terminal:${session.sessionId}`, kind: session.managedSession ? "tmux" : "pty", host: session.host,
        label: `${session.host.name} · ${session.managedSession ? "tmux" : "终端"}`, attempt: String(session.attempt),
        live: terminalLive(session), ready: session.status === "connected", stopped: !!session.recoveryStopped,
        finished: false, failed: session.status === "error" || session.phase === "transport-lost",
        transportId: session.transportId, epoch: session.epoch, securityContext: session.securityContext, effectiveConfig: session.effectiveConfig, session });
    }
    for (const monitor of monitors.getAllSnapshot()) {
      if (!monitor.host || !monitor.attemptId) continue;
      const job = jobs.find(job => job.id === monitor.attemptId);
      bindings.push({ id: `monitor:${monitor.host.id}`, kind: "monitor", host: monitor.host, label: `${monitor.host.name} · 监控`, attempt: monitor.attemptId,
        live: ["starting", "running", "stale", "stopping"].includes(monitor.status), ready: monitor.status === "running",
        stopped: ["manual", "configuration", "dispose"].includes(monitor.recoveryStopReason ?? "") || job?.result?.reason === "cancelled" && monitor.recoveryStopReason !== "watchdog", finished: false,
        failed: ["failed", "stopped"].includes(monitor.status), transportId: job?.transportId, epoch: job?.epoch,
        securityContext: job?.securityContext, effectiveConfig: job?.effectiveConfig, job });
    }
    for (const connection of sftp.getSnapshot()) {
      const job = connection.job;
      bindings.push({ id: `sftp:${connection.host.id}`, kind: "sftp", host: connection.host, label: `${connection.host.name} · SFTP`, attempt: connection.jobId,
        live: connection.finalizing || activeJob(job) || !job && !connection.error, ready: connection.ready && job?.status === "running",
        stopped: !!connection.recoveryStopped || job?.result?.reason === "cancelled", finished: false, failed: job?.status === "finished" || !!connection.error,
        transportId: job?.transportId, epoch: job?.epoch, securityContext: job?.securityContext, effectiveConfig: job?.effectiveConfig, sftp: connection, job });
    }
    for (const forward of forwards.getSnapshot()) {
      const job = forward.job;
      bindings.push({ id: `forward:${forward.rule.id}`, kind: "forward", host: forward.host, label: `${forward.host.name} · ${forward.rule.name}`, attempt: forward.jobId,
        live: activeJob(job) || !job && !forward.error, ready: job?.status === "running", stopped: !forward.reconnectEnabled && job?.result?.reason === "cancelled",
        finished: false, failed: job?.status === "finished" || !!forward.error, transportId: job?.transportId, epoch: job?.epoch,
        securityContext: job?.securityContext, effectiveConfig: job?.effectiveConfig, forward, job });
    }
    for (const job of jobs.filter(job => job.owner === "check")) {
      bindings.push({ id: `exec:${job.id}`, kind: "exec", host: job.host, label: `${job.host.name} · ${job.label ?? "远程命令"}`, attempt: job.id,
        live: activeJob(job), ready: job.status === "running", stopped: job.result?.reason === "cancelled", finished: job.status === "finished",
        failed: job.status === "finished" && job.result?.reason !== "completed", transportId: job.transportId, epoch: job.epoch,
        securityContext: job.securityContext, effectiveConfig: job.effectiveConfig, job });
    }
    return bindings;
  }
  private scan(): void {
    if (this.disposed || this.scanning) return;
    this.scanning = true;
    try {
      const bindings = this.bindings();
      const present = new Set(bindings.map(binding => binding.id));
      for (const [id, entry] of this.entries) if (!present.has(id)) { entry.manualApproval = false; entry.abort?.abort(); this.entries.delete(id); }
      for (const binding of bindings) {
        let entry = this.entries.get(binding.id);
        if (!entry) {
          entry = { view: { id: binding.id, attempt: binding.attempt, intentId: crypto.randomUUID(), target: `${binding.host.user}@${binding.host.address}:${binding.host.port}`, kind: binding.kind, hostId: binding.host.id, label: binding.label, state: "connecting", enabled: false,
            message: "", failures: 0 }, binding, identity: connectionIdentity(binding.host, this.context), securityContext: binding.securityContext,
            attempt: binding.attempt, stopObserved: "", generation: 0, busy: false, manualApproval: false, blocked: false, actionContext: "" };
          this.entries.set(binding.id, entry);
        }
        if (entry.attempt !== binding.attempt) {
          if (entry.recoveryAttempt !== binding.attempt) entry.recoveryAttempt = undefined;
          if (!entry.view.enabled && entry.view.state !== "recovering") { entry.blocked = false; entry.identity = connectionIdentity(binding.host, this.context); entry.securityContext = undefined; }
          entry.attempt = binding.attempt;
          entry.view = { ...entry.view, attempt: binding.attempt, nextRetryAt: undefined };
        }
        entry.binding = binding;
        const actionHost = this.context.hosts.find(host => host.id === binding.host.id);
        const actionContext = JSON.stringify([binding.attempt, binding.epoch, binding.securityContext, actionHost ? connectionIdentity(actionHost, this.context) : "missing"]);
        if (actionContext !== entry.actionContext) {
          entry.actionContext = actionContext; entry.manualApproval = false; entry.generation++; entry.abort?.abort();
          entry.view = { ...entry.view, intentId: crypto.randomUUID() };
        }
        entry.view = { ...entry.view, label: binding.label, target: actionHost ? `${actionHost.user}@${actionHost.address}:${actionHost.port}${actionHost.sshAlias ? ` · ${actionHost.sshAlias}` : ""}` : "主机配置已移除", transportId: binding.transportId, epoch: binding.epoch };
        if (binding.kind === "forward") entry.view = { ...entry.view, enabled: !!binding.forward?.reconnectEnabled };
        if (binding.stopped && !entry.blocked && entry.stopObserved !== binding.attempt) {
          entry.manualApproval = false;
          entry.recoveryAttempt = undefined;
          entry.stopObserved = binding.attempt;
          entry.generation++; entry.abort?.abort();
          entry.view = { ...entry.view, enabled: false, state: "stopped", nextRetryAt: undefined, message: "显式停止已作废本轮恢复意图。" };
          continue;
        }
        const host = this.context.hosts.find(host => host.id === binding.host.id);
        if (!host || connectionIdentity(host, this.context) !== entry.identity) {
          entry.manualApproval = false;
          entry.recoveryAttempt = undefined;
          entry.blocked = true;
          entry.view = { ...entry.view, state: "needsAction", nextRetryAt: undefined, message: "原目标、密钥路径或 SSH 配置代际已变化，请核实后继续。" };
          continue;
        }
        if (binding.securityContext && entry.securityContext && binding.securityContext !== entry.securityContext && (entry.view.enabled || entry.view.state === "recovering")) {
          entry.manualApproval = false;
          entry.recoveryAttempt = undefined;
          entry.view = { ...entry.view, enabled: false, state: "needsAction", nextRetryAt: undefined, message: "OpenSSH 的身份或信任文件代际已变化，请核实后继续。" };
          entry.blocked = true; entry.stopObserved = binding.attempt;
          this.stopBinding(binding); continue;
        }
        if (!entry.blocked && !entry.view.enabled && entry.stopObserved === binding.attempt) {
          entry.recoveryAttempt = undefined;
          entry.view = { ...entry.view, state: "stopped", nextRetryAt: undefined };
          continue;
        }
        if (binding.ready) {
          entry.recoveryAttempt = undefined;
          entry.securityContext ??= binding.securityContext;
          entry.manualApproval = false;
          const health = binding.epoch ? this.health.get(binding.epoch) : undefined;
          const suspect = health?.state === "suspect";
          entry.view = { ...entry.view, state: suspect ? "suspect" : "online", message: suspect ? `原 transport 正在探测，保留现有 channel，宽限剩余 ${Math.ceil((health.graceRemainingMs ?? 0) / 1000)} 秒。` : "", failures: 0, nextRetryAt: undefined };
          continue;
        }
        if (entry.recoveryAttempt === binding.attempt && binding.failed && !binding.live) {
          entry.recoveryAttempt = undefined;
          entry.view = { ...entry.view, failures: entry.view.failures + 1, nextRetryAt: undefined };
          if (entry.view.enabled && !entry.blocked) this.queue(entry);
        }
        if (binding.live) {
          entry.view = { ...entry.view, state: entry.view.state === "recovering" ? "recovering" : "connecting", message: "等待连接与统一认证。", nextRetryAt: undefined };
          continue;
        }
        if (binding.kind === "exec") {
          entry.view = { ...entry.view, state: "finished", message: binding.failed ? "保留此命令的失败或未确定结果，后续操作由用户重新发起。" : "命令已结束。" };
          continue;
        }
        if (binding.kind === "forward") {
          entry.view = { ...entry.view, state: entry.view.enabled ? "waiting" : "stopped", nextRetryAt: binding.forward?.retryAt,
            message: entry.view.enabled ? "按此规则已有的自动重连意图恢复监听，旧 TCP 流已经结束。" : "转发已停止。" };
          continue;
        }
        if (binding.kind === "pty") {
          entry.view = { ...entry.view, state: "needsAction", message: "本地画面已保留，继续连接会新建远端 Shell。", nextRetryAt: undefined };
          continue;
        }
        if (binding.kind === "tmux" && sideEffects(binding.effectiveConfig) && !entry.manualApproval) {
          entry.view = { ...entry.view, state: "needsAction", message: "此终端配置包含 LocalCommand、配置转发或 Tunnel，继续恢复将再次执行相应动作。", nextRetryAt: undefined };
          continue;
        }
        if (entry.view.enabled && !entry.blocked && !entry.busy && entry.view.nextRetryAt === undefined) this.queue(entry);
        else if (!entry.view.enabled && entry.view.state !== "stopped") entry.view = { ...entry.view, state: "needsAction", message: "可手动恢复连接，或为本次运行开启自动恢复。" };
      }
      this.publish();
    } finally { this.scanning = false; }
    this.schedule();
  }
  private queue(entry: Entry): void {
    entry.view = { ...entry.view, state: "waiting", nextRetryAt: Date.now() + Math.min(60_000, 1000 * 2 ** Math.min(entry.view.failures, 6)),
      message: entry.binding.kind === "sftp" ? "等待重建 SFTP subsystem，文件、编辑稿与发布结果继续经过已有显式恢复入口。" : "等待恢复原目标。" };
  }
  private schedule(): void {
    if (this.disposed) return;
    let available = 2 - [...this.entries.values()].filter(entry => entry.busy || entry.view.state === "recovering").length;
    for (const entry of this.entries.values()) {
      if (available <= 0) break;
      if (!entry.view.enabled || entry.blocked || entry.busy || entry.binding.live || entry.view.state !== "waiting" || (entry.view.nextRetryAt ?? Infinity) > Date.now()) continue;
      available--;
      void this.recover(entry, false);
    }
  }
  private async recover(entry: Entry, manual: boolean): Promise<void> {
    if (this.disposed || entry.busy) return;
    const host = this.context.hosts.find(host => host.id === entry.binding.host.id);
    if (!host || connectionIdentity(host, this.context) !== entry.identity) throw new Error("恢复目标或配置代际已经变化，请核实后继续。");
    const generation = entry.generation;
    const previousAttempt = entry.binding.attempt;
    const abort = new AbortController(); entry.abort?.abort(); entry.abort = abort; entry.busy = true;
    entry.view = { ...entry.view, state: "recovering", nextRetryAt: undefined, message: "正在恢复连接。" }; this.publish();
    try {
      const key = host.auth === "common" ? this.context.commonKeyPath : null;
      let startedAttempt: string | undefined;
      if (host.auth === "common" && !key) throw new Error("此主机的通用密钥尚未配置。");
      if (entry.binding.kind === "tmux") {
        const record = readRecoveryStorage().records.find(record => record.id === entry.binding.session?.recoveryRecordId);
        if (!record || !record.tmuxIdentity || !validTmuxIdentity(record.tmuxIdentity) || record.requiresVerification || record.state === "ended"
          || !targetMatchesRecord(record, host, this.context.configRevision)) throw new Error("恢复记录需要重新核实原目标与不可变 tmux 会话身份。");
        if ((host.auth ?? "default") === "default" && record.target.configRevision && record.target.configRevision !== this.context.configRevision && record.target.configRevision !== host.targetRevision) throw new Error("恢复记录的 SSH 配置代际已变化。");
        await this.verifyTmux(host, key, record.sessionId, record.tmuxIdentity, manual ? undefined : entry.securityContext, abort.signal);
        if (abort.signal.aborted || generation !== entry.generation || this.disposed) return;
        const runtime = this.dependencies.sessions.get(entry.binding.session!.sessionId);
        if (!runtime || runtime.getSnapshot().attempt !== Number(entry.binding.attempt)) return;
        runtime.configureRecovery({ ...managedSessionFor(record, "attach"), controlMode: true }, record.id, record.target.configRevision, manual ? undefined : entry.securityContext);
        runtime.reconnect(host, key);
        startedAttempt = String(runtime.getSnapshot().attempt);
        if (startedAttempt !== previousAttempt) entry.manualApproval = false;
      } else if (entry.binding.kind === "pty") {
        if (!manual) return;
        const runtime = this.dependencies.sessions.get(entry.binding.session!.sessionId);
        runtime?.reconnect(host, key);
        if (runtime) startedAttempt = String(runtime.getSnapshot().attempt);
      } else if (entry.binding.kind === "monitor") {
        this.dependencies.monitors.start(host, key, { expectedSecurityContext: manual ? undefined : entry.securityContext });
        startedAttempt = this.dependencies.monitors.getAllSnapshot().find(monitor => monitor.host?.id === host.id)?.attemptId ?? undefined;
      }
      else if (entry.binding.kind === "sftp") {
        if (entry.binding.sftp?.finalizing) throw new Error("SFTP 正在保存旧尝试的最终结果，请等待清理完成。");
        startedAttempt = this.dependencies.sftp.start(host, key, { expectedSecurityContext: manual ? undefined : entry.securityContext });
      }
      if (typeof startedAttempt === "string" && startedAttempt && startedAttempt !== previousAttempt) {
        entry.recoveryAttempt = startedAttempt;
        this.scan();
      }
      if (entry.binding.kind !== "pty" && entry.view.nextRetryAt === undefined) entry.view = { ...entry.view, message: "等待新 channel 分别报告就绪。" };
    } catch (error) {
      if (!abort.signal.aborted && generation === entry.generation) {
        if (error instanceof VerificationCancelled) this.stop(entry.view.id, entry.view.intentId);
        else {
          entry.view = { ...entry.view, failures: entry.view.failures + 1, message: String(error), state: "needsAction", nextRetryAt: undefined };
          entry.blocked = /身份|代际|原目标|配置|密钥/u.test(String(error));
          if (entry.blocked) entry.manualApproval = false;
          if (entry.view.enabled && !entry.blocked) this.queue(entry);
        }
      }
    } finally { entry.busy = false; this.publish(); }
  }
  private verifyTmux(host: Host, key: string | null, sessionId: string, identity: string, securityContext: string | undefined, signal: AbortSignal): Promise<void> {
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      let stdout = "";
      const decoder = new TextDecoder();
      const cancel = () => { this.dependencies.tools.cancel(id); reject(new Error("恢复核实已取消。")); };
      signal.addEventListener("abort", cancel, { once: true });
      const receive = (event: ToolEvent) => {
        if (signal.aborted) return;
        if (event.type === "transport" && securityContext && event.securityContext !== securityContext) {
          signal.removeEventListener("abort", cancel); this.dependencies.tools.cancel(id); reject(new Error("OpenSSH 身份或信任文件代际已变化，请核实后继续。"));
        }
        if (event.type === "output" && event.stream === "stdout") stdout = (stdout + decoder.decode(new Uint8Array(event.data), { stream: true })).slice(-65536);
        if (event.type === "finished") {
          signal.removeEventListener("abort", cancel);
          if (event.reason === "cancelled") { reject(new VerificationCancelled(event.message)); return; }
          if (event.reason !== "completed" || event.exitCode !== 0) { reject(new Error(event.message)); return; }
          try {
            const found = parseTmuxSessions(stdout + decoder.decode()).find(session => session.sessionId === sessionId && session.identity === identity);
            if (!found) throw new Error("原 tmux 会话缺失或不可变身份已经变化。");
            resolve();
          } catch (error) { reject(error); }
        }
      };
      try { this.dependencies.tools.startExec(host, key, { id, owner: "tmux-verification", label: "恢复前核实 tmux 身份", command: listTmuxCommand,
        timeoutMs: 60_000, expectedConfigRevision: (host.auth ?? "default") === "default" ? host.targetRevision ?? this.context.configRevision : undefined, expectedSecurityContext: securityContext, onEvent: receive }); }
      catch (error) { signal.removeEventListener("abort", cancel); reject(error); }
    });
  }
  private stopBinding(binding: Binding): void {
    if (binding.session) this.dependencies.sessions.get(binding.session.sessionId)?.disconnect();
    else if (binding.kind === "monitor") this.dependencies.monitors.stop("恢复已停止。", binding.host.id);
    else if (binding.sftp) this.dependencies.sftp.disconnect(binding.sftp.jobId);
    else if (binding.forward) this.dependencies.forwards.stop(binding.forward.rule.id);
    else if (binding.job) this.dependencies.tools.cancel(binding.job.id);
  }
  private async poll(): Promise<void> {
    if (this.disposed || this.polling || !this.dependencies.health && !isTauri()) return;
    this.polling = true;
    try {
      const values = await (this.dependencies.health?.() ?? invoke<SharedTransportHealth[]>("ssh_shared_transport_state"));
      if (this.disposed) return;
      this.health.clear();
      for (const value of values) {
        this.health.set(value.epoch, value);
        if (value.state === "connected") {
          this.terminated.delete(value.epoch);
        } else if (value.state === "suspect" && value.graceRemainingMs === 0 && !this.terminated.has(value.epoch)) {
          this.terminated.add(value.epoch);
          try {
            await (this.dependencies.terminate?.(value.transportId) ?? invoke("ssh_shared_transport_expire", { transportId: value.transportId, epoch: value.epoch }));
          } catch (error) {
            this.terminated.delete(value.epoch);
            throw error;
          }
        }
      }
      for (const entry of this.entries.values()) if (entry.binding.kind === "monitor" && entry.binding.epoch) {
        const health = this.health.get(entry.binding.epoch);
        if (health) this.dependencies.monitors.setTransportProbe(entry.binding.host.id, health.state === "suspect" ? "suspect" : health.state === "closed" ? "closed" : "connected");
      }
      this.lastError = "";
      this.scan();
    } catch (error) { this.lastError = String(error); this.publish(); }
    finally { this.polling = false; }
  }
  private publish(): void {
    const previousEntries = this.snapshot.entries;
    const nextError = this.lastError;
    let changed = previousEntries.length !== this.entries.size || this.snapshot.error !== nextError;
    const nextEntries: SharedRecoveryEntry[] = [];
    let index = 0;
    for (const entry of this.entries.values()) {
      const previous = previousEntries[index++];
      if (previous && sameRecoveryEntry(previous, entry.view)) {
        nextEntries.push(previous);
      } else {
        changed = true;
        nextEntries.push({ ...entry.view });
      }
    }
    if (!changed) return;
    this.snapshot = { entries: nextEntries, error: nextError };
    for (const listener of this.listeners) listener();
  }
}
