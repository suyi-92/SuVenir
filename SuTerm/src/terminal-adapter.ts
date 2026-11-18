import {
  Terminal,
  type IDisposable,
  type IMarker,
  type ITerminalOptions,
} from "@xterm/xterm";
import { SerializeAddon } from "@xterm/addon-serialize";
import {
  resolveTerminalShortcut,
  type TerminalAction,
} from "./terminal-actions";
import type { TerminalGraphicsProjection } from "./terminal-graphics";

export type TerminalInputOrigin =
  | "input"
  | "paste"
  | "command"
  | "broadcast"
  | "trigger"
  | "protocol"
  | "mouse"
  | "transfer"
  | "tmux";

interface XtermCore {
  coreService: {
    triggerDataEvent(data: string, userInput?: boolean): void;
    triggerBinaryEvent(data: string): void;
  };
  coreMouseService: { triggerMouseEvent(event: unknown): boolean };
  _compositionHelper?: XtermCompositionHelper;
}

interface XtermCompositionHelper {
  isComposing: boolean;
  _isSendingComposition: boolean;
  compositionstart(): void;
  _finalizeComposition(waitForPropagation: boolean): void;
}

function nativeCompositionFocus(): number | undefined {
  const webview = (window as Window & {
    chrome?: {
      webview?: { hostObjects?: { sync?: { sutermTerminalFocus?: { Snapshot(): number } } } };
    };
  }).chrome?.webview;
  try {
    const value = webview?.hostObjects?.sync?.sutermTerminalFocus?.Snapshot();
    return typeof value === "number" && Number.isInteger(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Kept against the pinned xterm 6 implementation. Its public data event drops
 * the user-input flag, and mouse reports also use that flag internally. */
export class TerminalInputAdapter implements IDisposable {
  private readonly core: XtermCore;
  private readonly data: XtermCore["coreService"]["triggerDataEvent"];
  private readonly binary: XtermCore["coreService"]["triggerBinaryEvent"];
  private readonly mouse: XtermCore["coreMouseService"]["triggerMouseEvent"];
  private current: TerminalInputOrigin | null = null;
  private captured: string[] | null = null;
  private discardComposition: (() => void) | undefined;
  private restoreComposition: (() => void) | undefined;
  private suppressComposition = false;

  constructor(private readonly terminal: Terminal) {
    const core = (terminal as unknown as { _core?: XtermCore })._core;
    if (
      !core?.coreService?.triggerDataEvent ||
      !core.coreMouseService?.triggerMouseEvent
    ) {
      throw new Error("终端输入适配与固定 xterm 版本不匹配。");
    }
    this.core = core;
    this.data = core.coreService.triggerDataEvent;
    this.binary = core.coreService.triggerBinaryEvent;
    this.mouse = core.coreMouseService.triggerMouseEvent;
    core.coreService.triggerDataEvent = (data, userInput) => {
      if (this.suppressComposition) return;
      if (this.captured) {
        this.captured.push(data);
        return;
      }
      this.run(this.current ?? (userInput ? "input" : "protocol"), () =>
        this.data.call(core.coreService, data, userInput),
      );
    };
    core.coreService.triggerBinaryEvent = (data) =>
      this.run(this.current ?? "mouse", () =>
        this.binary.call(core.coreService, data),
      );
    core.coreMouseService.triggerMouseEvent = (event) =>
      this.run("mouse", () => this.mouse.call(core.coreMouseService, event));
  }

  bindComposition(): void {
    const helper = this.core._compositionHelper;
    const element = this.terminal.element;
    const textarea = this.terminal.textarea;
    if (!helper || !element || !textarea || this.restoreComposition) return;
    const start = helper.compositionstart;
    const finalize = helper._finalizeComposition;
    let sourceFocus: number | undefined;
    let compositionStart = 0;
    let confirmationRequested = false;
    let confirmationText: string | null = null;
    let confirmationExpiry: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;
    const clearConfirmationText = () => {
      clearTimeout(confirmationExpiry);
      confirmationExpiry = undefined;
      confirmationText = null;
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.target !== textarea || !event.isTrusted || !helper.isComposing) return;
      clearConfirmationText();
      confirmationRequested =
        (event.isComposing || event.keyCode === 229) &&
        !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey &&
        /^(Space|Enter|NumpadEnter|Digit[0-9])$/u.test(event.code) &&
        sourceFocus !== undefined && sourceFocus >= 0 && nativeCompositionFocus() === sourceFocus;
    };
    const onInput = (event: Event) => {
      if (event.target !== textarea || !event.isTrusted || !confirmationRequested) return;
      confirmationRequested = false;
      const input = event as InputEvent;
      if (!input.data || (input.inputType !== "insertCompositionText" && input.inputType !== "insertFromComposition")) return;
      confirmationText = input.data;
      // Blink delivers the final edit with compositionend in the same task.
      // A provisional edit must not authorize a later, unrelated end event.
      confirmationExpiry = setTimeout(clearConfirmationText, 0);
    };
    const discard = () => {
      cancelled = true;
      confirmationRequested = false;
      clearConfirmationText();
      this.suppressComposition = true;
      try {
        // The synchronous path performs xterm's cleanup without leaving a
        // delayed callback that could read a later textarea value.
        finalize.call(helper, false);
      } finally {
        this.suppressComposition = false;
      }
    };
    helper.compositionstart = () => {
      cancelled = false;
      sourceFocus = nativeCompositionFocus();
      compositionStart = textarea.value.length;
      confirmationRequested = false;
      clearConfirmationText();
      start.call(helper);
    };
    helper._finalizeComposition = (waitForPropagation) => {
      if (cancelled) return;
      if (helper.isComposing && sourceFocus !== undefined && sourceFocus >= 0) {
        const sourceFocusAtStart = sourceFocus;
        const focus = nativeCompositionFocus();
        sourceFocus = undefined;
        if (focus !== undefined && focus !== sourceFocusAtStart) {
          // WebView2 can deliver the final edit after the next window is active.
          // Preserve the exact confirmed edit when the gesture belonged to the source.
          const confirmed = confirmationText && textarea.value.slice(compositionStart) === confirmationText
            ? confirmationText
            : null;
          discard();
          if (confirmed) this.core.coreService.triggerDataEvent(confirmed, true);
          return;
        }
      }
      confirmationRequested = false;
      clearConfirmationText();
      finalize.call(helper, waitForPropagation);
    };
    this.discardComposition = () => {
      sourceFocus = undefined;
      confirmationRequested = false;
      clearConfirmationText();
      if (helper.isComposing || helper._isSendingComposition) discard();
    };
    element.addEventListener("keydown", onKey, true);
    element.addEventListener("input", onInput, true);
    this.restoreComposition = () => {
      this.discardComposition?.();
      element.removeEventListener("keydown", onKey, true);
      element.removeEventListener("input", onInput, true);
      helper.compositionstart = start;
      helper._finalizeComposition = finalize;
    };
  }

  cancelComposition(): void {
    this.discardComposition?.();
  }

  get origin(): TerminalInputOrigin {
    return this.current ?? "protocol";
  }

  run<T>(origin: TerminalInputOrigin, action: () => T): T {
    const previous = this.current;
    this.current = origin;
    try {
      return action();
    } finally {
      this.current = previous;
    }
  }

  /** Capture xterm's exact paste frame before reserving the complete input. */
  prepareCommand(text: string, execute: boolean): string {
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/u.test(text))
      throw new Error("命令包含无法安全填入编辑区的控制字符。请先移除控制字符。");
    if (!this.terminal.modes.bracketedPasteMode && /[\t\r\n]/u.test(text))
      throw new Error("当前Shell尚未启用括号粘贴，无法安全填入含Tab或换行的命令。请在支持括号粘贴的提示符重试。");
    const captured: string[] = [];
    this.captured = captured;
    try {
      this.run("command", () => this.terminal.paste(text));
    } finally {
      this.captured = null;
    }
    if (text && !captured.length)
      throw new Error("当前终端未受理命令填入，请在已连接的Shell提示符重试。");
    // Enter follows the complete paste frame and shares its single reservation.
    return captured.join("") + (execute ? "\r" : "");
  }

  dispose(): void {
    this.restoreComposition?.();
    this.restoreComposition = undefined;
    this.discardComposition = undefined;
    this.core.coreService.triggerDataEvent = this.data;
    this.core.coreService.triggerBinaryEvent = this.binary;
    this.core.coreMouseService.triggerMouseEvent = this.mouse;
  }
}

export interface TerminalCommandBlock {
  id: string;
  command: string;
  exitCode?: number;
  folded: boolean;
  rows: number;
}

interface MarkedBlock {
  id: string;
  command: string;
  start: IMarker;
  end?: IMarker;
  exitCode?: number;
  folded: boolean;
}

/** The live terminal retains every protocol effect and canonical buffer row.
 * A folded terminal is a grid projection using xterm's own ANSI serializer,
 * with real xterm selection, wrapping and scrolling in the displayed buffer. */
export class TerminalCommandFolding implements IDisposable {
  private readonly serializer = new SerializeAddon();
  private readonly blocks: MarkedBlock[] = [];
  private projection: Terminal | null = null;
  private projectionHost: HTMLDivElement | null = null;
  private projectionInput: TerminalInputAdapter | null = null;
  private projectionEvents: IDisposable[] = [];
  private rendering = false;
  private dirty = false;
  private disposed = false;
  private frame = 0;
  private appliedRanges: Array<{ start: number; end: number }> = [];
  private readonly terminal: Terminal;
  private readonly host: HTMLElement;
  private readonly send: (
    data: string | Uint8Array,
    origin: TerminalInputOrigin,
  ) => void;
  private readonly changed: () => void;
  private readonly options: {
    onAction?: (action: TerminalAction) => void;
    onProjectionChange?: (
      projection: TerminalGraphicsProjection | null,
    ) => void;
  };

  constructor(
    terminal: Terminal,
    host: HTMLElement,
    send: (data: string | Uint8Array, origin: TerminalInputOrigin) => void,
    changed: () => void,
    options: {
      onAction?: (action: TerminalAction) => void;
      onProjectionChange?: (
        projection: TerminalGraphicsProjection | null,
      ) => void;
    } = {},
  ) {
    this.terminal = terminal;
    this.host = host;
    this.send = send;
    this.changed = changed;
    this.options = options;
    terminal.loadAddon(this.serializer);
  }

  get displayed(): Terminal {
    return this.projection ?? this.terminal;
  }

  getSnapshot(): TerminalCommandBlock[] {
    return this.blocks
      .filter((block) => !block.start.isDisposed)
      .map((block) => ({
        id: block.id,
        command: block.command,
        exitCode: block.exitCode,
        folded: block.folded,
        rows:
          block.end && !block.end.isDisposed
            ? Math.max(0, block.end.line - block.start.line)
            : 0,
      }));
  }

  start(id: string, command: string): void {
    const start = this.terminal.registerMarker();
    if (!start) return;
    this.blocks.push({ id, command, start, folded: false });
    while (this.blocks.length > 1000) {
      const old = this.blocks.shift()!;
      old.start.dispose();
      old.end?.dispose();
    }
    this.changed();
  }

  finish(id: string, exitCode: number): void {
    const block = [...this.blocks]
      .reverse()
      .find((block) => block.id === id && !block.end);
    if (!block) return;
    block.end = this.terminal.registerMarker();
    block.exitCode = exitCode;
    this.changed();
    this.update();
  }

  toggle(id: string): void {
    const block = this.blocks.find((block) => block.id === id);
    if (
      !block?.end ||
      block.start.isDisposed ||
      block.end.isDisposed ||
      block.end.line <= block.start.line
    )
      return;
    block.folded = !block.folded;
    this.update();
    this.changed();
  }

  revealAll(): void {
    for (const block of this.blocks) block.folded = false;
    this.hideProjection();
    this.changed();
  }

  navigate(id: string): void {
    const block = this.blocks.find((block) => block.id === id);
    if (!block || block.start.isDisposed) return;
    this.revealAll();
    this.terminal.scrollToLine(block.start.line);
  }

  update(): void {
    if (this.disposed) return;
    this.dirty = true;
    if (!this.frame)
      this.frame = requestAnimationFrame(() => {
        this.frame = 0;
        this.render();
      });
  }

  private hideProjection(): void {
    const focused =
      this.projection?.textarea === this.host.ownerDocument.activeElement;
    this.options.onProjectionChange?.(null);
    for (const event of this.projectionEvents.splice(0)) event.dispose();
    this.projectionInput?.dispose();
    this.projectionInput = null;
    this.projection?.dispose();
    this.projection = null;
    this.projectionHost?.remove();
    this.projectionHost = null;
    if (this.terminal.element) this.terminal.element.style.visibility = "";
    this.appliedRanges = [];
    if (focused && !this.disposed) this.terminal.focus();
  }

  private render(): void {
    if (
      this.disposed ||
      this.rendering ||
      !this.terminal.element ||
      this.terminal.modes.synchronizedOutputMode
    )
      return;
    this.dirty = false;
    const ranges = this.blocks
      .filter(
        (block) =>
          block.folded &&
          block.end &&
          !block.start.isDisposed &&
          !block.end.isDisposed,
      )
      .map((block) => ({
        start: block.start.line,
        end: block.end!.line,
        block,
      }))
      .sort((a, b) => a.start - b.start);
    if (
      !ranges.length ||
      this.terminal.buffer.active.type !== "normal" ||
      this.terminal.modes.mouseTrackingMode !== "none"
    ) {
      this.hideProjection();
      return;
    }
    if (!this.projection) {
      this.projectionHost = document.createElement("div");
      Object.assign(this.projectionHost.style, {
        position: "absolute",
        inset: "0",
        overflow: "hidden",
      });
      this.host.style.position = "relative";
      this.host.append(this.projectionHost);
      this.projection = new Terminal({
        ...this.terminal.options,
        cols: this.terminal.cols,
        rows: this.terminal.rows,
      });
      this.projection.open(this.projectionHost);
      this.projectionInput = new TerminalInputAdapter(this.projection);
      this.projectionInput.bindComposition();
      this.projectionEvents.push(
        this.projection.onData((data) => {
          const origin = this.projectionInput!.origin;
          if (
            origin !== "mouse" &&
            (origin !== "protocol" || data === "\x1b[I" || data === "\x1b[O")
          )
            this.send(data, origin);
        }),
      );
      this.projection.attachCustomKeyEventHandler((event) => {
        if (event.isComposing || event.keyCode === 229) return true;
        const action = resolveTerminalShortcut(
          event,
          this.projection!.hasSelection(),
        );
        if (action) {
          event.preventDefault();
          if (event.type === "keydown") this.options.onAction?.(action);
          return false;
        }
        return true;
      });
      const focused =
        this.terminal.textarea === this.host.ownerDocument.activeElement;
      this.terminal.element.style.visibility = "hidden";
      if (focused) this.projection.focus();
    }
    const projected = this.projection;
    const {
      cols: _cols,
      rows: _rows,
      ...options
    } = this.terminal.options as ITerminalOptions & {
      cols: number;
      rows: number;
    };
    projected.options = options;
    const previousCols = projected.cols;
    const previousSelectionText = projected.getSelection();
    projected.resize(this.terminal.cols, this.terminal.rows);
    const buffer = this.terminal.buffer.normal;
    const cursor = buffer.baseY + buffer.cursorY;
    let removed = 0,
      next = 0;
    const pieces: string[] = [];
    this.appliedRanges = [];
    for (const range of ranges) {
      if (
        range.start < next ||
        range.end <= range.start ||
        range.start >= cursor
      )
        continue;
      if (range.start > next)
        pieces.push(
          this.serializer.serialize({
            range: { start: next, end: range.start - 1 },
            excludeModes: true,
            excludeAltBuffer: true,
          }),
        );
      const label = `[folded ${range.end - range.start} rows, exit ${range.block.exitCode ?? "?"}]`;
      pieces.push(
        `\x1b[0m\x1b[2m${label.slice(0, Math.max(1, this.terminal.cols - 1))}\x1b[0m`,
      );
      this.appliedRanges.push({ start: range.start, end: range.end });
      removed += range.end - range.start - 1;
      next = range.end;
    }
    if (next < buffer.length)
      pieces.push(
        this.serializer.serialize({
          range: { start: next, end: buffer.length - 1 },
          excludeModes: true,
          excludeAltBuffer: true,
        }),
      );
    const projectedLines = buffer.length - removed;
    const cursorY = Math.max(
      1,
      cursor - removed - Math.max(0, projectedLines - projected.rows) + 1,
    );
    const mode = this.terminal.modes;
    const modes = `\x1b[?1${mode.applicationCursorKeysMode ? "h" : "l"}\x1b[?66${mode.applicationKeypadMode ? "h" : "l"}\x1b[?2004${mode.bracketedPasteMode ? "h" : "l"}\x1b[4${mode.insertMode ? "h" : "l"}\x1b[?6${mode.originMode ? "h" : "l"}\x1b[?45${mode.reverseWraparoundMode ? "h" : "l"}\x1b[?1004${mode.sendFocusMode ? "h" : "l"}\x1b[?7${mode.wraparoundMode ? "h" : "l"}`;
    const wasAtBottom =
      projected.buffer.active.viewportY === projected.buffer.active.baseY;
    const viewport = projected.buffer.active.viewportY;
    const selection = projected.getSelectionPosition();
    this.rendering = true;
    projected.reset();
    projected.write(
      pieces.join("\r\n") + modes + `\x1b[${cursorY};${buffer.cursorX + 1}H`,
      () => {
        this.rendering = false;
        if (this.disposed || this.projection !== projected) return;
        if (wasAtBottom) projected.scrollToBottom();
        else projected.scrollToLine(viewport);
        if (selection && previousCols === projected.cols) {
          projected.select(
            selection.start.x,
            selection.start.y,
            (selection.end.y - selection.start.y) * projected.cols +
              selection.end.x -
              selection.start.x,
          );
          if (projected.getSelection() !== previousSelectionText)
            projected.clearSelection();
        }
        this.options.onProjectionChange?.({
          host: this.projectionHost!,
          terminal: projected,
          mapRow: this.mapRow,
          sourceRow: this.sourceRow,
        });
        if (this.dirty) this.update();
      },
    );
  }
  private mapRow = (row: number): number | null => {
    let removed = 0;
    for (const range of this.appliedRanges) {
      if (row < range.start) break;
      if (row < range.end) return null;
      removed += range.end - range.start - 1;
    }
    return row - removed;
  };
  private sourceRow = (row: number): number | null => {
    let removed = 0;
    for (const range of this.appliedRanges) {
      const start = range.start - removed;
      if (row < start) break;
      if (row === start) return null;
      removed += range.end - range.start - 1;
    }
    return row + removed;
  };

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.frame);
    this.hideProjection();
    for (const block of this.blocks) {
      block.start.dispose();
      block.end?.dispose();
    }
    this.serializer.dispose();
  }
}
