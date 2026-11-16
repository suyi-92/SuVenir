export function displayRemote(text: string): string {
  return text.replace(/[\\\u0000-\u001f\u007f-\u009f]/gu, value => value === "\\" ? "\\\\" : value === "\n" ? "\\n" : value === "\r" ? "\\r" : value === "\t" ? "\\t" : `\\u{${value.codePointAt(0)!.toString(16)}}`);
}

export const sftpEntryKinds: Record<string, string> = Object.assign(Object.create(null), {
  file: "文件", directory: "目录", symlink: "符号链接", unknown: "未知",
});

export function sftpBytes(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "未知";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  const index = Math.min(Math.floor(Math.log2(Math.max(1, value)) / 10), units.length - 1);
  return `${(value / 1024 ** index).toLocaleString("zh-CN", { maximumFractionDigits: 1 })} ${units[index]}`;
}
