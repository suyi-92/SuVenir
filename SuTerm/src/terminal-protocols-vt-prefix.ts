/** Retains the unfinished VT parser input needed after a screen checkpoint. */
export class TerminalVtPrefix {
  private mode: "ground" | "escape" | "csi" | "string" = "ground";
  private parts: string[] = [];
  private length = 0;
  private osc = false;
  private escaped = false;
  private intermediate = false;
  private header = 0;
  readonly limit: number;
  constructor(limit = 16 * 1024 * 1024) { this.limit = limit; }
  reset() { this.mode = "ground"; this.parts = []; this.length = 0; this.osc = false; this.escaped = false; this.intermediate = false; this.header = 0; }
  private append(text: string) {
    if (!text) return;
    if (this.length + text.length > this.limit) { this.reset(); throw new Error("未完成 VT 控制序列超过 16 MiB 快照预算。"); }
    this.parts.push(text); this.length += text.length;
  }
  feed(text: string) {
    let index = 0;
    const len = text.length;
    if (this.mode === "ground") {
      while (index < len) {
        const code = text.charCodeAt(index);
        if (code === 0x1b || code === 0x18 || code === 0x1a || (code >= 0x90 && code <= 0x9f)) break;
        index++;
      }
      if (index === len) return;
    }
    let start = this.mode === "ground" ? -1 : 0;
    for (; index < len; index++) {
      const code = text.charCodeAt(index);
      if (code === 0x18 || code === 0x1a) { this.reset(); start = -1; continue; }
      if (this.mode === "string") {
        if (code === 0x9c || (this.osc && code === 7) || (this.escaped && code === 0x5c)) { this.reset(); start = -1; continue; }
        if (!this.escaped) { if (code === 0x1b) this.escaped = true; continue; }
        // ESC followed by a different introducer aborts the old string.
        this.reset(); this.mode = "escape"; this.parts = ["\x1b"]; this.length = 1; start = index;
      }
      if (code === 0x90 || code === 0x98 || code === 0x9b || code === 0x9d || code === 0x9e || code === 0x9f) {
        this.reset(); start = index;
        this.mode = code === 0x9b ? "csi" : "string"; this.osc = code === 0x9d; this.header = 1; continue;
      }
      if (this.mode === "ground") {
        if (code === 0x1b) { this.mode = "escape"; this.intermediate = false; start = index; }
        continue;
      }
      if (code === 0x1b) { this.reset(); this.mode = "escape"; start = index; continue; }
      if (this.mode === "escape") {
        if (code >= 0x20 && code <= 0x2f) { this.intermediate = true; continue; }
        if (code < 0x30 || code > 0x7e) continue;
        if (!this.intermediate && code === 0x5b) this.mode = "csi";
        else if (!this.intermediate && (code === 0x50 || code === 0x58 || code === 0x5d || code === 0x5e || code === 0x5f)) {
          this.mode = "string"; this.osc = code === 0x5d; this.header = this.length + index - start + 1;
        } else { this.reset(); start = -1; }
      } else if (this.mode === "csi" && code >= 0x40 && code <= 0x7e) { this.reset(); start = -1; }
    }
    if (this.mode !== "ground" && start >= 0) this.append(text.slice(start));
  }
  get hasPendingSequence(): boolean { return this.mode !== "ground"; }
  get prefix(): string {
    const raw = this.parts.join("");
    // C0 controls executed while building an ESC/CSI header are already
    // represented in the serialized cursor state and must not execute twice.
    const strip = (value: string) => value.replace(/[\x00-\x17\x19\x1c-\x1f]/gu, "");
    const prefix = this.mode === "string" ? strip(raw.slice(0, this.header)) + raw.slice(this.header) : strip(raw);
    if (new TextEncoder().encode(prefix).length > this.limit) throw new Error("未完成 VT 控制序列超过快照字节预算。");
    return prefix;
  }
}
