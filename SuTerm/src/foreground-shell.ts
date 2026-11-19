import type { SessionSnapshot } from "./session-runtime";
import type { ToolJobManager } from "./tool-runtime";

export const foregroundShells = ["bash", "zsh", "fish", "powershell"] as const;
export type ForegroundShell = typeof foregroundShells[number];
export const foregroundShellLabels: Record<ForegroundShell, string> = {
  bash: "Bash", zsh: "Zsh", fish: "Fish", powershell: "PowerShell (pwsh)",
};

export interface ForegroundShellEvidence {
  shell: ForegroundShell;
  process: string;
  available: readonly ForegroundShell[];
}

const accountPrompt = /^(?:\([^\r\n)]{1,40}\) )?\[?([\w.-]+@[\w.-]+)(?=[: \]$#>%])[^\r\n]{0,512}?[$#>%] /u;
const knownPrompts = [
  { shell: "bash", pattern: /^(bash-\d+(?:\.\d+){1,2})[$#] /u },
  { shell: "zsh", pattern: /^([\w][\w.-]{0,254})% /u },
  { shell: "powershell", pattern: /^(PS) \/[^\r\n]{0,512}?> /u },
] as const;

export function visibleShellPrompt(text: string, empty: boolean): { identity: string; command: string; shell?: ForegroundShell } | null {
  const read = (match: RegExpExecArray | null, shell?: ForegroundShell) => {
    if (!match) return null;
    const command = text.slice(match[0].length);
    return empty && command ? null : { identity: match[1], command, shell };
  };
  const account = read(accountPrompt.exec(text));
  if (account) return account;
  for (const { shell, pattern } of knownPrompts) {
    const prompt = read(pattern.exec(text), shell);
    if (prompt) return prompt;
  }
  return null;
}

export function canRearmShellPrompt(command: string): boolean {
  // A normal foreground shell can also be reading for a builtin or evaluating a script.
  // Avoid re-arming from potentially continuing or explicitly interactive shell input.
  return !/[;&|`$<>{}\\'"()]/u.test(command)
    && !/^\s*(?:read(?:array)?|mapfile|select|source|\.|eval|exec|for|while|until|if|case|function|trap)(?:\s|$)/iu.test(command);
}

export function shellEchoFingerprint(text: string, previous = 2166136261): number {
  // The live prompt tracker needs to match the echo, without retaining typed commands.
  let fingerprint = previous;
  for (let offset = 0; offset < text.length; offset++) fingerprint = Math.imul(fingerprint ^ text.charCodeAt(offset), 16777619);
  return fingerprint;
}

// An SSH exec channel has no PTY, but shares SSH_CONNECTION with interactive
// channels on the same transport. Accept only a unique tty and foreground job.
const probe = String.raw`import json, os, re, shutil

names = {'bash':'bash', 'zsh':'zsh', 'fish':'fish', 'pwsh':'powershell'}
tuple_id = os.environb.get(b'SSH_CONNECTION', b'')
if len(tuple_id.split()) != 4:
    raise SystemExit(1)
uid = os.getuid()
terms = {}
groups = {}
with os.scandir('/proc') as entries:
    for count, entry in enumerate(entries):
        if count >= 8192:
            raise SystemExit(1)
        if not entry.name.isascii() or not entry.name.isdecimal():
            continue
        try:
            if entry.stat().st_uid != uid:
                continue
            with open(entry.path + '/stat', 'rb') as file:
                stat = file.read(4096).rsplit(b') ', 1)[1].split()
            state, pgrp, tty, foreground = stat[0], int(stat[2]), int(stat[4]), int(stat[5])
            if state in (b'Z', b'X') or tty <= 0 or foreground <= 0:
                continue
            if pgrp == foreground:
                groups.setdefault(tty, []).append((entry.path, pgrp, state, stat[19]))
            with open(entry.path + '/environ', 'rb') as file:
                raw = file.read(65537)
            fields = raw.split(b'\0')
            if len(raw) > 65536 or b'SSH_CONNECTION=' + tuple_id not in fields:
                continue
            for value in fields:
                if value.startswith(b'SSH_TTY=') and re.fullmatch(rb'/dev/pts/[0-9]+', value[8:]):
                    path = value[8:]
                    if os.stat(path).st_rdev == tty:
                        terms.setdefault(tty, set()).add(entry.path)
        except (OSError, ValueError, IndexError):
            continue
if len(terms) != 1:
    raise SystemExit(1)
tty, sources = next(iter(terms.items()))
group = groups.get(tty, [])
if len(group) != 1:
    raise SystemExit(1)
proc, pgrp, state, start = group[0]
if proc not in sources or proc != '/proc/' + str(pgrp) or state != b'S':
    raise SystemExit(1)
executable = os.path.basename(os.readlink(proc + '/exe'))
if executable not in names:
    raise SystemExit(1)
with open(proc + '/cmdline', 'rb') as file:
    args = file.read(4096).rstrip(b'\0').split(b'\0')
if not args or any(arg.lower() not in (b'-i', b'--interactive', b'-nologo', b'-noexit') for arg in args[1:]):
    raise SystemExit(1)
# Reject pid reuse or a foreground job transition during inspection.
with open(proc + '/stat', 'rb') as file:
    current = file.read(4096).rsplit(b') ', 1)[1].split()
if current[0] != state or int(current[2]) != pgrp or int(current[4]) != tty or int(current[5]) != pgrp or current[19] != start:
    raise SystemExit(1)
print(json.dumps({'shell':names[executable], 'process':str(pgrp) + ':' + start.decode('ascii'),
    'available':[kind for exe, kind in names.items() if shutil.which(exe)]}, separators=(',', ':')))`;

function parseEvidence(output: string): ForegroundShellEvidence | null {
  try {
    const value = JSON.parse(output) as ForegroundShellEvidence;
    const allowed = (shell: ForegroundShell) => foregroundShells.includes(shell);
    if (!value || !allowed(value.shell) || typeof value.process !== "string" || !/^\d{1,10}:\d{1,24}$/u.test(value.process)
      || !Array.isArray(value.available) || value.available.length > foregroundShells.length || !value.available.every(allowed)) return null;
    return value;
  } catch { return null; }
}

export function inspectForegroundShell(tools: ToolJobManager, connection: SessionSnapshot, signal: AbortSignal): Promise<ForegroundShellEvidence> {
  return new Promise((resolve, reject) => {
    const unavailable = "无法确认此 SSH 终端的前台 Shell。";
    if (signal.aborted || !connection.transportId || !connection.epoch || !connection.channelId || !connection.securityContext) {
      reject(new Error(unavailable));
      return;
    }
    const id = crypto.randomUUID();
    const command = `python3 -I -c "import base64;exec(base64.b64decode('${btoa(probe)}'))"`;
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let matchedTransport = false, output = "", bytes = 0, settled = false;
    const timer = setTimeout(cancel, 5_500);
    function finish(evidence?: ForegroundShellEvidence) {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", cancel);
      clearTimeout(timer);
      if (evidence) resolve(evidence);
      else reject(new Error(unavailable));
    }
    function cancel() { finish(); tools.cancel(id); }
    signal.addEventListener("abort", cancel, { once: true });
    try {
      tools.startExec(connection.host, connection.commonKeyPath, { id, owner: "monitor", label: "确认终端前台 Shell", command,
        timeoutMs: 5_000, expectedConfigRevision: connection.recoveryConfigRevision ?? connection.host.targetRevision,
        expectedSecurityContext: connection.securityContext, onEvent: event => {
          if (settled) return;
          if (event.type === "transport") {
            matchedTransport = event.transportId === connection.transportId && event.epoch === connection.epoch
              && event.securityContext === connection.securityContext && String(event.channelId) !== connection.channelId;
            if (!matchedTransport) cancel();
          } else if (event.type === "prompt") {
            cancel();
          } else if (event.type === "output" && event.stream === "stdout") {
            bytes += event.data.length;
            if (!matchedTransport || bytes > 1024) { cancel(); return; }
            try { output += decoder.decode(new Uint8Array(event.data), { stream: true }); }
            catch { cancel(); }
          } else if (event.type === "finished") {
            if (!matchedTransport || event.exitCode !== 0 || event.reason !== "completed") { finish(); return; }
            try { finish(parseEvidence(output + decoder.decode()) ?? undefined); }
            catch { finish(); }
          }
        } });
    } catch { finish(); }
  });
}

export function foregroundShellLaunch(source: ForegroundShell, shell: ForegroundShell): string {
  const executable = shell === "powershell" ? "pwsh" : shell;
  const argumentsText = shell === "powershell" ? "-NoLogo" : "-i";
  return source === "powershell" ? `& (Get-Command ${executable} -CommandType Application -ErrorAction Stop) ${argumentsText}\r`
    : `command ${executable} ${argumentsText}\r`;
}
