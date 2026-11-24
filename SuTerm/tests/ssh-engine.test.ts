import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { decodeBase64ToBytes, decodeSshEventData } from "../src/ssh.ts";

const project = new URL("../", import.meta.url);
const runtime = new URL("vendor/openssh-byte-input/", project);
const manifest = JSON.parse(readFileSync(new URL("manifest.json", runtime), "utf8"));

function sha256(content: Uint8Array): string {
  return createHash("sha256").update(content).digest("hex");
}

test("the embedded OpenSSH runtime and licenses match their pinned manifest", () => {
  assert.equal(manifest.schemaVersion, 1);
  assert.deepEqual(manifest.files.map((file: { name: string }) => file.name).sort(), [
    "LICENSE.txt", "LibreSSL-LICENSE.txt", "NOTICE.txt", "libcrypto.dll",
    "ssh-pkcs11-helper.exe", "ssh-sk-helper.exe", "ssh.exe", "zlib-LICENSE.txt",
  ].sort());
  for (const file of manifest.files) {
    const content = readFileSync(new URL(file.name, runtime));
    assert.equal(content.byteLength, file.bytes, file.name);
    assert.equal(sha256(content), file.sha256, file.name);
  }
});

test("the OpenSSH source patch matches the transport protocol and recorded checksum", () => {
  assert.equal(manifest.protocol.version, 1);
  assert.equal(manifest.protocol.environment, "SUTERM_BYTE_INPUT=1");
  assert.equal(manifest.protocol.prefix, "U+E100");
  assert.equal(manifest.protocol.byteBase, "U+E000");
  assert.equal(manifest.upstream.commit.length, 40);
  const patch = readFileSync(new URL(manifest.build.patch, project));
  assert.equal(sha256(patch), manifest.build.patchSha256);
});

test("decodeSshEventData decodes compact Base64 payloads across byte and padding boundaries with legacy fallback", () => {
  assert.deepEqual(decodeBase64ToBytes(""), new Uint8Array(0));

  const allBytes = Uint8Array.from({ length: 256 }, (_, index) => index);
  assert.deepEqual(
    decodeSshEventData({ dataBase64: Buffer.from(allBytes).toString("base64") }),
    allBytes,
  );

  for (const length of [0, 1, 2, 3, 4, 5, 63, 64, 65, 4095, 4096, 4097, 65535, 65536]) {
    const expected = Uint8Array.from({ length }, (_, index) => (index * 73 + 19) & 0xff);
    const encoded = Buffer.from(expected).toString("base64");
    assert.deepEqual(decodeSshEventData({ dataBase64: encoded }), expected, `length ${length}`);
  }

  assert.deepEqual(
    decodeSshEventData({ data: [27, 91, 51, 49, 109] }),
    Uint8Array.from([27, 91, 51, 49, 109]),
  );
  const direct = Uint8Array.from([10, 20, 30]);
  assert.equal(decodeSshEventData({ data: direct }), direct);
  assert.deepEqual(decodeSshEventData({}), new Uint8Array(0));

  assert.throws(() => decodeBase64ToBytes("abc"), /长度无效/u);
  assert.throws(() => decodeBase64ToBytes("ab$="), /无效/u);
  assert.throws(() => decodeBase64ToBytes("AB=C"), /无效/u);
  assert.throws(() => decodeBase64ToBytes("=ABC"), /无效/u);
  assert.throws(() => decodeBase64ToBytes("A=BC"), /无效/u);
});
