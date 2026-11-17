import { Terminal, type IDisposable } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import type { Host } from "./hosts";
import { ackSsh, connectSsh, disconnectSsh, resizeSsh, writeSsh, type SshStatus } from "./ssh";
import { normalizeTerminalPaste, resolveTerminalShortcut, type TerminalAction } from "./terminal-actions";
import { defaultTerminalSettings, type TerminalSettings } from "./workspace-storage";
import { resolveTerminalColorScheme, terminalThemes, type TerminalColorPreference, type TerminalColorScheme } from "./terminal-theme";
import { createTerminalScrollbarVisibility } from "./terminal-scrollbar";
import type { ManagedSession } from "./session-recovery";

export interface SessionSnapshot {
  sessionId: string;
  host: Host;
  status: SshStatus;
  message: string;
  enabled: boolean;
  attempt: number;
  commonKeyPath: string | null;
  fontSize: number;
  lineHeight: number;
  scrollback: number;
  colorScheme: TerminalColorPreference;
  phase?: "process" | "authenticated" | "session-ready";
  managedSession?: ManagedSession;
  recoveryRecordId?: string;
  recoveryConfigRevision?: string;
}

export interface TerminalSearchOptions {
  caseSensitive?: boolean;
  regex?: boolean;
}

export interface TerminalSearchResult {
  found: boolean;
  error: string | null;
}

interface ConnectionAttempt {
  backendId: string;
  decoder: TextDecoder;
  started: Promise<void>;
  writeQueue: Promise<void>;
  resizing: boolean;
  pendingResize: { cols: number; rows: number } | null;
  lastResize: { cols: number; rows: number };
  disposed: boolean;
  ended: boolean;
  inputReady: boolean;
  pendingInputs: Array<() => void>;
}

function messageText(value: unknown): string {
  const text = value instanceof Error ? value.message : String(value);
  return text.replace(/[\u0000-\u001f\u007f-\u009f]/gu, " ");
}

/** Owns one logical terminal independently of the React layout that displays it. */
export class SessionRuntime {
  private readonly terminal: Terminal;
  private readonly fitAddon = new FitAddon();
  private readonly searchAddon = new SearchAddon();
  private readonly scrollbarVisibility: ReturnType<typeof createTerminalScrollbarVisibility>;
  private readonly element = document.createElement("div");
  private readonly observer: ResizeObserver;
  private readonly input: IDisposable;
  private readonly binaryInput: IDisposable;
  private readonly listeners = new Set<() => void>();
  private snapshot: SessionSnapshot;
  private connection: ConnectionAttempt | null = null;
  private disposed = false;
  private opened = false;
  private fitFrame = 0;
  private fitTimer: ReturnType<typeof setTimeout> | undefined;
  private fitRequestVersion = 0;
  private fitPendingVersion: number | undefined;
  private fitDeferred = false;
  private outputVersion = 0;
  private resizeSuspended = false;
  private selectionFrame = 0;
  private selecting = false;
  private columnSelection = false;
  private composing = false;
  private focusCallback: (() => void) | null = null;
  private attachment: object | null = null;
  private lastSnippetId: string | null = null;
  private actionHandler: ((action: TerminalAction) => void) | null = null;
  private pasteHandler: ((text: string) => void) | null = null;
  private activeSearch: { query: string; options: TerminalSearchOptions } | null = null;
  private defaultFontSize: number;
  private interfaceTheme: TerminalColorScheme;

  constructor(
    readonly sessionId: string,
    host: Host,
    commonKeyPath: string | null,
    settings: TerminalSettings = defaultTerminalSettings,
    defaultFontSize = settings.fontSize,
    interfaceTheme: TerminalColorScheme = "dark",
    recovery?: { managedSession: ManagedSession; recordId: string; expectedConfigRevision?: string },
  ) {
    this.defaultFontSize = defaultFontSize;
    this.interfaceTheme = interfaceTheme;
    this.snapshot = {
      sessionId,
      host: { ...host },
      commonKeyPath,
      status: "disconnected",
      message: "工作区已恢复，点击重新连接。",
      enabled: false,
      attempt: -1,
      ...settings,
      colorScheme: settings.colorScheme ?? "follow",
      managedSession: recovery?.managedSession,
      recoveryRecordId: recovery?.recordId,
      recoveryConfigRevision: recovery?.expectedConfigRevision,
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
      fontSize: settings.fontSize,
      lineHeight: settings.lineHeight,
      scrollback: settings.scrollback,
      reflowCursorLine: true,
      cursorBlink: true,
      cursorStyle: "bar",
      cursorInactiveStyle: "none",
      disableStdin: true,
      theme: { ...terminalThemes[resolveTerminalColorScheme(settings.colorScheme, interfaceTheme)] },
    });
    this.terminal.loadAddon(this.fitAddon);
    this.terminal.loadAddon(this.searchAddon);
    this.scrollbarVisibility = createTerminalScrollbarVisibility(this.element, this.terminal);
    this.terminal.attachCustomKeyEventHandler((event) => {
      if (this.composing) return true;
      const action = resolveTerminalShortcut(event, this.terminal.hasSelection());
      if (!action) return true;
      event.preventDefault();
      // xterm calls the handler for keydown, keypress and keyup. Only the first
      // event dispatches an action, while all matching events stay off the wire.
      if (event.type === "keydown") this.actionHandler?.(action);
      return false;
    });
    this.input = this.terminal.onData((data) => {
      this.terminal.clearSelection();
      this.send(data);
    });
    this.binaryInput = this.terminal.onBinary((data) => {
      this.send(Uint8Array.from(data, character => character.charCodeAt(0)));
    });
    this.element.addEventListener("focusin", this.onFocus);
    this.element.addEventListener("compositionstart", this.beginComposition);
    this.element.addEventListener("compositionend", this.endComposition);
    this.element.addEventListener("focusout", this.endComposition);
    this.element.addEventListener("mousedown", this.beginSelection, true);
    this.element.addEventListener("paste", this.onPaste, true);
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

  setActionHandler(handler: (action: TerminalAction) => void): () => void {
    this.actionHandler = handler;
    return () => {
      if (this.actionHandler === handler) this.actionHandler = null;
    };
  }

  setPasteHandler(handler: (text: string) => void): () => void {
    this.pasteHandler = handler;
    return () => {
      if (this.pasteHandler === handler) this.pasteHandler = null;
    };
  }

  hasSelection(): boolean {
    return !this.disposed && this.terminal.hasSelection();
  }

  getSelection(): string {
    return this.disposed ? "" : this.terminal.getSelection();
  }

  async copySelected(): Promise<boolean> {
    const text = this.getSelection();
    if (!text) return false;
    await navigator.clipboard.writeText(text);
    return true;
  }

  pasteText(text: string, expectedAttempt = this.snapshot.attempt): boolean {
    const connection = this.connection;
    if (!connection || !this.isCurrent(connection) || expectedAttempt !== this.snapshot.attempt) return false;
    if (!connection.inputReady) {
      connection.pendingInputs.push(() => this.terminal.paste(normalizeTerminalPaste(text)));
      return true;
    }
    // xterm owns newline normalization and bracketed-paste framing. The onData
    // path then uses the same ordered, cancellable queue as raw keyboard input.
    this.terminal.paste(normalizeTerminalPaste(text));
    return true;
  }

  search(query: string, options: TerminalSearchOptions = {}, direction: "next" | "previous" = "next"): TerminalSearchResult {
    if (this.disposed || !this.opened) return { found: false, error: null };
    if (!query) {
      this.clearSearch();
      return { found: false, error: null };
    }
    try {
      // Validate before the addon uses the expression so malformed patterns do
      // not escape the action and leave the search UI in a stale success state.
      if (options.regex) new RegExp(query, options.caseSensitive ? "g" : "gi");
      this.activeSearch = { query, options: { ...options } };
      const found = direction === "previous"
        ? this.searchAddon.findPrevious(query, options)
        : this.searchAddon.findNext(query, options);
      return { found, error: null };
    } catch (error) {
      this.clearSearch();
      return { found: false, error: `搜索表达式无效：${messageText(error)}` };
    }
  }

  clearSearch(): void {
    if (this.disposed) return;
    this.activeSearch = null;
    this.searchAddon.clearDecorations();
    this.terminal.clearSelection();
  }

  adjustFontSize(delta: number): number {
    if (this.disposed || !Number.isFinite(delta)) return this.snapshot.fontSize;
    const fontSize = Math.min(24, Math.max(10, Math.round(this.snapshot.fontSize + delta)));
    if (fontSize !== this.snapshot.fontSize) {
      this.terminal.options.fontSize = fontSize;
      this.update({ fontSize });
      this.fit();
    }
    return fontSize;
  }

  resetFontSize(): number {
    return this.adjustFontSize(this.defaultFontSize - this.snapshot.fontSize);
  }

  applySettings(settings: TerminalSettings, preserveFontSize = false): void {
    if (this.disposed) return;
    this.defaultFontSize = settings.fontSize;
    const fontSize = preserveFontSize ? this.snapshot.fontSize : settings.fontSize;
    this.terminal.options.fontSize = fontSize;
    this.terminal.options.lineHeight = settings.lineHeight;
    this.terminal.options.scrollback = settings.scrollback;
    this.update({ ...settings, fontSize, colorScheme: settings.colorScheme ?? "follow" });
    this.applyTheme();
    this.fit();
  }

  setInterfaceTheme(theme: TerminalColorScheme): void {
    if (this.disposed || this.interfaceTheme === theme) return;
    this.interfaceTheme = theme;
    this.applyTheme();
  }

  private applyTheme(): void {
    const colorScheme = resolveTerminalColorScheme(this.snapshot.colorScheme, this.interfaceTheme);
    this.terminal.options.theme = { ...terminalThemes[colorScheme] };
  }

  updateRestoredHost(host: Host): void {
    if (this.disposed || this.snapshot.enabled || this.snapshot.attempt >= 0) return;
    if (JSON.stringify(this.snapshot.host) === JSON.stringify(host)) return;
    this.update({ host: { ...host } });
    this.updateLabel();
  }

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
      this.composing = false;
      this.scrollbarVisibility.setVisible(false);
      this.element.remove();
    };
  }

  setVisible(visible: boolean): void {
    if (this.disposed) return;
    this.scrollbarVisibility.setVisible(visible);
    if (visible) this.fit();
    else this.terminal.clearSelection();
  }

  fitToContainer(): void {
    this.cancelFit();
    if (this.disposed || this.resizeSuspended || !this.opened || !this.element.isConnected) return;
    // Coalesce initial layout and adjacent gestures, including fits requested
    // before the backend's ConPTY metadata arrives. Its repaint is asynchronous.
    this.fitTimer = setTimeout(() => {
      this.fitTimer = undefined;
      this.flushAndFit();
    }, 100);
  }

  private flushAndFit(requestVersion = this.fitRequestVersion): void {
    if (this.disposed || this.resizeSuspended || this.fitPendingVersion === requestVersion) return;
    this.fitPendingVersion = requestVersion;
    const outputVersion = this.outputVersion;
    // xterm 6 writes asynchronously. Parse all previously received VT at its
    // existing dimensions before fitting, including output received in flight.
    this.terminal.write("", () => {
      if (this.fitPendingVersion === requestVersion) this.fitPendingVersion = undefined;
      if (this.disposed || this.resizeSuspended || requestVersion !== this.fitRequestVersion) return;
      if (outputVersion !== this.outputVersion) this.flushAndFit(requestVersion);
      else this.applyFit();
    });
  }

  private applyFit(): void {
    if (this.disposed || this.resizeSuspended || !this.opened || !this.element.isConnected) return;
    if (this.terminal.options.windowsPty?.backend === "conpty" && this.connection?.resizing) {
      this.fitDeferred = true;
      return;
    }
    this.fitDeferred = false;
    const bounds = this.element.getBoundingClientRect();
    if (bounds.width <= 0 || bounds.height <= 0) return;
    const { cols, rows } = this.terminal;
    this.fitPreservingSelection();
    // xterm clears selection on vertical resize. A surviving selection already
    // identifies the current match, so searching again would advance it.
    if (this.activeSearch && !this.terminal.hasSelection()
      && (cols !== this.terminal.cols || rows !== this.terminal.rows)) {
      this.searchAddon.findNext(this.activeSearch.query, { ...this.activeSearch.options, incremental: true });
    }
    if (this.connection) this.resize(this.connection);
  }

  private fitPreservingSelection(): void {
    const terminal = this.terminal;
    const { cols, rows } = terminal;
    const dimensions = this.fitAddon.proposeDimensions();
    const buffer = terminal.buffer.active;
    const range = terminal.getSelectionPosition();
    const text = terminal.getSelection();
    const lastRow = range ? range.end.y - (range.end.x === 0 ? 1 : 0) : -1;
    if (!range || !text || this.activeSearch || this.columnSelection || this.selecting
      || buffer.type !== "normal" || dimensions?.cols !== cols || dimensions.rows === rows
      || range.start.y < 0 || lastRow >= buffer.length || lastRow < range.start.y) {
      this.fitAddon.fit();
      return;
    }

    // Capture only at the synchronous fit, after the output barrier. Markers
    // distinguish the original rows from identical text left behind by a trim.
    const cursorRow = buffer.baseY + buffer.cursorY;
    const start = terminal.registerMarker(range.start.y - cursorRow);
    const end = terminal.registerMarker(lastRow - cursorRow);
    const requestVersion = this.fitRequestVersion;
    try {
      this.fitAddon.fit();
      if (!start || !end || start.isDisposed || end.isDisposed
        || start.line !== range.start.y || end.line !== lastRow
        || this.disposed || requestVersion !== this.fitRequestVersion
        || terminal.buffer.active !== buffer || terminal.cols !== cols || terminal.rows === rows
        || lastRow >= buffer.length || terminal.hasSelection()) return;
      terminal.select(range.start.x, range.start.y,
        (range.end.y - range.start.y) * cols + range.end.x - range.start.x);
      if (terminal.getSelection() !== text) terminal.clearSelection();
    } finally {
      start?.dispose();
      end?.dispose();
    }
  }

  setResizing(resizing: boolean): void {
    if (this.disposed || this.resizeSuspended === resizing) return;
    this.resizeSuspended = resizing;
    if (resizing) this.cancelFit();
    else this.fit();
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
    const managedSession = this.snapshot.managedSession;
    const connection: ConnectionAttempt = {
      backendId: `${this.sessionId}-${crypto.randomUUID()}`,
      decoder: new TextDecoder(),
      started: Promise.resolve(),
      writeQueue: Promise.resolve(),
      resizing: false,
      pendingResize: null,
      // ssh_connect already creates the PTY with these dimensions.
      lastResize: { cols: this.terminal.cols, rows: this.terminal.rows },
      disposed: false,
      ended: false,
      inputReady: false,
      pendingInputs: [],
    };
    this.connection = connection;
    this.update({
      host: { ...host },
      commonKeyPath,
      status: "connecting",
      message: "",
      enabled: true,
      attempt: this.snapshot.attempt + 1,
      phase: undefined,
      managedSession: managedSession ? { ...managedSession, action: "attach" } : undefined,
    });
    this.updateLabel();
    this.terminal.clearSelection();
    // Restore modes left by a lost vim/tmux session while retaining scrollback.
    // Keep input disabled until all queued output from the previous connection
    // has parsed. Its asynchronous terminal-query replies must never reach the
    // replacement backend. New output is queued after this reset barrier.
    // DECSC protects a normal-screen cursor from 1049l's unconditional restore.
    this.terminal.write("\u0018\u001b7\u001b[?1049l\u001b[?1000;1002;1003;1004;1005;1006;1015;1016l\u001b[!p", () => {
      if (!this.isCurrent(connection)) return;
      connection.inputReady = true;
      this.terminal.options.disableStdin = false;
      // Drain accepted inputs synchronously before parsing replacement output
      // can yield to newer keyboard, paste or snippet actions.
      for (const input of connection.pendingInputs.splice(0)) input();
    });
    const separator = this.snapshot.attempt === 0 ? "" : "\r\n";
    this.terminal.writeln(`${separator}[正在连接 ${messageText(host.user)}@${messageText(host.address)}:${host.port}]`);
    connection.started = connectSsh({
      sessionId: connection.backendId,
      host: { ...host },
      commonKeyPath,
      managedSession,
      expectedConfigRevision: this.snapshot.recoveryConfigRevision,
      cols: this.terminal.cols,
      rows: this.terminal.rows,
      onEvent: (event) => {
        if (!this.isCurrent(connection)) return;
        if (event.type === "data") {
          this.outputVersion++;
          const text = connection.decoder.decode(new Uint8Array(event.data), { stream: true });
          this.terminal.write(text, () => {
            if (!this.isCurrent(connection) || event.sequence === undefined) return;
            // Release output credit only after parsing, including split UTF-8.
            void ackSsh(connection.backendId, event.sequence).catch((error: unknown) => {
              this.fail(connection, error);
            });
          });
        } else {
          if (event.phase) this.update({ phase: event.phase });
          if (event.windowsPty) this.terminal.options.windowsPty = { ...event.windowsPty };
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
    this.fit();
  }
  configureRecovery(managedSession: ManagedSession, recordId: string, expectedConfigRevision?: string): void {
    this.update({ managedSession: { ...managedSession }, recoveryRecordId: recordId, recoveryConfigRevision: expectedConfigRevision });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelConnection();
    cancelAnimationFrame(this.selectionFrame);
    this.observer.disconnect();
    this.element.removeEventListener("focusin", this.onFocus);
    this.element.removeEventListener("compositionstart", this.beginComposition);
    this.element.removeEventListener("compositionend", this.endComposition);
    this.element.removeEventListener("focusout", this.endComposition);
    this.element.removeEventListener("mousedown", this.beginSelection, true);
    this.element.removeEventListener("paste", this.onPaste, true);
    this.element.ownerDocument.removeEventListener("mouseup", this.endSelection);
    this.element.ownerDocument.removeEventListener("pointerdown", this.clearOutsideSelection, true);
    this.input.dispose();
    this.binaryInput.dispose();
    this.scrollbarVisibility.dispose();
    this.terminal.dispose();
    this.element.remove();
    this.focusCallback = null;
    this.actionHandler = null;
    this.pasteHandler = null;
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
    if (connection.ended) connection.pendingInputs.length = 0;
    this.terminal.options.disableStdin = connection.ended || !connection.inputReady;
    this.update({ status, message });
    if (message && connection.ended) this.terminal.writeln(`\r\n[${messageText(message)}]`);
  }

  private fail(connection: ConnectionAttempt, error: unknown): void {
    if (!this.isCurrent(connection)) return;
    this.report(connection, "error", messageText(error));
    void disconnectSsh(connection.backendId).catch(() => undefined);
  }

  private cancelConnection(): void {
    this.cancelFit();
    this.fitDeferred = false;
    const connection = this.connection;
    this.connection = null;
    this.terminal.options.disableStdin = true;
    if (!connection) return;
    connection.disposed = true;
    connection.pendingInputs.length = 0;
    void disconnectSsh(connection.backendId).catch(() => undefined);
    // An invocation still starting may create its process after the first close.
    void connection.started.then(() => disconnectSsh(connection.backendId)).catch(() => undefined);
  }

  private send(data: string | Uint8Array): void {
    const connection = this.connection;
    if (!connection || !this.isCurrent(connection)) return;
    if (!connection.inputReady) {
      connection.pendingInputs.push(() => this.send(data));
      return;
    }
    connection.writeQueue = connection.writeQueue.then(async () => {
      await connection.started;
      let offset = 0;
      while (offset < data.length && this.isCurrent(connection)) {
        let end = Math.min(offset + 16384, data.length);
        if (typeof data === "string") {
          const lastUnit = data.charCodeAt(end - 1);
          if (end < data.length && lastUnit >= 0xd800 && lastUnit <= 0xdbff) end--;
        }
        await writeSsh(connection.backendId, data.slice(offset, end));
        offset = end;
      }
    }).catch((error: unknown) => this.fail(connection, error));
  }

  private async resize(connection: ConnectionAttempt): Promise<void> {
    const { cols, rows } = this.terminal;
    // A slow IPC call needs only the latest size after the in-flight resize.
    connection.pendingResize = { cols, rows };
    if (connection.resizing) return;
    connection.resizing = true;
    try {
      await connection.started;
      while (this.isCurrent(connection) && connection.pendingResize) {
        const size = connection.pendingResize;
        connection.pendingResize = null;
        if (size.cols === connection.lastResize.cols && size.rows === connection.lastResize.rows) continue;
        await resizeSsh(connection.backendId, size.cols, size.rows);
        connection.lastResize = size;
      }
    } catch (error: unknown) {
      this.fail(connection, error);
    } finally {
      connection.resizing = false;
      if (this.fitDeferred && this.connection === connection) {
        this.fitDeferred = false;
        this.fit();
      }
    }
  }

  private cancelFit(): void {
    this.fitRequestVersion++;
    cancelAnimationFrame(this.fitFrame);
    this.fitFrame = 0;
    clearTimeout(this.fitTimer);
    this.fitTimer = undefined;
  }

  private fit = (): void => {
    this.cancelFit();
    if (this.disposed || this.resizeSuspended) return;
    this.fitFrame = requestAnimationFrame(() => this.fitToContainer());
  };

  private onFocus = (): void => this.focusCallback?.();

  private beginComposition = (): void => { this.composing = true; };

  private endComposition = (): void => { this.composing = false; };

  private onPaste = (event: ClipboardEvent): void => {
    event.preventDefault();
    event.stopImmediatePropagation();
    const connection = this.connection;
    if (!connection || !this.isCurrent(connection)) return;
    const text = event.clipboardData?.getData("text/plain");
    if (text) this.pasteHandler?.(text);
  };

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
    if (event.target instanceof Element && event.target.closest('[data-terminal-action="copy"], [data-terminal-search]')) return;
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
  private interfaceTheme: TerminalColorScheme;
  private resizing = false;

  constructor(interfaceTheme: TerminalColorScheme = "dark") {
    this.interfaceTheme = interfaceTheme;
  }

  getSnapshot = (): readonly SessionSnapshot[] => this.snapshots;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  get(sessionId: string): SessionRuntime | undefined {
    return this.runtimes.get(sessionId);
  }

  open(
    sessionId: string,
    host: Host,
    commonKeyPath: string | null,
    settings: TerminalSettings = defaultTerminalSettings,
    defaultFontSize = settings.fontSize,
    recovery?: { managedSession: ManagedSession; recordId: string; expectedConfigRevision?: string },
  ): SessionRuntime {
    const existing = this.runtimes.get(sessionId);
    if (existing) return existing;
    const runtime = new SessionRuntime(sessionId, host, commonKeyPath, settings, defaultFontSize, this.interfaceTheme, recovery);
    runtime.setResizing(this.resizing);
    this.runtimes.set(sessionId, runtime);
    this.unsubscribers.set(sessionId, runtime.subscribe(this.publish));
    runtime.reconnect(host, commonKeyPath);
    return runtime;
  }

  restore(
    sessionId: string,
    host: Host,
    settings: TerminalSettings = defaultTerminalSettings,
    defaultFontSize = settings.fontSize,
    recovery?: { managedSession: ManagedSession; recordId: string; expectedConfigRevision?: string },
  ): SessionRuntime {
    const existing = this.runtimes.get(sessionId);
    if (existing) return existing;
    const runtime = new SessionRuntime(sessionId, host, null, settings, defaultFontSize, this.interfaceTheme, recovery);
    runtime.setResizing(this.resizing);
    this.runtimes.set(sessionId, runtime);
    this.unsubscribers.set(sessionId, runtime.subscribe(this.publish));
    this.publish();
    return runtime;
  }

  applySettings(settings: TerminalSettings, preserveFontSize = false): void {
    for (const runtime of this.runtimes.values()) runtime.applySettings(settings, preserveFontSize);
  }

  setInterfaceTheme(theme: TerminalColorScheme): void {
    this.interfaceTheme = theme;
    for (const runtime of this.runtimes.values()) runtime.setInterfaceTheme(theme);
  }

  setResizing(resizing: boolean): void {
    if (this.resizing === resizing) return;
    this.resizing = resizing;
    for (const runtime of this.runtimes.values()) runtime.setResizing(resizing);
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
