import { test } from "node:test";
import assert from "node:assert/strict";
import { CommandHistoryStore, commandHistoryKey, parseCommandHistory, pruneCommandHistory, type CommandHistoryRecord } from "../src/command-history.ts";
import { createShellBinding, type ShellIntegrationEvent } from "../src/shell-integration.ts";
import { prepareCommand, type SavedCommand } from "../src/command-storage.ts";

const binding = createShellBinding({ hostId: "h", channelId: "channel", attempt: "attempt" });
const event = (kind: ShellIntegrationEvent["kind"], sequence: number, text: string): ShellIntegrationEvent => ({ binding, kind, sequence, text, time: 1_000 + sequence, ...(kind === "finished" ? { exitCode: Number(text) } : {}) });
function fixture() {
  const values = new Map<string, string>(); let failed = false;
  const access = { storage: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { if (failed) throw new Error("quota"); values.set(key, value); } }, withLock: async <T>(action: () => T) => action() };
  return { values, access, fail: () => { failed = true; } };
}
test("history is runtime-only by default and records actual shell command/completion with cwd", async () => {
  const fixtureStore = fixture(); const store = new CommandHistoryStore(fixtureStore.access, () => 2_000);
  store.accept("connection", event("cwd", 1, "/work"));
  store.accept("connection", event("command", 2, "echo one | cat\necho two"));
  store.accept("connection", event("finished", 3, "7")); await store.flush();
  assert.equal(fixtureStore.values.size, 0);
  assert.equal(store.getSnapshot().records[0].command, "echo one | cat\necho two");
  assert.equal(store.getSnapshot().records[0].cwd, "/work"); assert.equal(store.getSnapshot().records[0].exitCode, 7);
  store.dispose();
});
test("secret values and shell-escaped variants are removed before persistence and restart", async () => {
  const fixtureStore = fixture(); const store = new CommandHistoryStore(fixtureStore.access, () => 2_000);
  const command: SavedCommand = { id: "secret", name: "Secret", group: "", description: "", template: "echo {{password}}", pinned: false, hostIds: [], hostGroups: [], parameters: [{ name: "password", label: "密码", kind: "secret", required: true }] };
  const prepared = prepareCommand(command, { password: "don't expose\n密码" }, "bash");
  store.registerPreparedCommand(binding, prepared);
  assert.ok(await store.setPersistent("connection", true));
  store.accept("connection", event("command", 1, prepared.text)); store.accept("connection", event("finished", 2, "0"));
  await store.flush();
  const raw = fixtureStore.values.get(commandHistoryKey)!;
  assert.ok(!raw.includes("expose")); assert.ok(!raw.includes("密码")); assert.ok(raw.includes("<secret>"));
  const reopened = new CommandHistoryStore(fixtureStore.access, () => 2_000);
  assert.equal(reopened.getSnapshot().records[0].redacted, true); assert.equal(reopened.getSnapshot().records[0].exitCode, 0);
  store.dispose(); reopened.dispose();
});
test("cross-window deletion is not resurrected by a late completion", async () => {
  const fixtureStore = fixture(); const first = new CommandHistoryStore(fixtureStore.access, () => 2_000);
  await first.setPersistent("connection", true); first.accept("connection", event("command", 1, "long-task")); await first.flush();
  const second = new CommandHistoryStore(fixtureStore.access, () => 2_000);
  assert.ok(await second.remove("connection"));
  first.accept("connection", event("finished", 2, "0")); await first.flush();
  assert.equal(parseCommandHistory(fixtureStore.values.get(commandHistoryKey)!).records.length, 0);
  first.reload(); assert.equal(first.getSnapshot().records.length, 0);
  first.dispose(); second.dispose();
});
test("unknown versions and quota failures retain the original and the runtime history", async () => {
  const fixtureStore = fixture(); const raw = '{"version":99,"records":[]}'; fixtureStore.values.set(commandHistoryKey, raw);
  const store = new CommandHistoryStore(fixtureStore.access, () => 2_000);
  assert.equal(await store.setPersistent("connection", true), false); assert.equal(fixtureStore.values.get(commandHistoryKey), raw);
  store.accept("connection", event("command", 1, "echo retained")); assert.equal(store.getSnapshot().records.length, 1); store.dispose();
  const healthy = fixture(); const active = new CommandHistoryStore(healthy.access, () => 2_000); healthy.fail();
  assert.equal(await active.setPersistent("connection", true), false); assert.ok(active.getSnapshot().message.includes("保存失败")); active.dispose();
});
test("retention applies age, per-connection count and a global byte budget", () => {
  const now = 31 * 86_400_000;
  const record: CommandHistoryRecord = { id: "r", connectionId: "c", ...binding, sequence: 1, command: "x".repeat(32), cwd: "/", startedAt: now, finishedAt: null, exitCode: null, redacted: false };
  const records = Array.from({ length: 10_005 }, (_, index) => ({ ...record, id: String(index), startedAt: now - index }));
  assert.equal(pruneCommandHistory(records, now).length, 10_000);
  assert.equal(pruneCommandHistory([{ ...record, startedAt: 0 }], now).length, 0);
  assert.ok(pruneCommandHistory(records, now, 1_024).length < 5);
});
test("unavailable command texts create honest non-replayable execution records", () => {
  const fixtureStore = fixture(); const store = new CommandHistoryStore(fixtureStore.access, () => 2_000);
  store.accept("connection", event("command-unavailable", 1, "filtered")); store.accept("connection", event("finished", 2, "0"));
  assert.equal(store.getSnapshot().records[0].textAvailable, false); assert.equal(store.getSnapshot().records[0].exitCode, 0); store.dispose();
});
test("persistent history round-trips legal POSIX cwd newline and tab", async () => {
  const fixtureStore = fixture(); const store = new CommandHistoryStore(fixtureStore.access, () => 2_000);
  await store.setPersistent("connection", true); const cwd = "/tmp/line\nwith\ttab";
  store.accept("connection", event("cwd", 1, cwd)); store.accept("connection", event("command", 2, "pwd")); store.accept("connection", event("finished", 3, "0"));
  await store.flush(); const restored = new CommandHistoryStore(fixtureStore.access, () => 2_000);
  assert.equal(restored.getSnapshot().records[0].cwd, cwd); store.dispose(); restored.dispose();
});
