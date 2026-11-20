export type NativeWindowPayloadEncoding = "gzip-base64";
export interface NativeWindowPayload { data: string; encoding?: NativeWindowPayloadEncoding }

export const nativeWindowPayloadMaxCharacters = 128 * 1024 * 1024;
const minimumCompressionBytes = 1024 * 1024;
const base64Alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function nextTask(): Promise<void> {
  return new Promise(resolve => {
    if (typeof MessageChannel !== "function") {
      setTimeout(resolve, 0);
      return;
    }
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      channel.port2.close();
      resolve();
    };
    channel.port2.postMessage(null);
  });
}

function byteStream(bytes: Uint8Array | null, chunkBytes: number, yieldBetweenChunks = false) {
  let offset = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      // Native decompressors can accept writes before their output callback
      // runs. Give that callback and the output budget check a task boundary.
      if (yieldBetweenChunks && offset > 0) await nextTask();
      if (!bytes) return;
      const end = Math.min(offset + chunkBytes, bytes.byteLength);
      controller.enqueue(bytes.subarray(offset, end));
      offset = end;
      if (offset === bytes.byteLength) { bytes = null; controller.close(); }
    },
    cancel() { bytes = null; },
  }, { highWaterMark: 0 });
}

function encodeBase64(chunks: readonly Uint8Array[]): string {
  let binary = "";
  for (const chunk of chunks) {
    // Limit each spread to a small slice even for a large compressed snapshot.
    for (let offset = 0; offset < chunk.length; offset += 0x8000) {
      binary += String.fromCharCode(...chunk.subarray(offset, offset + 0x8000));
    }
  }
  return btoa(binary);
}

function decodeBase64(data: string): Uint8Array {
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  const unpaddedLength = data.length - padding;
  if (!data.length || data.length % 4 !== 0 || /[^A-Za-z0-9+/=]/u.test(data)
    || data.indexOf("=") !== (padding ? unpaddedLength : -1)) {
    throw new Error("窗口快照的 base64 编码无效。");
  }
  const lastValue = base64Alphabet.indexOf(data[unpaddedLength - 1]);
  if (padding === 2 && (lastValue & 15) !== 0 || padding === 1 && (lastValue & 3) !== 0) {
    throw new Error("窗口快照的 base64 填充无效。");
  }
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** Compress only when the final base64 wire payload saves at least ten percent. */
export async function encodeNativeWindowPayload(serializedJson: string): Promise<NativeWindowPayload> {
  if (serializedJson.length > nativeWindowPayloadMaxCharacters) throw new Error("窗口快照超过大小上限。");
  const plain = { data: serializedJson };
  if (typeof CompressionStream !== "function" || typeof DecompressionStream !== "function"
    || typeof btoa !== "function" || typeof atob !== "function") return plain;
  const bytes = new TextEncoder().encode(serializedJson);
  if (bytes.byteLength < minimumCompressionBytes) return plain;
  let compression: CompressionStream;
  try {
    compression = new CompressionStream("gzip");
    // Both ends share WebView2. A partial Streams implementation stays plain.
    new DecompressionStream("gzip");
  } catch {
    return plain;
  }
  const reader = byteStream(bytes, 64 * 1024).pipeThrough(compression).getReader();
  const chunks: Uint8Array[] = [];
  let compressedBytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value);
      compressedBytes += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  const base64Characters = 4 * Math.ceil(compressedBytes / 3);
  if (base64Characters > serializedJson.length * 0.9) return plain;
  return { data: encodeBase64(chunks), encoding: "gzip-base64" };
}

/** Decode under the existing UTF-16 character budget before assembling a JSON string. */
export async function decodeNativeWindowPayload(
  data: string,
  encoding?: NativeWindowPayloadEncoding,
  maxCharacters = nativeWindowPayloadMaxCharacters,
): Promise<string> {
  if (!Number.isSafeInteger(maxCharacters) || maxCharacters < 0 || maxCharacters > nativeWindowPayloadMaxCharacters) {
    throw new Error("窗口快照的解码上限无效。");
  }
  if (data.length > nativeWindowPayloadMaxCharacters) throw new Error("窗口快照超过大小上限。");
  if (encoding === undefined) {
    if (data.length > maxCharacters) throw new Error("窗口快照超过大小上限。");
    return data;
  }
  if (encoding !== "gzip-base64") throw new Error("窗口快照编码不受支持。");
  if (typeof DecompressionStream !== "function" || typeof atob !== "function") {
    throw new Error("当前窗口不支持快照解压。");
  }
  // A single large compressed input can expand before the reader can enforce
  // its output budget. Feed bounded inputs only when the transform requests one.
  const decompression = new DecompressionStream("gzip");
  const piping = byteStream(decodeBase64(data), 4 * 1024, true).pipeTo(decompression.writable);
  void piping.catch(() => undefined);
  const reader = decompression.readable.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const chunks: string[] = [];
  let characters = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const text = decoder.decode(value, { stream: true });
      characters += text.length;
      if (characters > maxCharacters) throw new Error("窗口快照解压后超过大小上限。");
      chunks.push(text);
    }
    const tail = decoder.decode();
    if (characters + tail.length > maxCharacters) throw new Error("窗口快照解压后超过大小上限。");
    await piping;
    chunks.push(tail);
    return chunks.join("");
  } catch (error) {
    // Cancel while streaming, including oversized output, invalid UTF-8 and a
    // corrupt gzip trailer. No partial text reaches the view parser.
    await reader.cancel(error).catch(() => undefined);
    await piping.catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
}
