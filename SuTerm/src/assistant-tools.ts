import { searchCommands, type CommandSortOrder, type SavedCommand } from "./command-storage.ts";
import { hostGroupPath, type Host } from "./hosts.ts";
import type { LinuxMonitorSnapshot } from "./linux-monitor-runtime.ts";
import { forwardActive, type ForwardAttempt } from "./port-forwarding.ts";
import type { SftpConnection, SftpTask } from "./sftp-files.ts";
import type { ToolEvent, ToolJobManager } from "./tool-runtime.ts";

function isSftpReady(conn: SftpConnection): boolean {
  return Boolean(conn.ready && conn.job?.status === "running");
}

function isSftpTaskActive(task: SftpTask): boolean {
  return ["queued", "verifying", "transferring", "completing", "paused"].includes(task.state);
}

export const maxDiagnosticCommandLength = 1024;
export const maxDiagnosticStdoutChars = 8_000;
export const maxDiagnosticStderrChars = 2_500;
export const maxDiagnosticRawBytes = 64 * 1024;
export const maxToolResultBytes = 28 * 1024;
export const defaultDiagnosticTimeoutSec = 20;
export const minDiagnosticTimeoutSec = 5;
export const maxDiagnosticTimeoutSec = 45;

const textEncoder = new TextEncoder();
const ansiPattern = /\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/gu;
const unsafeControlChars = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ud800-\udfff]/gu;
const singleLineControls = /[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/gu;

export function encodeAssistantToolJson(payload: Record<string, unknown>, maxBytes = maxToolResultBytes): string {
  const serialize = (value: Record<string, unknown>) => JSON.stringify(value).replace(unsafeControlChars, "");
  let encoded = serialize(payload);
  if (textEncoder.encode(encoded).length <= maxBytes) return encoded;

  const trimmed: Record<string, unknown> = { ...payload, truncated: true };
  for (const field of ["stderr", "stdout", "output"] as const) {
    if (typeof trimmed[field] !== "string") continue;
    let text = trimmed[field] as string;
    while (text.length > 0 && textEncoder.encode(encoded).length > maxBytes) {
      const nextLen = Math.floor(text.length * 0.7);
      text = nextLen > 64 ? Array.from(text).slice(0, nextLen).join("").trimEnd() : "";
      trimmed[field] = text;
      encoded = serialize(trimmed);
    }
  }
  if (textEncoder.encode(encoded).length <= maxBytes) return encoded;
  return serialize({ ok: false, truncated: true, error: "工具返回结果超过大小上限，已截断。" });
}

export type DiagnosticValidation =
  | { ok: true; command: string }
  | { ok: false; reason: string };

export interface DiagnosticExecTarget {
  host: Host;
  commonKeyPath: string | null;
  configRevision?: string;
}

export interface DiagnosticExecResult {
  ok: boolean;
  reason: "completed" | "cancelled" | "timedOut" | "failed";
  exitCode: number | null;
  stdout: string;
  stderr: string;
  truncated: boolean;
  message: string;
}

export interface WorkbenchSessionSummary {
  sessionId: string;
  hostId: string;
  hostName: string;
  group: string;
  source: string;
  status: string;
  isActive: boolean;
  shell?: string;
  cwd?: string;
}

function cleanLine(value: string, maxChars: number): string {
  const cleaned = value.replace(singleLineControls, " ").replace(/\s+/gu, " ").trim();
  if (!cleaned) return "";
  const chars = Array.from(cleaned);
  return chars.length <= maxChars ? cleaned : chars.slice(0, maxChars).join("").trimEnd();
}

export function stripAnsiAndControls(raw: string, maxChars: number): { text: string; truncated: boolean } {
  const normalized = raw
    .replace(ansiPattern, "")
    .replace(/\r\n/gu, "\n")
    .replace(/\r/gu, "\n")
    .replace(unsafeControlChars, "");
  const chars = Array.from(normalized);
  if (chars.length <= maxChars) {
    return { text: normalized.trimEnd(), truncated: false };
  }
  return {
    text: chars.slice(0, maxChars).join("").trimEnd(),
    truncated: true,
  };
}

export function clampDiagnosticTimeoutSec(raw?: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return defaultDiagnosticTimeoutSec;
  return Math.min(maxDiagnosticTimeoutSec, Math.max(minDiagnosticTimeoutSec, Math.round(raw)));
}

const blockedExecutables = new Set([
  "sudo", "su", "doas", "pkexec", "visudo", "passwd", "chpasswd", "useradd", "usermod", "userdel", "groupadd", "groupdel",
  "rm", "rmdir", "mv", "cp", "dd", "shred", "truncate", "mkfs", "fdisk", "sfdisk", "cfdisk", "parted", "wipefs",
  "mkdir", "touch", "ln", "chmod", "chown", "chgrp", "chattr", "setfacl", "tee", "install", "patch",
  "mount", "umount", "swapon", "swapoff", "reboot", "shutdown", "poweroff", "halt", "init", "telinit",
  "kill", "pkill", "killall", "renice",
  "sh", "bash", "zsh", "fish", "dash", "ksh", "csh", "tcsh", "eval", "exec", "source", ".", "xargs", "nohup", "setsid",
  "python", "python2", "python3", "perl", "ruby", "node", "deno", "bun", "php", "lua",
  "scp", "sftp", "rsync", "wget", "ftp", "tftp", "nc", "ncat", "netcat", "socat", "telnet", "ssh",
  "apt", "apt-get", "dpkg", "yum", "dnf", "rpm", "apk", "pacman", "zypper", "snap", "flatpak", "pip", "pip3", "npm", "pnpm", "yarn", "cargo",
  "iptables", "ip6tables", "ufw", "firewall-cmd", "nft", "tc",
  "at", "batch",
]);

const interactiveExecutables = new Set([
  "vim", "vi", "nvim", "view", "nano", "emacs", "ed",
  "less", "more", "most", "man", "info",
  "watch", "htop", "btop", "atop", "iotop", "iftop", "nethogs", "nload", "glances",
  "tmux", "screen", "byobu",
]);

const allowedEnvNames = new Set(["LANG", "LC_ALL", "LC_CTYPE", "LC_TIME", "LC_MESSAGES", "TZ", "PAGER", "SYSTEMD_PAGER", "GIT_PAGER", "COLUMNS"]);

const allowedSystemctlSubcommands = new Set([
  "status", "is-active", "is-enabled", "is-failed", "show",
  "list-units", "list-unit-files", "list-timers", "list-sockets", "list-dependencies", "cat",
]);

const allowedDockerSubcommands = new Set([
  "ps", "stats", "logs", "inspect", "images", "info", "version", "top", "port", "events",
]);

const allowedGitSubcommands = new Set([
  "status", "log", "diff", "show", "rev-parse", "branch", "remote", "tag", "describe",
]);

interface ParsedSegment {
  tokens: string[];
}

/**
 * Splits a single-line POSIX command into segments across `|`, `&&`, `||`, `;`
 * while respecting single/double quotes and rejecting unclosed quotes or subshell syntax.
 */
function parseCommandSegments(command: string): { ok: true; segments: ParsedSegment[]; unquoted: string } | { ok: false; reason: string } {
  const segments: ParsedSegment[] = [];
  let tokens: string[] = [];
  let current = "";
  let tokenStarted = false;
  let unquoted = "";
  let quote: "'" | "\"" | null = null;

  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote === "'") {
      if (ch === "'") {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (quote === "\"") {
      if (ch === "\"") {
        quote = null;
        continue;
      }
      if (ch === "\\") {
        if (i + 1 >= command.length) return { ok: false, reason: "命令末尾存在未闭合的转义符。" };
        current += command[++i];
        continue;
      }
      if (ch === "`" || (ch === "$" && command[i + 1] === "(")) {
        return { ok: false, reason: "只读诊断禁止使用命令替换（`...` 或 $(...)）。" };
      }
      current += ch;
      continue;
    }

    if (ch === "'" || ch === "\"") {
      quote = ch;
      tokenStarted = true;
      unquoted += "''";
      continue;
    }
    if (ch === "\\") {
      if (i + 1 >= command.length) return { ok: false, reason: "命令末尾存在未闭合的转义符。" };
      const next = command[++i];
      current += next;
      tokenStarted = true;
      unquoted += "x";
      continue;
    }
    if (ch === "`" || (ch === "$" && command[i + 1] === "(")) {
      return { ok: false, reason: "只读诊断禁止使用命令替换（`...` 或 $(...)）。" };
    }
    if ((ch === "<" || ch === ">") && command[i + 1] === "(") {
      return { ok: false, reason: "只读诊断禁止使用进程替换（<(...) 或 >(...)）。" };
    }
    if (ch === "<" && command[i + 1] === "<") {
      return { ok: false, reason: "只读诊断禁止使用 Here-Doc（<<）。" };
    }
    if (ch === "&" && command[i + 1] !== "&" && command[i - 1] !== "&" && command[i - 1] !== ">") {
      return { ok: false, reason: "只读诊断禁止后台驻留执行（&）。" };
    }

    const isAndOr = (ch === "&" && command[i + 1] === "&") || (ch === "|" && command[i + 1] === "|");
    const isSep = isAndOr || ch === "|" || ch === ";";
    if (isSep) {
      if (tokenStarted) {
        tokens.push(current);
        current = "";
        tokenStarted = false;
      }
      if (!tokens.length) {
        return { ok: false, reason: "命令管道或连接符语法不完整。" };
      }
      segments.push({ tokens });
      tokens = [];
      unquoted += " ; ";
      if (isAndOr) i++;
      continue;
    }

    if (/\s/u.test(ch)) {
      if (tokenStarted) {
        tokens.push(current);
        current = "";
        tokenStarted = false;
      }
      unquoted += " ";
      continue;
    }

    current += ch;
    tokenStarted = true;
    unquoted += ch;
  }

  if (quote !== null) {
    return { ok: false, reason: "命令包含未闭合的引号。" };
  }
  if (tokenStarted) tokens.push(current);
  if (!tokens.length) {
    return { ok: false, reason: "命令末尾管道或连接符不完整。" };
  }
  segments.push({ tokens });
  return { ok: true, segments, unquoted };
}

function stripBenignRedirections(unquoted: string): string {
  return unquoted
    .replace(/(?<![\w./-])(?:[12]>&[12]|(?:[12]|&)?>>?\s*\/dev\/null|<\/dev\/null)(?![\w./-])/gu, " ");
}

function stripRedirectionTokens(tokens: readonly string[]): string[] {
  const result: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (/^(?:[12]>&[12]|[12]?>>?\/dev\/null|&>\/dev\/null|<\/dev\/null)$/u.test(token)) continue;
    if (/^(?:[12]?>>?|&>|<)$/u.test(token) && tokens[i + 1] === "/dev/null") {
      i++;
      continue;
    }
    result.push(token);
  }
  return result;
}

function hasFlag(args: readonly string[], shortFlag: string, longFlags: readonly string[] = []): boolean {
  for (const arg of args) {
    if (arg === "--") break;
    if (longFlags.includes(arg) || longFlags.some(flag => arg.startsWith(`${flag}=`))) return true;
    if (shortFlag && arg.startsWith("-") && !arg.startsWith("--") && arg.slice(1).includes(shortFlag)) return true;
  }
  return false;
}

export function inspectDiagnosticCommand(rawCommand: string): DiagnosticValidation {
  if (typeof rawCommand !== "string") {
    return { ok: false, reason: "请提供字符串格式的诊断命令。" };
  }
  if (/[\r\n]/u.test(rawCommand) || singleLineControls.test(rawCommand)) {
    return { ok: false, reason: "远端只读诊断须为单行命令，不能包含换行或控制字符。" };
  }
  const command = rawCommand.trim();
  if (!command) {
    return { ok: false, reason: "诊断命令不能为空。" };
  }
  if (command.length > maxDiagnosticCommandLength) {
    return { ok: false, reason: `诊断命令长度不能超过 ${maxDiagnosticCommandLength} 个字符。` };
  }
  if (/[()]/u.test(command.replace(/'[^']*'|"(?:\\.|[^"\\])*"/gu, ""))) {
    return { ok: false, reason: "只读诊断不支持子 Shell 括号分组。" };
  }

  const parsed = parseCommandSegments(command);
  if (!parsed.ok) return parsed;

  const afterBenignRedirects = stripBenignRedirections(parsed.unquoted);
  if (afterBenignRedirects.includes(">")) {
    return { ok: false, reason: "只读诊断禁止向文件重定向输出（仅允许 >/dev/null 或 2>/dev/null）。" };
  }

  for (const segment of parsed.segments) {
    const cleanedTokens = stripRedirectionTokens(segment.tokens);
    let idx = 0;
    while (idx < cleanedTokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/u.test(cleanedTokens[idx])) {
      const envName = cleanedTokens[idx].split("=", 1)[0];
      if (!allowedEnvNames.has(envName)) {
        return { ok: false, reason: `不允许在只读诊断中覆盖环境变量 ${envName}。` };
      }
      idx++;
    }
    if (idx >= cleanedTokens.length) {
      return { ok: false, reason: "诊断命令缺少可执行程序名称。" };
    }
    if (cleanedTokens[idx] === "env") {
      idx++;
      while (idx < cleanedTokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/u.test(cleanedTokens[idx])) {
        const envName = cleanedTokens[idx].split("=", 1)[0];
        if (!allowedEnvNames.has(envName)) {
          return { ok: false, reason: `不允许通过 env 设置环境变量 ${envName}。` };
        }
        idx++;
      }
      if (idx >= cleanedTokens.length) continue;
    }

    const rawBin = cleanedTokens[idx];
    const bin = (rawBin.split("/").pop() ?? rawBin).toLowerCase();
    const args = cleanedTokens.slice(idx + 1);

    if (interactiveExecutables.has(bin)) {
      return { ok: false, reason: `${bin} 属于交互式终端程序，受管 SSH exec 无 PTY，请改用非交互只读命令。` };
    }
    if (blockedExecutables.has(bin)) {
      return { ok: false, reason: `只读诊断禁止执行 ${bin}，若需修改或提权请在回复中提供代码块供用户放入命令草稿。` };
    }

    if (bin === "top" && !hasFlag(args, "b", ["--batch"])) {
      return { ok: false, reason: "top 须携带 -b（例如 top -bn1 | head -n 25）才能在非交互通道运行。" };
    }
    if ((bin === "tail" || bin === "journalctl" || bin === "dmesg") && hasFlag(args, "f", ["--follow"]) || (bin === "tail" && hasFlag(args, "F"))) {
      return { ok: false, reason: `${bin} 禁止使用 -f/--follow 持续监听，请使用 -n 指定读取行数。` };
    }
    if (bin === "ping" && !hasFlag(args, "c", ["--count"])) {
      return { ok: false, reason: "ping 须使用 -c 指定次数（例如 ping -c 3 1.1.1.1），避免持续运行。" };
    }
    if (bin === "sed" && hasFlag(args, "i", ["--in-place"])) {
      return { ok: false, reason: "只读诊断禁止使用 sed -i 原地修改文件。" };
    }
    if ((bin === "awk" || bin === "gawk" || bin === "mawk") && args.some(arg => /\bsystem\s*\(|\|\s*getline\b|>\s*["']/u.test(arg))) {
      return { ok: false, reason: "只读诊断禁止在 awk 中执行外部命令或写文件。" };
    }
    if (bin === "find" && args.some(arg => ["-delete", "-exec", "-execdir", "-ok", "-okdir", "-fls", "-fprint", "-fprint0", "-fprintf"].includes(arg))) {
      return { ok: false, reason: "只读诊断禁止在 find 中使用 -delete 或 -exec 等副作用参数。" };
    }
    if (bin === "crontab") {
      if (!args.includes("-l") || hasFlag(args, "r") || hasFlag(args, "e")) {
        return { ok: false, reason: "crontab 仅允许使用 crontab -l 只读查看。" };
      }
    }
    if (bin === "sysctl" && (hasFlag(args, "w", ["--write"]) || args.some(arg => !arg.startsWith("-") && arg.includes("=")))) {
      return { ok: false, reason: "sysctl 仅允许只读查询参数，禁止修改内核参数。" };
    }
    if (bin === "hostname" && args.some(arg => !arg.startsWith("-") || arg === "-F" || arg === "--file" || arg === "-b")) {
      return { ok: false, reason: "hostname 仅允许只读查询主机名，禁止设置新主机名。" };
    }
    if (bin === "systemctl") {
      const sub = args.find(arg => !arg.startsWith("-"));
      if (sub && !allowedSystemctlSubcommands.has(sub)) {
        return { ok: false, reason: `systemctl 仅允许只读子命令（如 status / is-active / list-units），禁止 ${sub}。` };
      }
    }
    if (bin === "service") {
      const positional = args.filter(arg => !arg.startsWith("-"));
      const action = positional[1];
      if (!args.includes("--status-all") && action !== "status") {
        return { ok: false, reason: "service 仅允许 status 或 --status-all 只读查询。" };
      }
    }
    if (bin === "docker" || bin === "podman") {
      const positional = args.filter(arg => !arg.startsWith("-"));
      const sub = positional[0];
      if (!sub) continue;
      if (sub === "compose") {
        const composeSub = positional[1];
        if (!composeSub || !["ps", "ls", "config", "images", "top", "version", "logs"].includes(composeSub)) {
          return { ok: false, reason: `${bin} compose 仅允许只读子命令（如 ps / ls / logs）。` };
        }
        if (composeSub === "logs" && hasFlag(args, "f", ["--follow"])) {
          return { ok: false, reason: `${bin} compose logs 禁止使用 -f 持续跟踪，请加 --tail。` };
        }
      } else if (sub === "network" || sub === "volume") {
        if (!["ls", "list", "inspect"].includes(positional[1] ?? "")) {
          return { ok: false, reason: `${bin} ${sub} 仅允许 ls / inspect 只读查询。` };
        }
      } else if (!allowedDockerSubcommands.has(sub)) {
        return { ok: false, reason: `${bin} 仅允许只读子命令（ps / stats --no-stream / logs / inspect / images），禁止 ${sub}。` };
      } else {
        if (sub === "stats" && !args.includes("--no-stream")) {
          return { ok: false, reason: `${bin} stats 须添加 --no-stream 参数。` };
        }
        if ((sub === "logs" || sub === "events") && hasFlag(args, "f", ["--follow"])) {
          return { ok: false, reason: `${bin} ${sub} 禁止使用 -f/--follow 持续跟踪。` };
        }
      }
    }
    if (bin === "kubectl") {
      const sub = args.find(arg => !arg.startsWith("-"));
      if (!sub || !["get", "describe", "logs", "top", "version", "cluster-info", "api-resources", "events"].includes(sub)) {
        return { ok: false, reason: "kubectl 仅允许只读查询子命令（get / describe / logs / top / events）。" };
      }
      if (sub === "logs" && hasFlag(args, "f", ["--follow"])) {
        return { ok: false, reason: "kubectl logs 禁止使用 -f/--follow 持续跟踪。" };
      }
    }
    if (bin === "git") {
      const sub = args.find(arg => !arg.startsWith("-"));
      if (sub && !allowedGitSubcommands.has(sub)) {
        return { ok: false, reason: `git 仅允许只读子命令（status / log / diff / show），禁止 ${sub}。` };
      }
    }
    if (bin === "ip") {
      if (args.some(arg => ["add", "del", "delete", "change", "replace", "set", "flush", "netns"].includes(arg))) {
        return { ok: false, reason: "ip 命令仅允许只读查看网卡与路由，禁止修改网络配置。" };
      }
    }
    if (bin === "curl") {
      for (let k = 0; k < args.length; k++) {
        const arg = args[k];
        if (["-d", "--data", "--data-raw", "--data-binary", "--data-urlencode", "-F", "--form", "-T", "--upload-file", "-o", "-O", "--output"].some(flag => arg === flag || arg.startsWith(`${flag}=`))) {
          return { ok: false, reason: "curl 在只读诊断中禁止携带上传数据或写入本地文件（-d / -F / -T / -o / -O）。" };
        }
        if ((arg === "-X" || arg === "--request") && args[k + 1] && !["GET", "HEAD", "OPTIONS"].includes(args[k + 1].toUpperCase())) {
          return { ok: false, reason: "curl 在只读诊断中仅允许 GET / HEAD / OPTIONS 请求。" };
        }
      }
    }
  }

  return { ok: true, command };
}

export function runManagedSshDiagnostic(
  tools: Pick<ToolJobManager, "startExec" | "cancel">,
  target: DiagnosticExecTarget,
  command: string,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<DiagnosticExecResult> {
  return new Promise(resolve => {
    const id = `ai-diag-${crypto.randomUUID()}`;
    const stdoutDecoder = new TextDecoder();
    const stderrDecoder = new TextDecoder();
    let rawStdout = "";
    let rawStderr = "";
    let totalBytes = 0;
    let byteTruncated = false;
    let settled = false;

    const cleanup = () => {
      settled = true;
      signal.removeEventListener("abort", onAbort);
    };

    const onAbort = () => {
      if (settled) return;
      cleanup();
      tools.cancel(id);
      const out = stripAnsiAndControls(rawStdout + stdoutDecoder.decode(), maxDiagnosticStdoutChars);
      const err = stripAnsiAndControls(rawStderr + stderrDecoder.decode(), maxDiagnosticStderrChars);
      resolve({
        ok: false,
        reason: "cancelled",
        exitCode: null,
        stdout: out.text,
        stderr: err.text,
        truncated: byteTruncated || out.truncated || err.truncated,
        message: "已取消远端诊断命令执行。",
      });
    };

    const receive = (event: ToolEvent) => {
      if (settled) return;
      if (event.type === "output") {
        const remaining = maxDiagnosticRawBytes - totalBytes;
        if (remaining > 0) {
          const slice = event.data.length <= remaining ? event.data : event.data.slice(0, remaining);
          if (slice.length < event.data.length) byteTruncated = true;
          totalBytes += slice.length;
          if (event.stream === "stdout") {
            rawStdout += stdoutDecoder.decode(new Uint8Array(slice), { stream: true });
          } else {
            rawStderr += stderrDecoder.decode(new Uint8Array(slice), { stream: true });
          }
        } else {
          byteTruncated = true;
        }
        return;
      }
      if (event.type !== "finished") return;
      cleanup();
      const out = stripAnsiAndControls(rawStdout + stdoutDecoder.decode(), maxDiagnosticStdoutChars);
      const err = stripAnsiAndControls(rawStderr + stderrDecoder.decode(), maxDiagnosticStderrChars);
      const truncated = byteTruncated || out.truncated || err.truncated;
      resolve({
        ok: event.reason === "completed",
        reason: event.reason,
        exitCode: event.exitCode,
        stdout: out.text,
        stderr: err.text,
        truncated,
        message: event.message,
      });
    };

    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      tools.startExec(target.host, target.commonKeyPath, {
        id,
        owner: "ai-diagnostic",
        label: `AI 只读诊断 · ${target.host.name}`,
        command,
        timeoutMs,
        expectedConfigRevision: (target.host.auth ?? "default") === "default" ? target.configRevision : undefined,
        onEvent: receive,
      });
    } catch (error) {
      cleanup();
      resolve({
        ok: false,
        reason: "failed",
        exitCode: null,
        stdout: "",
        stderr: "",
        truncated: false,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  });
}

export function summarizeWorkbenchStatus(options: {
  filterHostId?: string;
  activeSessionId: string | null;
  sessions: readonly WorkbenchSessionSummary[];
  monitors: readonly LinuxMonitorSnapshot[];
  forwards: readonly ForwardAttempt[];
  sftpConnections: readonly SftpConnection[];
}) {
  const filterId = options.filterHostId?.trim() || "";
  const matchHost = (hostId: string) => !filterId || hostId === filterId;

  const openSessions = options.sessions
    .filter(session => matchHost(session.hostId))
    .slice(0, 32)
    .map(session => ({
      sessionId: cleanLine(session.sessionId, 64),
      hostId: cleanLine(session.hostId, 128),
      hostName: cleanLine(session.hostName, 64),
      group: cleanLine(session.group, 64),
      source: cleanLine(session.source, 32),
      status: cleanLine(session.status, 32),
      isActive: session.isActive,
      ...(session.shell ? { shell: cleanLine(session.shell, 32) } : {}),
      ...(session.cwd ? { cwd: cleanLine(session.cwd, 160) } : {}),
    }));

  const monitors = options.monitors
    .filter(item => item.host && matchHost(item.host.id) && item.status !== "idle")
    .slice(0, 16)
    .map(item => {
      const host = item.host!;
      const sample = item.sample;
      const memUsed = sample?.memory && sample.memory.available !== null
        ? Math.max(0, sample.memory.total - sample.memory.available)
        : null;
      return {
        hostId: cleanLine(host.id, 128),
        hostName: cleanLine(host.name, 64),
        group: cleanLine(hostGroupPath(host.group), 64),
        status: item.status,
        cpuPercent: sample?.cpu !== null && sample?.cpu !== undefined ? Math.round(sample.cpu * 10) / 10 : null,
        memoryUsedBytes: memUsed,
        memoryTotalBytes: sample?.memory?.total ?? null,
        topProcesses: (sample?.processes ?? []).slice(0, 5).map(proc => ({
          pid: cleanLine(proc.pid, 16),
          name: cleanLine(proc.name, 48),
          cpuPercent: proc.cpu !== null ? Math.round(proc.cpu * 10) / 10 : null,
          rssBytes: proc.rss,
        })),
        filesystems: (item.disk?.frame.filesystems ?? []).slice(0, 8).map(fs => ({
          mount: cleanLine(fs.mount, 96),
          type: cleanLine(fs.type, 24),
          usedBytes: fs.used,
          totalBytes: fs.total,
          usedPercent: fs.percent,
        })),
      };
    });

  const portForwards = options.forwards
    .filter(attempt => matchHost(attempt.host.id))
    .slice(0, 24)
    .map(attempt => ({
      hostId: cleanLine(attempt.host.id, 128),
      hostName: cleanLine(attempt.host.name, 64),
      kind: attempt.rule.kind,
      localPort: attempt.rule.localPort,
      ...(attempt.rule.kind !== "dynamic" ? { targetPort: attempt.rule.targetPort } : {}),
      active: forwardActive(attempt),
      status: attempt.job?.status ?? (attempt.error ? "failed" : "idle"),
      ...(attempt.error ? { error: cleanLine(attempt.error, 120) } : {}),
    }));

  const sftp = options.sftpConnections
    .filter(conn => matchHost(conn.host.id) && (isSftpReady(conn) || conn.tasks.some(isSftpTaskActive)))
    .slice(0, 12)
    .map(conn => ({
      hostId: cleanLine(conn.host.id, 128),
      hostName: cleanLine(conn.host.name, 64),
      ready: isSftpReady(conn),
      currentPath: cleanLine(conn.path || "/", 192),
      entryCount: conn.entries.length,
      hasMoreEntries: conn.more,
      sampleEntries: conn.entries.slice(0, 25).map(entry => ({
        name: cleanLine(entry.name, 80),
        kind: cleanLine(entry.kind, 16),
        size: entry.size,
      })),
      activeTransferCount: conn.tasks.filter(isSftpTaskActive).length,
    }));

  return {
    activeSessionId: options.activeSessionId,
    openSessions,
    monitors,
    portForwards,
    sftp,
  };
}

export function validateRemoteTextPath(rawPath: unknown): { ok: true; path: string } | { ok: false; reason: string } {
  if (typeof rawPath !== "string") {
    return { ok: false, reason: "请提供字符串格式的远端文件路径。" };
  }
  if (/[\0\r\n]/u.test(rawPath) || singleLineControls.test(rawPath)) {
    return { ok: false, reason: "远端文件路径不能包含换行或控制字符。" };
  }
  const path = rawPath.trim();
  if (!path.startsWith("/") || path === "/") {
    return { ok: false, reason: "远端文件路径须是以 / 开头的具体文件绝对路径。" };
  }
  if (path.length > 512) {
    return { ok: false, reason: "远端文件路径长度不能超过 512 个字符。" };
  }
  if (/(?:^|\/)\.\.(?:\/|$)/u.test(path)) {
    return { ok: false, reason: "远端文件路径禁止包含 .. 上级目录跳转。" };
  }
  if (/(?:\/\.ssh\/(?:id_[a-z0-9_]+|authorized_keys)|\/etc\/(?:shadow|gshadow)|\.pem$|\.key$)/iu.test(path)) {
    return { ok: false, reason: "出于安全保护，禁止通过 AI 工具读取私钥文件或系统口令影子文件。" };
  }
  return { ok: true, path };
}

export function summarizeSavedCommands(
  commands: readonly SavedCommand[],
  options: {
    query?: string;
    group?: string;
    sortOrder?: CommandSortOrder;
    hostNamesById?: ReadonlyMap<string, string>;
  } = {},
) {
  const query = typeof options.query === "string" ? cleanLine(options.query, 128) : "";
  const group = typeof options.group === "string" ? cleanLine(options.group, 128) : "";
  const sortOrder = options.sortOrder ?? "name-asc";
  const matched = searchCommands(commands, query, group, sortOrder);
  const hostNames = options.hostNamesById;

  return {
    totalCommands: commands.length,
    matchedCount: matched.length,
    commands: matched.slice(0, 30).map(command => {
      const resolvedHosts = command.hostIds
        .map(id => hostNames?.get(id))
        .filter((name): name is string => Boolean(name));
      return {
        name: cleanLine(command.name, 96),
        group: cleanLine(command.group, 64),
        ...(command.description ? { description: cleanLine(command.description, 200) } : {}),
        pinned: command.pinned,
        template: stripAnsiAndControls(command.template, 1_200).text,
        ...(resolvedHosts.length ? { applicableHosts: resolvedHosts.slice(0, 12) } : {}),
        ...(command.hostGroups.length ? { applicableGroups: command.hostGroups.slice(0, 12).map(g => cleanLine(g, 64)) } : {}),
        ...(command.parameters.length
          ? {
              parameters: command.parameters.slice(0, 16).map(param => ({
                name: param.name,
                label: cleanLine(param.label, 64),
                kind: param.kind,
                required: param.required,
                ...(param.kind === "choice" && param.choices?.length ? { choices: param.choices.slice(0, 16) } : {}),
                ...(param.kind !== "secret" && param.defaultValue ? { defaultValue: cleanLine(param.defaultValue, 120) } : {}),
              })),
            }
          : {}),
      };
    }),
  };
}
