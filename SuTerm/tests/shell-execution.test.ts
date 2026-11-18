import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createShellExecutor } from "../src/shell-execution.ts";
import type { ToolJobManager } from "../src/tool-runtime.ts";

const bash = process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "/bin/bash";
const pwsh = process.platform === "win32" ? path.join(process.env.USERPROFILE ?? "", ".cache/codex-runtimes/codex-primary-runtime/dependencies/native/powershell/pwsh.exe") : "/usr/bin/pwsh";
const host = { id: "fixture", name: "fixture", address: "loopback", port: 22, user: "test", group: "test", note: "" };
test("PowerShell exec explicitly launches its interpreter through a Bash default shell", { skip: !existsSync(bash) || !existsSync(pwsh) }, async () => {
  const directory = path.dirname(pwsh).replaceAll("\\", "/").replace(/^([A-Za-z]):/u, (_match, drive: string) => `/${drive.toLowerCase()}`);
  const commands: string[] = [];
  const tools = { cancel() {}, startExec(_host: unknown, _key: unknown, options: { command: string; onEvent(event: unknown): void }) {
    commands.push(options.command);
    const result = spawnSync(bash, ["--noprofile", "--norc", "-c", `export PATH='${directory}':$PATH\n${options.command}`], { encoding: "utf8", timeout: 10_000 });
    if (result.error) throw result.error;
    for (const stream of ["stdout", "stderr"] as const) if (result[stream]) options.onEvent({ type: "output", stream, data: [...Buffer.from(result[stream])], sequence: 1 });
    options.onEvent({ type: "finished", reason: "completed", exitCode: result.status, message: "" });
  } } as unknown as ToolJobManager;
  const execute = createShellExecutor({ tools, host, commonKeyPath: null, isCurrent: () => true, subscribe: () => () => {} });
  const result = await execute("[Console]::WriteLine('powershell-via-bash')", "powershell");
  assert.equal(result.exitCode, 0, result.stderr); assert.ok(result.stdout.includes("powershell-via-bash"));
  assert.ok(commands[0].startsWith("pwsh -NoLogo -NoProfile -NonInteractive -EncodedCommand "));
});
test("stale shell operations never start and lost interpreters only fall back before execution", async () => {
  let count = 0;
  const tools = { cancel() {}, startExec(_host: unknown, _key: unknown, options: { command: string; onEvent(event: unknown): void }) {
    count++;
    if (count === 1) { options.onEvent({ type: "output", stream: "stderr", data: [...Buffer.from("pwsh: command not found")], sequence: 1 }); options.onEvent({ type: "finished", reason: "completed", exitCode: 127, message: "" }); }
    else { assert.ok(options.command.startsWith("powershell ")); options.onEvent({ type: "finished", reason: "completed", exitCode: 0, message: "" }); }
  } } as unknown as ToolJobManager;
  const stale = createShellExecutor({ tools, host, commonKeyPath: null, isCurrent: () => false, subscribe: () => () => {} });
  await assert.rejects(stale("true", "posix"), /已失效/u); assert.equal(count, 0);
  const execute = createShellExecutor({ tools, host, commonKeyPath: null, isCurrent: () => true, subscribe: () => () => {} });
  assert.equal((await execute("'ready'", "powershell")).exitCode, 0); assert.equal(count, 2);
});
