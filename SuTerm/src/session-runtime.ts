import { Terminal, type IDisposable } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import type { Host } from "./hosts";
import { ackSsh, connectSsh, disconnectSsh, resizeSsh, writeSsh, type SshStatus } from "./ssh";

export interface SessionSnapshot {
  sessionId: string;
  host: Host;
  status: SshStatus;
  message: string;
  enabled: boolean;
  attempt: number;
  commonKeyPath: string | null;
}

interface ConnectionAttempt {
  backendId: string;
  decoder: TextDecoder;
  started: Promise<void>;
  writeQueue: Promise<void>;
  resizeQueue: Promise<void>;
  disposed: boolean;
  ended: boolean;
}

function messageText(value: unknown): string {
  const text = value instanceof Error ? value.message : String(value);
  return text.replace(/[\u0000-\u001f\u007f-\u009f]/gu, " ");
}

/** Owns one logical terminal independently of the React layout that displays it. */
export class SessionRuntime {
  private readonly terminal: Terminal;
  private readonly fitAddon = new FitAddon();
  private readonly element = document.createElement("div");
  private readonly observer: ResizeObserver;
  private readonly input: IDisposable;
  private readonly listeners = new Set<() => void>();
  private snapshot: SessionSnapshot;
  private connection: ConnectionAttempt | null = null;
  private disposed = false;
  private opened = false;
  private fitFrame = 0;
  private selectionFrame = 0;
  private selecting = false;
  private columnSelection = false;
  private focusCallback: (() => void) | null = null;
  private attachment: object | null = null;
  private lastSnippetId: string | null = null;

  constructor(readonly sessionId: string, host: Host, commonKeyPath: string | null) {
    this.snapshot = {
      sessionId,
      host: { ...host },
      commonKeyPath,
      status: "connecting",
      message: "",
      enabled: false,
      attempt: -1,
    };
    this.element.className = "terminal-emulator";
    this.element.dataset.sessionId = sessionId;
    this.element.setAttribute("role", "group");
    Object.assign(this.element.style, {
      flex: "1",
      minHeight: "0",
      minWidth: "0",
      overflow: "hidden",
      height: "100%",
    });
    this.terminal = new Terminal({
      fontFamily: '"Cascadia Mono", Consolas, "Microsoft YaHei", monospace',
      fontSize: 14,
      lineHeight: 1.55,
      scrollback: 3000,
      reflowCursorLine: true,
      cursorBlink: true,
      cursorStyle: "bar",
      disableStdin: true,
      theme: {
        background: "#14171c",
        foreground: "#d5dbe6",
        cursor: "#91b4fa",
        selectionBackground: "#91b4fa38",
        selectionInactiveBackground: "#91b4fa1c",
        black: "#14171c",
        red: "#e58989",
        green: "#8ec599",
        yellow: "#d8bb83",
        blue: "#91b4fa",
        magenta: "#bea5e4",
        cyan: "#8cc4ce",
        white: "#d5dbe6",
        brightBlack: "#a0adbf",
        brightRed: "#f0a5a5",
        brightGreen: "#a7d7b0",
        brightYellow: "#e6ce9f",
        brightBlue: "#b3cbff",
        brightMagenta: "#d3bbf5",
        brightCyan: "#a8dce4",
        brightWhite: "#eef2f8",
      },
    });
    this.terminal.loadAddon(this.fitAddon);
    this.terminal.attachCustomKeyEventHandler((event) => {
      const copy = event.key.toLowerCase() === "c" && (event.ctrlKey || event.metaKey)
        && !event.altKey && !event.shiftKey;
      return !(copy && this.terminal.hasSelection());
    });
    this.input = this.terminal.onData((data) => {
      this.terminal.clearSelection();
      this.send(data);
    });
    this.element.addEventListener("focusin", this.onFocus);
    this.element.addEventListener("mousedown", this.beginSelection, true);
    this.element.ownerDocument.addEventListener("mouseup", this.endSelection);
    this.element.ownerDocument.addEventListener("pointerdown", this.clearOutsideSelection, true);
    this.observer = new ResizeObserver(this.fit);
    this.observer.observe(this.element);
  }

  getSnapshot = (): SessionSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  attach(container: HTMLElement, onFocus: () => void): () => void {
    if (this.disposed) return () => undefined;
    const attachment = {};
    this.attachment = attachment;
    this.focusCallback = onFocus;
    container.appendChild(this.element);
    if (!this.opened) {
      const terminal = this.terminal;
      const element = this.element;
      terminal.open(element);
      this.opened = true;
    }
    this.updateLabel();
    this.fit();
    return () => {
      if (this.attachment !== attachment) return;
      this.attachment = null;
      this.focusCallback = null;
      this.element.remove();
    };
  }

  setVisible(visible: boolean): void {
    if (this.disposed) return;
    if (visible) this.fit();
    else this.terminal.clearSelection();
  }

  focus(): void {
    if (this.disposed || !this.opened || !this.element.isConnected) return;
    const bounds = this.element.getBoundingClientRect();
    if (bounds.width > 0 && bounds.height > 0) this.terminal.focus();
  }

  sendSnippet(requestId: string, text: string): void {
    if (this.disposed || requestId === this.lastSnippetId) return;
    this.lastSnippetId = requestId;
    // A remounted view can replay its effect, but each user request is sent once.
    this.send(text.replace(/[\r\n\u0000-\u001f\u007f]/gu, ""));
    this.focus();
  }

  reconnect(host: Host, commonKeyPath: string | null): void {
    if (this.disposed) return;
    this.cancelConnection();
    const connection: ConnectionAttempt = {
      backendId: `${this.sessionId}-${crypto.randomUUID()}`,
      decoder: new TextDecoder(),
      started: Promise.resolve(),
      writeQueue: Promise.resolve(),
      resizeQueue: Promise.resolve(),
      disposed: false,
      ended: false,
    };
    this.connection = connection;
    this.update({
      host: { ...host },
      commonKeyPath,
      status: "connecting",
      message: "",
      enabled: true,
      attempt: this.snapshot.attempt + 1,
    });
    this.updateLabel();
    this.terminal.clearSelection();
    this.terminal.options.disableStdin = false;
    // Restore modes left by a lost vim/tmux session while retaining scrollback.
    this.terminal.write("\u0018\u001b[?1049l\u001b[?1000;1002;1003;1004;1005;1006;1015;1016l\u001b[!p");
    this.terminal.writeln(`\r\n[正在连接 ${messageText(host.user)}@${messageText(host.address)}:${host.port}]`);
    connection.started = connectSsh({
      sessionId: connection.backendId,
      host: { ...host },
      commonKeyPath,
      cols: this.terminal.cols,
      rows: this.terminal.rows,
      onEvent: (event) => {
        if (!this.isCurrent(connection)) return;
        if (event.type === "data") {
          const text = connection.decoder.decode(new Uint8Array(event.data), { stream: true });
          this.terminal.write(text, () => {
            if (!this.isCurrent(connection) || event.sequence === undefined) return;
            // Release output credit only after parsing, including split UTF-8.
            void ackSsh(connection.backendId, event.sequence).catch((error: unknown) => {
              this.fail(connection, error);
            });
          });
        } else {
          if (event.status === "error" || event.status === "disconnected") {
            const tail = connection.decoder.decode();
            if (tail) this.terminal.write(tail);
          }
          this.report(connection, event.status, event.message);
        }
      },
    });
    void connection.started.then(() => {
      if (connection.disposed) return disconnectSsh(connection.backendId);
      this.resize(connection);
    }).catch((error: unknown) => this.fail(connection, error));
    this.fit();
  }

  disconnect(): void {
    if (this.disposed) return;
    this.cancelConnection();
    this.update({
      enabled: false,
      status: "disconnected",
      message: "",
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelConnection();
    cancelAnimationFrame(this.fitFrame);
    cancelAnimationFrame(this.selectionFrame);
    this.observer.disconnect();
    this.element.removeEventListener("focusin", this.onFocus);
    this.element.removeEventListener("mousedown", this.beginSelection, true);
    this.element.ownerDocument.removeEventListener("mouseup", this.endSelection);
    this.element.ownerDocument.removeEventListener("pointerdown", this.clearOutsideSelection, true);
    this.input.dispose();
    this.terminal.dispose();
    this.element.remove();
    this.focusCallback = null;
    this.attachment = null;
    this.listeners.clear();
  }

  private update(values: Partial<SessionSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...values };
    for (const listener of this.listeners) listener();
  }

  private updateLabel(): void {
    const label = `${this.snapshot.host.name} SSH 终端`;
    this.element.setAttribute("aria-label", label);
    this.terminal.textarea?.setAttribute("aria-label", label);
  }

  private isCurrent(connection: ConnectionAttempt): boolean {
    return !this.disposed && this.connection === connection && !connection.disposed && !connection.ended;
  }

  private report(connection: ConnectionAttempt, status: SshStatus, message = ""): void {
    if (!this.isCurrent(connection)) return;
    connection.ended = status === "disconnected" || status === "error";
    this.terminal.options.disableStdin = connection.ended;
    this.update({ status, message });
    if (message && connection.ended) this.terminal.writeln(`\r\n[${messageText(message)}]`);
  }

  private fail(connection: ConnectionAttempt, error: unknown): void {
    if (!this.isCurrent(connection)) return;
    this.report(connection, "error", messageText(error));
    void disconnectSsh(connection.backendId).catch(() => undefined);
  }

  private cancelConnection(): void {
    const connection = this.connection;
    this.connection = null;
    this.terminal.options.disableStdin = true;
    if (!connection) return;
    connection.disposed = true;
    void disconnectSsh(connection.backendId).catch(() => undefined);
    // An invocation still starting may create its process after the first close.
    void connection.started.then(() => disconnectSsh(connection.backendId)).catch(() => undefined);
  }

  private send(data: string): void {
    const connection = this.connection;
    if (!connection || !this.isCurrent(connection)) return;
    connection.writeQueue = connection.writeQueue.then(async () => {
      await connection.started;
      let offset = 0;
      while (offset < data.length && this.isCurrent(connection)) {
        let end = Math.min(offset + 16384, data.length);
        const lastUnit = data.charCodeAt(end - 1);
        if (end < data.length && lastUnit >= 0xd800 && lastUnit <= 0xdbff) end--;
        await writeSsh(connection.backendId, data.slice(offset, end));
        offset = end;
      }
    }).catch((error: unknown) => this.fail(connection, error));
  }

  private resize(connection: ConnectionAttempt): void {
    const { cols, rows } = this.terminal;
    connection.resizeQueue = connection.resizeQueue.then(async () => {
      await connection.started;
      if (this.isCurrent(connection)) await resizeSsh(connection.backendId, cols, rows);
    }).catch((error: unknown) => this.fail(connection, error));
  }

  private fit = (): void => {
    cancelAnimationFrame(this.fitFrame);
    this.fitFrame = requestAnimationFrame(() => {
      if (this.disposed || !this.opened || !this.element.isConnected) return;
      const bounds = this.element.getBoundingClientRect();
      if (bounds.width <= 0 || bounds.height <= 0) return;
      this.fitAddon.fit();
      if (this.connection) this.resize(this.connection);
    });
  };

  private onFocus = (): void => this.focusCallback?.();

  private beginSelection = (event: MouseEvent): void => {
    if (event.button !== 0) return;
    this.selecting = true;
    this.columnSelection = event.altKey;
  };

  private endSelection = (): void => {
    if (!this.selecting) return;
    this.selecting = false;
    cancelAnimationFrame(this.selectionFrame);
    this.selectionFrame = requestAnimationFrame(this.trimSelection);
  };

  private clearOutsideSelection = (event: PointerEvent): void => {
    if (event.button === 0 && event.target instanceof Node && !this.element.contains(event.target)) {
      this.terminal.clearSelection();
    }
  };

  private trimSelection = (): void => {
    const terminal = this.terminal;
    if (this.disposed || !terminal.hasSelection() || this.columnSelection) return;
    const range = terminal.getSelectionPosition();
    if (!range) return;
    const buffer = terminal.buffer.active;
    let lastRow = buffer.length - 1;
    let endColumn = 0;
    while (lastRow >= 0) {
      const line = buffer.getLine(lastRow);
      for (let column = (line?.length ?? 0) - 1; column >= 0; column--) {
        const cell = line?.getCell(column);
        if (cell?.getChars()) {
          endColumn = column + Math.max(cell.getWidth(), 1);
          break;
        }
      }
      if (endColumn) break;
      lastRow--;
    }
    if (range.start.y > lastRow || (range.start.y === lastRow && range.start.x >= endColumn)) {
      terminal.clearSelection();
    } else if (range.end.y > lastRow || (range.end.y === lastRow && range.end.x > endColumn)) {
      terminal.select(range.start.x, range.start.y, (lastRow - range.start.y) * terminal.cols + endColumn - range.start.x);
    }
  };
}

/** Created once by the application. Only explicit actions change ownership. */
export class SessionManager {
  private readonly runtimes = new Map<string, SessionRuntime>();
  private readonly unsubscribers = new Map<string, () => void>();
  private readonly listeners = new Set<() => void>();
  private snapshots: readonly SessionSnapshot[] = [];

  getSnapshot = (): readonly SessionSnapshot[] => this.snapshots;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  get(sessionId: string): SessionRuntime | undefined {
    return this.runtimes.get(sessionId);
  }

  open(sessionId: string, host: Host, commonKeyPath: string | null): SessionRuntime {
    const existing = this.runtimes.get(sessionId);
    if (existing) return existing;
    const runtime = new SessionRuntime(sessionId, host, commonKeyPath);
    this.runtimes.set(sessionId, runtime);
    this.unsubscribers.set(sessionId, runtime.subscribe(this.publish));
    runtime.reconnect(host, commonKeyPath);
    return runtime;
  }

  reconnect(sessionId: string, host: Host, commonKeyPath: string | null): void {
    this.runtimes.get(sessionId)?.reconnect(host, commonKeyPath);
  }

  focus(sessionId: string): void {
    this.runtimes.get(sessionId)?.focus();
  }

  disconnect(sessionId: string): void {
    this.runtimes.get(sessionId)?.disconnect();
  }

  close(sessionId: string): void {
    const runtime = this.runtimes.get(sessionId);
    if (!runtime) return;
    this.unsubscribers.get(sessionId)?.();
    this.unsubscribers.delete(sessionId);
    this.runtimes.delete(sessionId);
    runtime.dispose();
    this.publish();
  }

  dispose(): void {
    for (const unsubscribe of this.unsubscribers.values()) unsubscribe();
    this.unsubscribers.clear();
    for (const runtime of this.runtimes.values()) runtime.dispose();
    this.runtimes.clear();
    this.publish();
    this.listeners.clear();
  }

  private publish = (): void => {
    this.snapshots = Array.from(this.runtimes.values(), (runtime) => runtime.getSnapshot());
    for (const listener of this.listeners) listener();
  };
}
