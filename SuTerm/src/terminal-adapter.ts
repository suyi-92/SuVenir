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
import { installTerminalLinks } from "./terminal-links";

export type TerminalInputOrigin =
  | "input"
  | "paste"
  | "command"
  | "broadcast"
  | "trigger"
  | "protocol"
  | "mouse"
  | "readline-cursor"
  | "transfer"
  | "tmux";

interface XtermCore {
  coreService: {
    decPrivateModes: {
      reverseWraparound: boolean;
    };
    reset(): void;
    triggerDataEvent(data: string, userInput?: boolean): void;
    triggerBinaryEvent(data: string): void;
  };
  coreMouseService: { triggerMouseEvent(event: unknown): boolean };
  _inputHandler?: {
    resetModePrivate?(params: { length: number; params: number[] }): boolean;
  };
  _compositionHelper?: XtermCompositionHelper;
}

/** Enable DECSET 45 (reverse wrap-around) by default and across resets so
 * canonical TTY line discipline (`ICANON` + `ECHOE`, e.g. `read -p`) can
 * backspace (`\b \b`) across soft-wrapped rows without getting stuck at col 0. */
export function enableDefaultReverseWraparound(terminal: Terminal): IDisposable {
  const coreService = (terminal as unknown as { _core?: XtermCore })._core?.coreService;
  if (!coreService?.decPrivateModes || typeof coreService.reset !== "function") {
    throw new Error("终端反向自动换行适配与固定 xterm 版本不匹配。");
  }
  const reset = coreService.reset;
  coreService.decPrivateModes.reverseWraparound = true;
  coreService.reset = () => {
    reset.call(coreService);
    coreService.decPrivateModes.reverseWraparound = true;
  };
  return {
    dispose() {
      coreService.reset = reset;
    },
  };
}

interface XtermCompositionHelper {
  isComposing: boolean;
  _isSendingComposition: boolean;
  _dataAlreadySent: string;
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

const composingInputs = new WeakSet<Element>();
const pressesDuringComposition = new WeakSet<Element>();
const interruptedPresses = new WeakSet<PointerEvent>();

// Windows can send a synthetic end for preedit before Blink delivers the press
// that ended it. Hold only this ambiguous text. All confirmed edits use xterm's
// ordinary path. The next input settles the hold before processing newer text.
function deferCompositionEnd(textarea: HTMLTextAreaElement, editedAtSource: boolean, commit: () => void): AbortController {
  const doc = textarea.ownerDocument;
  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  let sourceFocused = true;
  let focusMovedToControl = false;
  const settle = (release: boolean, leavingWindow = false) => {
    if (controller.signal.aborted) return;
    controller.abort();
    if (!release || !textarea.isConnected) return;
    if (leavingWindow ? !focusMovedToControl : sourceFocused && doc.activeElement === textarea) commit();
  };
  doc.addEventListener("pointerdown", event => {
    const target = event.target;
    const terminal = target instanceof Element ? target.closest(".xterm") : null;
    if (event.button === 2 && terminal) interruptedPresses.add(event);
    settle(event.button !== 2 && terminal !== null && terminal.contains(textarea));
  }, options);
  doc.addEventListener("keydown", event => settle(event.target === textarea && !event.altKey && !event.ctrlKey && !event.metaKey), options);
  for (const name of ["compositionstart", "paste"])
    doc.addEventListener(name, event => settle(event.target === textarea), options);
  doc.addEventListener("beforeinput", event => {
    if (!event.isComposing && event.inputType !== "insertFromComposition") settle(event.target === textarea);
  }, options);
  // Blink can also blur the source before delivering the press. Keep its
  // one-shot pointer guard, but revoke any delivery to a refocused textarea.
  doc.addEventListener("focusout", event => {
    if (event.target !== textarea) return;
    sourceFocused = false;
    if (event.relatedTarget) focusMovedToControl = true;
  }, options);
  doc.defaultView?.addEventListener("blur", () => settle(editedAtSource, true), { signal: controller.signal });
  const expiry = setTimeout(() => settle(true), 250);
  controller.signal.addEventListener("abort", () => clearTimeout(expiry), { once: true });
  return controller;
}

export function isTerminalCompositionPress(event: PointerEvent): boolean {
  const target = event.target;
  if (!(target instanceof Element)) return false;
  const source = target.ownerDocument.activeElement;
  if (source && composingInputs.has(source)) {
    pressesDuringComposition.add(source);
    return true;
  }
  return interruptedPresses.has(event);
}

/** Kept against the pinned xterm 6 implementation. Its public data event drops
 * the user-input flag, and mouse reports also use that flag internally. */
export class TerminalInputAdapter implements IDisposable {
  private readonly core: XtermCore;
  private readonly data: XtermCore["coreService"]["triggerDataEvent"];
  private readonly binary: XtermCore["coreService"]["triggerBinaryEvent"];
  private readonly mouse: XtermCore["coreMouseService"]["triggerMouseEvent"];
  private readonly reverseWraparound: IDisposable;
  private readonly redundantAltScreenExit: IDisposable;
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
    this.reverseWraparound = enableDefaultReverseWraparound(terminal);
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
    // xterm.js 6.0 restores the saved cursor on CSI ? 1049 l even when already
    // on the normal buffer. Tools like Debian `dialog` cancel smcup at startup
    // and emit `CSI rows;1H CSI ? 1049 l` on exit; keep the cursor at the exit
    // position instead of jumping back up into the middle of the dialog.
    this.redundantAltScreenExit = terminal.parser.registerCsiHandler(
      { prefix: "?", final: "l" },
      (params) => {
        if (terminal.buffer.active.type !== "normal") return false;
        if (!params.includes(1049)) return false;
        if (params.every((value) => value === 1049)) return true;
        const remaining = params.filter(
          (value): value is number =>
            typeof value === "number" && value !== 1049,
        );
        if (
          remaining.length > 0 &&
          typeof core._inputHandler?.resetModePrivate === "function"
        ) {
          core._inputHandler.resetModePrivate({
            length: remaining.length,
            params: remaining,
          });
          return true;
        }
        return false;
      },
    );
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
    let trustedPreedit = false;
    let pendingEnd: AbortController | undefined;
    let confirmationRequested = false;
    let confirmationText: string | null = null;
    let localEditText: string | null = null;
    let confirmationExpiry: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;
    const clearConfirmationText = () => {
      clearTimeout(confirmationExpiry);
      confirmationExpiry = undefined;
      confirmationText = null;
      localEditText = null;
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.target !== textarea || !event.isTrusted || !helper.isComposing) return;
      pressesDuringComposition.delete(textarea);
      clearConfirmationText();
      confirmationRequested =
        (event.isComposing || event.keyCode === 229) &&
        !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey &&
        /^(Space|Enter|NumpadEnter|Digit[0-9])$/u.test(event.code) &&
        sourceFocus !== undefined && sourceFocus >= 0 && nativeCompositionFocus() === sourceFocus;
    };
    const onInput = (event: Event) => {
      if (event.target !== textarea || !event.isTrusted) return;
      const requested = confirmationRequested;
      confirmationRequested = false;
      const input = event as InputEvent;
      if (!helper.isComposing || !input.data || (input.inputType !== "insertCompositionText" && input.inputType !== "insertFromComposition")) return;
      clearConfirmationText();
      if (requested) confirmationText = input.data;
      // IME candidate clicks also deliver a final edit, without a keydown.
      // Only recognize it within the source activation and the same edit task.
      if (sourceFocus !== undefined && sourceFocus >= 0) localEditText = input.data;
      // Blink delivers the final edit with compositionend in the same task.
      // A provisional edit must not authorize a later, unrelated end event.
      confirmationExpiry = setTimeout(clearConfirmationText, 0);
    };
    const discard = () => {
      cancelled = true;
      composingInputs.delete(textarea);
      pressesDuringComposition.delete(textarea);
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
    const onStart = (event: CompositionEvent) => { trustedPreedit = event.isTrusted; };
    const onEnd = (event: CompositionEvent) => {
      if (event.target !== textarea || event.isTrusted || !trustedPreedit || !helper.isComposing
        || sourceFocus === undefined || sourceFocus < 0 || nativeCompositionFocus() !== sourceFocus
        || confirmationText !== null && confirmationText === event.data && textarea.value.slice(compositionStart) === event.data) return;
      const activation = sourceFocus;
      const editedAtSource = localEditText !== null && localEditText === event.data && textarea.value.slice(compositionStart) === event.data;
      // Match xterm's deferred slice, including bytes it already sent for a
      // preceding keyboard edit. A later callback must never read a new draft.
      const text = event.data ? textarea.value.slice(compositionStart + helper._dataAlreadySent.length) : "";
      const pressAlreadySeen = pressesDuringComposition.has(textarea);
      pendingEnd?.abort();
      discard();
      if (!pressAlreadySeen) pendingEnd = deferCompositionEnd(textarea, editedAtSource, () => {
        if (text && (editedAtSource || nativeCompositionFocus() === activation)) this.core.coreService.triggerDataEvent(text, true);
      });
    };
    helper.compositionstart = () => {
      cancelled = false;
      sourceFocus = nativeCompositionFocus();
      pendingEnd?.abort();
      composingInputs.add(textarea);
      pressesDuringComposition.delete(textarea);
      compositionStart = textarea.value.length;
      confirmationRequested = false;
      clearConfirmationText();
      start.call(helper);
    };
    helper._finalizeComposition = (waitForPropagation) => {
      composingInputs.delete(textarea);
      pressesDuringComposition.delete(textarea);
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
      pendingEnd?.abort();
      composingInputs.delete(textarea);
      pressesDuringComposition.delete(textarea);
      sourceFocus = undefined;
      confirmationRequested = false;
      clearConfirmationText();
      if (helper.isComposing || helper._isSendingComposition) discard();
    };
    element.addEventListener("keydown", onKey, true);
    element.addEventListener("input", onInput, true);
    element.addEventListener("compositionstart", onStart, true);
    element.addEventListener("compositionend", onEnd, true);
    this.restoreComposition = () => {
      this.discardComposition?.();
      element.removeEventListener("keydown", onKey, true);
      element.removeEventListener("input", onInput, true);
      element.removeEventListener("compositionstart", onStart, true);
      element.removeEventListener("compositionend", onEnd, true);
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
    this.reverseWraparound.dispose();
    this.redundantAltScreenExit.dispose();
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
  private readonly foldedBlocks = new Set<MarkedBlock>();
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
    onLinkError?: (message: string) => void;
  };

  constructor(
    terminal: Terminal,
    host: HTMLElement,
    send: (data: string | Uint8Array, origin: TerminalInputOrigin) => void,
    changed: () => void,
    options: TerminalCommandFolding["options"] = {},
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
      this.foldedBlocks.delete(old);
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
    if (block.folded) this.foldedBlocks.add(block);
    else this.foldedBlocks.delete(block);
    this.update();
    this.changed();
  }

  revealAll(): void {
    for (const block of this.foldedBlocks) block.folded = false;
    this.foldedBlocks.clear();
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
    if (this.disposed || (!this.foldedBlocks.size && !this.projection)) return;
    this.dirty = true;
    if (!this.frame)
      this.frame = requestAnimationFrame(() => {
        this.frame = 0;
        this.render();
      });
  }

  private hideProjection(): void {
    if (!this.projection) return;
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
    const ranges = [];
    for (const block of this.foldedBlocks) {
      if (!block.end || block.start.isDisposed || block.end.isDisposed) {
        this.foldedBlocks.delete(block);
        block.folded = false;
      } else {
        ranges.push({ start: block.start.line, end: block.end.line, block });
      }
    }
    ranges.sort((a, b) => a.start - b.start);
    if (
      !ranges.length ||
      this.terminal.buffer.active.type !== "normal" ||
      this.terminal.modes.mouseTrackingMode !== "none"
    ) {
      this.hideProjection();
      return;
    }
    const {
      cols: _cols,
      rows: _rows,
      linkHandler: _linkHandler,
      ...options
    } = this.terminal.options as ITerminalOptions & {
      cols: number;
      rows: number;
    };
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
        ...options,
        cols: this.terminal.cols,
        rows: this.terminal.rows,
      });
      this.projection.open(this.projectionHost);
      installTerminalLinks(this.projection, this.options.onLinkError);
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
