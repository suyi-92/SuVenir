import { invoke } from "@tauri-apps/api/core";
import { sshRoute, type Host } from "./hosts.ts";

export interface MonitorHistoryRecord {
  identity: string;
  hostId: string;
  name: string;
  endpoint: string;
  time: number;
  attempt: string;
  boot: string;
  cpu: number | null;
  memory: number | null;
  networkRx: number | null;
  networkTx: number | null;
  diskUsed: number | null;
  diskTotal: number | null;
  gap: boolean;
}
export interface StoredMonitorPoint {
  time: number;
  cpu: number | null;
  memory: number | null;
  networkRx: number | null;
  networkTx: number | null;
  diskUsed: number | null;
  diskTotal: number | null;
  gap: boolean;
}
export interface MonitorHistoryResult {
  points: StoredMonitorPoint[];
  firstTime: number | null;
  lastTime: number | null;
  stepMs: number;
  databaseBytes: number;
  budgetBytes: number;
}
export interface MonitorHistoryTarget {
  key: string;
  hostId: string;
  name: string;
  endpoint: string;
  firstTime: number;
  lastTime: number;
}
export function monitorIdentity(host: Host, commonKeyPath: string | null, configGeneration = ""): string {
  const route = sshRoute(host);
  return JSON.stringify([host.id, host.address, host.port, host.user, host.auth ?? "default",
    host.keyPath ?? "", host.sshAlias ?? "", host.auth === "common" ? commonKeyPath : null,
    (host.auth ?? "default") === "default" ? configGeneration : "", ...(route === "config" ? [] : [route === "local" ? "socks5:127.0.0.1:7890" : route])]);
}
export async function queryMonitorHistory(query: {
  identity?: string; targetKey?: string; from: number; to: number; stepMs: number; maxPoints?: number;
}): Promise<MonitorHistoryResult> {
  return invoke("monitor_history_query", { query: { maxPoints: 600, ...query } });
}
export async function monitorHistoryTargets(): Promise<MonitorHistoryTarget[]> {
  return invoke("monitor_history_targets");
}

/** A bounded queue retains failed batches for explicit retry and marks overflow gaps. */
export class MonitorHistoryWriter {
  private queue: MonitorHistoryRecord[] = [];
  private writing: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private failed = false;
  private disposed = false;
  private dropped = new Set<string>();
  private readonly report: (message: string) => void;
  private readonly write: (records: readonly MonitorHistoryRecord[]) => Promise<unknown>;
  constructor(report: (message: string) => void,
    write: (records: readonly MonitorHistoryRecord[]) => Promise<unknown> = records => invoke("monitor_history_write", { records })) {
    this.report = report;
    this.write = write;
  }
  append(record: MonitorHistoryRecord) {
    if (this.disposed) return;
    if (this.queue.length >= 256) {
      const removed = this.queue.shift()!;
      this.dropped.add(removed.identity);
      this.report("历史写入队列已满，较早样本形成缺口。可重试历史存储。");
    }
    this.queue.push({ ...record, gap: record.gap || this.dropped.has(record.identity) });
    this.dropped.delete(record.identity);
    if (!this.failed) this.schedule();
  }
  private schedule() {
    if (this.timer !== null || this.writing || !this.queue.length) return;
    this.timer = setTimeout(() => { this.timer = null; void this.flush(); }, 5_000);
  }
  async flush(): Promise<void> {
    if (this.writing) return this.writing;
    if (this.failed || !this.queue.length) return;
    const cutoff = Date.now() - 86_400_000;
    const expired = this.queue.filter(record => record.time < cutoff);
    if (expired.length) {
      for (const record of expired) this.dropped.add(record.identity);
      this.queue = this.queue.filter(record => record.time >= cutoff).map(record => {
        if (!this.dropped.has(record.identity)) return record;
        this.dropped.delete(record.identity);
        return { ...record, gap: true };
      });
      this.report("历史队列中的过期样本已形成缺口，保留期内的采样将继续写入。");
    }
    this.writing = Promise.resolve().then(async () => {
      try {
        for (let index = 0; index < 8 && this.queue.length; index++) {
          const batch = this.queue.slice(0, 32);
          await this.write(batch);
          // Appends may drop queued items while the batch is in flight.
          const acknowledged = new Set(batch);
          this.queue = this.queue.filter(record => !acknowledged.has(record));
        }
      } catch (error) {
        this.failed = true;
        this.report(`历史持久化失败，内存队列最多保留 256 个样本。${String(error)}`);
      } finally {
        this.writing = null;
        if (!this.failed && this.queue.length && !this.disposed) this.schedule();
      }
    });
    return this.writing;
  }
  async retry(): Promise<void> {
    await invoke("monitor_history_retry");
    this.failed = false;
    this.report("");
    await this.flush();
  }
  dispose() {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.disposed = true;
    void this.flush();
  }
}
