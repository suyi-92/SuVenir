const pasteStart = "\x1b[200~";
const pasteEnd = "\x1b[201~";
const inverse = "\x1b[7m";
const normal = "\x1b[27m";

export function singleLineBracketedPaste(frame: string, availableCells: number): string | undefined {
  if (!frame.startsWith(pasteStart) || !frame.endsWith(pasteEnd)) return;
  const text = frame.slice(pasteStart.length, -pasteEnd.length);
  if (!text || text.length > 512 || /[\u0000-\u001f\u007f-\u009f]/u.test(text)) return;
  let cells = 0;
  for (const character of text) cells += character.charCodeAt(0) < 128 ? 1 : 2;
  return cells < availableCells ? text : undefined;
}

/** Match only the next exact Readline paste echo while the original prompt is still visible. */
export class ReadlinePasteEcho {
  private pending?: { texts: string[]; availableCells: number; commandTail: string; buffered: string; current(): boolean; timer: ReturnType<typeof setTimeout> };
  private readonly writeUnchanged: (text: string) => void;

  constructor(writeUnchanged: (text: string) => void) {
    this.writeUnchanged = writeUnchanged;
  }

  expect(text: string, current: () => boolean, commandBeforeCursor = "", availableCells = 513): void {
    this.release();
    // Readline can repaint its previous highlighted paste before echoing the next.
    // Restrict the repaint to exact ASCII cells already visible before the cursor.
    const commandTail = /[\x20-\x7e]{0,512}$/u.exec(commandBeforeCursor)?.[0] ?? "";
    this.pending = { texts: [text], availableCells, commandTail, buffered: "", current, timer: setTimeout(() => this.release(), 1500) };
  }

  get hasPending(): boolean { return this.pending !== undefined; }

  append(text: string): boolean {
    const pending = this.pending;
    if (!pending || !pending.current() || pending.texts.length >= 32
      || !pending.texts.every(value => /^[\x20-\x7e]+$/u.test(value)) || !/^[\x20-\x7e]+$/u.test(text)) return false;
    const cells = pending.texts.reduce((sum, value) => sum + value.length, text.length);
    if (cells > 512 || cells >= pending.availableCells) return false;
    pending.texts.push(text);
    return true;
  }

  display(text: string): string {
    const pending = this.pending;
    if (!pending) return text;
    const original = pending.buffered + text;
    if (pending.current()) {
      let output = original, filtered = "", commandTail = pending.commandTail;
      for (const pasted of pending.texts) {
        const backspaces = /^\x08*/u.exec(output)![0].length;
        const repaint = backspaces && backspaces <= commandTail.length
          ? "\b".repeat(backspaces) + commandTail.slice(-backspaces) : "";
        // Readline's insert-mode optimization may shift the old region right
        // by precisely the new ASCII paste width before repainting that region.
        const repaints = [repaint];
        if (repaint && /^[\x20-\x7e]+$/u.test(pasted))
          repaints.push("\b".repeat(backspaces) + `\x1b[${pasted.length}@` + commandTail.slice(-backspaces));
        const echoes = repaints.map(prefix => ({ prefix, text: prefix + inverse + pasted + normal }));
        const matched = echoes.find(echo => output.startsWith(echo.text));
        if (!matched && ((backspaces && output.length === backspaces && repaint) || echoes.some(echo => echo.text.startsWith(output)))) {
          pending.buffered = original;
          return "";
        }
        if (!matched) {
          this.clear();
          return original;
        }
        filtered += matched.prefix + pasted + normal;
        output = output.slice(matched.text.length);
        commandTail = (commandTail + pasted).slice(-512);
      }
      this.clear();
      return filtered + output;
    }
    this.clear();
    return original;
  }

  release(): void {
    const buffered = this.pending?.buffered;
    this.clear();
    if (buffered) this.writeUnchanged(buffered);
  }

  private clear(): void {
    if (this.pending) clearTimeout(this.pending.timer);
    this.pending = undefined;
  }
}
