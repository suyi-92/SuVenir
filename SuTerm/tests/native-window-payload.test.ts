import assert from "node:assert/strict";
import test from "node:test";
import { randomBytes } from "node:crypto";
import { gzipSync } from "node:zlib";
import { decodeNativeWindowPayload, encodeNativeWindowPayload, nativeWindowPayloadMaxCharacters } from "../src/native-window-payload.ts";

const gzipBase64 = (bytes: string | Uint8Array) => gzipSync(bytes).toString("base64");

test("small snapshots stay plain and preserve exact UTF-16 contents", async () => {
  const json = JSON.stringify({ text: "中文 🧑‍💻\n\ud800", path: "C:\\长路径\\文件.json" });
  assert.deepEqual(await encodeNativeWindowPayload(json), { data: json });
  assert.equal(await decodeNativeWindowPayload(json), json);
  assert.equal(await decodeNativeWindowPayload("", undefined, 0), "");
  await assert.rejects(decodeNativeWindowPayload("😀", undefined, 1), /上限/u);
  assert.equal(await decodeNativeWindowPayload("😀", undefined, 2), "😀");
});

test("missing compression or decompression support keeps large snapshots plain", async () => {
  const json = JSON.stringify({ text: "x".repeat(1024 * 1024) });
  for (const name of ["CompressionStream", "DecompressionStream"] as const) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name)!;
    try {
      Object.defineProperty(globalThis, name, { configurable: true, value: undefined });
      assert.deepEqual(await encodeNativeWindowPayload(json), { data: json });
    } finally {
      Object.defineProperty(globalThis, name, original);
    }
  }
});

test("unsupported gzip construction falls back to the original plain payload", async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "CompressionStream")!;
  const json = JSON.stringify({ text: "x".repeat(1024 * 1024) });
  try {
    Object.defineProperty(globalThis, "CompressionStream", { configurable: true, value: class {
      constructor() { throw new TypeError("Unsupported gzip format"); }
    } });
    assert.deepEqual(await encodeNativeWindowPayload(json), { data: json });
  } finally {
    Object.defineProperty(globalThis, "CompressionStream", original);
  }
});

test("large Unicode JSON roundtrips including escaped isolated surrogates", async () => {
  const json = JSON.stringify({ text: "中文 😀 \ud800 \udfff \\\n".repeat(100_000) });
  const payload = await encodeNativeWindowPayload(json);
  assert.equal(payload.encoding, "gzip-base64");
  assert.equal(await decodeNativeWindowPayload(payload.data, payload.encoding), json);
  assert.deepEqual(JSON.parse(await decodeNativeWindowPayload(payload.data, payload.encoding)), JSON.parse(json));
});

test("the compression threshold counts UTF-8 bytes for a large Unicode snapshot", async () => {
  const json = JSON.stringify({ text: "界".repeat(400_000) });
  assert.ok(json.length < 1024 * 1024);
  const payload = await encodeNativeWindowPayload(json);
  assert.equal(payload.encoding, "gzip-base64");
  assert.equal(await decodeNativeWindowPayload(payload.data, payload.encoding), json);
});

test("a 20k long-name listing saves most of its final base64 wire size", async () => {
  const json = JSON.stringify({ entries: Array.from({ length: 20_000 }, (_, index) => ({
    name: `${String(index).padStart(5, "0")}-${"x".repeat(230)}.dat`,
    type: "file", size: 242, permissions: "rw-r--r--", modified: 1794816000,
    buttons: { select: "选择文件", rename: "重命名远端条目", delete: "删除所选条目" },
  })) });
  const payload = await encodeNativeWindowPayload(json);
  assert.equal(payload.encoding, "gzip-base64");
  assert.ok(payload.data.length < json.length * 0.1);
  assert.equal(await decodeNativeWindowPayload(payload.data, payload.encoding), json);
});

test("incompressible large JSON stays plain after counting final base64 overhead", async () => {
  const json = JSON.stringify({ entropy: randomBytes(900_000).toString("base64") });
  assert.deepEqual(await encodeNativeWindowPayload(json), { data: json });
});

test("unknown encodings and invalid character budgets are rejected", async () => {
  await assert.rejects(decodeNativeWindowPayload("{}", "gzip" as any), /编码不受支持/u);
  for (const limit of [-1, 1.5, NaN, Infinity, nativeWindowPayloadMaxCharacters + 1]) {
    await assert.rejects(decodeNativeWindowPayload("{}", undefined, limit), /上限无效/u);
  }
});

test("base64 decoding rejects illegal characters, misplaced padding and nonzero pad bits", async () => {
  const valid = gzipBase64("hello");
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const padding = valid.endsWith("==") ? 2 : 1;
  const last = valid.length - padding - 1;
  const noncanonical = valid.slice(0, last) + alphabet[alphabet.indexOf(valid[last]) | 1] + valid.slice(last + 1);
  for (const invalid of ["", "AA", "====", "A===", "AA=A", "AA-_", `${valid}\n`, noncanonical]) {
    await assert.rejects(decodeNativeWindowPayload(invalid, "gzip-base64"), /base64/u);
  }
});

test("corrupt gzip bodies, trailers, truncation and trailing junk fail closed", async () => {
  const valid = gzipSync("safe snapshot");
  const corrupt = Buffer.from(valid);
  corrupt[corrupt.length - 5] ^= 0xff;
  for (const invalid of [Buffer.from("not gzip"), valid.subarray(0, valid.length - 1), corrupt,
    Buffer.concat([valid, Buffer.from([0])])]) {
    await assert.rejects(decodeNativeWindowPayload(invalid.toString("base64"), "gzip-base64"));
  }
});

test("gzip output must be valid UTF-8 and complete all multibyte sequences", async () => {
  for (const invalid of [new Uint8Array([0x80]), new Uint8Array([0xe4, 0xb8]), new Uint8Array([0xed, 0xa0, 0x80])]) {
    await assert.rejects(decodeNativeWindowPayload(gzipBase64(invalid), "gzip-base64"));
  }
});

test("small decode budgets count UTF-16 code units in compressed Unicode output", async () => {
  const data = gzipBase64("界😀");
  assert.equal(await decodeNativeWindowPayload(data, "gzip-base64", 3), "界😀");
  await assert.rejects(decodeNativeWindowPayload(data, "gzip-base64", 2), /上限/u);
});

async function assertEarlyCancellation(compressed: Buffer) {
  const Original = ReadableStream;
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "ReadableStream")!;
  const data = compressed.toString("base64");
  let cancelled = 0;
  let enqueuedBytes = 0;
  const inputChunks: number[] = [];
  class ObservedInputStream extends Original<Uint8Array> {
    constructor(source: UnderlyingDefaultSource<Uint8Array>, strategy?: QueuingStrategy<Uint8Array>) {
      const observe = (controller: ReadableStreamDefaultController<Uint8Array>): ReadableStreamDefaultController<Uint8Array> => ({
        get desiredSize() { return controller.desiredSize; },
        enqueue(chunk) {
          if (chunk) { enqueuedBytes += chunk.byteLength; inputChunks.push(chunk.byteLength); }
          controller.enqueue(chunk);
        },
        close: () => controller.close(),
        error: reason => controller.error(reason),
      });
      super({
        start: controller => source.start?.(observe(controller)),
        pull: controller => source.pull?.(observe(controller)),
        cancel(reason) { cancelled++; return source.cancel?.(reason); },
      }, strategy);
    }
  }
  try {
    Object.defineProperty(globalThis, "ReadableStream", { configurable: true, value: ObservedInputStream });
    await assert.rejects(decodeNativeWindowPayload(data, "gzip-base64", 64), /上限/u);
    assert.equal(cancelled, 1, `cancelled=${cancelled}, input=${enqueuedBytes}/${compressed.byteLength}, chunks=${inputChunks.length}`);
    assert.ok(inputChunks.length > 0);
    assert.ok(inputChunks.every(bytes => bytes <= 4 * 1024));
    assert.ok(enqueuedBytes < compressed.byteLength,
      `cancel must leave compressed input unconsumed (${enqueuedBytes}/${compressed.byteLength})`);
    return { enqueuedBytes, compressedBytes: compressed.byteLength, inputChunks: inputChunks.length, cancelled };
  } finally {
    Object.defineProperty(globalThis, "ReadableStream", descriptor);
  }
}

test("a high-ratio gzip cancels upstream before all compressed slices are enqueued", async context => {
  // One large input, and even synchronous small pulls, allowed native buffering
  // to consume this entire stream before the reader enforced its tiny budget.
  const observed = await assertEarlyCancellation(gzipSync("x".repeat(16 * 1024 * 1024)));
  context.diagnostic(JSON.stringify(observed));
});

test("an expanding JSON gzip with a large tail cancels before the encoded input is exhausted", async context => {
  // The budget is exceeded in the compressible prefix. The tail also makes the
  // encoded input substantially larger than native stream input buffers.
  const observed = await assertEarlyCancellation(gzipSync(JSON.stringify({
    expanded: "x".repeat(4 * 1024 * 1024), tail: randomBytes(128 * 1024).toString("base64"),
  })));
  context.diagnostic(JSON.stringify(observed));
});

test("gzip input yields use real message tasks even when background timers cannot run", async () => {
  const timeoutDescriptor = Object.getOwnPropertyDescriptor(globalThis, "setTimeout")!;
  const channelDescriptor = Object.getOwnPropertyDescriptor(globalThis, "MessageChannel")!;
  const OriginalMessageChannel = globalThis.MessageChannel;
  const json = JSON.stringify({ bytes: randomBytes(48 * 1024).toString("base64") });
  const compressed = gzipSync(json);
  assert.ok(compressed.byteLength > 4 * 1024);
  let timerCalls = 0, postedTasks = 0, deliveredTasks = 0, closedPorts = 0;
  class ObservedMessageChannel extends OriginalMessageChannel {
    constructor() {
      super();
      const post = this.port2.postMessage.bind(this.port2);
      this.port2.postMessage = ((message: unknown) => { postedTasks++; post(message); }) as typeof this.port2.postMessage;
      this.port1.addEventListener("message", () => { deliveredTasks++; });
      for (const port of [this.port1, this.port2]) {
        const close = port.close.bind(port);
        port.close = () => { closedPorts++; close(); };
      }
    }
  }
  try {
    Object.defineProperty(globalThis, "setTimeout", { configurable: true, value: () => { timerCalls++; throw new Error("Synthetic background timer clamp"); } });
    Object.defineProperty(globalThis, "MessageChannel", { configurable: true, value: ObservedMessageChannel });
    assert.equal(await decodeNativeWindowPayload(compressed.toString("base64"), "gzip-base64"), json);
    assert.equal(timerCalls, 0);
    assert.ok(deliveredTasks > 0, "a resolved Promise or microtask alone does not provide a host task boundary");
    assert.equal(postedTasks, deliveredTasks);
    assert.equal(closedPorts, deliveredTasks * 2);
  } finally {
    Object.defineProperty(globalThis, "setTimeout", timeoutDescriptor);
    Object.defineProperty(globalThis, "MessageChannel", channelDescriptor);
  }
});
