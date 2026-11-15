import { strict as assert } from "node:assert";
import { test } from "node:test";
import { nativeSftpChunks } from "../src/native-sftp-transport.ts";

test("native SFTP chunks preserve an emoji exactly across an IPC boundary", () => {
  const serialized = "a".repeat(65535) + "😀" + "中文目录";
  const chunks = nativeSftpChunks(serialized);
  assert.equal(chunks[0].length, 65535);
  for (const chunk of chunks) {
    assert.equal(JSON.parse(JSON.stringify(chunk)), chunk);
    assert.ok(!/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/u.test(chunk));
  }
  assert.equal(chunks.join(""), serialized);
});

test("20,000 long directory names exceed 8MiB without truncation and keep packets bounded", () => {
  const entries = Array.from({ length: 20_000 }, (_, index) => ({ name: `${index}-目录😀${"x".repeat(480)}`, kind: "file", size: index, modified: null, permissions: null }));
  const serialized = JSON.stringify(entries);
  assert.ok(Buffer.byteLength(serialized) > 8 * 1024 * 1024);
  const chunks = nativeSftpChunks(serialized);
  chunks.forEach((data, part) => {
    const frame = { type: "data", key: "connection", revision: 1, part, total: chunks.length, data };
    assert.ok(Buffer.byteLength(JSON.stringify(frame)) < 512 * 1024);
  });
  const received = JSON.parse(chunks.join(""));
  assert.equal(received.length, 20_000);
  assert.equal(received[19_999].name, entries[19_999].name);
});
