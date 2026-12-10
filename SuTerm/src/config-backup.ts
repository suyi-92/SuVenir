import { appendHostBackup, readHostStorage, type HostStorageAccess } from "./host-storage.ts";
import { isHost, sshRouteKey, type Host } from "./hosts.ts";

export const backupFileLimit = 3 * 1024 * 1024;
export const backupPassphraseMinimum = 12;
export const backupPassphraseMaximum = 1024;
const plaintextLimit = 2 * 1024 * 1024;
const hostLimit = 2_000;
const format = "suterm.host-backup";
const version = 1;
const iterations = 600_000;
const encoder = new TextEncoder();
const additionalData = encoder.encode(`${format}:v${version}:PBKDF2-SHA256-${iterations}:AES-256-GCM`);

const hostFields = ["id", "name", "address", "port", "user", "group", "tags", "note", "auth", "keyPath", "useLocalProxy", "sshRoute",
  "isJumpHost", "jumpDisabled", "routeManaged", "sshAlias", "configLinked", "configTarget", "useConfigUser", "useConfigPort"] as const satisfies readonly (keyof Host)[];
const allowedHostFields = new Set<string>(hostFields);

function portableHost(host: Host): Host {
  return Object.fromEntries(hostFields.flatMap(field => host[field] === undefined ? [] : [[field, host[field]]])) as unknown as Host;
}

function isPortableHost(value: unknown): value is Host {
  return isHost(value)
    && Object.keys(value).every(field => allowedHostFields.has(field))
    && (value.configLinked === undefined || typeof value.configLinked === "boolean" && (!value.configLinked || !!value.sshAlias))
    && [value.id, value.name, value.address, value.user, value.group].every(text => !/[\u0000-\u001f\u007f]/u.test(text))
    && !value.note.includes("\0");
}

function validateHosts(items: unknown): Host[] {
  if (!Array.isArray(items) || items.length > hostLimit || !items.every(isPortableHost)
    || new Set(items.map(host => host.id)).size !== items.length) {
    throw new Error("备份中的主机资料无效、ID 重复或超过 2,000 条。");
  }
  return items as Host[];
}

function encodeBase64(data: Uint8Array): string {
  const blocks = [];
  for (let at = 0; at < data.length; at += 8192) {
    blocks.push(String.fromCharCode(...data.subarray(at, at + 8192)));
  }
  return btoa(blocks.join(""));
}

function decodeBase64(value: unknown, minimum: number, maximum = minimum): Uint8Array<ArrayBuffer> {
  if (typeof value !== "string" || value.length > 4 * Math.ceil(maximum / 3)
    || value.length % 4 !== 0 || /[^A-Za-z0-9+/=]/u.test(value)) {
    throw new Error("备份文件编码无效或超过大小上限。");
  }
  let text: string;
  try { text = atob(value); }
  catch { throw new Error("备份文件编码无效。"); }
  if (text.length < minimum || text.length > maximum) throw new Error("备份文件编码长度无效。");
  return Uint8Array.from(text, character => character.charCodeAt(0));
}

function readObject(raw: string): Record<string, unknown> {
  let value: unknown;
  try { value = JSON.parse(raw); }
  catch { throw new Error("备份文件格式无效。"); }
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("备份文件格式无效。");
  return value as Record<string, unknown>;
}

async function deriveKey(passphrase: string, salt: Uint8Array<ArrayBuffer>, usage: KeyUsage): Promise<CryptoKey> {
  if (!globalThis.crypto?.subtle) throw new Error("当前环境无法使用加密备份，请在桌面应用或受支持的浏览器中打开。");
  if (!passphrase.length || passphrase.length > backupPassphraseMaximum) throw new Error("请输入有效长度的备份口令。");
  const secret = encoder.encode(passphrase);
  try {
    const material = await crypto.subtle.importKey("raw", secret, "PBKDF2", false, ["deriveKey"]);
    return await crypto.subtle.deriveKey({ name: "PBKDF2", salt, iterations, hash: "SHA-256" }, material,
      { name: "AES-GCM", length: 256 }, false, [usage]);
  } finally { secret.fill(0); }
}

export async function encryptHostBackup(hosts: readonly Host[], passphrase: string): Promise<string> {
  if (passphrase.length < backupPassphraseMinimum) throw new Error("备份口令至少需要 12 个字符。");
  const exported = validateHosts(hosts.filter(host => !host.removed).map(portableHost));
  const plaintext = encoder.encode(JSON.stringify({ hosts: exported }));
  try {
    if (plaintext.length > plaintextLimit) throw new Error("主机备份内容超过 2 MiB。");
    if (!globalThis.crypto?.subtle) throw new Error("当前环境无法使用加密备份，请在桌面应用或受支持的浏览器中打开。");
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveKey(passphrase, salt, "encrypt");
    const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData }, key, plaintext);
    return JSON.stringify({ format, version, salt: encodeBase64(salt), iv: encodeBase64(iv),
      ciphertext: encodeBase64(new Uint8Array(ciphertext)) });
  } finally { plaintext.fill(0); }
}

export async function decryptHostBackup(raw: string, passphrase: string): Promise<Host[]> {
  if (raw.length > backupFileLimit) throw new Error("备份文件超过 3 MiB。");
  const envelope = readObject(raw);
  if (envelope.format !== format || envelope.version !== version || Object.keys(envelope).length !== 5) {
    throw new Error("备份格式或版本无法识别。");
  }
  const salt = decodeBase64(envelope.salt, 16);
  const iv = decodeBase64(envelope.iv, 12);
  const ciphertext = decodeBase64(envelope.ciphertext, 16, plaintextLimit + 16);
  const key = await deriveKey(passphrase, salt, "decrypt");
  let plaintext: Uint8Array;
  try {
    const decrypted = await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData }, key, ciphertext);
    plaintext = new Uint8Array(decrypted);
  } catch { throw new Error("无法解密备份，请核对口令和文件完整性。"); }
  try {
    const payload = readObject(new TextDecoder("utf-8", { fatal: true }).decode(plaintext));
    if (Object.keys(payload).length !== 1) throw new Error("备份内容格式无效。");
    return validateHosts(payload.hosts);
  } finally { plaintext.fill(0); }
}

function connectionIdentity(host: Host): string {
  if (host.sshAlias) return JSON.stringify(["alias", host.sshAlias.toLowerCase()]);
  return JSON.stringify([host.address.toLowerCase(), host.configTarget ?? null, host.useConfigPort ? null : host.port,
    host.useConfigUser ? null : host.user, host.auth ?? "default", host.auth === "dedicated" ? host.keyPath : null,
    sshRouteKey(host)]);
}

export type HostBackupPreview = {
  sourceRaw: string | null;
  additions: Host[];
  conflicts: { host: Host; reason: "id" | "target" }[];
};

function compareHosts(hosts: readonly Host[], existing: readonly Host[]) {
  const existingIds = new Set(existing.map(host => host.id));
  const targets = new Set(existing.filter(host => !host.removed).map(connectionIdentity));
  const additions: Host[] = [];
  const conflicts: HostBackupPreview["conflicts"] = [];
  for (const host of hosts) {
    const target = connectionIdentity(host);
    if (existingIds.has(host.id)) conflicts.push({ host, reason: "id" });
    else if (targets.has(target)) conflicts.push({ host, reason: "target" });
    else {
      additions.push(host);
      targets.add(target);
    }
  }
  return { additions, conflicts };
}

export function previewHostBackup(hosts: readonly Host[], access: HostStorageAccess = {}): HostBackupPreview {
  const snapshot = readHostStorage(access);
  if (snapshot.status === "invalid" || snapshot.status === "unavailable") throw new Error(snapshot.message);
  return { sourceRaw: snapshot.raw, ...compareHosts(hosts, snapshot.hosts) };
}

export function mergeHostBackup(remote: readonly Host[], local: readonly Host[]) {
  const candidates = validateHosts(local.filter(host => !host.removed).map(portableHost));
  const { additions, conflicts } = compareHosts(candidates, remote);
  return { hosts: [...remote, ...additions], additions, conflicts };
}

export function restoreHostBackup(preview: HostBackupPreview, access: HostStorageAccess = {}) {
  // Imported profiles stand alone. IDs in a backup cannot reactivate local
  // forwarding, recovery or command associations that used that identity.
  const hosts = preview.additions.map(host => ({ ...host, id: crypto.randomUUID() }));
  return appendHostBackup(hosts, preview.sourceRaw, access);
}
