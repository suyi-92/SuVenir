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
  private pending?: { text: string; buffered: string; current(): boolean; timer: ReturnType<typeof setTimeout> };
  private readonly writeUnchanged: (text: string) => void;

  constructor(writeUnchanged: (text: string) => void) {
    this.writeUnchanged = writeUnchanged;
  }

  expect(text: string, current: () => boolean): void {
    this.release();
    this.pending = { text, buffered: "", current, timer: setTimeout(() => this.release(), 1500) };
  }

  display(text: string): string {
    const pending = this.pending;
    if (!pending) return text;
    const output = pending.buffered + text;
    const echo = inverse + pending.text + normal;
    if (pending.current()) {
      if (output.startsWith(echo)) {
        this.clear();
        return output.slice(inverse.length);
      }
      if (echo.startsWith(output)) {
        pending.buffered = output;
        return "";
      }
    }
    this.clear();
    return output;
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
