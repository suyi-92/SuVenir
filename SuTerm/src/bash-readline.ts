import type { IMarker, Terminal } from "@xterm/xterm";
import type { TerminalInputOrigin } from "./terminal-adapter";

// The Bash hook binds just these columns, in the current generation's keymap.
const columns = 512;
const ascii = /^[ -~]*$/u;

interface EditLine {
  marker: IMarker;
  generation: string;
  width: number;
  start: number;
  expected: string;
  point: number;
  awaitingEcho: boolean;
}

/** Compare the current row to the local input echo. The bounded expectation
 * lives only in this runtime and is cleared on the next prompt or unknown input. */
export class BashReadlineCursor {
  private edit: EditLine | undefined;
  constructor(private readonly terminal: Terminal) {}

  reset(): void {
    this.edit?.marker.dispose();
    this.edit = undefined;
  }

  start(generation: string): void {
    this.reset();
    const buffer = this.terminal.buffer.active;
    if (!this.editorScreen() || buffer.cursorX >= this.terminal.cols - 1 || buffer.getLine(buffer.baseY + buffer.cursorY)?.isWrapped) return;
    const marker = this.terminal.registerMarker();
    if (marker) this.edit = { marker, generation, width: this.terminal.cols, start: buffer.cursorX, point: 0, expected: "", awaitingEcho: false };
  }

  beforeOutput(): void {
    if (this.edit && !this.edit.awaitingEcho) this.reset();
  }

  afterOutput(): void {
    const edit = this.edit;
    if (!edit) return;
    if (!this.editorRow(edit)) this.reset();
    else if (this.matches(edit)) edit.awaitingEcho = false;
  }

  acceptInput(data: string | Uint8Array, origin: TerminalInputOrigin): void {
    const edit = this.edit;
    if (!edit || origin === "readline-cursor") return;
    if (typeof data !== "string" || !["input", "paste", "command"].includes(origin)) { this.reset(); return; }
    const bracketed = data.startsWith("\x1b[200~") && data.endsWith("\x1b[201~");
    const inserted = bracketed ? data.slice(6, -6) : data;
    const { point, expected } = edit;
    if (ascii.test(inserted)) {
      const length = expected.length + inserted.length;
      // A line that can wrap or trigger Readline's horizontal scroll is out of scope.
      if (edit.start + length >= edit.width - 1 || length >= columns) { this.reset(); return; }
      edit.expected = expected.slice(0, point) + inserted + expected.slice(point);
      edit.point += inserted.length;
    } else if (origin === "input" && data === "\x7f") {
      if (point > 0) edit.expected = expected.slice(0, point - 1) + expected.slice(point);
      edit.point = Math.max(0, point - 1);
    } else if (origin === "input" && (data === "\x1b[D" || data === "\x1b[C")) {
      edit.point = Math.max(0, Math.min(expected.length, point + (data.endsWith("D") ? -1 : 1)));
    } else {
      this.reset(); return;
    }
    edit.awaitingEcho ||= edit.point !== point || edit.expected !== expected;
  }

  inputAt(clientX: number, clientY: number, bounds: DOMRect, generation: string): string | undefined {
    const edit = this.edit;
    const terminal = this.terminal;
    const buffer = terminal.buffer.active;
    if (!edit || edit.generation !== generation || edit.awaitingEcho || !this.editorRow(edit)
      || buffer.viewportY !== buffer.baseY || !this.matches(edit)) return undefined;
    if (!bounds.width || !bounds.height || clientX < bounds.left || clientX >= bounds.right
      || clientY < bounds.top || clientY >= bounds.bottom) return undefined;
    const row = Math.floor((clientY - bounds.top) * terminal.rows / bounds.height);
    if (row !== buffer.cursorY) return undefined;
    const col = Math.floor((clientX - bounds.left) * terminal.cols / bounds.width) - edit.start;
    if (col < 0 || col > edit.expected.length || col === edit.point) return undefined;
    edit.point = col;
    edit.awaitingEcho = true;
    return `\x1b[>suterm;${generation};${col}~`;
  }

  isEmptyAt(generation: string): boolean {
    const edit = this.edit;
    return !!edit && edit.generation === generation && edit.expected === "" && !edit.awaitingEcho
      && this.editorRow(edit) && this.matches(edit);
  }

  private editorScreen(): boolean {
    const { buffer, modes } = this.terminal;
    return buffer.active.type === "normal" && modes.bracketedPasteMode && modes.mouseTrackingMode === "none";
  }

  private editorRow(edit: EditLine): boolean {
    const buffer = this.terminal.buffer.active;
    return this.editorScreen() && this.terminal.cols === edit.width && !edit.marker.isDisposed
      && buffer.baseY + buffer.cursorY === edit.marker.line && !buffer.getLine(edit.marker.line)?.isWrapped;
  }

  private matches(edit: EditLine): boolean {
    const buffer = this.terminal.buffer.active;
    if (buffer.cursorX !== edit.start + edit.point) return false;
    const line = buffer.getLine(edit.marker.line);
    if (!line || buffer.getLine(edit.marker.line + 1)?.isWrapped) return false;
    const cell = buffer.getNullCell();
    for (let col = edit.start; col < edit.width; col++) {
      if (!line.getCell(col, cell)) return false;
      const content = cell.getChars();
      if (col < edit.start + edit.expected.length) {
        if (cell.getWidth() !== 1 || content !== edit.expected[col - edit.start]) return false;
      } else if (content) return false;
    }
    return true;
  }
}
