import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSessionInjection, createShellBinding, parseShellCapabilities, ShellIntegrationSession } from "../src/shell-integration.ts";
import { buildShellInstallPlan, parseShellInstallRead, shellInstallApplyCommand, updateShellProfile } from "../src/shell-installation.ts";

const binding = createShellBinding({ hostId: "host", channelId: "channel", attempt: "attempt" });
function frame(sequence: number, kind: string, text: string, token = binding.token) { return `suterm;1;${token};${binding.generation};${sequence};${kind};${Buffer.from(text).toString("base64")}`; }
test("private shell metadata is token, generation, channel-attempt and sequence isolated", () => {
  const session = new ShellIntegrationSession(binding); const events: unknown[] = []; session.onEvent(event => events.push(event));
  assert.equal(session.acceptOsc(frame(1, "ready", "bash 5.2")), true);
  assert.equal(session.acceptOsc(frame(1, "command", "old")), false);
  assert.equal(session.acceptOsc(frame(2, "cwd", "/tmp/目录")), true);
  assert.equal(session.acceptOsc(frame(3, "finished", "1")), true);
  assert.equal(session.acceptOsc(frame(4, "command", "forged", "0".repeat(32))), false);
  const next = new ShellIntegrationSession(createShellBinding({ ...binding, attempt: "next" }));
  assert.equal(next.acceptOsc(frame(5, "command", "late")), false);
  assert.equal(session.getSnapshot().cwd, "/tmp/目录"); assert.equal(events.length, 3);
  session.dispose(); assert.equal(session.acceptOsc(frame(6, "ready", "late")), false);
});
test("malformed, over-budget and NUL-bearing metadata never updates cwd", () => {
  const session = new ShellIntegrationSession(binding);
  for (const frame of ["suterm;1;short", "x".repeat(100_001)]) assert.equal(session.acceptOsc(frame), false);
  assert.equal(session.acceptOsc(frame(1, "cwd", "/tmp\0escape")), false);
  assert.equal(session.acceptOsc(frame(2, "finished", "NaN")), false);
  assert.equal(session.acceptOsc(frame(3, "command-unavailable", "filtered")), true);
  assert.equal(session.getSnapshot().cwd, "");
});
test("Readline edit metadata requires an authenticated Bash prompt phase and rejects redraws", () => {
  const session = new ShellIntegrationSession(binding);
  const edits: number[] = [];
  session.onEvent(event => { if (event.kind === "edit") edits.push(event.sequence); });
  assert.equal(session.acceptOsc(frame(1, "edit", "readline-column")), false);
  assert.ok(session.acceptOsc(frame(1, "ready", "bash 5.2")));
  assert.equal(session.acceptOsc(frame(2, "edit", "readline-column")), false);
  assert.ok(session.acceptOsc(frame(2, "prompt", "")));
  assert.equal(session.acceptOsc(frame(3, "edit", "readline-column", "0".repeat(32))), false);
  assert.equal(session.acceptOsc(frame(3, "edit", "some text")), false);
  assert.ok(session.acceptOsc(frame(3, "edit", "readline-column")));
  assert.equal(session.acceptOsc(frame(3, "edit", "readline-column")), false);
  assert.deepEqual(edits, [3]);
  assert.equal(session.getSnapshot().lastCommand, "");
});
test("cwd metadata retains legal POSIX newline and tab path characters", () => {
  const session = new ShellIntegrationSession(binding); const cwd = "/tmp/line\nwith\ttab";
  assert.ok(session.acceptOsc(frame(1, "cwd", cwd))); assert.equal(session.getSnapshot().cwd, cwd);
});
test("legacy metadata declares its own encoding independently from terminal text", () => {
  const session = new ShellIntegrationSession(binding);
  const bytes = Buffer.from([0xd6, 0xd0, 0xce, 0xc4]);
  const command = Buffer.concat([Buffer.from("echo '"), bytes, Buffer.from("'")]).toString("base64");
  const cwd = Buffer.concat([Buffer.from("/tmp/"), bytes]).toString("base64");
  assert.ok(session.acceptOsc(`suterm;2;${binding.token};${binding.generation};1;command;GBK;${command}`));
  assert.ok(session.acceptOsc(`suterm;2;${binding.token};${binding.generation};2;cwd;CP936;${cwd}`));
  assert.equal(session.getSnapshot().lastCommand, "echo '中文'"); assert.equal(session.getSnapshot().cwd, "/tmp/中文");
  assert.equal(session.acceptOsc(`suterm;2;${binding.token};${binding.generation};3;command;UTF-7;${command}`), false);
  assert.ok(buildSessionInjection("bash", binding, "true", { metadataEncoding: "GBK" }).includes("SUTERM_METADATA_ENCODING='gbk'"));
});
test("capabilities and explicit injection do not rely on accepted SSH environment variables", () => {
  assert.equal(parseShellCapabilities("SUTERM_SHELL\tbash\t5.2").filter(shell => shell.available).length, 1);
  for (const shell of ["bash", "zsh", "fish", "nushell", "powershell"] as const) {
    const command = buildSessionInjection(shell, binding, "echo ready\n");
    assert.ok(command.includes(binding.token)); assert.ok(command.includes(binding.generation)); assert.ok(command.endsWith("\r"));
  }
  assert.ok(buildSessionInjection("bash", binding, "true").includes("SUTERM_CAPTURE_ALL='0'"));
});
test("install upgrade and uninstall retain profile bytes, BOM and newline style", () => {
  for (const original of ["", "export X=1", "export X=1\n", "\uFEFF# 原文\r\nexport X=1\r\n", "# 原文\r\nexport X=1"]) {
    const installed = updateShellProfile(original, "source hook");
    const upgraded = updateShellProfile(installed, "source next-hook");
    assert.ok(upgraded.includes("source next-hook"));
    assert.equal(updateShellProfile(upgraded, null), original);
    assert.equal(updateShellProfile(installed, "source hook"), installed);
  }
  assert.throws(() => updateShellProfile("# >>> SuTerm shell integration v1 >>>\nmissing", "source x"), /冲突/u);
});
test("remote install plans preserve originals, reject foreign hooks and bind safe paths", () => {
  const path = ".local/share/suterm/shell-v1/bash.sh";
  const files = { ".bashrc": "# original\n", ".bash_profile": null, [path]: null };
  const plan = buildShellInstallPlan("bash", "install", files, "# hook\n");
  assert.equal(plan.files[1].original, "# original\n"); assert.ok(shellInstallApplyCommand(plan).startsWith("python3 -c "));
  assert.throws(() => buildShellInstallPlan("bash", "install", { ...files, [path]: "foreign" }, "hook"), /其他来源/u);
  assert.throws(() => shellInstallApplyCommand({ ...plan, files: [{ path: "../escape", original: null, replacement: "x" }] }), /路径/u);
  assert.throws(() => parseShellInstallRead(JSON.stringify({ version: 1, files: { "../escape": null } })), /路径/u);
  const bom = "\uFEFF# comment\r\n";
  assert.equal(parseShellInstallRead(JSON.stringify({ version: 1, files: { ".bashrc": Buffer.from(bom).toString("base64") } })).files[".bashrc"], bom);
});
