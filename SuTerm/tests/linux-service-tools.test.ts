import assert from "node:assert/strict";
import { test } from "node:test";
import {
  actionForLinuxServiceRow, applyLinuxServiceAction, followLinuxServiceLog, linuxServiceActionCommand, linuxServiceCommand,
  linuxServiceActions, linuxServiceOutputLimit, linuxServiceTarget, LinuxServiceTargetChangedError,
  measureSshCommandResponse, parseLinuxServiceRows, readLinuxServiceList, readLinuxServiceLog,
} from "../src/linux-service-tools.ts";
import type { ToolEvent, ToolJobManager } from "../src/tool-runtime.ts";

const host = { id: "vps", name: "Linux", address: "192.0.2.5", port: 22, user: "tester", group: "test", note: "" };
const target = linuxServiceTarget({ ...host, targetRevision: "host-config" }, null, "global-config");
const containerId = "a".repeat(64);
const systemdRow = "  ssh.service loaded active running OpenSSH server\n";
const dockerRow = JSON.stringify({ ID: containerId, Names: "worker", Image: "library/worker:1", State: "running", Status: "Up 6 minutes (healthy)" });

function toolFixture() {
  let options: Parameters<ToolJobManager["startExec"]>[2];
  let sequence = 0;
  const cancelled: string[] = [];
  const send = (event: ToolEvent) => options.onEvent!(event);
  const output = (data: string | Uint8Array, stream: "stdout" | "stderr" = "stdout") => {
    send({ type: "output", stream, sequence: ++sequence, data: [...(typeof data === "string" ? new TextEncoder().encode(data) : data)] });
  };
  return {
    cancelled, send, output,
    tools: {
      startExec(actual: typeof host, key: string | null, request: typeof options) {
        assert.equal(actual.id, host.id);
        assert.equal(key, null);
        options = request;
      },
      cancel(id: string) { cancelled.push(id); },
    },
    get options() { return options; },
    marker(control: string) { return `SUTERM_HOST_SERVICES_V1_${options.id}\t${control}\n`; },
    frame(body: string) { return `Host banner\n${this.marker("begin")}${body}\n${this.marker("end")}`; },
    authenticate(securityContext?: string) { send({ type: "transport", transportId: "transport", epoch: "epoch", channelId: 1, pid: 10, securityContext, effectiveConfig: {} }); },
    finish(exitCode = 0) { send({ type: "finished", reason: "completed", exitCode, message: "" }); },
  };
}

test("read-only commands bound the SSH operation and accept exact service or container identifiers", () => {
  assert.match(linuxServiceCommand("systemd", "fixture"), /timeout -k 2s 12s systemctl list-units --type=service --all/u);
  assert.match(linuxServiceCommand("systemd", "fixture", String.raw`worker@var-lib\x2dtest.service`), /journalctl .*--lines=100 .*--unit=worker@var-lib\\x2dtest\.service/u);
  assert.match(linuxServiceCommand("docker", "fixture"), /docker container ls --all --no-trunc --format/u);
  assert.match(linuxServiceCommand("docker", "fixture", containerId), new RegExp(`docker container logs --timestamps --tail 100 -- .*${containerId}`, "u"));
  assert.throws(() => linuxServiceCommand("systemd", "fixture", "*.service"), /标识无效/u);
  assert.throws(() => linuxServiceCommand("systemd", "fixture", "$(touch file).service"), /标识无效/u);
  assert.throws(() => linuxServiceCommand("docker", "fixture", "worker"), /标识无效/u);
  assert.throws(() => linuxServiceCommand("docker", "test'"), /标识无效/u);
});

test("systemd and Docker listings retain stable keys, visible status and a bound on rows", () => {
  assert.deepEqual(parseLinuxServiceRows("systemd", systemdRow).rows, [
    { id: "ssh.service", name: "ssh.service", state: "active", detail: "loaded · running", description: "OpenSSH server", loadState: "loaded" },
  ]);
  assert.deepEqual(parseLinuxServiceRows("docker", dockerRow).rows, [
    { id: containerId, name: "worker", state: "running", detail: "Up 6 minutes (healthy)", description: "library/worker:1" },
  ]);
  const oldDocker = JSON.stringify({ ...JSON.parse(dockerRow), State: undefined, Status: "Up 10 minutes (Paused)" });
  assert.equal(parseLinuxServiceRows("docker", oldDocker).rows[0].state, "paused");
  assert.deepEqual(parseLinuxServiceRows("systemd", ""), { rows: [], limited: false });
  const limited = parseLinuxServiceRows("systemd", Array.from({ length: 170 }, (_, index) => `test-${index}.service loaded inactive dead`).join("\n"));
  assert.equal(limited.limited, true);
  assert.equal(limited.rows.length, 150);
  assert.throws(() => parseLinuxServiceRows("systemd", `${systemdRow}${systemdRow}`), /格式无效/u);
  assert.throws(() => parseLinuxServiceRows("docker", '{"ID":"-a"}'), /格式无效/u);
});

test("SSH target identity covers account and overrides, while display names do not invalidate data", () => {
  assert.equal(linuxServiceTarget({ ...target.host, name: "renamed" }, null).fingerprint, target.fingerprint);
  for (const changed of [{ user: "other" }, { useConfigUser: true as const }, { configTarget: "custom" }, { useLocalProxy: true }, { targetRevision: "changed" }]) {
    assert.notEqual(linuxServiceTarget({ ...target.host, ...changed }, null).fingerprint, target.fingerprint);
  }
  assert.equal(linuxServiceTarget({ ...host, auth: "default" }, null, "fallback").configRevision, "fallback");
  assert.equal(linuxServiceTarget({ ...host, auth: "common" }, "key", "unused").configRevision, undefined);
  assert.throws(() => linuxServiceTarget({ ...host, auth: "common" }, null), /通用私钥/u);
});

test("list and log reads share authenticated SSH context and decode bounded output packets", async () => {
  const job = toolFixture();
  const signal = new AbortController().signal;
  const reading = readLinuxServiceList(job.tools, target, "systemd", signal);
  assert.equal(job.options.owner, "linux-services");
  assert.equal(job.options.expectedConfigRevision, "host-config");
  assert.equal(job.options.timeoutMs, 35_000);
  job.authenticate("context-one");
  job.output(job.frame(systemdRow));
  job.finish();
  const result = await reading;
  assert.equal(result.securityContext, "context-one");

  const log = readLinuxServiceLog(job.tools, target, "systemd", result.rows[0].id, result.securityContext, signal);
  assert.equal(job.options.expectedSecurityContext, "context-one");
  job.authenticate("context-one");
  const raw = new TextEncoder().encode(job.frame("日志\nlast line without newline\u001b"));
  const split = raw.indexOf(230) + 1;
  assert.ok(split > 1);
  job.output(raw.slice(0, split));
  job.output(raw.slice(split));
  job.output("Hint: not seeing messages from other users.\n", "stderr");
  job.finish();
  assert.deepEqual(await log, { text: "日志\nlast line without newline\\u{1b}", diagnostic: "Hint: not seeing messages from other users." });

  const changed = readLinuxServiceLog(job.tools, target, "systemd", "ssh.service", "context-one", signal);
  job.authenticate("context-two");
  await assert.rejects(changed, LinuxServiceTargetChangedError);
  assert.ok(job.cancelled.includes(job.options.id));
});

test("empty logs, permission failures, missing tools and incomplete frames remain distinguishable", async () => {
  const job = toolFixture();
  const signal = new AbortController().signal;
  const empty = readLinuxServiceLog(job.tools, target, "systemd", "ssh.service", "ctx", signal);
  job.authenticate("ctx");
  job.output(job.frame("-- No entries --\n"));
  job.finish();
  assert.deepEqual(await empty, { text: "", diagnostic: "" });

  const permission = readLinuxServiceLog(job.tools, target, "docker", containerId, "ctx", signal);
  job.authenticate("ctx");
  job.output(`${job.marker("begin")}permission denied while attempting to connect to the Docker daemon socket`);
  job.finish(1);
  await assert.rejects(permission, /当前 SSH 账户无权读取 Docker 日志/u);

  const missing = readLinuxServiceList(job.tools, target, "docker", signal);
  job.authenticate("ctx");
  job.output(job.marker("begin") + job.marker("command-missing"));
  job.finish();
  await assert.rejects(missing, /找不到 docker/u);

  const broken = readLinuxServiceList(job.tools, target, "systemd", signal);
  job.authenticate("ctx");
  job.output(job.marker("begin") + systemdRow);
  job.finish();
  await assert.rejects(broken, /未收到完整/u);

  const unverified = readLinuxServiceList(job.tools, target, "systemd", signal);
  job.output(job.frame(systemdRow));
  job.finish();
  await assert.rejects(unverified, /无法核实/u);
});

test("cancelling a read releases its job and oversized output is rejected without partial records", async () => {
  const job = toolFixture();
  const controller = new AbortController();
  const cancelled = readLinuxServiceList(job.tools, target, "systemd", controller.signal);
  const cancelledId = job.options.id;
  controller.abort();
  job.finish();
  await assert.rejects(cancelled, { name: "AbortError" });

  const large = readLinuxServiceList(job.tools, target, "docker", new AbortController().signal);
  job.output(new Uint8Array(linuxServiceOutputLimit + 1));
  await assert.rejects(large, /读取上限/u);
  assert.deepEqual(job.cancelled, [cancelledId, job.options.id]);
});

test("SSH response uses the current authenticated target and requires a successful marker", async () => {
  const job = toolFixture();
  const signal = new AbortController().signal;
  const response = measureSshCommandResponse(job.tools, target, signal);
  assert.match(job.options.command, /^printf .*SUTERM_SSH_RESPONSE/u);
  assert.equal(job.options.expectedConfigRevision, "host-config");
  job.authenticate("context");
  job.output(job.frame("SUTERM_SSH_RESPONSE"));
  job.finish();
  const measured = await response;
  assert.ok(Number.isFinite(measured.milliseconds) && measured.milliseconds >= 0);
  assert.equal(measured.securityContext, "context");

  const badMarker = measureSshCommandResponse(job.tools, target, signal);
  job.authenticate("context");
  job.output(job.frame("different"));
  job.finish();
  await assert.rejects(badMarker, /未收到有效的 SSH 响应标记/u);

  const failed = measureSshCommandResponse(job.tools, target, signal);
  job.authenticate("context");
  job.output(job.frame("SUTERM_SSH_RESPONSE"));
  job.finish(1);
  await assert.rejects(failed, /远程读取失败/u);
});

test("bounded log snapshots preserve repeated lines and mark missing overlap", () => {
  const previous = { text: "old\ntwice\ntwice\n", diagnostic: "" };
  const displayed = { ...previous, gap: false, limited: false };
  const latest = { text: "twice\ntwice\nnew\n", diagnostic: "" };
  const append = followLinuxServiceLog(displayed, previous, latest);
  assert.deepEqual(append, { text: "old\ntwice\ntwice\nnew", diagnostic: "", gap: false, limited: false });
  assert.deepEqual(followLinuxServiceLog(append, latest, latest), append);
  const gap = followLinuxServiceLog(append, latest, { text: "different\n", diagnostic: "rotated" });
  assert.deepEqual(gap, { text: "old\ntwice\ntwice\nnew\ndifferent", diagnostic: "rotated", gap: true, limited: false });
  const long = followLinuxServiceLog(gap, { text: "different", diagnostic: "" },
    { text: `different\n${"bounded\n".repeat(1500)}`, diagnostic: "" });
  assert.equal(long.text.split("\n").length, 1000);
  assert.equal(long.limited, true);
});

test("action commands inspect exact target and stable state before changing it and inspect it afterward", () => {
  const unit = parseLinuxServiceRows("systemd", systemdRow).rows[0];
  const container = parseLinuxServiceRows("docker", dockerRow).rows[0];
  assert.equal(actionForLinuxServiceRow("systemd", unit), "stop");
  assert.equal(actionForLinuxServiceRow("systemd", { ...unit, state: "failed" }), "start");
  assert.equal(actionForLinuxServiceRow("systemd", { ...unit, loadState: "masked" }), undefined);
  assert.equal(actionForLinuxServiceRow("docker", { ...container, state: "created" }), "start");
  assert.equal(actionForLinuxServiceRow("docker", { ...container, state: "restarting" }), undefined);

  const unitCommand = linuxServiceActionCommand("systemd", "fixture", unit, "stop");
  assert.match(linuxServiceActionCommand("systemd", "fixture", unit, "restart"), /try-restart -- "\$unit"/u);
  assert.match(linuxServiceActionCommand("docker", "fixture", container, "restart"), /container restart --time 10 -- "\$container"/u);
  assert.throws(() => linuxServiceActionCommand("docker", "fixture", { ...container, state: "exited" }, "restart"), /状态与列表不同/u);
  assert.match(unitCommand, /systemctl .* show -p Id -p LoadState -p ActiveState -- "\$unit"/u);
  assert.match(unitCommand, /Id=\$unit.*ActiveState=active.*target-changed/u);
  assert.ok(unitCommand.indexOf("target-changed") < unitCommand.indexOf('stop -- "$unit"'));
  assert.match(unitCommand, /--no-ask-password stop -- "\$unit"[^\n]*\ninspect/u);

  const dockerCommand = linuxServiceActionCommand("docker", "fixture", container, "stop");
  assert.match(dockerCommand, /docker container inspect --format .*\{\{\.Id\}\}.*\{\{\.State\.Status\}\}/u);
  assert.ok(dockerCommand.indexOf("target-changed") < dockerCommand.indexOf('stop --time 10 -- "$container"'));
  assert.match(dockerCommand, /docker container stop --time 10 -- "\$container"[^\n]*\ninspect/u);
  assert.doesNotMatch(dockerCommand + unitCommand, /sudo|systemctl restart|docker kill/u);
  assert.throws(() => linuxServiceActionCommand("systemd", "fixture", { ...unit, id: "$(true).service" }, "stop"), /目标已改变/u);
  assert.throws(() => linuxServiceActionCommand("docker", "fixture", { ...container, id: container.name }, "stop"), /目标已改变/u);
  assert.throws(() => linuxServiceActionCommand("docker", "fixture", container, "start"), /状态与列表不同/u);
});

test("action completion requires authenticated state for the selected row, and uncertainty requests a refresh", async () => {
  const job = toolFixture();
  const signal = new AbortController().signal;
  const unit = parseLinuxServiceRows("systemd", systemdRow).rows[0];
  const stop = applyLinuxServiceAction(job.tools, target, "systemd", unit, "stop", "known", signal);
  assert.equal(job.options.expectedSecurityContext, "known");
  assert.equal(job.options.expectedConfigRevision, "host-config");
  assert.equal(job.options.timeoutMs, 60_000);
  job.authenticate("known");
  job.output(job.frame("Id=ssh.service\nActiveState=inactive\nLoadState=loaded\n"));
  job.finish();
  assert.deepEqual(await stop, { state: "inactive", diagnostic: "" });

  const stale = applyLinuxServiceAction(job.tools, target, "systemd", unit, "stop", "known", signal);
  job.authenticate("known");
  job.output(job.marker("begin") + job.marker("target-changed"));
  job.finish();
  await assert.rejects(stale, /操作未执行。请刷新列表/u);

  const timeout = applyLinuxServiceAction(job.tools, target, "systemd", unit, "stop", "known", signal);
  job.authenticate("known");
  job.send({ type: "finished", reason: "timedOut", exitCode: null, message: "" });
  await assert.rejects(timeout, /远程操作超时。\n请刷新列表核对当前状态/u);

  const container = parseLinuxServiceRows("docker", dockerRow).rows[0];
  const wrongTarget = applyLinuxServiceAction(job.tools, target, "docker", container, "stop", "known", signal);
  job.authenticate("known");
  job.output(job.frame(`${"b".repeat(64)}\texited\n`));
  job.finish();
  await assert.rejects(wrongTarget, /无法核实操作后的目标状态。\n请刷新列表核对当前状态/u);

  const changedContext = applyLinuxServiceAction(job.tools, target, "docker", container, "stop", "known", signal);
  job.send({ type: "finished", reason: "failed", exitCode: null, message: "[SUTERM_SECURITY_CONTEXT_CHANGED] fixture" });
  await assert.rejects(changedContext, LinuxServiceTargetChangedError);
});

test("action feedback survives subscribers, times out safely, and expires", async context => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const job = toolFixture();
  const tracker = linuxServiceActions(job.tools);
  const unit = parseLinuxServiceRows("systemd", systemdRow).rows[0];
  const unsubscribe = tracker.subscribe(() => {});
  assert.equal(tracker.start(target, "systemd", unit, "stop", "known"), true);
  const actionId = job.options.id;
  unsubscribe();

  assert.equal(linuxServiceActions(job.tools).get(target.fingerprint)?.status, "running");
  assert.equal(tracker.start(target, "systemd", unit, "stop", "known"), false);
  assert.equal(job.options.id, actionId);
  tracker.reconcile(target.fingerprint, "known", "systemd");
  assert.equal(tracker.get(target.fingerprint)?.status, "running");

  context.mock.timers.tick(65_000);
  await new Promise<void>(resolve => setImmediate(resolve));
  const feedback = tracker.get(target.fingerprint);
  assert.equal(feedback?.status, "failed");
  assert.match(feedback?.status === "failed" ? feedback.error : "", /请刷新列表核对当前状态/u);
  assert.deepEqual(job.cancelled, [actionId]);
  tracker.reconcile(target.fingerprint, "known", "docker");
  assert.equal(tracker.get(target.fingerprint), feedback);
  context.mock.timers.tick(5 * 60_000);
  assert.equal(tracker.get(target.fingerprint), undefined);
});
