import { test } from "node:test";
import assert from "node:assert/strict";
import { TerminalRecordingManager, type RecordingBackend, type RecordingFrame, type RecordingSource } from "../src/terminal-recording.ts";
import { defaultRecordingSettings, RecordingPlayback, validateRecordingPage, validateRecordingSettings, type RecordingInfo, type RecordingSettingsSnapshot } from "../src/terminal-recording-model.ts";

function sourceFixture() {
  let attempt = 1, status = "connected", checkpoint = "\x18\x1bcSTART";
  let tmux: { activePaneId: string | null; sessionId: string; panes: { id: string; width: number; height: number }[] } | undefined;
  const checkpointPanes: Array<string | undefined> = [];
  const output = new Set<(event: { text: string; attempt: number; paneId?: string }) => void>();
  const resize = new Set<(size: { cols: number; rows: number }) => void>();
  const listeners = new Set<() => void>();
  const source: RecordingSource = { sessionId: "terminal", dimensions: { cols: 80, rows: 24 },
    getSnapshot: () => ({ attempt, status, host: { name: "fixture" }, tmux }), recordingCheckpoint: paneId => { checkpointPanes.push(paneId); return checkpoint; },
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    onOutput: listener => { output.add(listener); return () => { output.delete(listener); }; },
    onResize: listener => { resize.add(listener); return () => { resize.delete(listener); }; } };
  return { source, checkpointPanes, emit: (text: string, eventAttempt = attempt, paneId?: string) => { for (const listener of output) listener({ text, attempt: eventAttempt, paneId }); },
    checkpoint: (text: string) => { checkpoint = text; }, disconnect: () => { status = "disconnected"; for (const listener of listeners) listener(); },
    tmux: (activePaneId: string, panes = ["%1", "%2"]) => { tmux = { activePaneId, sessionId: "$1", panes: panes.map(id => ({ id, width: 40, height: 12 })) }; for (const listener of listeners) listener(); },
    replace: () => { attempt++; for (const listener of listeners) listener(); } };
}
function backendFixture() {
  const frames: RecordingFrame[] = []; let stopped = false, calls = 0, failures = 0, lostAcknowledgement = false;
  const info: RecordingInfo = { id: 1, title: "fixture", created: 1, cols: 80, rows: 24, frames: 0, bytes: 0, stopped: false };
  let policy: RecordingSettingsSnapshot = { status: "ready", raw: null, settings: { ...defaultRecordingSettings }, message: "" };
  const leases = new Set<string>();
  const backend: RecordingBackend = { begin: async () => 1,
    append: async (_id, batch) => {
      calls++; if (failures > 0) { failures--; throw new Error("temporary storage failure"); }
      for (const frame of batch) { if (frames[frame.sequence - 1]) assert.deepEqual(frames[frame.sequence - 1], frame); else frames.push({ ...frame }); }
      if (lostAcknowledgement) { lostAcknowledgement = false; throw new Error("acknowledgement lost"); }
    }, stop: async () => { stopped = true; }, list: async () => [{ ...info, frames: frames.length, stopped }],
    page: async (_id, after) => frames.slice(after, after + 64), remove: async () => {}, import: async () => null, export: async () => true,
    settings: async () => policy, saveSettings: async (settings, sourceRaw) => { if (policy.raw !== sourceRaw) throw new Error("conflict"); policy = { status: "ready", raw: JSON.stringify({ version: 1, settings }), settings: { ...settings }, message: "" }; return policy; },
    lease: async (_id, lease, acquire) => { if (acquire) leases.add(lease); else leases.delete(lease); } };
  return { backend, frames, leases, get calls() { return calls; }, fail: (count: number) => { failures = count; }, loseAck: () => { lostAcknowledgement = true; }, get stopped() { return stopped; } };
}
test("output recording excludes paused intervals, captures resume checkpoints and ignores old attempts", async () => {
  const backend = backendFixture(), source = sourceFixture(); let now = 0;
  const manager = new TerminalRecordingManager(backend.backend, { now: () => now, wait: async () => {} });
  await manager.start(source.source);
  now = 1_000; source.emit("first"); source.emit("old attempt", 0);
  now = 2_000; manager.pause(); source.emit("PAUSED SECRET");
  now = 7_000; source.checkpoint("\x18\x1bcCURRENT"); await manager.resume();
  now = 8_000; source.emit("after"); await manager.stop();
  assert.deepEqual(backend.frames.map(frame => frame.time), [0, 1, 2, 2, 3]);
  assert.deepEqual(backend.frames.map(frame => frame.kind), ["o", "o", "r", "o", "o"]);
  assert.equal(backend.frames.some(frame => /PAUSED SECRET|old attempt/u.test(frame.data)), false);
  assert.ok(backend.stopped); assert.equal(manager.getSnapshot().active?.state, "stopped"); manager.dispose();
});
test("write retries are byte-identical and handle a lost acknowledgement without duplicate frames", async () => {
  const backend = backendFixture(), source = sourceFixture(); backend.loseAck();
  const manager = new TerminalRecordingManager(backend.backend, { now: () => 0, wait: async () => {} });
  await manager.start(source.source); source.emit("data"); await manager.stop();
  assert.equal(backend.calls, 2); assert.equal(backend.frames.length, 2); manager.dispose();
});
test("persistent failures keep queued frames for retry and disconnect ends the original recording", async () => {
  const backend = backendFixture(), source = sourceFixture(); backend.fail(3);
  const manager = new TerminalRecordingManager(backend.backend, { now: () => 0, wait: async () => {} });
  await manager.start(source.source); source.emit("retained"); await assert.rejects(manager.flush());
  assert.equal(manager.getSnapshot().active?.state, "failed"); assert.ok(manager.getSnapshot().active!.queueBytes > 0);
  await manager.retry(); assert.ok(backend.frames.some(frame => frame.data === "retained")); manager.dispose();
  const nextBackend = backendFixture(), next = sourceFixture(); const active = new TerminalRecordingManager(nextBackend.backend, { wait: async () => {} });
  await active.start(next.source); next.disconnect(); await active.stop(); assert.ok(nextBackend.stopped); active.dispose();
});
test("capacity errors stop and retain a readable confirmed prefix", async () => {
  const fixture = backendFixture(), source = sourceFixture(); let calls = 0;
  const backend = { ...fixture.backend, append: async (id: number, frames: readonly RecordingFrame[]) => { if (++calls > 1) throw new Error("录制达到文件或总容量预算，已有记录保留"); await fixture.backend.append(id, frames); } };
  const manager = new TerminalRecordingManager(backend, { wait: async () => {} }); await manager.start(source.source); await manager.flush();
  source.emit("past budget"); await manager.stop(); assert.equal(fixture.frames.length, 1); assert.ok(fixture.stopped);
  assert.equal(manager.getSnapshot().active?.queueBytes, 0); assert.ok(manager.getSnapshot().active?.message.includes("容量预算")); manager.dispose();
});
test("managed tmux recording stays bound to the original pane and stops on retirement", async () => {
  const backend = backendFixture(), source = sourceFixture(); source.tmux("%1");
  const manager = new TerminalRecordingManager(backend.backend, { now: () => 0, wait: async () => {} });
  await manager.start(source.source); source.emit("pane one", 1, "%1"); source.emit("pane two", 1, "%2");
  source.tmux("%2"); manager.pause(); await manager.resume(); source.emit("still one", 1, "%1");
  assert.deepEqual(source.checkpointPanes, ["%1", "%1"]);
  source.tmux("%2", ["%2"]); await manager.stop();
  assert.ok(backend.frames.some(frame => frame.data === "pane one")); assert.ok(backend.frames.some(frame => frame.data === "still one"));
  assert.equal(backend.frames.some(frame => frame.data === "pane two"), false); assert.ok(backend.stopped); manager.dispose();
});
test("playback seek rebuilds output/resize in order and imported input never acts", async () => {
  const frames: RecordingFrame[] = [{ sequence: 1, time: 0, kind: "o", data: "A" }, { sequence: 2, time: 1, kind: "r", data: "100x30" },
    { sequence: 3, time: 2, kind: "i", data: "dangerous input\r" }, { sequence: 4, time: 3, kind: "o", data: "B" }];
  const operations: string[] = []; let now = 0;
  const player = new RecordingPlayback({ cols: 80, rows: 24, frames: 4 }, async after => frames.slice(after), {
    reset: async (cols, rows) => { operations.push(`reset ${cols}x${rows}`); }, write: async text => { operations.push(text); }, resize: async (cols, rows) => { operations.push(`resize ${cols}x${rows}`); },
  }, { now: () => now, wait: async milliseconds => { now += milliseconds; } });
  await player.initialize(); operations.length = 0; await player.seek(2);
  assert.deepEqual(operations, ["reset 80x24", "A", "resize 100x30"]);
  assert.equal(player.getSnapshot().frame, 3); player.setSpeed(2); await player.play();
  assert.equal(operations.at(-1), "B"); assert.equal(player.getSnapshot().playing, false); assert.equal(player.getSnapshot().position, 3); player.dispose();
});
test("pause during an asynchronous render resumes after the committed frame exactly once", async () => {
  const frames: RecordingFrame[] = [{ sequence: 1, time: 1, kind: "o", data: "once" }, { sequence: 2, time: 2, kind: "o", data: "next" }];
  const writes: string[] = []; let release: (() => void) | undefined, now = 0;
  const player = new RecordingPlayback({ cols: 80, rows: 24, frames: 2 }, async after => frames.slice(after), {
    reset: async () => {}, resize: async () => {}, write: async text => { writes.push(text); if (text === "once") await new Promise<void>(resolve => { release = resolve; }); },
  }, { now: () => now, wait: async milliseconds => { now += milliseconds; } });
  await player.initialize(); const initial = player.play();
  for (let turn = 0; !release && turn < 100; turn++) await Promise.resolve();
  assert.ok(release); player.pause(); const resumed = player.play(); release(); await Promise.all([initial, resumed]);
  assert.deepEqual(writes, ["once", "next"]); assert.equal(player.getSnapshot().frame, 2); player.dispose();
});
test("malformed pages and truncated recordings produce bounded errors", async () => {
  assert.throws(() => validateRecordingPage([{ sequence: 2, time: 0, kind: "o", data: "gap" }], 0), /顺序/u);
  assert.throws(() => validateRecordingPage([{ sequence: 1, time: -1, kind: "o", data: "bad time" }], 0), /录制帧/u);
  assert.throws(() => validateRecordingPage([{ sequence: 1, time: 0, kind: "r", data: "2000x1" }], 0), /尺寸/u);
  const player = new RecordingPlayback({ cols: 80, rows: 24, frames: 1 }, async () => [], { reset: async () => {}, resize: async () => {}, write: async () => {} });
  await player.initialize(); assert.ok(player.getSnapshot().error.includes("尾帧缺失")); player.dispose();
});

test("recording policies keep bounded defaults and protect playback references until release", async () => {
  assert.equal(defaultRecordingSettings.autoPrune, false); assert.equal(defaultRecordingSettings.rotate, false);
  for (const settings of [{ ...defaultRecordingSettings, fileBytes: 0 }, { ...defaultRecordingSettings, totalBytes: 2 ** 31 }, { ...defaultRecordingSettings, retentionDays: 0 }]) assert.throws(() => validateRecordingSettings(settings));
  const backend = backendFixture(), manager = new TerminalRecordingManager(backend.backend);
  const release = await manager.protect(1); assert.equal(backend.leases.size, 1); await release(); assert.equal(backend.leases.size, 0);
  await manager.saveSettings({ ...defaultRecordingSettings, rotate: true }, null); assert.equal(manager.getSnapshot().policy.settings.rotate, true);
  await assert.rejects(manager.saveSettings(defaultRecordingSettings, null), /conflict/u); manager.dispose();
});

test("rotation preserves queued output and seeds the next file with the confirmed VT state", async () => {
  const files = new Map<number, { frames: RecordingFrame[]; stopped: boolean }>(); let nextId = 0, projection = "";
  const policy: RecordingSettingsSnapshot = { status: "ready", raw: "policy", message: "", settings: { ...defaultRecordingSettings, fileBytes: 1024 * 1024, rotate: true } };
  const backend: RecordingBackend = { begin: async () => { files.set(++nextId, { frames: [], stopped: false }); return nextId; },
    append: async (id, frames) => { const file = files.get(id)!;
      const bytes = [...file.frames, ...frames].reduce((sum, frame) => sum + Buffer.byteLength(frame.data) + 64, 0);
      if (bytes > policy.settings.fileBytes) throw new Error("RECORDING_FILE_LIMIT: capacity budget");
      file.frames.push(...frames.map(frame => ({ ...frame })));
    }, stop: async id => { files.get(id)!.stopped = true; },
    list: async () => [...files].map(([id, file]) => ({ id, title: String(id), created: 1, cols: 80, rows: 24, frames: file.frames.length, bytes: 0, stopped: file.stopped })),
    page: async (id, after) => files.get(id)!.frames.slice(after, after + 64), remove: async () => {}, import: async () => null, export: async () => true,
    settings: async () => policy, saveSettings: async () => policy, lease: async () => {} };
  const manager = new TerminalRecordingManager(backend, { now: () => 1000, wait: async () => {}, createProjection: async () => ({
    reset: async () => { projection = ""; }, resize: async () => {}, write: async text => { projection = (projection + text).slice(-20); }, checkpoint: () => `CHECKPOINT:${projection}`, dispose() {},
  }) });
  const source = sourceFixture(); await manager.start(source.source); source.emit("A".repeat(900_000)); await manager.flush();
  source.emit("B".repeat(300_000)); await manager.stop();
  assert.equal(files.size, 2); assert.equal(files.get(1)!.stopped, true); assert.equal(files.get(2)!.stopped, true);
  assert.ok(files.get(2)!.frames[0].data.startsWith("CHECKPOINT:")); assert.ok(files.get(2)!.frames[0].data.endsWith(files.get(1)!.frames.at(-1)!.data.slice(-20)));
  assert.equal([...files.values()].flatMap(file => file.frames.slice(1)).map(frame => frame.data).join(""), "A".repeat(900_000) + "B".repeat(300_000));
  assert.deepEqual(files.get(2)!.frames.map(frame => frame.sequence), Array.from({ length: files.get(2)!.frames.length }, (_, index) => index + 1)); manager.dispose();
});
