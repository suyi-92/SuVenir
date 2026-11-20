export interface RecordingFrame { sequence: number; time: number; kind: "o" | "r" | "i"; data: string }
export interface RecordingInfo { id: number; title: string; created: number; cols: number; rows: number; bytes: number; frames: number; stopped: boolean }
export const recordingLimits = { fileBytes: 256 * 1024 * 1024, totalBytes: 1024 * 1024 * 1024, queueBytes: 32 * 1024 * 1024, frameBytes: 1024 * 1024, maxFrames: 1_000_000 } as const;
export interface RecordingSettings { fileBytes: number; totalBytes: number; rotate: boolean; autoPrune: boolean; retentionDays: number; retentionCount: number }
export interface RecordingSettingsSnapshot { status: "ready" | "invalid"; raw: string | null; settings: RecordingSettings; message: string }
export const defaultRecordingSettings: RecordingSettings = { fileBytes: recordingLimits.fileBytes, totalBytes: recordingLimits.totalBytes,
  rotate: false, autoPrune: false, retentionDays: 30, retentionCount: 1_000 };
export function validateRecordingSettings(settings: RecordingSettings): void {
  if (!settings || !Number.isSafeInteger(settings.fileBytes) || settings.fileBytes < 1024 * 1024 || settings.fileBytes > recordingLimits.fileBytes
    || !Number.isSafeInteger(settings.totalBytes) || settings.totalBytes < settings.fileBytes || settings.totalBytes > recordingLimits.totalBytes
    || typeof settings.rotate !== "boolean" || typeof settings.autoPrune !== "boolean" || !Number.isSafeInteger(settings.retentionDays)
    || settings.retentionDays < 1 || settings.retentionDays > 3_650 || !Number.isSafeInteger(settings.retentionCount) || settings.retentionCount < 1 || settings.retentionCount > 1_000)
    throw new Error("录制策略超出单条 1–256 MiB、总量不小于单条且不超过 1 GiB、保留 1–3650 天 / 1–1000 条范围。");
}
export function recordingSize(data: string): { cols: number; rows: number } {
  const match = data.match(/^([0-9]{1,4})x([0-9]{1,4})$/u);
  const cols = Number(match?.[1]), rows = Number(match?.[2]);
  if (!match || cols < 2 || cols > 1_000 || rows < 1 || rows > 1_000) throw new Error("录制尺寸超出 2–1000 列、1–1000 行范围。");
  return { cols, rows };
}
export function validateRecordingPage(value: unknown, after: number, previousTime = 0): RecordingFrame[] {
  if (!Array.isArray(value) || value.length > 64) throw new Error("录制分页格式或数量无效。");
  let sequence = after, time = previousTime, bytes = 0;
  const frames: RecordingFrame[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Object.keys(item).some(key => !["sequence", "time", "kind", "data"].includes(key))
      || item.sequence !== ++sequence || !Number.isFinite(item.time) || item.time < time || item.time > 31_536_000
      || !["o", "r", "i"].includes(item.kind) || typeof item.data !== "string") throw new Error("录制帧损坏、顺序错误或版本不受支持。");
    const size = new TextEncoder().encode(item.data).length;
    if (size > recordingLimits.frameBytes || (bytes += size) > recordingLimits.frameBytes * 2) throw new Error("录制分页超出正文容量。");
    if (item.kind === "r") recordingSize(item.data);
    time = item.time; frames.push({ sequence: item.sequence, time, kind: item.kind, data: item.data });
  }
  return frames;
}
export interface PlaybackSink { reset(cols: number, rows: number): Promise<void>; write(text: string): Promise<void>; resize(cols: number, rows: number): Promise<void>; time?(seconds: number): void | Promise<void> }
export interface PlaybackSnapshot { position: number; duration: number; speed: number; playing: boolean; seeking: boolean; frame: number; error: string }

/** This scheduler only addresses a display sink. It has no terminal input path. */
export class RecordingPlayback {
  private snapshot: PlaybackSnapshot = { position: 0, duration: 0, speed: 1, playing: false, seeking: false, frame: 0, error: "" };
  private listeners = new Set<() => void>();
  private generation = 0;
  private rendering = Promise.resolve();
  private committedFrame = 0;
  private committedTime = 0;
  private disposed = false;
  private readonly info: Pick<RecordingInfo, "cols" | "rows" | "frames">;
  private readonly read: (after: number) => Promise<unknown>;
  private readonly sink: PlaybackSink;
  private readonly now: () => number;
  private readonly wait: (milliseconds: number) => Promise<void>;
  constructor(info: Pick<RecordingInfo, "cols" | "rows" | "frames">, read: (after: number) => Promise<unknown>, sink: PlaybackSink,
    timing: { now?: () => number; wait?: (milliseconds: number) => Promise<void> } = {}) {
    recordingSize(`${info.cols}x${info.rows}`);
    if (!Number.isSafeInteger(info.frames) || info.frames < 0 || info.frames > recordingLimits.maxFrames) throw new Error("录制帧数无效。");
    this.info = info; this.read = read; this.sink = sink;
    this.now = timing.now ?? (() => performance.now()); this.wait = timing.wait ?? (milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)));
  }
  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private update(change: Partial<PlaybackSnapshot>) { if (this.disposed) return; this.snapshot = { ...this.snapshot, ...change }; for (const listener of this.listeners) listener(); }
  private async render(generation: number, work: () => Promise<void>) {
    const result = this.rendering.then(async () => { if (!this.disposed && generation === this.generation) await work(); });
    this.rendering = result.catch(() => undefined);
    await result;
  }
  async initialize() {
    const generation = ++this.generation;
    try {
      if (this.info.frames) {
        const last = validateRecordingPage(await this.read(this.info.frames - 1), this.info.frames - 1);
        if (generation !== this.generation || this.disposed) return;
        if (last.length !== 1) throw new Error("录制尾帧缺失，文件可能被截断。");
        this.update({ duration: last[0].time });
      }
      await this.seek(0);
    } catch (error) { if (generation === this.generation) this.update({ error: String(error), playing: false, seeking: false }); }
  }
  pause() { this.generation++; this.update({ playing: false, seeking: false }); }
  setSpeed(speed: number) {
    if (![0.25, 0.5, 1, 1.5, 2, 4, 8].includes(speed)) throw new Error("播放速度无效。");
    const playing = this.snapshot.playing; this.pause(); this.update({ speed }); if (playing) void this.play();
  }
  async apply(frame: RecordingFrame, generation: number) {
    await this.render(generation, async () => {
      if (frame.sequence > this.committedFrame) {
        await this.sink.time?.(frame.time);
        if (frame.kind === "o") await this.sink.write(frame.data);
        else if (frame.kind === "r") { const size = recordingSize(frame.data); await this.sink.resize(size.cols, size.rows); }
        this.committedFrame = frame.sequence; this.committedTime = frame.time;
      }
      if (!this.snapshot.seeking || generation === this.generation) this.update({ frame: this.committedFrame,
        position: Math.max(this.snapshot.position, this.committedTime) });
    });
  }
  async seek(position: number) {
    if (!Number.isFinite(position) || position < 0 || position > this.snapshot.duration) throw new Error("跳转时间超出录制范围。");
    const generation = ++this.generation;
    this.update({ playing: false, seeking: true, error: "", position: 0, frame: 0 });
    try {
      await this.render(generation, async () => { await this.sink.reset(this.info.cols, this.info.rows); this.committedFrame = 0; this.committedTime = 0; });
      let after = 0, previousTime = 0;
      while (after < this.info.frames && generation === this.generation && !this.disposed) {
        const page = validateRecordingPage(await this.read(after), after, previousTime);
        if (generation !== this.generation || this.disposed) return;
        if (!page.length) throw new Error("录制分页缺失，已重建的前缀保留。");
        for (const frame of page) {
          if (generation !== this.generation) return;
          if (frame.time > position) { await this.render(generation, async () => { await this.sink.time?.(position); }); if (generation === this.generation) this.update({ seeking: false, position }); return; }
          await this.apply(frame, generation); after = frame.sequence; previousTime = frame.time;
        }
        await this.wait(0);
      }
      if (generation === this.generation) { await this.render(generation, async () => { await this.sink.time?.(position); }); this.update({ seeking: false, position }); }
    } catch (error) { if (generation === this.generation) this.update({ error: String(error), seeking: false }); }
  }
  async play() {
    if (this.disposed || this.snapshot.seeking || this.snapshot.playing || this.snapshot.error) return;
    if (this.snapshot.frame >= this.info.frames) await this.seek(0);
    const generation = ++this.generation;
    this.update({ playing: true, error: "" });
    let previousTime = this.snapshot.position;
    const playbackStart = previousTime, wallStart = this.now();
    try {
      while (this.snapshot.frame < this.info.frames && generation === this.generation && !this.disposed) {
        const after = this.snapshot.frame;
        const page = validateRecordingPage(await this.read(after), after, previousTime);
        if (generation !== this.generation || this.disposed) return;
        if (!page.length) throw new Error("录制分页缺失，播放已停止。");
        for (const frame of page) {
          let remaining = Math.max(0, (frame.time - playbackStart) * 1_000 / this.snapshot.speed - (this.now() - wallStart));
          while (remaining > 0 && generation === this.generation && !this.disposed) {
            const start = this.now(); await this.wait(Math.min(remaining, 100));
            if (generation !== this.generation || this.disposed) return;
            const elapsed = Math.max(1, this.now() - start); remaining -= elapsed;
            this.update({ position: Math.min(frame.time, playbackStart + (this.now() - wallStart) * this.snapshot.speed / 1_000) });
            await this.render(generation, async () => { await this.sink.time?.(this.snapshot.position); });
          }
          if (generation !== this.generation || this.disposed) return;
          await this.apply(frame, generation); previousTime = frame.time;
        }
      }
      if (generation === this.generation) this.update({ playing: false });
    } catch (error) { if (generation === this.generation) this.update({ playing: false, error: String(error) }); }
  }
  dispose() { this.disposed = true; this.generation++; this.listeners.clear(); }
}
