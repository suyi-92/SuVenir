const BASE64_TABLE = (() => {
  const table = new Int16Array(128).fill(-1);
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  for (let i = 0; i < alphabet.length; i++) {
    table[alphabet.charCodeAt(i)] = i;
  }
  return table;
})();

const utf8Decoder = new TextDecoder("utf-8", { fatal: false });

/**
 * Parse an OSC 52 payload (`<targets>;<base64-data>`) for write-only host clipboard sync.
 * Clipboard read queries (`?`) and malformed/oversized payloads strictly return `null`.
 */
export function parseOsc52CopyPayload(
  payload: string,
  maxDecodedBytes = 2 * 1024 * 1024,
): string | null {
  const separator = payload.indexOf(";");
  if (separator < 0) return null;

  const targets = payload.slice(0, separator);
  if (!/^[cpqs0-7]*$/.test(targets)) return null;

  const rawData = payload.slice(separator + 1);
  if (rawData === "?" || rawData.trimStart().startsWith("?")) return null;

  const cleaned = rawData.replace(/[\r\n\t ]+/g, "");
  if (cleaned.startsWith("?")) return null;
  if (cleaned === "") return "";

  const maxEncodedChars = Math.ceil(maxDecodedBytes / 3) * 4 + 4;
  if (cleaned.length > maxEncodedChars) return null;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned)) return null;

  const mod = cleaned.length % 4;
  if (mod === 1) return null;
  if (cleaned.includes("=") && mod !== 0) return null;

  const padded =
    mod === 2 ? `${cleaned}==` : mod === 3 ? `${cleaned}=` : cleaned;
  const padCount =
    padded.endsWith("==") ? 2 : padded.endsWith("=") ? 1 : 0;
  const outputLength = (padded.length / 4) * 3 - padCount;
  if (outputLength > maxDecodedBytes) return null;

  const bytes = new Uint8Array(outputLength);
  let out = 0;
  for (let i = 0; i < padded.length; i += 4) {
    const c0 = BASE64_TABLE[padded.charCodeAt(i)];
    const c1 = BASE64_TABLE[padded.charCodeAt(i + 1)];
    const ch2 = padded.charCodeAt(i + 2);
    const ch3 = padded.charCodeAt(i + 3);
    const c2 = ch2 === 61 ? 0 : BASE64_TABLE[ch2];
    const c3 = ch3 === 61 ? 0 : BASE64_TABLE[ch3];
    if (c0 < 0 || c1 < 0 || c2 < 0 || c3 < 0) return null;
    const triple = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    bytes[out++] = (triple >> 16) & 0xff;
    if (out < outputLength) bytes[out++] = (triple >> 8) & 0xff;
    if (out < outputLength) bytes[out++] = triple & 0xff;
  }

  return utf8Decoder.decode(bytes);
}
