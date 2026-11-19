import assert from "node:assert/strict";
import test from "node:test";
import { commitHost, parseHostStorage, readHostStorage, repairHostStorage, type HostStorageAccess } from "../src/host-storage.ts";
import { hostStorageKey, type Host } from "../src/hosts.ts";

function memoryStorage(initial: string | null) {
  let raw = initial;
  let writes = 0;
  let failRead = false;
  let failWrite = false;
  let failBackup = false;
  const backups = new Map<string, string>();
  const storage = {
    getItem(key: string) {
      assert.ok(key === hostStorageKey || key.startsWith(`${hostStorageKey}.recovery.`));
      if (failRead) throw new Error("blocked read");
      return key === hostStorageKey ? raw : backups.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      if (key !== hostStorageKey) {
        assert.ok(key.startsWith(`${hostStorageKey}.recovery.`));
        if (failBackup) throw new Error("backup quota exceeded");
        assert.equal(backups.has(key), false, "an existing backup must never be overwritten");
        backups.set(key, value);
        writes++;
        return;
      }
      if (failWrite) throw new Error("quota exceeded");
      writes++;
      raw = value;
    },
  };
  let tail = Promise.resolve();
  const access: HostStorageAccess = {
    getStorage: () => storage,
    withLock: <T>(action: () => T | Promise<T>) => {
      const result = tail.then(action);
      tail = result.then(() => undefined, () => undefined);
      return result;
    },
  };
  return {
    access,
    get raw() { return raw; },
    set raw(value: string | null) { raw = value; },
    get writes() { return writes; },
    get backups() { return new Map(backups); },
    set failRead(value: boolean) { failRead = value; },
    set failWrite(value: boolean) { failWrite = value; },
    set failBackup(value: boolean) { failBackup = value; },
  };
}

const first: Host = { id: "custom-a", name: "Custom A", address: "192.0.2.77", port: 22, user: "alice", group: "tests", note: "original" };
const second: Host = { ...first, id: "custom-b", name: "Custom B", address: "192.0.2.78" };

test("first use returns an empty host list without creating a storage entry", () => {
  const store = memoryStorage(null);
  const snapshot = readHostStorage(store.access);
  assert.equal(snapshot.status, "missing");
  assert.deepEqual(snapshot.hosts, []);
  assert.equal(store.raw, null);
  assert.equal(store.writes, 0);
});

test("valid v1 arrays, including an intentionally empty array, remain readable", () => {
  for (const records of [[first], []]) {
    const raw = JSON.stringify(records, null, 2);
    const store = memoryStorage(raw);
    assert.deepEqual(readHostStorage(store.access), { status: "ready", hosts: records, raw, message: "" });
    assert.equal(store.writes, 0);
  }
});

test("damaged records, malformed JSON and invalid identity retain exact original bytes", async () => {
  const invalid = [
    "{bad-json",
    "null",
    "{\"hosts\":[]}",
    "",
    JSON.stringify([first, { ...second, port: "22" }]),
    JSON.stringify([{ ...first, id: "   " }]),
    JSON.stringify([first, first]),
  ];
  for (const raw of invalid) {
    const store = memoryStorage(raw);
    const snapshot = readHostStorage(store.access);
    assert.equal(snapshot.status, "invalid");
    assert.deepEqual(snapshot.hosts, []);
    assert.equal(snapshot.raw, raw);
    const result = await commitHost({ host: second, base: null, sourceRaw: raw }, store.access);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.reason, "invalid");
    assert.equal(store.raw, raw);
    assert.equal(store.writes, 0);
  }
});

test("storage getter and read failures are distinct from first use and never write", async () => {
  const store = memoryStorage(JSON.stringify([first]));
  store.failRead = true;
  assert.equal(readHostStorage(store.access).status, "unavailable");
  const result = await commitHost({ host: second, base: null, sourceRaw: null }, store.access);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, "unavailable");
  const denied: HostStorageAccess = { getStorage() { throw new Error("SecurityError"); } };
  assert.equal(readHostStorage(denied).status, "unavailable");
  assert.equal(store.writes, 0);
});

test("saving a new profile from first use persists only the saved profile", async () => {
  const store = memoryStorage(null);
  const result = await commitHost({ host: first, base: null, sourceRaw: null }, store.access);
  assert.equal(result.ok, true);
  assert.deepEqual(JSON.parse(store.raw!), [first]);
  assert.equal(store.writes, 1);
});

test("an edit merges with the latest records rather than overwriting another tab's addition", async () => {
  const sourceRaw = JSON.stringify([first]);
  const store = memoryStorage(sourceRaw);
  const addition = await commitHost({ host: second, base: null, sourceRaw }, store.access);
  assert.equal(addition.ok, true);
  const edited = { ...first, note: "edited in the older tab" };
  const result = await commitHost({ host: edited, base: first, sourceRaw }, store.access);
  assert.equal(result.ok, true);
  assert.deepEqual(JSON.parse(store.raw!), [edited, second]);
});

test("concurrent additions and edits to different records all survive", async () => {
  const sourceRaw = JSON.stringify([first, second]);
  const store = memoryStorage(sourceRaw);
  const updatedFirst = { ...first, port: 2202 };
  const updatedSecond = { ...second, user: "bob" };
  const third = { ...first, id: "custom-c" };
  const fourth = { ...first, id: "custom-d" };
  const results = await Promise.all([
    commitHost({ host: updatedFirst, base: first, sourceRaw }, store.access),
    commitHost({ host: updatedSecond, base: second, sourceRaw }, store.access),
    commitHost({ host: third, base: null, sourceRaw }, store.access),
    commitHost({ host: fourth, base: null, sourceRaw }, store.access),
  ]);
  assert.equal(results.every(result => result.ok), true);
  assert.deepEqual(JSON.parse(store.raw!), [updatedFirst, updatedSecond, third, fourth]);
});

test("concurrent edits to the same record reject the stale writer and expose current data", async () => {
  const sourceRaw = JSON.stringify([first]);
  const store = memoryStorage(sourceRaw);
  const winner = { ...first, note: "first writer" };
  const [left, right] = await Promise.all([
    commitHost({ host: winner, base: first, sourceRaw }, store.access),
    commitHost({ host: { ...first, note: "stale writer" }, base: first, sourceRaw }, store.access),
  ]);
  assert.equal(left.ok, true);
  assert.equal(right.ok, false);
  if (!right.ok) assert.equal(right.reason, "conflict");
  assert.deepEqual(right.snapshot.hosts, [winner]);
  assert.deepEqual(JSON.parse(store.raw!), [winner]);
  assert.equal(store.writes, 1);
});

test("authentication, key, local proxy and tag changes reject a stale editor", async () => {
  const dedicated: Host = { ...first, auth: "dedicated", keyPath: "C:\\Keys\\original" };
  for (const [base, winner] of [
    [first, { ...first, auth: "common" }],
    [dedicated, { ...dedicated, keyPath: "C:\\Keys\\replacement" }],
    [first, { ...first, useLocalProxy: true }],
    [first, { ...first, tags: ["生产"] }],
  ] as Array<[Host, Host]>) {
    const sourceRaw = JSON.stringify([base]);
    const store = memoryStorage(sourceRaw);
    const saved = await commitHost({ host: winner, base, sourceRaw }, store.access);
    assert.equal(saved.ok, true);
    const stale = await commitHost({ host: { ...base, note: "stale" }, base, sourceRaw }, store.access);
    assert.equal(stale.ok, false);
    if (!stale.ok) assert.equal(stale.reason, "conflict");
    assert.deepEqual(JSON.parse(store.raw!), [winner]);
  }
});

test("an explicit default mode remains compatible with an older editor snapshot", async () => {
  const sourceRaw = JSON.stringify([first]);
  const store = memoryStorage(JSON.stringify([{ ...first, auth: "default", keyPath: "" }]));
  const result = await commitHost({ host: { ...first, note: "compatible edit" }, base: first, sourceRaw }, store.access);
  assert.equal(result.ok, true);
  assert.equal(result.snapshot.hosts[0].note, "compatible edit");
});

test("a changed SSH config alias rejects a stale editor", async () => {
  const base: Host = { ...first, sshAlias: "mesh-a" };
  const raw = JSON.stringify([base]);
  const store = memoryStorage(raw);
  const winner = { ...base, sshAlias: "mesh-b" };
  assert.equal((await commitHost({ host: winner, base, sourceRaw: raw }, store.access)).ok, true);
  const stale = await commitHost({ host: { ...base, note: "old editor" }, base, sourceRaw: raw }, store.access);
  assert.equal(stale.ok, false);
  if (!stale.ok) assert.equal(stale.reason, "conflict");
  assert.deepEqual(JSON.parse(store.raw!), [winner]);
});

test("deleted records cannot be resurrected by a stale editor", async () => {
  const sourceRaw = JSON.stringify([first]);
  const store = memoryStorage("[]");
  const result = await commitHost({ host: { ...first, note: "stale" }, base: first, sourceRaw }, store.access);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, "conflict");
  assert.equal(store.raw, "[]");
  assert.equal(store.writes, 0);
});

test("clearing the storage key is a conflict for an existing record", async () => {
  const store = memoryStorage(null);
  const sourceRaw = JSON.stringify([first]);
  const base = first;
  const result = await commitHost({ host: { ...base, port: 2202 }, base, sourceRaw }, store.access);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, "conflict");
  assert.equal(store.raw, null);
  assert.equal(store.writes, 0);
});

test("duplicate new IDs and changed identity are rejected without changing stored data", async () => {
  const sourceRaw = JSON.stringify([first]);
  const store = memoryStorage(sourceRaw);
  const duplicate = await commitHost({ host: { ...first, note: "replacement" }, base: null, sourceRaw }, store.access);
  assert.equal(duplicate.ok, false);
  if (!duplicate.ok) assert.equal(duplicate.reason, "conflict");
  const changedId = await commitHost({ host: second, base: first, sourceRaw }, store.access);
  assert.equal(changedId.ok, false);
  if (!changedId.ok) assert.equal(changedId.reason, "invalid");
  assert.equal(store.raw, sourceRaw);
  assert.equal(store.writes, 0);
});

test("write failure keeps the original archive and a retry persists the retained mutation", async () => {
  const sourceRaw = JSON.stringify([first]);
  const store = memoryStorage(sourceRaw);
  const mutation = { host: { ...first, note: "pending change" }, base: first, sourceRaw };
  store.failWrite = true;
  const failed = await commitHost(mutation, store.access);
  assert.equal(failed.ok, false);
  if (!failed.ok) assert.equal(failed.reason, "write");
  assert.equal(store.raw, sourceRaw);
  assert.equal(store.writes, 0);
  store.failWrite = false;
  const retried = await commitHost(mutation, store.access);
  assert.equal(retried.ok, true);
  assert.deepEqual(JSON.parse(store.raw!), [mutation.host]);
});

test("denied saving lock does not silently fall back to an unsafe write", async () => {
  const sourceRaw = JSON.stringify([first]);
  const store = memoryStorage(sourceRaw);
  const result = await commitHost({ host: second, base: null, sourceRaw }, {
    ...store.access,
    async withLock() { throw new Error("lock denied"); },
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, "lock-unavailable");
  assert.equal(store.raw, sourceRaw);
  assert.equal(store.writes, 0);
});

test("the import parser accepts only the existing host-array format", () => {
  assert.equal(parseHostStorage(JSON.stringify([first])).status, "ready");
  assert.equal(parseHostStorage("[]").status, "ready");
  assert.equal(parseHostStorage("null").status, "invalid");
  assert.equal(parseHostStorage(JSON.stringify([first, first])).status, "invalid");
  assert.equal(parseHostStorage(null).status, "missing");
});

test("invalid recovery imports cannot create a backup or replace the archive", async () => {
  const sourceRaw = "{original-broken-archive";
  const store = memoryStorage(sourceRaw);
  for (const raw of ["{still-broken", "null", JSON.stringify([{ ...first, port: 0 }]), JSON.stringify([first, first])]) {
    const result = await repairHostStorage({ raw, sourceRaw }, store.access);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.reason, "invalid");
    assert.equal(store.raw, sourceRaw);
    assert.equal(store.writes, 0);
  }
});

test("recovery saves an exact original backup before installing the validated file", async () => {
  const sourceRaw = " {\n original broken \n";
  const raw = JSON.stringify([first, second], null, 2);
  const store = memoryStorage(sourceRaw);
  const result = await repairHostStorage({ raw, sourceRaw }, store.access);
  assert.equal(result.ok, true);
  assert.ok(result.backupKey?.startsWith(`${hostStorageKey}.recovery.`));
  assert.equal(store.backups.get(result.backupKey!), sourceRaw);
  assert.equal(store.backups.size, 1);
  assert.equal(store.raw, raw);
  assert.deepEqual(result.snapshot.hosts, [first, second]);
  assert.equal(store.writes, 2);
});

test("recovery refuses a changed, removed or already repaired source archive", async () => {
  const sourceRaw = "{original-broken";
  for (const current of ["{different-broken", null, JSON.stringify([second])]) {
    const store = memoryStorage(current);
    const result = await repairHostStorage({ raw: JSON.stringify([first]), sourceRaw }, store.access);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.reason, "conflict");
    assert.equal(store.raw, current);
    assert.equal(store.writes, 0);
  }
});

test("a failed recovery backup leaves the original key untouched", async () => {
  const sourceRaw = "{original-broken";
  const store = memoryStorage(sourceRaw);
  store.failBackup = true;
  const result = await repairHostStorage({ raw: JSON.stringify([first]), sourceRaw }, store.access);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, "write");
  assert.equal(store.raw, sourceRaw);
  assert.equal(store.backups.size, 0);
  assert.equal(store.writes, 0);
});

test("replacement failure preserves original and backup, and retry creates a separate backup", async () => {
  const sourceRaw = "{original-broken";
  const raw = JSON.stringify([first]);
  const store = memoryStorage(sourceRaw);
  store.failWrite = true;
  const failed = await repairHostStorage({ raw, sourceRaw }, store.access);
  assert.equal(failed.ok, false);
  if (!failed.ok) assert.equal(failed.reason, "write");
  assert.equal(store.raw, sourceRaw);
  assert.equal(store.backups.get(failed.backupKey!), sourceRaw);
  assert.equal(store.writes, 1);
  store.failWrite = false;
  const retried = await repairHostStorage({ raw, sourceRaw }, store.access);
  assert.equal(retried.ok, true);
  assert.notEqual(retried.backupKey, failed.backupKey);
  assert.equal(store.backups.get(failed.backupKey!), sourceRaw);
  assert.equal(store.backups.get(retried.backupKey!), sourceRaw);
  assert.equal(store.backups.size, 2);
  assert.equal(store.raw, raw);
});

test("concurrent recovery attempts cannot replace the first successful repair", async () => {
  const sourceRaw = "{original-broken";
  const store = memoryStorage(sourceRaw);
  const [winner, loser] = await Promise.all([
    repairHostStorage({ raw: JSON.stringify([first]), sourceRaw }, store.access),
    repairHostStorage({ raw: JSON.stringify([second]), sourceRaw }, store.access),
  ]);
  assert.equal(winner.ok, true);
  assert.equal(loser.ok, false);
  if (!loser.ok) assert.equal(loser.reason, "conflict");
  assert.deepEqual(JSON.parse(store.raw!), [first]);
  assert.equal(store.backups.size, 1);
});
