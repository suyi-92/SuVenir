import { sshRouteKey, type Host } from "./hosts.ts";
import type { ToolEvent, ToolJobManager } from "./tool-runtime";

export type LinuxServiceKind = "systemd" | "docker";
export type LinuxServiceAction = "start" | "stop" | "restart";
export const linuxServiceActionNames: Record<LinuxServiceAction, string> = { start: "启动", stop: "停止", restart: "重启" };

export interface LinuxServiceRow {
  id: string;
  name: string;
  state: string;
  detail: string;
  description: string;
  loadState?: string;
}

export interface LinuxServiceTarget {
  host: Host;
  commonKeyPath: string | null;
  configRevision?: string;
  fingerprint: string;
}

export interface LinuxServiceList {
  rows: LinuxServiceRow[];
  limited: boolean;
  securityContext: string;
  diagnostic: string;
}

export interface LinuxServiceLog {
  text: string;
  diagnostic: string;
}

export interface LinuxServiceLogFollow extends LinuxServiceLog {
  gap: boolean;
  limited: boolean;
}

export interface SshCommandResponse {
  milliseconds: number;
  securityContext: string;
}

export type LinuxServiceActionFeedback = {
  kind: LinuxServiceKind;
  action: LinuxServiceAction;
  name: string;
  securityContext: string;
} & (
  | { status: "running" }
  | { status: "completed"; state: string; diagnostic: string }
  | { status: "failed"; error: string; targetChanged: boolean }
);

const rowLimit = 150;
const actionDeadline = 60_000;
const feedbackLifetime = 5 * 60_000;
export const linuxServiceLogLines = 100;
export const linuxServiceOutputLimit = 192 * 1024;
const sshResponseMarker = "SUTERM_SSH_RESPONSE";

export class LinuxServiceTargetChangedError extends Error {
  constructor() { super("SSH 身份或主机信任代际已变化，请重新刷新列表后选择目标。"); }
}

class LinuxServiceRowChangedError extends Error {
  constructor() { super("目标已改变或状态与列表不同，操作未执行。请刷新列表后重新选择。"); }
}

export function linuxServiceTarget(host: Host, commonKeyPath: string | null, configRevision?: string): LinuxServiceTarget {
  const auth = host.auth ?? "default";
  const revision = auth === "default" ? host.targetRevision ?? configRevision : undefined;
  const key = auth === "common" ? commonKeyPath : null;
  if (auth === "common" && !key) throw new Error("请先在 SSH 设置中保存通用私钥路径。");
  const fingerprint = JSON.stringify([host.id, host.address, host.port, host.user, host.sshAlias,
    host.configTarget, !!host.useConfigPort, !!host.useConfigUser, auth, host.keyPath, sshRouteKey(host), key, revision]);
  return { host: { ...host }, commonKeyPath: key, configRevision: revision, fingerprint };
}

const validUnit = (name: string) => name.length <= 255 && /^(?:[a-z0-9_.:@-]|\\x[\da-f]{2})+\.service$/iu.test(name);
const validContainer = (id: string) => /^[a-f0-9]{64}$/u.test(id);
const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

function marker(id: string) {
  if (!/^[a-z0-9-]{1,64}$/iu.test(id)) throw new Error("远端读取标识无效。");
  return `SUTERM_HOST_SERVICES_V1_${id}`;
}

function linuxUtilityCommand(attemptId: string, program: string, body: string): string {
  const script = `export LC_ALL=C SYSTEMD_COLORS=0
mark() { printf '%s\\t%s\\n' '${marker(attemptId)}' "$1"; }
mark begin
if [ "$(uname -s 2>/dev/null)" != Linux ]; then mark linux-required; exit 0; fi
if ! command -v ${program} >/dev/null 2>&1; then mark command-missing; exit 0; fi
if ! command -v timeout >/dev/null 2>&1; then mark timeout-missing; exit 0; fi
${body}
printf '\\n'
mark end`;
  return `sh -c ${quote(script)}`;
}

export function linuxServiceCommand(kind: LinuxServiceKind, attemptId: string, targetId?: string): string {
  if (targetId !== undefined && !(kind === "systemd" ? validUnit(targetId) : validContainer(targetId))) {
    throw new Error("服务或容器标识无效，请重新刷新列表。");
  }
  const command = kind === "systemd"
    ? targetId === undefined
      ? "systemctl list-units --type=service --all --full --plain --no-legend --no-pager"
      : `journalctl --no-pager --output=short-iso --lines=${linuxServiceLogLines} ${quote(`--unit=${targetId}`)}`
    : targetId === undefined
      ? `docker container ls --all --no-trunc --format ${quote("{{json .}}")}`
      : `docker container logs --timestamps --tail ${linuxServiceLogLines} -- ${quote(targetId)} 2>&1`;
  return linuxUtilityCommand(attemptId, command.split(" ", 1)[0], `timeout -k 2s 12s ${command} || exit "$?"`);
}

export function actionForLinuxServiceRow(kind: LinuxServiceKind, row: LinuxServiceRow): LinuxServiceAction | undefined {
  if (kind === "systemd") {
    if (!validUnit(row.id) || row.loadState !== "loaded") return;
    if (row.state === "active") return "stop";
    if (row.state === "inactive" || row.state === "failed") return "start";
  } else if (validContainer(row.id)) {
    if (row.state === "running") return "stop";
    if (row.state === "created" || row.state === "exited") return "start";
  }
}

export function linuxServiceActionCommand(kind: LinuxServiceKind, attemptId: string, row: LinuxServiceRow, action: LinuxServiceAction): string {
  if (actionForLinuxServiceRow(kind, row) !== (action === "restart" ? "stop" : action) || !Object.hasOwn(linuxServiceActionNames, action)) throw new LinuxServiceRowChangedError();
  if (kind === "systemd") {
    const verb = action === "restart" ? "try-restart" : action;
    return linuxUtilityCommand(attemptId, "systemctl", `unit=${quote(row.id)}
inspect() { timeout -k 2s 5s systemctl --no-pager --no-ask-password show -p Id -p LoadState -p ActiveState -- "$unit"; }
matches() { printf '%s\\n' "$observed" | grep -Fxq -- "$1"; }
if ! command -v grep >/dev/null 2>&1; then mark grep-missing; exit 0; fi
observed=$(inspect) || exit "$?"
if ! matches "Id=$unit" || ! matches LoadState=loaded || ! matches ${quote(`ActiveState=${row.state}`)}; then mark target-changed; exit 0; fi
timeout -k 2s 20s systemctl --no-pager --no-ask-password ${verb} -- "$unit" >/dev/null || exit "$?"
inspect || exit "$?"`);
  }
  const verb = action === "start" ? "start" : `${action} --time 10`;
  const format = quote("{{.Id}}\t{{.State.Status}}");
  return linuxUtilityCommand(attemptId, "docker", `container=${quote(row.id)}
inspect() { timeout -k 2s 5s docker container inspect --format ${format} -- "$container"; }
observed=$(inspect) || exit "$?"
if [ "$observed" != "$(printf '%s\\t%s' "$container" ${quote(row.state)})" ]; then mark target-changed; exit 0; fi
timeout -k 2s 20s docker container ${verb} -- "$container" >/dev/null || exit "$?"
inspect || exit "$?"`);
}

/** Leave normal log formatting intact and make control and directional characters visible. */
export function displayLinuxServiceText(value: string): string {
  return value.replace(/\r\n/gu, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu,
    character => `\\u{${character.codePointAt(0)!.toString(16)}}`);
}

function outputBody(output: string, id: string, kind: LinuxServiceKind | "response", mode: OutputMode) {
  const tag = marker(id);
  const lines = output.split(/\r?\n/u);
  const start = lines.indexOf(`${tag}\tbegin`);
  if (start >= 0) {
    const status = lines[start + 1];
    if (status === `${tag}\tlinux-required`) throw new Error("服务和容器查询需要 Linux 主机。");
    if (mode === "action" && status === `${tag}\ttarget-changed`) throw new LinuxServiceRowChangedError();
    if (status === `${tag}\tcommand-missing`) {
      const tool = kind === "docker" ? "docker" : mode === "log" ? "journalctl" : "systemctl";
      throw new Error(`该主机上找不到 ${tool}。`);
    }
    if (status === `${tag}\ttimeout-missing`) throw new Error("该主机上找不到 timeout，无法限定远程命令时间。");
    if (mode === "action" && status === `${tag}\tgrep-missing`) throw new Error("该主机上找不到 grep，无法核对服务状态。");
    const end = lines.lastIndexOf(`${tag}\tend`);
    if (end > start + 1 && lines[end + 1] === "" && end === lines.length - 2) {
      return lines.slice(start + 1, end).join("\n");
    }
  }
  throw new Error("未收到完整的远程读取结果，请重新刷新。");
}

function systemdRow(line: string): LinuxServiceRow | null {
  const match = /^\s*(\S+)\s+(\S+)\s+(\S+)\s+(\S+)(?:\s+(.+))?$/u.exec(line);
  if (!match || !validUnit(match[1])) return null;
  const [, id, load, state, substate, description = ""] = match;
  return { id, name: id, state, detail: `${load} · ${substate}`, description, loadState: load };
}

function dockerState(status: string) {
  if (status.startsWith("Up ")) return status.includes("(Paused)") ? "paused" : "running";
  return status.split(/[\s(]/u, 1)[0].toLowerCase();
}

function dockerRow(line: string): LinuxServiceRow | null {
  let value: Record<string, unknown> | null;
  try { value = JSON.parse(line); } catch { return null; }
  if (!value || typeof value.ID !== "string" || !validContainer(value.ID) || typeof value.Names !== "string" ||
    typeof value.Image !== "string" || typeof value.Status !== "string") return null;
  return { id: value.ID, name: value.Names || value.ID.slice(0, 12), state: typeof value.State === "string" && value.State
    ? value.State : dockerState(value.Status), detail: value.Status, description: value.Image };
}

export function parseLinuxServiceRows(kind: LinuxServiceKind, body: string): Pick<LinuxServiceList, "rows" | "limited"> {
  const rows = new Map<string, LinuxServiceRow>();
  let limited = false;
  const parse = kind === "systemd" ? systemdRow : dockerRow;
  for (const line of body.split("\n")) {
    if (!line.trim()) continue;
    const row = parse(line);
    if (!row || rows.has(row.id)) throw new Error("远程列表格式无效，请重新刷新。");
    if (rows.size >= rowLimit) { limited = true; break; }
    rows.set(row.id, row);
  }
  return { rows: [...rows.values()], limited };
}

type ServiceToolJobs = Pick<ToolJobManager, "startExec" | "cancel">;
type OutputMode = "list" | "log" | "response" | "action";
interface ServiceJobSpec {
  kind: LinuxServiceKind | "response";
  mode: OutputMode;
  label: string;
  command: (id: string) => string;
  expectedSecurityContext?: string;
}

function diagnosticText(text: string) {
  return displayLinuxServiceText(text.trim()).slice(0, 1500);
}

function readLinuxHostOutput(tools: ServiceToolJobs, target: LinuxServiceTarget, spec: ServiceJobSpec, signal: AbortSignal) {
  const { kind, mode, expectedSecurityContext } = spec;
  return new Promise<{ body: string; diagnostic: string; securityContext: string }>((resolve, reject) => {
    const id = crypto.randomUUID();
    const decoders = { stdout: new TextDecoder(), stderr: new TextDecoder() };
    const output = { stdout: "", stderr: "" };
    let securityContext = "";
    let bytes = 0;
    let done = false;
    const finish = () => { done = true; signal.removeEventListener("abort", cancel); };
    const stop = (error: Error) => { finish(); tools.cancel(id); reject(error); };
    const cancel = () => stop(new DOMException("已取消读取。", "AbortError"));
    const receive = (event: ToolEvent) => {
      if (done) return;
      if (event.type === "transport") {
        securityContext = event.securityContext ?? "";
        if (expectedSecurityContext && securityContext !== expectedSecurityContext) stop(new LinuxServiceTargetChangedError());
      }
      if (event.type === "output") {
        bytes += event.data.length;
        if (bytes > linuxServiceOutputLimit) { stop(new Error("远程输出超过 192 KiB 读取上限。")); return; }
        output[event.stream] += decoders[event.stream].decode(new Uint8Array(event.data), { stream: true });
      }
      if (event.type !== "finished") return;
      finish();
      output.stdout += decoders.stdout.decode();
      output.stderr += decoders.stderr.decode();
      const diagnostic = diagnosticText(output.stderr);
      try {
        if (event.message.includes("[SUTERM_SECURITY_CONTEXT_CHANGED]")) throw new LinuxServiceTargetChangedError();
        if (event.reason === "timedOut" || (event.reason === "completed" && event.exitCode === 124)) {
          throw new Error(mode === "action" ? "远程操作超时。" : "读取超时，请检查主机连接或服务状态后重试。");
        }
        if (event.reason !== "completed" || event.exitCode !== 0) {
          const detail = diagnostic || (kind === "docker" && mode === "log"
            ? diagnosticText(output.stdout.split(`${marker(id)}\tbegin\n`).at(-1) ?? "") : "");
          if (kind !== "response" && /permission denied|access denied|not have permission|insufficient permissions|not permitted|authorization failed|interactive authentication required/iu.test(detail)) {
            const denied = mode === "action" ? `执行 ${serviceLabel(kind)}操作` : `读取 ${kind === "docker" ? "Docker" : "systemd"} ${mode === "log" ? "日志" : "列表"}`;
            throw new Error(`当前 SSH 账户无权${denied}。\n${detail}`);
          }
          const operation = mode === "action" ? "操作" : "读取";
          const summary = event.reason === "completed" ? `远程${operation}失败（退出码 ${event.exitCode ?? "未知"}）。`
            : diagnosticText(event.message) || `远程${operation}失败。`;
          throw new Error(detail ? `${summary}\n${detail}` : summary);
        }
        const body = outputBody(output.stdout, id, kind, mode);
        if (!securityContext) throw new Error("无法核实本次 SSH 连接的安全上下文，请重新刷新。");
        resolve({ body, diagnostic, securityContext });
      } catch (error) { reject(error); }
    };
    if (signal.aborted) { reject(new DOMException("已取消读取。", "AbortError")); return; }
    signal.addEventListener("abort", cancel, { once: true });
    try {
      tools.startExec(target.host, target.commonKeyPath, { id, owner: "linux-services", label: spec.label,
        command: spec.command(id), timeoutMs: mode === "action" ? actionDeadline : 35_000, expectedConfigRevision: target.configRevision,
        expectedSecurityContext, onEvent: receive });
    } catch (error) { finish(); reject(error); }
  });
}

function serviceLabel(kind: LinuxServiceKind) { return kind === "systemd" ? "systemd 服务" : "Docker 容器"; }

export async function readLinuxServiceList(tools: ServiceToolJobs, target: LinuxServiceTarget, kind: LinuxServiceKind,
  signal: AbortSignal): Promise<LinuxServiceList> {
  const { body, diagnostic, securityContext } = await readLinuxHostOutput(tools, target,
    { kind, mode: "list", label: `${serviceLabel(kind)}列表`, command: id => linuxServiceCommand(kind, id) }, signal);
  return { ...parseLinuxServiceRows(kind, body), diagnostic, securityContext };
}

export async function readLinuxServiceLog(tools: ServiceToolJobs, target: LinuxServiceTarget, kind: LinuxServiceKind,
  targetId: string, expectedSecurityContext: string, signal: AbortSignal): Promise<LinuxServiceLog> {
  if (!expectedSecurityContext) throw new LinuxServiceTargetChangedError();
  const { body, diagnostic } = await readLinuxHostOutput(tools, target, { kind, mode: "log", label: `${serviceLabel(kind)}日志`,
    command: id => linuxServiceCommand(kind, id, targetId), expectedSecurityContext }, signal);
  return { text: kind === "systemd" && body.trim() === "-- No entries --" ? "" : displayLinuxServiceText(body), diagnostic };
}

function logLines(text: string): string[] {
  return text ? text.replace(/\n$/u, "").split("\n") : [];
}

export function followLinuxServiceLog(displayed: LinuxServiceLogFollow, previous: LinuxServiceLog, current: LinuxServiceLog): LinuxServiceLogFollow {
  if (!current.text) return { ...displayed, diagnostic: current.diagnostic };
  const next = logLines(current.text);
  const prior = logLines(previous.text);
  // Compute the longest previous suffix that matches the next snapshot's prefix.
  const prefix = new Uint32Array(next.length);
  for (let index = 1, found = 0; index < next.length; index++) {
    while (found && next[index] !== next[found]) found = prefix[found - 1];
    if (next[index] === next[found]) found++;
    prefix[index] = found;
  }
  let overlap = 0;
  for (const line of prior) {
    while (overlap && line !== next[overlap]) overlap = prefix[overlap - 1];
    if (line === next[overlap]) overlap++;
  }
  const combined = [...logLines(displayed.text), ...next.slice(overlap)];
  const maxLines = 1000;
  const text = combined.slice(-maxLines).join("\n");
  return {
    text: text.slice(-linuxServiceOutputLimit),
    diagnostic: current.diagnostic,
    gap: displayed.gap || prior.length > 0 && overlap === 0,
    limited: displayed.limited || combined.length > maxLines || text.length > linuxServiceOutputLimit,
  };
}

export async function applyLinuxServiceAction(tools: ServiceToolJobs, target: LinuxServiceTarget, kind: LinuxServiceKind,
  row: LinuxServiceRow, action: LinuxServiceAction, expectedSecurityContext: string, signal: AbortSignal): Promise<{ state: string; diagnostic: string }> {
  if (!expectedSecurityContext) throw new LinuxServiceTargetChangedError();
  try {
    const { body, diagnostic } = await readLinuxHostOutput(tools, target, { kind, mode: "action",
      label: `${linuxServiceActionNames[action]} ${serviceLabel(kind)}`,
      command: id => linuxServiceActionCommand(kind, id, row, action), expectedSecurityContext }, signal);
    const lines = body.trimEnd().split("\n");
    let state: string | undefined;
    if (kind === "systemd") {
      const properties = new Map(lines.map(line => {
        const equals = line.indexOf("=");
        return [line.slice(0, equals), line.slice(equals + 1)] as const;
      }));
      if (lines.length === 3 && properties.get("Id") === row.id && properties.get("LoadState") === "loaded") {
        state = properties.get("ActiveState");
      }
    } else if (lines.length === 1) {
      const fields = lines[0].split("\t");
      if (fields.length === 2 && fields[0] === row.id) state = fields[1];
    }
    if (!state || !/^[a-z-]{1,32}$/u.test(state)) throw new Error("无法核实操作后的目标状态。");
    return { state, diagnostic };
  } catch (error) {
    if (error instanceof LinuxServiceTargetChangedError || error instanceof LinuxServiceRowChangedError || signal.aborted) throw error;
    throw new Error(`${error instanceof Error ? error.message : String(error)}\n请刷新列表核对当前状态。`);
  }
}

const trackers = new WeakMap<ServiceToolJobs, LinuxServiceActionTracker>();

export function linuxServiceActions(tools: ServiceToolJobs): LinuxServiceActionTracker {
  const previous = trackers.get(tools);
  if (previous) return previous;
  const tracker = new LinuxServiceActionTracker(tools);
  trackers.set(tools, tracker);
  return tracker;
}

class LinuxServiceActionTracker {
  private readonly feedback = new Map<string, LinuxServiceActionFeedback>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly listeners = new Set<() => void>();
  private readonly tools: ServiceToolJobs;

  constructor(tools: ServiceToolJobs) { this.tools = tools; }

  get(fingerprint: string) { return this.feedback.get(fingerprint); }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  start(target: LinuxServiceTarget, kind: LinuxServiceKind, row: LinuxServiceRow, action: LinuxServiceAction, securityContext: string): boolean {
    const key = target.fingerprint;
    if (this.feedback.get(key)?.status === "running") return false;
    this.clearTimer(key);
    const controller = new AbortController();
    const base = { kind, action, securityContext, name: row.name.slice(0, 256) };
    this.publish(key, { ...base, status: "running" });
    const deadline = setTimeout(() => controller.abort(), actionDeadline + 5_000);
    const settle = (value: LinuxServiceActionFeedback) => {
      clearTimeout(deadline);
      this.timers.set(key, setTimeout(() => this.remove(key), feedbackLifetime));
      this.publish(key, value);
    };
    void applyLinuxServiceAction(this.tools, target, kind, row, action, securityContext, controller.signal).then(
      result => settle({ ...base, ...result, status: "completed" }),
      error => settle({ ...base, status: "failed", targetChanged: error instanceof LinuxServiceTargetChangedError,
        error: controller.signal.aborted ? "未能核实操作结果，请刷新列表核对当前状态。" : error instanceof Error ? error.message : String(error) }),
    );
    return true;
  }

  reconcile(fingerprint: string, securityContext: string, refreshedKind?: LinuxServiceKind) {
    const current = this.feedback.get(fingerprint);
    if (current && current.status !== "running" && (current.kind === refreshedKind || current.securityContext !== securityContext)) {
      this.remove(fingerprint);
    }
  }

  private publish(key: string, value: LinuxServiceActionFeedback) {
    this.feedback.set(key, value);
    for (const listener of this.listeners) listener();
  }

  private remove(key: string) {
    this.clearTimer(key);
    if (this.feedback.delete(key)) for (const listener of this.listeners) listener();
  }

  private clearTimer(key: string) {
    clearTimeout(this.timers.get(key));
    this.timers.delete(key);
  }
}

export async function measureSshCommandResponse(tools: ServiceToolJobs, target: LinuxServiceTarget, signal: AbortSignal): Promise<SshCommandResponse> {
  const started = performance.now();
  const { body, securityContext } = await readLinuxHostOutput(tools, target, { kind: "response", mode: "response", label: "测量 SSH 命令响应",
    command: id => `printf '%s\\tbegin\\n%s\\n%s\\tend\\n' '${marker(id)}' '${sshResponseMarker}' '${marker(id)}'` }, signal);
  if (body !== sshResponseMarker) throw new Error("未收到有效的 SSH 响应标记，请重新测量。");
  return { milliseconds: performance.now() - started, securityContext };
}
