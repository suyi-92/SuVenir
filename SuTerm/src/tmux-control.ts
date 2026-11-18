/** tmux -CC framing is ASCII. Pane octets are unescaped before any text codec. */
export interface TmuxLayout {
  width: number;
  height: number;
  x: number;
  y: number;
  paneId?: string;
  direction?: "horizontal" | "vertical";
  children?: TmuxLayout[];
}

export interface TmuxPane {
  id: string;
  windowId: string;
  width: number;
  height: number;
  x: number;
  y: number;
  active: boolean;
  title: string;
}

export interface TmuxWindow {
  id: string;
  index: number;
  name: string;
  active: boolean;
  layout: TmuxLayout | null;
}

export interface TmuxControlSnapshot {
  sessionId: string | null;
  sessionName: string;
  windows: TmuxWindow[];
  panes: TmuxPane[];
  connected: boolean;
  generation: number;
}
export const tmuxControlLimits = {
  panes: 200,
  windows: 50,
  columns: 1024,
  rows: 512,
  paneCells: 256 * 1024,
  totalCells: 1024 * 1024,
};

const paneStateFormat =
  "#{cursor_x},#{cursor_y},#{alternate_on},#{cursor_flag},#{insert_flag},#{keypad_cursor_flag},#{keypad_flag},#{mouse_standard_flag},#{mouse_button_flag},#{mouse_all_flag},#{mouse_utf8_flag},#{mouse_sgr_flag},#{focus_flag},#{origin_flag},#{wrap_flag},#{bracketed_paste_flag},#{scroll_region_upper},#{scroll_region_lower},#{alternate_saved_x},#{alternate_saved_y}";

export interface TmuxPaneDisplayState {
  x: number;
  y: number;
  alternate: boolean;
  flags: Array<boolean | undefined>;
  top: number;
  bottom: number;
  savedX: number;
  savedY: number;
}

export function parseTmuxPaneDisplayState(
  line: string,
  pane: Pick<TmuxPane, "width" | "height">,
): TmuxPaneDisplayState {
  const fields = line.split(",");
  if (fields.length !== 20)
    throw new Error("tmux pane display state is incomplete");
  const x = Number(fields[0]);
  const y = Number(fields[1]);
  const top = fields[16] ? Number(fields[16]) : 0;
  const bottom = fields[17] ? Number(fields[17]) : pane.height - 1;
  if (
    ![x, y, top, bottom].every(Number.isSafeInteger) ||
    x < 0 ||
    x >= pane.width ||
    y < 0 ||
    y >= pane.height ||
    top < 0 ||
    bottom >= pane.height ||
    top > bottom ||
    !["0", "1"].includes(fields[2])
  )
    throw new Error("tmux pane display state has invalid cursor geometry");
  const flags = fields.slice(3, 16).map((value) => {
    if (value === "") return undefined;
    if (!["0", "1"].includes(value))
      throw new Error("tmux pane display state has invalid modes");
    return value === "1";
  });
  const alternate=fields[2]==="1";
  const rawSavedX=alternate&&fields[18]?Number(fields[18]):0;
  const rawSavedY=alternate&&fields[19]?Number(fields[19]):0;
  if(![rawSavedX,rawSavedY].every(Number.isSafeInteger))throw new Error("tmux saved cursor geometry is invalid");
  // tmux uses -1 when no alternate-screen cursor has been saved and can retain
  // an old coordinate while the normal screen is resized behind a TUI.
  const savedX=Math.max(0,Math.min(pane.width-1,rawSavedX));
  const savedY=Math.max(0,Math.min(pane.height-1,rawSavedY));
  return {
    x,
    y,
    alternate: fields[2] === "1",
    flags,
    top,
    bottom,
    savedX,
    savedY,
  };
}

export function tmuxPaneDisplayControls(
  state: TmuxPaneDisplayState,
): Uint8Array {
  const [
    cursor,
    insert,
    applicationCursor,
    keypad,
    mouseStandard,
    mouseButton,
    mouseAll,
    mouseUtf8,
    mouseSgr,
    focus,
    origin,
    wrap,
    paste,
  ] = state.flags;
  const mode = (
    number: number,
    value: boolean | undefined,
    privateMode = true,
  ) =>
    value === undefined
      ? ""
      : `\x1b[${privateMode ? "?" : ""}${number}${value ? "h" : "l"}`;
  const tracking = mouseAll
    ? 1003
    : mouseButton
      ? 1002
      : mouseStandard
        ? 1000
        : 0;
  const controls =
    `\x1b[?6l\x1b[${state.top + 1};${state.bottom + 1}r` +
    mode(25, cursor) +
    mode(4, insert, false) +
    mode(1, applicationCursor) +
    mode(66, keypad) +
    "\x1b[?9;1000;1002;1003l" +
    (tracking ? mode(tracking, true) : "") +
    mode(1005, mouseUtf8) +
    mode(1006, mouseSgr) +
    mode(1004, focus) +
    mode(7, wrap) +
    mode(2004, paste) +
    mode(6, origin) +
    `\x1b[${state.y - (origin ? state.top : 0) + 1};${state.x + 1}H`;
  return encoder.encode(controls);
}

export function validateTmuxSnapshot(snapshot: TmuxControlSnapshot): void {
  if (
    snapshot.panes.length > tmuxControlLimits.panes ||
    snapshot.windows.length > tmuxControlLimits.windows
  )
    throw new Error("tmux window or pane count exceeds the display budget");
  if (
    new Set(snapshot.panes.map((pane) => pane.id)).size !==
      snapshot.panes.length ||
    new Set(snapshot.windows.map((window) => window.id)).size !==
      snapshot.windows.length
  )
    throw new Error("tmux enumeration contains duplicate identities");
  let cells = 0;
  for (const pane of snapshot.panes) {
    if (
      !/^%\d+$/.test(pane.id) ||
      !/^@\d+$/.test(pane.windowId) ||
      ![pane.width, pane.height, pane.x, pane.y].every(Number.isSafeInteger) ||
      pane.width < 1 ||
      pane.height < 1 ||
      pane.width > tmuxControlLimits.columns ||
      pane.height > tmuxControlLimits.rows ||
      pane.width * pane.height > tmuxControlLimits.paneCells ||
      pane.x < 0 ||
      pane.y < 0
    )
      throw new Error("tmux pane geometry exceeds the display budget");
    cells += pane.width * pane.height;
    if (cells > tmuxControlLimits.totalCells)
      throw new Error("tmux total terminal cells exceed the display budget");
    const window = snapshot.windows.find(
      (window) => window.id === pane.windowId,
    );
    if (!window?.layout)
      throw new Error("tmux pane belongs to an unknown window");
    const leaves: TmuxLayout[] = [];
    const visit = (node: TmuxLayout) => {
      if (node.paneId) leaves.push(node);
      else node.children?.forEach(visit);
    };
    visit(window.layout);
    const leaf = leaves.find((leaf) => leaf.paneId === pane.id);
    if (
      !leaf ||
      leaf.width !== pane.width ||
      leaf.height !== pane.height ||
      leaf.x !== pane.x ||
      leaf.y !== pane.y
    )
      throw new Error(
        "tmux layout changed during enumeration; refresh the remote layout",
      );
  }
  for (const window of snapshot.windows) {
    if (
      !/^@\d+$/.test(window.id) ||
      !Number.isSafeInteger(window.index) ||
      window.index < 0
    )
      throw new Error("tmux window identity or index is invalid");
    const visit = (node: TmuxLayout) => {
      if (
        node.paneId &&
        !snapshot.panes.some(
          (pane) => pane.id === node.paneId && pane.windowId === window.id,
        )
      )
        throw new Error("tmux layout contains an unenumerated pane");
      node.children?.forEach(visit);
    };
    if (window.layout) visit(window.layout);
  }
}

export type TmuxControlEvent =
  | { type: "output"; paneId: string; bytes: Uint8Array; age?: number }
  | { type: "notification"; name: string; arguments: string }
  | {
      type: "response";
      command: number;
      flags: number;
      lines: string[];
      error: boolean;
    }
  | { type: "error"; message: string };

const ascii = new TextDecoder("utf-8");
const encoder = new TextEncoder();
const controlPrefix = encoder.encode("\x1bP1000p");

/** Keep trusted remote output until the channel-ready event arrives. */
export class TmuxControlPrelude {
  private pending = new Uint8Array();
  private length = 0;
  private readonly limit: number;

  constructor(limit = 4 * 1024 * 1024) {
    this.limit = limit;
  }

  take(): Uint8Array {
    const result = this.pending.slice(0, this.length);
    this.clear();
    return result;
  }

  clear(): void {
    this.pending = new Uint8Array();
    this.length = 0;
  }

  append(bytes: Uint8Array): void {
    if (this.length + bytes.length > this.limit) {
      this.clear();
      throw new Error("tmux启动控制输出超过4MiB缓存预算。");
    }
    if (!bytes.length) return;
    const required = this.length + bytes.length;
    if (this.pending.length < required) {
      const capacity = Math.min(this.limit, Math.max(required, 4096, this.pending.length * 2));
      const pending = new Uint8Array(capacity);
      pending.set(this.pending.subarray(0, this.length));
      this.pending = pending;
    }
    this.pending.set(bytes, this.length);
    this.length += bytes.length;
  }
}

export function decodeTmuxOctal(text: string): Uint8Array {
  return decodeTmuxOctalBytes(encoder.encode(text));
}

function decodeTmuxOctalBytes(input: Uint8Array): Uint8Array {
  const bytes: number[] = [];
  for (let index = 0; index < input.length; index += 1) {
    if (input[index] === 92) {
      const octal = input.subarray(index + 1, index + 4);
      if (octal.length === 3 && octal.every(byte => byte >= 48 && byte <= 55)) {
        bytes.push((octal[0] - 48) * 64 + (octal[1] - 48) * 8 + octal[2] - 48);
        index += 3;
        continue;
      }
    }
    bytes.push(input[index]);
  }
  return Uint8Array.from(bytes);
}

export function parseTmuxLayout(value: string): TmuxLayout {
  // The first field is tmux's layout checksum, followed by the recursive tree.
  let position = /^[0-9a-f]{4},/i.test(value) ? 5 : 0;
  let nodes = 0;
  function node(depth: number): TmuxLayout {
    if (++nodes > 256 || depth > 32)
      throw new Error("tmux layout exceeds the pane budget");
    const match = /^(\d+)x(\d+),(\d+),(\d+)/.exec(value.slice(position));
    if (!match) throw new Error("Invalid tmux layout geometry");
    position += match[0].length;
    const [width, height, x, y] = match.slice(1).map(Number);
    if (width < 1 || height < 1 || Math.max(width, height, x, y) > 65535)
      throw new Error("Invalid tmux layout bounds");
    const result: TmuxLayout = { width, height, x, y };
    const separator = value[position];
    if (separator === "{" || separator === "[") {
      position += 1;
      result.direction = separator === "{" ? "horizontal" : "vertical";
      result.children = [node(depth + 1)];
      while (value[position] === ",") {
        position += 1;
        result.children.push(node(depth + 1));
      }
      if (value[position++] !== (separator === "{" ? "}" : "]"))
        throw new Error("Unterminated tmux layout");
    } else {
      const pane = /^,(\d+)/.exec(value.slice(position));
      if (!pane) throw new Error("Missing tmux pane identity");
      position += pane[0].length;
      result.paneId = `%${pane[1]}`;
    }
    return result;
  }
  const result = node(0);
  if (position !== value.length) throw new Error("Trailing tmux layout data");
  return result;
}

/** Chunk-safe parser, including CRLF and tmux's initial DCS wrapper. */
export class TmuxControlParser {
  private pending: number[] = [];
  private response: {
    command: number;
    flags: number;
    lines: string[];
    size: number;
  } | null = null;
  private discarded = false;
  private readonly emit: (event: TmuxControlEvent) => void;
  private readonly maxBytes: number;
  constructor(
    emit: (event: TmuxControlEvent) => void,
    maxBytes = 4 * 1024 * 1024,
  ) {
    this.emit = emit;
    this.maxBytes = maxBytes;
  }

  feed(bytes: Uint8Array): void {
    for (const byte of bytes) {
      if (byte === 10) {
        if (!this.discarded) {
          const input = Uint8Array.from(this.pending);
          this.line(input.at(-1) === 13 ? input.subarray(0, -1) : input);
        }
        this.pending = [];
        this.discarded = false;
      } else if (!this.discarded) {
        if (this.pending.length >= this.maxBytes) {
          this.pending = [];
          this.discarded = true;
          this.emit({
            type: "error",
            message: "tmux control line exceeded the output budget",
          });
        } else this.pending.push(byte);
      }
    }
  }

  reset(): void {
    this.pending = [];
    this.response = null;
    this.discarded = false;
  }

  private line(input: Uint8Array): void {
    let raw = input;
    if (controlPrefix.every((byte, index) => raw[index] === byte))
      raw = raw.subarray(controlPrefix.length);
    if (raw.at(-2) === 27 && raw.at(-1) === 92) raw = raw.subarray(0, -2);
    const line = ascii.decode(raw);
    const begin = /^%begin \d+ (\d+) (\d+)$/.exec(line);
    if (begin) {
      if (this.response)
        this.emit({ type: "error", message: "tmux response was interrupted" });
      this.response = {
        command: Number(begin[1]),
        flags: Number(begin[2]),
        lines: [],
        size: 0,
      };
      return;
    }
    const end = /^%(end|error) \d+ (\d+) (\d+)$/.exec(line);
    if (end && this.response) {
      const response = this.response;
      this.response = null;
      if (response.command !== Number(end[2]))
        this.emit({
          type: "error",
          message: "tmux response identity mismatch",
        });
      else
        this.emit({ type: "response", ...response, error: end[1] === "error" });
      return;
    }
    // tmux guarantees notifications do not interrupt a begin/end response.
    if (this.response) {
      this.response.size += input.length + 1;
      if (this.response.size > this.maxBytes) {
        this.response = null;
        this.emit({
          type: "error",
          message: "tmux command response exceeded the output budget",
        });
      } else this.response.lines.push(line);
      return;
    }
    const output = /^%output (%\d+) /.exec(line);
    if (output) {
      this.emit({
        type: "output",
        paneId: output[1],
        bytes: decodeTmuxOctalBytes(raw.subarray(output[0].length)),
      });
      return;
    }
    const extended = /^%extended-output (%\d+) (\d+) (?:[^:]*): ?/.exec(
      line,
    );
    if (extended) {
      this.emit({
        type: "output",
        paneId: extended[1],
        age: Number(extended[2]),
        bytes: decodeTmuxOctalBytes(raw.subarray(encoder.encode(extended[0]).length)),
      });
      return;
    }
    const notification = /^%([a-z-]+)(?: (.*))?$/.exec(line);
    if (notification)
      this.emit({
        type: "notification",
        name: notification[1],
        arguments: notification[2] ?? "",
      });
  }
}

interface PendingCommand {
  text: string;
  resolve: (lines: string[]) => void;
  reject: (error: Error) => void;
  timeout: ReturnType<typeof setTimeout>;
  onResponse?: (lines: string[]) => void;
}

function identity(value: string, prefix: "%" | "@" | "$"): string {
  if (!new RegExp(`^\\${prefix}\\d+$`).test(value))
    throw new Error("Invalid tmux identity");
  return value;
}

function quoted(value: string): string {
  if (/[\r\n\x00]/.test(value) || value.length > 512)
    throw new Error("Invalid tmux name");
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export interface TmuxControlOptions {
  send: (bytes: Uint8Array) => void | Promise<void>;
  onPaneBytes: (
    paneId: string,
    bytes: Uint8Array,
    replay: boolean,
    reset?: boolean,
  ) => void;
  onChange?: (snapshot: TmuxControlSnapshot) => void;
  onError?: (message: string) => void;
}

/** One instance belongs to one channel attempt. Replace it after reconnecting. */
export class TmuxControlClient {
  readonly parser: TmuxControlParser;
  private snapshot: TmuxControlSnapshot = {
    sessionId: null,
    sessionName: "",
    windows: [],
    panes: [],
    connected: true,
    generation: 0,
  };
  private commands: PendingCommand[] = [];
  private retired = new Set<string>();
  private refreshing = false;
  private refreshAgain = false;
  private enumerationRetries = 0;
  private disposed = false;
  private attached = false;
  private lastCommand = -1;
  private readonly options: TmuxControlOptions;
  constructor(options: TmuxControlOptions) {
    this.options = options;
    this.parser = new TmuxControlParser(this.event);
  }

  getSnapshot(): TmuxControlSnapshot {
    return {
      ...this.snapshot,
      windows: this.snapshot.windows.map((window) => ({ ...window })),
      panes: this.snapshot.panes.map((pane) => ({ ...pane })),
    };
  }

  feed(bytes: Uint8Array): void {
    if (!this.disposed) this.parser.feed(bytes);
  }

  command(text: string): Promise<string[]> {
    return this.enqueue(text);
  }
  private enqueue(
    text: string,
    onResponse?: (lines: string[]) => void,
  ): Promise<string[]> {
    if (this.disposed)
      return Promise.reject(new Error("tmux channel has ended"));
    if (
      /[\r\n\x00]/.test(text) ||
      text.length > 64 * 1024 ||
      this.commands.length >= 64
    )
      return Promise.reject(new Error("tmux command exceeds the queue budget"));
    return new Promise((resolve, reject) => {
      const command: PendingCommand = {
        text,
        resolve,
        reject,
        onResponse,
        timeout: setTimeout(() => {
          this.dispose("tmux command timed out");
        }, 30000),
      };
      this.commands.push(command);
      // One response at a time prevents notifications and the initial attach
      // response from being accidentally associated with another command.
      if (this.attached && this.commands.length === 1)
        this.sendCommand(command);
    });
  }

  async refresh(): Promise<void> {
    if (this.refreshing) {
      this.refreshAgain = true;
      return;
    }
    this.refreshing = true;
    try {
      const session = await this.command(
        "display-message -p '#{session_id}\\t#{session_name}'",
      );
      const windows = await this.command(
        "list-windows -F '#{window_id}\\t#{window_index}\\t#{window_active}\\t#{window_layout}\\t#{window_name}'",
      );
      const panes = await this.command(
        "list-panes -s -F '#{pane_id}\\t#{window_id}\\t#{pane_width}\\t#{pane_height}\\t#{pane_left}\\t#{pane_top}\\t#{pane_active}\\t#{pane_title}'",
      );
      if (this.disposed) return;
      const [sessionId, ...sessionName] = (session[0] ?? "").split(/\t|\\t/);
      if (!/^\$\d+$/.test(sessionId))
        throw new Error(
          "tmux session enumeration returned an invalid identity",
        );
      const nextWindows = windows.map((line) => {
        const [id, index, active, layout, ...name] = line.split(/\t|\\t/);
        return {
          id: identity(id, "@"),
          index: Number(index),
          active: active === "1",
          layout: parseTmuxLayout(layout),
          name: name.join("\t"),
        };
      });
      const nextPanes = panes.map((line) => {
        const [id, windowId, width, height, x, y, active, ...title] =
          line.split(/\t|\\t/);
        return {
          id: identity(id, "%"),
          windowId: identity(windowId, "@"),
          width: Number(width),
          height: Number(height),
          x: Number(x),
          y: Number(y),
          active: active === "1",
          title: title.join("\t"),
        };
      });
      const snapshot = {
        sessionId,
        sessionName: sessionName.join("\t"),
        windows: nextWindows,
        panes: nextPanes,
        connected: true,
        generation: this.snapshot.generation + 1,
      };
      validateTmuxSnapshot(snapshot);
      const live = new Set(nextPanes.map((pane) => pane.id));
      for (const pane of this.snapshot.panes)
        if (!live.has(pane.id)) this.retired.add(pane.id);
      for (const pane of nextPanes) this.retired.delete(pane.id);
      this.enumerationRetries = 0;
      this.snapshot = snapshot;
      this.changed();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (
        /layout changed during enumeration|unknown window|unenumerated pane/u.test(message) &&
        this.enumerationRetries++ < 2
      )
        this.refreshAgain = true;
      else {
        this.enumerationRetries = 0;
        this.options.onError?.(message);
      }
    } finally {
      this.refreshing = false;
      if (this.refreshAgain && !this.disposed) {
        this.refreshAgain = false;
        void this.refresh();
      }
    }
  }

  split(
    paneId: string,
    direction: "horizontal" | "vertical",
  ): Promise<string[]> {
    return this.command(
      `split-window -${direction === "horizontal" ? "h" : "v"} -t ${identity(paneId, "%")}`,
    );
  }
  resize(paneId: string, width: number, height: number): Promise<string[]> {
    if (
      ![width, height].every(
        (value) => Number.isInteger(value) && value > 0 && value <= 65535,
      )
    )
      return Promise.reject(new Error("Invalid tmux dimensions"));
    return this.command(
      `resize-pane -t ${identity(paneId, "%")} -x ${width} -y ${height}`,
    );
  }
  rename(windowId: string, name: string): Promise<string[]> {
    return this.command(
      `rename-window -t ${identity(windowId, "@")} ${quoted(name)}`,
    );
  }
  selectWindow(windowId: string): Promise<string[]> {
    return this.command(`select-window -t ${identity(windowId, "@")}`);
  }
  selectPane(paneId: string): Promise<string[]> {
    return this.command(`select-pane -t ${identity(paneId, "%")}`);
  }
  closePane(paneId: string): Promise<string[]> {
    return this.command(`kill-pane -t ${identity(paneId, "%")}`);
  }
  sendPane(paneId: string, bytes: Uint8Array): Promise<string[]> {
    if (bytes.length > 4096)
      return Promise.reject(new Error("tmux input chunk exceeds 4096 bytes"));
    if (!bytes.length) return Promise.resolve([]);
    return this.command(
      `send-keys -H -t ${identity(paneId, "%")} ${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(" ")}`,
    );
  }

  /** Explicit history redraw. Consumers reset pane display before replay=true. */
  async capture(paneId: string): Promise<void> {
    const id = identity(paneId, "%");
    const stateCommand = `display-message -p -t ${id} '${paneStateFormat}'`;
    const geometry = () =>
      this.snapshot.panes.find((pane) => pane.id === id) ?? {
        width: tmuxControlLimits.columns,
        height: tmuxControlLimits.rows,
      };
    let state = parseTmuxPaneDisplayState(
      (await this.command(stateCommand))[0] ?? "",
      geometry(),
    );
    for (let retry = 0; retry < 3; retry++) {
      // Commit replacement bytes at the response boundary so later %output
      // in the same channel chunk remains after the replacement snapshot.
      if (state.alternate) {
        await this.enqueue(
          `capture-pane -p -e -C -a -t ${id} -S -`,
          (lines) => {
            if (!this.disposed && !this.retired.has(id))
              this.options.onPaneBytes(
                id,
                decodeTmuxOctal(
                  lines.join("\r\n") +
                    `\x1b[${state.savedY + 1};${state.savedX + 1}H`,
                ),
                true,
                true,
              );
          },
        );
      }
      await this.enqueue(`capture-pane -p -e -C -t ${id} -S -`, (lines) => {
        if (this.disposed || this.retired.has(id)) return;
        const screen =
          (state.alternate ? "\x1b[?1049h" : "") +
          "\x1b[?6l\x1b[r\x1b[H" +
          lines.join("\r\n");
        this.options.onPaneBytes(
          id,
          decodeTmuxOctal(screen),
          true,
          !state.alternate,
        );
      });
      let next = state;
      await this.enqueue(stateCommand, (lines) => {
        next = parseTmuxPaneDisplayState(lines[0] ?? "", geometry());
        if (
          !this.disposed &&
          !this.retired.has(id) &&
          next.alternate === state.alternate
        )
          this.options.onPaneBytes(
            id,
            tmuxPaneDisplayControls(next),
            true,
            false,
          );
      });
      if (next.alternate === state.alternate) return;
      state = next;
    }
    throw new Error(
      "tmux active screen changed repeatedly during history capture",
    );
  }

  dispose(reason = "tmux channel ended"): void {
    if (this.disposed) return;
    this.disposed = true;
    this.parser.reset();
    for (const command of this.commands.splice(0)) {
      clearTimeout(command.timeout);
      command.reject(new Error(reason));
    }
    this.snapshot = { ...this.snapshot, connected: false };
    this.changed();
  }

  private sendCommand(command: PendingCommand): void {
    Promise.resolve(
      this.options.send(encoder.encode(`${command.text}\n`)),
    ).catch((error) => this.dispose(String(error)));
  }
  private changed(): void {
    this.options.onChange?.(this.getSnapshot());
  }
  private event = (event: TmuxControlEvent): void => {
    if (this.disposed) return;
    if (event.type === "output") {
      if (!this.retired.has(event.paneId))
        this.options.onPaneBytes(event.paneId, event.bytes, false);
    } else if (event.type === "response") {
      if (!this.attached) {
        this.attached = true;
        this.lastCommand = event.command;
        if (event.error) {
          this.dispose(event.lines.join("\n") || "tmux attach failed");
          return;
        }
        if (this.commands[0]) this.sendCommand(this.commands[0]);
        return;
      }
      if (event.command <= this.lastCommand) return;
      this.lastCommand = event.command;
      const command = this.commands.shift();
      if (!command) return; // Initial attach emits its own begin/end frame.
      clearTimeout(command.timeout);
      if (event.error)
        command.reject(
          new Error(event.lines.join("\n") || "tmux command failed"),
        );
      else {
        try {
          command.onResponse?.(event.lines);
          command.resolve(event.lines);
        } catch (error) {
          command.reject(
            error instanceof Error ? error : new Error(String(error)),
          );
        }
      }
      if (this.commands[0]) this.sendCommand(this.commands[0]);
    } else if (event.type === "error") this.options.onError?.(event.message);
    else {
      if (event.name === "exit") {
        this.dispose(event.arguments || "tmux session ended");
        return;
      }
      if (
        [
          "session-changed",
          "session-renamed",
          "sessions-changed",
          "window-add",
          "window-close",
          "window-renamed",
          "window-pane-changed",
          "layout-change",
          "unlinked-window-add",
          "unlinked-window-close",
          "unlinked-window-renamed",
        ].includes(event.name)
      )
        void this.refresh();
      if (event.name === "layout-change") {
        const [windowId, layout] = event.arguments.split(" ");
        const window = this.snapshot.windows.find(
          (item) => item.id === windowId,
        );
        if (window) {
          try {
            const tree = parseTmuxLayout(layout);
            const leaves: TmuxLayout[] = [];
            const visit = (node: TmuxLayout) => {
              if (node.paneId) leaves.push(node);
              else node.children?.forEach(visit);
            };
            visit(tree);
            const old = this.snapshot.panes.filter(
              (pane) => pane.windowId === windowId,
            );
            const panes = leaves.map((leaf) => ({
              ...(old.find((pane) => pane.id === leaf.paneId) ?? {
                id: leaf.paneId!,
                windowId,
                active: false,
                title: leaf.paneId!,
              }),
              width: leaf.width,
              height: leaf.height,
              x: leaf.x,
              y: leaf.y,
            }));
            const next = {
              ...this.snapshot,
              windows: this.snapshot.windows.map((item) =>
                item.id === windowId ? { ...item, layout: tree } : item,
              ),
              panes: [
                ...this.snapshot.panes.filter(
                  (pane) => pane.windowId !== windowId,
                ),
                ...panes,
              ],
              generation: this.snapshot.generation + 1,
            };
            validateTmuxSnapshot(next);
            for (const pane of old)
              if (!panes.some((item) => item.id === pane.id))
                this.retired.add(pane.id);
            for (const pane of panes) this.retired.delete(pane.id);
            this.snapshot = next;
            this.changed();
          } catch (error) {
            this.options.onError?.(String(error));
          }
        }
      }
    }
  };
}
