import assert from "node:assert/strict";
import test from "node:test";
import { SharedRecoveryCoordinator } from "../src/shared-recovery.ts";
import type { Host } from "../src/hosts.ts";
import { createRecoveryRecord, managedSessionFor, recoveryStorageKey } from "../src/session-recovery.ts";

const host = { id: "fixture", name: "Fixture", address: "127.0.0.1", port: 2222, user: "fixture", auth: "dedicated", keyPath: "C:/fixture/key", group: "", note: "" } as Host;
function fixture() {
  const listeners = new Set<() => void>();
  const emit = () => { for (const listener of listeners) listener(); };
  const subscribe = (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); };
  const state = { sessions: [] as any[], monitors: [] as any[], jobs: [] as any[], sftp: [] as any[], forwards: [] as any[], starts: 0, reconnects: 0, onStart: null as ((kind: "monitor" | "sftp") => unknown) | null,
    onReconnect: null as (() => void) | null, onVerify: null as ((options: any) => void) | null, configurations: [] as any[][] };
  const coordinator = new SharedRecoveryCoordinator({
    sessions: { subscribe, getSnapshot: () => state.sessions, get: () => ({ reconnect: () => { state.reconnects++; state.onReconnect?.(); }, configureRecovery: (...args: any[]) => state.configurations.push(args), disconnect: () => { if (state.sessions[0]) { state.sessions = [{ ...state.sessions[0], recoveryStopped: true, status: "disconnected" }]; emit(); } }, getSnapshot: () => state.sessions[0] }) } as any,
    tools: { subscribe, getSnapshot: () => state.jobs, startExec: (_host: unknown, _key: unknown, options: any) => state.onVerify?.(options), cancel() {} } as any,
    monitors: { subscribe, getAllSnapshot: () => state.monitors, start: () => { state.starts++; return state.onStart?.("monitor"); }, stop() {}, setTransportProbe() {} } as any,
    sftp: { subscribe, getSnapshot: () => state.sftp, start: () => { state.starts++; return state.onStart?.("sftp"); }, disconnect() {} } as any,
    forwards: { subscribe, getSnapshot: () => state.forwards, stop() {} } as any,
    health: async () => [], terminate: async () => {},
  });
  coordinator.configureContext([host], null, "revision");
  return { state, coordinator, emit };
}

function recoveryAttemptFixture(kind: "monitor" | "sftp") {
  const base = fixture();
  let active = "initial";
  const publish = (phase: "starting" | "ready" | "failed", reason = "failed") => {
    const job = { id: active, status: phase === "failed" || reason === "cancelled" ? "finished" : "running", ...(phase === "failed" || reason === "cancelled" ? { result: { reason } } : {}) };
    base.state.jobs = [job];
    if (kind === "monitor") base.state.monitors = [{ host, attemptId: active, status: phase === "ready" ? "running" : phase }];
    else base.state.sftp = [{ host, jobId: active, ready: phase === "ready", finalizing: false, recoveryStopped: false, job }];
    base.emit();
  };
  base.state.onStart = () => { active = `recovery-${base.state.starts}`; publish("starting"); return active; };
  return { ...base, publish, replace: (id: string, phase: "starting" | "ready" | "failed") => { active = id; publish(phase); }, current: () => base.coordinator.getSnapshot().entries[0] };
}

async function advanceRecoveryClock(t: { mock: { timers: { tick(milliseconds: number): void } } }, milliseconds: number) {
  while (milliseconds > 0) { const step = Math.min(1000, milliseconds); t.mock.timers.tick(step); await new Promise<void>(resolve => setImmediate(resolve)); milliseconds -= step; }
}

for (const kind of ["monitor", "sftp"] as const) {
  test(`${kind} asynchronous recovery failures back off once per attempt up to 60 seconds and reset on ready`, async t => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 0 });
    const { state, coordinator, emit } = fixture(), starts: number[] = [];
    let active = "initial";
    const publish = (phase: "starting" | "ready" | "failed") => {
      const job = { id: active, status: phase === "failed" ? "finished" : "running", ...(phase === "failed" ? { result: { reason: "failed" } } : {}) };
      state.jobs = [job];
      if (kind === "monitor") state.monitors = [{ host, attemptId: active, status: phase === "ready" ? "running" : phase }];
      else state.sftp = [{ host, jobId: active, ready: phase === "ready", finalizing: false, recoveryStopped: false, job }];
      emit();
    };
    state.onStart = () => { active = `automatic-${state.starts}`; starts.push(Date.now()); publish("starting"); return active; };
    const advance = async (milliseconds: number) => {
      while (milliseconds > 0) { const step = Math.min(1000, milliseconds); t.mock.timers.tick(step); await new Promise<void>(resolve => setImmediate(resolve)); milliseconds -= step; }
    };
    const current = () => coordinator.getSnapshot().entries[0];
    try {
      publish("ready"); coordinator.setEnabled(current().id, true, current().intentId); publish("failed");
      assert.equal(current().failures, 0); assert.equal(current().nextRetryAt, 1000);
      await advance(999); assert.equal(state.starts, 0); await advance(1); assert.equal(state.starts, 1);
      for (let failure = 1; failure <= 8; failure++) {
        if (failure === 1 && kind === "monitor") {
          state.jobs[0] = { ...state.jobs[0], status: "finished", result: { reason: "failed" } }; emit(); emit();
          assert.equal(current().failures, 0, "tool completion before the monitor snapshot cannot count a live attempt prematurely");
        }
        publish("failed"); emit(); emit();
        if (failure === 1 && kind === "sftp") {
          state.sftp[0] = { ...state.sftp[0], finalizing: true }; emit(); emit();
          assert.equal(current().failures, 1);
          state.sftp[0] = { ...state.sftp[0], finalizing: false }; emit(); emit();
        }
        const delay = Math.min(60_000, 1000 * 2 ** Math.min(failure, 6));
        assert.equal(current().failures, failure, "one failed new attempt must be counted once despite repeated scans");
        assert.equal(current().nextRetryAt, Date.now() + delay);
        await advance(delay - 1000); assert.equal(state.starts, failure);
        await advance(1000); assert.equal(state.starts, failure + 1);
        assert.equal(starts.at(-1)! - starts.at(-2)!, delay);
      }
      publish("ready"); assert.equal(current().failures, 0); assert.equal(current().nextRetryAt, undefined); assert.equal(current().state, "online");
      publish("failed"); assert.equal(current().failures, 0); assert.equal(current().nextRetryAt, Date.now() + 1000);
      coordinator.stop(current().id, current().intentId); const stoppedStarts = state.starts; await advance(65_000);
      assert.equal(state.starts, stoppedStarts); assert.equal(current().enabled, false);
    } finally { coordinator.dispose(); t.mock.timers.reset(); }
  });

  test(`${kind} counts a failed attempt published before start returns and preserves synchronous catch accounting`, async t => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 0 });
    const { state, coordinator, emit, publish, replace, current } = recoveryAttemptFixture(kind);
    try {
      state.onStart = () => { const id = `synchronous-${state.starts}`; replace(id, "failed"); return id; };
      publish("ready"); coordinator.setEnabled(current().id, true, current().intentId); publish("failed");
      await advanceRecoveryClock(t, 1000);
      assert.equal(state.starts, 1); assert.equal(current().failures, 1); assert.equal(current().nextRetryAt, 3000);
      emit(); emit(); assert.equal(current().failures, 1);
      await advanceRecoveryClock(t, 2000);
      assert.equal(state.starts, 2); assert.equal(current().failures, 2); assert.equal(current().nextRetryAt, 7000);
      replace("external-ready", "ready"); assert.equal(current().failures, 0);
      state.onStart = () => { throw Error("SYNCHRONOUS_START_FAILURE"); };
      publish("failed"); await advanceRecoveryClock(t, 1000);
      assert.equal(current().failures, 1); assert.equal(current().nextRetryAt, Date.now() + 2000);
      emit(); emit(); assert.equal(current().failures, 1, "the old failed binding cannot double-count a caught start exception");
    } finally { coordinator.dispose(); t.mock.timers.reset(); }
  });

  test(`${kind} explicit resume is immediate and external attempts do not inherit a recovery failure marker`, async t => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 0 });
    const { state, coordinator, emit, publish, replace, current } = recoveryAttemptFixture(kind);
    try {
      publish("failed"); await coordinator.resume(current().id, current().intentId);
      assert.equal(state.starts, 1); assert.equal(Date.now(), 0);
      publish("failed"); emit(); assert.equal(current().failures, 1); assert.equal(current().enabled, false); assert.equal(current().nextRetryAt, undefined);
      await advanceRecoveryClock(t, 65_000); assert.equal(state.starts, 1);
      coordinator.setEnabled(current().id, true, current().intentId);
      assert.equal(current().nextRetryAt, Date.now() + 2000);
      await advanceRecoveryClock(t, 1999); assert.equal(state.starts, 1); await advanceRecoveryClock(t, 1); assert.equal(state.starts, 2);
      replace("external-user-attempt", "failed"); emit(); emit();
      assert.equal(current().failures, 1, "an external new attempt cannot consume the old coordinator marker");
      coordinator.stop(current().id, current().intentId);
      await advanceRecoveryClock(t, 65_000); assert.equal(state.starts, 2);
      await coordinator.resume(current().id, current().intentId); assert.equal(state.starts, 3);
      publish("ready"); assert.equal(current().failures, 0); assert.equal(current().state, "online");
    } finally { coordinator.dispose(); t.mock.timers.reset(); }
  });

  test(`${kind} cancelling a newly started recovery attempt stops retry without counting a failure`, async t => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 0 });
    const { state, coordinator, emit, publish, current } = recoveryAttemptFixture(kind);
    try {
      publish("ready"); coordinator.setEnabled(current().id, true, current().intentId); publish("failed");
      await advanceRecoveryClock(t, 1000); assert.equal(state.starts, 1);
      publish("starting", "cancelled"); emit(); emit(); publish("failed", "cancelled"); emit();
      assert.equal(current().failures, 0); assert.equal(current().enabled, false); assert.equal(current().state, "stopped"); assert.equal(current().nextRetryAt, undefined);
      await advanceRecoveryClock(t, 65_000); assert.equal(state.starts, 1);
      coordinator.setEnabled(current().id, true, current().intentId); assert.equal(current().nextRetryAt, Date.now() + 1000);
      await advanceRecoveryClock(t, 1000); assert.equal(state.starts, 2); publish("ready");
      assert.equal(current().failures, 0); assert.equal(current().state, "online");
    } finally { coordinator.dispose(); t.mock.timers.reset(); }
  });
}

test("tmux verified identity precedes new asynchronous channel failures, backoff, ready reset and stop", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 1_000_000 });
  const previousStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const tmux = { sessionId: "工作台 'shell'", identity: "123:456:$7", attached: 0, windows: 1 };
  const record = createRecoveryRecord(host, "tmux backoff fixture", tmux);
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (key: string) => key === recoveryStorageKey ? JSON.stringify({ version: 2, records: [record] }) : null } });
  const { state, coordinator, emit } = fixture(), reconnectTimes: number[] = [];
  let verified = 0;
  const current = () => coordinator.getSnapshot().entries.find(entry => entry.kind === "tmux")!;
  const status = (status: string) => { state.sessions = [{ ...state.sessions[0], status, phase: status === "error" ? "transport-lost" : undefined }]; emit(); };
  state.onVerify = options => {
    verified++; assert.equal(options.owner,"tmux-verification"); assert.match(options.command, /SUTERM_TMUX_LIST_V3/);
    options.onEvent({ type: "output", stream: "stdout", data: [...new TextEncoder().encode(`SUTERM_TMUX_LIST_V3\n${tmux.sessionId}|${tmux.identity}|0|1\nSUTERM_TMUX_LIST_END\n`)] });
    options.onEvent({ type: "finished", reason: "completed", exitCode: 0, message: "verified fixture identity" });
  };
  state.onReconnect = () => { assert.equal(verified, state.reconnects); reconnectTimes.push(Date.now()); state.sessions = [{ ...state.sessions[0], attempt: state.sessions[0].attempt + 1, status: "connecting", phase: undefined, recoveryStopped: false }]; emit(); };
  try {
    state.sessions = [{ sessionId: "session", host, attempt: 1, status: "connected", recoveryStopped: false, managedSession: managedSessionFor(record), recoveryRecordId: record.id }]; emit();
    coordinator.setEnabled(current().id, true, current().intentId); status("error");
    assert.equal(current().nextRetryAt, Date.now() + 1000); await advanceRecoveryClock(t, 1000);
    assert.equal(state.reconnects, 1); assert.equal(verified, 1);
    assert.deepEqual(state.configurations[0].slice(0, 2), [{ ...managedSessionFor(record), controlMode: true }, record.id]);
    status("error"); emit(); emit();
    assert.equal(current().failures, 1); assert.equal(current().nextRetryAt, Date.now() + 2000);
    await advanceRecoveryClock(t, 1999); assert.equal(state.reconnects, 1); await advanceRecoveryClock(t, 1); assert.equal(state.reconnects, 2);
    assert.equal(reconnectTimes[1] - reconnectTimes[0], 2000);
    status("error"); emit(); emit(); assert.equal(current().failures, 2); assert.equal(current().nextRetryAt, Date.now() + 4000);
    status("connected"); assert.equal(current().failures, 0); assert.equal(current().nextRetryAt, undefined);
    status("error"); assert.equal(current().failures, 0); assert.equal(current().nextRetryAt, Date.now() + 1000);
    coordinator.stop(current().id, current().intentId); await advanceRecoveryClock(t, 65_000); assert.equal(state.reconnects, 2); assert.equal(current().enabled, false);
  } finally { coordinator.dispose(); if (previousStorage) Object.defineProperty(globalThis, "localStorage", previousStorage); else delete (globalThis as any).localStorage; t.mock.timers.reset(); }
});

test("tmux manual side-effect approval cannot authorize another attempt after an asynchronous channel failure", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 1_000_000 });
  const previousStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage"), tmux = { sessionId: "side-effect-fixture", identity: "123:456:$7", attached: 0, windows: 1 };
  const record = createRecoveryRecord(host, "side effect approval fixture", tmux);
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (key: string) => key === recoveryStorageKey ? JSON.stringify({ version: 2, records: [record] }) : null } });
  const { state, coordinator, emit } = fixture(), current = () => coordinator.getSnapshot().entries.find(entry => entry.kind === "tmux")!;
  let failVerification = true;
  state.onVerify = options => {
    if (failVerification) { options.onEvent({ type: "finished", reason: "failed", exitCode: 255, message: "已取消" }); return; }
    options.onEvent({ type: "output", stream: "stdout", data: [...new TextEncoder().encode(`SUTERM_TMUX_LIST_V3\n${tmux.sessionId}|${tmux.identity}|0|1\nSUTERM_TMUX_LIST_END\n`)] }); options.onEvent({ type: "finished", reason: "completed", exitCode: 0, message: "verified identity" });
  };
  state.onReconnect = () => { state.sessions = [{ ...state.sessions[0], attempt: state.sessions[0].attempt + 1, status: "connecting", phase: undefined, recoveryStopped: false }]; emit(); };
  try {
    state.sessions = [{ sessionId: "session", host, attempt: 1, status: "error", phase: "transport-lost", recoveryStopped: false, managedSession: managedSessionFor(record), recoveryRecordId: record.id, effectiveConfig: { permitlocalcommand: ["yes"], localcommand: ["echo fixture-side-effect"] } }]; emit();
    coordinator.setEnabled(current().id, true, current().intentId); assert.equal(current().state, "needsAction");
    await coordinator.resume(current().id, current().intentId); assert.equal(state.reconnects, 0); assert.equal(state.configurations.length, 0);
    assert.equal(current().enabled, true); assert.equal(current().failures, 1); assert.equal(current().nextRetryAt, Date.now() + 2000);
    failVerification = false; await advanceRecoveryClock(t, 2000); assert.equal(state.reconnects, 1, "read-only verification failure cannot consume an approval before a terminal attempt actually starts");
    state.sessions = [{ ...state.sessions[0], status: "error", phase: "transport-lost" }]; emit(); emit();
    await advanceRecoveryClock(t, 65_000); assert.equal(state.reconnects, 1, "the old one-shot approval cannot replay LocalCommand");
    assert.equal(current().state, "needsAction"); assert.equal(current().nextRetryAt, undefined);
    const beforeSecondApproval = Date.now(); await coordinator.resume(current().id, current().intentId);
    assert.equal(state.reconnects, 2); assert.equal(Date.now(), beforeSecondApproval);
    state.sessions = [{ ...state.sessions[0], status: "error", phase: "transport-lost" }]; emit(); emit();
    await advanceRecoveryClock(t, 65_000); assert.equal(state.reconnects, 2); assert.equal(current().state, "needsAction");
  } finally { coordinator.dispose(); if (previousStorage) Object.defineProperty(globalThis, "localStorage", previousStorage); else delete (globalThis as any).localStorage; t.mock.timers.reset(); }
});

for (const interruption of ["cancelled", "stop", "disable", "external"] as const) {
  test(`tmux verification ${interruption} invalidates the interrupted approval without reusing it`, async t => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 1_000_000 });
    const previousStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage"), tmux = { sessionId: "cancel-verification-fixture", identity: "123:456:$7", attached: 0, windows: 1 };
    const record = createRecoveryRecord(host, "verification interruption fixture", tmux);
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (key: string) => key === recoveryStorageKey ? JSON.stringify({ version: 2, records: [record] }) : null } });
    const { state, coordinator, emit } = fixture(), current = () => coordinator.getSnapshot().entries.find(entry => entry.kind === "tmux")!;
    let verifications = 0;
    const verifyIdentity = (options: any) => {
      verifications++;
      options.onEvent({ type: "output", stream: "stdout", data: [...new TextEncoder().encode(`SUTERM_TMUX_LIST_V3\n${tmux.sessionId}|${tmux.identity}|0|1\nSUTERM_TMUX_LIST_END\n`)] });
      options.onEvent({ type: "finished", reason: "completed", exitCode: 0, message: "verified identity" });
    };
    state.onVerify = options => { verifications++; if (interruption === "cancelled") options.onEvent({ type: "finished", reason: "cancelled", exitCode: null, message: "已取消" }); };
    state.onReconnect = () => { state.sessions = [{ ...state.sessions[0], attempt: state.sessions[0].attempt + 1, status: "connecting", phase: undefined, recoveryStopped: false }]; emit(); };
    try {
      state.sessions = [{ sessionId: "session", host, attempt: 1, status: "error", phase: "transport-lost", recoveryStopped: false, managedSession: managedSessionFor(record), recoveryRecordId: record.id, effectiveConfig: { permitlocalcommand: ["yes"], localcommand: ["echo one-shot-fixture"] } }]; emit();
      coordinator.setEnabled(current().id, true, current().intentId);
      const resuming = coordinator.resume(current().id, current().intentId); assert.equal(verifications, 1); assert.equal(state.reconnects, 0);
      if (interruption === "stop") coordinator.stop(current().id, current().intentId);
      else if (interruption === "disable") coordinator.setEnabled(current().id, false, current().intentId);
      else if (interruption === "external") {
        state.sessions = [{ ...state.sessions[0], attempt: 2, status: "connecting", phase: undefined }]; emit();
        state.sessions = [{ ...state.sessions[0], status: "error", phase: "transport-lost" }]; emit();
        state.onVerify = verifyIdentity;
      }
      await resuming;
      await advanceRecoveryClock(t, 65_000);
      assert.equal(verifications, 1, "an invalidated verification cannot schedule another authentication prompt or terminal attempt");
      assert.equal(state.reconnects, 0); assert.equal(current().enabled, interruption === "external"); assert.equal(current().nextRetryAt, undefined);
      assert.equal(current().failures, 0);
      if (interruption !== "disable" && interruption !== "external") assert.equal(current().state, "stopped");
      state.onVerify = verifyIdentity;
      if (!current().enabled) coordinator.setEnabled(current().id, true, current().intentId);
      await advanceRecoveryClock(t, 65_000);
      assert.equal(verifications, 1); assert.equal(state.reconnects, 0, "reenabling must not reuse a withdrawn LocalCommand approval");
      assert.equal(current().state, "needsAction");
      await coordinator.resume(current().id, current().intentId); assert.equal(verifications, 2); assert.equal(state.reconnects, 1);
    } finally { coordinator.dispose(); if (previousStorage) Object.defineProperty(globalThis, "localStorage", previousStorage); else delete (globalThis as any).localStorage; t.mock.timers.reset(); }
  });
}

test("ordinary PTY explicit new attempts count asynchronous failures but never retry automatically", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 0 });
  const { state, coordinator, emit } = fixture(), current = () => coordinator.getSnapshot().entries[0];
  state.onReconnect = () => { state.sessions = [{ ...state.sessions[0], attempt: state.sessions[0].attempt + 1, status: "connecting", phase: undefined, recoveryStopped: false }]; emit(); };
  try {
    state.sessions = [{ sessionId: "session", host, attempt: 1, status: "error", phase: "transport-lost", recoveryStopped: false }]; emit();
    coordinator.setEnabled(current().id, true, current().intentId); assert.equal(current().enabled, false);
    await coordinator.resume(current().id, current().intentId); assert.equal(state.reconnects, 1); assert.equal(Date.now(), 0);
    state.sessions = [{ ...state.sessions[0], status: "error", phase: "transport-lost" }]; emit(); emit(); emit();
    assert.equal(current().failures, 1); assert.equal(current().enabled, false); assert.equal(current().state, "needsAction"); assert.equal(current().nextRetryAt, undefined);
    await advanceRecoveryClock(t, 65_000); assert.equal(state.reconnects, 1);
    await coordinator.resume(current().id, current().intentId); assert.equal(state.reconnects, 2);
    state.sessions = [{ ...state.sessions[0], status: "connected", phase: undefined }]; emit(); assert.equal(current().failures, 0);
    coordinator.stop(current().id, current().intentId); await advanceRecoveryClock(t, 65_000); assert.equal(state.reconnects, 2);
  } finally { coordinator.dispose(); t.mock.timers.reset(); }
});

test("ordinary PTY preserves the screen until an explicit new-shell action", async () => {
  const { state, coordinator, emit } = fixture();
  try {
    state.sessions = [{ sessionId: "session", host, attempt: 1, status: "error", phase: "transport-lost", recoveryStopped: false }]; emit();
    const entry = coordinator.getSnapshot().entries[0];
    coordinator.setEnabled(entry.id, true, entry.intentId);
    assert.equal(coordinator.getSnapshot().entries[0].enabled, false);
    assert.equal(state.reconnects, 0);
    await coordinator.resume(entry.id, coordinator.getSnapshot().entries[0].intentId);
    assert.equal(state.reconnects, 1);
  } finally { coordinator.dispose(); }
});

test("manual monitor stop invalidates an enabled recovery intent", async () => {
  const { state, coordinator, emit } = fixture();
  try {
    state.monitors = [{ host, attemptId: "attempt", status: "running" }]; emit();
    const id = coordinator.getSnapshot().entries[0].id;
    coordinator.setEnabled(id, true, coordinator.getSnapshot().entries[0].intentId);
    state.monitors = [{ host, attemptId: "attempt", status: "stopped", recoveryStopReason: "manual" }]; emit();
    const entry = coordinator.getSnapshot().entries[0];
    assert.equal(entry.enabled, false);
    assert.equal(entry.state, "stopped");
    await new Promise(resolve => setTimeout(resolve, 1100));
    assert.equal(state.starts, 0);
  } finally { coordinator.dispose(); }
});

for (const continuation of ["enable", "manual"]) {
  test(`cancelled monitor authentication stays stopped across intermediate scans until explicit ${continuation}`, async () => {
    const { state, coordinator, emit } = fixture();
    try {
      state.monitors = [{ host, attemptId: "cancelled-attempt", status: "starting" }]; state.jobs = [{ id: "cancelled-attempt", status: "starting" }]; emit();
      const id = coordinator.getSnapshot().entries[0].id;
      coordinator.setEnabled(id, true, coordinator.getSnapshot().entries[0].intentId);
      state.jobs[0] = { id: "cancelled-attempt", status: "finished", result: { reason: "cancelled" } };
      emit(); emit();
      assert.equal(coordinator.getSnapshot().entries[0].state, "stopped");
      state.monitors[0] = { ...state.monitors[0], status: "stopped" }; emit(); emit();
      assert.equal(coordinator.getSnapshot().entries[0].state, "stopped");
      assert.equal(coordinator.getSnapshot().entries[0].enabled, false);
      await new Promise(resolve => setTimeout(resolve, 1100)); assert.equal(state.starts, 0);
      const entry = coordinator.getSnapshot().entries[0];
      if (continuation === "manual") await coordinator.resume(id, entry.intentId);
      else { coordinator.setEnabled(id, true, entry.intentId); await new Promise(resolve => setTimeout(resolve, 2100)); }
      assert.equal(state.starts, 1);
      state.monitors[0] = { host, attemptId: "new-attempt", status: "running" }; state.jobs = [{ id: "new-attempt", status: "running" }]; emit();
      assert.equal(coordinator.getSnapshot().entries[0].state, "online");
    } finally { coordinator.dispose(); }
  });
}

test("LocalCommand side effects hold automatic tmux recovery for user continuation", async () => {
  const { state, coordinator, emit } = fixture();
  try {
    state.sessions = [{ sessionId: "session", host, attempt: 1, status: "error", phase: "transport-lost", recoveryStopped: false,
      managedSession: { action: "attach", sessionId: "tmux" }, effectiveConfig: { permitlocalcommand: ["yes"], localcommand: ["echo fixture"] } }]; emit();
    coordinator.setEnabled(coordinator.getSnapshot().entries[0].id, true, coordinator.getSnapshot().entries[0].intentId);
    const entry = coordinator.getSnapshot().entries[0];
    assert.equal(entry.state, "needsAction");
    assert.match(entry.message, /LocalCommand/);
    await new Promise(resolve => setTimeout(resolve, 1100));
    assert.equal(state.reconnects, 0);
  } finally { coordinator.dispose(); }
});

test("changed target configuration prevents automatic recovery", async () => {
  const { state, coordinator, emit } = fixture();
  try {
    state.monitors = [{ host, attemptId: "attempt", status: "failed" }]; emit();
    coordinator.setEnabled(coordinator.getSnapshot().entries[0].id, true, coordinator.getSnapshot().entries[0].intentId);
    coordinator.configureContext([{ ...host, user: "changed" }], null, "revision");
    assert.equal(coordinator.getSnapshot().entries[0].state, "needsAction");
    await new Promise(resolve => setTimeout(resolve, 1100));
    assert.equal(state.starts, 0);
  } finally { coordinator.dispose(); }
});

test("cancelled authentication ends SFTP automatic recovery intent", async () => {
  const { state, coordinator, emit } = fixture();
  try {
    state.sftp = [{ host, jobId: "sftp-attempt", ready: true, finalizing: false, recoveryStopped: false, job: { status: "running" } }]; emit();
    const id = coordinator.getSnapshot().entries[0].id;
    coordinator.setEnabled(id, true, coordinator.getSnapshot().entries[0].intentId);
    state.sftp = [{ ...state.sftp[0], ready: false, job: { status: "finished", result: { reason: "cancelled" } } }]; emit();
    assert.equal(coordinator.getSnapshot().entries[0].enabled, false);
    await new Promise(resolve => setTimeout(resolve, 1100));
    assert.equal(state.starts, 0);
  } finally { coordinator.dispose(); }
});

test("a stale recovery window cannot retarget a manual action after host changes", async () => {
  const { state, coordinator, emit } = fixture();
  try {
    state.sessions = [{ sessionId: "session", host, attempt: 1, status: "error", phase: "transport-lost", recoveryStopped: false }]; emit();
    const original = coordinator.getSnapshot().entries[0];
    coordinator.configureContext([{ ...host, address: "192.0.2.10" }], null, "revision");
    const current = coordinator.getSnapshot().entries[0];
    assert.notEqual(current.intentId, original.intentId);
    assert.match(current.target, /192\.0\.2\.10/);
    await assert.rejects(coordinator.resume(original.id, original.intentId), /已经变化/);
    assert.throws(() => coordinator.stop(original.id, original.intentId), /已经变化/);
    assert.equal(state.reconnects, 0);
  } finally { coordinator.dispose(); }
});

test("repeated 1Hz health polls and unchanged scans preserve snapshot identity and emit zero subscriber notifications", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 0 });
  let transportState: "active" | "suspect" = "active";
  let graceRemainingMs: number | undefined = undefined;
  let healthCalls = 0;

  const listeners = new Set<() => void>();
  const emit = () => { for (const listener of listeners) listener(); };
  const subscribe = (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); };
  const state = {
    sessions: [{
      sessionId: "session-1",
      host,
      attempt: 1,
      status: "connected",
      transportId: "transport-1",
      epoch: "epoch-1",
      recoveryStopped: false,
      unreadOutput: false,
      message: "connected",
    }] as any[],
    monitors: [{ host, attemptId: "mon-1", status: "running" }] as any[],
    jobs: [{ id: "mon-1", status: "running", transportId: "transport-1", epoch: "epoch-1" }] as any[],
    sftp: [{
      host,
      jobId: "sftp-1",
      ready: true,
      finalizing: false,
      recoveryStopped: false,
      job: { id: "sftp-1", status: "running", transportId: "transport-1", epoch: "epoch-1" },
    }] as any[],
    forwards: [] as any[],
  };

  const coordinator = new SharedRecoveryCoordinator({
    sessions: { subscribe, getSnapshot: () => state.sessions, get: () => ({ getSnapshot: () => state.sessions[0] }) } as any,
    tools: { subscribe, getSnapshot: () => state.jobs, cancel() {} } as any,
    monitors: { subscribe, getAllSnapshot: () => state.monitors, start() {}, stop() {}, setTransportProbe() {} } as any,
    sftp: { subscribe, getSnapshot: () => state.sftp, start() {}, disconnect() {} } as any,
    forwards: { subscribe, getSnapshot: () => state.forwards, stop() {} } as any,
    health: async () => {
      healthCalls++;
      return [{
        transportId: "transport-1",
        epoch: "epoch-1",
        pid: 4200,
        state: transportState,
        target: "fixture@127.0.0.1:2222",
        consumerCount: 3,
        graceRemainingMs,
        securityContext: "ctx-1",
      }];
    },
    terminate: async () => {},
  });
  coordinator.configureContext([host], null, "revision");

  try {
    // Allow initial constructor void this.poll() to settle.
    await new Promise<void>(resolve => setImmediate(resolve));
    const baselineSnapshot = coordinator.getSnapshot();
    assert.equal(baselineSnapshot.entries.length, 3);

    let notifications = 0;
    const unsubscribe = coordinator.subscribe(() => { notifications++; });

    // Advance 10 seconds (10 x 1Hz polls returning fresh objects with identical scalar values).
    const beforePolls = healthCalls;
    await advanceRecoveryClock(t, 10_000);
    assert.ok(healthCalls - beforePolls >= 10);
    assert.equal(notifications, 0);
    assert.equal(coordinator.getSnapshot(), baselineSnapshot);

    // Non-recovery session mutations (e.g. unreadOutput / shell cwd churn) also must not notify.
    for (let i = 0; i < 5; i++) {
      state.sessions = [{ ...state.sessions[0], unreadOutput: Boolean(i % 2), cwd: `/tmp/${i}` }];
      emit();
    }
    assert.equal(notifications, 0);
    assert.equal(coordinator.getSnapshot(), baselineSnapshot);

    // Genuine transport state transition notifies once, then stabilizes again.
    transportState = "suspect";
    graceRemainingMs = 15_000;
    await advanceRecoveryClock(t, 1000);
    assert.equal(notifications, 1);
    const suspectSnapshot = coordinator.getSnapshot();
    assert.notEqual(suspectSnapshot, baselineSnapshot);

    await advanceRecoveryClock(t, 4000);
    assert.equal(notifications, 1);
    assert.equal(coordinator.getSnapshot(), suspectSnapshot);
    unsubscribe();
  } finally {
    coordinator.dispose();
    t.mock.timers.reset();
  }
});

test("transport recovery clears terminated epoch marker so later suspect expiry can still run", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 0 });
  let transportState: "connected" | "suspect" = "suspect";
  let graceRemainingMs: number | null = 0;
  let terminateCalls = 0;

  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); };
  const coordinator = new SharedRecoveryCoordinator({
    sessions: { subscribe, getSnapshot: () => [], get: () => undefined } as any,
    tools: { subscribe, getSnapshot: () => [], cancel() {} } as any,
    monitors: { subscribe, getAllSnapshot: () => [], start() {}, stop() {}, setTransportProbe() {} } as any,
    sftp: { subscribe, getSnapshot: () => [], start() {}, disconnect() {} } as any,
    forwards: { subscribe, getSnapshot: () => [], stop() {} } as any,
    health: async () => [{
      transportId: "transport-recover",
      epoch: "epoch-recover",
      pid: 4201,
      state: transportState,
      target: "fixture@127.0.0.1:2222",
      consumerCount: 1,
      graceRemainingMs,
      securityContext: "ctx-recover",
    }],
    terminate: async () => { terminateCalls++; },
  });
  coordinator.configureContext([host], null, "revision");
  try {
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(terminateCalls, 1);

    // Repeated expired polls on the same outage must not re-fire terminate.
    await advanceRecoveryClock(t, 2000);
    assert.equal(terminateCalls, 1);

    // Transport recovers (e.g., backend ignored a stale expire because reply arrived).
    transportState = "connected";
    graceRemainingMs = null;
    await advanceRecoveryClock(t, 1000);
    assert.equal(terminateCalls, 1);

    // A later genuine suspect expiry on the same epoch can expire cleanly again.
    transportState = "suspect";
    graceRemainingMs = 0;
    await advanceRecoveryClock(t, 1000);
    assert.equal(terminateCalls, 2);
  } finally {
    coordinator.dispose();
    t.mock.timers.reset();
  }
});
