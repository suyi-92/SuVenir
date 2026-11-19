const pasteStart = "\x1b[200~";
const pasteEnd = "\x1b[201~";
const inverse = "\x1b[7m";
const normal = "\x1b[27m";
const ascii = /^[\x20-\x7e]+$/u;
const pasteLimit = 512;

export function singleLineBracketedPaste(frame: string, availableCells: number): string | undefined {
  if (availableCells <= 0 || !frame.startsWith(pasteStart) || !frame.endsWith(pasteEnd)) return;
  const text = frame.slice(pasteStart.length, -pasteEnd.length);
  if (!text || text.length > pasteLimit || /[\u0000-\u001f\u007f-\u009f]/u.test(text)) return;
  if (ascii.test(text)) return text;
  let cells = 0;
  for (const character of text) cells += character.charCodeAt(0) < 128 ? 1 : 2;
  return cells < availableCells ? text : undefined;
}

interface Echo {
  marked: string;
  plain: string;
}

function wrappedEcho(text: string, availableCells: number, columns: number, replay: boolean): Echo {
  let marked = "", plain = "";
  const add = (part: string) => {
    marked += inverse + part + normal;
    plain += part + normal;
  };
  let offset = availableCells;
  add(text.slice(0, offset));
  while (offset < text.length) {
    add(text[offset]);
    // Bash in the C locale returns to column zero and prints that cell again.
    if (replay) {
      marked += "\r";
      plain += "\r";
    }
    const end = Math.min(offset + columns, text.length);
    const rest = text.slice(offset + (replay ? 0 : 1), end);
    if (rest) add(rest);
    offset = end;
  }
  if ((text.length - availableCells) % columns === 0) {
    // Readline writes one blank to enter the next row at the exact margin.
    marked += " \r";
    plain += " \r";
  }
  return { marked, plain };
}

/** Match only the next exact Readline paste echo while the original prompt is still visible. */
export class ReadlinePasteEcho {
  private pending?: {
    texts: string[];
    availableCells: number;
    columns: number;
    commandTail: string;
    buffered: string;
    current(advance?: number): boolean;
    timer: ReturnType<typeof setTimeout>;
  };
  private followup?: Echo & { buffered: string; current(): boolean; timer: ReturnType<typeof setTimeout> };
  private readonly writeUnchanged: (text: string) => void;

  constructor(writeUnchanged: (text: string) => void) {
    this.writeUnchanged = writeUnchanged;
  }

  expect(text: string, current: (advance?: number) => boolean, commandBeforeCursor = "", availableCells = 513, columns = availableCells): void {
    this.release();
    // Readline can repaint its previous highlighted paste before echoing the next.
    // Restrict the repaint to exact ASCII cells already visible before the cursor.
    const commandTail = /[\x20-\x7e]{0,512}$/u.exec(commandBeforeCursor)?.[0] ?? "";
    this.pending = { texts: [text], availableCells, columns, commandTail, buffered: "", current, timer: setTimeout(() => this.release(), 1500) };
  }

  get hasPending(): boolean { return this.pending !== undefined; }

  append(text: string): boolean {
    const pending = this.pending;
    if (!pending || !pending.current() || pending.texts.length >= 32
      || !pending.texts.every(value => ascii.test(value)) || !ascii.test(text)) return false;
    const used = pending.texts.reduce((sum, value) => sum + value.length, 0);
    // An already wrapped paste can move its prior repaint off the prompt row.
    if (used >= pending.availableCells || used + text.length > pasteLimit) return false;
    pending.texts.push(text);
    return true;
  }

  display(text: string): string {
    const followup = this.followup;
    if (followup) {
      const output = followup.buffered + text;
      if (followup.current()) {
        if (output.startsWith(followup.marked)) {
          this.clear();
          return followup.plain + output.slice(followup.marked.length);
        }
        if (followup.marked.startsWith(output)) {
          followup.buffered = output;
          return "";
        }
      }
      this.clear();
      return output;
    }
    const pending = this.pending;
    if (!pending) return text;
    const original = pending.buffered + text;
    if (pending.current()) {
      let output = original, filtered = "", commandTail = pending.commandTail;
      let used = 0;
      for (const pasted of pending.texts) {
        const backspaces = /^\x08*/u.exec(output)![0].length;
        const repaint = backspaces && backspaces <= commandTail.length
          ? "\b".repeat(backspaces) + commandTail.slice(-backspaces) : "";
        // Readline's insert-mode optimization may shift the old region right
        // by precisely the new ASCII paste width before repainting that region.
        const repaints = [repaint];
        if (repaint && ascii.test(pasted))
          repaints.push("\b".repeat(backspaces) + `\x1b[${pasted.length}@` + commandTail.slice(-backspaces));
        const available = pending.availableCells - used;
        const wraps = ascii.test(pasted) && pasted.length >= available;
        const variants = wraps ? [wrappedEcho(pasted, available, pending.columns, true),
          wrappedEcho(pasted, available, pending.columns, false)] : [{ marked: inverse + pasted + normal, plain: pasted + normal }];
        const echoes = repaints.flatMap(prefix => variants.map(echo => ({ marked: prefix + echo.marked, plain: prefix + echo.plain })));
        const matched = echoes.find(echo => output.startsWith(echo.marked));
        const partial = echoes.find(echo => echo.marked.length > output.length && echo.marked.startsWith(output));
        if (!matched && (partial || (backspaces && output.length === backspaces && repaint))) {
          pending.buffered = original;
          return "";
        }
        if (!matched) {
          this.clear();
          return original;
        }
        filtered += matched.plain;
        output = output.slice(matched.marked.length);
        used += pasted.length;
        commandTail = (commandTail + pasted).slice(-pasteLimit);
        if (partial && partial.marked.startsWith(matched.marked)) {
          // When the last row contains one cell, the C-locale replay can arrive
          // after the complete UTF-8-locale echo. Display the proven part now.
          const advance = used;
          this.pending = undefined;
          this.followup = { marked: partial.marked.slice(matched.marked.length), plain: partial.plain.slice(matched.plain.length),
            buffered: output, current: () => pending.current(advance), timer: pending.timer };
          return filtered;
        }
      }
      this.clear();
      return filtered + output;
    }
    this.clear();
    return original;
  }

  release(): void {
    const buffered = this.pending?.buffered ?? this.followup?.buffered;
    this.clear();
    if (buffered) this.writeUnchanged(buffered);
  }

  private clear(): void {
    if (this.pending) clearTimeout(this.pending.timer);
    if (this.followup) clearTimeout(this.followup.timer);
    this.pending = undefined;
    this.followup = undefined;
  }
}
