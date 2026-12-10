import { hostStorageKey, isHost, sshRoute, type Host } from "./hosts.ts";

export interface HostStorageSnapshot {
  status: "missing" | "ready" | "invalid" | "unavailable";
  hosts: Host[];
  // Keep the exact original bytes available for recovery/export.
  raw: string | null;
  message: string;
}

export interface HostMutation {
  host: Host;
  // The record as it was when the editor opened; null means a new record.
  base: Host | null;
  sourceRaw: string | null;
}

type HostStorage = Pick<Storage, "getItem" | "setItem">;
export interface HostStorageAccess {
  getStorage?: () => HostStorage;
  withLock?: <T>(action: () => T | Promise<T>) => Promise<T>;
}

export type HostCommitResult =
  | { ok: true; snapshot: HostStorageSnapshot; backupKey?: string }
  | {
      ok: false;
      reason: "conflict" | "invalid" | "unavailable" | "write" | "lock-unavailable";
      snapshot: HostStorageSnapshot;
      message: string;
      backupKey?: string;
    };

function storageFor(access: HostStorageAccess): HostStorage {
  // Accessing the localStorage property can itself throw in restricted contexts.
  return access.getStorage ? access.getStorage() : localStorage;
}

export function readHostStorage(access: HostStorageAccess = {}): HostStorageSnapshot {
  try {
    return parseHostStorage(storageFor(access).getItem(hostStorageKey));
  } catch {
    return {
      status: "unavailable", hosts: [], raw: null,
      message: "无法读取本地主机配置。请检查存储权限后重新读取；当前不会写入存档。",
    };
  }
}

export function parseHostStorage(raw: string | null): HostStorageSnapshot {
  if (raw === null) {
    return { status: "missing", hosts: [], raw, message: "" };
  }
  try {
    const value: unknown = JSON.parse(raw);
    if (Array.isArray(value) && value.every(isHost)
      && new Set(value.map(host => host.id)).size === value.length) {
      return { status: "ready", hosts: value, raw, message: "" };
    }
  } catch {
    // Keep the malformed original available for export and recovery.
  }
  return {
    status: "invalid", hosts: [], raw,
    message: "本地主机存档格式异常，原始内容已保留，保存已暂停。请先导出原始存档，再导入修复后的 JSON。",
  };
}

const hostFields: (keyof Host)[] = ["id", "name", "address", "port", "user", "group", "note"];

function sameHost(left: Host, right: Host): boolean {
  const leftTags = left.tags ?? [];
  const rightTags = right.tags ?? [];
  return hostFields.every(field => left[field] === right[field])
    && leftTags.length === rightTags.length && leftTags.every((tag, index) => tag === rightTags[index])
    && (left.auth ?? "default") === (right.auth ?? "default")
    && (left.keyPath ?? "") === (right.keyPath ?? "")
    && left.isJumpHost === right.isJumpHost && left.jumpDisabled === right.jumpDisabled && left.routeManaged === right.routeManaged
    && sshRoute(left) === sshRoute(right)
    && Boolean(left.removed) === Boolean(right.removed)
    && Boolean(left.configLinked) === Boolean(right.configLinked)
    && left.configTarget === right.configTarget && left.useConfigPort === right.useConfigPort && left.useConfigUser === right.useConfigUser
    && (left.sshAlias ?? "") === (right.sshAlias ?? "");
}

export async function commitHost(
  mutation: HostMutation,
  access: HostStorageAccess = {},
): Promise<HostCommitResult> {
  const commit = (): HostCommitResult => {
    const snapshot = readHostStorage(access);
    if (snapshot.status === "invalid" || snapshot.status === "unavailable") {
      return { ok: false, reason: snapshot.status, snapshot, message: snapshot.message };
    }
    if (!isHost(mutation.host) || (mutation.base !== null
      && (!isHost(mutation.base) || mutation.base.id !== mutation.host.id))) {
      return { ok: false, reason: "invalid", snapshot, message: "主机配置不完整，尚未保存。" };
    }
    const current = snapshot.hosts.find(host => host.id === mutation.host.id);
    const conflict = snapshot.status === "missing" && mutation.sourceRaw !== null
      || (mutation.base === null ? current !== undefined : !current || !sameHost(current, mutation.base));
    if (conflict) {
      return {
        ok: false, reason: "conflict", snapshot,
        message: "此主机配置已在其他窗口修改或删除，尚未保存。请保留当前草稿，读取最新配置后重新编辑。",
      };
    }
    const hosts = mutation.base === null
      ? [...snapshot.hosts, { ...mutation.host }]
      : snapshot.hosts.map(host => host.id === mutation.host.id ? { ...mutation.host } : host);
    const raw = JSON.stringify(hosts);
    try {
      storageFor(access).setItem(hostStorageKey, raw);
    } catch {
      return {
        ok: false, reason: "write", snapshot,
        message: "本地写入失败，当前草稿尚未保存。请检查存储空间或权限后重试保存。",
      };
    }
    return { ok: true, snapshot: { status: "ready", hosts, raw, message: "" } };
  };

  return withHostStorageLock(commit, access);
}

export async function appendHostBackup(
  additions: readonly Host[],
  sourceRaw: string | null,
  access: HostStorageAccess = {},
): Promise<HostCommitResult> {
  return withHostStorageLock(() => {
    const snapshot = readHostStorage(access);
    if (snapshot.status === "invalid" || snapshot.status === "unavailable") {
      return { ok: false, reason: snapshot.status, snapshot, message: snapshot.message };
    }
    if (snapshot.raw !== sourceRaw) {
      return { ok: false, reason: "conflict", snapshot, message: "本机主机资料已改变，请重新核对导入预览。" };
    }
    if (!additions.length) return { ok: true, snapshot };
    const hosts = [...snapshot.hosts, ...additions];
    if (!additions.every(host => isHost(host) && !host.removed) || new Set(hosts.map(host => host.id)).size !== hosts.length) {
      return { ok: false, reason: "invalid", snapshot, message: "导入资料无效或主机 ID 重复。" };
    }
    const raw = JSON.stringify(hosts);
    try { storageFor(access).setItem(hostStorageKey, raw); }
    catch { return { ok: false, reason: "write", snapshot, message: "主机备份写入失败。请检查本地存储空间或权限后重试。" }; }
    return { ok: true, snapshot: { status: "ready", hosts, raw, message: "" } };
  }, access);
}

export async function removeHost(base: Host, access: HostStorageAccess = {}): Promise<HostCommitResult> {
  return withHostStorageLock(() => {
    const snapshot = readHostStorage(access);
    if (snapshot.status === "invalid" || snapshot.status === "unavailable") return {ok:false,reason:snapshot.status,snapshot,message:snapshot.message};
    const current = snapshot.hosts.find(host => host.id === base.id);
    if (!current) return {ok:true,snapshot};
    if (!sameHost(current, base)) return {ok:false, reason:"conflict", snapshot, message:"此本机记录已更改，请核对后再移除。"};
    const hosts = snapshot.hosts.filter(host => host.id !== base.id);
    const raw = JSON.stringify(hosts);
    try { storageFor(access).setItem(hostStorageKey, raw); }
    catch { return {ok:false,reason:"write",snapshot,message:"本机记录移除失败，请重试。"}; }
    return {ok:true,snapshot:{status:"ready",hosts,raw,message:""}};
  },access);
}

export async function repairHostStorage(
  recovery: { raw: string; sourceRaw: string },
  access: HostStorageAccess = {},
): Promise<HostCommitResult> {
  return withHostStorageLock(() => {
    const snapshot = readHostStorage(access);
    if (snapshot.status === "unavailable") {
      return { ok: false, reason: "unavailable", snapshot, message: snapshot.message };
    }
    if (snapshot.status !== "invalid" || snapshot.raw !== recovery.sourceRaw) {
      return {
        ok: false, reason: "conflict", snapshot,
        message: "存档已在其他窗口改变，恢复未执行。请重新读取并核对最新存档。",
      };
    }
    const candidate = parseHostStorage(recovery.raw);
    if (candidate.status !== "ready") {
      return {
        ok: false, reason: "invalid", snapshot,
        message: "导入文件不是有效的主机配置数组，原始存档未改变。请修正格式与主机字段后重试。",
      };
    }
    let backupKey: string;
    let storage: HostStorage;
    try {
      storage = storageFor(access);
      // Never reuse a backup key, including when a previous recovery failed.
      do {
        backupKey = `${hostStorageKey}.recovery.${Date.now()}.${crypto.randomUUID()}`;
      } while (storage.getItem(backupKey) !== null);
      storage.setItem(backupKey, recovery.sourceRaw);
    } catch {
      return {
        ok: false, reason: "write", snapshot,
        message: "无法备份原始存档，恢复未执行。请检查存储空间或权限后重试。",
      };
    }
    try {
      storage.setItem(hostStorageKey, recovery.raw);
    } catch {
      return {
        ok: false, reason: "write", snapshot, backupKey,
        message: "恢复写入失败，原始存档及恢复前备份已保留。请检查存储空间或权限后重试。",
      };
    }
    return { ok: true, snapshot: candidate, backupKey };
  }, access);
}

async function withHostStorageLock(
  commit: () => HostCommitResult,
  access: HostStorageAccess,
): Promise<HostCommitResult> {
  try {
    if (access.withLock) return await access.withLock(commit);
    if (typeof navigator !== "undefined" && navigator.locks) {
      // localStorage read/compare/write alone is not an atomic cross-tab operation.
      return await navigator.locks.request(hostStorageKey, commit);
    }
  } catch {
    return {
      ok: false, reason: "lock-unavailable", snapshot: readHostStorage(access),
      message: "无法获得配置保存锁，当前草稿尚未保存，请重试保存。",
    };
  }
  return {
    ok: false, reason: "lock-unavailable", snapshot: readHostStorage(access),
    message: "当前环境不支持安全的多窗口保存，当前草稿尚未保存。请在受支持的浏览器或桌面环境重试。",
  };
}
