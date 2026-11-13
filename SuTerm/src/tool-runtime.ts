import { Channel, invoke } from "@tauri-apps/api/core";
import type { Host } from "./hosts";
import { desktopRequiredMessage, isDesktop } from "./ssh";

export const toolCheckCommand = "echo SUTERM_TOOL_OK";
export const toolOutputBudget = 64 * 1024;
export type ToolEvent =
  | { type: "started"; pid: number }
  | {
      type: "output";
      stream: "stdout" | "stderr";
      data: number[];
      sequence: number;
    }
  | { type: "prompt"; id: string; text: string }
  | { type: "promptClosed"; id: string }
  | {
      type: "finished";
      reason: "completed" | "cancelled" | "timedOut" | "failed";
      exitCode: number | null;
      message: string;
    };
export interface ToolOutput {
  stream: "stdout" | "stderr";
  text: string;
  bytes: number;
}
export interface ToolSnapshot {
  id: string;
  host: Host;
  status: "starting" | "running" | "cancelling" | "finished";
  output: readonly ToolOutput[];
  retainedBytes: number;
  truncated: boolean;
  markerFound: boolean;
  prompts: ReadonlyArray<{ id: string; text: string }>;
  result: Extract<ToolEvent, { type: "finished" }> | null;
  error: string;
}
interface Attempt {
  snapshot: ToolSnapshot;
  decoders: Record<"stdout" | "stderr", TextDecoder>;
  started: Promise<void>;
  closed: boolean;
  stdoutTail: string;
}

export function retainToolOutput(
  snapshot: ToolSnapshot,
  output: ToolOutput,
  budget = toolOutputBudget,
): Pick<ToolSnapshot, "output" | "retainedBytes" | "truncated"> {
  const retained = [...snapshot.output, output];
  let retainedBytes = snapshot.retainedBytes + output.bytes;
  let truncated = snapshot.truncated;
  while ((retainedBytes > budget || retained.length > 256) && retained.length) {
    retainedBytes -= retained.shift()!.bytes;
    truncated = true;
  }
  return { output: retained, retainedBytes, truncated };
}

export function toolResultText(
  result: ToolSnapshot["result"],
  markerFound: boolean,
): string {
  if (!result) return "";
  if (result.reason !== "completed") return result.message;
  if (result.exitCode === 0) {
    return markerFound
      ? "检查成功 · 客户端退出码 0"
      : "客户端退出码 0 · 未收到检查标记";
  }
  if (result.exitCode === 255)
    return "客户端退出码 255 · 失败原因待确定，请查看原始输出";
  return `远程命令已结束 · 客户端退出码 ${result.exitCode ?? "未知"}`;
}

/** Application-owned tools keep running when a terminal panel closes. */
export class ToolJobManager {
  private readonly jobs = new Map<string, Attempt>();
  private readonly listeners = new Set<() => void>();
  private snapshots: readonly ToolSnapshot[] = [];
  private disposed = false;
  getSnapshot = (): readonly ToolSnapshot[] => this.snapshots;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  start(host: Host, commonKeyPath: string | null): void {
    if (this.disposed) return;
    if (!isDesktop()) throw new Error(desktopRequiredMessage);
    const active = [...this.jobs.values()].filter(
      (job) => job.snapshot.status !== "finished",
    );
    if (active.length >= 4)
      throw new Error("最多同时运行 4 项工具检查，请等待完成或取消已有作业。");
    for (const [id, job] of this.jobs) {
      if (this.jobs.size < 8) break;
      if (job.snapshot.status === "finished") this.jobs.delete(id);
    }
    const id = crypto.randomUUID();
    const job: Attempt = {
      snapshot: {
        id,
        host: { ...host },
        status: "starting",
        output: [],
        retainedBytes: 0,
        truncated: false,
        markerFound: false,
        prompts: [],
        result: null,
        error: "",
      },
      decoders: { stdout: new TextDecoder(), stderr: new TextDecoder() },
      started: Promise.resolve(),
      closed: false,
      stdoutTail: "",
    };
    this.jobs.set(id, job);
    const channel = new Channel<ToolEvent>();
    channel.onmessage = (event) => this.receive(job, event);
    job.started = invoke("tool_start", {
      request: {
        jobId: id,
        host: { ...host },
        commonKeyPath,
        command: toolCheckCommand,
        timeoutMs: 60_000,
        outputBudget: toolOutputBudget,
      },
      onEvent: channel,
    });
    void job.started
      .then(() => {
        if (job.closed || this.disposed)
          return invoke("tool_cancel", { jobId: id });
      })
      .catch((error: unknown) => {
        if (job.snapshot.status === "finished") return;
        this.update(job, {
          status: "finished",
          prompts: [],
          result: {
            type: "finished",
            reason: "failed",
            exitCode: null,
            message: String(error),
          },
        });
      });
    this.publish();
  }

  cancel(id: string): void {
    const job = this.jobs.get(id);
    if (!job || job.snapshot.status === "finished" || job.closed) return;
    job.closed = true;
    this.update(job, { status: "cancelling", prompts: [] });
    void invoke("tool_cancel", { jobId: id }).catch((error) =>
      this.update(job, { error: String(error) }),
    );
    void job.started
      .then(() => invoke("tool_cancel", { jobId: id }))
      .catch(() => undefined);
  }
  cancelAll(): void {
    for (const id of this.jobs.keys()) this.cancel(id);
  }
  async respond(id: string, promptId: string, response: string): Promise<void> {
    const job = this.jobs.get(id);
    if (
      !job ||
      job.closed ||
      !job.snapshot.prompts.some((prompt) => prompt.id === promptId)
    )
      throw new Error("认证提示已失效");
    await invoke("tool_respond", { jobId: id, promptId, response });
  }
  dispose(): void {
    this.cancelAll();
    this.disposed = true;
    this.listeners.clear();
  }

  private receive(job: Attempt, event: ToolEvent): void {
    if (
      this.disposed ||
      this.jobs.get(job.snapshot.id) !== job ||
      job.snapshot.status === "finished"
    )
      return;
    switch (event.type) {
      case "started":
        if (!job.closed) this.update(job, { status: "running" });
        break;
      case "output": {
        const text = job.decoders[event.stream].decode(
          new Uint8Array(event.data),
          { stream: true },
        );
        if (event.stream === "stdout") {
          const combined = job.stdoutTail + text;
          job.stdoutTail = combined.slice(-13);
          if (combined.includes("SUTERM_TOOL_OK"))
            this.update(job, { markerFound: true });
        }
        this.update(
          job,
          retainToolOutput(job.snapshot, {
            stream: event.stream,
            text,
            bytes: event.data.length,
          }),
        );
        void invoke("tool_ack", {
          jobId: job.snapshot.id,
          sequence: event.sequence,
        }).catch((error) => {
          this.update(job, { error: String(error) });
          this.cancel(job.snapshot.id);
        });
        break;
      }
      case "prompt":
        if (!job.closed)
          this.update(job, {
            prompts: [
              ...job.snapshot.prompts,
              { id: event.id, text: event.text },
            ],
          });
        break;
      case "promptClosed":
        this.update(job, {
          prompts: job.snapshot.prompts.filter(
            (prompt) => prompt.id !== event.id,
          ),
        });
        break;
      case "finished":
        for (const stream of ["stdout", "stderr"] as const) {
          const text = job.decoders[stream].decode();
          if (text)
            this.update(
              job,
              retainToolOutput(job.snapshot, { stream, text, bytes: 0 }),
            );
        }
        this.update(job, { status: "finished", prompts: [], result: event });
        break;
    }
  }
  private update(job: Attempt, update: Partial<ToolSnapshot>): void {
    if (this.disposed || this.jobs.get(job.snapshot.id) !== job) return;
    job.snapshot = { ...job.snapshot, ...update };
    this.publish();
  }
  private publish(): void {
    this.snapshots = [...this.jobs.values()].map((job) => job.snapshot);
    for (const listener of this.listeners) listener();
  }
}
