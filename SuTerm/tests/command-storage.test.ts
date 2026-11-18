import { test } from "node:test";
import assert from "node:assert/strict";
import { commandApplies, commandStorageKey, exportCommands, importCommands, isSavedCommand, parseCommandStorage, prepareCommand, quoteShellArgument, repairCommandStorage, saveCommands, searchCommands, type SavedCommand } from "../src/command-storage.ts";

const command: SavedCommand = { id: "cmd", name: "查找", group: "系统", description: "查找文件", template: "grep -- {{pattern}} {{file}}", pinned: false, hostIds: [], hostGroups: [], parameters: [
  { name: "pattern", label: "内容", kind: "secret", required: true }, { name: "file", label: "文件", kind: "text", required: true },
] };
function fixture(raw: string | null = null) {
  const values = new Map<string, string>(); if (raw !== null) values.set(commandStorageKey, raw);
  let fail = false;
  return { values, access: { storage: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { if (fail) throw new Error("quota"); values.set(key, value); } }, withLock: async <T>(action: () => T) => action() }, fail: () => { fail = true; } };
}
test("versioned repository keeps malformed, future and secret-default documents unchanged", async () => {
  for (const raw of ["broken", JSON.stringify({ version: 2, commands: [command] }), exportCommands([command, command]), exportCommands([{ ...command, parameters: [{ ...command.parameters[0], defaultValue: "secret" }] }])]) {
    const store = fixture(raw); const result = await saveCommands([command], raw, store.access);
    assert.equal(result.ok, false); assert.equal(store.values.get(commandStorageKey), raw); assert.equal(parseCommandStorage(raw).raw, raw);
  }
  assert.ok(isSavedCommand(command));
  assert.equal(isSavedCommand({ ...command, password: "hidden" }), false);
});
test("repository CAS protects concurrent windows and retains drafts on failed writes", async () => {
  const store = fixture(); assert.ok((await saveCommands([command], null, store.access)).ok);
  const stale = await saveCommands([], null, store.access); assert.equal(stale.ok, false);
  const raw = store.values.get(commandStorageKey)!; store.fail();
  assert.equal((await saveCommands([], raw, store.access)).ok, false); assert.equal(store.values.get(commandStorageKey), raw);
});
test("explicit repository repair backs up original bytes before replacing malformed documents", async () => {
  const original = '{"version":99,broken'; const store = fixture(original);
  assert.equal((await repairCommandStorage(exportCommands([command]), "stale", store.access)).ok, false);
  assert.equal((await repairCommandStorage("invalid", original, store.access)).ok, false);
  const repaired = await repairCommandStorage(exportCommands([command]), original, store.access); assert.ok(repaired.ok);
  assert.ok([...store.values].some(([key, value]) => key.startsWith(`${commandStorageKey}.recovery.`) && value === original));
  assert.equal(parseCommandStorage(store.values.get(commandStorageKey)!).status, "ready");
});
test("import conflict modes, pinned search and host scopes use the shared model", () => {
  assert.throws(() => importCommands([command], exportCommands([command])), /冲突/u);
  assert.equal(importCommands([command], exportCommands([{ ...command, name: "新值" }]), "replace")[0].name, "新值");
  assert.equal(importCommands([command], exportCommands([command]), "copy").length, 2);
  assert.equal(commandApplies({ ...command, hostIds: ["a"], hostGroups: ["ops"] }, { hostId: "b", group: "ops" }), true);
  assert.equal(commandApplies({ ...command, hostIds: ["a"] }, { hostId: "b", group: "ops" }), false);
  assert.deepEqual(searchCommands([command, { ...command, id: "pinned", pinned: true }], "系统 文件").map(item => item.id), ["pinned", "cmd"]);
});
test("five shell quoting keeps secrets separate from previews and supports multiline values", () => {
  const values = { pattern: "x'$(touch bad)\nsecret", file: "a file {{literal}}" };
  for (const shell of ["bash", "zsh", "fish", "nushell", "powershell"] as const) {
    const prepared = prepareCommand(command, values, shell);
    assert.ok(prepared.text.includes(quoteShellArgument(values.pattern, shell)));
    assert.ok(!prepared.redactedText.includes("touch bad"));
    assert.deepEqual(prepared.secretValues, [values.pattern]);
  }
  assert.equal(quoteShellArgument("'‘’", "powershell"), "'''‘‘’’'");
});
test("parameter contexts and choice constraints are checked before sending", () => {
  for (const template of ["echo '{{pattern}}'", 'echo "{{pattern}}"', "echo prefix{{pattern}}", "echo \\{{pattern}}", "echo {{unknown}}"])
    assert.throws(() => prepareCommand({ ...command, template }, { pattern: "secret", file: "file" }, "bash"));
  assert.throws(() => prepareCommand(command, { pattern: "", file: "file" }, "bash"), /填写/u);
  const choice = { ...command, parameters: [{ name: "pattern", label: "选项", kind: "choice" as const, required: true, choices: ["yes"] }, command.parameters[1]] };
  assert.throws(() => prepareCommand(choice, { pattern: "no", file: "file" }, "bash"), /可选项/u);
});
