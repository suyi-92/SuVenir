export const monitorFrameBudget = 1024 * 1024;
export const monitorProcessLimit = 2048;
type FrameKind = "main" | "disk";
interface FrameHeader {
  kind: FrameKind;
  sequence: bigint;
  seconds: number;
  boot: string;
}
export interface ProcessCounter {
  pid: string;
  start: bigint;
  ticks: bigint;
  rss: number | null;
  name: string;
}
export interface InterfaceCounter {
  name: string;
  index: string;
  rx: bigint;
  tx: bigint;
}
export interface MainFrame extends FrameHeader {
  kind: "main";
  cpu: bigint[] | null;
  memory: { total: number; available: number | null } | null;
  interfaces: InterfaceCounter[];
  processes: ProcessCounter[];
  ticksPerSecond: number;
  scanned: number;
  unreadable: number;
  limited: boolean;
}
export interface Filesystem {
  type: string;
  total: number;
  used: number;
  available: number;
  percent: number;
  mount: string;
}
export interface DiskFrame extends FrameHeader {
  kind: "disk";
  status: "ok" | "error" | "unavailable";
  filesystems: Filesystem[];
}
export type MonitorFrame = MainFrame | DiskFrame;
export interface MonitorProcess {
  pid: string;
  start: bigint;
  name: string;
  cpu: number | null;
  rss: number | null;
  ageSeconds: number | null;
  cpuSeconds: number | null;
}
export interface MonitorInterface {
  name: string;
  rx: number | null;
  tx: number | null;
}
export interface MonitorSample {
  receivedAt: number;
  seconds: number;
  boot: string;
  cpu: number | null;
  memory: MainFrame["memory"];
  processes: MonitorProcess[];
  interfaces: MonitorInterface[];
  scanned: number;
  unreadable: number;
  limited: boolean;
  ticksAvailable: boolean;
}
export interface MonitorHistoryPoint {
  time: number;
  cpu: number | null;
  memory: number | null;
}

function integer(value: string): bigint {
  if (!/^\d{1,20}$/u.test(value)) throw new Error("计数格式无效");
  const result = BigInt(value);
  if (result > 18_446_744_073_709_551_615n) throw new Error("计数超出范围");
  return result;
}
function number(value: string): number {
  const result = Number(integer(value));
  if (!Number.isSafeInteger(result)) throw new Error("数值超出范围");
  return result;
}
function text(value: string): string {
  if (/%(?!25|09|0D|0A)/u.test(value)) throw new Error("文本编码无效");
  return value.replace(/%(25|09|0D|0A)/gu, (_, code: string) =>
    ({ "25": "%", "09": "\t", "0D": "\r", "0A": "\n" })[code]!);
}

function parseFrame(header: FrameHeader, lines: string[]): MonitorFrame {
  if (header.kind === "disk") {
    let status: DiskFrame["status"] | null = null;
    const filesystems: Filesystem[] = [];
    for (const line of lines) {
      const fields = line.split("\t");
      if (fields[0] === "STATUS" && fields.length === 2 && status === null &&
        ["ok", "error", "unavailable"].includes(fields[1])) {
        status = fields[1] as DiskFrame["status"];
      } else if (fields[0] === "FS" && fields.length === 7 && filesystems.length < 4096) {
        const percent = number(fields[5]);
        filesystems.push({ type: text(fields[1]), total: number(fields[2]) * 1024,
          used: number(fields[3]) * 1024, available: number(fields[4]) * 1024,
          percent, mount: text(fields[6]) });
      } else throw new Error("文件系统帧无效");
    }
    if (status === null) throw new Error("文件系统状态缺失");
    return { ...header, kind: "disk", status, filesystems };
  }
  let cpu: bigint[] | null = null;
  let memory: MainFrame["memory"] = null;
  let metadata: string[] | null = null;
  const interfaces: InterfaceCounter[] = [];
  const processes: ProcessCounter[] = [];
  const pids = new Set<string>();
  const names = new Set<string>();
  for (const line of lines) {
    const fields = line.split("\t");
    switch (fields[0]) {
      case "CPU":
        if (fields.length !== 9 || cpu) throw new Error("CPU 帧无效");
        cpu = fields.slice(1).map(integer);
        break;
      case "MEM": {
        if (fields.length !== 3 || memory) throw new Error("内存帧无效");
        if (fields[1]) {
          const total = number(fields[1]) * 1024;
          const available = fields[2] ? number(fields[2]) * 1024 : null;
          if (total <= 0 || available !== null && available > total) throw new Error("内存计数无效");
          memory = { total, available };
        }
        break;
      }
      case "NET": {
        if (fields.length !== 5 || interfaces.length >= 4096) throw new Error("网络帧无效");
        const name = text(fields[1]);
        if (!name || names.has(name)) throw new Error("网络接口重复");
        names.add(name);
        if (fields[2]) integer(fields[2]);
        interfaces.push({ name, index: fields[2], rx: integer(fields[3]), tx: integer(fields[4]) });
        break;
      }
      case "PROC": {
        if (fields.length !== 7 || processes.length >= monitorProcessLimit) throw new Error("进程帧无效");
        integer(fields[1]);
        if (pids.has(fields[1])) throw new Error("进程标识重复");
        pids.add(fields[1]);
        processes.push({ pid: fields[1], start: integer(fields[2]), ticks: integer(fields[3]) + integer(fields[4]),
          rss: fields[5] ? number(fields[5]) * 1024 : null, name: text(fields[6]) });
        break;
      }
      case "META":
        if (fields.length !== 5 || metadata) throw new Error("采样范围无效");
        metadata = fields;
        break;
      default:
        throw new Error("未知采样字段");
    }
  }
  if (!metadata) throw new Error("采样范围缺失");
  const ticksPerSecond = number(metadata[1]);
  const scanned = number(metadata[2]);
  const unreadable = number(metadata[3]);
  if (scanned > monitorProcessLimit || unreadable > scanned || !["0", "1"].includes(metadata[4]) ||
    processes.length + unreadable !== scanned) throw new Error("采样范围不一致");
  return { ...header, kind: "main", cpu, memory, interfaces, processes, ticksPerSecond,
    scanned, unreadable, limited: metadata[4] === "1" };
}

/** Transport packets are consumed independently of complete sample frames. */
export class MonitorFrameParser {
  private readonly decoder = new TextDecoder();
  private buffer = "";
  private header: FrameHeader | null = null;
  private lines: string[] = [];
  private bytes = 0;
  private readonly sequences = { main: 0n, disk: 0n };
  private readonly clocks = new Map<FrameKind, { seconds: number; boot: string }>();
  private readonly attempt: string;
  private readonly receive: (frame: MonitorFrame) => void;
  private readonly invalid: (message: string) => void;
  constructor(attempt: string, receive: (frame: MonitorFrame) => void, invalid: (message: string) => void) {
    this.attempt = attempt;
    this.receive = receive;
    this.invalid = invalid;
  }

  feed(data: Uint8Array): void {
    this.buffer += this.decoder.decode(data, { stream: true });
    let end = this.buffer.indexOf("\n");
    while (end >= 0) {
      const line = this.buffer.slice(0, end).replace(/\r$/u, "");
      this.buffer = this.buffer.slice(end + 1);
      this.line(line);
      end = this.buffer.indexOf("\n");
    }
    if (this.buffer.length > monitorFrameBudget) {
      this.buffer = "";
      this.reset();
      this.invalid("采样行超出大小上限");
    }
  }
  finish(): void {
    if (this.header || this.buffer) this.invalid("连接结束时存在未完成的采样帧");
    this.reset();
    this.buffer = "";
  }
  private reset(): void { this.header = null; this.lines = []; this.bytes = 0; }
  private line(line: string): void {
    const fields = line.split("\t");
    if (fields[0] === "BEGIN") {
      if (this.header) this.invalid("未完成采样帧已丢弃");
      this.reset();
      if (fields.length !== 7 || fields[1] !== "1" || fields[2] !== this.attempt ||
        !["main", "disk"].includes(fields[3]) || !/^\d+(\.\d+)?$/u.test(fields[5]) || !/^[a-zA-Z0-9-]{1,100}$/u.test(fields[6])) return;
      try {
        const kind = fields[3] as FrameKind;
        const sequence = integer(fields[4]);
        const seconds = Number(fields[5]);
        const previous = this.clocks.get(kind);
        if (sequence <= this.sequences[kind] || !Number.isFinite(seconds)) throw new Error("采样顺序无效");
        if (previous?.boot === fields[6] && seconds <= previous.seconds) throw new Error("采样时间未递增");
        this.header = { kind, sequence, seconds, boot: fields[6] };
      } catch (error) { this.invalid(String(error)); }
      return;
    }
    const header = this.header;
    if (!header) return;
    this.bytes += new TextEncoder().encode(line).length + 1;
    if (this.bytes > monitorFrameBudget) {
      this.reset(); this.invalid("采样帧超出大小上限"); return;
    }
    if (fields[0] === "END") {
      try {
        if (fields.length !== 4 || fields[1] !== this.attempt || fields[2] !== header.kind ||
          fields[3] !== String(header.sequence)) throw new Error("采样结束标志无效");
        const frame = parseFrame(header, this.lines);
        this.sequences[header.kind] = header.sequence;
        this.clocks.set(header.kind, { seconds: header.seconds, boot: header.boot });
        this.reset();
        this.receive(frame);
      } catch (error) { this.reset(); this.invalid(String(error)); }
    } else this.lines.push(line);
  }
}

function rate(current: bigint, previous: bigint, seconds: number): number | null {
  if (seconds <= 0 || current < previous) return null;
  const result = Number(current - previous) / seconds;
  return Number.isFinite(result) ? result : null;
}

export function calculateMonitorSample(frame: MainFrame, previous: MainFrame | null, receivedAt: number): MonitorSample {
  const baseline = previous && previous.boot === frame.boot && previous.seconds < frame.seconds ? previous : null;
  const elapsed = baseline ? frame.seconds - baseline.seconds : 0;
  let cpu: number | null = null;
  if (frame.cpu && baseline?.cpu && frame.cpu.every((value, index) => value >= baseline.cpu![index])) {
    const differences = frame.cpu.map((value, index) => value - baseline.cpu![index]);
    const total = differences.reduce((sum, value) => sum + value, 0n);
    if (total > 0n) cpu = Number(total - differences[3] - differences[4]) / Number(total) * 100;
  }
  const priorInterfaces = new Map(baseline?.interfaces.map(value => [value.name, value]));
  const interfaces = frame.interfaces.map(value => {
    const prior = priorInterfaces.get(value.name);
    const same = prior && prior.index === value.index;
    return { name: value.name, rx: same ? rate(value.rx, prior.rx, elapsed) : null,
      tx: same ? rate(value.tx, prior.tx, elapsed) : null };
  });
  const priorProcesses = new Map(baseline?.processes.map(value => [`${value.pid}:${value.start}`, value]));
  const processes = frame.processes.map(value => {
    const prior = priorProcesses.get(`${value.pid}:${value.start}`);
    const delta = prior && frame.ticksPerSecond > 0 && frame.ticksPerSecond === baseline?.ticksPerSecond
      ? rate(value.ticks, prior.ticks, elapsed) : null;
    const started = frame.ticksPerSecond > 0 ? Number(value.start) / frame.ticksPerSecond : null;
    return { pid: value.pid, start: value.start, name: value.name, rss: value.rss,
      cpu: delta === null ? null : delta / frame.ticksPerSecond * 100,
      ageSeconds: started !== null && started <= frame.seconds ? frame.seconds - started : null,
      cpuSeconds: frame.ticksPerSecond > 0 ? Number(value.ticks) / frame.ticksPerSecond : null };
  });
  return { receivedAt, seconds: frame.seconds, boot: frame.boot, cpu, memory: frame.memory, processes, interfaces,
    scanned: frame.scanned, unreadable: frame.unreadable, limited: frame.limited,
    ticksAvailable: frame.ticksPerSecond > 0 };
}

export function appendMonitorHistory(history: readonly MonitorHistoryPoint[], sample: MonitorSample): MonitorHistoryPoint[] {
  const memory = sample.memory?.available === null || !sample.memory ? null
    : (sample.memory.total - sample.memory.available) / sample.memory.total * 100;
  return [...history, { time: sample.receivedAt, cpu: sample.cpu, memory }]
    .filter(value => sample.receivedAt - value.time <= 300_000).slice(-60);
}
