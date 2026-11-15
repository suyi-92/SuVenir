/** A read chain owns scheduling, never the native I/O already in progress. */
export interface RecoveryReadState<T> {
  key: string;
  revision: number;
  data: T | null;
  readAt: number | null;
  fresh: boolean;
  status: "idle" | "loading" | "waiting" | "error" | "exhausted" | "success";
  attempts: number;
  message: string;
}
interface Chain<T> {
  key: string;
  read: () => Promise<T>;
  changed: (state: RecoveryReadState<T>) => void;
  state: RecoveryReadState<T>;
  startedAt: number | null;
  timer?: ReturnType<typeof setTimeout>;
}
export function recoveryReadMessage(error: unknown): string {
  if (error && typeof error === "object" && "message" in error && typeof error.message === "string") return error.message;
  return String(error);
}
export function recoveryReadTransient(error: unknown): boolean {
  return !!error && typeof error === "object" && !Array.isArray(error) && "code" in error && "message" in error &&
    (error.code === "storeBusy" || error.code === "snapshotUpdating") && typeof error.message === "string";
}
export function emptyRecoveryRead<T>(key = ""): RecoveryReadState<T> {
  return { key, revision: -1, data: null, readAt: null, fresh: false, status: "idle", attempts: 0, message: "" };
}
export function recoveryReadForQuery<T>(state: RecoveryReadState<T>, key: string, revision: number): RecoveryReadState<T> {
  if (state.key !== key) return { ...emptyRecoveryRead<T>(key), revision, status: "loading" };
  if (state.revision !== revision) return { ...state, revision, fresh: false, status: "loading", message: "", attempts: 0 };
  return state;
}

/** Keep the channel outside React so unmount/reopen also shares the in-flight slot. */
export class RecoveryReadChannel<T> {
  private current: Chain<T> | null = null;
  private inFlight = false;
  private cached: { key: string; data: T; readAt: number } | null = null;
  private readonly clock: () => number;
  private readonly wallClock: () => number;
  constructor(clock: () => number = () => performance.now(), wallClock: () => number = Date.now) { this.clock = clock; this.wallClock = wallClock; }

  start(key: string, read: () => Promise<T>, changed: (state: RecoveryReadState<T>) => void, revision = 0): () => void {
    this.stop();
    const cached = this.cached?.key === key ? this.cached : null;
    const chain: Chain<T> = { key, read, changed, startedAt: null, state: {
      ...emptyRecoveryRead<T>(key), revision, data: cached?.data ?? null, readAt: cached?.readAt ?? null, status: "loading",
    } };
    this.current = chain;
    changed(chain.state);
    void this.run(chain);
    return () => { if (this.current === chain) this.stop(); };
  }
  private stop(): void {
    if (this.current?.timer) clearTimeout(this.current.timer);
    if (this.current) this.update(this.current, { fresh: false, status: "idle" });
    this.current = null;
  }
  private update(chain: Chain<T>, update: Partial<RecoveryReadState<T>>): void {
    if (this.current !== chain) return;
    chain.state = { ...chain.state, ...update };
    chain.changed(chain.state);
  }
  private async run(chain: Chain<T>): Promise<void> {
    if (this.current !== chain || this.inFlight) return;
    if (chain.startedAt !== null && this.clock() - chain.startedAt >= 10_000) {
      this.update(chain, { status: "exhausted" }); return;
    }
    chain.startedAt ??= this.clock();
    this.inFlight = true;
    this.update(chain, { status: "loading", attempts: chain.state.attempts + 1 });
    try {
      const data = await chain.read();
      if (this.current !== chain) return;
      const readAt = this.wallClock();
      this.cached = { key: chain.key, data, readAt };
      this.update(chain, { data, readAt, fresh: true, status: "success", message: "" });
    } catch (error) {
      if (this.current !== chain) return;
      const message = recoveryReadMessage(error);
      if (!recoveryReadTransient(error)) { this.update(chain, { status: "error", message }); return; }
      const delay = [250, 500, 1000, 2000, 2000][chain.state.attempts - 1];
      if (delay === undefined || this.clock() + delay - chain.startedAt >= 10_000) {
        this.update(chain, { status: "exhausted", message }); return;
      }
      this.update(chain, { status: "waiting", message });
      chain.timer = setTimeout(() => { chain.timer = undefined; void this.run(chain); }, delay);
    } finally {
      this.inFlight = false;
      // Replaced queries are discarded. Only the latest pending query gets the slot.
      if (this.current && this.current !== chain) void this.run(this.current);
    }
  }
}
