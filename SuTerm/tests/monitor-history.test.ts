import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import ts from "typescript";
import { MonitorHistoryWriter, monitorIdentity, type MonitorHistoryRecord } from "../src/monitor-history.ts";

const host = { id: "host", name: "主机", address: "127.0.0.1", port: 22, user: "tester", group: "测试", note: "" };
const clock = Date.now();
function record(time: number): MonitorHistoryRecord {
  return { identity: "identity", hostId: "host", name: "主机", endpoint: "tester@127.0.0.1:22", time: clock + time,
    attempt: "attempt", boot: "boot", cpu: 50, memory: 25, networkRx: 10, networkTx: 20, diskUsed: 50, diskTotal: 100, gap: false };
}
test("monitor generations exclude display-only metadata and include connection inputs", () => {
  const identity = monitorIdentity(host, null, "config-1");
  assert.equal(identity, monitorIdentity({ ...host, name: "重命名", group: "另组", note: "说明" }, null, "config-1"));
  for (const changed of [{ ...host, address: "192.0.2.1" }, { ...host, user: "root" }, { ...host, port: 2222 }, { ...host, sshAlias: "alias" }]) {
    assert.notEqual(identity, monitorIdentity(changed, null, "config-1"));
  }
  assert.notEqual(identity, monitorIdentity(host, null, "config-2"));
  assert.notEqual(monitorIdentity({ ...host, auth: "common" }, "key-a"), monitorIdentity({ ...host, auth: "common" }, "key-b"));
});
test("the native monitor projection contains registered display components", async () => {
  const source = await readFile(new URL("../src/LinuxHostMonitor.tsx", import.meta.url), "utf8");
  const file = ts.createSourceFile("LinuxHostMonitor.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const registered = new Set(["Dialog", "Badge", "Button", "Notice", "Progress", "SelectField", "Tabs"]);
  function inspect(node: ts.Node) {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(file);
      if (/^[A-Z]/u.test(tag)) assert.ok(registered.has(tag), `Unregistered monitor projection component ${tag}`);
    }
    ts.forEachChild(node, inspect);
  }
  inspect(file);
  assert.match(source, /const historyContent = useMonitorHistoryView\(/u);
});
test("history flush drains bounded batches without including process frames", async () => {
  const batches: MonitorHistoryRecord[][] = [];
  const writer = new MonitorHistoryWriter(assert.fail, async batch => { batches.push([...batch]); });
  for (let index = 0; index < 100; index++) writer.append(record(index));
  await writer.flush();
  assert.deepEqual(batches.map(batch => batch.length), [32, 32, 32, 4]);
  assert.equal(batches.flat().length, 100);
  await writer.flush();
  assert.equal(batches.length, 4);
  writer.dispose();
});
test("failed persistence retains a bounded queue and marks overflow gaps", async () => {
  const messages: string[] = [];
  const batches: MonitorHistoryRecord[][] = [];
  const writer = new MonitorHistoryWriter(message => messages.push(message), async batch => { batches.push([...batch]); throw new Error("disk full"); });
  for (let index = 0; index < 300; index++) writer.append(record(index));
  await writer.flush();
  assert.equal(batches.length, 1);
  assert.equal(batches[0][0].time, batches[0][1].time - 1);
  assert.ok(messages.some(message => message.includes("队列已满")));
  assert.ok(messages.some(message => message.includes("disk full")));
  await writer.flush();
  assert.equal(batches.length, 1);
  writer.dispose();
});

test("discarding an entirely expired history queue allows later samples to persist", async () => {
  const messages: string[] = [];
  const batches: MonitorHistoryRecord[][] = [];
  const writer = new MonitorHistoryWriter(message => messages.push(message), async batch => { batches.push([...batch]); });
  try {
    writer.append(record(-86_400_001));
    await writer.flush();
    assert.equal(batches.length, 0);
    assert.ok(messages.some(message => message.includes("过期样本")));
    writer.append(record(0));
    await writer.flush();
    assert.equal(batches.length, 1);
    assert.equal(batches[0].length, 1);
    assert.equal(batches[0][0].time, clock);
    assert.equal(batches[0][0].gap, true);
  } finally {
    writer.dispose();
  }
});
