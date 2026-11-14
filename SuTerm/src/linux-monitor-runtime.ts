import type { Host } from "./hosts";
import { buildLinuxMonitorCommand } from "./linux-monitor-collector";
import { appendMonitorHistory, calculateMonitorSample, MonitorFrameParser,
  type DiskFrame, type MainFrame, type MonitorHistoryPoint, type MonitorSample } from "./linux-monitor";
import { ToolJobManager, type ToolEvent } from "./tool-runtime";

export interface LinuxMonitorSnapshot {
  host: Host | null;
  jobId: string | null;
  attemptId:string|null;
  status: "idle" | "starting" | "running" | "stale" | "stopping" | "stopped" | "failed";
  sample: MonitorSample | null;
  disk: { frame: DiskFrame; receivedAt: number; sampledAt: number; sampledSeconds: number } | null;
  history: readonly MonitorHistoryPoint[];
  message: string;
  diagnostic: string;
  protocolError: string;
}
function emptySnapshot(): LinuxMonitorSnapshot {
  return { host: null, jobId: null,attemptId:null, status: "idle", sample: null, disk: null,
    history: [], message: "", diagnostic: "", protocolError: "" };
}

/** The application owns one monitor independently of terminal panels and dialogs. */
export class LinuxMonitorManager {
  private snapshot = emptySnapshot();
  private readonly listeners = new Set<() => void>();
  private generation = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private disposed = false;
  private stopReason = "";
  constructor(private readonly tools: ToolJobManager) {}
  getSnapshot = (): LinuxMonitorSnapshot => this.snapshot;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  clear(): void {
    this.stop();
    this.generation++;
    this.publish(emptySnapshot());
  }
  start(host: Host, commonKeyPath: string | null): void {
    if (this.disposed) return;
    this.stop();
    const generation = ++this.generation;
    const id = crypto.randomUUID();
    const sameHost = this.snapshot.host?.id === host.id;
    let previous: MainFrame | null = null;
    let lastFrameAt: number | null = null;
    let gap = sameHost && this.snapshot.history.length > 0;
    const startedAt = performance.now();
    this.stopReason = "";
    const stderr = new TextDecoder();
    this.publish({ ...emptySnapshot(), host: { ...host }, jobId: id,attemptId:id, status: "starting",
      history: sameHost ? this.snapshot.history : [], message: "正在连接并等待首帧，包含认证等待，最多 60 秒。" });
    const parser = new MonitorFrameParser(id, frame => {
      if (generation !== this.generation || ["stopping", "stopped", "failed"].includes(this.snapshot.status)) return;
      const receivedAt = Date.now();
      if (frame.kind === "disk") {
        const previousDisk = this.snapshot.disk;
        const keepLast = frame.status !== "ok" && previousDisk;
        const age = Math.max(0, (this.snapshot.sample?.seconds ?? frame.seconds) - frame.seconds) * 1000;
        this.publish({ ...this.snapshot, disk: {
          frame: keepLast ? { ...frame, filesystems: previousDisk.frame.filesystems } : frame,
          receivedAt,
          sampledAt: keepLast ? previousDisk.sampledAt : receivedAt - age,
          sampledSeconds: keepLast ? previousDisk.sampledSeconds : frame.seconds,
        } });
        return;
      }
      lastFrameAt = performance.now();
      const sample = calculateMonitorSample(frame, previous, receivedAt);
      let history = this.snapshot.history;
      if (gap) history = [...history, { time: receivedAt - 1, cpu: null, memory: null }];
      previous = frame;
      gap = false;
      this.publish({ ...this.snapshot, status: "running", sample,
        history: appendMonitorHistory(history, sample), message: "每 5 秒采样 · 当前 SSH 会话可见范围" });
    }, message => {
      if (generation === this.generation) this.publish({ ...this.snapshot, protocolError: message });
    });
    const receive = (event: ToolEvent) => {
      if (generation !== this.generation) return;
      if (event.type === "output") {
        if (event.stream === "stdout") parser.feed(new Uint8Array(event.data));
        else this.publish({ ...this.snapshot,
          diagnostic: (this.snapshot.diagnostic + stderr.decode(new Uint8Array(event.data), { stream: true })).slice(-16_384) });
      }
      if (event.type === "finished") {
        this.clearTimer();
        parser.finish();
        const stopped = this.snapshot.status === "stopping" || event.reason === "cancelled";
        this.publish({ ...this.snapshot, status: stopped ? "stopped" : "failed", jobId: null,
          message: stopped ? `${this.stopReason ? `${this.stopReason} ` : "监控已停止，"}本地连接资源已清理。`
            : `${event.message} · 客户端退出码 ${event.exitCode ?? "未知"}` });
      }
    };
    this.timer = setInterval(() => {
      if (generation !== this.generation) return;
      const elapsed = performance.now() - (lastFrameAt ?? startedAt);
      if (lastFrameAt === null && elapsed >= 60_000) {
        this.stop("等待首帧已超时，请检查认证或远端采样能力后重试。");
      } else if (lastFrameAt !== null && elapsed >= 30_000) {
        this.stop("主指标已停更 30 秒，可手动重试。");
      } else if (lastFrameAt !== null && elapsed >= 15_000 && this.snapshot.status !== "stale") {
        previous = null;
        gap = true;
        this.publish({ ...this.snapshot, status: "stale", message: "主指标已停更 15 秒，正在等待新样本。" });
      }
    }, 1_000);
    try {
      this.tools.startExec(host, commonKeyPath, { id, owner: "monitor", command: buildLinuxMonitorCommand(id),
        timeoutMs: null, onEvent: receive });
    } catch (error) {
      this.clearTimer();
      this.publish({ ...this.snapshot, status: "failed", jobId: null, message: String(error) });
    }
  }
  stop(message = ""): void {
    this.clearTimer();
    if (!this.snapshot.jobId || this.snapshot.status === "stopping") return;
    const id = this.snapshot.jobId;
    this.stopReason = message;
    this.publish({ ...this.snapshot, status: "stopping", message: `${message ? `${message} ` : ""}正在停止监控并清理连接资源。` });
    this.tools.cancel(id);
  }
  dispose(): void {
    this.stop();
    this.generation++;
    this.disposed = true;
    this.listeners.clear();
  }
  private clearTimer(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }
  private publish(snapshot: LinuxMonitorSnapshot): void {
    this.snapshot = snapshot;
    for (const listener of this.listeners) listener();
  }
}
