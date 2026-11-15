/** Preserve UTF-16 pairs while keeping every JSON IPC packet below 512KiB. */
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
