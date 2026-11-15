import type { Host } from "./hosts";

/** Durable audit records are evidence only; they never authorize a new connection. */
export interface SftpHistoryTarget {
  hostId: string | null;
  label: string;
  address: string;
  port: number;
  user: string;
  sshAlias: string | null;
}

export interface SftpHistoryRecord {
  id: string;
  owner: string;
  jobId: string;
  taskId: string | null;
  attemptId: string;
  batchId: string | null;
  kind: "upload" | "download" | "batchUpload" | "batchDownload" | "mkdir" | "rename" | "remove" | "rmdir";
  target: SftpHistoryTarget;
  source: string | null;
  destination: string | null;
  temporary: string | null;
  state: string;
  phase: string;
  message: string;
  residual: string | null;
  createdAt: number;
  updatedAt: number;
  acknowledged: boolean;
  active: boolean;
  completed: number;
  failed: number;
  skipped: number;
  total: number | null;
}

export interface SftpHistoryPage { records: SftpHistoryRecord[]; next: number | null; issues: string[] }

export const sftpHistoryKinds: Record<SftpHistoryRecord["kind"], string> = {
  upload: "上传文件", download: "下载文件", batchUpload: "上传目录", batchDownload: "下载目录",
  mkdir: "新建目录", rename: "重命名", remove: "删除条目", rmdir: "删除空目录",
};

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const nullableString = (value: unknown) => value === null || typeof value === "string";
const counter = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;

export function parseSftpHistoryPage(value: unknown): SftpHistoryPage {
  if (!object(value) || !Array.isArray(value.records) || value.records.length > 32 ||
    !Array.isArray(value.issues) || value.issues.some(issue => typeof issue !== "string") ||
    value.next !== null && (!counter(value.next) || value.next === 0)) throw new Error("持久历史响应无效或超过每页 32 条上限。");
  const ids = new Set<string>();
  for (const record of value.records) {
    if (!object(record) || !["id", "owner", "jobId", "attemptId", "state", "phase", "message"].every(key => typeof record[key] === "string") ||
      !record.id || ids.has(record.id as string) || !Object.hasOwn(sftpHistoryKinds, String(record.kind)) ||
      !["taskId", "batchId", "source", "destination", "temporary", "residual"].every(key => nullableString(record[key])) ||
      !["createdAt", "updatedAt", "completed", "failed", "skipped"].every(key => counter(record[key])) ||
      record.total !== null && !counter(record.total) || typeof record.active !== "boolean" || typeof record.acknowledged !== "boolean" ||
      !object(record.target) || !nullableString(record.target.hostId) || !nullableString(record.target.sshAlias) ||
      !["label", "address", "user"].every(key => typeof (record.target as Record<string, unknown>)[key] === "string") ||
      !counter(record.target.port) || record.target.port < 1 || record.target.port > 65_535) throw new Error("持久历史条目无效，请核实本地历史文件。");
    ids.add(record.id as string);
  }
  return value as unknown as SftpHistoryPage;
}

/** Copy the original values, including literal newlines and backslashes. */
export function sftpHistoryTargetText(target: SftpHistoryTarget): string {
  return `${target.label}\n${target.user}@${target.address}:${target.port}${target.sshAlias ? `\nSSH config 别名：${target.sshAlias}` : ""}${target.hostId ? `\n原主机 ID：${target.hostId}` : ""}`;
}

export function sftpHistoryNeedsAttention(record: SftpHistoryRecord): boolean {
  return !record.acknowledged && (!!record.residual || ["uncertain", "interrupted", "failed", "partial"].includes(record.state));
}

export type SftpHistoryPathField = "source" | "destination" | "temporary" | "residual";

/** Batch source/destination values are summaries, never split into guessed paths. */
export function sftpHistoryRemotePath(record: SftpHistoryRecord, field: SftpHistoryPathField): string | null {
  const path = record[field];
  if (!path?.startsWith("/") || path.includes("\0")) return null;
  if (field === "source") return ["download", "mkdir", "rename", "remove", "rmdir"].includes(record.kind) ? path : null;
  if (field === "destination") return record.kind === "upload" || record.kind === "rename" && !!record.source?.startsWith("/") ? path : null;
  return ["upload", "batchUpload"].includes(record.kind) ? path : null;
}

interface HistoryConnection {
  jobId: string; host: Host; ready: boolean; finalizing: boolean; job: { status: string } | null;
}
export function sftpHistoryConnection<T extends HistoryConnection>(target: SftpHistoryTarget, connections: readonly T[], hosts: readonly Host[]): { connection: T | null; reason: string } {
  const sameTarget = connections.filter(connection => (!target.hostId || target.hostId === connection.host.id) &&
    connection.host.address === target.address && connection.host.port === target.port && connection.host.user === target.user &&
    (connection.host.sshAlias ?? null) === target.sshAlias);
  const unchanged = sameTarget.filter(connection => {
    const current = hosts.find(host => host.id === connection.host.id);
    return !!current && connection.host.name === target.label &&
      (["name", "address", "port", "user", "sshAlias", "keyPath"] as const).every(key => (current[key] ?? "") === (connection.host[key] ?? "")) &&
      (current.auth ?? "default") === (connection.host.auth ?? "default");
  });
  const connected = unchanged.filter(connection => connection.ready && !connection.finalizing && connection.job?.status === "running");
  if (connected.length === 1) return { connection: connected[0], reason: "" };
  return { connection: null, reason: connected.length > 1 ? "有多个原目标匹配连接，请核实后保留一个连接再定位。" :
    sameTarget.length && !unchanged.length ? "原主机名称或配置已更改、或主机已删除，不能使用此连接定位。" :
    "请先手动连接与原目标一致的已有主机；历史不会发起连接。" };
}

/** Recovery authority comes from the separate checkpoint store, never audit history. */
export interface SftpRecoveryRecord {
  id: string; rootId: string; parentId: string | null; retired: boolean; jobId: string; taskId: string; direction: "upload" | "download";
  target: SftpHistoryTarget; source: string | null; destination: string | null; temporary: string | null;
  total: number | null; sha256: string | null; offset: number; prefixSha256: string | null;
  state: string; phase: string; message: string; updatedAt: number; active: boolean;
}
export interface SftpRecoveryPage { records: SftpRecoveryRecord[]; next: number | null; issues: string[] }
const recoveryStates = ["active", "preparing", "transferring", "paused", "interrupted", "failed", "uncertain", "completed", "abandoned", "superseded"];
export function parseSftpRecoveryPage(value: unknown): SftpRecoveryPage {
  if (!object(value) || !Array.isArray(value.records) || value.records.length > 32 || !Array.isArray(value.issues) || value.issues.some(issue => typeof issue !== "string") ||
    value.next !== null && (!counter(value.next) || value.next === 0)) throw new Error("可恢复传输响应无效或超过每页 32 条上限。");
  const ids = new Set<string>();
  for (const record of value.records) {
    if (!object(record) || !["id", "rootId", "jobId", "taskId", "phase", "message"].every(key => typeof record[key] === "string") || !record.id || !record.rootId || ids.has(String(record.id)) ||
      !["upload", "download"].includes(String(record.direction)) || !recoveryStates.includes(String(record.state)) ||
      !["parentId", "source", "destination", "temporary"].every(key => nullableString(record[key])) ||
      !["sha256", "prefixSha256"].every(key => record[key] === null || typeof record[key] === "string" && /^[a-fA-F0-9]{64}$/u.test(record[key] as string)) ||
      !counter(record.offset) || !counter(record.updatedAt) || record.total !== null && (!counter(record.total) || Number(record.offset) > record.total) || typeof record.active !== "boolean" || typeof record.retired !== "boolean" ||
      !object(record.target) || !nullableString(record.target.hostId) || !nullableString(record.target.sshAlias) ||
      !["label", "address", "user"].every(key => typeof (record.target as Record<string, unknown>)[key] === "string") ||
      !counter(record.target.port) || record.target.port < 1 || record.target.port > 65_535) throw new Error("可恢复传输条目无效，请核实本地恢复资料。");
    ids.add(record.id as string);
  }
  return value as unknown as SftpRecoveryPage;
}
export function sftpRecoveryAvailable(record: SftpRecoveryRecord): boolean {
  return !record.active && !record.retired && !["active", "preparing", "transferring", "completed", "abandoned", "superseded"].includes(record.state);
}
export function sftpRecoveryCanContinue(record: SftpRecoveryRecord): boolean {
  return sftpRecoveryAvailable(record) && record.state !== "uncertain" && record.offset > 0 && !!record.sha256 && !!record.prefixSha256 && !!record.temporary;
}
export function sftpRecoveryTargetMatches(target: SftpHistoryTarget, host: Host): boolean {
  return target.hostId === host.id && target.address === host.address && target.port === host.port && target.user === host.user && target.sshAlias === (host.sshAlias ?? null);
}
export function sftpRecoveryConnectionEligible(target: SftpHistoryTarget, connection: HistoryConnection, hosts: readonly Host[]): boolean {
  const current = hosts.find(host => host.id === connection.host.id);
  return !!current && connection.ready && !connection.finalizing && connection.job?.status === "running" && sftpRecoveryTargetMatches(target, connection.host) &&
    (["address", "port", "user", "sshAlias", "keyPath"] as const).every(key => (current[key] ?? "") === (connection.host[key] ?? "")) &&
    (current.auth ?? "default") === (connection.host.auth ?? "default");
}

/** A conflict path is display/confirmation data; the native picker grants access again. */
export function sftpRecoveryConflictTarget(error: unknown): string | null {
  const message = error instanceof Error ? error.message : String(error);
  const prefix = "SFTP_RECOVERY_CONFLICT:";
  if (!message.startsWith(prefix)) return null;
  try {
    const value: unknown = JSON.parse(message.slice(prefix.length));
    return object(value) && typeof value.path === "string" && !!value.path && value.path.length <= 16_384 && !value.path.includes("\0") ? value.path : null;
  } catch { return null; }
}
