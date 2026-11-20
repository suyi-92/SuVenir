import { sshRoute, sshRoutePreference, type Host, type SshRoutePreference } from "./hosts.ts";
import { defaultTerminalSettings, parseWorkspaceStorage, type SavedWorkspaceSession } from "./workspace-storage.ts";
import { MAX_WORKSPACE_PANES, type Workspace } from "./workspace.ts";

export interface ManagedSession { action: "create" | "attach"; sessionId: string; identity?: string; controlMode?: boolean }
export interface RecoveryTarget extends SshRoutePreference { hostId: string; address: string; port: number; user: string; sshAlias?: string; configRevision?: string }
export interface RecoveryLayout { workspace: Workspace; sessions: SavedWorkspaceSession[]; managed?: {sessionId:string;recordId:string}[] }
export interface RecoveryRecord {
  id: string; name: string; target: RecoveryTarget; sessionId: string; tmuxIdentity: string | null;
  createdAt: number; lastVerifiedAt: number | null; state: "unverified" | "available" | "missing" | "ended";
  layout: RecoveryLayout | null;
  requiresVerification?: boolean;
}
export interface TmuxSession { sessionId: string; identity: string; attached: number; windows: number }
export interface RecoveryStorage {
  status: "ready" | "invalid" | "unavailable"; raw: string | null; records: RecoveryRecord[]; message: string;
}
interface Access { storage?: Pick<Storage, "getItem" | "setItem">; withLock?: <T>(action: () => T) => Promise<T> }
export const recoveryStorageKey = "suterm.session-recovery.v1";
const text = (value: unknown, limit = 512): value is string => typeof value === "string" && value.trim().length > 0 && value.length <= limit && !/[\u0000-\u001f\u007f]/u.test(value);
export function validTmuxSessionId(value: unknown): value is string {
  return text(value, 256) && new TextEncoder().encode(value).length <= 256 && !/[.:]/u.test(value);
}
export function quoteRemoteArgument(value: string): string { return `'${value.replaceAll("'", "'\\''")}'`; }
export function validTmuxIdentity(value: unknown): value is string {
  return typeof value === "string" && /^\d{1,20}:\d{1,20}:\$\d{1,20}$/u.test(value);
}
export function targetForHost(host: Host, configRevision?: string): RecoveryTarget {
  configRevision = host.targetRevision ?? configRevision;
  return { hostId: host.id, address: host.address, port: host.port, user: host.user, ...(host.sshAlias ? { sshAlias: host.sshAlias } : {}),
    ...((host.auth ?? "default") === "default" && configRevision ? { configRevision } : {}),
    ...sshRoutePreference(sshRoute(host)) };
}
export function targetMatchesRecord(record: Pick<RecoveryRecord, "target">, host: Host, configRevision?: string): boolean {
  const target = record.target;
  return target.hostId === host.id && target.address === host.address && target.port === host.port && target.user === host.user && (target.sshAlias ?? "") === (host.sshAlias ?? "")
    && sshRoute(target) === sshRoute(host)
    && (target.configRevision === undefined || configRevision === undefined || target.configRevision === configRevision || target.configRevision === host.targetRevision);
}
export function managedSessionFor(record: RecoveryRecord, action: ManagedSession["action"] = "attach"): ManagedSession {
  if (!validTmuxSessionId(record.sessionId)) throw new Error("tmux 会话名称无效。");
  if (action === "attach" && record.state === "ended") throw new Error("此远端会话已明确结束，请创建新的可恢复终端。");
  if (action === "attach" && (record.requiresVerification || record.tmuxIdentity !== null && !validTmuxIdentity(record.tmuxIdentity))) {
    throw new Error("此恢复记录需要重新核实会话身份。请读取远端 tmux 列表，并明确绑定当前会话。");
  }
  return { action, sessionId: record.sessionId, ...(record.tmuxIdentity ? { identity: record.tmuxIdentity } : {}) };
}
export function createRecoveryRecord(host: Host, name: string, session?: TmuxSession, layout: RecoveryLayout | null = null, configRevision?: string): RecoveryRecord {
  return { id: crypto.randomUUID(), name: name.trim(), target: targetForHost(host, configRevision), sessionId: session?.sessionId ?? `suterm-${crypto.randomUUID()}`,
    tmuxIdentity: session?.identity ?? null, createdAt: Date.now(), lastVerifiedAt: session ? Date.now() : null,
    state: session ? "available" : "unverified", layout };
}
function validLayout(layout: unknown): layout is RecoveryLayout | null {
  if (layout === null) return true;
  if (!layout || typeof layout !== "object") return false;
  const candidate = layout as RecoveryLayout;
  if (candidate.managed !== undefined && (!Array.isArray(candidate.managed) || candidate.managed.length > MAX_WORKSPACE_PANES
    || !candidate.managed.every(item=>item && text(item.sessionId,256) && text(item.recordId,256) && Array.isArray(candidate.sessions) && candidate.sessions.some(session=>session.sessionId===item.sessionId && session.kind !== "local-powershell"))
    || new Set(candidate.managed.map(item=>item.sessionId)).size !== candidate.managed.length)) return false;
  return parseWorkspaceStorage(JSON.stringify({ version: 1, workspace: candidate.workspace, sessions: candidate.sessions,
    recentHostIds: [], terminalSettings: defaultTerminalSettings, preferences: {connectionsOpen:true,commandsOpen:false} })).status === "ready";
}
export function isRecoveryRecord(value: unknown): value is RecoveryRecord {
  if (!value || typeof value !== "object") return false;
  const record = value as RecoveryRecord, target = record.target;
  return text(record.id, 256) && text(record.name, 256) && validTmuxSessionId(record.sessionId)
    && !!target && [target.hostId, target.address, target.user].every(value => text(value))
    && Number.isInteger(target.port) && target.port > 0 && target.port <= 65535 && (target.sshAlias === undefined || text(target.sshAlias))
    && (target.configRevision === undefined || text(target.configRevision, 128))
    && (target.sshRoute === undefined || target.sshRoute === "direct")
    && (target.useLocalProxy === undefined || typeof target.useLocalProxy === "boolean")
    && (record.tmuxIdentity === null || validTmuxIdentity(record.tmuxIdentity) || typeof record.tmuxIdentity === "string" && /^\d{1,20}:\d{1,20}$/u.test(record.tmuxIdentity))
    && (record.requiresVerification === undefined || typeof record.requiresVerification === "boolean")
    && Number.isSafeInteger(record.createdAt) && record.createdAt > 0
    && (record.lastVerifiedAt === null || Number.isSafeInteger(record.lastVerifiedAt) && record.lastVerifiedAt > 0)
    && ["unverified", "available", "missing", "ended"].includes(record.state) && validLayout(record.layout);
}
export function parseRecoveryStorage(raw: string | null): RecoveryStorage {
  if (raw === null) return { status: "ready", raw, records: [], message: "" };
  try {
    if (raw.length > 4 * 1024 * 1024) throw new Error("budget");
    const document = JSON.parse(raw);
    if ((document?.version === 1 || document?.version === 2) && Array.isArray(document.records) && document.records.length <= 256
      && document.records.every(isRecoveryRecord) && new Set(document.records.map((record:RecoveryRecord) => record.id)).size === document.records.length) {
      const records:RecoveryRecord[]=document.version === 1 ? document.records.map((record:RecoveryRecord)=>record.state === "ended" ? record : {...record,state:"unverified",requiresVerification:true}) : document.records;
      return { status: "ready", raw, records, message: document.version === 1 && records.some(record=>record.requiresVerification) ? "旧版恢复记录需要重新核实会话身份，请读取远端 tmux 列表并明确绑定当前会话。" : "" };
    }
  } catch { /* Preserve invalid and future archives verbatim. */ }
  return { status: "invalid", raw, records: [], message: "恢复记录格式异常或来自较新版本，原文已保留，保存已暂停。" };
}
export function readRecoveryStorage(access: Access = {}): RecoveryStorage {
  try { return parseRecoveryStorage((access.storage ?? localStorage).getItem(recoveryStorageKey)); }
  catch { return { status:"unavailable",raw:null,records:[],message:"无法读取恢复记录，保存已暂停，请重新读取。" }; }
}
export async function saveRecoveryRecords(records: RecoveryRecord[], sourceRaw: string | null, access: Access = {}): Promise<{ok:boolean;snapshot:RecoveryStorage;message:string}> {
  const commit = () => {
    const current = readRecoveryStorage(access);
    const failed = (message:string) => ({ok:false,snapshot:current,message});
    if (current.status !== "ready") return failed(current.message);
    if (current.raw !== sourceRaw) return failed("恢复记录已在其他窗口改变，当前内容已保留，请重新读取后再操作。");
    const raw = JSON.stringify({version:2,records}), next = parseRecoveryStorage(raw);
    if (next.status !== "ready") return failed("恢复记录或布局无效，尚未保存。");
    try { (access.storage ?? localStorage).setItem(recoveryStorageKey,raw); }
    catch { return failed("恢复记录保存失败，请检查存储权限或空间后重试。"); }
    if (typeof window !== "undefined") window.dispatchEvent(new Event(recoveryStorageKey));
    return {ok:true,snapshot:next,message:""};
  };
  try {
    if (access.withLock) return await access.withLock(commit);
    if (typeof navigator !== "undefined" && navigator.locks) return await navigator.locks.request(recoveryStorageKey,commit);
  } catch { /* Failed lock access cannot fall back to an unprotected write. */ }
  return {ok:false,snapshot:readRecoveryStorage(access),message:"无法获得恢复记录保存锁，请重试。"};
}
/** Merge against the latest archive while holding the same cross-window lock. */
export async function updateRecoveryRecord(id: string, update: (record:RecoveryRecord) => RecoveryRecord, access: Access = {}): Promise<{ok:boolean;snapshot:RecoveryStorage;message:string}> {
  const current = readRecoveryStorage(access);
  if (current.status !== "ready") return {ok:false,snapshot:current,message:current.message};
  if (!current.records.some(record => record.id === id)) return {ok:false,snapshot:current,message:"恢复记录已移除。"};
  return saveRecoveryRecords(current.records.map(record => record.id === id ? update(record) : record),current.raw,access);
}
const requireTmux = "command -v tmux >/dev/null 2>&1 || { printf '%s\\n' 'SuTerm: tmux is required. Install tmux on this host.' >&2; exit 127; }; ";
export const listTmuxCommand = `${requireTmux}output=$(LC_ALL=C tmux -u list-sessions -F '#{session_name}|#{session_created}:#{pid}:#{session_id}|#{session_attached}|#{session_windows}' 2>&1); status=$?; if [ "$status" -ne 0 ]; then case "$output" in 'no server running on '*|'error connecting to '*'(No such file or directory)') output='' ;; *) printf '%s\\n' "$output" >&2; exit "$status" ;; esac; fi; printf '%s\\n' 'SUTERM_TMUX_LIST_V3'; [ -z "$output" ] || printf '%s\\n' "$output"; printf '%s\\n' 'SUTERM_TMUX_LIST_END'`;
export function parseTmuxSessions(output: string): TmuxSession[] {
  if (output.length > 60 * 1024) throw new Error("远端会话列表超过支持范围。");
  const lines = output.replaceAll("\r\n", "\n").split("\n"), start = lines.indexOf("SUTERM_TMUX_LIST_V3"), end = lines.indexOf("SUTERM_TMUX_LIST_END");
  if (start < 0 || end <= start || end - start > 257) throw new Error("远端会话列表不完整，请查看连接诊断。");
  const sessions: TmuxSession[] = [];
  for (const line of lines.slice(start+1,end)) {
    if (!line) continue;
    const fields = line.split("|");
    const windows = fields.pop() ?? "", attached = fields.pop() ?? "", identity = fields.pop() ?? "";
    const sessionId = fields.join("|");
    if (!validTmuxSessionId(sessionId) || !validTmuxIdentity(identity) || !/^\d+$/u.test(attached) || !/^\d+$/u.test(windows)) throw new Error("远端会话列表含不支持的名称或字段。");
    sessions.push({sessionId,identity,attached:Number(attached),windows:Number(windows)});
  }
  if (new Set(sessions.map(session => session.sessionId)).size !== sessions.length) throw new Error("远端会话列表出现重复标识。");
  return sessions;
}
export function endTmuxCommand(record: RecoveryRecord): string {
  managedSessionFor(record);
  const target = quoteRemoteArgument(record.tmuxIdentity ? record.tmuxIdentity.split(":")[2] : `=${record.sessionId}`);
  const verify = record.tmuxIdentity ? `[ "$(tmux display-message -p -t ${target} '#{session_created}:#{pid}:#{session_id}' 2>/dev/null)" = ${quoteRemoteArgument(record.tmuxIdentity)} ] || { printf '%s\\n' 'SuTerm: tmux session identity changed; termination stopped.' >&2; exit 45; }; ` : "";
  return `${requireTmux}tmux has-session -t ${target} 2>/dev/null || { printf '%s\\n' 'SuTerm: tmux session is missing or inaccessible.' >&2; exit 44; }; ${verify}tmux kill-session -t ${target} && printf '%s\\n' 'SUTERM_TMUX_ENDED_V1'`;
}
