import { Terminal, type IDisposable, type ITheme } from "@xterm/xterm";
import { SerializeAddon } from "@xterm/addon-serialize";
import { enableDefaultReverseWraparound } from "./terminal-adapter";
import { TerminalBytePipeline } from "./terminal-protocols";
import { installTerminalGraphics } from "./terminal-graphics";
import type { PlaybackSink } from "./terminal-recording-model";
import { TerminalVtPrefix } from "./terminal-protocols-vt-prefix";

/** One isolated VT display is shared by the player and recording rotation. */
export class RecordingDisplay implements PlaybackSink {
  readonly terminal: Terminal;
  private serialize = new SerializeAddon();
  private reverseWraparound: IDisposable;
  private graphics: ReturnType<typeof installTerminalGraphics>;
  private pipeline: TerminalBytePipeline;
  private onError: (message: string) => void;
  private prefix = new TerminalVtPrefix();
  constructor(host: HTMLElement, options: { cols: number; rows: number; theme?: ITheme; onError?: (message: string) => void }) {
    this.onError = options.onError ?? (() => {});
    this.terminal = new Terminal({ cols: options.cols, rows: options.rows, disableStdin: true, cursorBlink: false, scrollback: 50_000,
      fontFamily: '"Cascadia Mono", Consolas, monospace', fontSize: 13, theme: options.theme });
    this.reverseWraparound = enableDefaultReverseWraparound(this.terminal);
    this.terminal.loadAddon(this.serialize); this.terminal.open(host);
    this.graphics = installTerminalGraphics(this.terminal, { sendRaw: () => {}, onError: this.onError });
    this.graphics.setPlaybackTime(0);
    this.pipeline = this.createPipeline();
  }
  private createPipeline() {
    return new TerminalBytePipeline({ onText: text => { this.prefix.feed(text); return new Promise<void>(resolve => this.terminal.write(text, resolve)); },
      onKitty: payload => this.graphics.handle(payload, true), onError: this.onError });
  }
  async reset(cols: number, rows: number) {
    this.pipeline.dispose(); this.prefix.reset(); this.graphics.reset(); this.graphics.setPlaybackTime(0); this.terminal.reset(); this.terminal.resize(cols, rows); this.pipeline = this.createPipeline();
  }
  write(text: string) { return this.pipeline.feed(new TextEncoder().encode(text), true); }
  async resize(cols: number, rows: number) { this.terminal.resize(cols, rows); }
  checkpoint(): string { return "\x18\x1bc" + this.serialize.serialize({ scrollback: 0 }) + this.graphics.checkpoint() + this.prefix.prefix + this.pipeline.replayPrefix(); }
  setTheme(theme: ITheme) { this.terminal.options.theme = theme; }
  time(seconds: number) { this.graphics.setPlaybackTime(seconds); }
  dispose() { this.pipeline.dispose(); this.graphics.dispose(); this.reverseWraparound.dispose(); this.terminal.dispose(); }
}
