import { invoke } from "@tauri-apps/api/core";
import * as TrzszModule from "trzsz";
import type { TrzszFilter as TrzszFilterType } from "trzsz";
import Zmodem, { type Detection, type Offer, type Session } from "zmodem.js";

export interface TerminalTransferEntry {
  id: string;
  pathId: number;
  path: string[];
  size: number;
  directory: boolean;
}
export interface TerminalTransferEvidence {
  name: string;
  status: string;
  bytes: number;
  residual: string | null;
}
export interface TerminalTransferEndResult {
  evidence: TerminalTransferEvidence[];
  recordError: string | null;
}
export interface TerminalTransferSnapshot {
  protocol: "trzsz" | "zmodem" | null;
  state:
    | "idle"
    | "choosing"
    | "transferring"
    | "completed"
    | "cancelled"
    | "failed"
    | "interrupted";
  direction: "upload" | "download" | null;
  fileName: string;
  bytes: number;
  size: number;
  completed: string[];
  message: string;
  evidence: TerminalTransferEvidence[];
}
interface FileReader {
  getPathId(): number;
  getRelPath(): string[];
  isDir(): boolean;
  getSize(): number;
  readFile(buffer: ArrayBuffer): Promise<Uint8Array>;
  closeFile(): void;
}
interface FileWriter {
  getFileName(): string;
  getLocalName(): string;
  isDir(): boolean;
  writeFile(bytes: Uint8Array): Promise<void>;
  closeFile(): void;
  deleteFile(): Promise<string>;
}
interface Progress {
  onNum(count: number): void;
  onName(name: string): void;
  onSize(size: number): void;
  onStep(bytes: number): void;
  onDone(): void;
}
interface TrzszEngine {
  sendFileName(file: FileReader, directory: boolean, progress: Progress | null): Promise<string>;
  recvBinary(type: string): Promise<Uint8Array>;
  sendBinary(type: string, data: Uint8Array): Promise<void>;
  recvFileMD5(digest: Uint8Array, progress: Progress | null): Promise<void>;
  sendFileMD5(digest: Uint8Array, progress: Progress | null): Promise<void>;
  buffer: {
    bufArray: Array<Uint8Array | string | ArrayBuffer | Blob | null>;
    bufHead: number;
    bufTail: number;
    nextBuf: Uint8Array | null;
    nextIdx: number;
    growBuffer(buffer: Uint8Array, index: number, minimum: number): Uint8Array;
    readBinary(length: number): Promise<Uint8Array>;
  };
  sendAction(confirmed: boolean, remoteWindows: boolean): Promise<void>;
  recvConfig(): Promise<{
    quiet?: boolean;
    overwrite?: boolean;
    directory?: boolean;
  }>;
  sendFiles(files: FileReader[], progress: Progress): Promise<string[]>;
  recvFiles(
    parameter: unknown,
    create: (
      parameter: unknown,
      name: string,
      directory: boolean,
      overwrite: boolean,
    ) => Promise<FileWriter>,
    progress: Progress,
  ): Promise<string[]>;
  clientExit(message: string): Promise<void>;
}
// trzsz 1.1.7 deliberately exposes TrzszFilter, while its filesystem callbacks
// select browser File System Access APIs. This pinned adapter replaces only the
// two filesystem entry methods and keeps the upstream binary protocol engine.
interface NativeTrzszAdapter {
  trzszTransfer: TrzszEngine;
  handleTrzszUploadFiles(
    version: string,
    directory: boolean,
    remoteWindows: boolean,
  ): Promise<void>;
  handleTrzszDownloadFiles(
    version: string,
    remoteWindows: boolean,
  ): Promise<void>;
}
interface NativeZmodemSentry {
  _cache: number[];
  _zsession?: Session | null;
  _parsed_session?: Session | null;
  _parse(bytes: number[]): Session | null;
}

export interface TerminalTransferFiles {
  begin(): Promise<void>;
  chooseUpload(directory: boolean): Promise<TerminalTransferEntry[]>;
  chooseDownload(): Promise<boolean>;
  read(
    entry: TerminalTransferEntry,
    offset: number,
    length: number,
  ): Promise<Uint8Array>;
  create(
    path: string[],
    directory: boolean,
    conflict: "fail" | "rename",
  ): Promise<TerminalTransferEntry>;
  write(
    entry: TerminalTransferEntry,
    offset: number,
    bytes: Uint8Array,
  ): Promise<void>;
  finish(entry: TerminalTransferEntry, size: number): Promise<void>;
  finishUpload(entry: TerminalTransferEntry, skipped?: boolean): Promise<void>;
  uploadStarted?(entry: TerminalTransferEntry): Promise<void>;
  end(
    reason: "completed" | "cancelled" | "failed" | "interrupted",
  ): Promise<TerminalTransferEvidence[] | TerminalTransferEndResult>;
}

/** Every method sends capability IDs. Remote names never become client paths. */
export class NativeTransferFiles implements TerminalTransferFiles {
  private id: string | null = null;
  private starting: Promise<void> | null = null;
  private ended = false;
  private readonly sessionId: string;
  private readonly attempt: number;
  private readonly runPicker: <T>(operation: () => Promise<T>) => Promise<T>;
  constructor(
    sessionId: string,
    attempt: number,
    runPicker: <T>(operation: () => Promise<T>) => Promise<T> = (operation) =>
      operation(),
  ) {
    this.sessionId = sessionId;
    this.attempt = attempt;
    this.runPicker = runPicker;
  }
  async begin(): Promise<void> {
    if (this.ended) throw new Error("文件作业已结束");
    if (!this.starting)
      this.starting = invoke<string>("terminal_transfer_begin", {
        sessionId: this.sessionId,
        attempt: this.attempt,
      }).then(async (id) => {
        if (this.ended) {
          await invoke("terminal_transfer_end", {
            jobId: id,
            reason: "interrupted",
          });
          throw new Error("文件作业已失效");
        }
        this.id = id;
      });
    await this.starting;
  }
  private job(): string {
    if (!this.id || this.ended) throw new Error("文件授权已失效");
    return this.id;
  }
  async chooseUpload(directory: boolean): Promise<TerminalTransferEntry[]> {
    await this.begin();
    return this.runPicker(() =>
      invoke("terminal_transfer_pick_upload", { jobId: this.job(), directory }),
    );
  }
  async chooseDownload(): Promise<boolean> {
    await this.begin();
    return this.runPicker(() =>
      invoke("terminal_transfer_pick_download", { jobId: this.job() }),
    );
  }
  async read(
    entry: TerminalTransferEntry,
    offset: number,
    length: number,
  ): Promise<Uint8Array> {
    return Uint8Array.from(
      await invoke<number[]>("terminal_transfer_read", {
        jobId: this.job(),
        fileId: entry.id,
        offset,
        length: Math.min(256 * 1024, length),
      }),
    );
  }
  async create(
    path: string[],
    directory: boolean,
    conflict: "fail" | "rename",
  ): Promise<TerminalTransferEntry> {
    return invoke("terminal_transfer_create", {
      jobId: this.job(),
      path,
      directory,
      conflict,
    });
  }
  async write(
    entry: TerminalTransferEntry,
    offset: number,
    bytes: Uint8Array,
  ): Promise<void> {
    for (let position = 0; position < bytes.length; position += 256 * 1024)
      await invoke("terminal_transfer_write", {
        jobId: this.job(),
        fileId: entry.id,
        offset: offset + position,
        bytes: Array.from(bytes.subarray(position, position + 256 * 1024)),
      });
  }
  async finish(entry: TerminalTransferEntry, size: number): Promise<void> {
    await invoke("terminal_transfer_finish", {
      jobId: this.job(),
      fileId: entry.id,
      expectedSize: size,
    });
  }
  async finishUpload(
    entry: TerminalTransferEntry,
    skipped = false,
  ): Promise<void> {
    await invoke("terminal_transfer_upload_finish", {
      jobId: this.job(),
      fileId: entry.id,
      skipped,
    });
  }
  async uploadStarted(entry: TerminalTransferEntry): Promise<void> {
    await invoke("terminal_transfer_upload_started", {
      jobId: this.job(),
      fileId: entry.id,
    });
  }
  async end(
    reason: "completed" | "cancelled" | "failed" | "interrupted",
  ): Promise<TerminalTransferEndResult> {
    this.ended = true;
    if (!this.id) return { evidence: [], recordError: null };
    const id = this.id;
    this.id = null;
    return invoke("terminal_transfer_end", { jobId: id, reason });
  }
}

export interface TerminalTransferOptions {
  sendRaw: (bytes: Uint8Array, origin: "transfer") => void | Promise<void>;
  onTerminalBytes: (bytes: Uint8Array) => void;
  onDisplayText?: (text: string) => void;
  createFiles: () => TerminalTransferFiles;
  onChange?: (snapshot: TerminalTransferSnapshot) => void;
  onError?: (message: string) => void;
  columns?: number;
}
const utf8 = new TextEncoder();
const TRZSZ_TRIGGER_PREFIX = utf8.encode("::TRZSZ:TRANSFER:");
const TrzszFilter =
  TrzszModule.TrzszFilter ??
  (Reflect.get(TrzszModule, "default")
    ?.TrzszFilter as typeof TrzszModule.TrzszFilter);
const idle: TerminalTransferSnapshot = {
  protocol: null,
  state: "idle",
  direction: null,
  fileName: "",
  bytes: 0,
  size: 0,
  completed: [],
  message: "",
  evidence: [],
};

export class TerminalTransferController {
  private readonly filter: TrzszFilterType;
  private readonly adapter: NativeTrzszAdapter;
  private readonly sentry: InstanceType<typeof Zmodem.Sentry>;
  private snapshot: TerminalTransferSnapshot = { ...idle };
  private files: TerminalTransferFiles | null = null;
  private zsession: Session | null = null;
  private disposed = false;
  private outgoing = Promise.resolve();
  private writing = Promise.resolve();
  private writeBudget = 0;
  private pending: number[] = [];
  private pendingDisplayed = 0;
  private pendingTimer: ReturnType<typeof setTimeout> | undefined;
  private triggerOutput: Uint8Array | null = null;
  private detecting = false;
  private detectionBytes: Uint8Array[] = [];
  private detectionSize = 0;
  private detection: Detection | null = null;
  private watchers = new Set<() => void>();
  private receiving = Promise.resolve();
  private zmodemFinishTimer: ReturnType<typeof setTimeout> | undefined;
  private zmodemOmittedOO = false;
  private conflict: "fail" | "rename" = "rename";
  private readonly options: TerminalTransferOptions;

  constructor(options: TerminalTransferOptions) {
    this.options = options;
    this.sentry = new Zmodem.Sentry({
      to_terminal: (bytes) =>
        this.options.onTerminalBytes(
          bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes),
        ),
      sender: (bytes) => {
        const zrinit =
          bytes.length >= 6 &&
          bytes[0] === 42 &&
          bytes[1] === 42 &&
          bytes[2] === 24 &&
          bytes[3] === 66 &&
          bytes[4] === 48 &&
          bytes[5] === 49;
        const publication =
          this.zsession?.type === "receive" && zrinit
            ? this.receiving
            : undefined;
        this.send(Uint8Array.from(bytes), publication);
      },
      on_detect: (detection) => {
        this.detection = detection;
        void this.zmodem(detection);
      },
      on_retract: () => {
        this.detection = null;
      },
    });
    // zmodem.js 0.1.10 keeps the oldest 21 bytes after an incomplete initial
    // header. Its parser needs the stream tail when SSH splits that header.
    // consume still displays its original input, and active sessions bypass
    // this pinned internal parser.
    const sentry = this.sentry as unknown as NativeZmodemSentry;
    const parse = sentry._parse.bind(sentry);
    sentry._parse = (bytes) => {
      if (bytes.length >= 21) {
        sentry._cache.length = 0;
        return parse(bytes.slice(-21));
      }
      sentry._cache.splice(0, Math.max(0, sentry._cache.length + bytes.length - 21));
      return parse(bytes);
    };
    this.filter = new TrzszFilter({
      writeToTerminal: (output) => {
        if (output === this.triggerOutput) {
          this.triggerOutput = null;
          return;
        }
        if (typeof output === "string") {
          if (this.options.onDisplayText) this.options.onDisplayText(output);
          else this.options.onTerminalBytes(utf8.encode(output));
        } else if (output instanceof Uint8Array) this.consumeOrdinary(output);
        else if (output instanceof ArrayBuffer)
          this.consumeOrdinary(new Uint8Array(output));
        else
          void output
            .arrayBuffer()
            .then((bytes) => this.consumeOrdinary(new Uint8Array(bytes)));
      },
      sendToServer: (input) =>
        this.send(typeof input === "string" ? utf8.encode(input) : input),
      chooseSendFiles: async () => undefined,
      chooseSaveDirectory: async () => undefined,
      terminalColumns: options.columns ?? 80,
      maxDataChunkSize: 128 * 1024,
    });
    this.adapter = this.filter as unknown as NativeTrzszAdapter;
    this.adapter.handleTrzszUploadFiles = (
      _version,
      directory,
      remoteWindows,
    ) => this.trzszUpload(directory, remoteWindows);
    this.adapter.handleTrzszDownloadFiles = (_version, remoteWindows) =>
      this.trzszDownload(remoteWindows);
  }
  getSnapshot = (): TerminalTransferSnapshot => this.snapshot;
  subscribe = (watcher: () => void): (() => void) => {
    this.watchers.add(watcher);
    return () => this.watchers.delete(watcher);
  };
  isTransferring(): boolean {
    return (
      this.snapshot.state === "choosing" ||
      this.snapshot.state === "transferring" ||
      this.filter.isTransferringFiles() ||
      !!this.zsession
    );
  }
  resize(columns: number): void {
    this.filter.setTerminalColumns(columns);
  }
  getConflictPolicy(): "fail" | "rename" {
    return this.conflict;
  }
  setConflictPolicy(policy: "fail" | "rename"): void {
    if (this.isTransferring()) return;
    this.conflict = policy;
    this.changed({});
  }

  private consumeOrdinary(bytes: Uint8Array): void {
    if (!bytes.length) return;
    const sentry = this.sentry as unknown as NativeZmodemSentry;
    if (
      !this.zsession &&
      !sentry._zsession &&
      !sentry._parsed_session &&
      bytes.length >= 21 &&
      bytes.subarray(bytes.length - 21).indexOf(24) === -1
    ) {
      sentry._cache.length = 0;
      for (let i = bytes.length - 21; i < bytes.length; i++) {
        sentry._cache.push(bytes[i]);
      }
      this.options.onTerminalBytes(bytes);
      return;
    }
    this.sentry.consume(bytes);
  }

  feed(bytes: Uint8Array): Promise<void> {
    if (this.disposed || !bytes.length) return this.disposed ? Promise.resolve() : this.writing;
    if (this.detecting) {
      this.detectionSize += bytes.length;
      if (this.detectionSize > 4 * 1024 * 1024) {
        this.detecting = false;
        this.detectionBytes = [];
        this.detectionSize = 0;
        this.options.onError?.(
          "trzsz探测期间输出超过4MiB预算，已终止协议探测。",
        );
        this.filter.stopTransferringFiles();
        return Promise.resolve();
      }
      this.detectionBytes.push(bytes.slice());
      return Promise.resolve();
    }
    if (this.filter.isTransferringFiles()) {
      this.filter.processServerOutput(bytes);
      return this.drainCredit();
    }
    if (this.zsession) {
      if (
        this.zsession.type === "receive" &&
        (this.zsession as unknown as { _got_ZFIN?: boolean })._got_ZFIN &&
        bytes[0] !== 79
      ) {
        this.zmodemOmittedOO = true;
        this.sentry.consume(Uint8Array.of(79, 79));
      }
      this.sentry.consume(bytes);
      this.finishZmodemIfNeeded();
      return this.writing;
    }
    // Upstream detection is chunk-local and asynchronous. Hold only possible
    // trigger prefixes, then feed the complete trigger and queue later bytes
    // until its native picker/protocol engine is ready.
    const prefix = TRZSZ_TRIGGER_PREFIX;
    const ordinary: number[] = [];
    const flush = () => {
      if (ordinary.length) {
        this.consumeOrdinary(Uint8Array.from(ordinary.splice(0)));
      }
    };
    let index = 0;
    while (index < bytes.length) {
      if (this.pending.length === 0) {
        const sliceStart = index;
        let scanFrom = index;
        let matchPos = -1;
        while (scanFrom < bytes.length) {
          const colon = bytes.indexOf(58, scanFrom);
          if (colon === -1) break;
          const checkLen = Math.min(bytes.length - colon, prefix.length);
          let matches = true;
          for (let i = 1; i < checkLen; i++) {
            if (bytes[colon + i] !== prefix[i]) {
              matches = false;
              break;
            }
          }
          if (matches) {
            matchPos = colon;
            break;
          }
          scanFrom = colon + 1;
        }
        if (matchPos === -1) {
          flush();
          this.consumeOrdinary(
            sliceStart === 0 ? bytes : bytes.subarray(sliceStart),
          );
          return this.writing;
        }
        if (matchPos > sliceStart) {
          flush();
          this.consumeOrdinary(bytes.subarray(sliceStart, matchPos));
        }
        index = matchPos;
      }

      const byte = bytes[index];
      this.pending.push(byte);
      const isPrefix =
        this.pending.length <= prefix.length &&
        this.pending.every((value, pos) => value === prefix[pos]);
      if (isPrefix) {
        index++;
        continue;
      }
      if (
        this.pending.length >= prefix.length &&
        prefix.every((value, pos) => this.pending[pos] === value)
      ) {
        if (byte === 10 || this.pending.length >= 256) {
          const trigger = Uint8Array.from(this.pending);
          const unshown = this.pending.slice(this.pendingDisplayed);
          this.pending = [];
          this.pendingDisplayed = 0;
          if (this.pendingTimer) clearTimeout(this.pendingTimer);
          this.pendingTimer = undefined;
          flush();
          this.detecting = true;
          if (unshown.length) this.consumeOrdinary(Uint8Array.from(unshown));
          this.triggerOutput = trigger;
          this.filter.processServerOutput(trigger);
          if (index + 1 < bytes.length) this.feed(bytes.subarray(index + 1));
          // Invalid lookalike triggers must also release held ordinary data.
          setTimeout(() => this.releaseDetection(), 20);
          return this.writing;
        }
        index++;
        continue;
      }
      const shift = () => {
        const dropped = this.pending.shift()!;
        if (this.pendingDisplayed > 0) this.pendingDisplayed--;
        else ordinary.push(dropped);
      };
      shift();
      while (
        this.pending.length &&
        !this.pending.every((value, pos) => value === prefix[pos])
      )
        shift();
      if (this.pending.length === 0) flush();
      index++;
    }
    flush();
    if (this.pending.length && !this.pendingTimer)
      this.pendingTimer = setTimeout(() => {
        this.pendingTimer = undefined;
        if (this.disposed) return;
        const unshown = this.pending.slice(this.pendingDisplayed);
        this.pendingDisplayed = this.pending.length;
        if (unshown.length) this.consumeOrdinary(Uint8Array.from(unshown));
      }, 20);
    return this.writing;
  }

  async cancel(): Promise<void> {
    if (!this.isTransferring()) return;
    this.filter.stopTransferringFiles();
    const session = this.zsession;
    this.zsession = null;
    if (this.zmodemFinishTimer) clearTimeout(this.zmodemFinishTimer);
    try {
      session?.abort();
    } catch {
      /* Session may have ended concurrently. */
    }
    try {
      this.detection?.deny();
    } catch {
      /* A detection can retract during cancellation. */
    }
    this.detection = null;
    this.zsession = null;
    await this.end("cancelled", "传输已取消，已接收残片保留在记录中。");
  }
  dispose(): void {
    if (this.disposed) return;
    if (this.pendingTimer) clearTimeout(this.pendingTimer);
    const unshown = this.pending.slice(this.pendingDisplayed);
    if (unshown.length) this.sentry.consume(unshown);
    this.disposed = true;
    (this.sentry as unknown as NativeZmodemSentry)._cache.length = 0;
    this.pending = [];
    this.detectionBytes = [];
    this.detectionSize = 0;
    this.filter.stopTransferringFiles();
    const session = this.zsession;
    this.zsession = null;
    if (this.zmodemFinishTimer) clearTimeout(this.zmodemFinishTimer);
    try {
      session?.abort();
    } catch {
      /* Disconnection already closed the stream. */
    }
    this.zsession = null;
    void this.end(
      "interrupted",
      "连接已结束，当前文件结果待核实，已完成文件与残片已记录。",
    );
  }
  private changed(update: Partial<TerminalTransferSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...update };
    this.options.onChange?.(this.snapshot);
    for (const watcher of this.watchers) watcher();
  }
  private releaseDetection(): void {
    if (!this.detecting || this.disposed) return;
    this.detecting = false;
    const chunks = this.detectionBytes;
    this.detectionBytes = [];
    this.detectionSize = 0;
    for (const chunk of chunks)
      void this.feed(chunk).catch((error) => {
        this.options.onError?.(String(error));
      });
  }
  private boundTrzszEngine(): void {
    const buffer = this.adapter.trzszTransfer.buffer;
    const grow = buffer.growBuffer.bind(buffer);
    buffer.growBuffer = (destination, index, minimum) => {
      if (Math.max(destination.length * 2, index + minimum) > 4 * 1024 * 1024)
        throw new Error("trzsz协议行超过4MiB预算");
      return grow(destination, index, minimum);
    };
    const read = buffer.readBinary.bind(buffer);
    buffer.readBinary = (length) => {
      if (
        !Number.isSafeInteger(length) ||
        length < 0 ||
        length > 4 * 1024 * 1024
      )
        return Promise.reject(new Error("trzsz二进制块超过4MiB预算"));
      return read(length);
    };
  }
  private async drainCredit(): Promise<void> {
    const started = Date.now();
    while (!this.disposed && this.filter.isTransferringFiles()) {
      const buffer = this.adapter.trzszTransfer.buffer;
      let buffered = Math.max(
        0,
        (buffer.nextBuf?.length ?? 0) - buffer.nextIdx,
      );
      for (let index = buffer.bufHead; index < buffer.bufTail; index++) {
        const value = buffer.bufArray[index];
        buffered +=
          typeof value === "string"
            ? value.length
            : value instanceof Blob
              ? value.size
              : (value?.byteLength ?? 0);
      }
      if (buffered <= 256 * 1024) return;
      if (buffered > 4 * 1024 * 1024 || Date.now() - started > 30000) {
        this.filter.stopTransferringFiles();
        throw new Error("trzsz接收缓冲超限或本地写入超过30秒");
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }
  private send(bytes: Uint8Array, publication?: Promise<void>): void {
    const files = this.files;
    this.outgoing = this.outgoing
      .then(async () => {
        if (publication) await publication;
        if (files && this.files !== files) return;
        if (!this.disposed) await this.options.sendRaw(bytes, "transfer");
      })
      .catch((error) => {
        this.options.onError?.(String(error));
        void this.end("failed", String(error), files ?? undefined);
      });
  }
  private async start(
    protocol: "trzsz" | "zmodem",
    direction: "upload" | "download",
  ): Promise<TerminalTransferFiles> {
    if (this.disposed) throw new Error("原文件通道已经结束");
    if (this.files) throw new Error("当前终端已有文件作业");
    this.files = this.options.createFiles();
    this.changed({ ...idle, protocol, direction, state: "choosing" });
    await this.files.begin();
    if (this.disposed) throw new Error("连接已失效");
    return this.files;
  }
  private async end(
    state: "completed" | "cancelled" | "failed" | "interrupted",
    message: string,
    expectedFiles?: TerminalTransferFiles,
  ): Promise<void> {
    if (expectedFiles && this.files !== expectedFiles) return;
    const files = this.files;
    this.files = null;
    if (!files) return;
    let evidence: TerminalTransferEvidence[] = [];
    try {
      const result = await files.end(state);
      evidence = Array.isArray(result) ? result : result.evidence;
      if (!Array.isArray(result) && result.recordError)
        message += ` 本地证据持久化失败，以下为本次内存结果，请核实残片。${result.recordError}`;
    } catch (error) {
      message += ` 本地记录失败，${String(error)}`;
    }
    this.changed({ state, message, evidence });
  }
  private progress: Progress = {
    onNum: (count) => {
      if (!Number.isInteger(count) || count < 0 || count > 10000)
        throw new Error("协议文件数超过10000项预算");
    },
    onName: (fileName) =>
      this.changed({ fileName, bytes: 0, size: 0, state: "transferring" }),
    onSize: (size) => {
      if (!Number.isSafeInteger(size) || size < 0 || size > 16 * 1024 ** 3)
        throw new Error("协议文件大小超过16GiB预算");
      this.changed({ size });
    },
    onStep: (bytes) => this.changed({ bytes }),
    onDone: () => undefined,
  };
  private reader(
    entry: TerminalTransferEntry,
    files: TerminalTransferFiles,
  ): FileReader {
    let offset = 0;
    return {
      getPathId: () => entry.pathId,
      getRelPath: () => entry.path,
      isDir: () => entry.directory,
      getSize: () => entry.size,
      closeFile: () => undefined,
      readFile: async (buffer) => {
        const bytes = await files.read(entry, offset, buffer.byteLength);
        offset += bytes.length;
        return bytes;
      },
    };
  }
  private async trzszUpload(
    directory: boolean,
    remoteWindows: boolean,
  ): Promise<void> {
    const engine = this.adapter.trzszTransfer;
    this.boundTrzszEngine();
    this.releaseDetection();
    try {
      const files = await this.start("trzsz", "upload");
      const entries = await files.chooseUpload(directory);
      if (!entries.length) {
        await engine.sendAction(false, remoteWindows);
        await this.end("cancelled", "已取消文件选择。");
        return;
      }
      await engine.sendAction(true, remoteWindows);
      await engine.recvConfig();
      let completedIndex = 0;
      let offeredIndex = 0;
      const offer = engine.sendFileName.bind(engine);
      engine.sendFileName = async (file, directory, progress) => {
        await files.uploadStarted?.(entries[offeredIndex++]);
        return offer(file, directory, progress);
      };
      const regular = entries.filter((entry) => !entry.directory);
      const confirm = engine.sendFileMD5.bind(engine);
      engine.sendFileMD5 = async (digest, progress) => {
        await confirm(digest, progress);
        const entry = regular[completedIndex++];
        await files.finishUpload(entry);
        this.changed({
          completed: [...this.snapshot.completed, entry.path.join("/")],
        });
      };
      const names = await engine.sendFiles(
        entries.map((entry) => this.reader(entry, files)),
        this.progress,
      );
      for (const entry of entries.filter((entry) => entry.directory))
        await files.finishUpload(entry);
      await engine.clientExit(`SuTerm 已发送 ${names.length} 项`);
      await this.outgoing;
      await this.end("completed", "上传批次已完成。");
    } catch (error) {
      await this.end(this.disposed ? "interrupted" : "failed", String(error));
      throw error;
    }
  }
  private async trzszDownload(remoteWindows: boolean): Promise<void> {
    const engine = this.adapter.trzszTransfer;
    this.boundTrzszEngine();
    this.releaseDetection();
    let pending: { entry: TerminalTransferEntry; size: () => number } | null =
      null;
    const roots = new Map<number, string>();
    try {
      const files = await this.start("trzsz", "download");
      if (!(await files.chooseDownload())) {
        await engine.sendAction(false, remoteWindows);
        await this.end("cancelled", "已取消目标目录选择。");
        return;
      }
      await engine.sendAction(true, remoteWindows);
      await engine.recvConfig();
      engine.recvFileMD5 = async (digest, progress) => {
        const expected = await engine.recvBinary("MD5");
        if (
          expected.length !== digest.length ||
          !digest.every((byte, index) => byte === expected[index])
        )
          throw new Error("trzsz文件MD5校验失败");
        if (!pending) throw new Error("下载文件确认缺少本地句柄");
        await files.finish(pending.entry, pending.size());
        this.changed({
          completed: [...this.snapshot.completed, pending.entry.path.join("/")],
        });
        pending = null;
        await engine.sendBinary("SUCC", digest);
        progress?.onDone();
      };
      const names = await engine.recvFiles(
        {},
        async (_parameter, name, directory, _overwrite) => {
          let path = [name];
          let isDirectory = false;
          let rootEntry: TerminalTransferEntry | undefined;
          if (directory) {
            const data: unknown = JSON.parse(name);
            if (!data || typeof data !== "object")
              throw new Error("trzsz目录元数据无效");
            const info = data as {
              path_name?: unknown;
              path_id?: unknown;
              is_dir?: unknown;
            };
            if (
              !Array.isArray(info.path_name) ||
              !info.path_name.length ||
              !info.path_name.every((part) => typeof part === "string") ||
              !Number.isSafeInteger(info.path_id)
            )
              throw new Error("trzsz目录路径无效");
            path = info.path_name;
            isDirectory = info.is_dir === true;
            const pathId = info.path_id as number;
            if (!roots.has(pathId) && (isDirectory || path.length > 1)) {
              rootEntry = await files.create([path[0]], true, this.conflict);
              roots.set(pathId, rootEntry.path[0]);
            }
            if (roots.has(pathId))
              path = [roots.get(pathId)!, ...path.slice(1)];
          }
          const entry =
            rootEntry && path.length === 1 && isDirectory
              ? rootEntry
              : await files.create(
                  path,
                  isDirectory,
                  isDirectory ? "fail" : this.conflict,
                );
          let offset = 0;
          if (!isDirectory) pending = { entry, size: () => offset };
          return {
            getFileName: () => path.at(-1)!,
            getLocalName: () => entry.path[0],
            isDir: () => isDirectory,
            closeFile: () => undefined,
            deleteFile: async () => entry.path.join("/"),
            writeFile: async (bytes) => {
              await files.write(entry, offset, bytes);
              offset += bytes.length;
            },
          };
        },
        this.progress,
      );
      // recvFiles has checked every MD5 before publication. closeFile upstream
      // is synchronous, so publication must be explicitly awaited here.
      await engine.clientExit(`SuTerm 已接收 ${names.length} 项`);
      await this.outgoing;
      await this.end("completed", "下载批次已完成。");
    } catch (error) {
      await this.end(this.disposed ? "interrupted" : "failed", String(error));
      throw error;
    }
  }
  private async zmodem(detection: Detection): Promise<void> {
    let ownedFiles: TerminalTransferFiles | undefined;
    try {
      if (this.disposed || this.files) {
        detection.deny();
        return;
      }
      const session = detection.confirm();
      this.detection = null;
      this.zsession = session;
      const files = await this.start(
        "zmodem",
        session.type === "send" ? "upload" : "download",
      );
      ownedFiles = files;
      this.receiving = Promise.resolve();
      this.zmodemOmittedOO = false;
      if (session.type === "send") {
        const entries = await files.chooseUpload(false);
        if (!entries.length) {
          session.abort();
          this.zsession = null;
          await this.end("cancelled", "已取消文件选择。");
          return;
        }
        for (const entry of entries) {
          await files.uploadStarted?.(entry);
          const transfer = await session.send_offer({
            name: entry.path.at(-1)!,
            size: entry.size,
          });
          if (!transfer) {
            await files.finishUpload(entry, true);
            continue;
          }
          this.changed({
            state: "transferring",
            fileName: entry.path.at(-1)!,
            size: entry.size,
            bytes: 0,
          });
          let offset = 0;
          while (offset < entry.size) {
            const bytes = await files.read(entry, offset, 64 * 1024);
            if (!bytes.length) throw new Error("上传文件意外结束");
            transfer.send(bytes);
            offset += bytes.length;
            this.changed({ bytes: offset });
            await this.outgoing;
          }
          await transfer.end();
          await files.finishUpload(entry);
          this.changed({
            completed: [...this.snapshot.completed, entry.path.at(-1)!],
          });
        }
        await session.close();
        this.zsession = null;
        await this.end("completed", "ZMODEM 上传批次已完成。");
      } else {
        if (!(await files.chooseDownload())) {
          session.abort();
          this.zsession = null;
          await this.end("cancelled", "已取消目标目录选择。");
          return;
        }
        session.on("offer", (offer) => {
          this.receiving = this.receiving.then(() =>
            this.receiveOffer(offer, files),
          );
          void this.receiving.catch((error) => {
            if (this.files !== files) return;
            this.zsession = null;
            try {
              session.abort();
            } catch {}
            this.zsession = null;
            void this.end("failed", String(error), files);
          });
        });
        session.on("session_end", () => {
          if (this.zsession !== session || this.files !== files) return;
          if (this.zmodemFinishTimer) clearTimeout(this.zmodemFinishTimer);
          this.zsession = null;
          void Promise.all([this.receiving, this.outgoing]).then(
            () =>
              this.end(
                "completed",
                this.zmodemOmittedOO
                  ? "ZMODEM 下载批次已完成，对端省略了可选 OO 终止标记。"
                  : "ZMODEM 下载批次已完成。",
                files,
              ),
            () => undefined,
          );
        });
        session.start();
      }
    } catch (error) {
      if (ownedFiles && this.files !== ownedFiles) return;
      this.options.onError?.(String(error));
      try {
        this.zsession?.abort();
      } catch {}
      this.zsession = null;
      await this.end(
        this.disposed ? "interrupted" : "failed",
        String(error),
        ownedFiles,
      );
    }
  }
  private finishZmodemIfNeeded(): void {
    const session = this.zsession;
    const files = this.files;
    if (
      !session ||
      session.type !== "receive" ||
      !files ||
      this.zmodemFinishTimer ||
      !(session as unknown as { _got_ZFIN?: boolean })._got_ZFIN
    )
      return;
    // zmodem.js 0.1.10 waits indefinitely for OO after the verified ZFIN
    // exchange. lrzsz peers can finish without it. File CRC/length checks and
    // durable local publication remain mandatory before closing the batch.
    this.zmodemFinishTimer = setTimeout(() => {
      this.zmodemFinishTimer = undefined;
      void Promise.all([this.receiving, this.outgoing])
        .then(() => {
          if (
            this.disposed ||
            this.zsession !== session ||
            this.files !== files
          )
            return;
          this.zmodemOmittedOO = true;
          this.sentry.consume(Uint8Array.of(79, 79));
        })
        .catch((error) => {
          void this.end("failed", String(error), files);
        });
    }, 150);
  }
  private async receiveOffer(
    offer: Offer,
    files: TerminalTransferFiles,
  ): Promise<void> {
    const details = offer.get_details();
    if (
      !Number.isSafeInteger(details.size) ||
      details.size < 0 ||
      details.size > 16 * 1024 ** 3 ||
      this.snapshot.completed.length >= 10000
    ) {
      offer.skip();
      throw new Error("ZMODEM文件预算超限");
    }
    const entry = await files.create([details.name], false, this.conflict);
    let received = 0;
    this.changed({
      state: "transferring",
      fileName: details.name,
      size: details.size,
      bytes: 0,
    });
    await offer.accept({
      on_input: (octets) => {
        const bytes = Uint8Array.from(octets);
        const offset = received;
        received += bytes.length;
        this.writeBudget += bytes.length;
        if (received > details.size || this.writeBudget > 4 * 1024 * 1024)
          throw new Error("ZMODEM输出超过文件大小或4MiB写入背压预算");
        this.writing = this.writing
          .then(() => files.write(entry, offset, bytes))
          .finally(() => {
            this.writeBudget -= bytes.length;
          });
        this.changed({ bytes: received });
      },
    });
    await this.writing;
    await files.finish(entry, details.size);
    this.changed({ completed: [...this.snapshot.completed, details.name] });
  }
}
