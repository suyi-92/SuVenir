import assert from "node:assert/strict";
import test from "node:test";
import { backupFileLimit, decryptHostBackup, encryptHostBackup, mergeHostBackup, previewHostBackup, restoreHostBackup } from "../src/config-backup.ts";
import { commitHost, type HostStorageAccess } from "../src/host-storage.ts";
import { hostStorageKey, type Host } from "../src/hosts.ts";

const passphrase = "本机-daily-correct-backup";
const first: Host = {
  id: "original-a", name: "测试主机甲", address: "192.0.2.32", port: 22, user: "bob", group: "测试/主机",
  note: "家中设备\n第二行", tags: ["🪟", "测试"], auth: "dedicated", keyPath: "C:\\keys\\server.key", useLocalProxy: true,
};
const second: Host = { ...first, id: "original-b", name: "测试主机乙", address: "192.0.2.33" };

function store(initial: string | null) {
  let raw = initial;
  let writes = 0;
  let rejectWrite = false;
  let tail = Promise.resolve();
  const access: HostStorageAccess = {
    getStorage: () => ({
      getItem(key) { assert.equal(key, hostStorageKey); return raw; },
      setItem(key, value) {
        assert.equal(key, hostStorageKey);
        if (rejectWrite) throw new Error("quota");
        raw = value;
        writes++;
      },
    }),
    withLock<T>(action: () => T | Promise<T>) {
      const result = tail.then(action);
      tail = result.then(() => undefined, () => undefined);
      return result;
    },
  };
  return { access, get raw() { return raw; }, get writes() { return writes; }, denyWrites() { rejectWrite = true; } };
}

test("the encrypted file round-trips Unicode host settings and projects only portable fields", async () => {
  const privateRuntime = { ...first, targetRevision: "ephemeral", unknownPasswordField: "volatile" };
  const { useLocalProxy: _legacy, ...directFields } = second;
  const direct: Host = { ...directFields, sshRoute: "direct" };
  const retired = { ...second, id: "retired", removed: true, configLinked: true };
  const encrypted = await encryptHostBackup([privateRuntime, direct, retired], passphrase);
  for (const value of [passphrase, first.name, first.address, "server.key", "volatile", "ephemeral"]) {
    assert.equal(encrypted.includes(value), false);
  }
  assert.deepEqual(await decryptHostBackup(encrypted, passphrase), [first, direct]);
  const repeated = JSON.parse(await encryptHostBackup([first], passphrase));
  const envelope = JSON.parse(encrypted);
  assert.deepEqual(Object.keys(envelope).sort(), ["ciphertext", "format", "iv", "salt", "version"]);
  assert.notEqual(envelope.salt, repeated.salt);
  assert.notEqual(envelope.iv, repeated.iv);
  assert.notEqual(envelope.ciphertext, repeated.ciphertext);
});

test("wrong passphrases, tampering, future formats and oversized files fail closed", async () => {
  const encrypted = await encryptHostBackup([first], passphrase);
  const envelope = JSON.parse(encrypted);
  await assert.rejects(() => decryptHostBackup(encrypted, "different-long-passphrase"), /无法解密/u);
  envelope.ciphertext = (envelope.ciphertext.startsWith("A") ? "B" : "A") + envelope.ciphertext.slice(1);
  await assert.rejects(() => decryptHostBackup(JSON.stringify(envelope), passphrase), /无法解密/u);
  await assert.rejects(() => decryptHostBackup(JSON.stringify({ ...envelope, version: 2 }), passphrase), /版本/u);
  await assert.rejects(() => decryptHostBackup(JSON.stringify({ ...envelope, iv: "AAAA" }), passphrase), /长度/u);
  await assert.rejects(() => decryptHostBackup(" ".repeat(backupFileLimit + 1), passphrase), /3 MiB/u);
  await assert.rejects(() => encryptHostBackup([{ ...first, port: 0 }], passphrase), /资料无效/u);
  await assert.rejects(() => encryptHostBackup([first, first], passphrase), /ID 重复/u);
  await assert.rejects(() => encryptHostBackup([first], "short"), /12 个字符/u);
});

test("preview skips reserved IDs and alias or connection conflicts, and restore uses fresh IDs", async () => {
  const activeAlias: Host = { ...first, id: "ssh-config:alpha", auth: "default", keyPath: undefined, sshAlias: "ALPHA" };
  const reserved: Host = { ...first, removed: true, configLinked: true };
  const duplicateAlias = { ...activeAlias, id: "source-alias", sshAlias: "alpha" };
  const local = store(JSON.stringify([reserved, activeAlias]));
  const preview = previewHostBackup([first, second, duplicateAlias], local.access);
  assert.deepEqual(preview.additions, [second]);
  assert.deepEqual(preview.conflicts.map(item => item.reason), ["id", "target"]);
  assert.equal(local.writes, 0);

  const saved = await restoreHostBackup(preview, local.access);
  assert.equal(saved.ok, true);
  assert.equal(local.writes, 1);
  const stored = saved.snapshot.hosts.at(-1)!;
  assert.notEqual(stored.id, second.id);
  assert.deepEqual({ ...stored, id: second.id }, second);
  assert.equal(previewHostBackup([second], local.access).conflicts[0]?.reason, "target");
});

test("stale, inaccessible and failed writes preserve the existing dataset; a successful restore appends all hosts once", async () => {
  const local = store(null);
  const preview = previewHostBackup([first, second], local.access);
  assert.equal(local.raw, null);
  const concurrentlySaved = { ...first, id: "same-window", address: "192.0.2.50" };
  await commitHost({ host: concurrentlySaved, sourceRaw: null, base: null }, local.access);
  const stale = await restoreHostBackup(preview, local.access);
  assert.equal(stale.ok, false);
  if (!stale.ok) assert.equal(stale.reason, "conflict");
  assert.equal(local.writes, 1);
  const retry = previewHostBackup([first, second], local.access);
  const result = await restoreHostBackup(retry, local.access);
  assert.equal(result.ok, true);
  assert.equal(local.writes, 2);
  assert.deepEqual(result.snapshot.hosts.map(host => host.address), [concurrentlySaved.address, first.address, second.address]);

  const blocked = store(null);
  blocked.denyWrites();
  const failed = await restoreHostBackup(previewHostBackup([first, second], blocked.access), blocked.access);
  assert.equal(failed.ok, false);
  if (!failed.ok) assert.equal(failed.reason, "write");
  assert.equal(blocked.raw, null);
  assert.throws(() => previewHostBackup([first], store("{damaged").access), /格式异常/u);
});

test("cloud publish merges local additions while retaining existing versions and unrepresented remote hosts", async () => {
  const remoteFirst = { ...first, note: "original remote note" };
  const independent = { ...second, id: "cloud-only", address: "192.0.2.249" };
  const candidates = [{ ...first, note: "local conflicting note" }, second,
    { ...independent, id: "local-duplicate-id", note: "do not replace the remote copy" }];
  const plan = mergeHostBackup([remoteFirst, independent], candidates);
  assert.deepEqual(plan.hosts, [remoteFirst, independent, second]);
  assert.deepEqual(plan.additions, [second]);
  assert.deepEqual(plan.conflicts.map(item => item.reason), ["id", "target"]);
  const encrypted = await encryptHostBackup(plan.hosts, passphrase);
  assert.deepEqual(await decryptHostBackup(encrypted, passphrase), plan.hosts);
});
