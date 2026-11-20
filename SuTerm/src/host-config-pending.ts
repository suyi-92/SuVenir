import { isHost, type Host } from "./hosts";

export interface PendingConfigHost {
  id: string;
  host: Host;
  base: Host | null;
  hadStorage: boolean;
  remove: boolean;
  file: string;
  digest: string;
  revision?: string;
}

export const pendingHostKey = "suterm.host-config-pending.v1";

export function readPendingHost(): PendingConfigHost | null {
  const raw = localStorage.getItem(pendingHostKey);
  if (!raw) return null;
  const p = JSON.parse(raw);
  if (!p || typeof p.id !== "string" || !isHost(p.host) || p.base !== null && !isHost(p.base)
    || typeof p.file !== "string" || typeof p.digest !== "string") throw new Error("待补主机关联记录损坏。");
  return p;
}

export async function stagePendingHost(pending: PendingConfigHost) {
  await navigator.locks.request(pendingHostKey, () => {
    if (readPendingHost()) throw new Error("已有 SSH 配置保存待核对，请先处理工作台中的待补关联。");
    localStorage.setItem(pendingHostKey, JSON.stringify(pending));
  });
}

export async function finishPendingHost(id: string) {
  await navigator.locks.request(pendingHostKey, () => {
    if (readPendingHost()?.id === id) localStorage.removeItem(pendingHostKey);
  });
}
