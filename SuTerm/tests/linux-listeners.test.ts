import assert from "node:assert/strict";
import { test } from "node:test";
import { discoverLinuxListeners, linuxListenersCommand, listenerDiscoveryTarget, parseLinuxListeners } from "../src/linux-listeners.ts";
import type { ToolEvent, ToolJobManager } from "../src/tool-runtime.ts";

const id = "fixture-listeners";
const mark = (control: string) => `SUTERM_LISTENERS_V1_${id}\t${control}`;
const ss = (ipv4: string[], ipv6: string[] = []) => [mark("begin"), mark("ss4"), ...ipv4, mark("ss6"), ...ipv6, mark("end"), ""].join("\n");
const host = { id: "host", name: "Linux", address: "127.0.0.1", port: 22, user: "test", group: "test", note: "" };

test("IPv4 and IPv6 listener discovery keeps concrete addresses and maps wildcards to family loopback", () => {
  const parsed = parseLinuxListeners(ss([
    'LISTEN 0 128 127.0.0.2:8080 0.0.0.0:* users:(("node",pid=51,fd=18))',
    'LISTEN 0 128 127.0.0.2:8080 0.0.0.0:* users:(("python3",pid=52,fd=18))',
    "tcp LISTEN 0 64 192.0.2.3:5432 0.0.0.0:*",
    "LISTEN 0 128 *:22 0.0.0.0:*",
    "LISTEN 0 128 127.0.0.53%lo:53 0.0.0.0:*",
  ], [
    "LISTEN 0 128 *:443 *:*",
    "LISTEN 0 100 [::1]:6379 [::]:*",
    "LISTEN 0 100 [2001:DB8::1]:9999 [::]:*",
    "LISTEN 0 100 [fe80::1%eth0]:9998 [::]:*",
  ]), id);
  assert.deepEqual(parsed.listeners.map(({ endpoint, target, processes }) => [endpoint, target, processes]), [
    ["0.0.0.0:22", "127.0.0.1", []], ["127.0.0.53%lo:53", null, []], ["[::]:443", "::1", []],
    ["192.0.2.3:5432", "192.0.2.3", []], ["[::1]:6379", "::1", []],
    ["127.0.0.2:8080", "127.0.0.2", ["node", "python3"]], ["[fe80::1%eth0]:9998", null, []], ["[2001:db8::1]:9999", "2001:db8::1", []],
  ]);
});

test("netstat fallback supersedes incomplete ss output and handles Linux bare IPv6", () => {
  const output = ["Shell login notice", mark("begin"), mark("ss4"), "LISTEN 0 20 not-a-listener", mark("ss6"), mark("netstat"),
    "Active Internet connections (only servers)", "Proto Recv-Q Send-Q Local Address Foreign Address State PID/Program name",
    "tcp 0 0 0.0.0.0:22 0.0.0.0:* LISTEN 55/sshd", "tcp6 0 0 :::443 :::* LISTEN -", "tcp6 0 0 ::1:3000 :::* LISTEN 10/node", mark("end"), ""].join("\r\n");
  assert.deepEqual(parseLinuxListeners(output, id).listeners.map(({ target }) => target), ["127.0.0.1", "::1", "::1"]);
});

test("wildcard forwarding cannot select a different socket that also listens at the corresponding loopback", () => {
  const { listeners } = parseLinuxListeners(ss([
    "LISTEN 0 80 0.0.0.0:443 0.0.0.0:*", "LISTEN 0 80 127.0.0.1:443 0.0.0.0:*",
  ], ["LISTEN 0 80 [::]:443 [::]:*", "LISTEN 0 80 [::1]:443 [::]:*"]), id);
  assert.equal(listeners.find(listener => listener.endpoint === "0.0.0.0:443")?.target, null);
  assert.equal(listeners.find(listener => listener.endpoint === "[::]:443")?.target, null);
  assert.equal(listeners.find(listener => listener.endpoint === "127.0.0.1:443")?.target, "127.0.0.1");
  assert.equal(listeners.find(listener => listener.endpoint === "[::1]:443")?.target, "::1");
});

test("missing tools, invalid frames and out-of-budget output are distinct from empty listeners", () => {
  assert.deepEqual(parseLinuxListeners(ss([]), id), { listeners: [], limited: false });
  assert.throws(() => parseLinuxListeners([mark("begin"), mark("missing")].join("\n"), id), /ss 和 netstat/u);
  assert.throws(() => parseLinuxListeners(ss(["LISTEN 0 128 127.0.0.1:65536 0.0.0.0:*"]), id), /完整/u);
  assert.throws(() => parseLinuxListeners(ss([]).replace(mark("end"), ""), id), /完整/u);
  assert.throws(() => parseLinuxListeners(ss([]), "different-attempt"), /完整/u);
  assert.throws(() => parseLinuxListeners("a".repeat(50000), id), /上限/u);
  const limited = parseLinuxListeners(ss(Array.from({ length: 130 }, (_, index) => `LISTEN 0 128 127.0.0.1:${1000 + index} 0.0.0.0:*`)), id);
  assert.equal(limited.limited, true);
  assert.equal(limited.listeners.length, 128);
  assert.throws(() => linuxListenersCommand("injected'"), /标识无效/u);
});

test("runtime uses an authenticated scoped exec and rejects output beyond its byte budget", async () => {
  let exec: Parameters<ToolJobManager["startExec"]>[2] | undefined;
  const cancels: string[] = [];
  const tools = { startExec(_host: typeof host, _key: string | null, options: NonNullable<typeof exec>) { exec = options; }, cancel(job: string) { cancels.push(job); } };
  const target = listenerDiscoveryTarget({ ...host, targetRevision: "test-scope" }, null, "config");
  const receive = (event: ToolEvent) => exec!.onEvent!(event);
  const result = discoverLinuxListeners(tools, target, id, new AbortController().signal);
  assert.equal(exec!.expectedConfigRevision, "test-scope");
  assert.equal(exec!.owner, "forward-discovery");
  receive({ type: "transport", channelId: 1, epoch: "first", transportId: "fixture", pid: 1, securityContext: "authenticated", effectiveConfig: {} });
  const rendered = new TextEncoder().encode(ss(["LISTEN 0 10 127.0.0.1:8080 0.0.0.0:*"]));
  receive({ type: "output", stream: "stdout", sequence: 1, data: [...rendered.slice(0, 26)] });
  receive({ type: "output", stream: "stdout", sequence: 2, data: [...rendered.slice(26)] });
  receive({ type: "finished", reason: "completed", exitCode: 0, message: "" });
  assert.equal((await result).securityContext, "authenticated");
  const overBudget = discoverLinuxListeners(tools, target, id, new AbortController().signal);
  receive({ type: "output", stream: "stdout", sequence: 1, data: Array(50 * 1024).fill(65) });
  await assert.rejects(overBudget, /上限/u);
  assert.deepEqual(cancels, [id]);
});
