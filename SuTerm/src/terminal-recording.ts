import { invoke } from "@tauri-apps/api/core";
import { defaultRecordingSettings, recordingLimits, recordingSize, validateRecordingPage, validateRecordingSettings, type PlaybackSink,
  type RecordingFrame, type RecordingInfo, type RecordingSettings, type RecordingSettingsSnapshot } from "./terminal-recording-model.ts";
export type { RecordingFrame, RecordingInfo } from "./terminal-recording-model.ts";

export interface RecordingBackend {
  begin(title: string, cols: number, rows: number): Promise<number>;
  append(id: number, frames: readonly RecordingFrame[]): Promise<void>;
  stop(id: number): Promise<void>;
  list(): Promise<RecordingInfo[]>;
  page(id: number, after: number): Promise<RecordingFrame[]>;
  remove(id: number): Promise<void>;
  import(): Promise<number | null>;
  export(id: number): Promise<boolean>;
  settings(): Promise<RecordingSettingsSnapshot>;
  saveSettings(settings: RecordingSettings, sourceRaw: string | null): Promise<RecordingSettingsSnapshot>;
  lease(id: number, lease: string, acquire: boolean): Promise<void>;
}
export const nativeRecordingBackend: RecordingBackend = {
  begin: (title, cols, rows) => invoke("terminal_recording_begin", { title, cols, rows }),
  append: (id, frames) => invoke("terminal_recording_append", { id, frames }),
  stop: id => invoke("terminal_recording_stop", { id }),
  list: () => invoke("terminal_recording_list"),
  page: (id, after) => invoke("terminal_recording_page", { id, after, beforeTime: null }),
  remove: id => invoke("terminal_recording_remove", { id }),
  import: () => invoke("terminal_recording_import"),
  export: id => invoke("terminal_recording_export", { id }),
  settings: () => invoke("terminal_recording_settings"),
  saveSettings: (settings, sourceRaw) => invoke("terminal_recording_settings_save", { settings, sourceRaw }),
  lease: (id, lease, acquire) => invoke("terminal_recording_lease", { id, lease, acquire }),
};
export interface RecordingSource {
  sessionId: string;
  dimensions: { cols: number; rows: number };
  getSnapshot(): { attempt: number; status: string; host: { name: string }; tmux?: { activePaneId: string | null; sessionId: string | null; panes: readonly { id: string; width: number; height: number }[] } };
  subscribe(listener: () => void): () => void;
  onOutput(listener: (event: { text: string; attempt: number; paneId?: string }) => void): () => void;
  onResize(listener: (size: { cols: number; rows: number; paneId?: string }) => void): () => void;
  recordingCheckpoint?(paneId?: string): string;
  flushRecordingOutput?(paneId?: string): Promise<void>;
}
export interface ActiveRecording {
  id: number | null;
  sessionId: string;
  attempt: number;
  paneId?: string;
  title: string;
  state: "starting" | "recording" | "paused" | "stopping" | "stopped" | "failed";
  frames: number;
  queueBytes: number;
  message: string;
}
export interface RecordingSnapshot { recordings: readonly RecordingInfo[]; active: ActiveRecording | null; loading: boolean; message: string; policy: RecordingSettingsSnapshot }
export interface RecordingProjection extends PlaybackSink { checkpoint(): string; dispose(): void }

export class TerminalRecordingManager {
  private snapshot: RecordingSnapshot = { recordings: [], active: null, loading: false, message: "", policy: { status: "ready", raw: null, settings: { ...defaultRecordingSettings }, message: "" } };
  private listeners = new Set<() => void>();
  private queue: RecordingFrame[] = [];
  private queueBytes = 0;
  private sequence = 0;
  private elapsed = 0;
  private startedAt = 0;
  private pausedAt: number | null = null;
  private pauseDuration = 0;
  private unsubscribe: Array<() => void> = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private writing: Promise<void> | null = null;
  private stopping: Promise<void> | null = null;
  private failed = false;
  private disposed = false;
  private source: RecordingSource | null = null;
  private backend: RecordingBackend;
  private now: () => number;
  private wait: (milliseconds: number) => Promise<void>;
  private createProjection: (cols: number, rows: number) => Promise<RecordingProjection>;
  private projection: RecordingProjection | null = null;
  private confirmedSequence = 0;
  private confirmedTime = 0;
  private confirmedBytes = 0;
  private initialSize = { cols: 80, rows: 24 };
  private confirmedSize = { cols: 80, rows: 24 };
  private baseTitle = "";
  private part = 1;
  private playbackLeases = new Map<string, number>();
  constructor(backend: RecordingBackend = nativeRecordingBackend, timing: { now?: () => number; wait?: (milliseconds: number) => Promise<void>;
    createProjection?: (cols: number, rows: number) => Promise<RecordingProjection> } = {}) {
    this.backend = backend; this.now = timing.now ?? (() => performance.now());
    this.wait = timing.wait ?? (milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)));
    this.createProjection = timing.createProjection ?? createRecordingProjection;
  }
  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private update(change: Partial<RecordingSnapshot>) { this.snapshot = { ...this.snapshot, ...change }; for (const listener of this.listeners) listener(); }
  private updateActive(change: Partial<ActiveRecording>, notify = true) {
    if (!this.snapshot.active) return;
    const next = { ...this.snapshot, active: { ...this.snapshot.active, ...change } };
    if (notify) this.update(next); else this.snapshot = next;
  }
  private readValidatedPolicy(policy: RecordingSettingsSnapshot | null | undefined): RecordingSettingsSnapshot {
    if (!policy || typeof policy !== "object" || !policy.settings) {
      throw new Error("当前环境未返回录制策略，请在 SuTerm 桌面应用中读取。");
    }
    validateRecordingSettings(policy.settings);
    return policy;
  }
  async refreshPolicy() {
    try {
      const policy = this.readValidatedPolicy(await this.backend.settings());
      this.update({ policy });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.update({ policy: { ...this.snapshot.policy, status: "invalid", message: `无法读取录制策略。${detail}` } });
    }
  }
  async refresh() {
    this.update({ loading: true, message: "" });
    try {
      const [recordings, rawPolicy] = await Promise.all([this.backend.list(), this.backend.settings()]);
      const policy = this.readValidatedPolicy(rawPolicy);
      this.update({ recordings: Array.isArray(recordings) ? recordings : [], policy });
    }
    catch (error) { this.update({ message: error instanceof Error ? error.message : String(error) }); }
    finally { this.update({ loading: false }); }
  }
  async start(source: RecordingSource, title = source.getSnapshot().host.name) {
    if (this.disposed) throw new Error("录制管理器已结束。");
    if (this.stopping || this.snapshot.active && !["stopped", "failed"].includes(this.snapshot.active.state) || this.queue.length) throw new Error("请先结束或处理当前录制的待保存帧。");
    const target = source.getSnapshot();
    if (target.status !== "connected") throw new Error("请选择一个已连接终端开始录制。");
    const paneId = target.tmux?.activePaneId ?? undefined;
    const pane = target.tmux?.panes.find(pane => pane.id === paneId);
    const size = recordingSize(`${pane?.width ?? source.dimensions.cols}x${pane?.height ?? source.dimensions.rows}`);
    this.update({ active: { id: null, sessionId: source.sessionId, attempt: target.attempt, paneId, title, state: "starting", frames: 0, queueBytes: 0, message: "" } });
    try {
      const policy = await this.backend.settings(); validateRecordingSettings(policy.settings); this.update({ policy });
      if (policy.status !== "ready") throw new Error(policy.message);
      const id = await this.backend.begin(title, size.cols, size.rows);
      if (!Number.isSafeInteger(id) || id < 1) throw new Error("录制创建回执无效，请刷新列表核对创建结果。");
      let checkpoint: string;
      try {
        await source.flushRecordingOutput?.(paneId);
        const current = source.getSnapshot();
        if (this.disposed || current.attempt !== target.attempt || current.status !== "connected"
          || paneId && (current.tmux?.sessionId !== target.tmux?.sessionId || !current.tmux?.panes.some(pane => pane.id === paneId))) {
          await this.backend.stop(id); this.updateActive({ id, state: "stopped", message: "连接已变化，此录制已结束。" }); return;
        }
        checkpoint = source.recordingCheckpoint?.(paneId) ?? "";
        const checkpointBytes = new TextEncoder().encode(checkpoint).length + 64 * Math.ceil(checkpoint.length / 32_767);
        if (checkpointBytes > recordingLimits.queueBytes) throw new Error("初始画面快照超过 32 MiB 录制写入队列。");
        if (checkpointBytes > policy.settings.fileBytes) throw new Error("初始画面快照超过单条录制限额，请增加限额后开始录制。");
      }
      catch (error) { await this.backend.stop(id); this.updateActive({ id }); throw error; }
      this.source = source; this.queue = []; this.queueBytes = 0; this.sequence = 0; this.elapsed = 0;
      this.projection?.dispose(); this.projection = null; this.confirmedSequence = 0; this.confirmedTime = 0; this.confirmedBytes = 0;
      this.initialSize = size; this.confirmedSize = size; this.baseTitle = title; this.part = 1;
      this.startedAt = this.now(); this.pausedAt = null; this.pauseDuration = 0; this.failed = false;
      this.updateActive({ id, state: "recording" });
      this.captureText(checkpoint);
      if (this.snapshot.active?.state !== "recording") return;
      this.unsubscribe = [source.onOutput(event => {
        if (event.attempt === target.attempt && event.paneId === paneId && this.snapshot.active?.state === "recording") this.captureText(event.text);
      }), source.onResize(size => {
        if (size.paneId === paneId && this.snapshot.active?.state === "recording") this.enqueue("r", `${size.cols}x${size.rows}`);
      }), source.subscribe(() => {
        const next = source.getSnapshot();
        if (next.attempt !== target.attempt || next.status !== "connected" || paneId && (next.tmux?.sessionId !== target.tmux?.sessionId || !next.tmux?.panes.some(pane => pane.id === paneId)))
          void this.stop().catch(error => this.updateActive({ message: String(error) }));
      })];
      await this.refresh();
    } catch (error) { this.updateActive({ state: "failed", message: String(error) }); throw error; }
  }
  private captureText(text: string) {
    for (let start = 0; start < text.length;) {
      let end = Math.min(text.length, start + 32_768);
      if (end < text.length && text.charCodeAt(end - 1) >= 0xd800 && text.charCodeAt(end - 1) <= 0xdbff) end--;
      this.enqueue("o", text.slice(start, end)); start = end;
      if (this.snapshot.active?.state !== "recording") break;
    }
  }
  private enqueue(kind: "o" | "r", data: string) {
    const bytes = new TextEncoder().encode(data).length + 64;
    if (this.queueBytes + bytes > recordingLimits.queueBytes) {
      this.detach(); this.updateActive({ state: "stopping", message: "录制写入队列达到 32 MiB，已停止采集并保存已接收前缀。" });
      void this.stop().catch(error => this.updateActive({ message: String(error) })); return;
    }
    this.elapsed = Math.max(this.elapsed, (this.now() - this.startedAt - this.pauseDuration) / 1_000);
    this.queue.push({ sequence: ++this.sequence, time: this.elapsed, kind, data }); this.queueBytes += bytes;
    this.updateActive({ frames: this.sequence, queueBytes: this.queueBytes }, false);
    if (this.timer === null && !this.writing && !this.failed) this.timer = setTimeout(() => { this.timer = null; void this.flush().catch(() => undefined); }, 250);
  }
  pause() {
    if (this.snapshot.active?.state !== "recording") return;
    this.pausedAt = this.now(); this.updateActive({ state: "paused" }); void this.flush().catch(() => undefined);
  }
  async resume() {
    if (this.snapshot.active?.state !== "paused" || !this.source || this.failed) return;
    const source = this.source, active = this.snapshot.active, paneId = active.paneId;
    await source.flushRecordingOutput?.(paneId);
    if (this.snapshot.active?.id !== active.id || this.snapshot.active.state !== "paused" || this.source !== source || source.getSnapshot().attempt !== active.attempt) return;
    const checkpoint = source.recordingCheckpoint?.(paneId) ?? "";
    if (new TextEncoder().encode(checkpoint).length + this.queueBytes > recordingLimits.queueBytes - 64 * Math.ceil(checkpoint.length / 32_767)) throw new Error("恢复录制的画面快照超过 32 MiB 写入队列，当前录制保持暂停。");
    this.pauseDuration += this.now() - this.pausedAt!; this.pausedAt = null; this.updateActive({ state: "recording" });
    const pane = source.getSnapshot().tmux?.panes.find(pane => pane.id === paneId);
    const size = pane ? { cols: pane.width, rows: pane.height } : source.dimensions;
    this.enqueue("r", `${size.cols}x${size.rows}`);
    this.captureText(checkpoint);
  }
  private detach() { for (const remove of this.unsubscribe.splice(0)) remove(); this.source = null; }
  async flush(): Promise<void> {
    if (this.writing) return this.writing;
    if (this.timer !== null) clearTimeout(this.timer); this.timer = null;
    let id = this.snapshot.active?.id;
    if (!id || !this.queue.length) return;
    if (this.failed) throw new Error(this.snapshot.active?.message || "录制写入失败，待保存帧已保留。");
    this.writing = (async () => {
      while (this.queue.length) {
        if (this.snapshot.policy.settings.rotate) await this.ensureProjection(id!);
        const batch: RecordingFrame[] = [];
        let batchBytes = 0;
        for (const frame of this.queue.slice(0, 32)) {
          const cost = new TextEncoder().encode(frame.data).length + 64;
          if (this.confirmedBytes + batchBytes + cost > this.snapshot.policy.settings.fileBytes || this.confirmedSequence + batch.length >= recordingLimits.maxFrames) break;
          batch.push(frame); batchBytes += cost;
        }
        if (!batch.length) {
          if (this.snapshot.policy.settings.rotate && this.confirmedSequence > 0) { id = await this.rotate(id!); continue; }
          this.detach(); this.queue = []; this.queueBytes = 0; await this.backend.stop(id!);
          this.updateActive({ state: "stopped", queueBytes: 0, message: "录制达到单条容量或帧数预算，已保存部分可继续导出和播放。" }); return;
        }
        let attempts = 0;
        for (;;) {
          try { await this.backend.append(id, batch); break; }
          catch (error) {
            const message = String(error);
            if (/RECORDING_(?:FILE|FRAME)_LIMIT:/u.test(message) && this.snapshot.policy.settings.rotate && this.confirmedSequence > 0) {
              try { id = await this.rotate(id!); } catch (error) { this.failed = true; this.detach(); this.updateActive({ state: "failed", message: `轮转失败，待保存帧已保留。${String(error)}` }); throw error; }
              break;
            }
            if (/容量预算|budget/iu.test(message)) {
              this.detach(); this.queue = []; this.queueBytes = 0;
              await this.backend.stop(id); this.updateActive({ state: "stopped", queueBytes: 0, message: `${message}，已保存部分可继续导出和播放。` }); return;
            }
            if (++attempts >= 3) { this.failed = true; this.detach(); this.updateActive({ state: "failed", message: `录制写入失败，待保存帧仍在内存中。${message}` }); throw error; }
            this.updateActive({ message: `录制写入暂时失败，正在进行第 ${attempts} 次重试。` }); await this.wait(attempts * 250);
          }
        }
        if (batch[0] !== this.queue[0]) continue;
        for (const frame of batch) {
          await this.projection?.time?.(frame.time);
          if (frame.kind === "o" && this.projection) await this.projection.write(frame.data);
          else if (frame.kind === "r") { const size = recordingSize(frame.data); await this.projection?.resize(size.cols, size.rows); this.confirmedSize = size; }
        }
        this.confirmedSequence = batch.at(-1)!.sequence; this.confirmedTime = batch.at(-1)!.time;
        this.confirmedBytes += batchBytes;
        this.queue.splice(0, batch.length);
        this.queueBytes -= batch.reduce((sum, frame) => sum + new TextEncoder().encode(frame.data).length + 64, 0);
        this.updateActive({ queueBytes: this.queueBytes });
      }
    })();
    try { await this.writing; }
    catch (error) {
      this.projection?.dispose(); this.projection = null;
      if (this.snapshot.active?.state !== "failed" && this.snapshot.active?.state !== "stopped") {
        this.failed = true; this.detach(); this.updateActive({ state: "failed", message: `录制保存失败，待保存帧已保留。${String(error)}` });
      }
      throw error;
    }
    finally { this.writing = null; }
  }
  stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    const id = this.snapshot.active?.id;
    if (!id || this.snapshot.active?.state === "stopped") return Promise.resolve();
    this.detach(); this.updateActive({ state: "stopping" });
    this.stopping = (async () => {
      try { await this.flush(); await this.backend.stop(this.snapshot.active?.id ?? id); this.updateActive({ state: "stopped" }); await this.refresh(); }
      catch (error) { this.updateActive({ state: "failed", message: String(error) }); throw error; }
      finally { this.stopping = null; this.projection?.dispose(); this.projection = null; }
    })();
    return this.stopping;
  }
  async retry() { this.failed = false; await this.stop(); }
  private async ensureProjection(id: number) {
    if (this.projection) return;
    const projection = await this.createProjection(this.initialSize.cols, this.initialSize.rows);
    try {
      let after = 0, time = 0;
      while (after < this.confirmedSequence) {
        const frames = validateRecordingPage(await this.backend.page(id, after), after, time).filter(frame => frame.sequence <= this.confirmedSequence);
        if (!frames.length) throw new Error("轮转状态所需的录制前缀缺失。");
        for (const frame of frames) {
          await projection.time?.(frame.time);
          if (frame.kind === "o") await projection.write(frame.data);
          else if (frame.kind === "r") { const size = recordingSize(frame.data); await projection.resize(size.cols, size.rows); }
          after = frame.sequence; time = frame.time;
        }
      }
      this.projection = projection;
    } catch (error) { projection.dispose(); throw error; }
  }
  private async rotate(id: number): Promise<number> {
    const checkpoint = this.projection!.checkpoint();
    const segments: string[] = [];
    for (let start = 0; start < checkpoint.length;) { let end = Math.min(checkpoint.length, start + 32_768); if (end < checkpoint.length && checkpoint.charCodeAt(end - 1) >= 0xd800 && checkpoint.charCodeAt(end - 1) <= 0xdbff) end--; segments.push(checkpoint.slice(start, end)); start = end; }
    const cost = segments.reduce((sum, data) => sum + new TextEncoder().encode(data).length + 64, 0);
    const nextFrameBytes = this.queue[0] ? new TextEncoder().encode(this.queue[0].data).length + 64 : 0;
    if (cost + nextFrameBytes > this.snapshot.policy.settings.fileBytes || cost + this.queueBytes > recordingLimits.queueBytes) throw new Error("轮转快照与下一帧超过当前单条或队列限额，请增加限额后重试保存。");
    await this.backend.stop(id);
    const title = `${this.baseTitle} · ${++this.part}`;
    const next = await this.backend.begin(title, this.confirmedSize.cols, this.confirmedSize.rows);
    const boundary = this.confirmedTime;
    const initial = segments.map((data, index): RecordingFrame => ({ sequence: index + 1, time: 0, kind: "o", data }));
    this.queue = [...initial, ...this.queue.map((frame, index) => ({ ...frame, sequence: initial.length + index + 1, time: Math.max(0, frame.time - boundary) }))];
    this.queueBytes += cost; this.sequence = this.queue.length; this.elapsed = Math.max(0, this.elapsed - boundary); this.startedAt += boundary * 1000;
    this.confirmedSequence = 0; this.confirmedTime = 0; this.confirmedBytes = 0;
    this.initialSize = this.confirmedSize;
    await this.projection!.reset(this.initialSize.cols, this.initialSize.rows);
    this.updateActive({ id: next, title, frames: this.sequence, queueBytes: this.queueBytes, message: `已轮转至第 ${this.part} 条录制。` });
    await this.refresh(); return next;
  }
  async saveSettings(settings: RecordingSettings, sourceRaw: string | null) {
    validateRecordingSettings(settings);
    const policy = await this.backend.saveSettings(settings, sourceRaw); this.update({ policy }); await this.refresh();
  }
  async protect(id: number): Promise<() => Promise<void>> {
    const lease = `play-${crypto.randomUUID()}`;
    await this.backend.lease(id, lease, true);
    if (this.disposed) { await this.backend.lease(id, lease, false); return async () => {}; }
    this.playbackLeases.set(lease, id);
    return async () => { if (this.playbackLeases.delete(lease)) await this.backend.lease(id, lease, false); };
  }
  async finalize(id: number) { await this.backend.stop(id); await this.refresh(); }
  async remove(id: number) { await this.backend.remove(id); await this.refresh(); }
  async import() { const id = await this.backend.import(); await this.refresh(); return id; }
  export(id: number) { return this.backend.export(id); }
  page(id: number, after: number) {
    if (!Number.isSafeInteger(id) || id < 1 || !Number.isSafeInteger(after) || after < 0) return Promise.reject(new Error("录制分页参数无效。"));
    return this.backend.page(id, after);
  }
  dispose() {
    this.disposed = true; void this.stop().catch(() => undefined); this.listeners.clear(); this.projection?.dispose(); this.projection = null;
    for (const [lease, id] of this.playbackLeases) void this.backend.lease(id, lease, false).catch(() => undefined);
    this.playbackLeases.clear();
  }
}

async function createRecordingProjection(cols: number, rows: number): Promise<RecordingProjection> {
  const { RecordingDisplay } = await import("./terminal-recording-display.ts");
  const host = document.createElement("div"); host.setAttribute("aria-hidden", "true");
  Object.assign(host.style, { position: "fixed", left: "-100000px", top: "0", visibility: "hidden", pointerEvents: "none" }); document.body.append(host);
  const display = new RecordingDisplay(host, { cols, rows, onError: message => { throw new Error(message); } });
  return { reset: (cols, rows) => display.reset(cols, rows), resize: (cols, rows) => display.resize(cols, rows), write: text => display.write(text),
    time: seconds => display.time(seconds), checkpoint: () => display.checkpoint(), dispose: () => { display.dispose(); host.remove(); } };
}
