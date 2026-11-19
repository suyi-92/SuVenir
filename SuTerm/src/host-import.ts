import { backupFileLimit } from "./config-backup.ts";
import { type Host } from "./hosts.ts";
import { formatQuickTarget, resolveQuickConnection } from "./quick-connection.ts";

const maximumProfiles = 2_000;
const maximumField = 16 * 1024;
const columns = ["name", "address", "user", "port", "group"];
const controls = /[\u0000-\u001f\u007f]/u;

export type ForeignHostFormat = "putty" | "csv";
export interface ForeignHostImport { hosts: Host[]; skipped: number }

function hostFromFields(id: string, name: string, address: string, user: string, port: number, group: string): Host | null {
  name = name.trim(); address = address.trim(); user = user.trim(); group = group.trim();
  if (!name || name.length > 256 || group.length > 256 || controls.test(name + group)
    || !user || !Number.isInteger(port) || port < 1 || port > 65_535) return null;
  if (address.startsWith("[") && address.endsWith("]")) address = address.slice(1, -1);
  const destination = resolveQuickConnection(formatQuickTarget({ user, address, port }), []);
  if (destination.kind !== "temporary" || destination.target.user !== user
    || destination.target.address !== address || destination.target.port !== port) return null;
  return { id, name, address, user, port, group: group || "导入的主机", note: "" };
}

function csvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let state: "field" | "quoted" | "closed" = "field";
  const endField = () => {
    if (row.length >= columns.length) throw new Error("CSV 列数超过支持范围。");
    row.push(field);
    field = "";
    state = "field";
  };
  const endRow = () => {
    endField();
    if (row.some(value => value.trim())) rows.push(row);
    if (rows.length > maximumProfiles + 1) throw new Error("CSV 超过 2,000 条主机记录。");
    row = [];
  };
  for (let at = 0; at < text.length; at++) {
    const character = text[at];
    if (state === "quoted") {
      if (character !== '"') field += character;
      else if (text[at + 1] === '"') { field += '"'; at++; }
      else state = "closed";
    } else if (character === ",") {
      endField();
    } else if (character === "\n" || character === "\r") {
      if (character === "\r" && text[at + 1] === "\n") at++;
      endRow();
    } else if (state === "closed") {
      throw new Error("CSV 引号后需要列分隔符或换行。");
    } else if (character === '"') {
      if (field) throw new Error("CSV 字段中的双引号需要成对转义。");
      state = "quoted";
    } else {
      field += character;
    }
    if (field.length > maximumField) throw new Error("CSV 字段超过 16 KiB 字符限制。");
  }
  if (state === "quoted") throw new Error("CSV 引号尚未闭合。");
  if (field || row.length) endRow();
  return rows;
}

function importCsv(text: string): ForeignHostImport {
  const rows = csvRows(text);
  const header = rows.shift()?.map(field => field.trim().toLowerCase());
  if (!header || new Set(header).size !== header.length || !["name", "address", "user"].every(field => header.includes(field))
    || !header.every(field => columns.includes(field))) {
    throw new Error("CSV 表头需要 name、address、user，可选 port 和 group。");
  }
  const index = (field: string) => header.indexOf(field);
  const name = index("name"), address = index("address"), user = index("user"), port = index("port"), group = index("group");
  const hosts: Host[] = [];
  let skipped = 0;
  for (const [rowNumber, row] of rows.entries()) {
    const portText = row[port]?.trim() ?? "";
    const parsedPort = !portText ? 22 : /^\d{1,5}$/u.test(portText) ? Number(portText) : NaN;
    const host = row.length === header.length
      ? hostFromFields(`csv:${rowNumber}`, row[name], row[address], row[user], parsedPort, row[group] ?? "") : null;
    if (host) hosts.push(host); else skipped++;
  }
  return { hosts, skipped };
}

type PuttySession = { name: string; fields: Map<string, string>; malformed: boolean };

function importPutty(text: string): ForeignHostImport {
  const lines = text.split(/\r\n|\n|\r/u);
  if (!["Windows Registry Editor Version 5.00", "REGEDIT4"].includes(lines.shift()?.trim() ?? "")) {
    throw new Error("无法识别 PuTTY 注册表导出文件。");
  }
  const sessions = new Map<string, PuttySession>();
  let current: PuttySession | undefined;
  let continuation = false;
  for (const row of lines) {
    const line = row.trim();
    if (continuation) { continuation = line.endsWith("\\"); continue; }
    if (line.startsWith("[")) {
      current = undefined;
      const path = /^\[HKEY_CURRENT_USER\\Software\\SimonTatham\\PuTTY\\Sessions\\([^\\\]]+)\]$/iu.exec(line)?.[1];
      if (!path || path.length > maximumField) continue;
      let name = "";
      try { name = decodeURIComponent(path.replaceAll("%%", "%25")); }
      catch { /* Keep this session invalid when its label is malformed. */ }
      if (name.toLowerCase() === "default settings") continue;
      const key = path.toLowerCase();
      const previous = sessions.get(key);
      if (previous) { previous.malformed = true; continue; }
      current = { name, fields: new Map(), malformed: !name };
      sessions.set(key, current);
      if (sessions.size > maximumProfiles) throw new Error("PuTTY 导出超过 2,000 条会话记录。");
      continue;
    }
    if (!current) continue;
    continuation = line.endsWith("\\");
    const match = /^"(HostName|UserName|PortNumber|Protocol)"\s*=\s*(.*)$/iu.exec(line);
    if (!match) continue;
    const key = match[1].toLowerCase();
    const value = key === "portnumber" ? /^dword:([\da-f]{8})$/iu.exec(match[2])?.[1]
      : /^"((?:[^"\\]|\\["\\])*)"$/u.exec(match[2])?.[1]?.replace(/\\(["\\])/gu, "$1");
    if (value === undefined || value.length > maximumField || current.fields.has(key)) current.malformed = true;
    else current.fields.set(key, value);
  }
  const hosts: Host[] = [];
  let skipped = 0;
  for (const [rowNumber, session] of [...sessions.values()].entries()) {
    const { fields } = session;
    const port = fields.has("portnumber") ? Number.parseInt(fields.get("portnumber")!, 16) : 22;
    const protocol = fields.get("protocol")?.toLowerCase() ?? "ssh";
    const host = !session.malformed && protocol === "ssh" ? hostFromFields(`putty:${rowNumber}`, session.name,
      fields.get("hostname") ?? "", fields.get("username") ?? "", port, "PuTTY") : null;
    if (host) hosts.push(host); else skipped++;
  }
  return { hosts, skipped };
}

export function importForeignHosts(bytes: Uint8Array, format: ForeignHostFormat): ForeignHostImport {
  if (!bytes.length || bytes.length > backupFileLimit) throw new Error("选择 3 MiB 以内的非空迁移文件。");
  const utf16 = format === "putty" && bytes[0] === 0xff && bytes[1] === 0xfe;
  let text: string;
  try { text = new TextDecoder(utf16 ? "utf-16le" : "utf-8", { fatal: true }).decode(bytes); }
  catch { throw new Error("不支持此文件编码。CSV 使用 UTF-8，PuTTY 支持 UTF-8 或带 BOM 的 UTF-16LE。"); }
  return format === "putty" ? importPutty(text) : importCsv(text);
}
