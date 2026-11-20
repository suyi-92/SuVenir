export const shellKinds = ["bash", "zsh", "fish", "nushell", "powershell"] as const;
export type ShellKind = typeof shellKinds[number];
export const shellKindLabels: Record<ShellKind, string> = { bash: "Bash", zsh: "Zsh", fish: "Fish", nushell: "Nushell", powershell: "PowerShell" };
export const shellMetadataPayloadLimit = 384 * 1024;
export interface ShellBinding {
  hostId: string;
  channelId: string;
  attempt: string;
  generation: string;
  token: string;
}
export interface ShellIntegrationEvent {
  binding: ShellBinding;
  sequence: number;
  kind: "ready" | "prompt" | "edit" | "command" | "command-unavailable" | "finished" | "cwd";
  text: string;
  time: number;
  exitCode?: number;
}
export interface ShellIntegrationSnapshot {
  binding: ShellBinding;
  enabled: boolean;
  ready: boolean;
  timedOut?: boolean;
  shell: string;
  cwd: string;
  sequence: number;
  lastCommand: string;
}
export function createShellBinding(target: { hostId: string; channelId: string; attempt: string }): ShellBinding {
  return { ...target, generation: crypto.randomUUID().replaceAll("-", ""), token: crypto.randomUUID().replaceAll("-", "") };
}
function validBinding(binding: ShellBinding): boolean {
  return [binding.hostId, binding.channelId, binding.attempt].every(value => !!value && value.length <= 4_096)
    && /^[a-f0-9]{32}$/u.test(binding.token) && /^[a-f0-9]{32}$/u.test(binding.generation);
}
export function shellMetadataEncoding(value: string): string | undefined {
  const encodings: Record<string, string> = { utf8: "utf-8", ascii: "utf-8", usascii: "utf-8", "ansix3.41968": "utf-8",
    gb18030: "gb18030", gbk: "gbk", cp936: "gbk", big5: "big5", cp950: "big5", shiftjis: "shift-jis", sjis: "shift-jis", cp932: "shift-jis",
    eucjp: "euc-jp", euckr: "euc-kr", cp949: "euc-kr", windows1252: "windows-1252", cp1252: "windows-1252", iso88591: "windows-1252" };
  if (!/^[A-Za-z0-9_.-]{1,32}$/u.test(value)) return undefined;
  return encodings[value.toLowerCase().replace(/[_-]/gu, "")];
}

/** Remote metadata has no authentication or file-access capabilities. */
export class ShellIntegrationSession {
  private snapshot: ShellIntegrationSnapshot;
  private listeners = new Set<() => void>();
  private eventListeners = new Set<(event: ShellIntegrationEvent) => void>();
  private active = true;
  private readyTimer?: ReturnType<typeof setTimeout>;
  private lastKind: ShellIntegrationEvent["kind"] | undefined;
  private readonly expectedShell?: ShellKind;
  readonly binding: ShellBinding;
  constructor(binding: ShellBinding, expectedShell?: ShellKind) {
    if (!validBinding(binding)) throw new Error("Shell 会话绑定无效。");
    this.expectedShell = expectedShell;
    this.binding = { ...binding };
    this.snapshot = { binding: this.binding, enabled: true, ready: false, shell: "", cwd: "", sequence: 0, lastCommand: "" };
  }
  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  onEvent(listener: (event: ShellIntegrationEvent) => void) { this.eventListeners.add(listener); return () => { this.eventListeners.delete(listener); }; }
  expectReady() {
    this.readyTimer = setTimeout(() => {
      this.readyTimer = undefined;
      if (!this.active || this.snapshot.ready) return;
      this.snapshot = { ...this.snapshot, timedOut: true };
      for (const listener of this.listeners) listener();
    }, 10_000);
  }
  acceptOsc(payload: string, now = Date.now()): boolean {
    if (!this.active || payload.length > shellMetadataPayloadLimit) return false;
    const parts = payload.split(";");
    const version2 = parts[1] === "2";
    if (parts.length !== (version2 ? 8 : 7) || parts[0] !== "suterm" || !["1", "2"].includes(parts[1]) || parts[2] !== this.binding.token
      || parts[3] !== this.binding.generation || !/^[1-9][0-9]{0,14}$/u.test(parts[4])) return false;
    const sequence = Number(parts[4]);
    if (!Number.isSafeInteger(sequence) || sequence <= this.snapshot.sequence
      || !["ready", "prompt", "edit", "command", "command-unavailable", "finished", "cwd"].includes(parts[5])) return false;
    let text: string;
    try {
      const encoding = version2 ? shellMetadataEncoding(parts[6]) : "utf-8";
      if (!encoding) return false;
      const body = parts[version2 ? 7 : 6];
      if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(body)) return false;
      const binary = atob(body);
      text = new TextDecoder(encoding, { fatal: true }).decode(Uint8Array.from(binary, character => character.charCodeAt(0)));
      if (text.includes("\0") || text.length > 65_536) return false;
    } catch { return false; }
    const kind = parts[5] as ShellIntegrationEvent["kind"];
    if (kind === "ready" && this.expectedShell && text !== this.expectedShell && !text.startsWith(`${this.expectedShell} `)) return false;
    if (kind === "cwd" && text.length > 16_384) return false;
    if (kind === "finished" && !/^-?[0-9]{1,10}$/u.test(text)) return false;
    if (kind === "edit" && (!this.snapshot.shell.startsWith("bash ") || text !== "readline-column"
      || this.lastKind !== "prompt" || sequence !== this.snapshot.sequence + 1)) return false;
    this.lastKind = kind;
    if (kind === "ready") clearTimeout(this.readyTimer);
    this.snapshot = { ...this.snapshot, sequence,
      ready: kind === "ready" || this.snapshot.ready,
      ...(kind === "ready" && this.snapshot.timedOut ? { timedOut: false } : {}),
      shell: kind === "ready" ? text : this.snapshot.shell,
      cwd: kind === "cwd" ? text : this.snapshot.cwd,
      lastCommand: kind === "command" ? text : this.snapshot.lastCommand };
    const event: ShellIntegrationEvent = { binding: this.binding, sequence, kind, text, time: now,
      ...(kind === "finished" ? { exitCode: Number(text) } : {}) };
    for (const listener of this.eventListeners) listener(event);
    for (const listener of this.listeners) listener();
    return true;
  }
  dispose() {
    this.active = false;
    clearTimeout(this.readyTimer);
    this.snapshot = { ...this.snapshot, enabled: false, ready: false };
    for (const listener of this.listeners) listener();
    this.listeners.clear(); this.eventListeners.clear();
  }
}

export interface ShellCapability { shell: ShellKind; available: boolean; version: string; reason: string }
export function parseShellCapabilities(output: string): ShellCapability[] {
  return shellKinds.map(shell => {
    const line = output.split(/\r?\n/u).find(value => value.startsWith(`SUTERM_SHELL\t${shell}\t`));
    const version = line?.split("\t").slice(2).join(" ").slice(0, 512) ?? "";
    return { shell, available: !!version, version, reason: version ? "" : "远端未发现此 Shell，可手动选择后在当前会话检测。" };
  });
}
export const shellCapabilityProbe = `for s in bash zsh fish nu pwsh powershell; do
  if command -v "$s" >/dev/null 2>&1; then
    v=$("$s" --version 2>/dev/null | head -n 1 | tr '\\t\\r\\n' '   ')
    case "$s" in nu) n=nushell;; pwsh|powershell) n=powershell;; *) n=$s;; esac
    printf 'SUTERM_SHELL\\t%s\\t%s\\n' "$n" "$v"
  fi
done`;
export const powerShellCapabilityProbe = `[Console]::WriteLine("SUTERM_SHELL" + [char]9 + "powershell" + [char]9 + $PSVersionTable.PSVersion.ToString())`;

export function buildSessionInjection(shell: ShellKind, binding: ShellBinding, script: string, options: { fullCommandCapture?: boolean; metadataEncoding?: string } = {}): string {
  if (!validBinding(binding) || script.length > 65_536 || script.includes("\0")) throw new Error("Shell 注入参数无效。");
  const payload = btoa(String.fromCharCode(...new TextEncoder().encode(script)));
  const metadataEncoding = options.metadataEncoding === undefined ? "" : shellMetadataEncoding(options.metadataEncoding);
  if (metadataEncoding === undefined) throw new Error("Shell 元数据编码不受支持。");
  if (shell === "powershell") return `$env:SUTERM_TOKEN='${binding.token}'; $env:SUTERM_GENERATION='${binding.generation}'; Invoke-Expression ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${payload}')))\r`;
  if (shell === "nushell") return `$env.SUTERM_TOKEN = '${binding.token}'; $env.SUTERM_GENERATION = '${binding.generation}'; ${script}\r`;
  if (shell === "fish") return `set -gx SUTERM_TOKEN '${binding.token}'; set -gx SUTERM_GENERATION '${binding.generation}'; set -gx SUTERM_METADATA_ENCODING '${metadataEncoding}'; printf '%s' '${payload}' | base64 --decode | source\r`;
  return `export SUTERM_TOKEN='${binding.token}' SUTERM_GENERATION='${binding.generation}' SUTERM_CAPTURE_ALL='${options.fullCommandCapture ? "1" : "0"}' SUTERM_METADATA_ENCODING='${metadataEncoding}'; source <(printf '%s' '${payload}' | base64 --decode)\r`;
}

export function buildSessionDisable(shell: ShellKind): string {
  if (shell === "powershell") return "if (Get-Command Disable-SuTermIntegration -ErrorAction SilentlyContinue) { Disable-SuTermIntegration }\r";
  if (shell === "nushell") return "__suterm_disable\r";
  if (shell === "fish") return "functions -q __suterm_disable; and __suterm_disable\r";
  return "typeset -f _suterm_disable >/dev/null 2>&1 && _suterm_disable\r";
}
