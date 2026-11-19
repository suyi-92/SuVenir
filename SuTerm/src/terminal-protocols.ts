import iconv from "@vscode/iconv-lite-umd";

export const terminalEncodings = [
  "utf-8",
  "gb18030",
  "gbk",
  "big5",
  "shift-jis",
  "euc-jp",
  "euc-kr",
  "windows-1252",
] as const;
export type TerminalEncoding = (typeof terminalEncodings)[number];
export type TerminalProtocolOrigin = "protocol" | "transfer" | "tmux";
export interface TerminalCodecIssue {
  type: "invalid-input" | "unencodable" | "incomplete-sequence";
  encoding: TerminalEncoding;
  message: string;
}

const encodingNames: Record<TerminalEncoding, string> = {
  "utf-8": "utf8",
  gb18030: "gb18030",
  gbk: "gbk",
  big5: "big5",
  "shift-jis": "shiftjis",
  "euc-jp": "eucjp",
  "euc-kr": "euckr",
  "windows-1252": "win1252",
};

export function normalizeTerminalEncoding(value: unknown): TerminalEncoding {
  return terminalEncodings.includes(value as TerminalEncoding)
    ? (value as TerminalEncoding)
    : "utf-8";
}

/** The decoder belongs to the channel attempt, never to authentication. */
export class TerminalCodec {
  private decoder: TextDecoder;
  encoding: TerminalEncoding;
  private readonly onIssue: ((issue: TerminalCodecIssue) => void) | undefined;
  constructor(
    encoding: TerminalEncoding = "utf-8",
    onIssue?: (issue: TerminalCodecIssue) => void,
  ) {
    this.encoding = encoding;
    this.onIssue = onIssue;
    this.decoder = new TextDecoder(encoding, { ignoreBOM: true });
  }
  decode(bytes: Uint8Array): string {
    const text = this.decoder.decode(bytes, { stream: true });
    if (text.includes("\ufffd"))
      this.onIssue?.({
        type: "invalid-input",
        encoding: this.encoding,
        message: `远端 ${this.encoding} 字节包含非法序列，已显示替换字符。`,
      });
    return text;
  }
  encode(text: string): Uint8Array {
    const bytes = iconv.encode(text, encodingNames[this.encoding], {
      addBOM: false,
    });
    const roundtrip = iconv.decode(bytes, encodingNames[this.encoding], {
      stripBOM: false,
    });
    if (roundtrip !== text) {
      const issue: TerminalCodecIssue = {
        type: "unencodable",
        encoding: this.encoding,
        message: `输入包含 ${this.encoding} 无法无损表示的字符。请选择其他编码或修改输入。`,
      };
      this.onIssue?.(issue);
      throw new Error(issue.message);
    }
    return Uint8Array.from(bytes);
  }
  finish(): string {
    const tail = this.decoder.decode();
    if (tail)
      this.onIssue?.({
        type: "incomplete-sequence",
        encoding: this.encoding,
        message: `旧 ${this.encoding} 解码器的尾字节已结束，未完整字符显示为替换字符。`,
      });
    this.decoder = new TextDecoder(this.encoding, { ignoreBOM: true });
    return tail;
  }
  setEncoding(encoding: TerminalEncoding): string {
    if (encoding === this.encoding) return "";
    const tail = this.finish();
    this.encoding = encoding;
    this.decoder = new TextDecoder(encoding, { ignoreBOM: true });
    return tail;
  }
}

export interface TerminalBytePipelineOptions {
  encoding?: TerminalEncoding;
  onText: (text: string, replay: boolean) => void | Promise<void>;
  onRawBytes?: (bytes: Uint8Array, replay: boolean) => void;
  onIssue?: (issue: TerminalCodecIssue) => void;
  onError?: (message: string) => void;
  maxControlBytes?: number;
  /** Called with a complete Kitty APC, without ESC_G and ST. */
  onKitty?: (payload: Uint8Array, replay: boolean) => void | Promise<void>;
  /** Transfer recognition runs first and emits untouched ordinary octets. */
  transfer?: {
    feed: (bytes: Uint8Array) => void | Promise<void>;
    dispose: () => void;
  };
}

/** Handles arbitrary channel boundaries without decoding binary escape payloads. */
export class TerminalBytePipeline {
  readonly codec: TerminalCodec;
  private pending: number[] = [];
  private mode:
    | "text"
    | "escape"
    | "apc"
    | "dcs-prefix"
    | "passthrough"
    | "discard" = "text";
  private replay = false;
  private dropping = false;
  private discardEscape = false;
  private discardTmux = false;
  private discardEscapes = 0;
  private disposed = false;
  private displayQueue = Promise.resolve();
  private displayGeneration = 0;
  private readonly options: TerminalBytePipelineOptions;
  constructor(options: TerminalBytePipelineOptions) {
    this.options = options;
    this.codec = new TerminalCodec(options.encoding, options.onIssue);
  }
  async feed(bytes: Uint8Array, replay = false): Promise<void> {
    if (this.disposed) return;
    this.options.onRawBytes?.(bytes, replay);
    this.replay = replay;
    if (this.options.transfer && !replay)
      await this.options.transfer.feed(bytes);
    else this.feedDisplay(bytes, replay);
    await this.displayQueue;
  }
  /** Wire the transfer controller's ordinary-byte callback here. */
  feedDisplay(bytes: Uint8Array, replay = this.replay): Promise<void> {
    if (this.disposed) return Promise.resolve();
    this.replay = replay;
    let text: number[] = [];
    const flush = () => {
      if (text.length) {
        const value = this.codec.decode(Uint8Array.from(text));
        this.enqueueDisplay(() => this.options.onText(value, replay));
        text = [];
      }
    };
    for (const byte of bytes) {
      if (this.mode === "discard") {
        const ended =
          byte === 92 &&
          (this.discardTmux
            ? this.discardEscapes % 2 === 1
            : this.discardEscape);
        if (ended) {
          this.mode = "text";
          this.discardEscape = false;
          this.dropping = false;
          this.discardEscapes = 0;
          this.discardTmux = false;
        } else {
          this.discardEscape = byte === 27;
          this.discardEscapes = byte === 27 ? this.discardEscapes + 1 : 0;
        }
      } else if (this.mode === "text") {
        if (byte === 27) {
          this.pending = [27];
          this.mode = "escape";
        } else text.push(byte);
      } else if (this.mode === "escape") {
        this.pending.push(byte);
        if (byte === 95) this.mode = "apc";
        else if (byte === 80) this.mode = "dcs-prefix";
        else {
          text.push(...this.pending);
          this.pending = [];
          this.mode = "text";
        }
      } else if (this.mode === "dcs-prefix") {
        this.pending.push(byte);
        const prefix = "\x1bPtmux;";
        if (
          this.pending.some(
            (value, index) => value !== prefix.charCodeAt(index),
          )
        ) {
          text.push(...this.pending);
          this.pending = [];
          this.mode = "text";
        } else if (this.pending.length === prefix.length) {
          this.pending = [];
          this.mode = "passthrough";
        }
      } else if (this.mode === "passthrough") {
        this.pending.push(byte);
        const length = this.pending.length;
        // tmux doubles all enclosed ESC bytes. Only an unpaired ESC\ ends DCS.
        if (byte === 92 && length >= 2 && this.pending[length - 2] === 27) {
          let escapeCount = 0;
          for (
            let index = length - 2;
            index >= 0 && this.pending[index] === 27;
            index--
          )
            escapeCount++;
          if (escapeCount % 2 === 1) {
            const inner: number[] = [];
            for (let index = 0; index < length - 2; index++) {
              inner.push(this.pending[index]);
              if (this.pending[index] === 27 && this.pending[index + 1] === 27)
                index++;
            }
            this.pending = [];
            this.mode = "text";
            flush();
            this.feedDisplay(Uint8Array.from(inner), replay);
          }
        }
      } else {
        this.pending.push(byte);
        const length = this.pending.length;
        if (byte === 92 && length >= 2 && this.pending[length - 2] === 27) {
          if (!this.dropping) {
            if (this.pending[2] === 71 && this.options.onKitty) {
              flush();
              const payload = Uint8Array.from(this.pending.slice(3, -2));
              this.enqueueDisplay(() =>
                this.options.onKitty?.(payload, replay),
              );
            } else {
              for (const value of this.pending) text.push(value);
            }
          }
          this.pending = [];
          this.dropping = false;
          this.mode = "text";
        }
      }
      if (
        this.pending.length >
        Math.min(
          this.options.maxControlBytes ?? 16 * 1024 * 1024,
          16 * 1024 * 1024,
        )
      ) {
        // Abort this sequence without displaying attacker-controlled binary data.
        this.discardTmux = this.mode === "passthrough";
        this.discardEscapes = 0;
        for (
          let index = this.pending.length - 1;
          index >= 0 && this.pending[index] === 27;
          index--
        )
          this.discardEscapes++;
        this.pending = [];
        this.mode = "discard";
        this.dropping = true;
        this.discardEscape = byte === 27;
        this.options.onError?.("图形或 tmux 报文超过 16 MiB，已丢弃当前报文。");
      }
    }
    flush();
    return this.displayQueue;
  }
  private enqueueDisplay(work: () => void | Promise<void>): void {
    const generation = this.displayGeneration;
    this.displayQueue = this.displayQueue
      .then(async () => {
        if (!this.disposed && generation === this.displayGeneration)
          await work();
      })
      .catch((error) => this.options.onError?.(String(error)));
  }
  setEncoding(encoding: TerminalEncoding): void {
    const tail = this.codec.setEncoding(encoding);
    if (tail) this.enqueueDisplay(() => this.options.onText(tail, false));
  }
  replayPrefix(): string {
    if (this.mode === "discard")
      throw new Error("无法为已超过预算的未结束控制序列创建检查点。");
    const prefix = this.mode === "passthrough" ? "\x1bPtmux;" : "";
    return (
      prefix + new TextDecoder("utf-8").decode(Uint8Array.from(this.pending))
    );
  }
  reset(): void {
    this.displayGeneration++;
    this.pending = [];
    this.mode = "text";
    this.dropping = false;
    this.discardEscape = false;
    this.discardTmux = false;
    this.discardEscapes = 0;
    const tail = this.codec.finish();
    if (tail) this.enqueueDisplay(() => this.options.onText(tail, false));
  }
  dispose(): void {
    if (this.disposed) return;
    this.reset();
    this.disposed = true;
    this.options.transfer?.dispose();
  }
}
