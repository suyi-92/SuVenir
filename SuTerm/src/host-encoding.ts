import { normalizeTerminalEncoding, terminalEncodings, type TerminalEncoding } from "./terminal-protocols";

export function readHostEncoding(hostId: string) {
  const raw = localStorage.getItem(`suterm.encoding.${hostId}`);
  return { raw, value: normalizeTerminalEncoding(raw) };
}

export async function saveHostEncoding(hostId: string, encoding: TerminalEncoding, expected?: string | null, validate?: () => boolean) {
  if (!hostId || !terminalEncodings.includes(encoding)) throw new Error("主机或编码无效。");
  const key = `suterm.encoding.${hostId}`;
  if (!navigator.locks?.request) throw new Error("无法取得主机编码保存锁。");
  await navigator.locks.request(key, () => {
    if (validate && !validate()) throw new Error("主机已变更，请重新选择。");
    if (expected !== undefined && localStorage.getItem(key) !== expected) throw new Error("此主机默认编码已在其他窗口修改，请重新读取后再保存。");
    localStorage.setItem(key, encoding);
  });
}
