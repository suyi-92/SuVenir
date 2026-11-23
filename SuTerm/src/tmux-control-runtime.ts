import {
  Terminal,
  type IDisposable,
  type ITerminalOptions,
} from "@xterm/xterm";
import { SearchAddon } from "@xterm/addon-search";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  TerminalInputAdapter,
  type TerminalInputOrigin,
} from "./terminal-adapter";
import {
  normalizeTerminalPaste,
  resolveTerminalShortcut,
  type TerminalAction,
} from "./terminal-actions";
import {
  TerminalBytePipeline,
  type TerminalEncoding,
} from "./terminal-protocols";
import {
  installTerminalGraphics,
  type TerminalGraphics,
} from "./terminal-graphics";
import {
  TerminalTransferController,
  type TerminalTransferFiles,
} from "./terminal-transfer";
import {
  TmuxControlClient,
  type TmuxControlSnapshot,
  type TmuxPane,
} from "./tmux-control";
import { TmuxControlView } from "./tmux-control-view";
import { installTerminalLinks } from "./terminal-links";
import "./tmux-control.css";

export interface TmuxManagedSnapshot extends TmuxControlSnapshot {
  activePaneId: string | null;
  message: string;
}
export interface TmuxManagedOptions {
  sessionId: string;
  attempt: number;
  sendRaw: (bytes: Uint8Array, origin: "tmux") => void | Promise<void>;
  createFiles: (paneId: string) => TerminalTransferFiles;
  terminalOptions?: ITerminalOptions;
  encoding?: TerminalEncoding;
  onChange?: (snapshot: TmuxManagedSnapshot) => void;
  onError?: (message: string) => void;
  onInput?: (
    data: string | Uint8Array,
    origin: TerminalInputOrigin,
    paneId: string,
  ) => void;
  onAction?: (action: TerminalAction) => void;
  onPaste?: (text: string, paneId: string) => void;
  onPaneText?: (paneId: string, text: string, replay: boolean) => void;
  onPaneReset?: (paneId: string) => void;
  onPaneRaw?: (paneId: string, bytes: Uint8Array, replay: boolean) => void;
  onPaneKitty?: (paneId: string, bytes: Uint8Array, replay: boolean) => void;
  configurePane?: (
    paneId: string,
    terminal: Terminal,
    isReplaying: () => boolean,
  ) => void | IDisposable;
}
interface Surface {
  terminal: Terminal;
  input: TerminalInputAdapter;
  search: SearchAddon;
  pipeline: TerminalBytePipeline;
  graphics: TerminalGraphics;
  transfer: TerminalTransferController;
  element: HTMLDivElement;
  events: IDisposable[];
  writing: Promise<void>;
  inputQueue: Promise<void>;
  inputBytes: number;
  replaying: boolean;
  disposed: boolean;
  metadata: TmuxPane;
}
let managedCells = 0;
const globalManagedCells = 4 * 1024 * 1024;

/** A control channel renders real pane terminals, while local splits keep their
 * own SSH consumers. Every surface retains its own codec and protocol state. */
export class TmuxManagedTerminal {
  readonly element = document.createElement("div");
  readonly client: TmuxControlClient;
  private readonly body = document.createElement("div");
  private readonly header = document.createElement("div");
  private readonly root: Root;
  private readonly surfaces = new Map<string, Surface>();
  private readonly options: TmuxManagedOptions;
  private snapshot: TmuxManagedSnapshot = {
    sessionId: null,
    sessionName: "",
    windows: [],
    panes: [],
    connected: true,
    generation: 0,
    activePaneId: null,
    message: "正在读取远端 tmux 布局。",
  };
  private watchers = new Set<() => void>();
  private observer: ResizeObserver;
  private resizeTimer: ReturnType<typeof setTimeout> | undefined;
  private pendingSize: { cols: number; rows: number } | null = null;
  private lastSize = "";
  private disposed = false;
  private synchronizing = Promise.resolve();
  private encoding: TerminalEncoding;
  private inputEnabled = false;

  constructor(options: TmuxManagedOptions) {
    this.options = options;
    this.encoding = options.encoding ?? "utf-8";
    this.element.className = "tmux-managed-terminal";
    this.header.className = "tmux-control-header";
    this.body.className = "tmux-control-panes";
    this.element.append(this.header, this.body);
    this.client = new TmuxControlClient({
      send: (bytes) => options.sendRaw(bytes, "tmux"),
      onPaneBytes: this.paneBytes,
      onChange: this.model,
      onError: this.error,
    });
    this.root = createRoot(this.header);
    this.root.render(createElement(TmuxControlView, { controller: this }));
    this.observer = new ResizeObserver(() => this.scheduleSize());
    this.observer.observe(this.body);
    void this.client.refresh();
  }

  getSnapshot = (): TmuxManagedSnapshot => this.snapshot;
  subscribe = (watcher: () => void): (() => void) => {
    this.watchers.add(watcher);
    return () => this.watchers.delete(watcher);
  };
  attach(host: HTMLElement): void {
    if (this.element.parentElement !== host) host.append(this.element);
    this.scheduleSize();
  }
  async feed(bytes: Uint8Array): Promise<void> {
    if (this.disposed) return;
    this.client.feed(bytes);
    await Promise.all(
      Array.from(this.surfaces.values(), (surface) => surface.writing),
    );
  }
  resize(cols: number, rows: number): void {
    this.pendingSize = { cols, rows };
    this.scheduleSize();
  }
  getActiveTerminal(): Terminal | null {
    return this.active()?.terminal ?? null;
  }
  getTransfer(): TerminalTransferController | null {
    return this.active()?.transfer ?? null;
  }
  getEncoding(): TerminalEncoding {
    return this.encoding;
  }
  setEncoding(encoding: TerminalEncoding): void {
    this.encoding = encoding;
    for (const surface of this.surfaces.values())
      surface.pipeline.setEncoding(encoding);
  }
  setTerminalOptions(options: ITerminalOptions): void {
    for (const surface of this.surfaces.values())
      surface.terminal.options = { ...options };
    this.scheduleSize();
  }
  setInputEnabled(enabled: boolean): void {
    this.inputEnabled = enabled;
    for (const surface of this.surfaces.values())
      surface.terminal.options.disableStdin = !enabled;
  }
  focus(): void {
    this.active()?.terminal.focus();
  }
  getSelection(): string {
    return this.active()?.terminal.getSelection() ?? "";
  }
  hasSelection(): boolean {
    return this.active()?.terminal.hasSelection() ?? false;
  }
  send(
    data: string | Uint8Array,
    origin: TerminalInputOrigin = "input",
  ): boolean {
    const surface = this.active();
    if (!surface || this.disposed || !this.snapshot.connected) return false;
    return this.sendToPane(surface, data, origin);
  }
  sendPane(
    paneId: string,
    data: string | Uint8Array,
    origin: TerminalInputOrigin = "input",
  ): boolean {
    const surface = this.surfaces.get(paneId);
    return surface ? this.sendToPane(surface, data, origin) : false;
  }
  getPaneTerminal(paneId: string): Terminal | null {
    return this.surfaces.get(paneId)?.terminal ?? null;
  }
  getPaneGraphics(paneId: string): TerminalGraphics | null {
    return this.surfaces.get(paneId)?.graphics ?? null;
  }
  getPaneTransfer(paneId: string): TerminalTransferController | null {
    return this.surfaces.get(paneId)?.transfer ?? null;
  }
  prepareCommand(paneId: string, text: string, execute: boolean): string {
    const surface = this.surfaces.get(paneId);
    if (!surface || surface.disposed)
      throw new Error("原tmux面板已经结束。");
    return surface.input.prepareCommand(text, execute);
  }
  paste(text: string, paneId = this.snapshot.activePaneId): boolean {
    if (!paneId) return false;
    const surface = this.surfaces.get(paneId);
    if (!surface || surface.disposed) return false;
    surface.input.run("paste", () =>
      surface.terminal.paste(normalizeTerminalPaste(text)),
    );
    return true;
  }
  search(
    query: string,
    options: { caseSensitive?: boolean; regex?: boolean } = {},
    direction: "next" | "previous" = "next",
  ): { found: boolean; error: string | null } {
    const surface = this.active();
    if (!surface) return { found: false, error: null };
    try {
      if (options.regex) new RegExp(query);
      return {
        found:
          direction === "next"
            ? surface.search.findNext(query, options)
            : surface.search.findPrevious(query, options),
        error: null,
      };
    } catch (error) {
      return { found: false, error: String(error) };
    }
  }
  clearSearch(): void {
    this.active()?.search.clearDecorations();
  }
  split(direction: "horizontal" | "vertical"): void {
    const id = this.snapshot.activePaneId;
    if (id) void this.client.split(id, direction).catch(this.error);
  }
  selectWindow(id: string): void {
    void this.client
      .selectWindow(id)
      .then(() => this.client.refresh())
      .catch(this.error);
  }
  selectPane(id: string): void {
    if (!this.surfaces.has(id)) return;
    this.changed({ activePaneId: id });
    this.surfaces.get(id)?.terminal.focus();
    void this.client.selectPane(id).catch(this.error);
  }
  closePane(): void {
    const id = this.snapshot.activePaneId;
    if (id) void this.client.closePane(id).catch(this.error);
  }
  rename(name: string): void {
    const window = this.snapshot.windows.find((window) => window.active);
    if (window) void this.client.rename(window.id, name).catch(this.error);
  }
  newWindow(): void {
    void this.client.command("new-window").catch(this.error);
  }
  refresh(): void {
    void this.client.refresh();
  }
  resizePane(paneId: string, width: number, height: number): void {
    void this.client
      .resize(paneId, Math.max(1, width), Math.max(1, height))
      .catch(this.error);
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.observer.disconnect();
    if (this.resizeTimer) clearTimeout(this.resizeTimer);
    this.client.dispose();
    for (const id of Array.from(this.surfaces.keys())) this.retire(id);
    this.root.unmount();
    this.element.remove();
    this.watchers.clear();
  }
  stop(): void {
    this.client.dispose();
    for (const surface of this.surfaces.values()) {
      surface.terminal.options.disableStdin = true;
      surface.transfer.dispose();
      surface.graphics.reset();
    }
  }
  private active(): Surface | undefined {
    return this.snapshot.activePaneId
      ? this.surfaces.get(this.snapshot.activePaneId)
      : undefined;
  }
  private changed(update: Partial<TmuxManagedSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...update };
    this.options.onChange?.(this.snapshot);
    for (const watcher of this.watchers) watcher();
  }
  private error = (reason: unknown): void => {
    if (this.disposed) return;
    const message=reason instanceof Error?reason.message:String(reason);
    this.changed({ message });
    this.options.onError?.(message);
  };

  private createPane(metadata: TmuxPane): Surface {
    const cells = metadata.width * metadata.height;
    if (managedCells + cells > globalManagedCells)
      throw new Error("所有tmux终端的显示网格超过4Mi单元预算。");
    const element = document.createElement("div");
    element.className = "tmux-control-pane";
    element.dataset.tmuxPaneId = metadata.id;
    this.body.append(element);
    const terminal = new Terminal({
      ...this.options.terminalOptions,
      cols: metadata.width,
      rows: metadata.height,
      disableStdin: !this.inputEnabled,
    });
    const input = new TerminalInputAdapter(terminal);
    const search = new SearchAddon();
    terminal.loadAddon(search);
    terminal.open(element);
    installTerminalLinks(terminal, this.error);
    input.bindComposition();
    let surface: Surface;
    const graphics = installTerminalGraphics(terminal, {
      sendRaw: (bytes) => this.queuePane(surface, bytes),
      onError: this.error,
    });
    let pipeline: TerminalBytePipeline;
    const transfer = new TerminalTransferController({
      sendRaw: (bytes) => this.queuePane(surface, bytes),
      onTerminalBytes: (bytes) => {
        void pipeline.feedDisplay(bytes);
      },
      onDisplayText: (text) => {
        terminal.write(text);
      },
      createFiles: () => this.options.createFiles(metadata.id),
      columns: metadata.width,
      onChange: () => this.changed({}),
      onError: this.error,
    });
    pipeline = new TerminalBytePipeline({
      encoding: this.encoding,
      transfer,
      onText: (text, replay) => {
        this.options.onPaneText?.(metadata.id, text, replay);
        surface.replaying = replay;
        return new Promise<void>((resolve) =>
          terminal.write(text, () => {
            surface.replaying = false;
            graphics.enforceBudget();
            resolve();
          }),
        );
      },
      onRawBytes: (bytes, replay) =>
        this.options.onPaneRaw?.(metadata.id, bytes, replay),
      onKitty: (bytes, replay) => {
        this.options.onPaneKitty?.(metadata.id, bytes, replay);
        return graphics.handle(bytes, replay);
      },
      onIssue: (issue) => this.error(issue.message),
      onError: this.error,
    });
    surface = {
      terminal,
      input,
      search,
      pipeline,
      graphics,
      transfer,
      element,
      metadata,
      events: [],
      writing: Promise.resolve(),
      inputQueue: Promise.resolve(),
      inputBytes: 0,
      replaying: false,
      disposed: false,
    };
    this.surfaces.set(metadata.id, surface);
    managedCells += cells;
    surface.events.push(
      terminal.onData((data) => this.sendToPane(surface, data, input.origin)),
      terminal.onBinary((data) =>
        this.sendToPane(
          surface,
          Uint8Array.from(data, (char) => char.charCodeAt(0)),
          "mouse",
        ),
      ),
    );
    const focus = () => {
      if (this.snapshot.activePaneId !== metadata.id)
        this.selectPane(metadata.id);
    };
    element.addEventListener("focusin", focus);
    const paste = (event: ClipboardEvent) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      const text = event.clipboardData?.getData("text/plain") ?? "";
      if (this.options.onPaste) this.options.onPaste(text, metadata.id);
      else if (!/[\r\n]/.test(text)) this.paste(text, metadata.id);
      else this.error("多行粘贴需要在当前终端的粘贴预览中确认。");
    };
    element.addEventListener("paste", paste, true);
    surface.events.push({
      dispose: () => {
        element.removeEventListener("focusin", focus);
        element.removeEventListener("paste", paste, true);
      },
    });
    terminal.attachCustomKeyEventHandler((event) => {
      if (event.isComposing || event.keyCode === 229) return true;
      const action = resolveTerminalShortcut(event, terminal.hasSelection());
      if (!action) return true;
      event.preventDefault();
      if (event.type !== "keydown") return false;
      if (action === "split-horizontal") this.split("horizontal");
      else if (action === "split-vertical") this.split("vertical");
      else if (action === "close-pane") this.closePane();
      else this.options.onAction?.(action);
      return false;
    });
    const configured = this.options.configurePane?.(
      metadata.id,
      terminal,
      () => surface.replaying,
    );
    if (configured) surface.events.push(configured);
    this.resizeHandle(surface, "horizontal");
    this.resizeHandle(surface, "vertical");
    return surface;
  }
  private sendToPane(
    surface: Surface,
    data: string | Uint8Array,
    origin: TerminalInputOrigin,
  ): boolean {
    if (
      this.disposed ||
      surface.disposed ||
      !this.snapshot.connected ||
      !this.inputEnabled
    )
      return false;
    if (surface.transfer.isTransferring()) {
      if (data === "\x03") void surface.transfer.cancel();
      return false;
    }
    try {
      const bytes =
        typeof data === "string" ? surface.pipeline.codec.encode(data) : data;
      if (surface.inputBytes + bytes.length > 256 * 1024) {
        this.error("tmux面板输入超过256KiB排队预算");
        return false;
      }
      this.options.onInput?.(data, origin, surface.metadata.id);
      // tmux's send-keys command line is bounded, while the controller keeps
      // command responses serialized so input and protocol replies stay ordered.
      void this.queuePane(surface, bytes).catch(this.error);
      return true;
    } catch (error) {
      this.error(String(error));
      return false;
    }
  }
  private queuePane(surface: Surface, bytes: Uint8Array): Promise<void> {
    if (this.disposed || surface.disposed)
      return Promise.reject(new Error("tmux面板通道已失效"));
    if (surface.inputBytes + bytes.length > 256 * 1024)
      return Promise.reject(new Error("tmux面板输入超过256KiB排队预算"));
    surface.inputBytes += bytes.length;
    const queued = surface.inputQueue
      .then(async () => {
        if (this.disposed || surface.disposed)
          throw new Error("tmux面板通道已失效");
        for (let offset = 0; offset < bytes.length; offset += 4096)
          await this.client.sendPane(
            surface.metadata.id,
            bytes.subarray(offset, offset + 4096),
          );
      })
      .finally(() => {
        surface.inputBytes -= bytes.length;
      });
    surface.inputQueue = queued.catch(() => undefined);
    return queued;
  }
  private resizeHandle(
    surface: Surface,
    direction: "horizontal" | "vertical",
  ): void {
    const handle = document.createElement("div");
    handle.className = `tmux-control-resize tmux-control-resize-${direction}`;
    handle.tabIndex = 0;
    handle.setAttribute("role", "separator");
    handle.setAttribute(
      "aria-label",
      direction === "horizontal" ? "调整远端面板宽度" : "调整远端面板高度",
    );
    handle.setAttribute(
      "aria-orientation",
      direction === "horizontal" ? "vertical" : "horizontal",
    );
    surface.element.append(handle);
    let drag: { x: number; y: number; width: number; height: number } | null =
      null;
    const start = (event: PointerEvent) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      drag = {
        x: event.clientX,
        y: event.clientY,
        width: surface.metadata.width,
        height: surface.metadata.height,
      };
      handle.setPointerCapture(event.pointerId);
      handle.dataset.dragging = "true";
    };
    const finish = (event: PointerEvent) => {
      if (!drag) return;
      event.preventDefault();
      event.stopPropagation();
      const screen = surface.terminal.element
        ?.querySelector(".xterm-screen")
        ?.getBoundingClientRect();
      const width =
        direction === "horizontal"
          ? drag.width +
            Math.round(
              (event.clientX - drag.x) /
                (screen?.width ? screen.width / surface.terminal.cols : 8),
            )
          : drag.width;
      const height =
        direction === "vertical"
          ? drag.height +
            Math.round(
              (event.clientY - drag.y) /
                (screen?.height ? screen.height / surface.terminal.rows : 16),
            )
          : drag.height;
      drag = null;
      delete handle.dataset.dragging;
      if (handle.hasPointerCapture(event.pointerId))
        handle.releasePointerCapture(event.pointerId);
      this.resizePane(surface.metadata.id, width, height);
    };
    const cancel = () => {
      drag = null;
      delete handle.dataset.dragging;
    };
    const keyboard = (event: KeyboardEvent) => {
      const change =
        event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? -1
          : event.key === "ArrowRight" || event.key === "ArrowDown"
            ? 1
            : 0;
      if (!change) return;
      event.preventDefault();
      event.stopPropagation();
      this.resizePane(
        surface.metadata.id,
        surface.metadata.width + (direction === "horizontal" ? change : 0),
        surface.metadata.height + (direction === "vertical" ? change : 0),
      );
    };
    handle.addEventListener("pointerdown", start);
    handle.addEventListener("pointerup", finish);
    handle.addEventListener("pointercancel", cancel);
    handle.addEventListener("lostpointercapture", cancel);
    handle.addEventListener("keydown", keyboard);
    surface.events.push({
      dispose: () => {
        handle.removeEventListener("pointerdown", start);
        handle.removeEventListener("pointerup", finish);
        handle.removeEventListener("pointercancel", cancel);
        handle.removeEventListener("lostpointercapture", cancel);
        handle.removeEventListener("keydown", keyboard);
        handle.remove();
      },
    });
  }
  private paneBytes = (
    id: string,
    bytes: Uint8Array,
    replay: boolean,
    reset = replay,
  ): void => {
    if (this.disposed) return;
    let surface = this.surfaces.get(id);
    if (!surface) {
      if (this.surfaces.size >= 200) {
        this.error("tmux 面板超过200项显示预算。");
        return;
      }
      surface = this.createPane({
        id,
        windowId: "",
        width: 80,
        height: 24,
        x: 0,
        y: 0,
        active: false,
        title: id,
      });
    }
    const target = surface;
    target.writing = target.writing
      .then(async () => {
        if (target.disposed) return;
        if (reset) {
          target.pipeline.reset();
          target.graphics.reset();
          target.terminal.reset();
          this.options.onPaneReset?.(id);
        }
        await target.pipeline.feed(bytes, replay);
      })
      .catch(this.error);
  };
  private model = (model: TmuxControlSnapshot): void => {
    if (this.disposed) return;
    if (!model.connected) {
      for (const surface of this.surfaces.values())
        surface.terminal.options.disableStdin = true;
      this.changed({
        ...model,
        message: "tmux 控制通道已结束，远端现场保留。",
      });
      return;
    }
    const live = new Set(model.panes.map((pane) => pane.id));
    const added: string[] = [];
    const previous = Array.from(this.surfaces.values()).reduce(
      (sum, surface) => sum + surface.terminal.cols * surface.terminal.rows,
      0,
    );
    const next = model.panes.reduce(
      (sum, pane) => sum + pane.width * pane.height,
      0,
    );
    if (managedCells - previous + next > globalManagedCells) {
      this.error("所有tmux终端的显示网格超过4Mi单元预算。");
      return;
    }
    if (model.generation > 0) {
      for (const id of Array.from(this.surfaces.keys()))
        if (!live.has(id)) this.retire(id);
    }
    for (const pane of model.panes.slice(0, 200)) {
      let surface = this.surfaces.get(pane.id);
      if (!surface) {
        surface = this.createPane(pane);
        added.push(pane.id);
      } else if (!surface.metadata.windowId) added.push(pane.id);
      managedCells +=
        pane.width * pane.height -
        surface.terminal.cols * surface.terminal.rows;
      surface.metadata = pane;
      surface.terminal.resize(pane.width, pane.height);
      surface.transfer.resize(pane.width);
    }
    const activeWindow = model.windows.find((window) => window.active);
    const activePane =
      model.panes.find(
        (pane) => pane.windowId === activeWindow?.id && pane.active,
      )?.id ??
      model.panes.find((pane) => pane.windowId === activeWindow?.id)?.id ??
      null;
    this.changed({ ...model, activePaneId: activePane, message: "" });
    this.layout();
    this.synchronizing = this.synchronizing
      .then(async () => {
        for (const id of added) {
          if (this.disposed) return;
          if(!this.surfaces.has(id))continue;
          try{await this.client.capture(id);}catch(error){if(this.surfaces.has(id))this.error(error);}
        }
      })
      .catch(this.error);
  };
  private layout(): void {
    const window = this.snapshot.windows.find((window) => window.active);
    const layout = window?.layout;
    if (!layout) return;
    for (const surface of this.surfaces.values()) {
      const pane = surface.metadata;
      const shown = pane.windowId === window.id;
      surface.element.hidden = !shown;
      if (!shown) continue;
      Object.assign(surface.element.style, {
        left: `${((pane.x - layout.x) / layout.width) * 100}%`,
        top: `${((pane.y - layout.y) / layout.height) * 100}%`,
        width: `${(pane.width / layout.width) * 100}%`,
        height: `${(pane.height / layout.height) * 100}%`,
      });
      surface.element.dataset.active = String(
        pane.id === this.snapshot.activePaneId,
      );
    }
    this.scheduleSize();
  }
  private scheduleSize(): void {
    if (this.disposed || this.resizeTimer) return;
    this.resizeTimer = setTimeout(() => {
      this.resizeTimer = undefined;
      if (this.disposed) return;
      const terminal = this.active()?.terminal;
      const screen = terminal?.element
        ?.querySelector(".xterm-screen")
        ?.getBoundingClientRect();
      const cols =
        screen?.width && terminal
          ? Math.floor(this.body.clientWidth / (screen.width / terminal.cols))
          : this.pendingSize?.cols;
      const rows =
        screen?.height && terminal
          ? Math.floor(this.body.clientHeight / (screen.height / terminal.rows))
          : this.pendingSize?.rows;
      if (!cols || !rows || cols < 2 || rows < 2) return;
      const size = `${cols},${rows}`;
      if (size === this.lastSize) return;
      this.lastSize = size;
      void this.client.command(`refresh-client -C ${size}`).catch(this.error);
    }, 80);
  }
  private retire(id: string): void {
    const surface = this.surfaces.get(id);
    if (!surface) return;
    surface.disposed = true;
    managedCells -= surface.terminal.cols * surface.terminal.rows;
    surface.pipeline.dispose();
    surface.graphics.dispose();
    for (const event of surface.events) event.dispose();
    surface.input.dispose();
    surface.terminal.dispose();
    surface.element.remove();
    this.surfaces.delete(id);
  }
}
