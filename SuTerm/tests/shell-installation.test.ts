import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { buildShellInstallPlan, parseShellInstallRead, shellInstallApplyCommand, shellInstallReadCommand } from "../src/shell-installation.ts";

const root = path.resolve(".local/shell-integration-tests");
const pwsh = path.join(process.env.USERPROFILE ?? "", ".cache/codex-runtimes/codex-primary-runtime/dependencies/native/powershell/pwsh.exe");
function homeFixture() { mkdirSync(root, { recursive: true }); return mkdtempSync(path.join(root, "home-")); }
function pythonCommand(command: string, home: string) {
  const match = command.match(/^python3 -c '([\s\S]*)' '([A-Za-z0-9+/=]+)'$/u);
  assert.ok(match);
  return spawnSync("python", ["-c", match[1], match[2]], { encoding: "utf8", timeout: 10_000,
    env: { ...process.env, HOME: home, USERPROFILE: home, ZDOTDIR: "", XDG_CONFIG_HOME: "" } });
}
test("actual remote Python helper installs, upgrades, backs up originals and restores exact bytes", () => {
  const home = homeFixture(); const original = "\uFEFF# synthetic profile\r\nexport FIXTURE=1";
  writeFileSync(path.join(home, ".bashrc"), original);
  const before = pythonCommand(shellInstallReadCommand("bash"), home); assert.equal(before.status, 0, before.stderr);
  const plan = buildShellInstallPlan("bash", "install", parseShellInstallRead(before.stdout), "# first hook\n");
  const applied = pythonCommand(shellInstallApplyCommand(plan), home); assert.equal(applied.status, 0, applied.stderr);
  const receipt = JSON.parse(applied.stdout); assert.ok(receipt.backup.startsWith(home));
  assert.equal(readFileSync(path.join(receipt.backup, "1"), "utf8"), original);
  const installed = parseShellInstallRead(pythonCommand(shellInstallReadCommand("bash"), home).stdout);
  const upgrade = buildShellInstallPlan("bash", "install", installed, "# upgraded hook\n");
  assert.equal(pythonCommand(shellInstallApplyCommand(upgrade), home).status, 0);
  const upgraded = parseShellInstallRead(pythonCommand(shellInstallReadCommand("bash"), home).stdout);
  const uninstall = buildShellInstallPlan("bash", "uninstall", upgraded, "# upgraded hook\n");
  const removed = pythonCommand(shellInstallApplyCommand(uninstall), home); assert.equal(removed.status, 0, removed.stderr);
  assert.equal(readFileSync(path.join(home, ".bashrc"), "utf8"), original);
  assert.equal(existsSync(path.join(home, ".bash_profile")), false);
  assert.equal(existsSync(path.join(home, ".local/share/suterm/shell-v1/bash.sh")), false);
});
test("remote helper rejects stale profile plans and owned hook modifications without overwriting", () => {
  const home = homeFixture(); writeFileSync(path.join(home, ".bashrc"), "original\n");
  const files = parseShellInstallRead(pythonCommand(shellInstallReadCommand("bash"), home).stdout);
  const plan = buildShellInstallPlan("bash", "install", files, "# hook\n");
  writeFileSync(path.join(home, ".bashrc"), "other editor\n");
  const stale = pythonCommand(shellInstallApplyCommand(plan), home); assert.notEqual(stale.status, 0);
  assert.equal(readFileSync(path.join(home, ".bashrc"), "utf8"), "other editor\n");
  const installed = buildShellInstallPlan("bash", "install", { ...files, files: { ...files.files, ".bashrc": "other editor\n" } }, "# hook\n");
  assert.equal(pythonCommand(shellInstallApplyCommand(installed), home).status, 0);
  const next = parseShellInstallRead(pythonCommand(shellInstallReadCommand("bash"), home).stdout);
  const hook = ".local/share/suterm/shell-v1/bash.sh"; next.files[hook] += "# user edit\n";
  assert.throws(() => buildShellInstallPlan("bash", "uninstall", next, "# hook\n"), /已被修改/u);
});

test("PowerShell installer preserves UTF-16 profile bytes through upgrade and uninstall", { skip: process.platform !== "win32" || !existsSync(pwsh) }, () => {
  const home = homeFixture(); const profile = "Documents/PowerShell/profile.ps1";
  mkdirSync(path.dirname(path.join(home, profile)), { recursive: true });
  const original = Buffer.from("\uFEFF# synthetic profile\r\n$env:FIXTURE='原文'", "utf16le");
  writeFileSync(path.join(home, profile), original);
  const run = (command: string) => {
    const script = `$sutermFixtureHome='${home.replaceAll("'", "''")}';\n` + command.replaceAll("$HOME", "$sutermFixtureHome")
      .replaceAll("$PROFILE.CurrentUserAllHosts", `(Join-Path $sutermFixtureHome '${profile}')`);
    return spawnSync(pwsh, ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], { encoding: "utf8", timeout: 10_000, windowsHide: true });
  };
  const read = run(shellInstallReadCommand("powershell")); assert.equal(read.status, 0, read.stderr);
  const parsed = parseShellInstallRead(read.stdout); assert.equal(parsed.encodings[profile], "utf-16le");
  const plan = buildShellInstallPlan("powershell", "install", parsed, "# hook\n");
  const applied = run(shellInstallApplyCommand(plan)); assert.equal(applied.status, 0, applied.stderr);
  const installed = parseShellInstallRead(run(shellInstallReadCommand("powershell")).stdout);
  const upgraded = run(shellInstallApplyCommand(buildShellInstallPlan("powershell", "install", installed, "# upgraded\n")));
  assert.equal(upgraded.status, 0, upgraded.stderr);
  const final = parseShellInstallRead(run(shellInstallReadCommand("powershell")).stdout);
  const removed = run(shellInstallApplyCommand(buildShellInstallPlan("powershell", "uninstall", final, "# upgraded\n")));
  assert.equal(removed.status, 0, removed.stderr);
  assert.deepEqual(readFileSync(path.join(home, profile)), original);
});
