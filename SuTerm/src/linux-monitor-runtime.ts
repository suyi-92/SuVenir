import type { Host } from "./hosts";
import { buildLinuxMonitorCommand } from "./linux-monitor-collector";
import { appendMonitorHistory, calculateMonitorSample, MonitorFrameParser,
  type DiskFrame, type MainFrame, type MonitorHistoryPoint, type MonitorSample } from "./linux-monitor";
import { ToolJobManager, type ToolEvent } from "./tool-runtime";
import { MonitorHistoryWriter, monitorIdentity, type MonitorHistoryRecord } from "./monitor-history";

export interface LinuxMonitorSnapshot {
  host: Host | null;
  recoveryStopReason?: "manual" | "watchdog" | "configuration" | "dispose";
  jobId: string | null;
  attemptId: string | null;
  identity: string;
  status: "idle" | "starting" | "running" | "stale" | "stopping" | "stopped" | "failed";
  sample: MonitorSample | null;
  disk: { frame: DiskFrame; receivedAt: number; sampledAt: number; sampledSeconds: number } | null;
  history: readonly MonitorHistoryPoint[];
  message: string;
  diagnostic: string;
  protocolError: string;
  historyError: string;
}
function emptySnapshot(): LinuxMonitorSnapshot {
  return { host: null, jobId: null, attemptId: null, identity: "", status: "idle", sample: null, disk: null,
    history: [], message: "", diagnostic: "", protocolError: "", historyError: "" };
}
interface MonitorEntry {
  snapshot: LinuxMonitorSnapshot;
  timer: ReturnType<typeof setInterval> | null;
  stopReason: string;
}
export const monitorActive = (state: LinuxMonitorSnapshot) => ["starting", "running", "stale", "stopping"].includes(state.status);

/** Every host owns its parser, transport attempt, counters and watchdog. */
export class LinuxMonitorManager {
  private readonly entries = new Map<string, MonitorEntry>();
  private readonly empty = emptySnapshot();
  private snapshot = this.empty;
  private allSnapshots: readonly LinuxMonitorSnapshot[] = [];
  private selectedId = "";
  private readonly listeners = new Set<() => void>();
  private disposed = false;
  private configGeneration = "";
  private readonly transportProbes = new Map<string, "connected" | "suspect" | "closed">();
  setTransportProbe(hostId: string, state: "connected" | "suspect" | "closed"): void { this.transportProbes.set(hostId, state); }
  private historyError = "";
  private readonly writer: MonitorHistoryWriter;
  constructor(private readonly tools: ToolJobManager) {
    this.writer = new MonitorHistoryWriter(message => {
      this.historyError = message;
      for (const entry of this.entries.values()) entry.snapshot = { ...entry.snapshot, historyError: message };
      this.notify();
    });
  }
  getSnapshot = (): LinuxMonitorSnapshot => this.snapshot;
  getAllSnapshot = (): readonly LinuxMonitorSnapshot[] => this.allSnapshots;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  select(hostId: string): void {
    if (this.selectedId === hostId) return;
    this.selectedId = hostId;
    this.notify();
  }
  find(hostId: string): LinuxMonitorSnapshot | undefined { return this.entries.get(hostId)?.snapshot; }
  identityFor(host: Host, commonKeyPath: string | null): string { return monitorIdentity(host, commonKeyPath, host.targetRevision ?? this.configGeneration); }
  configureHosts(hosts: readonly Host[], commonKeyPath: string | null, configGeneration = ""): void {
    this.configGeneration = configGeneration;
    for (const [id, entry] of this.entries) {
      const host = hosts.find(host => host.id === id);
      if (!host || monitorIdentity(host, commonKeyPath, host.targetRevision ?? configGeneration) !== entry.snapshot.identity) {
        this.stop(host ? "主机连接参数或 SSH 配置代际已变化，请以当前配置重新开始。" : "主机已删除，原目标监控已停止。", id, "configuration");
      } else if (JSON.stringify(host) !== JSON.stringify(entry.snapshot.host)) {
        this.publish(entry, { ...entry.snapshot, host: { ...host } });
      }
    }
  }
  clear(): void { this.select(""); }
  start(host: Host, commonKeyPath: string | null, recovery?: { expectedSecurityContext?: string }): void {
    if (this.disposed) return;
    const existing = this.entries.get(host.id);
    if (existing && monitorActive(existing.snapshot)) { this.select(host.id); return; }
    // Keep retained snapshots and process frames bounded alongside the global tool quota.
    if (!existing && this.entries.size >= 64) {
      const oldest = [...this.entries].find(([, entry]) => !monitorActive(entry.snapshot));
      if (oldest) this.entries.delete(oldest[0]);
    }
    const id = crypto.randomUUID();
    const configGeneration = host.targetRevision ?? this.configGeneration;
    const identity = monitorIdentity(host, commonKeyPath, host.targetRevision ?? configGeneration);
    const sameTarget = existing?.snapshot.identity === identity;
    const entry: MonitorEntry = { timer: null, stopReason: "", snapshot: {
      ...emptySnapshot(), host: { ...host }, jobId: id, attemptId: id, identity, status: "starting",
      historyError: this.historyError,
      history: sameTarget ? existing!.snapshot.history : [], message: "正在连接并等待首帧，包含认证等待，最多 60 秒。",
    } };
    this.entries.set(host.id, entry);
    this.selectedId = host.id;
    this.notify();
    let previous: MainFrame | null = null;
    let lastFrameAt: number | null = null;
    let lastWallAt: number | null = null;
    let gap = true;
    const startedAt = performance.now();
    let lastTickAt = startedAt;
    let resumeGraceUntil = 0;
    const stderr = new TextDecoder();
    const current = () => this.entries.get(host.id) === entry && !this.disposed;
    const parser = new MonitorFrameParser(id, frame => {
      if (!current() || ["stopping", "stopped", "failed"].includes(entry.snapshot.status)) return;
      const receivedAt = Date.now();
      if (frame.kind === "disk") {
        const previousDisk = entry.snapshot.disk;
        const keepLast = frame.status !== "ok" && previousDisk && previousDisk.frame.boot === frame.boot;
        const age = Math.max(0, (entry.snapshot.sample?.seconds ?? frame.seconds) - frame.seconds) * 1000;
        this.publish(entry, { ...entry.snapshot, disk: {
          frame: keepLast ? { ...frame, filesystems: previousDisk.frame.filesystems } : frame,
          receivedAt,
          sampledAt: keepLast ? previousDisk.sampledAt : receivedAt - age,
          sampledSeconds: keepLast ? previousDisk.sampledSeconds : frame.seconds,
        } });
        return;
      }
      // A delayed packet after sleep or a remote reboot starts a fresh rate interval.
      if (previous && (previous.boot !== frame.boot || lastWallAt !== null && (receivedAt - lastWallAt > 15_000 || receivedAt < lastWallAt))) {
        previous = null;
        gap = true;
      }
      lastFrameAt = performance.now();
      lastWallAt = receivedAt;
      const sample = calculateMonitorSample(frame, previous, receivedAt);
      let history = entry.snapshot.history;
      if (gap && history.length) history = [...history, { time: receivedAt - 1, cpu: null, memory: null }];
      const disk = entry.snapshot.disk?.frame.boot === frame.boot ? entry.snapshot.disk : null;
      this.publish(entry, { ...entry.snapshot, disk, status: "running", sample,
        history: appendMonitorHistory(history, sample), message: "每 5 秒采样 · 当前 SSH 会话可见范围" });
      const total = (values: readonly (number | null)[]) => values.length && values.every(value => value !== null)
        ? values.reduce<number>((sum, value) => sum + value!, 0) : null;
      const validDisk = disk && disk.frame.status === "ok" && frame.seconds - disk.sampledSeconds <= 15 ? disk.frame.filesystems : [];
      const record: MonitorHistoryRecord = {
        identity, hostId: host.id, name: entry.snapshot.host!.name, endpoint: `${host.user}@${host.address}:${host.port}`,
        time: receivedAt, attempt: id, boot: frame.boot, cpu: sample.cpu,
        memory: sample.memory?.available === null || !sample.memory ? null : (sample.memory.total - sample.memory.available) / sample.memory.total * 100,
        networkRx: total(sample.interfaces.map(value => value.rx)), networkTx: total(sample.interfaces.map(value => value.tx)),
        diskUsed: total(validDisk.map(value => value.used)), diskTotal: total(validDisk.map(value => value.total)), gap,
      };
      this.writer.append(record);
      previous = frame;
      gap = false;
    }, message => {
      if (current()) this.publish(entry, { ...entry.snapshot, protocolError: message });
    });
    const receive = (event: ToolEvent) => {
      if (!current()) return;
      if (event.type === "output") {
        if (event.stream === "stdout") parser.feed(new Uint8Array(event.data));
        else this.publish(entry, { ...entry.snapshot,
          diagnostic: (entry.snapshot.diagnostic + stderr.decode(new Uint8Array(event.data), { stream: true })).slice(-16_384) });
      }
      if (event.type === "finished") {
        this.clearTimer(entry);
        parser.finish();
        const stopped = entry.snapshot.status === "stopping" || event.reason === "cancelled";
        this.publish(entry, { ...entry.snapshot, status: stopped ? "stopped" : "failed", jobId: null,
          message: stopped ? `${entry.stopReason ? `${entry.stopReason} ` : "监控已停止，"}本地连接资源已清理。`
            : `${event.message} · 客户端退出码 ${event.exitCode ?? "未知"}` });
        void this.writer.flush();
      }
    };
    entry.timer = setInterval(() => {
      if (!current()) return;
      const now = performance.now();
      if (now - lastTickAt > 10_000) {
        // Give queued IPC frames or a fresh 5s sample time to arrive after OS
        // sleep or timer clamping instead of terminating on the first wake tick.
        resumeGraceUntil = now + 15_000;
      }
      lastTickAt = now;
      const elapsed = now - (lastFrameAt ?? startedAt);
      if (lastFrameAt === null && elapsed >= 60_000) {
        this.stop("等待首帧已超时，请检查认证或远端采样能力后重试。", host.id, "watchdog");
      } else if (
        lastFrameAt !== null &&
        elapsed >= 30_000 &&
        now >= resumeGraceUntil &&
        this.transportProbes.get(host.id) !== "suspect"
      ) {
        this.stop("主指标已停更 30 秒，可手动重试。", host.id, "watchdog");
      } else if (lastFrameAt !== null && elapsed >= 15_000 && entry.snapshot.status !== "stale") {
        previous = null;
        gap = true;
        this.publish(entry, { ...entry.snapshot, status: "stale", message: "主指标已停更 15 秒，正在等待新样本。" });
      }
    }, 1_000);
    try {
      this.tools.startExec(host, commonKeyPath, { id, owner: "monitor", command: buildLinuxMonitorCommand(id),
        timeoutMs: null, onEvent: receive, expectedSecurityContext: recovery?.expectedSecurityContext,
        expectedConfigRevision: (host.auth ?? "default") === "default" ? configGeneration || undefined : undefined });
    } catch (error) {
      this.clearTimer(entry);
      this.publish(entry, { ...entry.snapshot, status: "failed", jobId: null, message: String(error) });
    }
  }
  stop(message = "", hostId = this.selectedId, recoveryStopReason: LinuxMonitorSnapshot["recoveryStopReason"] = "manual"): void {
    const entry = this.entries.get(hostId);
    if (!entry || !entry.snapshot.jobId || entry.snapshot.status === "stopping") return;
    this.clearTimer(entry);
    entry.stopReason = message;
    this.publish(entry, { ...entry.snapshot, status: "stopping", recoveryStopReason, message: `${message ? `${message} ` : ""}正在停止监控并清理连接资源。` });
    this.tools.cancel(entry.snapshot.jobId!);
  }
  stopAll(reason: LinuxMonitorSnapshot["recoveryStopReason"] = "manual"): void { for (const id of this.entries.keys()) this.stop("", id, reason); }
  retryHistory(): Promise<void> { return this.writer.retry(); }
  flushHistory(): Promise<void> { return this.writer.flush(); }
  dispose(): void {
    this.stopAll("dispose");
    this.writer.dispose();
    this.disposed = true;
    for (const entry of this.entries.values()) this.clearTimer(entry);
    this.listeners.clear();
  }
  private clearTimer(entry: MonitorEntry): void {
    if (entry.timer !== null) clearInterval(entry.timer);
    entry.timer = null;
  }
  private publish(entry: MonitorEntry, snapshot: LinuxMonitorSnapshot): void {
    entry.snapshot = snapshot;
    this.notify();
  }
  private notify(): void {
    this.allSnapshots = [...this.entries.values()].map(entry => entry.snapshot);
    this.snapshot = this.entries.get(this.selectedId)?.snapshot ?? this.empty;
    for (const listener of this.listeners) listener();
  }
}
