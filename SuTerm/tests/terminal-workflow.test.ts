import assert from "node:assert/strict";
import { test } from "node:test";
import { TerminalWorkflow, TriggerTextStream, validateTriggerRule, type TriggerRule } from "../src/terminal-workflow.ts";
import { validShellDirectory, shellDirectoryBinding } from "../src/shell-cwd.ts";

const scope: { onmessage?: (event: unknown) => void; postMessage?: (reply: unknown) => void } = {};
Object.defineProperty(globalThis, "self", { configurable: true, value: scope });
await import("../src/terminal-trigger.worker.ts");
class MatchWorker {
  onmessage?: (event: { data: unknown }) => void;
  onerror?: (event: { message: string }) => void;
  constructor(_url: unknown, _options: unknown) {}
  terminate() {}
  postMessage(data: unknown) {
    queueMicrotask(() => {
      scope.postMessage = reply => this.onmessage?.({ data: reply });
      scope.onmessage?.({ data });
    });
  }
}
Object.defineProperty(globalThis, "Worker", { configurable: true, value: MatchWorker });
const storage = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) } });
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { locks: { request: (_name: string, run: () => unknown) => Promise.resolve(run()) } } });

class Runtime {
  readonly input = new Set<(event: any) => void>();
  readonly output = new Set<(event: any) => void>();
  sent: Array<{ data: string; origin: string; attempt: number; paneId?: string }> = [];
  transfer = undefined;
  snapshot: any;
  readonly sessionId: string;
  constructor(sessionId: string) { this.sessionId = sessionId; this.snapshot = { sessionId, host: { id: "host", name: sessionId, group: "test" }, attempt: 1, status: "connected" }; }
  getSnapshot = () => this.snapshot;
  onInput = (listener: (event: any) => void) => { this.input.add(listener); return () => this.input.delete(listener); };
  onOutput = (listener: (event: any) => void) => { this.output.add(listener); return () => this.output.delete(listener); };
  sendInput(data: string, origin: string, attempt: number, paneId?: string) { if (attempt !== this.snapshot.attempt || this.snapshot.status !== "connected") return false; this.sent.push({ data, origin, attempt, ...(paneId ? { paneId } : {}) }); return true; }
  hasPane(paneId: string) { return !!this.snapshot.tmux?.panes.some((pane: any) => pane.id === paneId); }
  getActivePaneId() { return this.snapshot.tmux?.activePaneId; }
  sendPrepared(command: { text: string }, _execute?: boolean, paneId?: string) { this.sent.push({ data: command.text, origin: "command", attempt: this.snapshot.attempt, ...(paneId ? { paneId } : {}) }); }
  emitInput(data: string, origin = "input", attempt = 1) { for (const callback of this.input) callback({ data, origin, attempt }); }
  emitOutput(text: string, paneId?: string) { for (const callback of this.output) callback({ text, attempt: this.snapshot.attempt, paneId }); }
}
class Manager {
  runtimes = [new Runtime("one"), new Runtime("two")];
  listeners = new Set<() => void>();
  get = (id: string) => this.runtimes.find(runtime => runtime.sessionId === id);
  getSnapshot = () => this.runtimes.map(runtime => runtime.snapshot);
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => this.listeners.delete(listener); };
  publish() { for (const listener of this.listeners) listener(); }
}
const rule = (change: Partial<TriggerRule> = {}): TriggerRule => ({ id: "rule", name: "错误", pattern: "ERROR", regex: false, hostId: "", enabled: true, action: "notice", value: "命中", arguments: [], cooldown: 1000, maxHits: 3, ...change });
const settle = () => new Promise(resolve => setTimeout(resolve, 15));
function setup() { storage.clear(); const manager = new Manager(); const workflow = new TerminalWorkflow(manager as any); return { manager, workflow, one: manager.runtimes[0], two: manager.runtimes[1] }; }

test("VT matching strips split CSI and private metadata without joining their contents", () => {
  const stream = new TriggerTextStream();
  assert.equal(stream.feed("a\x1b[3"), "a");
  assert.equal(stream.feed("1mER\x1b]777;ERROR"), "ER");
  assert.equal(stream.feed("\x1b\\ROR\r\n"), "ROR\r\n");
});
test("broadcast retains Unicode intent and excludes machine sources and stale attempts", () => {
  const { workflow, one, two, manager } = setup();
  workflow.selectTarget("one", true); workflow.selectTarget("two", true); workflow.setBroadcast(true);
  one.emitInput("中文😀"); one.emitInput("粘贴\r", "paste");
  for (const origin of ["protocol", "mouse", "transfer", "broadcast", "trigger", "tmux", "command"]) one.emitInput("hidden", origin);
  one.emitInput("stale", "input", 0);
  for (const origin of ["input", "paste"]) {
    for (const callback of one.input) callback({ data: "LocalCommand input drained after readiness", origin, attempt: 1, localCommandOnly: true });
  }
  assert.deepEqual(two.sent.map(item => item.data), ["中文😀", "粘贴\r"]);
  two.snapshot = { ...two.snapshot, attempt: 2 }; manager.publish();
  assert.equal(workflow.getSnapshot().broadcast, false);
  assert.deepEqual(workflow.getSnapshot().targets.map(item => item.sessionId), ["one"]);
  workflow.dispose();
});
test("enabling and editing rules establish a fresh stream baseline", async () => {
  const { workflow, one } = setup();
  await workflow.saveRule(rule());
  one.emitOutput("old ERROR"); workflow.setTriggersEnabled(true); one.emitOutput("x"); await settle();
  assert.equal(workflow.getSnapshot().hits.rule, undefined);
  one.emitOutput("ER"); one.emitOutput("\x1b[31mROR"); await settle();
  assert.equal(workflow.getSnapshot().hits.rule, 1);
  await workflow.saveRule(rule({ value: "编辑后" })); one.emitOutput("y"); await settle();
  assert.equal(workflow.getSnapshot().hits.rule, 1);
  workflow.dispose();
});
test("matches are ordered by stream position and every rule receives its own budget", async () => {
  const { workflow } = setup();
  const worker = new MatchWorker(null, null);
  const result = await new Promise<any>(resolve => { worker.onmessage = event => resolve(event.data); worker.postMessage({ id: 1, text: "EARLY LATE", rules: [rule({ id: "later", pattern: "LATE" }), rule({ id: "earlier", pattern: "EARLY" })] }); });
  assert.deepEqual(result.matches.map((match: any) => match.ruleId), ["earlier", "later"]);
  const overflow = await new Promise<any>(resolve => { worker.onmessage = event => resolve(event.data); worker.postMessage({ id: 2, text: "a".repeat(1000) + "ERROR", rules: [rule({ id: "flood", pattern: "a" }), rule()] }); });
  assert.equal(overflow.matches.some((match: any) => match.ruleId === "rule"), true);
  assert.match(overflow.errors[0].message, /256/u);
  workflow.dispose();
});
test("trigger hits remain bounded across enable toggles and stopped attempts", async () => {
  const { workflow, one, manager } = setup();
  await workflow.saveRule(rule({ action: "send", value: "echo handled\r", maxHits: 1 }));
  workflow.setTriggersEnabled(true); one.emitOutput("ERROR"); await settle();
  assert.equal(one.sent.length, 1);
  workflow.setTriggersEnabled(false); workflow.setTriggersEnabled(true); one.emitOutput("ERROR"); await settle();
  assert.equal(one.sent.length, 1);
  one.snapshot = { ...one.snapshot, status: "disconnected" }; manager.publish(); one.emitOutput("ERROR"); await settle();
  assert.equal(one.sent.length, 1);
  workflow.dispose();
});
test("trigger rules reject malformed argv, unbounded regex and relative local programs", () => {
  validateTriggerRule(rule({ parameterValues: { path: "a b" } }));
  for (const invalid of [rule({ cooldown: 0 }), rule({ maxHits: 101 }), rule({ regex: true, pattern: "[" }), rule({ action: "program", value: "relative.exe" }), rule({ parameterValues: JSON.parse('{"__proto__":"x"}') })]) assert.throws(() => validateTriggerRule(invalid));
});
test("Shell directory following accepts absolute paths and preserves attempt identity", () => {
  assert.equal(validShellDirectory("/home/test/中文"), true); assert.equal(validShellDirectory("C:/Users/test"), true);
  assert.equal(validShellDirectory("../relative"), false); assert.equal(validShellDirectory("/tmp/\n\t"), true); assert.equal(validShellDirectory("/tmp/\0"), false);
  const source = { sessionId: "one", hostId: "host", attempt: 1, channelId: "2", transportId: "transport", epoch: "epoch", cwd: "/tmp" };
  assert.notEqual(shellDirectoryBinding(source), shellDirectoryBinding({ ...source, attempt: 2 }));
});

test("C1 controls and DCS BEL contents stay outside trigger text", () => {
  const stream = new TriggerTextStream();
  assert.equal(stream.feed("a\u009dERROR"), "a");
  assert.equal(stream.feed("still hidden\u009cb\u009b31"), "b");
  assert.equal(stream.feed("mc\u0090ERROR\u0007still hidden"), "c");
  assert.equal(stream.feed("\u009cd"), "d");
});

test("tmux trigger streams remain pane-bound and actions return to their original pane", async () => {
  const { workflow, one, manager } = setup();
  one.snapshot.tmux = { activePaneId: "%2", panes: [{ id: "%1" }, { id: "%2" }] }; manager.publish();
  await workflow.saveRule(rule({ action: "send", value: "handled\r" })); workflow.setTriggersEnabled(true);
  one.emitOutput("ER", "%1"); one.emitOutput("ROR", "%2"); await settle();
  assert.equal(one.sent.length, 0);
  one.emitOutput("ROR", "%1"); await settle();
  assert.equal(one.sent.length, 1); assert.equal(one.sent[0].paneId, "%1");
  workflow.dispose();
});
test("temporary command parameters cannot move between sessions or survive reconnect", async () => {
  const { workflow, one, two, manager } = setup();
  const received: Array<Record<string, string>> = [];
  workflow.setCommandResolver((_rule, _runtime, secrets) => { received.push({ ...secrets }); return { text: "safe", redactedText: "safe", secretValues: [] }; });
  await workflow.saveRule(rule({ action: "command", value: "saved" }));
  workflow.setRuleSecrets("rule", one.sessionId, 1, { token: "temporary" }, "definition"); workflow.setTriggersEnabled(true);
  two.emitOutput("ERROR"); await settle(); assert.deepEqual(received[0], {});
  one.snapshot = { ...one.snapshot, attempt: 2 }; manager.publish();
  one.emitOutput("ERROR"); await settle(); assert.deepEqual(received[1], {});
  assert.throws(() => workflow.setRuleSecrets("rule", one.sessionId, 1, { token: "old" }));
  workflow.dispose();
});

test("split ANSI charset and alignment intermediates stay outside trigger text", () => {
  const stream = new TriggerTextStream();
  assert.equal(stream.feed("a\x1b("), "a");
  assert.equal(stream.feed("0b\x1b#"), "b");
  assert.equal(stream.feed("8c\x1b%"), "c");
  assert.equal(stream.feed("Gd"), "d");
});

test("disabled triggers bypass TriggerTextStream completely and match cleanly after dynamic enablement", async () => {
  const { workflow, one, two } = setup();
  await workflow.saveRule(rule());
  assert.equal(workflow.getSnapshot().triggersEnabled, false);

  const originalFeed = TriggerTextStream.prototype.feed;
  let feedCalls = 0;
  TriggerTextStream.prototype.feed = function (...args) {
    feedCalls++;
    return originalFeed.apply(this, args);
  };

  try {
    for (let i = 0; i < 200; i++) {
      one.emitOutput(`\x1b[32mchunk-${i}\x1b[0m pre-enable ERROR line\r\n`);
      two.emitOutput(`plain high-throughput output ${i} ERROR\r\n`);
    }
    await settle();
    assert.equal(feedCalls, 0);
    assert.equal(workflow.getSnapshot().hits.rule, undefined);

    workflow.setTriggersEnabled(true);
    one.emitOutput("safe baseline\r\n");
    await settle();
    assert.equal(workflow.getSnapshot().hits.rule, undefined);

    const callsBeforeMatch = feedCalls;
    one.emitOutput("\x1b[31mER");
    one.emitOutput("ROR\x1b[0m\r\n");
    await settle();
    assert.equal(feedCalls - callsBeforeMatch, 2);
    assert.equal(workflow.getSnapshot().hits.rule, 1);
  } finally {
    TriggerTextStream.prototype.feed = originalFeed;
    workflow.dispose();
  }
});
