import { Channel, invoke } from "@tauri-apps/api/core";
import type { Host } from "./hosts";
import { desktopRequiredMessage, isDesktop } from "./ssh";
import type { SftpEvent } from "./sftp-files";
import type { ForwardKind, ForwardSpec } from "./port-forward-rules";
export type { ForwardSpec } from "./port-forward-rules";

export const toolCheckCommand = "echo SUTERM_TOOL_OK";
export const toolOutputBudget = 64 * 1024;
export type ToolEvent =
  | { type: "transport"; transportId: string; epoch: string; channelId: number; pid: number; securityContext?: string; effectiveConfig: Record<string, string[]> }
  | { type: "sftp"; sequence: number; event: SftpEvent }
  | { type: "ready"; kind: ForwardKind; listenHost: string; listenPort: number; target: string; targetPort: number }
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
  transportId?: string;
  epoch?: string;
  channelId?: number;
  pid?: number;
  effectiveConfig?: Record<string, string[]>;
  securityContext?: string;
  id: string;
  owner: "check" | "tmux-verification" | "recovery" | "monitor" | "linux-services" | "forward" | "forward-discovery" | "sftp" | "ai-diagnostic";
  host: Host;
  label?: string;
  status: "starting" | "running" | "cancelling" | "finished";
  output: readonly ToolOutput[];
  retainedBytes: number;
  truncated: boolean;
  markerFound: boolean;
  prompts: ReadonlyArray<{ id: string; text: string; order: number }>;
  result: Extract<ToolEvent, { type: "finished" }> | null;
  error: string;
  forwardReady?: Extract<ToolEvent, { type: "ready" }>;
}
interface Attempt {
  snapshot: ToolSnapshot;
  decoders: Record<"stdout" | "stderr", TextDecoder>;
  started: Promise<void>;
  closed: boolean;
  stdoutTail: string;
  onEvent?: (event: ToolEvent) => void;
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
  private promptOrder = 0;
  getSnapshot = (): readonly ToolSnapshot[] => this.snapshots;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  start(host: Host, commonKeyPath: string | null): void {
    this.startExec(host, commonKeyPath, {
      id: crypto.randomUUID(), owner: "check", command: toolCheckCommand, timeoutMs: 60_000,
    });
  }

  startForward(host: Host, commonKeyPath: string | null, options: { id: string; label: string; forward: ForwardSpec; expectedConfigRevision?: string; expectedSecurityContext?: string }): void {
    this.startExec(host, commonKeyPath, { ...options, owner: "forward", command: "", timeoutMs: null });
  }

  startSftp(host: Host, commonKeyPath: string | null, options: { id: string; onEvent: (event: ToolEvent) => void; expectedConfigRevision?: string; expectedSecurityContext?: string }): void {
    this.startExec(host, commonKeyPath, { ...options, owner: "sftp", label: "SFTP 文件管理", sftpTarget: { hostId: host.id, label: host.name }, command: "", timeoutMs: null });
  }

  startExec(host: Host, commonKeyPath: string | null, options: {
    id: string; owner: ToolSnapshot["owner"]; command: string; timeoutMs: number | null;
    onEvent?: (event: ToolEvent) => void;
    expectedConfigRevision?: string;
    expectedSecurityContext?: string;
    forward?: ForwardSpec; label?: string; sftpTarget?: { hostId: string; label: string };
  }): void {
    if (this.disposed) return;
    if (!isDesktop()) throw new Error(desktopRequiredMessage);
    const active = [...this.jobs.values()].filter(
      (job) => job.snapshot.owner === options.owner && job.snapshot.status !== "finished",
    );
    if ((options.owner === "check" || options.owner === "ai-diagnostic") && active.length >= 4)
      throw new Error("最多同时运行 4 项工具检查，请等待完成或取消已有作业。");
    for (const [id, job] of this.jobs) {
      if (this.jobs.size < 8) break;
      if (job.snapshot.status === "finished") this.jobs.delete(id);
    }
    const id = options.id;
    const job: Attempt = {
      snapshot: {
        id,
        owner: options.owner,
        label: options.label,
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
      onEvent: options.onEvent,
    };
    this.jobs.set(id, job);
    const channel = new Channel<ToolEvent>();
    channel.onmessage = (event) => this.receive(job, event);
    job.started = invoke("tool_start", {
      request: {
        jobId: id,
        host: { ...host },
        commonKeyPath,
        expectedConfigRevision: options.expectedConfigRevision,
        expectedSecurityContext: options.expectedSecurityContext,
        command: options.command,
        forward: options.forward ?? null,
        ...(options.owner === "sftp" ? { sftp: true, sftpTarget: options.sftpTarget } : {}),
        timeoutMs: options.timeoutMs,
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
        this.receive(job, {
            type: "finished",
            reason: "failed",
            exitCode: null,
            message: String(error),
        });
      });
    this.publish();
  }

  reportRecoveryFailure(id: string, message: string) {
    const job = this.jobs.get(id);
    if (job?.snapshot.owner === "recovery") this.update(job, { error: message });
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
  cancelAll(owner?: ToolSnapshot["owner"]): void {
    for (const [id, job] of this.jobs) {
      if (!owner || job.snapshot.owner === owner) this.cancel(id);
    }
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
      case "transport":
        this.update(job, { transportId: event.transportId, epoch: event.epoch, channelId: event.channelId, pid: event.pid, securityContext: event.securityContext, effectiveConfig: event.effectiveConfig });
        break;
      case "started":
        if (!job.closed && job.snapshot.owner !== "forward" && job.snapshot.owner !== "sftp") this.update(job, { status: "running" });
        break;
      case "ready":
        if (!job.closed && job.snapshot.owner === "forward") this.update(job, { status: "running", forwardReady: event });
        break;
      case "output": {
        if (job.snapshot.owner === "sftp" && event.stream === "stdout") {
          this.update(job, { error: "SFTP 协议数据进入了文本通道，连接已停止。" });
          this.ack(job, event.sequence);
          this.cancel(job.snapshot.id);
          break;
        }
        const text = job.decoders[event.stream].decode(
          new Uint8Array(event.data),
          { stream: true },
        );
        if (event.stream === "stdout" && job.snapshot.owner === "check") {
          const combined = job.stdoutTail + text;
          job.stdoutTail = combined.slice(-13);
          if (combined.includes("SUTERM_TOOL_OK"))
            this.update(job, { markerFound: true });
        }
        if (event.stream === "stderr" || job.snapshot.owner === "check" || job.snapshot.owner === "recovery") this.update(
          job,
          retainToolOutput(job.snapshot, {
            stream: event.stream,
            text,
            bytes: event.data.length,
          }),
        );
        this.consume(job, event);
        this.ack(job, event.sequence);
        break;
      }
      case "sftp":
        if (!job.closed && job.snapshot.owner === "sftp" && event.event.type === "ready") this.update(job, { status: "running" });
        this.consume(job, event);
        this.ack(job, event.sequence);
        break;
      case "prompt":
        if (!job.closed)
          this.update(job, {
            prompts: [
              ...job.snapshot.prompts,
              { id: event.id, text: event.text, order: ++this.promptOrder },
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
          if (job.snapshot.owner === "sftp" && stream === "stdout") continue;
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
    if (event.type !== "output" && event.type !== "sftp") this.consume(job, event);
  }
  private ack(job: Attempt, sequence: number): void {
    void invoke("tool_ack", { jobId: job.snapshot.id, sequence }).catch((error) => {
      this.update(job, { error: String(error) });
      this.cancel(job.snapshot.id);
    });
  }
  private consume(job: Attempt, event: ToolEvent): void {
    if (!job.closed || event.type === "finished") {
      try { job.onEvent?.(event); }
      catch (error) {
        this.update(job, { error: String(error) });
        this.cancel(job.snapshot.id);
      }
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
