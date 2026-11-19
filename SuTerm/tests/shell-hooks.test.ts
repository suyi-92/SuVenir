import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createShellBinding, ShellIntegrationSession, type ShellIntegrationEvent } from "../src/shell-integration.ts";
import { CommandHistoryStore, commandHistoryKey } from "../src/command-history.ts";

const bash = process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "/bin/bash";
const source = fileURLToPath(new URL("../src/shell-scripts/bash.sh", import.meta.url)).replaceAll("\\", "/");
const binding = createShellBinding({ hostId: "fixture", channelId: "raw", attempt: "1" });
function runBash(fullCapture: boolean) {
  const input = [
    "PS1=''; PS2=''; HISTFILE=/dev/null; HISTCONTROL=ignorespace:ignoredups; HISTIGNORE='ignore*'",
    `export SUTERM_TOKEN='${binding.token}' SUTERM_GENERATION='${binding.generation}' SUTERM_CAPTURE_ALL='${fullCapture ? 1 : 0}'; source '${source}'`,
    "printf 'one\\n'",
    " printf 'hidden\\n'",
    "false",
    "printf 'two\\n' |",
    "cat",
    "_suterm_disable",
    "printf 'RESTORED=<%s>\\n' \"$HISTCONTROL\"",
    "exit",
    "",
  ].join("\n");
  const result = spawnSync(bash, ["--noprofile", "--norc", "-i"], { input, encoding: "utf8", timeout: 10_000, env: { ...process.env, TERM: "xterm-256color", HISTFILE: "/dev/null" } });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr);
  const session = new ShellIntegrationSession(binding);
  const events: Array<{ kind: string; text: string; exitCode?: number }> = [];
  session.onEvent(event => events.push(event));
  // Bash writes PS0 to the prompt stream. A PTY merges both streams, while
  // spawn pipes retain them separately, so restore the emitted sequence here.
  const frames = [...(result.stdout + result.stderr).matchAll(/\x1b\]777;([^\x07]*)\x07/gu)].map(match => match[1])
    .sort((left, right) => Number(left.split(";")[4]) - Number(right.split(";")[4]));
  for (const frame of frames) assert.ok(session.acceptOsc(frame), `Invalid shell frame ${frame}`);
  return { events, stdout: result.stdout };
}
test("real Bash PS0 hooks retain history filters and report missing text honestly", { skip: !existsSync(bash) }, () => {
  const { events, stdout } = runBash(false);
  assert.ok(events.some(event => event.kind === "ready"));
  assert.ok(events.some(event => event.kind === "command" && event.text === "printf 'one\\n'"), JSON.stringify(events));
  assert.ok(events.some(event => event.kind === "command-unavailable"), JSON.stringify(events));
  assert.ok(events.some(event => event.kind === "finished" && event.exitCode === 1), JSON.stringify(events));
  assert.ok(events.some(event => event.kind === "command" && event.text.includes("printf 'two\\n' |")), JSON.stringify(events));
  assert.ok(stdout.includes("RESTORED=<ignorespace:ignoredups>"));
});
test("real Bash explicit full capture reports filtered and multiline commands and restores history", { skip: !existsSync(bash) }, () => {
  const { events, stdout } = runBash(true);
  assert.ok(events.some(event => event.kind === "command" && event.text === " printf 'hidden\\n'"), JSON.stringify(events));
  assert.ok(events.some(event => event.kind === "command" && event.text.includes("|\ncat")), JSON.stringify(events));
  assert.ok(stdout.includes("RESTORED=<ignorespace:ignoredups>"));
});
test("bundled shell hooks obtain commands from each shell semantic hook", () => {
  const sources = { zsh: "preexec", fish: "fish_preexec", nushell: "pre_execution", powershell: "AddToHistoryHandler" };
  for (const [shell, expected] of Object.entries(sources)) {
    const extension = shell === "zsh" ? "sh" : shell === "nushell" ? "nu" : shell === "powershell" ? "ps1" : "fish";
    const script = readFileSync(new URL(`../src/shell-scripts/${shell}.${extension}`, import.meta.url), "utf8");
    assert.ok(script.includes(expected)); assert.ok(script.includes("SUTERM_GENERATION"));
  }
});

test("Bash mouse editing accepts equivalent Meta notation and preserves custom bindings", { skip: !existsSync(bash) }, t => {
  const support = spawnSync(bash, ["--noprofile", "--norc", "-c", "(( BASH_VERSINFO[0] > 5 || BASH_VERSINFO[0] == 5 && BASH_VERSINFO[1] >= 1 ))"]);
  if (support.status !== 0) { t.skip("Readline caret integration requires Bash 5.1 or later"); return; }
  const scenarios = [
    { override: "", editable: true },
    { override: `bind '"\\M-[D": beginning-of-line'`, editable: false },
    { override: `bind '"\\M-[>suterm;${binding.generation};": "private-prefix-fixture"'`, editable: false },
  ];
  for (const { override, editable } of scenarios) {
    const input = [
      "PS1='fixture$ '; PS2=''; set -o emacs; shopt -s promptvars",
      "bind 'set enable-bracketed-paste on'; bind 'set horizontal-scroll-mode off'; bind 'set convert-meta on'",
      ...(override ? [override] : []),
      `export SUTERM_TOKEN='${binding.token}' SUTERM_GENERATION='${binding.generation}'; source '${source}'`,
      "_suterm_disable; bind -V | grep '^convert-meta is set to'",
      ...(override.includes("private-prefix-fixture") ? ["bind -s | grep 'private-prefix-fixture'"] : []),
      "exit", "",
    ].join("\n");
    const result = spawnSync(bash, ["--noprofile", "--norc", "-i"], { input, encoding: "utf8", timeout: 10_000,
      env: { ...process.env, TERM: "xterm-256color", HISTFILE: "/dev/null", INPUTRC: "/dev/null", LC_ALL: "C" } });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stderr);
    assert.equal((result.stdout + result.stderr).includes(";edit;cmVhZGxpbmUtY29sdW1u\x07"), editable, override || "default bindings");
    assert.ok(result.stdout.includes("convert-meta is set to `on'"));
    if (override.includes("private-prefix-fixture")) assert.ok(result.stdout.includes("private-prefix-fixture"));
  }
});

test("Bash full capture retains large histories and preserves unset HISTSIZE", { skip: !existsSync(bash) }, () => {
  const input = [
    "PS1=''; PS2=''; HISTFILE=/dev/null; HISTSIZE=20000; set -o history",
    "history -c",
    "for ((n=0;n<10020;n++)); do history -s seed$n; done",
    "printf 'BEFORE='; history | wc -l",
    `export SUTERM_TOKEN='${binding.token}' SUTERM_GENERATION='${binding.generation}' SUTERM_CAPTURE_ALL=1; source '${source}'`,
    "_suterm_disable; printf 'CAPACITY=%s COUNT=' \"$HISTSIZE\"; history | wc -l",
    "unset HISTSIZE",
    `export SUTERM_TOKEN='${binding.token}' SUTERM_GENERATION='${binding.generation}' SUTERM_CAPTURE_ALL=1; source '${source}'`,
    "_suterm_disable; printf 'SIZE-SET=<%s>\\n' \"${HISTSIZE+x}\"",
    "exit", "",
  ].join("\n");
  const result = spawnSync(bash, ["--noprofile", "--norc", "-i"], { input, encoding: "utf8", timeout: 10_000, env: { ...process.env, HISTFILE: "/dev/null" } });
  assert.equal(result.status, 0, result.stderr);
  const count = result.stdout.match(/CAPACITY=20000 COUNT=\s*([0-9]+)/u);
  assert.ok(count && Number(count[1]) > 10_000, result.stdout.slice(-1_000));
  assert.ok(result.stdout.includes("SIZE-SET=<>"), result.stdout.slice(-1_000));
});

test("one accepted Bash paste closes each command with its own status before the next command", { skip: !existsSync(bash) }, async () => {
  const commands = [
    "(exit 3)",
    "printf 'FIRST-STATUS=%s\\n' \"$?\"",
    "(exit 7)",
    "printf 'SECOND-STATUS=%s\\n' \"$?\" |\ncat",
    "printf 'LAST\\n'",
  ];
  for (const fullCapture of [false, true]) {
    const expectedCommands = fullCapture ? commands : commands.map(command => command.replace("|\ncat", "| cat"));
    const input = [
      "PS1=''; PS2=''; HISTFILE=/dev/null; HISTCONTROL=ignorespace:ignoredups; HISTIGNORE='ignore*'; bind 'set enable-bracketed-paste on'",
      "PS0='$(printf OLD-PS0; (exit 9))'; PROMPT_COMMAND=('printf \"OLD-PROMPT=%s\\n\" \"$?\"')",
      `export SUTERM_TOKEN='${binding.token}' SUTERM_GENERATION='${binding.generation}' SUTERM_CAPTURE_ALL='${fullCapture ? 1 : 0}'; source '${source}'`,
      `\x1b[200~${commands.join("\n")}\x1b[201~\n`,
      "_suterm_disable",
      "printf 'RESTORED=<%s>\\n' \"$HISTCONTROL\"",
      "exit", "",
    ].join("\n");
    const result = spawnSync(bash, ["--noprofile", "--norc", "-i"], { input, encoding: "utf8", timeout: 10_000, env: { ...process.env, TERM: "xterm-256color", HISTFILE: "/dev/null" } });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stderr);
    const session = new ShellIntegrationSession(binding);
    const values = new Map<string, string>();
    const access = { storage: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } }, withLock: async <T>(action: () => T) => action() };
    const history = new CommandHistoryStore(access);
    await history.setPersistent("fixture", true);
    const detach = history.attach("fixture", session);
    const events: ShellIntegrationEvent[] = [];
    session.onEvent(event => events.push(event));
    const frames = [...(result.stdout + result.stderr).matchAll(/\x1b\]777;([^\x07]*)\x07/gu)].map(match => match[1])
      .sort((left, right) => Number(left.split(";")[4]) - Number(right.split(";")[4]));
    for (const frame of frames) assert.ok(session.acceptOsc(frame), `Invalid or duplicate shell sequence ${frame}`);
    const lifecycle = events.filter(event => event.kind === "command" || event.kind === "finished").slice(0, commands.length * 2);
    assert.deepEqual(lifecycle.map(event => event.kind), commands.flatMap(() => ["command", "finished"]), JSON.stringify(lifecycle));
    assert.deepEqual(lifecycle.filter(event => event.kind === "command").map(event => event.text), expectedCommands);
    assert.deepEqual(lifecycle.filter(event => event.kind === "finished").map(event => event.exitCode), [3, 0, 7, 0, 0]);
    assert.ok(result.stdout.includes("FIRST-STATUS=3\n"), result.stdout);
    assert.ok(result.stdout.includes("SECOND-STATUS=7\n"), result.stdout);
    assert.ok(result.stdout.includes("RESTORED=<ignorespace:ignoredups>"));
    assert.ok(result.stdout.includes("OLD-PROMPT=0"), result.stdout);
    assert.ok(result.stderr.includes("OLD-PS0"), result.stderr);
    await history.flush();
    const persisted = JSON.parse(values.get(commandHistoryKey)!).records as Array<{ command: string; finishedAt: number | null; exitCode: number | null }>;
    for (const [index, command] of expectedCommands.entries()) {
      const record = persisted.find(record => record.command === command);
      assert.ok(record && record.finishedAt !== null, `Unclosed persisted command ${command}`);
      assert.equal(record.exitCode, [3, 0, 7, 0, 0][index]);
    }
    detach(); history.dispose(); session.dispose();
  }
});
