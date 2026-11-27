import { Terminal, type IDisposable, type IMarker } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { SerializeAddon } from "@xterm/addon-serialize";
import type { Host } from "./hosts";
import { localSshShellLabels, type LocalSshShell, type SessionSource } from "./session-source";
import {
  ackSsh,
  connectSsh,
  decodeSshEventData,
  startLocalShell,
  disconnectSsh,
  resizeSsh,
  sendSshSignal,
  sendSshBreak,
  writeSsh,
  type SshStatus,
} from "./ssh";
import {
  normalizeTerminalPaste,
  resolveTerminalShortcut,
  type TerminalAction,
} from "./terminal-actions";
import {
  defaultTerminalSettings,
  type TerminalSettings,
} from "./workspace-storage";
import {
  resolveTerminalColorScheme,
  resolveTerminalTheme,
  type TerminalColorPreference,
  type TerminalColorScheme,
  type TerminalThemePreset,
} from "./terminal-theme";
import { createTerminalScrollbarVisibility } from "./terminal-scrollbar";
import type { ManagedSession } from "./session-recovery";

import {
  TerminalInputAdapter,
  TerminalCommandFolding,
  isTerminalCompositionPress,
  type TerminalCommandBlock,
  type TerminalInputOrigin,
} from "./terminal-adapter";
import {
  TerminalBytePipeline,
  type TerminalEncoding,
} from "./terminal-protocols";
import { TerminalVtPrefix } from "./terminal-protocols-vt-prefix";
import { readHostEncoding, saveHostEncoding } from "./host-encoding";
import { installTerminalGraphics } from "./terminal-graphics";
import { installTerminalLinks } from "./terminal-links";
import {
  TerminalTransferController,
  NativeTransferFiles,
} from "./terminal-transfer";
import {
  ShellIntegrationSession,
  createShellBinding,
  buildSessionInjection,
  buildSessionDisable,
  type ShellBinding,
  type ShellKind,
  type ShellIntegrationSnapshot,
} from "./shell-integration";
import { loadShellIntegrationScript } from "./shell-scripts";
import { CommandHistoryStore } from "./command-history";
import type { PreparedCommand } from "./command-storage";
import {
  TmuxManagedTerminal,
  type TmuxManagedSnapshot,
} from "./tmux-control-runtime";
import { TmuxControlPrelude } from "./tmux-control";
import { BashReadlineCursor } from "./bash-readline";
import { ReadlinePasteEcho, bracketedPasteText } from "./readline-paste-echo";
import { canRearmShellPrompt, shellEchoFingerprint, visibleShellPrompt,
  type ForegroundShell, type ForegroundShellEvidence } from "./foreground-shell";
import { writeTerminalClipboard } from "./terminal-clipboard";
import { parseOsc52CopyPayload } from "./terminal-osc52";

export interface TerminalInputEvent {
  data: string | Uint8Array;
  origin: TerminalInputOrigin;
  attempt: number;
  paneId?: string;
  localCommandOnly?: boolean;
}
export interface TerminalOutputEvent {
  text: string;
  attempt: number;
  paneId?: string;
}
export type TerminalTransferPicker = <T>(
  operation: () => Promise<T>,
) => Promise<T>;

export interface SessionSnapshot {
  sessionId: string;
  source: SessionSource;
  localShell?: LocalSshShell;
  host: Host;
  status: SshStatus;
  message: string;
  enabled: boolean;
  unreadOutput?: boolean;
  attempt: number;
  commonKeyPath: string | null;
  fontSize: number;
  lineHeight: number;
  scrollback: number;
  colorScheme: TerminalColorPreference;
  phase?:
    | "process"
    | "authenticated"
    | "session-ready"
    | "shared-channel"
    | "transport-lost"
    | "local-command";
  transportId?: string;
  epoch?: string;
  channelId?: string;
  encoding: TerminalEncoding;
  shellKind?: ShellKind;
  knownShellKind?: ShellKind;
  shellVersion?: string;
  shellHookInstalled?: boolean;
  shellIntegration?: ShellIntegrationSnapshot;
  commandBlocks: TerminalCommandBlock[];
  terminalIssue?: string;
  tmux?: TmuxManagedSnapshot;
  recoveryStopped?: boolean;
  effectiveConfig?: Record<string, string[]>;
  securityContext?: string;
  managedSession?: ManagedSession;
  recoveryRecordId?: string;
  recoveryConfigRevision?: string;
  recoverySecurityContext?: string;
}

export interface TerminalSearchOptions {
  caseSensitive?: boolean;
  regex?: boolean;
}

export interface TerminalSearchResult {
  found: boolean;
  error: string | null;
}

const MAX_OUTPUT_BATCH_BYTES = 256 * 1024;
const THROTTLE_BURST_BYTES = 128 * 1024;
const BACKGROUND_TAB_THROTTLE_MS = 240;
const BACKGROUND_TAB_BURST_YIELD_MS = 24;
const UNFOCUSED_WINDOW_THROTTLE_MS = 48;
const UNFOCUSED_WINDOW_BURST_YIELD_MS = 16;
const FOREGROUND_FRAME_BUDGET_MS = 8;

type QueuedOutputItem =
  | {
      kind: "data";
      bytes: Uint8Array;
      raw: boolean;
      origin: "remote" | "localCommand";
      sequence?: number;
      legacyParsed?: Promise<void>;
    }
  | {
      kind: "status";
      status: SshStatus;
      message?: string;
    };

interface ConnectionAttempt {
  backendId: string;
  decoder: TextDecoder;
  raw: boolean;
  controlMode: boolean;
  outputQueue: Promise<void>;
  resolveOutputQueue?: () => void;
  outputItems: QueuedOutputItem[];
  queuedDataBytes: number;
  statusQueuedCount: number;
  outputConsumerRunning: boolean;
  outputThrottleTimer?: ReturnType<typeof setTimeout>;
  outputThrottleDelay: number;
  yieldingFrame: boolean;
  flushImmediate: boolean;
  pipeline?: TerminalBytePipeline;
  transfer?: TerminalTransferController;
  tmux?: TmuxManagedTerminal;
  tmuxPrelude?: TmuxControlPrelude;
  pendingInputBytes: number;
  pendingOutput: number;
  transferDisplay?: Promise<void>;
  inputVersion: number;
  toolbarShellInput?: { version: number; shell: ForegroundShell; process: string };
  shellPromptSubmission?: { marker: IMarker; output: number; identity: string };
  shellPromptEdit?: { marker: IMarker; identity: string; length: number; fingerprint: number };
  started: Promise<void>;
  writeQueue: Promise<void>;
  pendingAck?: number;
  acknowledging?: Promise<void>;
  resizing: boolean;
  pendingResize: { cols: number; rows: number } | null;
  lastResize: { cols: number; rows: number };
  disposed: boolean;
  ended: boolean;
  inputReady: boolean;
  pendingInputs: Array<() => void>;
}
interface PaneShellContext {
  terminal: Terminal;
  folding: TerminalCommandFolding;
  vtPrefix: TerminalVtPrefix;
  vtIssue?: string;
  session?: ShellIntegrationSession;
  detach?: () => void;
  commandId?: string;
  kind?: ShellKind;
  knownKind?: ShellKind;
  hookInstalled?: boolean;
}

function messageText(value: unknown): string {
  const text = value instanceof Error ? value.message : String(value);
  return text.replace(/[\u0000-\u001f\u007f-\u009f]/gu, " ");
}

const sharedGlyphWidths = new Map<
  string,
  { flat: Float32Array; holey: Map<string, number> }
>();

function getSharedGlyphCache(key: string): {
  flat: Float32Array;
  holey: Map<string, number>;
} {
  let entry = sharedGlyphWidths.get(key);
  if (!entry) {
    const flat = new Float32Array(256);
    flat.fill(-9999);
    entry = { flat, holey: new Map() };
    sharedGlyphWidths.set(key, entry);
  }
  return entry;
}

interface BackgroundDrainWaiter {
  shouldBypass: () => boolean;
  grant: (release: () => void) => void;
}
let backgroundDrainActive = false;
const backgroundDrainQueue: BackgroundDrainWaiter[] = [];

function pumpBackgroundDrainQueue(): void {
  for (let i = 0; i < backgroundDrainQueue.length; ) {
    const waiter = backgroundDrainQueue[i]!;
    if (waiter.shouldBypass()) {
      backgroundDrainQueue.splice(i, 1);
      waiter.grant(() => undefined);
    } else {
      i++;
    }
  }
  if (backgroundDrainActive || backgroundDrainQueue.length === 0) return;
  backgroundDrainActive = true;
  const next = backgroundDrainQueue.shift()!;
  let released = false;
  next.grant(() => {
    if (released) return;
    released = true;
    setTimeout(() => {
      backgroundDrainActive = false;
      pumpBackgroundDrainQueue();
    }, 4);
  });
}

function acquireBackgroundDrainSlot(
  shouldBypass: () => boolean,
): Promise<() => void> {
  if (shouldBypass()) return Promise.resolve(() => undefined);
  return new Promise<() => void>((resolve) => {
    backgroundDrainQueue.push({ shouldBypass, grant: resolve });
    pumpBackgroundDrainQueue();
  });
}

/** Owns one logical terminal independently of the React layout that displays it. */
function guardPausedTerminalSelectionRedraw(
  terminal: Terminal,
  element: HTMLElement,
  isVisible: () => boolean,
): () => void {
  const renderService = (
    terminal as unknown as {
      _core?: {
        _renderService?: {
          _isPaused?: boolean;
          _rowCount?: number;
          _isNextRenderRedrawOnly?: boolean;
          _needsFullRefresh?: boolean;
          _needsSelectionRefresh?: boolean;
          _pausedResizeTask?: { flush?: () => void };
          _charSizeService?: { hasValidSize?: boolean; measure?: () => void };
          _coreService?: { decPrivateModes?: { synchronizedOutput?: boolean } };
          _syncOutputHandler?: { flush?: () => void };
          _renderRows?: (start: number, end: number) => void;
          _selectionState?: {
            start: unknown;
            end: unknown;
            columnSelectMode: boolean;
          };
          _renderer?: {
            value?: {
              renderRows?: (start: number, end: number) => void;
            };
          };
          handleBlur?: () => void;
          handleFocus?: () => void;
          handleSelectionChanged?: (
            start: unknown,
            end: unknown,
            columnSelectMode: boolean,
          ) => void;
        };
      };
    }
  )._core?._renderService;
  if (!renderService) {
    return () => undefined;
  }
  const isHidden = () => !isVisible() || Boolean(renderService._isPaused);
  let fontMutatedWhileHidden = false;
  let originalRenderRowsRef: ((start: number, end: number) => void) | undefined;
  let originalSelectionRef:
    | ((start: unknown, end: unknown, columnSelectMode: boolean) => void)
    | undefined;

  const patchRenderer = () => {
    const renderer = renderService._renderer?.value as
      | {
          renderRows?: (start: number, end: number) => void;
          _widthCache?: {
            _flat?: Float32Array;
            _holey?: Map<string, number>;
            _font?: string;
            _fontSize?: number;
            _weight?: string | number;
            _weightBold?: string | number;
            setFont?: (
              font: string,
              fontSize: number,
              weight: string | number,
              weightBold: string | number,
            ) => void;
            clear?: () => void;
            __sutermShared?: boolean;
          };
          __sutermGuarded?: boolean;
        }
      | undefined;
    if (!renderer) {
      return;
    }
    const widthCache = renderer._widthCache;
    if (
      widthCache &&
      !widthCache.__sutermShared &&
      typeof widthCache.setFont === "function" &&
      typeof widthCache.clear === "function"
    ) {
      widthCache.__sutermShared = true;
      let inSetFont = false;
      let boundKey = "";
      const computeKey = () => {
        if (!widthCache._font || !widthCache._fontSize) return "";
        const dpr =
          typeof globalThis.devicePixelRatio === "number"
            ? globalThis.devicePixelRatio
            : 1;
        return `${widthCache._font}\0${widthCache._fontSize}\0${String(widthCache._weight ?? "")}\0${String(widthCache._weightBold ?? "")}\0${dpr}`;
      };
      const bindShared = () => {
        const key = computeKey();
        if (!key) return;
        const shared = getSharedGlyphCache(key);
        boundKey = key;
        widthCache._flat = shared.flat;
        widthCache._holey = shared.holey;
      };
      const originalSetFont = widthCache.setFont.bind(widthCache);
      widthCache.setFont = (font, fontSize, weight, weightBold) => {
        if (isHidden()) fontMutatedWhileHidden = true;
        inSetFont = true;
        // Detach from the previous font size's shared array before originalSetFont calls this.clear().
        widthCache._flat = new Float32Array(256);
        widthCache._holey = new Map();
        try {
          originalSetFont(font, fontSize, weight, weightBold);
        } finally {
          inSetFont = false;
        }
        bindShared();
      };
      const originalClear = widthCache.clear.bind(widthCache);
      widthCache.clear = () => {
        if (inSetFont) {
          originalClear();
          return;
        }
        const key = computeKey();
        widthCache._flat = new Float32Array(256);
        widthCache._holey = new Map();
        originalClear();
        if (!key) return;
        const shared = getSharedGlyphCache(key);
        if (key === boundKey && !isHidden()) {
          shared.flat.fill(-9999);
          shared.holey.clear();
        }
        boundKey = key;
        widthCache._flat = shared.flat;
        widthCache._holey = shared.holey;
      };
      bindShared();
    }
    if (renderer.__sutermGuarded || typeof renderer.renderRows !== "function") {
      return;
    }
    const originalRenderRows = renderer.renderRows.bind(renderer);
    originalRenderRowsRef = originalRenderRows;
    renderer.__sutermGuarded = true;
    renderer.renderRows = (start: number, end: number) => {
      if (isHidden()) {
        renderService._needsFullRefresh = true;
        return;
      }
      originalRenderRows(start, end);
    };
  };
  patchRenderer();

  if (typeof renderService.handleBlur === "function") {
    const originalBlur = renderService.handleBlur.bind(renderService);
    renderService.handleBlur = () => {
      if (isHidden()) {
        element.querySelector(".xterm-rows")?.classList.remove("xterm-focus");
        renderService._needsFullRefresh = true;
        return;
      }
      originalBlur();
    };
  }

  if (typeof renderService.handleFocus === "function") {
    const originalFocus = renderService.handleFocus.bind(renderService);
    renderService.handleFocus = () => {
      if (isHidden()) {
        element.querySelector(".xterm-rows")?.classList.add("xterm-focus");
        renderService._needsFullRefresh = true;
        return;
      }
      originalFocus();
    };
  }

  if (typeof renderService.handleSelectionChanged === "function") {
    const originalSelection =
      renderService.handleSelectionChanged.bind(renderService);
    originalSelectionRef = originalSelection;
    renderService.handleSelectionChanged = (start, end, columnSelectMode) => {
      if (isHidden()) {
        if (renderService._selectionState) {
          renderService._selectionState.start = start;
          renderService._selectionState.end = end;
          renderService._selectionState.columnSelectMode = columnSelectMode;
        }
        renderService._needsSelectionRefresh = true;
        renderService._needsFullRefresh = true;
        return;
      }
      originalSelection(start, end, columnSelectMode);
    };
  }

  return () => {
    patchRenderer();
    element
      .querySelector(".xterm-rows")
      ?.classList.toggle(
        "xterm-focus",
        element.ownerDocument.activeElement === terminal.textarea,
      );
    if (!isVisible() || !renderService._needsFullRefresh) return;
    if (element.getBoundingClientRect().width > 0) {
      renderService._isPaused = false;
      if (
        renderService._charSizeService &&
        (!renderService._charSizeService.hasValidSize || fontMutatedWhileHidden)
      ) {
        renderService._charSizeService.measure?.();
      }
      if (fontMutatedWhileHidden) {
        fontMutatedWhileHidden = false;
        (
          renderService._renderer?.value as
            | { _setDefaultSpacing?: () => void }
            | undefined
        )?._setDefaultSpacing?.();
      }
      renderService._pausedResizeTask?.flush?.();
      renderService._needsFullRefresh = false;
      if (typeof renderService._renderRows === "function") {
        if (!renderService._coreService?.decPrivateModes?.synchronizedOutput) {
          renderService._syncOutputHandler?.flush?.();
        }
        renderService._isNextRenderRedrawOnly = false;
        const lastRow = Math.max(
          0,
          (renderService._rowCount ?? terminal.rows) - 1,
        );
        renderService._renderRows(0, lastRow);
      } else {
        if (
          renderService._needsSelectionRefresh &&
          renderService._selectionState &&
          originalSelectionRef
        ) {
          renderService._needsSelectionRefresh = false;
          originalSelectionRef(
            renderService._selectionState.start,
            renderService._selectionState.end,
            renderService._selectionState.columnSelectMode,
          );
        }
        if (originalRenderRowsRef) {
          originalRenderRowsRef(0, Math.max(0, terminal.rows - 1));
        } else {
          terminal.refresh(0, Math.max(0, terminal.rows - 1));
        }
      }
      return;
    }
    if (!renderService._isPaused) {
      renderService._needsFullRefresh = false;
      terminal.refresh(0, Math.max(0, terminal.rows - 1));
    }
  };
}

export class SessionRuntime {
  private readonly terminal: Terminal;
  private readonly readline: BashReadlineCursor;
  private readonly pasteEcho = new ReadlinePasteEcho(text => {
    if (!this.disposed) void this.writeDisplayedOutput(text);
  });
  private readonly inputAdapter: TerminalInputAdapter;
  private readonly vtPrefix = new TerminalVtPrefix();
  private vtIssue: string | undefined;
  private readonly folding: TerminalCommandFolding;
  private graphics: ReturnType<typeof installTerminalGraphics> | undefined;
  private shellSession: ShellIntegrationSession | undefined;
  private shellDetach: (() => void) | undefined;
  private shellCommandId: string | undefined;
  private readonly outputListeners = new Set<
    (event: TerminalOutputEvent) => void
  >();
  private readonly inputListeners = new Set<
    (event: TerminalInputEvent) => void
  >();
  private readonly resizeListeners = new Set<
    (size: { cols: number; rows: number; paneId?: string }) => void
  >();
  private readonly recordingSerializers = new WeakMap<
    Terminal,
    SerializeAddon
  >();
  private readonly fitAddon = new FitAddon();
  private readonly searchAddon = new SearchAddon();
  private flushPausedSelectionRedraw: () => void = () => undefined;
  private readonly scrollbarVisibility: ReturnType<
    typeof createTerminalScrollbarVisibility
  >;
  private readonly element = document.createElement("div");
  private readonly observer: ResizeObserver;
  private readonly input: IDisposable;
  private readonly binaryInput: IDisposable;
  private readonly readlineScroll: IDisposable;
  private readonly listeners = new Set<() => void>();
  private snapshot: SessionSnapshot;
  private connection: ConnectionAttempt | null = null;
  private disposed = false;
  private opened = false;
  private visible = true;
  private windowFocused =
    typeof document !== "undefined" && typeof document.hasFocus === "function"
      ? document.hasFocus()
      : true;
  private replayingOutput = false;
  private fitFrame = 0;
  private fitTimer: ReturnType<typeof setTimeout> | undefined;
  private fitRequestVersion = 0;
  private fitPendingVersion: number | undefined;
  private fitDeferred = false;
  private outputVersion = 0;
  private readlinePress: { pointerId: number; x: number; y: number; screen: HTMLElement; bounds: DOMRect; output: number; input: number;
    connection: ConnectionAttempt; generation: string } | undefined;
  private resizeSuspended = false;
  private selectionFrame = 0;
  private selecting = false;
  private columnSelection = false;
  private composing = false;
  private skipRightClick = false;
  private focusCallback: (() => void) | null = null;
  private attachment: object | null = null;
  private lastSnippetId: string | null = null;
  private actionHandler: ((action: TerminalAction) => void) | null = null;
  private pasteHandler: ((text: string, paneId?: string) => void) | null = null;
  private activeSearch: {
    query: string;
    options: TerminalSearchOptions;
  } | null = null;
  private defaultFontSize: number;
  private interfaceTheme: TerminalColorScheme;
  private themePreset: TerminalThemePreset;
  private readonly paneShells = new Map<string, PaneShellContext>();
  private shellHookInstalled = false;
  private readonly transferPickers = new Map<
    string,
    {
      picker: TerminalTransferPicker;
      expires: number;
      commandAccepted: boolean;
    }
  >();
  private defaultTransferPicker: TerminalTransferPicker = (operation) =>
    operation();

  constructor(
    readonly sessionId: string,
    host: Host,
    commonKeyPath: string | null,
    settings: TerminalSettings = defaultTerminalSettings,
    defaultFontSize = settings.fontSize,
    interfaceTheme: TerminalColorScheme = "dark",
    recovery?: {
      managedSession: ManagedSession;
      recordId: string;
      expectedConfigRevision?: string;
    },
    private readonly history?: CommandHistoryStore,
    source: SessionSource = "saved-ssh",
    localShell?: LocalSshShell,
    themePreset: TerminalThemePreset = "paper",
  ) {
    this.defaultFontSize = defaultFontSize;
    this.interfaceTheme = interfaceTheme;
    this.themePreset = themePreset;
    this.snapshot = {
      sessionId,
      source,
      localShell,
      host: { ...host },
      commonKeyPath,
      status: "disconnected",
      message: "工作区已恢复，点击重新连接。",
      enabled: false,
      attempt: -1,
      encoding: source === "saved-ssh" ? this.readEncoding(host.id) : "utf-8",
      commandBlocks: [],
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
      theme: {
        ...resolveTerminalTheme(
          resolveTerminalColorScheme(settings.colorScheme, interfaceTheme),
          themePreset,
        ),
      },
    });
    this.inputAdapter = new TerminalInputAdapter(this.terminal);
    this.readline = new BashReadlineCursor(this.terminal);
    this.folding = new TerminalCommandFolding(
      this.terminal,
      this.element,
      (data, origin) => {
        this.send(data, origin, !!(this.connection?.raw && this.connection.controlMode));
      },
      () => this.update({ commandBlocks: this.folding.getSnapshot() }),
      {
        onAction: (action) => this.actionHandler?.(action),
        onProjectionChange: (projection) =>
          this.graphics?.setProjection(projection),
        onLinkError: (message) => this.update({ terminalIssue: message }),
      },
    );
    this.terminal.parser.registerOscHandler(
      777,
      (payload) => this.shellSession?.acceptOsc(payload) ?? false,
    );
    this.terminal.parser.registerOscHandler(52, (payload) => {
      if (
        this.disposed ||
        this.replayingOutput ||
        !this.connection ||
        !this.isCurrent(this.connection)
      ) {
        return true;
      }
      const text = parseOsc52CopyPayload(payload);
      if (text !== null) {
        void writeTerminalClipboard(text).catch(() => {
          this.update({ terminalIssue: "终端剪贴板同步失败，请手动选中复制。" });
        });
      }
      return true;
    });
    this.terminal.loadAddon(this.fitAddon);
    this.terminal.loadAddon(this.searchAddon);
    this.scrollbarVisibility = createTerminalScrollbarVisibility(
      this.element,
      this.terminal,
    );
    this.terminal.attachCustomKeyEventHandler((event) => {
      if (this.composing) return true;
      const action = resolveTerminalShortcut(
        event,
        this.folding.displayed.hasSelection(),
      );
      if (!action) return true;
      event.preventDefault();
      // xterm calls the handler for keydown, keypress and keyup. Only the first
      // event dispatches an action, while all matching events stay off the wire.
      if (event.type === "keydown") this.actionHandler?.(action);
      return false;
    });
    this.input = this.terminal.onData((data) => {
      this.terminal.clearSelection();
      this.send(data, this.inputAdapter.origin, !!(this.connection?.raw && this.connection.controlMode));
    });
    this.binaryInput = this.terminal.onBinary((data) => {
      this.send(
        Uint8Array.from(data, (character) => character.charCodeAt(0)),
        this.inputAdapter.origin,
        !!(this.connection?.raw && this.connection.controlMode),
      );
    });
    this.readlineScroll = this.terminal.onScroll(() => { this.readlinePress = undefined; });
    this.element.addEventListener("focusin", this.onFocus);
    this.element.addEventListener("compositionstart", this.beginComposition);
    this.element.addEventListener("compositionend", this.endComposition);
    this.element.addEventListener("focusout", this.endComposition);
    this.element.addEventListener("pointerdown", this.beginRightClick, true);
    this.element.addEventListener("pointerdown", this.beginReadlineClick, true);
    this.element.addEventListener("click", this.finishReadlineClick);
    this.element.ownerDocument.addEventListener("pointermove", this.cancelDraggedReadlineClick, true);
    this.element.ownerDocument.addEventListener("pointercancel", this.cancelDraggedReadlineClick, true);
    this.element.addEventListener("mousedown", this.beginSelection, true);
    for (const event of ["mousedown", "mouseup", "mousemove", "auxclick"] as const)
      this.element.addEventListener(event, this.blockRemoteRightButton, true);
    this.element.addEventListener("contextmenu", this.rightClickClipboard, true);
    this.element.addEventListener("paste", this.onPaste, true);
    this.element.ownerDocument.addEventListener("mouseup", this.endSelection);
    this.element.ownerDocument.addEventListener(
      "pointerdown",
      this.clearOutsideSelection,
      true,
    );
    this.element.ownerDocument.addEventListener(
      "visibilitychange",
      this.onDocumentVisibilityChange,
    );
    const view = this.element.ownerDocument.defaultView;
    view?.addEventListener("blur", this.onWindowBlur);
    view?.addEventListener("focus", this.onWindowFocus);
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

  setPasteHandler(handler: (text: string, paneId?: string) => void): () => void {
    this.pasteHandler = handler;
    return () => {
      if (this.pasteHandler === handler) this.pasteHandler = null;
    };
  }

  hasSelection(): boolean {
    return !this.disposed && this.displayedTerminal().hasSelection();
  }

  getSelection(): string {
    return this.disposed ? "" : this.displayedTerminal().getSelection();
  }

  async copySelected(clearAfterCopy = false): Promise<boolean> {
    if (this.disposed) return false;
    const terminal = this.displayedTerminal();
    const text = terminal.getSelection();
    if (!text) return false;
    await writeTerminalClipboard(text);
    if (clearAfterCopy && !this.disposed && this.displayedTerminal() === terminal && terminal.getSelection() === text)
      terminal.clearSelection();
    return true;
  }

  pasteText(text: string, expectedAttempt = this.snapshot.attempt, paneId = this.tmux?.getSnapshot().activePaneId ?? null): boolean {
    const connection = this.connection;
    if (
      !connection ||
      !this.isCurrent(connection) ||
      expectedAttempt !== this.snapshot.attempt ||
      (this.snapshot.status !== "connected" &&
        this.snapshot.phase !== "local-command")
    )
      return false;
    if (connection.raw && connection.controlMode && !connection.tmux && this.snapshot.status === "connected") return false;
    if (connection.tmux) {
      return paneId !== null && connection.tmux.paste(text, paneId);
    }
    if (!connection.inputReady) {
      connection.pendingInputs.push(() =>
        this.inputAdapter.run("paste", () =>
          this.terminal.paste(normalizeTerminalPaste(text)),
        ),
      );
      return true;
    }
    // xterm owns newline normalization and bracketed-paste framing. The onData
    // path then uses the same ordered, cancellable queue as raw keyboard input.
    this.inputAdapter.run("paste", () =>
      this.terminal.paste(normalizeTerminalPaste(text)),
    );
    return true;
  }

  search(
    query: string,
    options: TerminalSearchOptions = {},
    direction: "next" | "previous" = "next",
  ): TerminalSearchResult {
    if (this.disposed || !this.opened) return { found: false, error: null };
    if (!query) {
      this.clearSearch();
      return { found: false, error: null };
    }
    if (this.connection?.tmux) {
      this.activePaneShell()?.folding.revealAll();
      return this.connection.tmux.search(query, options, direction);
    }
    try {
      this.folding.revealAll();
      // Validate before the addon uses the expression so malformed patterns do
      // not escape the action and leave the search UI in a stale success state.
      if (options.regex) new RegExp(query, options.caseSensitive ? "g" : "gi");
      this.activeSearch = { query, options: { ...options } };
      const found =
        direction === "previous"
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
    this.connection?.tmux?.clearSearch();
    this.searchAddon.clearDecorations();
    this.terminal.clearSelection();
  }

  adjustFontSize(delta: number): number {
    if (this.disposed || !Number.isFinite(delta)) return this.snapshot.fontSize;
    const fontSize = Math.min(
      24,
      Math.max(10, Math.round(this.snapshot.fontSize + delta)),
    );
    if (fontSize !== this.snapshot.fontSize) {
      this.terminal.options.fontSize = fontSize;
      this.connection?.tmux?.setTerminalOptions({ fontSize });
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
    const fontSize = preserveFontSize
      ? this.snapshot.fontSize
      : settings.fontSize;
    this.terminal.options.fontSize = fontSize;
    this.terminal.options.lineHeight = settings.lineHeight;
    this.terminal.options.scrollback = settings.scrollback;
    this.connection?.tmux?.setTerminalOptions({
      fontSize,
      lineHeight: settings.lineHeight,
      scrollback: settings.scrollback,
    });
    this.update({
      ...settings,
      fontSize,
      colorScheme: settings.colorScheme ?? "follow",
    });
    this.applyTheme();
    this.fit();
  }

  setInterfaceTheme(theme: TerminalColorScheme, preset?: TerminalThemePreset): void {
    const nextPreset = preset ?? this.themePreset;
    if (this.disposed || (this.interfaceTheme === theme && this.themePreset === nextPreset)) return;
    const presetChanged = this.themePreset !== nextPreset;
    this.interfaceTheme = theme;
    this.themePreset = nextPreset;
    if (presetChanged || (this.snapshot.colorScheme ?? "follow") === "follow") this.applyTheme();
  }

  private applyTheme(): void {
    const colorScheme = resolveTerminalColorScheme(
      this.snapshot.colorScheme,
      this.interfaceTheme,
    );
    const palette = resolveTerminalTheme(colorScheme, this.themePreset);
    this.terminal.options.theme = { ...palette };
    this.connection?.tmux?.setTerminalOptions({
      theme: { ...palette },
    });
  }

  updateRestoredHost(host: Host): void {
    if (this.disposed || this.snapshot.source !== "saved-ssh" || this.snapshot.enabled || this.snapshot.attempt >= 0)
      return;
    if (JSON.stringify(this.snapshot.host) === JSON.stringify(host)) return;
    this.update({ host: { ...host } });
    this.updateLabel();
  }

  adoptSavedHost(host: Host): void {
    if (this.snapshot.source !== "temporary-ssh" || this.snapshot.host.id !== host.id) return;
    // Authentication and transport details describe the running attempt. Only
    // adopt the saved display metadata until an explicit reconnect loads it.
    this.update({ source: "saved-ssh", host: { ...this.snapshot.host, name: host.name, group: host.group, note: host.note } });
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
      this.flushPausedSelectionRedraw = guardPausedTerminalSelectionRedraw(
        terminal,
        element,
        () => this.visible,
      );
      installTerminalLinks(terminal, (message) => this.update({ terminalIssue: message }));
      this.inputAdapter.bindComposition();
      this.graphics = installTerminalGraphics(terminal, {
        sendRaw: (bytes) => {
          this.send(bytes, "protocol", !!(this.connection?.raw && this.connection.controlMode));
        },
        onError: (message) => this.update({ terminalIssue: message }),
      });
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

  clearUnread(): void {
    if (this.disposed || !this.snapshot.unreadOutput) return;
    this.update({ unreadOutput: false });
  }

  setVisible(visible: boolean): void {
    if (this.disposed) return;
    this.visible = visible;
    this.scrollbarVisibility.setVisible(visible);
    if (visible) {
      if (this.snapshot.unreadOutput) this.update({ unreadOutput: false });
      this.flushPausedSelectionRedraw();
      this.wakeThrottledOutput(this.connection, true);
      this.fit();
    } else {
      this.cancelFit();
      if (this.terminal.hasSelection()) {
        this.terminal.clearSelection();
      }
    }
  }

  fitToContainer(): void {
    this.cancelFit();
    if (
      this.disposed ||
      this.resizeSuspended ||
      !this.opened ||
      !this.element.isConnected
    )
      return;
    // Coalesce initial layout and adjacent gestures, including fits requested
    // before the backend's ConPTY metadata arrives. Its repaint is asynchronous.
    this.fitTimer = setTimeout(() => {
      this.fitTimer = undefined;
      this.flushAndFit();
    }, 100);
  }

  private flushAndFit(requestVersion = this.fitRequestVersion, retries = 0): void {
    if (
      this.disposed ||
      this.resizeSuspended ||
      this.fitPendingVersion === requestVersion
    )
      return;
    this.fitPendingVersion = requestVersion;
    const outputVersion = this.outputVersion;
    // xterm 6 writes asynchronously. Parse all previously received VT at its
    // existing dimensions before fitting, including output received in flight.
    this.terminal.write("", () => {
      if (this.fitPendingVersion === requestVersion)
        this.fitPendingVersion = undefined;
      if (
        this.disposed ||
        this.resizeSuspended ||
        requestVersion !== this.fitRequestVersion
      )
        return;
      if (outputVersion !== this.outputVersion && retries < 2)
        this.flushAndFit(requestVersion, retries + 1);
      else this.applyFit();
    });
  }

  private applyFit(): void {
    if (
      this.disposed ||
      this.resizeSuspended ||
      !this.opened ||
      !this.element.isConnected
    )
      return;
    if (
      this.terminal.options.windowsPty?.backend === "conpty" &&
      this.connection?.resizing
    ) {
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
    if (
      this.activeSearch &&
      !this.terminal.hasSelection() &&
      (cols !== this.terminal.cols || rows !== this.terminal.rows)
    ) {
      this.searchAddon.findNext(this.activeSearch.query, {
        ...this.activeSearch.options,
        incremental: true,
      });
    }
    this.folding.update();
    for (const listener of this.resizeListeners)
      listener({ cols: this.terminal.cols, rows: this.terminal.rows });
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
    if (
      !range ||
      !text ||
      this.activeSearch ||
      this.columnSelection ||
      this.selecting ||
      buffer.type !== "normal" ||
      dimensions?.cols !== cols ||
      dimensions.rows === rows ||
      range.start.y < 0 ||
      lastRow >= buffer.length ||
      lastRow < range.start.y
    ) {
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
      if (
        !start ||
        !end ||
        start.isDisposed ||
        end.isDisposed ||
        start.line !== range.start.y ||
        end.line !== lastRow ||
        this.disposed ||
        requestVersion !== this.fitRequestVersion ||
        terminal.buffer.active !== buffer ||
        terminal.cols !== cols ||
        terminal.rows === rows ||
        lastRow >= buffer.length ||
        terminal.hasSelection()
      )
        return;
      terminal.select(
        range.start.x,
        range.start.y,
        (range.end.y - range.start.y) * cols + range.end.x - range.start.x,
      );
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
    if (bounds.width > 0 && bounds.height > 0) this.displayedTerminal().focus();
  }

  sendSnippet(requestId: string, text: string): void {
    if (this.disposed || requestId === this.lastSnippetId) return;
    this.lastSnippetId = requestId;
    // A remounted view can replay its effect, but each user request is sent once.
    this.send(text.replace(/[\r\n\u0000-\u001f\u007f]/gu, ""), "command");
    this.focus();
  }

  reconnect(host: Host, commonKeyPath: string | null): void {
    if (this.disposed) return;
    this.cancelConnection();
    const managedSession = this.snapshot.managedSession
      ? { ...this.snapshot.managedSession, controlMode: true }
      : undefined;
    const connection: ConnectionAttempt = {
      backendId: `${this.sessionId}-${crypto.randomUUID()}`,
      decoder: new TextDecoder(),
      raw: false,
      controlMode: !!managedSession?.controlMode,
      outputQueue: Promise.resolve(),
      outputItems: [],
      queuedDataBytes: 0,
      statusQueuedCount: 0,
      outputConsumerRunning: false,
      outputThrottleDelay: 0,
      yieldingFrame: false,
      flushImmediate: false,
      started: Promise.resolve(),
      writeQueue: Promise.resolve(),
      pendingInputBytes: 0,
      pendingOutput: 0,
      inputVersion: 0,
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
      recoveryStopped: false,
      attempt: this.snapshot.attempt + 1,
      phase: undefined,
      transportId: undefined,
      epoch: undefined,
      channelId: undefined,
      effectiveConfig: undefined,
      securityContext: undefined,
      shellIntegration: undefined,
      shellHookInstalled: false,
      shellKind: this.snapshot.source === "local-powershell"
        ? this.snapshot.localShell === "cmd" ? undefined : this.snapshot.localShell === "gitBash" ? "bash" : "powershell"
        : undefined,
      knownShellKind: undefined,
      shellVersion: undefined,
      terminalIssue: undefined,
      tmux: undefined,
      managedSession: managedSession
        ? { ...managedSession, action: "attach" }
        : undefined,
    });
    this.updateLabel();
    this.terminal.clearSelection();
    // Restore modes left by a lost vim/tmux session while retaining scrollback.
    // Keep input disabled until all queued output from the previous connection
    // has parsed. Its asynchronous terminal-query replies must never reach the
    // replacement backend. New output is queued after this reset barrier.
    // DECSC protects a normal-screen cursor from 1049l's unconditional restore.
    this.terminal.write(
      "\u0018\u001b7\u001b[?1049l\u001b[?1000;1002;1003;1004;1005;1006;1015;1016l\u001b[!p",
      () => {
        if (!this.isCurrent(connection)) return;
        connection.inputReady = true;
        this.terminal.options.disableStdin =
          this.snapshot.status !== "connected" &&
          this.snapshot.phase !== "local-command";
        connection.tmux?.setInputEnabled(this.snapshot.status === "connected");
        // Drain accepted inputs synchronously before parsing replacement output
        // can yield to newer keyboard, paste or snippet actions.
        for (const input of connection.pendingInputs.splice(0)) input();
      },
    );
    const separator = this.snapshot.attempt === 0 ? "" : "\r\n";
    const local = this.snapshot.source === "local-powershell";
    const localShell = this.snapshot.localShell;
    const address = host.address.includes(":") ? `[${messageText(host.address)}]` : messageText(host.address);
    const destination = `${host.user && !host.useConfigUser ? messageText(host.user) + "@" : ""}${address}${host.useConfigPort ? "" : ":" + host.port}`;
    const client = localShell ? `使用本地 ${localSshShellLabels[localShell]} ` : "";
    this.terminal.writeln(local ? `${separator}[正在启动${host.name}]` : `${separator}[${client}正在连接 ${destination}]`);
    const start = local ? startLocalShell : connectSsh;
    connection.started = start({
      sessionId: connection.backendId,
      host: { ...host },
      commonKeyPath,
      managedSession,
      localShell,
      expectedConfigRevision: this.snapshot.recoveryConfigRevision ?? (localShell ? host.targetRevision : undefined),
      expectedSecurityContext: this.snapshot.recoverySecurityContext,
      cols: this.terminal.cols,
      rows: this.terminal.rows,
      onEvent: (event) => {
        if (!this.isCurrent(connection)) return;
        if (event.type === "localShellInfo") {
          if (local) this.update({ shellVersion: event.shellVersion });
        } else if (event.type === "transport") {
          connection.raw = true;
          this.terminal.options.windowsPty = undefined;
          this.update({
            transportId: event.transportId,
            epoch: event.epoch,
            channelId: String(event.channelId),
            effectiveConfig: event.effectiveConfig,
            securityContext:
              "securityContext" in event &&
              typeof event.securityContext === "string"
                ? event.securityContext
                : undefined,
          });
          this.setupPipeline(connection);
          if (managedSession?.controlMode)
            connection.tmuxPrelude = new TmuxControlPrelude();
        } else if (event.type === "data") {
          let bytes: Uint8Array;
          try {
            bytes = decodeSshEventData(event);
          } catch (error) {
            this.fail(connection, error);
            return;
          }
          this.outputVersion++;
          connection.pendingOutput++;
          const rawAtArrival = connection.raw;
          const origin = event.origin === "localCommand" ? "localCommand" : "remote";
          if (!rawAtArrival && origin === "localCommand") this.pasteEcho.release();
          if (!this.visible && !this.snapshot.unreadOutput && bytes.length && !connection.tmuxPrelude) {
            this.update({ unreadOutput: true });
          }
          // Legacy ConPTY delivery is committed to xterm synchronously, so a
          // reconnect reset stays behind already accepted VT and its queries.
          const legacyParsed = !rawAtArrival
            ? this.writeOutput(
                connection.decoder.decode(bytes, {
                  stream: true,
                }),
              )
            : undefined;
          this.enqueueOutputItem(connection, {
            kind: "data",
            bytes,
            raw: rawAtArrival,
            origin,
            sequence: event.sequence,
            legacyParsed,
          });
        } else {
          if (event.phase) this.update({ phase: event.phase });
          if (event.windowsPty)
            this.terminal.options.windowsPty = { ...event.windowsPty };
          if (event.status !== "error" && event.status !== "disconnected") {
            this.update({ status: event.status, message: event.message ?? "" });
            this.terminal.options.disableStdin =
              !connection.inputReady ||
              (connection.raw && connection.controlMode && event.status === "connected") ||
              (event.status !== "connected" &&
                this.snapshot.phase !== "local-command");
          }
          this.enqueueOutputItem(connection, {
            kind: "status",
            status: event.status,
            message: event.message,
          });
        }
      },
    });
    void connection.started
      .then(() => {
        if (connection.disposed) return disconnectSsh(connection.backendId);
        this.resize(connection);
      })
      .catch((error: unknown) => this.fail(connection, error));
    this.fit();
  }

  disconnect(): void {
    if (this.disposed) return;
    this.cancelConnection();
    this.update({
      enabled: false,
      recoveryStopped: true,
      status: "disconnected",
      message: "",
      shellIntegration: undefined,
      shellHookInstalled: false,
    });
    this.fit();
  }
  configureRecovery(
    managedSession: ManagedSession,
    recordId: string,
    expectedConfigRevision?: string,
    expectedSecurityContext?: string,
  ): void {
    this.update({
      managedSession: { ...managedSession },
      recoveryRecordId: recordId,
      recoveryConfigRevision: expectedConfigRevision,
      recoverySecurityContext: expectedSecurityContext,
    });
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
    this.element.removeEventListener("pointerdown", this.beginRightClick, true);
    this.element.removeEventListener("pointerdown", this.beginReadlineClick, true);
    this.element.removeEventListener("click", this.finishReadlineClick);
    this.element.ownerDocument.removeEventListener("pointermove", this.cancelDraggedReadlineClick, true);
    this.element.ownerDocument.removeEventListener("pointercancel", this.cancelDraggedReadlineClick, true);
    this.element.removeEventListener("mousedown", this.beginSelection, true);
    for (const event of ["mousedown", "mouseup", "mousemove", "auxclick"] as const)
      this.element.removeEventListener(event, this.blockRemoteRightButton, true);
    this.element.removeEventListener("contextmenu", this.rightClickClipboard, true);
    this.element.removeEventListener("paste", this.onPaste, true);
    this.element.ownerDocument.removeEventListener(
      "mouseup",
      this.endSelection,
    );
    this.element.ownerDocument.removeEventListener(
      "pointerdown",
      this.clearOutsideSelection,
      true,
    );
    this.element.ownerDocument.removeEventListener(
      "visibilitychange",
      this.onDocumentVisibilityChange,
    );
    const view = this.element.ownerDocument.defaultView;
    view?.removeEventListener("blur", this.onWindowBlur);
    view?.removeEventListener("focus", this.onWindowFocus);
    this.shellDetach?.();
    this.shellSession?.dispose();
    this.graphics?.dispose();
    this.folding.dispose();
    this.inputAdapter.dispose();
    this.outputListeners.clear();
    this.inputListeners.clear();
    this.resizeListeners.clear();
    this.input.dispose();
    this.binaryInput.dispose();
    this.readlineScroll.dispose();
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
    const label = `${this.snapshot.host.name}${this.snapshot.source === "local-powershell" ? "" : " SSH"} 终端`;
    this.element.setAttribute("aria-label", label);
    this.terminal.textarea?.setAttribute("aria-label", label);
  }

  private isCurrent(connection: ConnectionAttempt): boolean {
    return (
      !this.disposed &&
      this.connection === connection &&
      !connection.disposed &&
      !connection.ended
    );
  }

  private report(
    connection: ConnectionAttempt,
    status: SshStatus,
    message = "",
  ): void {
    if (!this.isCurrent(connection)) return;
    if (message.includes("[SUTERM_CONSUMER_CANCELLED]"))
      this.update({ recoveryStopped: true });
    connection.ended = status === "disconnected" || status === "error";
    if (connection.ended) {
      this.pasteEcho.release();
      this.readlinePress = undefined;
      this.readline.reset();
      connection.pendingInputs.length = 0;
      connection.tmuxPrelude?.clear();
      connection.tmuxPrelude = undefined;
      connection.pipeline?.dispose();
      connection.tmux?.stop();
      for (const context of this.paneShells.values()) {
        context.detach?.();
        context.detach = undefined;
        context.session?.dispose();
        context.session = undefined;
      }
      this.shellDetach?.();
      this.shellDetach = undefined;
      this.shellSession?.dispose();
      this.shellSession = undefined;
      this.graphics?.reset();
      this.shellHookInstalled = false;
      this.update({ shellIntegration: undefined, shellHookInstalled: false });
    }
    this.terminal.options.disableStdin =
      connection.ended ||
      !connection.inputReady ||
      (connection.raw && connection.controlMode && status === "connected") ||
      (status !== "connected" && this.snapshot.phase !== "local-command");
    connection.tmux?.setInputEnabled(
      !connection.ended && connection.inputReady && status === "connected",
    );
    this.update({ status, message });
    if (
      status === "connected" &&
      connection.raw &&
      connection.controlMode &&
      !connection.tmux
    )
      this.setupTmux(connection);
    if (message && connection.ended)
      this.terminal.writeln(`\r\n[${messageText(message)}]`);
  }

  private fail(connection: ConnectionAttempt, error: unknown): void {
    if (!this.isCurrent(connection)) return;
    this.report(connection, "error", messageText(error));
    void disconnectSsh(connection.backendId).catch(() => undefined);
  }

  private acknowledgeParsedOutput(connection: ConnectionAttempt, sequence: number): void {
    connection.pendingAck = sequence;
    connection.acknowledging ??= this.flushOutputAcknowledgements(connection);
  }

  private async flushOutputAcknowledgements(connection: ConnectionAttempt): Promise<void> {
    try {
      // The backend acknowledges a contiguous prefix. Continue parsing while
      // one acknowledgement is in flight and then release the latest prefix.
      while (this.isCurrent(connection) && connection.pendingAck !== undefined) {
        const sequence = connection.pendingAck;
        connection.pendingAck = undefined;
        await ackSsh(connection.backendId, sequence);
      }
    } catch (error) {
      this.fail(connection, error);
    } finally {
      connection.acknowledging = undefined;
    }
  }

  private cancelConnection(): void {
    this.cancelFit();
    this.pasteEcho.release();
    this.readlinePress = undefined;
    this.readline.reset();
    this.fitDeferred = false;
    const connection = this.connection;
    this.connection = null;
    this.inputAdapter.cancelComposition();
    this.composing = false;
    this.shellDetach?.();
    this.shellDetach = undefined;
    this.shellSession?.dispose();
    this.shellSession = undefined;
    this.shellHookInstalled = false;
    this.shellCommandId = undefined;
    this.graphics?.reset();
    this.folding.revealAll();
    this.vtPrefix.reset();
    this.vtIssue = undefined;
    connection?.tmux?.dispose();
    if (this.terminal.element) this.terminal.element.style.visibility = "";
    this.transferPickers.clear();
    this.terminal.options.disableStdin = true;
    if (!connection) return;
    connection.disposed = true;
    pumpBackgroundDrainQueue();
    if (connection.outputThrottleTimer !== undefined) {
      clearTimeout(connection.outputThrottleTimer);
      connection.outputThrottleTimer = undefined;
      connection.outputThrottleDelay = 0;
    }
    connection.yieldingFrame = false;
    let droppedData = 0;
    for (const item of connection.outputItems) {
      if (item.kind === "data") droppedData++;
    }
    connection.outputItems.length = 0;
    connection.queuedDataBytes = 0;
    connection.statusQueuedCount = 0;
    connection.pendingOutput = Math.max(0, connection.pendingOutput - droppedData);
    if (!connection.outputConsumerRunning) {
      const resolve = connection.resolveOutputQueue;
      connection.resolveOutputQueue = undefined;
      resolve?.();
    }
    connection.tmuxPrelude?.clear();
    connection.tmuxPrelude = undefined;
    connection.pipeline?.dispose();
    connection.pendingInputs.length = 0;
    void disconnectSsh(connection.backendId).catch(() => undefined);
    // An invocation still starting may create its process after the first close.
    void connection.started
      .then(() => disconnectSsh(connection.backendId))
      .catch(() => undefined);
  }

  sendInput(
    data: string | Uint8Array,
    origin: TerminalInputOrigin,
    expectedAttempt = this.snapshot.attempt,
    paneId?: string,
  ): boolean {
    if (
      expectedAttempt !== this.snapshot.attempt ||
      !this.connection ||
      !this.isCurrent(this.connection) ||
      this.snapshot.status !== "connected" ||
      (this.connection.raw && this.connection.controlMode && !this.connection.tmux) ||
      (paneId
        ? this.connection.tmux?.getPaneTransfer(paneId)
        : this.transfer
      )?.isTransferring()
    )
      return false;
    if (paneId)
      return this.connection.tmux?.sendPane(paneId, data, origin) ?? false;
    return this.send(data, origin);
  }

  onInput(listener: (event: TerminalInputEvent) => void): () => void {
    this.inputListeners.add(listener);
    return () => {
      this.inputListeners.delete(listener);
    };
  }

  async sendSignal(signal: string): Promise<void> {
    const connection = this.connection;
    const attempt = this.snapshot.attempt;
    if (
      !connection ||
      !this.isCurrent(connection) ||
      !connection.raw ||
      this.snapshot.status !== "connected"
    ) {
      throw new Error("请先连接支持原始通道的SSH终端。");
    }
    await sendSshSignal(connection.backendId, signal);
    if (!this.isCurrent(connection) || attempt !== this.snapshot.attempt)
      throw new Error("信号所属连接已变化，请核对当前终端。");
  }

  async sendBreak(durationMs = 500): Promise<void> {
    const connection = this.connection;
    const attempt = this.snapshot.attempt;
    if (
      !connection ||
      !this.isCurrent(connection) ||
      !connection.raw ||
      this.snapshot.status !== "connected"
    ) {
      throw new Error("请先连接支持原始通道的SSH终端。");
    }
    await sendSshBreak(connection.backendId, durationMs);
    if (!this.isCurrent(connection) || attempt !== this.snapshot.attempt)
      throw new Error("Break所属连接已变化，请核对当前终端。");
  }
  onOutput(listener: (event: TerminalOutputEvent) => void): () => void {
    this.outputListeners.add(listener);
    return () => {
      this.outputListeners.delete(listener);
    };
  }
  onResize(
    listener: (size: { cols: number; rows: number; paneId?: string }) => void,
  ): () => void {
    this.resizeListeners.add(listener);
    return () => {
      this.resizeListeners.delete(listener);
    };
  }
  get dimensions() {
    const terminal =
      this.connection?.tmux?.getActiveTerminal() ?? this.terminal;
    return { cols: terminal.cols, rows: terminal.rows };
  }
  readTextLog(): string {
    const terminal = this.connection?.tmux?.getActiveTerminal() ?? this.terminal;
    const buffer = terminal.buffer.active;
    const lines: string[] = [];
    let size = 0;
    for (let row = 0; row < buffer.length; row++) {
      const line = buffer.getLine(row);
      if (!line) continue;
      const text = line.translateToString(row + 1 === buffer.length || !buffer.getLine(row + 1)?.isWrapped);
      if (row && !line.isWrapped) lines.push("\n");
      lines.push(text);
      size += text.length + 1;
      if (size > 8 * 1024 * 1024) throw new Error("当前终端日志超过导出上限。可先在终端选择所需范围进行复制。");
    }
    return lines.join("").trimEnd();
  }
  readAssistantTail(): string {
    const terminal = this.connection?.tmux?.getActiveTerminal() ?? this.terminal;
    const buffer = terminal.buffer.active;
    const lines: string[] = [];
    let budget = 8_000;
    for (let row = buffer.baseY + buffer.cursorY; row >= 0 && budget > 0 && lines.length < 120; row--) {
      const line = buffer.getLine(row)?.translateToString(true) ?? "";
      lines.push(line.slice(-budget));
      budget -= line.length + 1;
    }
    return lines.reverse().join("\n").trim();
  }
  getActivePaneId(): string | undefined {
    return this.connection?.tmux?.getSnapshot().activePaneId ?? undefined;
  }
  hasPane(paneId: string): boolean {
    return !!this.connection?.tmux?.getPaneTerminal(paneId);
  }
  paneDimensions(paneId?: string): { cols: number; rows: number } {
    const terminal = paneId
      ? this.connection?.tmux?.getPaneTerminal(paneId)
      : (this.connection?.tmux?.getActiveTerminal() ?? this.terminal);
    if (!terminal) throw new Error("原tmux面板已结束");
    return { cols: terminal.cols, rows: terminal.rows };
  }
  get transfer() {
    return this.connection?.tmux?.getTransfer() ?? this.connection?.transfer;
  }
  get tmux() {
    return this.connection?.tmux;
  }
  setTransferPicker(picker: TerminalTransferPicker): void {
    this.transferPickers.set(
      this.connection?.tmux?.getSnapshot().activePaneId ?? "main",
      { picker, expires: Date.now() + 60000, commandAccepted: false },
    );
  }
  setDefaultTransferPicker(picker: TerminalTransferPicker): void {
    this.defaultTransferPicker = picker;
  }
  private takeTransferPicker(paneId = "main"): TerminalTransferPicker {
    const intent = this.transferPickers.get(paneId);
    this.transferPickers.delete(paneId);
    return intent && intent.commandAccepted && intent.expires >= Date.now()
      ? intent.picker
      : this.defaultTransferPicker;
  }
  private observeTransferIntent(
    origin: TerminalInputOrigin,
    paneId = "main",
  ): void {
    const intent = this.transferPickers.get(paneId);
    if (!intent) return;
    if (
      origin === "command" &&
      !intent.commandAccepted &&
      intent.expires >= Date.now()
    ) {
      intent.commandAccepted = true;
      return;
    }
    if (
      ["input", "paste", "mouse", "command", "broadcast", "trigger"].includes(
        origin,
      )
    )
      this.transferPickers.delete(paneId);
  }
  getShellBinding(paneId?: string) {
    return (
      (paneId ? this.paneShells.get(paneId) : this.activePaneShell())?.session
        ?.binding ?? (paneId ? undefined : this.shellSession?.binding)
    );
  }
  getPaneShellKind(paneId?: string): ShellKind | undefined {
    return (
      (paneId ? this.paneShells.get(paneId) : this.activePaneShell())?.kind ??
      (paneId ? undefined : this.snapshot.shellKind)
    );
  }
  captureForegroundShellPrompt(): (evidence?: ForegroundShellEvidence) => boolean {
    const connection = this.connection;
    const snapshot = this.snapshot;
    if (!connection || snapshot.status !== "connected" || snapshot.source === "local-powershell" || snapshot.localShell
      || !snapshot.transportId || !snapshot.epoch || !snapshot.channelId || connection.controlMode || snapshot.managedSession)
      throw new Error("此操作需要可确认前台 Shell 的 SSH 终端。");
    const idleScreen = () => {
      const buffer = this.terminal.buffer.active;
      const line = buffer.getLine(buffer.baseY + buffer.cursorY);
      return this.isCurrent(connection) && this.snapshot.status === "connected" && this.snapshot.securityContext === snapshot.securityContext
        && this.snapshot.transportId === snapshot.transportId && this.snapshot.epoch === snapshot.epoch && this.snapshot.channelId === snapshot.channelId
        && connection.inputReady && connection.pendingInputBytes === 0 && connection.pendingOutput === 0 && !this.composing
        && !connection.transfer?.isTransferring() && buffer.type === "normal" && buffer.viewportY === buffer.baseY
        && !this.terminal.hasSelection() && !this.displayedTerminal().hasSelection()
        && this.terminal.modes.mouseTrackingMode === "none" && !!line && !line.isWrapped && buffer.cursorX > 1
        && line.translateToString(true, buffer.cursorX) === "";
    };
    const input = connection.inputVersion;
    const output = this.outputVersion;
    const ownInput = connection.toolbarShellInput?.version === input ? connection.toolbarShellInput : undefined;
    const submission = connection.shellPromptSubmission;
    const generation = this.shellSession?.binding.generation;
    const safe = (evidence?: ForegroundShellEvidence) => {
      if (input !== connection.inputVersion || output !== this.outputVersion || !idleScreen()) return false;
      if (generation && (!evidence || evidence.shell === "bash") && this.readline.isEmptyAt(generation)) return true;
      const buffer = this.terminal.buffer.active;
      const row = buffer.baseY + buffer.cursorY;
      const text = buffer.getLine(row)?.translateToString(false, 0, buffer.cursorX) ?? "";
      const prompt = visibleShellPrompt(text, true);
      if (!prompt || evidence && prompt.shell && evidence.shell !== prompt.shell) return false;
      if (input === 0) return true;
      if (ownInput && (!evidence || ownInput.shell === evidence.shell && ownInput.process === evidence.process)) return true;
      return !!submission && !submission.marker.isDisposed && submission.marker.line < row && submission.output < output
        && submission.identity === prompt.identity;
    };
    if (!safe()) throw new Error("请在空闲提示符处使用，当前终端无法确认输入行为空。");
    return safe;
  }

  getForegroundEnhancementStatus(evidence: ForegroundShellEvidence): "ready" | "waiting" | "timed-out" | null {
    if (this.connection?.toolbarShellInput?.process !== evidence.process || this.snapshot.shellKind !== evidence.shell) return null;
    const integration = this.shellSession?.getSnapshot();
    return !integration ? null : integration.ready ? "ready" : integration.timedOut ? "timed-out" : "waiting";
  }

  getForegroundEnhancementBinding(): ShellBinding | undefined {
    return this.connection?.toolbarShellInput ? this.shellSession?.binding : undefined;
  }

  disableForegroundEnhancement(evidence: ForegroundShellEvidence, binding: ShellBinding, isTargetCurrent: () => boolean): void {
    const connection = this.connection;
    if (!connection || !isTargetCurrent() || this.getForegroundEnhancementBinding() !== binding || !this.getForegroundEnhancementStatus(evidence))
      throw new Error("当前前台 Shell 与原增强不匹配。请返回原 Shell 后重试。");
    this.disableShell();
    connection.toolbarShellInput = { version: connection.inputVersion, shell: evidence.shell, process: evidence.process };
  }

  private trackShellPromptSubmission(connection: ConnectionAttempt, data: string | Uint8Array, origin: TerminalInputOrigin): void {
    const submission = connection.shellPromptSubmission;
    const edit = connection.shellPromptEdit;
    const buffer = this.terminal.buffer.active;
    const row = buffer.baseY + buffer.cursorY;
    const newPrompt = !!submission && !submission.marker.isDisposed && submission.marker.line < row && submission.output < this.outputVersion;
    submission?.marker.dispose();
    connection.shellPromptSubmission = undefined;
    const line = buffer.getLine(row);
    const prompt = !connection.controlMode && this.snapshot.source !== "local-powershell" && origin === "input" && typeof data === "string"
      && buffer.type === "normal" && this.terminal.modes.mouseTrackingMode === "none" && !!line && !line.isWrapped
      && line.translateToString(true, buffer.cursorX) === "" ? visibleShellPrompt(line.translateToString(false, 0, buffer.cursorX), false) : null;
    if (prompt && typeof data === "string" && /^[ -~]+$/u.test(data)) {
      const continuing = edit && !edit.marker.isDisposed && edit.marker.line === row && edit.identity === prompt.identity;
      if (continuing && edit.length + data.length <= 512) {
        edit.length += data.length;
        edit.fingerprint = shellEchoFingerprint(data, edit.fingerprint);
        return;
      }
      const knownEmpty = connection.inputVersion === 1 || newPrompt && submission.identity === prompt.identity
        || connection.toolbarShellInput?.version === connection.inputVersion - 1;
      if (!edit && !prompt.command && knownEmpty && data.length <= 512) {
        const marker = this.terminal.registerMarker();
        if (marker) connection.shellPromptEdit = { marker, identity: prompt.identity, length: data.length, fingerprint: shellEchoFingerprint(data) };
        return;
      }
    }
    const echoed = prompt && edit && !edit.marker.isDisposed && edit.marker.line === row && edit.identity === prompt.identity && edit.length === prompt.command.length
      && edit.fingerprint === shellEchoFingerprint(prompt.command);
    edit?.marker.dispose();
    connection.shellPromptEdit = undefined;
    if (!prompt || data !== "\r" && data !== "\x03") return;
    const emptySubmit = !edit && !prompt.command && (connection.inputVersion === 1 || newPrompt && submission.identity === prompt.identity);
    if (data === "\r" && (connection.pendingInputBytes !== 1 || connection.pendingOutput !== 0 || !canRearmShellPrompt(prompt.command)
      || !echoed && !emptySubmit)) return;
    const marker = this.terminal.registerMarker();
    if (marker) connection.shellPromptSubmission = { marker, output: this.outputVersion, identity: prompt.identity };
  }
  toggleCommandBlock(id: string) {
    (this.activePaneShell()?.folding ?? this.folding).toggle(id);
  }
  navigateCommandBlock(id: string) {
    (this.activePaneShell()?.folding ?? this.folding).navigate(id);
  }
  private activePaneShell(): PaneShellContext | undefined {
    const id = this.connection?.tmux?.getSnapshot().activePaneId;
    return id ? this.paneShells.get(id) : undefined;
  }
  private displayedTerminal(): Terminal {
    return (
      this.activePaneShell()?.folding.displayed ??
      this.connection?.tmux?.getActiveTerminal() ??
      this.folding.displayed
    );
  }

  private readEncoding(hostId: string): TerminalEncoding {
    try {
      return readHostEncoding(hostId).value;
    } catch {
      return "utf-8";
    }
  }

  setEncoding(encoding: TerminalEncoding, persist = false): void {
    if (encoding !== this.snapshot.encoding) {
      this.shellDetach?.();
      this.shellDetach = undefined;
      this.shellSession?.dispose();
      this.shellSession = undefined;
      for (const context of this.paneShells.values()) {
        context.detach?.();
        context.detach = undefined;
        context.session?.dispose();
        context.session = undefined;
        context.commandId = undefined;
      }
      if (
        this.shellHookInstalled ||
        Array.from(this.paneShells.values()).some(
          (context) => context.hookInstalled,
        )
      ) {
        this.update({
          shellIntegration: undefined,
          terminalIssue:
            "编码已变化，请在Shell提示符重新开启集成或明确停用远端hook。",
        });
      }
    }
    this.connection?.pipeline?.setEncoding(encoding);
    this.connection?.tmux?.setEncoding(encoding);
    this.update({ encoding });
    if (persist && this.snapshot.source === "saved-ssh") {
      void saveHostEncoding(this.snapshot.host.id, encoding).catch(error => {
        this.update({
          terminalIssue: `编码设置保存失败。${messageText(error)}`,
        });
      });
    }
  }

  async enableShell(
    shell: ShellKind,
    options: { fullCommandCapture?: boolean; foreground?: ForegroundShellEvidence } = {},
    isTargetCurrent = () => true,
  ): Promise<void> {
    const connection = this.connection;
    if (
      !connection ||
      !this.isCurrent(connection) ||
      this.snapshot.status !== "connected" ||
      !isTargetCurrent()
    )
      throw new Error("请先连接终端。");
    const attempt = this.snapshot.attempt;
    const paneId = this.getActivePaneId();
    const paneContext = this.activePaneShell();
    if (connection.raw && connection.controlMode && (!paneId || !paneContext))
      throw new Error("正在读取tmux布局，请等面板就绪后开启Shell集成。");
    const script = await loadShellIntegrationScript(shell);
    if (!this.isCurrent(connection) || attempt !== this.snapshot.attempt ||
        this.getActivePaneId() !== paneId || this.activePaneShell() !== paneContext || !isTargetCurrent())
      throw new Error("原终端已变化，请重新选择终端。");
    if (paneId && paneContext) {
      this.enablePaneShell(connection, paneId, paneContext, shell, script, options);
      return;
    }
    const binding = createShellBinding({
      hostId: this.snapshot.host.id,
      channelId: this.snapshot.channelId ?? connection.backendId,
      attempt: String(attempt),
    });
    const injection = buildSessionInjection(shell, binding, script, {
      ...options,
      metadataEncoding: this.snapshot.encoding,
    });
    const input = shell === "nushell"
      ? this.inputAdapter.prepareCommand(injection.slice(0, -1), true)
      : injection;
    if (this.shellHookInstalled && !options.foreground) this.disableShell();
    if (!this.send(input, "protocol"))
      throw new Error("终端未接收开启请求，请检查连接后重试。");
    if (this.shellHookInstalled) this.clearShellIntegration();
    connection.toolbarShellInput = options.foreground ? {
      version: connection.inputVersion, shell: options.foreground.shell, process: options.foreground.process,
    } : undefined;
    const session = new ShellIntegrationSession(binding, shell);
    this.shellSession = session;
    this.shellHookInstalled = true;
    const detachHistory = this.history?.attach(this.snapshot.host.id, session);
    const detachEvent = session.onEvent((event) => {
      if (event.kind === "edit" && shell === "bash") {
        this.readline.start(binding.generation);
      } else if (event.kind === "prompt") {
        this.readline.reset();
      } else if (event.kind === "command" || event.kind === "command-unavailable") {
        this.readline.reset();
        this.shellCommandId = `${binding.generation}-${event.sequence}`;
        const safe =
          this.history?.redact(binding, event.text).text ?? event.text;
        this.folding.start(
          this.shellCommandId,
          event.kind === "command" ? safe : "命令文本不可用",
        );
      } else if (event.kind === "finished" && this.shellCommandId) {
        this.folding.finish(this.shellCommandId, event.exitCode ?? -1);
        this.shellCommandId = undefined;
      }
    });
    const detachSnapshot = session.subscribe(() => {
      const integration = session.getSnapshot();
      this.update({ shellIntegration: integration, knownShellKind: integration.ready ? shell : this.snapshot.knownShellKind });
    });
    this.shellDetach = () => {
      detachHistory?.();
      detachEvent();
      detachSnapshot();
    };
    this.update({
      shellKind: shell,
      shellIntegration: session.getSnapshot(),
      shellHookInstalled: true,
    });
    session.expectReady();
  }

  disableShell(): void {
    const paneId = this.getActivePaneId();
    const context = this.activePaneShell();
    if (context) {
      if (context.hookInstalled && context.kind && !this.sendInput(buildSessionDisable(context.kind), "protocol", this.snapshot.attempt, paneId))
        throw new Error("终端未接收停用请求，请检查连接后重试。");
      context.detach?.();
      context.detach = undefined;
      if (context.hookInstalled && !context.session?.getSnapshot().ready) context.knownKind = undefined;
      context.session?.dispose();
      context.session = undefined;
      context.commandId = undefined;
      context.hookInstalled = false;
      this.update({ shellIntegration: undefined, shellHookInstalled: false, knownShellKind: context.knownKind });
      return;
    }
    if (this.shellHookInstalled && this.snapshot.shellKind && !this.sendInput(buildSessionDisable(this.snapshot.shellKind), "protocol"))
      throw new Error("终端未接收停用请求，请检查连接后重试。");
    const knownShellKind = this.shellHookInstalled && !this.shellSession?.getSnapshot().ready ? undefined : this.snapshot.knownShellKind;
    this.clearShellIntegration(knownShellKind);
  }

  private clearShellIntegration(knownShellKind?: ShellKind): void {
    this.readline.reset();
    this.shellDetach?.();
    this.shellDetach = undefined;
    this.shellSession?.dispose();
    this.shellSession = undefined;
    this.shellCommandId = undefined;
    this.shellHookInstalled = false;
    this.update({ shellIntegration: undefined, shellHookInstalled: false, knownShellKind, ...(knownShellKind ? {} : { shellKind: undefined }) });
  }

  sendPrepared(
    prepared: PreparedCommand,
    execute: boolean,
    paneId?: string,
  ): void {
    const connection = this.connection;
    const attempt = this.snapshot.attempt;
    const targetPane = paneId ?? connection?.tmux?.getSnapshot().activePaneId ?? undefined;
    if (!connection || !this.isCurrent(connection) || this.snapshot.status !== "connected")
      throw new Error("原终端或面板已经失效，请重新选择已连接的终端。");
    if (connection.raw && connection.controlMode && !connection.tmux)
      throw new Error("正在读取tmux布局，请等面板就绪后填入命令。");
    const input = connection.tmux
      ? connection.tmux.prepareCommand(targetPane!, prepared.text, execute)
      : this.inputAdapter.prepareCommand(prepared.text, execute);
    const session =
      (targetPane ? this.paneShells.get(targetPane) : this.activePaneShell())
        ?.session ?? this.shellSession;
    if (session)
      this.history?.registerPreparedCommand(session.binding, prepared);
    if (
      !this.sendInput(
        input,
        "command",
        attempt,
        targetPane,
      )
    )
      throw new Error(
        "原终端或面板已失效、文件协议正在运行，或输入排队已满，请核对后重试。",
      );
  }

  recordingCheckpoint(paneId?: string): string {
    const targetPane = paneId ?? this.connection?.tmux?.getSnapshot().activePaneId ?? undefined;
    const terminal = paneId
      ? this.connection?.tmux?.getPaneTerminal(paneId)
      : (this.connection?.tmux?.getActiveTerminal() ?? this.terminal);
    if (!terminal) throw new Error("录制所属tmux面板已经结束。");
    const context = targetPane ? this.paneShells.get(targetPane) : undefined;
    const vtIssue = context?.vtIssue ?? this.vtIssue;
    if (vtIssue) throw new Error(vtIssue);
    let serializer = this.recordingSerializers.get(terminal);
    if (!serializer) {
      serializer = new SerializeAddon();
      terminal.loadAddon(serializer);
      this.recordingSerializers.set(terminal, serializer);
    }
    const graphics = paneId
      ? this.connection?.tmux?.getPaneGraphics(paneId)
      : this.connection?.tmux
        ? this.connection.tmux.getPaneGraphics(this.getActivePaneId()!)
        : this.graphics;
    return (
      "\x18\x1bc" +
      serializer.serialize({ scrollback: 0 }) +
      (graphics?.checkpoint() ?? "") +
      (context?.vtPrefix ?? this.vtPrefix).prefix
    );
  }
  async flushRecordingOutput(paneId?: string): Promise<void> {
    const connection = this.connection;
    if (!connection || !this.isCurrent(connection))
      throw new Error("录制所属连接已结束。");
    for (;;) {
      this.flushThrottledOutput(connection);
      const version = this.outputVersion;
      const queue = connection.outputQueue;
      await queue;
      if (!this.isCurrent(connection)) throw new Error("录制所属连接已结束。");
      this.pasteEcho.release();
      await new Promise<void>(resolve => this.terminal.write("", resolve));
      if (!this.isCurrent(connection) || (paneId && !this.hasPane(paneId)))
        throw new Error("录制所属连接或tmux面板已经变化。");
      if (version === this.outputVersion && queue === connection.outputQueue)
        return;
    }
  }

  private getOutputThrottleMs(connection: ConnectionAttempt): number {
    if (
      !this.isCurrent(connection) ||
      connection.flushImmediate ||
      connection.outputItems.length === 0 ||
      connection.statusQueuedCount > 0
    ) {
      return 0;
    }
    const first = connection.outputItems[0]!;
    if (first.kind !== "data" || !first.raw) return 0;
    if (
      connection.transfer?.isTransferring() ||
      connection.tmux?.getTransfer()?.isTransferring()
    ) {
      return 0;
    }
    const burst = connection.queuedDataBytes >= THROTTLE_BURST_BYTES;
    if (!this.visible) {
      return burst ? BACKGROUND_TAB_BURST_YIELD_MS : BACKGROUND_TAB_THROTTLE_MS;
    }
    const doc = this.element.ownerDocument;
    if (
      doc.hidden ||
      !this.windowFocused ||
      (typeof doc.hasFocus === "function" && !doc.hasFocus())
    ) {
      return burst
        ? UNFOCUSED_WINDOW_BURST_YIELD_MS
        : UNFOCUSED_WINDOW_THROTTLE_MS;
    }
    return 0;
  }

  private enqueueOutputItem(
    connection: ConnectionAttempt,
    item: QueuedOutputItem,
  ): void {
    connection.outputItems.push(item);
    if (item.kind === "data") connection.queuedDataBytes += item.bytes.byteLength;
    else connection.statusQueuedCount++;
    if (!connection.resolveOutputQueue) {
      connection.outputQueue = new Promise<void>((resolve) => {
        connection.resolveOutputQueue = resolve;
      });
    }
    this.scheduleOutputDrain(connection);
  }

  private scheduleOutputDrain(connection: ConnectionAttempt): void {
    if (connection.outputConsumerRunning || connection.outputItems.length === 0)
      return;
    if (
      connection.yieldingFrame &&
      !connection.flushImmediate &&
      connection.outputThrottleTimer !== undefined
    ) {
      return;
    }
    const delay = this.getOutputThrottleMs(connection);
    if (delay <= 0) {
      if (connection.outputThrottleTimer !== undefined) {
        clearTimeout(connection.outputThrottleTimer);
        connection.outputThrottleTimer = undefined;
        connection.outputThrottleDelay = 0;
      }
      connection.yieldingFrame = false;
      void this.runOutputConsumer(connection);
      return;
    }
    if (
      connection.outputThrottleTimer !== undefined &&
      delay < connection.outputThrottleDelay
    ) {
      clearTimeout(connection.outputThrottleTimer);
      connection.outputThrottleTimer = undefined;
      connection.yieldingFrame = false;
    }
    if (connection.outputThrottleTimer === undefined) {
      connection.outputThrottleDelay = delay;
      connection.yieldingFrame = false;
      connection.outputThrottleTimer = setTimeout(() => {
        connection.outputThrottleTimer = undefined;
        connection.outputThrottleDelay = 0;
        void this.runOutputConsumer(connection);
      }, delay);
    }
  }

  private wakeThrottledOutput(connection = this.connection, defer = false): void {
    if (!connection || connection.outputItems.length === 0) return;
    if (connection.outputThrottleTimer !== undefined) {
      clearTimeout(connection.outputThrottleTimer);
      connection.outputThrottleTimer = undefined;
      connection.outputThrottleDelay = 0;
    }
    connection.yieldingFrame = false;
    pumpBackgroundDrainQueue();
    if (!connection.outputConsumerRunning) {
      if (defer && !connection.flushImmediate) {
        connection.outputThrottleDelay = 0;
        connection.yieldingFrame = true;
        connection.outputThrottleTimer = setTimeout(() => {
          connection.outputThrottleTimer = undefined;
          connection.outputThrottleDelay = 0;
          connection.yieldingFrame = false;
          void this.runOutputConsumer(connection);
        }, 0);
      } else {
        void this.runOutputConsumer(connection);
      }
    }
  }

  private flushThrottledOutput(connection = this.connection): void {
    if (
      !connection ||
      (connection.outputItems.length === 0 && !connection.outputConsumerRunning)
    ) {
      return;
    }
    connection.flushImmediate = true;
    this.wakeThrottledOutput(connection);
  }

  private async runOutputConsumer(connection: ConnectionAttempt): Promise<void> {
    if (connection.outputConsumerRunning) return;
    connection.outputConsumerRunning = true;
    const sliceStartedAt = performance.now();
    try {
      while (connection.outputItems.length > 0) {
        if (!this.isCurrent(connection)) {
          let droppedData = 0;
          for (const item of connection.outputItems) {
            if (item.kind === "data") droppedData++;
          }
          connection.outputItems.length = 0;
          connection.queuedDataBytes = 0;
          connection.statusQueuedCount = 0;
          connection.pendingOutput = Math.max(
            0,
            connection.pendingOutput - droppedData,
          );
          break;
        }
        const first = connection.outputItems[0]!;
        if (first.kind === "status") {
          connection.outputItems.shift();
          connection.statusQueuedCount = Math.max(
            0,
            connection.statusQueuedCount - 1,
          );
          if (first.status === "error" || first.status === "disconnected") {
            await connection.acknowledging;
            if (!this.isCurrent(connection)) continue;
            if (connection.pipeline) connection.pipeline.reset();
            else await this.writeOutput(connection.decoder.decode());
          }
          this.report(connection, first.status, first.message);
          if (connection.tmux && connection.tmuxPrelude) {
            const bytes = connection.tmuxPrelude.take();
            connection.tmuxPrelude = undefined;
            if (bytes.length) await connection.tmux.feed(bytes);
          }
        } else if (!first.raw) {
          connection.outputItems.shift();
          connection.queuedDataBytes = Math.max(
            0,
            connection.queuedDataBytes - first.bytes.byteLength,
          );
          try {
            if (first.legacyParsed) await first.legacyParsed;
            if (connection.transferDisplay) await connection.transferDisplay;
            this.folding.update();
            if (this.isCurrent(connection)) {
              if (
                !this.visible &&
                !this.snapshot.unreadOutput &&
                first.bytes.length &&
                !connection.tmuxPrelude
              ) {
                this.update({ unreadOutput: true });
              }
              if (first.sequence !== undefined)
                this.acknowledgeParsedOutput(connection, first.sequence);
            }
          } finally {
            connection.pendingOutput = Math.max(0, connection.pendingOutput - 1);
          }
        } else {
          const releaseBgSlot =
            !this.visible &&
            !connection.flushImmediate &&
            first.origin !== "localCommand"
              ? await acquireBackgroundDrainSlot(
                  () =>
                    this.visible ||
                    connection.flushImmediate ||
                    !this.isCurrent(connection),
                )
              : () => undefined;
          if (!this.isCurrent(connection) || connection.outputItems.length === 0) {
            releaseBgSlot();
            continue;
          }
          const head = connection.outputItems[0]!;
          if (head.kind !== "data" || !head.raw) {
            releaseBgSlot();
            continue;
          }
          let count = 1;
          let totalBytes = head.bytes.byteLength;
          let maxSequence = head.sequence;
          while (count < connection.outputItems.length) {
            const next = connection.outputItems[count]!;
            if (
              next.kind !== "data" ||
              !next.raw ||
              next.origin !== head.origin ||
              totalBytes + next.bytes.byteLength > MAX_OUTPUT_BATCH_BYTES
            ) {
              break;
            }
            totalBytes += next.bytes.byteLength;
            if (next.sequence !== undefined) maxSequence = next.sequence;
            count++;
          }
          let merged: Uint8Array;
          if (count === 1) {
            connection.outputItems.shift();
            merged = head.bytes;
          } else {
            merged = new Uint8Array(totalBytes);
            let offset = 0;
            for (let i = 0; i < count; i++) {
              const chunk = (
                connection.outputItems[i] as { bytes: Uint8Array }
              ).bytes;
              merged.set(chunk, offset);
              offset += chunk.byteLength;
            }
            connection.outputItems.splice(0, count);
          }
          connection.queuedDataBytes = Math.max(
            0,
            connection.queuedDataBytes - totalBytes,
          );
          try {
            if (head.origin === "localCommand") {
              this.pasteEcho.release();
              await connection.pipeline?.feedDisplay(merged);
            } else if (connection.tmux) {
              await connection.tmux.feed(merged);
            } else if (connection.tmuxPrelude) {
              connection.tmuxPrelude.append(merged);
            } else if (connection.pipeline) {
              await connection.pipeline.feed(merged);
            }
            // Text and tmux feeds already wait for their xterm parse callbacks.
            // A transfer status string can bypass the byte pipeline.
            if (connection.transferDisplay) await connection.transferDisplay;
            this.folding.update();
            if (this.isCurrent(connection)) {
              if (
                !this.visible &&
                !this.snapshot.unreadOutput &&
                totalBytes > 0 &&
                !connection.tmuxPrelude
              ) {
                this.update({ unreadOutput: true });
              }
              if (maxSequence !== undefined)
                this.acknowledgeParsedOutput(connection, maxSequence);
            }
          } finally {
            releaseBgSlot();
            connection.pendingOutput = Math.max(
              0,
              connection.pendingOutput - count,
            );
          }
        }

        if (this.isCurrent(connection) && connection.outputItems.length > 0) {
          const nextDelay = this.getOutputThrottleMs(connection);
          if (nextDelay > 0) {
            connection.outputThrottleDelay = nextDelay;
            connection.yieldingFrame = false;
            connection.outputThrottleTimer = setTimeout(() => {
              connection.outputThrottleTimer = undefined;
              connection.outputThrottleDelay = 0;
              void this.runOutputConsumer(connection);
            }, nextDelay);
            return;
          }
          if (
            !connection.flushImmediate &&
            performance.now() - sliceStartedAt >= FOREGROUND_FRAME_BUDGET_MS
          ) {
            connection.outputThrottleDelay = 0;
            connection.yieldingFrame = true;
            connection.outputThrottleTimer = setTimeout(() => {
              connection.outputThrottleTimer = undefined;
              connection.outputThrottleDelay = 0;
              connection.yieldingFrame = false;
              void this.runOutputConsumer(connection);
            }, 0);
            return;
          }
        }
      }
      connection.flushImmediate = false;
      const resolve = connection.resolveOutputQueue;
      connection.resolveOutputQueue = undefined;
      resolve?.();
    } catch (error) {
      let droppedData = 0;
      for (const item of connection.outputItems) {
        if (item.kind === "data") droppedData++;
      }
      connection.outputItems.length = 0;
      connection.queuedDataBytes = 0;
      connection.statusQueuedCount = 0;
      connection.pendingOutput = Math.max(
        0,
        connection.pendingOutput - droppedData,
      );
      connection.flushImmediate = false;
      const resolve = connection.resolveOutputQueue;
      connection.resolveOutputQueue = undefined;
      resolve?.();
      this.fail(connection, error);
    } finally {
      connection.outputConsumerRunning = false;
    }
  }

  private writeOutput(text: string, replay = false): Promise<void> {
    if (!text) return Promise.resolve();
    try {
      this.vtPrefix.feed(text);
    } catch (error) {
      this.vtIssue = messageText(error);
      this.update({ terminalIssue: this.vtIssue });
    }
    if (!replay) {
      for (const listener of this.outputListeners)
        listener({ text, attempt: this.snapshot.attempt });
    }
    return this.writeDisplayedOutput(this.pasteEcho.display(text), replay);
  }

  private writeDisplayedOutput(text: string, replay = false): Promise<void> {
    if (!text) return Promise.resolve();
    this.readline.beforeOutput();
    this.replayingOutput = replay;
    return new Promise((resolve) =>
      this.terminal.write(text, () => {
        this.replayingOutput = false;
        this.readline.afterOutput();
        this.graphics?.enforceBudget();
        resolve();
      }),
    );
  }

  private setupPipeline(connection: ConnectionAttempt): void {
    const attempt = this.snapshot.attempt;
    const pipeline = new TerminalBytePipeline({
      encoding: this.snapshot.encoding,
      onText: (text, replay) =>
        this.isCurrent(connection)
          ? this.writeOutput(text, replay)
          : Promise.resolve(),
      onIssue: (issue) => {
        if (this.isCurrent(connection))
          this.update({ terminalIssue: issue.message });
      },
      onError: (message) => {
        if (this.isCurrent(connection)) this.update({ terminalIssue: message });
      },
      onKitty: async (payload) => {
        if (!this.isCurrent(connection)) return;
        const text =
          "\x1b_G" + new TextDecoder("ascii").decode(payload) + "\x1b\\";
        for (const listener of this.outputListeners)
          listener({ text, attempt: this.snapshot.attempt });
        if (this.graphics) {
          await this.graphics.handle(payload);
          // Kitty placement may queue a cursor movement directly in xterm.
          await new Promise<void>((resolve) => this.terminal.write("", resolve));
        }
      },
      transfer: {
        feed: (bytes) => connection.transfer!.feed(bytes),
        dispose: () => connection.transfer?.dispose(),
      },
    });
    connection.pipeline = pipeline;
    connection.transfer = new TerminalTransferController({
      sendRaw: async (bytes) => {
        if (!this.isCurrent(connection) || !this.send(bytes, "transfer"))
          throw new Error("文件通道已失效或输入队列已满");
        await connection.writeQueue;
      },
      onTerminalBytes: (bytes) => pipeline.feedDisplay(bytes),
      onDisplayText: (text) => {
        if (!this.isCurrent(connection)) return;
        this.pasteEcho.release();
        connection.transferDisplay = this.writeOutput(text);
      },
      createFiles: () => {
        if (!this.isCurrent(connection)) throw new Error("文件通道已失效");
        return new NativeTransferFiles(
          this.sessionId,
          attempt,
          this.takeTransferPicker(),
        );
      },
      onChange: () => {
        if (this.connection === connection && !connection.disposed)
          this.update({});
      },
      onError: (message) => {
        if (this.isCurrent(connection)) this.update({ terminalIssue: message });
      },
      columns: this.terminal.cols,
    });
  }

  private setupTmux(connection: ConnectionAttempt): void {
    if (connection.tmux) return;
    const attempt = this.snapshot.attempt;
    this.folding.revealAll();
    this.element.style.position = "relative";
    if (this.terminal.element)
      this.terminal.element.style.visibility = "hidden";
    const { linkHandler: _linkHandler, ...terminalOptions } = this.terminal.options;
    const tmux = new TmuxManagedTerminal({
      sessionId: this.sessionId,
      attempt,
      encoding: this.snapshot.encoding,
      terminalOptions: { ...terminalOptions, disableStdin: false },
      sendRaw: async (bytes) => {
        if (!this.isCurrent(connection) || !this.send(bytes, "tmux"))
          throw new Error("tmux控制通道已失效或队列已满");
        await connection.writeQueue;
      },
      createFiles: (paneId) => {
        if (!this.isCurrent(connection)) throw new Error("tmux文件通道已失效");
        return new NativeTransferFiles(
          this.sessionId,
          attempt,
          this.takeTransferPicker(paneId),
        );
      },
      onChange: (snapshot) => {
        if (this.connection !== connection || connection.disposed) return;
        const context = snapshot.activePaneId
          ? this.paneShells.get(snapshot.activePaneId)
          : undefined;
        this.update({
          tmux: snapshot,
          shellIntegration: context?.session?.getSnapshot(),
          shellKind: context?.kind,
          knownShellKind: context?.knownKind,
          shellHookInstalled: context?.hookInstalled,
          commandBlocks: context?.folding.getSnapshot() ?? [],
        });
      },
      onError: (message) => {
        if (this.isCurrent(connection)) this.update({ terminalIssue: message });
      },
      onInput: (data, origin, paneId) => {
        if (this.isCurrent(connection)) {
          this.observeTransferIntent(origin, paneId);
          for (const listener of this.inputListeners)
            listener({ data, origin, attempt, paneId });
        }
      },
      onAction: (action) => this.actionHandler?.(action),
      onPaste: (text, paneId) => {
        if (!this.isCurrent(connection)) return;
        this.pasteHandler?.(text, paneId);
      },
      onPaneText: (paneId, text, replay) => {
        const context = this.paneShells.get(paneId);
        if (context) {
          try {
            context.vtPrefix.feed(text);
          } catch (error) {
            context.vtIssue = messageText(error);
            this.update({ terminalIssue: context.vtIssue });
          }
        }
        if (!replay && this.isCurrent(connection))
          for (const listener of this.outputListeners)
            listener({ text, attempt, paneId });
      },
      onPaneReset: (paneId) => {
        const context = this.paneShells.get(paneId);
        context?.vtPrefix.reset();
        if (context) context.vtIssue = undefined;
      },
      onPaneKitty: (paneId, payload, replay) => {
        if (!replay && this.isCurrent(connection)) {
          const text =
            "\x1b_G" + new TextDecoder("ascii").decode(payload) + "\x1b\\";
          for (const listener of this.outputListeners)
            listener({ text, attempt, paneId });
        }
      },
      configurePane: (paneId, terminal, isReplaying) => {
        const context: PaneShellContext = {
          terminal,
          vtPrefix: new TerminalVtPrefix(),
          folding: new TerminalCommandFolding(
            terminal,
            terminal.element!.parentElement!,
            (data, origin) => {
              tmux.sendPane(paneId, data, origin);
            },
            () => {
              if (tmux.getSnapshot().activePaneId === paneId)
                this.update({ commandBlocks: context.folding.getSnapshot() });
            },
            {
              onAction: (action) => this.actionHandler?.(action),
              onProjectionChange: (projection) =>
                tmux.getPaneGraphics(paneId)?.setProjection(projection),
              onLinkError: (message) => this.update({ terminalIssue: message }),
            },
          ),
        };
        this.paneShells.set(paneId, context);
        const osc = terminal.parser.registerOscHandler(
          777,
          (payload) => context.session?.acceptOsc(payload) ?? false,
        );
        const osc52 = terminal.parser.registerOscHandler(52, (payload) => {
          if (this.disposed || isReplaying() || !this.isCurrent(connection)) {
            return true;
          }
          const text = parseOsc52CopyPayload(payload);
          if (text !== null) {
            void writeTerminalClipboard(text).catch(() => {
              this.update({ terminalIssue: "终端剪贴板同步失败，请手动选中复制。" });
            });
          }
          return true;
        });
        const parsed = terminal.onWriteParsed(() => context.folding.update());
        const resized = terminal.onResize(({ cols, rows }) => {
          context.folding.update();
          for (const listener of this.resizeListeners)
            listener({ cols, rows, paneId });
        });
        return {
          dispose: () => {
            osc.dispose();
            osc52.dispose();
            parsed.dispose();
            resized.dispose();
            context.detach?.();
            context.session?.dispose();
            context.folding.dispose();
            this.paneShells.delete(paneId);
          },
        };
      },
    });
    connection.tmux = tmux;
    // LocalCommand may retain inherited stdout after the remote exec starts.
    // Its trusted-origin bytes keep the ordinary terminal's display parser.
    tmux.attach(this.element);
    tmux.setInputEnabled(
      connection.inputReady && this.snapshot.status === "connected",
    );
    if (this.terminal.element)
      this.terminal.element.style.visibility = "hidden";
  }

  private enablePaneShell(
    connection: ConnectionAttempt,
    paneId: string,
    context: PaneShellContext,
    shell: ShellKind,
    script: string,
    options: { fullCommandCapture?: boolean },
  ): void {
    const binding = createShellBinding({
      hostId: this.snapshot.host.id,
      channelId: `${this.snapshot.channelId ?? connection.backendId}/${paneId}`,
      attempt: String(this.snapshot.attempt),
    });
    const injection = buildSessionInjection(shell, binding, script, {
      ...options,
      metadataEncoding: this.snapshot.encoding,
    });
    const input = shell === "nushell"
      ? connection.tmux!.prepareCommand(paneId, injection.slice(0, -1), true)
      : injection;
    if (!connection.tmux!.sendPane(paneId, input, "protocol"))
      throw new Error("终端未接收开启请求，请检查连接后重试。");
    context.detach?.();
    context.session?.dispose();
    context.commandId = undefined;
    const session = new ShellIntegrationSession(binding, shell);
    context.session = session;
    context.kind = shell;
    context.hookInstalled = true;
    const history = this.history?.attach(this.snapshot.host.id, session);
    const events = session.onEvent((event) => {
      if (event.kind === "command" || event.kind === "command-unavailable") {
        context.commandId = `${binding.generation}-${event.sequence}`;
        context.folding.start(
          context.commandId,
          event.kind === "command"
            ? (this.history?.redact(binding, event.text).text ?? event.text)
            : "命令文本不可用",
        );
      } else if (event.kind === "finished" && context.commandId) {
        context.folding.finish(context.commandId, event.exitCode ?? -1);
        context.commandId = undefined;
      }
    });
    const snapshot = session.subscribe(() => {
      const integration = session.getSnapshot();
      if (integration.ready) context.knownKind = shell;
      if (
        this.isCurrent(connection) &&
        connection.tmux?.getSnapshot().activePaneId === paneId
      )
        this.update({
          shellIntegration: integration,
          shellKind: shell,
          knownShellKind: context.knownKind,
          commandBlocks: context.folding.getSnapshot(),
        });
    });
    context.detach = () => {
      history?.();
      events();
      snapshot();
    };
    this.update({
      shellKind: shell,
      shellIntegration: session.getSnapshot(),
      shellHookInstalled: true,
    });
    session.expectReady();
  }

  private send(
    data: string | Uint8Array,
    origin: TerminalInputOrigin = "protocol",
    localCommandOnly = false,
  ): boolean {
    const connection = this.connection;
    if (!connection || !this.isCurrent(connection)) return false;
    const localTarget = localCommandOnly || (connection.raw && this.snapshot.status !== "connected" && this.snapshot.phase === "local-command" && ["input", "paste", "mouse"].includes(origin));
    if (
      !["protocol", "transfer", "tmux"].includes(origin) &&
      this.snapshot.status !== "connected" &&
      !(
        this.snapshot.phase === "local-command" &&
        ["input", "paste", "mouse"].includes(origin)
      )
    )
      return false;
    if (connection.raw && connection.controlMode && !connection.tmux && !localTarget && origin !== "tmux") {
      this.update({ terminalIssue: "正在读取tmux布局，请等面板就绪后输入。" });
      return false;
    }
    if (!localTarget && connection.tmux && origin !== "tmux")
      return connection.tmux.send(data, origin);
    if (connection.transfer?.isTransferring() && origin !== "transfer") {
      if (data === "\x03" && (origin === "input" || origin === "command"))
        void connection.transfer.cancel();
      return false;
    }
    const original = data;
    if (typeof data === "string" && connection.raw && connection.pipeline) {
      try {
        data = connection.pipeline!.codec.encode(data);
      } catch (error) {
        this.update({ terminalIssue: messageText(error) });
        return false;
      }
    }
    const byteLength =
      typeof data === "string"
        ? new TextEncoder().encode(data).length
        : data.byteLength;
    if (connection.pendingInputBytes + byteLength > 256 * 1024) {
      this.update({
        terminalIssue: "当前终端输入排队超过256KiB，请等待发送后重试。",
      });
      return false;
    }
    if (localTarget || typeof original !== "string" || (origin !== "paste" && origin !== "command")
      || !this.watchReadlinePaste(connection, original)) this.pasteEcho.release();
    connection.pendingInputBytes += byteLength;
    connection.inputVersion++;
    this.trackShellPromptSubmission(connection, original, origin);
    this.readline.acceptInput(original, origin);
    const enqueue = () => {
      if (!this.isCurrent(connection)) {
        connection.pendingInputBytes -= byteLength;
        return;
      }
      if (!localTarget) this.observeTransferIntent(origin);
      for (const listener of this.inputListeners)
        listener({ data: original, origin, attempt: this.snapshot.attempt, ...(localTarget ? { localCommandOnly: true } : {}) });
      connection.writeQueue = connection.writeQueue
      .then(async () => {
        await connection.started;
        let offset = 0;
        while (offset < data.length && this.isCurrent(connection)) {
          let end = Math.min(offset + (localTarget ? 4096 : 16384), data.length);
          if (typeof data === "string") {
            const lastUnit = data.charCodeAt(end - 1);
            if (end < data.length && lastUnit >= 0xd800 && lastUnit <= 0xdbff)
              end--;
          }
          await writeSsh(connection.backendId, data.slice(offset, end), localTarget);
          offset = end;
        }
      })
      .catch((error: unknown) => this.fail(connection, error))
      .finally(() => {
        connection.pendingInputBytes -= byteLength;
      });
    };
    if (connection.inputReady) enqueue();
    else connection.pendingInputs.push(enqueue);
    return true;
  }

  private watchReadlinePaste(connection: ConnectionAttempt, frame: string): boolean {
    if (!connection.inputReady || this.shellHookInstalled
      || this.snapshot.source === "local-powershell" || this.snapshot.status !== "connected"
      || (this.snapshot.knownShellKind && this.snapshot.knownShellKind !== "bash")) return false;
    const buffer = this.terminal.buffer.active;
    const cols = this.terminal.cols;
    const column = buffer.cursorX;
    const row = buffer.baseY + buffer.cursorY;
    const line = buffer.getLine(row);
    const paste = bracketedPasteText(frame, cols - column);
    const beforeCursor = line?.translateToString(false, 0, column) ?? "";
    const prompt = visibleShellPrompt(beforeCursor, false);
    if (!paste || buffer.type !== "normal" || !this.terminal.modes.bracketedPasteMode
      || !this.terminal.modes.wraparoundMode || this.terminal.modes.mouseTrackingMode !== "none"
      || !line || line.isWrapped || buffer.getLine(row + 1)?.isWrapped
      || line.translateToString(true, column) || !prompt || (prompt.shell && prompt.shell !== "bash")
      || !/[$#] $/u.test(beforeCursor.slice(0, beforeCursor.length - prompt.command.length))) return false;
    if (this.pasteEcho.hasPending) return this.pasteEcho.append(paste);
    if (connection.pendingInputBytes || connection.pendingOutput || this.vtPrefix.hasPendingSequence) return false;
    this.pasteEcho.expect(paste, (advance = 0) => {
      const active = this.terminal.buffer.active;
      const nextColumn = column + advance;
      const nextRow = active.baseY + active.cursorY;
      // A wrap at the scrollback limit trims the first row from the buffer.
      const maxRow = this.terminal.rows + (this.terminal.options.scrollback ?? 0) - 1;
      return this.isCurrent(connection) && this.snapshot.status === "connected" && active.type === "normal"
        && this.terminal.modes.wraparoundMode && this.terminal.modes.bracketedPasteMode
        && this.terminal.modes.mouseTrackingMode === "none" && this.terminal.cols === cols && (
          (active.cursorX === nextColumn % cols && nextRow === Math.min(maxRow, row + Math.floor(nextColumn / cols))
            && (advance === 0 || active.getLine(nextRow)?.isWrapped))
          // Legacy output can queue both writes before xterm parses the first.
          || (!connection.raw && advance > 0 && active.cursorX === column && nextRow === row)
        );
    }, prompt.command, cols - column, cols, this.terminal.rows);
    return true;
  }

  private async resize(connection: ConnectionAttempt): Promise<void> {
    const { cols, rows } = this.terminal;
    // A slow IPC call needs only the latest size after the in-flight resize.
    connection.pendingResize = { cols, rows };
    connection.transfer?.resize(cols);
    connection.tmux?.resize(cols, rows);
    if (connection.resizing) return;
    connection.resizing = true;
    try {
      await connection.started;
      while (this.isCurrent(connection) && connection.pendingResize) {
        const size = connection.pendingResize;
        connection.pendingResize = null;
        if (
          size.cols === connection.lastResize.cols &&
          size.rows === connection.lastResize.rows
        )
          continue;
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

  private onWindowBlur = (): void => {
    this.windowFocused = false;
  };

  private onWindowFocus = (): void => {
    this.windowFocused = true;
    if (!this.element.ownerDocument.hidden && this.visible) {
      this.flushPausedSelectionRedraw();
      this.wakeThrottledOutput(this.connection, true);
    }
  };

  private onDocumentVisibilityChange = (): void => {
    if (!this.element.ownerDocument.hidden && this.visible) {
      this.flushPausedSelectionRedraw();
      if (this.windowFocused) this.wakeThrottledOutput(this.connection, true);
      else if (this.connection) this.scheduleOutputDrain(this.connection);
    }
  };

  private beginComposition = (): void => {
    this.readline.reset();
    this.composing = true;
  };

  private endComposition = (): void => {
    this.composing = false;
  };

  private beginReadlineClick = (event: PointerEvent): void => {
    this.readlinePress = undefined;
    const connection = this.connection;
    const binding = this.shellSession?.binding;
    if (event.button !== 0 || !event.isPrimary || event.pointerType !== "mouse" || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
      || this.composing || this.terminal.hasSelection() || !connection || !binding || !this.canClickReadline(connection)) return;
    const screen = event.target instanceof Element ? event.target.closest<HTMLElement>(".xterm-screen") : null;
    if (!screen || !this.terminal.element?.contains(screen)) return;
    this.readlinePress = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, screen, bounds: screen.getBoundingClientRect(),
      output: this.outputVersion, input: connection.inputVersion, connection, generation: binding.generation };
  };

  private cancelDraggedReadlineClick = (event: PointerEvent): void => {
    const press = this.readlinePress;
    if (press && press.pointerId === event.pointerId
      && (event.type === "pointercancel" || Math.hypot(event.clientX - press.x, event.clientY - press.y) > 3)) this.readlinePress = undefined;
  };

  private finishReadlineClick = (event: MouseEvent): void => {
    const press = this.readlinePress;
    this.readlinePress = undefined;
    if (!press || event.button !== 0 || event.detail !== 1 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
      || Math.hypot(event.clientX - press.x, event.clientY - press.y) > 3
      || !(event.target instanceof Node) || !press.screen.contains(event.target)
      || this.terminal.textarea !== this.element.ownerDocument.activeElement || this.terminal.hasSelection()
      || press.output !== this.outputVersion || press.input !== press.connection.inputVersion
      || press.generation !== this.shellSession?.binding.generation || !this.canClickReadline(press.connection)) return;
    const bounds = press.screen.getBoundingClientRect();
    if (bounds.x !== press.bounds.x || bounds.y !== press.bounds.y || bounds.width !== press.bounds.width || bounds.height !== press.bounds.height) return;
    const data = this.readline.inputAt(event.clientX, event.clientY, bounds, press.generation);
    if (data && !this.send(data, "readline-cursor")) this.readline.reset();
  };

  private canClickReadline(connection: ConnectionAttempt): boolean {
    return this.isCurrent(connection) && this.snapshot.status === "connected" && this.snapshot.shellKind === "bash"
      && connection.inputReady && !connection.controlMode && !connection.tmux && !connection.pendingInputBytes && !connection.pendingOutput
      && !connection.resizing && !this.resizeSuspended && !this.composing && !this.terminal.options.disableStdin
      && !connection.transfer?.isTransferring() && this.folding.displayed === this.terminal
      && this.terminal.buffer.active.viewportY === this.terminal.buffer.active.baseY
      && !this.element.closest("[hidden], [inert]") && !this.activeSearch;
  }

  private beginRightClick = (event: PointerEvent): void => {
    if (event.button !== 2 || !(event.target instanceof Element) || !event.target.closest(".xterm")) return;
    this.skipRightClick = isTerminalCompositionPress(event) || this.composing;
    if (this.skipRightClick) event.preventDefault();
  };

  private blockRemoteRightButton = (event: MouseEvent): void => {
    if (event.button !== 2 && !(event.buttons & 2)) return;
    if (!(event.target instanceof Element) || !event.target.closest(".xterm")) return;
    // xterm's mouse reporting uses these DOM events even when the contextmenu is cancelled.
    event.stopImmediatePropagation();
  };

  private rightClickClipboard = (event: MouseEvent): void => {
    if (!(event.target instanceof Element) || !event.target.closest(".xterm")) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const skip = this.skipRightClick;
    this.skipRightClick = false;
    if (event.button !== 2 || skip || this.composing || this.disposed || this.element.closest("[inert]")) return;
    const paneId = event.target.closest<HTMLElement>("[data-tmux-pane-id]")?.dataset.tmuxPaneId;
    const tmux = this.tmux;
    if (paneId && tmux && tmux.getSnapshot().activePaneId !== paneId) tmux.selectPane(paneId);
    const terminal = this.displayedTerminal();
    terminal.focus();
    this.actionHandler?.(terminal.hasSelection() ? "copy-and-clear" : "paste");
  };

  private onPaste = (event: ClipboardEvent): void => {
    if (event.target instanceof Element && event.target.closest(".tmux-control-pane")) return;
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
    if (
      event.target instanceof Element &&
      event.target.closest(
        '[data-terminal-action="copy"], [data-terminal-search]',
      )
    )
      return;
    if (
      event.button === 0 &&
      event.target instanceof Node &&
      !this.element.contains(event.target) &&
      this.terminal.hasSelection()
    ) {
      this.terminal.clearSelection();
    }
  };

  private trimSelection = (): void => {
    const terminal = this.folding.displayed;
    if (this.disposed || !terminal.hasSelection() || this.columnSelection)
      return;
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
    if (
      range.start.y > lastRow ||
      (range.start.y === lastRow && range.start.x >= endColumn)
    ) {
      terminal.clearSelection();
    } else if (
      range.end.y > lastRow ||
      (range.end.y === lastRow && range.end.x > endColumn)
    ) {
      terminal.select(
        range.start.x,
        range.start.y,
        (lastRow - range.start.y) * terminal.cols + endColumn - range.start.x,
      );
    }
  };
}

/** Created once by the application. Only explicit actions change ownership. */
export class SessionManager {
  readonly history = new CommandHistoryStore();
  private readonly runtimes = new Map<string, SessionRuntime>();
  private readonly unsubscribers = new Map<string, () => void>();
  private readonly listeners = new Set<() => void>();
  private snapshots: readonly SessionSnapshot[] = [];
  private interfaceTheme: TerminalColorScheme;
  private themePreset: TerminalThemePreset;
  private resizeSources = new Set<"split" | "sidebar">();
  private defaultTransferPicker: TerminalTransferPicker = (operation) =>
    operation();

  constructor(interfaceTheme: TerminalColorScheme = "dark", themePreset: TerminalThemePreset = "paper") {
    this.interfaceTheme = interfaceTheme;
    this.themePreset = themePreset;
  }

  getSnapshot = (): readonly SessionSnapshot[] => this.snapshots;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  get(sessionId: string): SessionRuntime | undefined {
    return this.runtimes.get(sessionId);
  }
  setDefaultTransferPicker(picker: TerminalTransferPicker): void {
    this.defaultTransferPicker = picker;
    for (const runtime of this.runtimes.values())
      runtime.setDefaultTransferPicker(picker);
  }

  open(
    sessionId: string,
    host: Host,
    commonKeyPath: string | null,
    settings: TerminalSettings = defaultTerminalSettings,
    defaultFontSize = settings.fontSize,
    recovery?: {
      managedSession: ManagedSession;
      recordId: string;
      expectedConfigRevision?: string;
    },
    source: SessionSource = "saved-ssh",
    localShell?: LocalSshShell,
  ): SessionRuntime {
    const existing = this.runtimes.get(sessionId);
    if (existing) return existing;
    const runtime = new SessionRuntime(
      sessionId,
      host,
      commonKeyPath,
      settings,
      defaultFontSize,
      this.interfaceTheme,
      recovery,
      this.history,
      source,
      localShell,
      this.themePreset,
    );
    runtime.setDefaultTransferPicker(this.defaultTransferPicker);
    runtime.setResizing(this.resizeSources.size > 0);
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
    recovery?: {
      managedSession: ManagedSession;
      recordId: string;
      expectedConfigRevision?: string;
    },
    source: SessionSource = "saved-ssh",
    localShell?: LocalSshShell,
  ): SessionRuntime {
    const existing = this.runtimes.get(sessionId);
    if (existing) return existing;
    const runtime = new SessionRuntime(
      sessionId,
      host,
      null,
      settings,
      defaultFontSize,
      this.interfaceTheme,
      recovery,
      this.history,
      source,
      localShell,
      this.themePreset,
    );
    runtime.setDefaultTransferPicker(this.defaultTransferPicker);
    runtime.setResizing(this.resizeSources.size > 0);
    this.runtimes.set(sessionId, runtime);
    this.unsubscribers.set(sessionId, runtime.subscribe(this.publish));
    this.publish();
    return runtime;
  }

  applySettings(settings: TerminalSettings, preserveFontSize = false): void {
    for (const runtime of this.runtimes.values())
      runtime.applySettings(settings, preserveFontSize);
  }

  setInterfaceTheme(theme: TerminalColorScheme, preset?: TerminalThemePreset): void {
    const nextPreset = preset ?? this.themePreset;
    this.interfaceTheme = theme;
    this.themePreset = nextPreset;
    for (const runtime of this.runtimes.values())
      runtime.setInterfaceTheme(theme, nextPreset);
  }

  setResizing(resizing: boolean, source: "split" | "sidebar" = "split"): void {
    const wasResizing = this.resizeSources.size > 0;
    if (resizing) this.resizeSources.add(source);
    else this.resizeSources.delete(source);
    const isResizing = this.resizeSources.size > 0;
    if (wasResizing !== isResizing) {
      for (const runtime of this.runtimes.values()) runtime.setResizing(isResizing);
    }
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
    this.history.dispose();
    this.publish();
    this.listeners.clear();
  }

  private publish = (): void => {
    this.snapshots = Array.from(this.runtimes.values(), (runtime) =>
      runtime.getSnapshot(),
    );
    for (const listener of this.listeners) listener();
  };
}
