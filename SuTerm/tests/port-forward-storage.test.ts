import { test } from "node:test";
import assert from "node:assert/strict";
import { isForwardRule, validForwardTarget } from "../src/port-forward-rules.ts";
import { forwardStorageKey, parseForwardStorage, readForwardStorage, saveForwardRules } from "../src/port-forward-storage.ts";

const rule = { id: "db", name: "数据库", hostId: "host", localPort: 15432, target: "::1", targetPort: 5432 };
function fixture(raw: string | null = null) {
  let value = raw; let writes = 0; let fail = false;
  return { access: { storage: { getItem: () => value, setItem: (_key: string, next: string) => { if (fail) throw new Error("write"); value = next; writes++; } }, withLock: async <T>(action: () => T) => action() },
    get raw() { return value; }, get writes() { return writes; }, replace(next: string) { value = next; }, fail() { fail = true; } };
}
test("TCP destination validation accepts DNS and IP while rejecting forwarding syntax", () => {
  assert.ok(isForwardRule(rule));
  for (const host of ["db.internal", "db.example.", "127.0.0.1", "2001:db8::1"]) assert.ok(validForwardTarget(host), host);
  for (const host of ["db..", "[::1]", "db:80", "/tmp/socket", "*.test", "db;command", "K.example"]) assert.equal(validForwardTarget(host), false, host);
});
test("only rules are saved; malformed and future documents preserve the original without writes", async () => {
  const store = fixture();
  assert.equal(readForwardStorage(store.access).status, "ready");
  const result = await saveForwardRules([rule], null, store.access);
  assert.ok(result.ok); assert.deepEqual(JSON.parse(store.raw!), { version: 1, rules: [rule] });
  for (const raw of ["broken", JSON.stringify({ version: 2, rules: [rule] }), JSON.stringify({ version: 1, rules: [rule, rule] })]) {
    const broken = fixture(raw);
    assert.equal(parseForwardStorage(raw).raw, raw);
    assert.equal((await saveForwardRules([rule], raw, broken.access)).ok, false);
    assert.equal(broken.writes, 0); assert.equal(broken.raw, raw);
  }
});
test("stale writers and failed writes preserve the current document and draft data", async () => {
  const store = fixture();
  const newer = JSON.stringify({ version: 1, rules: [{ ...rule, name: "其他窗口" }] }); store.replace(newer);
  const stale = await saveForwardRules([rule], null, store.access);
  assert.equal(stale.ok, false); assert.equal(store.raw, newer); assert.equal(store.writes, 0);
  store.fail();
  assert.equal((await saveForwardRules([rule], newer, store.access)).ok, false);
  assert.equal(store.raw, newer);
});
