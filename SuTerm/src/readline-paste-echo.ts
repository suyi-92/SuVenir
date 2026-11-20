const pasteStart = "\x1b[200~";
const pasteEnd = "\x1b[201~";
const inverse = "\x1b[7m";
const normal = "\x1b[27m";
const eraseToEnd = "\x1b[K";
const ascii = /^[\x20-\x7e]+$/u;
const lineEnding = /[\r\n]/u;
const pasteLimit = 512;

export function bracketedPasteText(frame: string, availableCells: number): string | undefined {
  if (availableCells <= 0 || !frame.startsWith(pasteStart) || !frame.endsWith(pasteEnd)) return;
  const text = frame.slice(pasteStart.length, -pasteEnd.length);
  if (!text || text.length > pasteLimit || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\p{Surrogate}]/u.test(text)) return;
  if (/^[\r\n]+$/u.test(text) || (text.includes("\t") && !lineEnding.test(text))) return;
  return text;
}

interface Echo {
  marked: string;
  plain: string;
}

interface ExpectedPaste {
  text: string;
  singleLineAscii: boolean;
  echoes: Echo[];
  replayAdvance?: number;
}

// Readline uses the shell locale's wcwidth. An exact echo match is still
// required, so a different Unicode width table will leave the stream intact.
function readlineCells(character: string): number {
  if (/[\p{Mn}\p{Me}\u1160-\u11ff\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/u.test(character)) return 0;
  if (/[\u1100-\u115f\u2329\u232a\u2e80-\u303e\u3041-\ua4c6\ua960-\ua97c\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6b\uff01-\uff60\uffe0-\uffe6\u{16fe0}-\u{16fe4}\u{17000}-\u{18d08}\u{1aff0}-\u{1b2ff}\u{1f200}-\u{1f251}\u{20000}-\u{3fffd}]/u.test(character)
    || (/\p{Emoji_Presentation}/u.test(character) && !/\p{Regional_Indicator}/u.test(character))) return 2;
  return 1;
}

interface Glyph {
  text: string;
  cells: number;
}

function wrappedEcho(glyphs: Glyph[], availableCells: number, columns: number, replay: boolean, hardBreak = false): Echo {
  let marked = "";
  let plain = "";
  const write = (text: string, highlight = false) => {
    if (highlight) {
      marked += inverse;
      text += normal;
    }
    marked += text;
    plain += text;
  };
  let offset = 0;
  let available = availableCells;
  let consumedWrapGlyph = false;
  do {
    let part = "";
    while (available > 0 && offset < glyphs.length && glyphs[offset].cells <= available) {
      const glyph = glyphs[offset++];
      part += glyph.text;
      available -= glyph.cells;
    }
    const next = glyphs[offset];
    const pad = available > 0 && next !== undefined;
    // Multibyte Readline can print a NUL at the end of a wrapped hard line
    // after writing its first glyph separately. Keep it in both streams.
    const wrapEnd = hardBreak && consumedWrapGlyph && available > 0 && !next;
    if (part || pad || wrapEnd) write(part + (pad ? " " : wrapEnd ? "\0" : ""), true);
    if (pad) write(eraseToEnd);
    else if (available > 0) break;

    available = columns;
    consumedWrapGlyph = false;
    if (!next?.cells) {
      // A blank enters the next row when there is no printable glyph to wrap it.
      write(!next && hardBreak ? " " : " \r");
      continue;
    }
    write(next.text, true);
    if (replay) {
      // Bash in the C locale returns to column zero and prints that cell again.
      write("\r");
    } else {
      offset++;
      available -= next.cells;
      consumedWrapGlyph = true;
    }
  } while (offset < glyphs.length || available === 0 || (hardBreak && consumedWrapGlyph));
  return { marked, plain };
}

function multilinePaste(text: string, availableCells: number, columns: number): ExpectedPaste {
  const lines = text.split(lineEnding).map((line, index) => {
    const available = index === 0 ? availableCells : columns;
    let column = columns - available;
    const glyphs: Glyph[] = [];
    for (const character of line) {
      if (character === "\t") {
        // Readline expands a tab at the physical column before soft wrapping.
        const spaces = 8 - column % 8;
        for (let count = 0; count < spaces; count++) glyphs.push({ text: " ", cells: 1 });
        column = (column + spaces) % columns;
      } else {
        const cells = readlineCells(character);
        if (column + cells > columns) column = 0;
        glyphs.push({ text: character, cells });
        column = (column + cells) % columns;
      }
    }
    return { glyphs, available };
  });
  const echo = (replay: boolean): Echo => {
    let marked = "", plain = "";
    for (const [index, { glyphs, available }] of lines.entries()) {
      // Consecutive hard breaks share the carriage return across the blank row.
      const separator = index === 0 ? "" : marked.endsWith("\r") ? "\n\r" : "\r\n\r";
      const part = wrappedEcho(glyphs, available, columns, replay, index < lines.length - 1);
      marked += separator + part.marked;
      plain += separator + part.plain;
    }
    return { marked, plain };
  };
  const echoes = [echo(false)];
  let replayAdvance: number | undefined;
  if (/^[\x20-\x7e\t\r\n]+$/u.test(text) && lines.some(({ glyphs, available }) => glyphs.length > available)) {
    echoes.unshift(echo(true));
    // Only the ASCII replay can extend an already complete UTF-8 match.
    // An exact-width hard line emits a soft wrap before the explicit break.
    replayAdvance = lines.reduce((cells, { glyphs, available }, index) => cells + (
      index === lines.length - 1 ? glyphs.length : available + Math.floor((columns - available + glyphs.length) / columns) * columns
    ), 0);
  }
  return { text, singleLineAscii: false, echoes, replayAdvance };
}

function expectedPaste(text: string, availableCells: number, columns: number): ExpectedPaste {
  if (lineEnding.test(text)) return multilinePaste(text, availableCells, columns);
  const singleLineAscii = ascii.test(text);
  const glyphs = Array.from(text, character => ({ text: character, cells: singleLineAscii ? 1 : readlineCells(character) }));
  const echoes = [wrappedEcho(glyphs, availableCells, columns, false)];
  if (singleLineAscii && text.length > availableCells) echoes.unshift(wrappedEcho(glyphs, availableCells, columns, true));
  return { text, singleLineAscii, echoes };
}

/** Match only the next exact Readline paste echo while the original prompt is still visible. */
export class ReadlinePasteEcho {
  private pending?: {
    pastes: ExpectedPaste[];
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
    this.pending = { pastes: [expectedPaste(text, availableCells, columns)], availableCells, columns, commandTail, buffered: "", current,
      timer: setTimeout(() => this.release(), 1500) };
  }

  get hasPending(): boolean { return this.pending !== undefined; }

  append(text: string): boolean {
    const pending = this.pending;
    if (!pending || !pending.current() || pending.pastes.length >= 32
      || !pending.pastes.every(paste => paste.singleLineAscii) || !ascii.test(text)) return false;
    const used = pending.pastes.reduce((sum, paste) => sum + paste.text.length, 0);
    // An already wrapped paste can move its prior repaint off the prompt row.
    if (used >= pending.availableCells || used + text.length > pasteLimit) return false;
    pending.pastes.push(expectedPaste(text, pending.availableCells - used, pending.columns));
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
      for (const paste of pending.pastes) {
        const backspaces = /^\x08*/u.exec(output)![0].length;
        const repaint = backspaces && backspaces <= commandTail.length
          ? "\b".repeat(backspaces) + commandTail.slice(-backspaces) : "";
        // Readline's insert-mode optimization may shift the old region right
        // by precisely the new ASCII paste width before repainting that region.
        const repaints = [repaint];
        if (repaint && paste.singleLineAscii)
          repaints.push("\b".repeat(backspaces) + `\x1b[${paste.text.length}@` + commandTail.slice(-backspaces));
        const echoes = repaints.flatMap(prefix => paste.echoes.map(echo => ({ marked: prefix + echo.marked, plain: prefix + echo.plain })));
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
        used += paste.text.length;
        commandTail = (commandTail + paste.text).slice(-pasteLimit);
        if (partial && partial.marked.startsWith(matched.marked)) {
          // When the last row contains one cell, the C-locale replay can arrive
          // after the complete UTF-8-locale echo. Display the proven part now.
          const advance = paste.replayAdvance ?? used;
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
