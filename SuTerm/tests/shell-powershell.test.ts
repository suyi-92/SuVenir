import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { join } from "node:path";
import { createShellBinding, ShellIntegrationSession } from "../src/shell-integration.ts";

const pwsh = process.platform === "win32" ? join(homedir(), ".cache/codex-runtimes/codex-primary-runtime/dependencies/native/powershell/pwsh.exe") : "/usr/bin/pwsh";
const source = fileURLToPath(new URL("../src/shell-scripts/powershell.ps1", import.meta.url)).replaceAll("'", "''");
test("PowerShell PSReadLine semantic hook preserves original handlers and reports native/cmdlet results", { skip: !existsSync(pwsh) || process.platform !== "win32" }, () => {
  const binding = createShellBinding({ hostId: "ps-fixture", channelId: "raw", attempt: "1" });
  const script = `
$ErrorActionPreference='Continue'
Import-Module PSReadLine
function global:prompt { 'original-prompt> ' }
$global:OriginalCalls=0
Set-PSReadLineOption -AddToHistoryHandler { param($line) $global:OriginalCalls++; return $false }
$env:SUTERM_TOKEN='${binding.token}'
$env:SUTERM_GENERATION='${binding.generation}'
. '${source}'
$handler=(Get-PSReadLineOption).AddToHistoryHandler
$null=$handler.Invoke('cmd.exe /c exit 7')
cmd.exe /c exit 7
$null=prompt
$null=$handler.Invoke('Write-Error fixture')
Write-Error fixture
$null=prompt
$null=$handler.Invoke('Write-Output success')
Write-Output success
$null=prompt
. '${source}'
Disable-SuTermIntegration
[Console]::WriteLine('ORIGINAL-CALLS='+$global:OriginalCalls)
[Console]::WriteLine('RESTORED='+(prompt))
`;
  const result = spawnSync(pwsh, ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], { encoding: "utf8", timeout: 10_000 });
  assert.equal(result.status, 0, result.stderr);
  const session = new ShellIntegrationSession(binding); const events: Array<{ kind: string; text: string; exitCode?: number }> = [];
  session.onEvent(event => events.push(event));
  for (const match of result.stdout.matchAll(/\x1b\]777;([^\x07]*)\x07/gu)) assert.ok(session.acceptOsc(match[1]), `Invalid PowerShell frame ${match[1]}`);
  assert.deepEqual(events.filter(event => event.kind === "command").map(event => event.text), ["cmd.exe /c exit 7", "Write-Error fixture", "Write-Output success"]);
  assert.deepEqual(events.filter(event => event.kind === "finished").map(event => event.exitCode), [7, 1, 0], JSON.stringify(events));
  assert.ok(result.stdout.includes("ORIGINAL-CALLS=3")); assert.ok(result.stdout.includes("RESTORED=original-prompt>"));
});
