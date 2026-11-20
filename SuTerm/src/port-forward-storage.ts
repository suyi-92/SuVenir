import { isForwardRule, isLegacyForwardRule, type ForwardRule } from "./port-forward-rules.ts";

export const forwardStorageKey = "suterm.port-forwards.v1";
export interface ForwardStorage { status: "ready" | "invalid" | "unavailable"; raw: string | null; rules: ForwardRule[]; message: string }
interface Access { storage?: Pick<Storage, "getItem" | "setItem">; withLock?: <T>(action: () => T) => Promise<T> }
export function parseForwardStorage(raw: string | null): ForwardStorage {
  if (raw === null) return { status: "ready", raw, rules: [], message: "" };
  try {
    const document = JSON.parse(raw);
    if ((document?.version === 1 || document?.version === 2) && Array.isArray(document.rules) && document.rules.length <= 256
      && document.rules.every(document.version === 1 ? isLegacyForwardRule : isForwardRule)
      && new Set(document.rules.map((rule: ForwardRule) => rule.id)).size === document.rules.length) {
      const rules: ForwardRule[] = document.version === 1
        ? document.rules.map((rule: ForwardRule) => ({ ...rule, kind: "local", autoStart: false, autoReconnect: false })) : document.rules;
      return { status: "ready", raw, rules, message: document.version === 1 ? "已读取旧版本地转发规则，下次保存将升级格式；自动启动与自动重连均关闭。" : "" };
    }
  } catch { /* Preserve the original document. */ }
  return { status: "invalid", raw, rules: [], message: "端口转发存档格式异常或来自较新版本，原文已保留，保存已暂停。" };
}
export function readForwardStorage(access: Access = {}): ForwardStorage {
  try { return parseForwardStorage((access.storage ?? localStorage).getItem(forwardStorageKey)); }
  catch { return { status: "unavailable", raw: null, rules: [], message: "无法读取端口转发存档，保存已暂停，请重新读取。" }; }
}
export async function saveForwardRules(rules: ForwardRule[], sourceRaw: string | null, access: Access = {}): Promise<{ ok: boolean; snapshot: ForwardStorage; message: string }> {
  const commit = () => {
    const current = readForwardStorage(access);
    const failed = (message: string) => ({ ok: false, snapshot: current, message });
    if (current.status !== "ready") return failed(current.message);
    if (current.raw !== sourceRaw) return failed("规则已在其他窗口改变，请保留草稿并重新读取后保存。");
    const raw = JSON.stringify({ version: 2, rules });
    const next = parseForwardStorage(raw);
    if (next.status !== "ready") return failed("转发规则无效或数量已达上限，尚未保存。");
    try { (access.storage ?? localStorage).setItem(forwardStorageKey, raw); }
    catch { return failed("规则保存失败，当前草稿已保留，请检查存储权限或空间后重试。"); }
    return { ok: true, snapshot: next, message: "" };
  };
  try {
    if (access.withLock) return await access.withLock(commit);
    if (typeof navigator !== "undefined" && navigator.locks) return await navigator.locks.request(forwardStorageKey, commit);
  } catch { /* No write took place outside the protected commit. */ }
  return { ok: false, snapshot: readForwardStorage(access), message: "无法获得规则保存锁，草稿已保留，请重试。" };
}
