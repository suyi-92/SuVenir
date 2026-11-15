import assert from "node:assert/strict";
import test from "node:test";
import { emptyRecoveryRead, recoveryReadForQuery, recoveryReadMessage, recoveryReadTransient, RecoveryReadChannel, type RecoveryReadState } from "../src/sftp-recovery-read.ts";

const settle = async () => { for (let count = 0; count < 8; count++) await Promise.resolve(); };
const busy = { code: "storeBusy", message: "恢复资料正在更新或被占用" };
for (const command of ["sftp_recoveries", "sftp_tree_recoveries", "sftp_tree_recovery_entries"]) {
  test(`${command}: structured busy/update retries, real faults do not`, async context => {
    context.mock.timers.enable({ apis: ["setTimeout"] });
    let state = emptyRecoveryRead<number>(), calls = 0, clock = 0;
    const channel = new RecoveryReadChannel<number>(() => clock, () => 1_700_000_000_000);
    channel.start(command, async () => { if (++calls === 1) throw busy; if (calls === 2) throw { ...busy, code: "snapshotUpdating" }; return 5; }, value => { state = value; });
    await settle(); assert.equal(state.status, "waiting");
    clock += 249; context.mock.timers.tick(249); await settle(); assert.equal(calls, 1);
    clock++; context.mock.timers.tick(1); await settle(); assert.equal(calls, 2);
    clock += 500; context.mock.timers.tick(500); await settle();
    assert.equal(state.status, "success"); assert.equal(state.fresh, true); assert.equal(state.data, 5); assert.equal(state.readAt, 1_700_000_000_000);
    for (const error of [new Error("锁失败，另一窗口，请稍后重试"), "snapshotUpdating", JSON.stringify(busy), { code: "recordChanged", message: "请刷新" }, { code: "unavailable", message: "坏摘要" }, { ...busy, message: 7 }]) {
      const before = calls;
      channel.start(command, async () => { calls++; throw error; }, value => { state = value; });
      await settle(); context.mock.timers.tick(60_000); await settle();
      assert.equal(calls, before + 1); assert.equal(state.status, "error"); assert.equal(state.fresh, false);
      assert.equal(state.data, 5, "same query retains its last successful page");
    }
  });
  test(`${command}: six attempts including the first, exact bounded backoff`, async context => {
    context.mock.timers.enable({ apis: ["setTimeout"] });
    let clock = 0, calls = 0, state = emptyRecoveryRead<number>();
    const channel = new RecoveryReadChannel<number>(() => clock);
    channel.start(command, async () => { calls++; throw busy; }, value => { state = value; });
    await settle();
    for (const delay of [250, 500, 1000, 2000, 2000]) { clock += delay; context.mock.timers.tick(delay); await settle(); }
    assert.equal(calls, 6); assert.equal(state.status, "exhausted"); assert.equal(state.data, null);
    context.mock.timers.tick(60_000); await settle(); assert.equal(calls, 6);
  });
}
test("only exact structured read error codes are transient", () => {
  assert.equal(recoveryReadTransient(busy), true);
  assert.equal(recoveryReadTransient({ code: "snapshotUpdating", message: "updating" }), true);
  for (const value of [null, "storeBusy", new Error("storeBusy"), { code: "STORE_BUSY", message: "busy" }, { code: "storeBusy" }, [busy]]) assert.equal(recoveryReadTransient(value), false);
  assert.equal(recoveryReadMessage({ code: "recordChanged", message: "记录已变化，请刷新" }), "记录已变化，请刷新");
});
test("one native slot survives close/reopen; pending query is latest only and stale results are discarded", async () => {
  const channel = new RecoveryReadChannel<string>();
  const calls: string[] = [], finishes: Array<(data: string) => void> = [];
  let active = 0, maximum = 0, state = emptyRecoveryRead<string>();
  const start = (key: string) => channel.start(key, async () => {
    calls.push(key); active++; maximum = Math.max(maximum, active);
    const result = await new Promise<string>(resolve => finishes.push(resolve)); active--; return result;
  }, value => { state = value; });
  const close = start("file:0"); close();
  start("file:0"); start("file:32"); start("entries:old:false:0"); start("entries:new:true:64");
  assert.deepEqual(calls, ["file:0"]);
  finishes.shift()!("stale initial page"); await settle();
  assert.deepEqual(calls, ["file:0", "entries:new:true:64"]); assert.equal(state.data, null);
  finishes.shift()!("latest page"); await settle();
  assert.equal(maximum, 1); assert.equal(state.data, "latest page"); assert.equal(state.fresh, true);
});
test("ten seconds limits retry scheduling, never turns a pending native call into a timeout", async context => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  let clock = 0, calls = 0, reject!: (error: unknown) => void, state = emptyRecoveryRead<number>();
  const channel = new RecoveryReadChannel<number>(() => clock);
  channel.start("file:0", () => { calls++; return new Promise((_resolve, fail) => { reject = fail; }); }, value => { state = value; });
  clock = 10_000; context.mock.timers.tick(10_000); await settle();
  assert.equal(state.status, "loading"); assert.equal(calls, 1);
  reject(busy); await settle(); assert.equal(state.status, "exhausted");
  clock = 0;
  channel.start("file:0", async () => { calls++; throw busy; }, value => { state = value; }); await settle();
  clock = 10_001; context.mock.timers.tick(250); await settle();
  assert.equal(calls, 2); assert.equal(state.status, "exhausted", "timer delayed past the deadline cannot issue another call");
  let resolve!: (value: number) => void;
  channel.start("file:0", () => new Promise(done => { resolve = done; }), value => { state = value; });
  clock += 20_000; resolve(9); await settle(); assert.equal(state.status, "success");
});
test("hiding stops retry timers; full query identity isolates cache and refresh invalidates authority", async context => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  let calls = 0, state = emptyRecoveryRead<number>();
  const channel = new RecoveryReadChannel<number>(() => 0, () => 1234);
  channel.start("entries:record:0:false", async () => 8, value => { state = value; }); await settle();
  assert.equal(recoveryReadForQuery(state, state.key, 1).fresh, false);
  assert.equal(recoveryReadForQuery(state, "entries:record:64:false", 0).data, null);
  assert.equal(recoveryReadForQuery(state, "entries:record:0:true", 0).data, null);
  assert.equal(recoveryReadForQuery(state, "entries:other:0:false", 0).data, null);
  const close = channel.start(state.key, async () => { calls++; throw busy; }, value => { state = value; }, 1);
  await settle(); assert.equal(state.data, 8); assert.equal(state.readAt, 1234); assert.equal(state.fresh, false);
  close(); context.mock.timers.tick(60_000); await settle(); assert.equal(calls, 1); assert.equal(state.fresh, false);
  channel.start("entries:record:0:true", async () => { throw busy; }, value => { state = value; }); await settle();
  assert.equal(state.data, null); assert.equal(state.readAt, null);
});
