import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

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
