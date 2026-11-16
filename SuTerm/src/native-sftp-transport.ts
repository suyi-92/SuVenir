/** Preserve UTF-16 pairs. The default 64 Ki limit keeps JSON IPC packets below 512 KiB. */
export function nativeSftpChunks(serialized: string, limit = 64 * 1024): string[] {
  const chunks: string[] = [];
  for (let start = 0; start < serialized.length;) {
    let end = Math.min(start + limit, serialized.length);
    const last = serialized.charCodeAt(end - 1);
    if (end < serialized.length && last >= 0xd800 && last <= 0xdbff) end--;
    chunks.push(serialized.slice(start, end)); start = end;
  }
  return chunks.length ? chunks : [""];
}
