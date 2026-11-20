import { directoryAt, remoteJoin, sftpConnected, type SftpConnection } from "./sftp-files";
import { isQuickSftpHost, sftpEndpoint } from "./sftp-target";

const bookmarkPrefix = "suterm.sftp.remote-bookmarks.v1:";
const bookmarkLimit = 24;
const pathLimit = 4_096;
const storageLimit = 128 * 1024;
const unsafeInputCharacters = /[\u0000-\u001f\u007f-\u009f]/u;

export interface RemoteBookmark { path: string; localHint?: string }

function absolutePath(path: unknown): path is string {
  return typeof path === "string" && path.startsWith("/") && path.length <= pathLimit && !path.includes("\0");
}

export function remoteBookmarkKey(connection: SftpConnection): string | null {
  if (!sftpConnected(connection) || isQuickSftpHost(connection.host)) return null;
  const config = connection.job?.effectiveConfig;
  const endpoint = sftpEndpoint(connection.host, config);
  if (!endpoint) return null;
  const address = config?.hostname?.[0], user = config?.user?.[0], port = Number(config?.port?.[0]);
  const target = address && user && Number.isInteger(port) && port > 0 && port <= 65535 ? { address, user, port } : endpoint;
  return bookmarkPrefix + JSON.stringify([connection.host.id, target.address, target.port, target.user, endpoint.sshAlias]);
}

function validBookmark(value: unknown): value is RemoteBookmark {
  if (!value || typeof value !== "object") return false;
  const { path, localHint } = value as Partial<RemoteBookmark>;
  return absolutePath(path) && (localHint === undefined || typeof localHint === "string"
    && localHint.length > 0 && localHint.length <= pathLimit && !localHint.includes("\0"));
}

export function readRemoteBookmarks(key: string): RemoteBookmark[] {
  const raw = localStorage.getItem(key);
  if (raw === null) return [];
  if (raw.length > storageLimit) throw new Error("目录书签存档超出大小限制。");
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed) || parsed.length > bookmarkLimit) throw new Error("目录书签存档格式无效。");
  const entries = parsed.map(value => typeof value === "string" ? { path: value } : value);
  if (!entries.every(validBookmark) || new Set(entries.map(entry => entry.path)).size !== entries.length) {
    throw new Error("目录书签存档格式无效。");
  }
  return entries;
}

export async function updateRemoteBookmark(key: string, bookmark: RemoteBookmark, save: boolean): Promise<RemoteBookmark[]> {
  if (!validBookmark(bookmark)) throw new Error("书签需要有效的路径，路径长度不能超过 4096 个字符。");
  function update() {
    const current = readRemoteBookmarks(key);
    const alreadySaved = current.find(item => item.path === bookmark.path);
    if (!save && !alreadySaved || save && alreadySaved?.localHint === bookmark.localHint && alreadySaved) return current;
    if (save && !alreadySaved && current.length === bookmarkLimit) throw new Error(`此主机最多保存 ${bookmarkLimit} 个目录书签，请先移除一项。`);
    const remaining = current.filter(item => item.path !== bookmark.path);
    const paths = save ? [bookmark, ...remaining] : remaining;
    const text = JSON.stringify(paths);
    if (text.length > storageLimit) throw new Error("目录书签存档超出大小限制，请先移除一项。");
    if (paths.length) localStorage.setItem(key, text);
    else localStorage.removeItem(key);
    return paths;
  }
  return navigator.locks ? await navigator.locks.request(key, update) : update();
}

export function completeRemotePath(connection: SftpConnection, draft: string, hidden: boolean): string[] {
  if (!absolutePath(draft) || unsafeInputCharacters.test(draft)) return [];
  const separator = draft.lastIndexOf("/");
  const parent = draft.slice(0, separator) || "/";
  const prefix = draft.slice(separator + 1);
  const directory = directoryAt(connection, parent);
  const paths = new Set<string>();
  if (connection.directoryValid && !connection.listing && absolutePath(connection.path)
    && !unsafeInputCharacters.test(connection.path) && connection.path.startsWith(draft) && connection.path !== draft) {
    paths.add(connection.path);
  }
  if (directory?.directoryValid && !directory.listing) {
    for (const item of directory.entries) {
      if (item.kind !== "directory" || !item.name.startsWith(prefix) || !hidden && item.name.startsWith(".")
        || unsafeInputCharacters.test(item.name)) continue;
      const path = remoteJoin(parent, item.name);
      if (path !== draft && absolutePath(path)) paths.add(path);
      if (paths.size === 12) break;
    }
  }
  return [...paths].sort();
}
