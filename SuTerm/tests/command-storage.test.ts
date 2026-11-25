import { test } from "node:test";
import assert from "node:assert/strict";
import { commandApplies, commandPreviewPreferenceKey, commandSortPreferenceKey, commandStorageKey, CommandRepositoryStore, exportCommands, groupSidebarCommands, importCommands, isSavedCommand, moveSidebarCommand, parseCommandStorage, prepareCommand, quoteShellArgument, reorderSidebarGroups, repairCommandStorage, reorderVisibleCommands, saveCommands, searchCommands, sortCommands, type SavedCommand } from "../src/command-storage.ts";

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
  for (const addedAt of ["123", null, -1, 0.1, Number.NaN, Infinity, Number.MAX_SAFE_INTEGER]) {
    assert.equal(isSavedCommand({ ...command, addedAt }), false);
    assert.equal(parseCommandStorage(JSON.stringify({ version: 1, commands: [{ ...command, addedAt }] })).status, "invalid");
  }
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
  const restored = exportCommands([command]);
  const repaired = await repairCommandStorage(restored, original, store.access); assert.ok(repaired.ok);
  assert.ok([...store.values].some(([key, value]) => key.startsWith(`${commandStorageKey}.recovery.`) && value === original));
  assert.equal(store.values.get(commandStorageKey), restored);
  assert.deepEqual(repaired.snapshot.commands, [command]);
});
test("command orders are stable, natural, and shared with filtered searches", () => {
  const entries: Array<[id: string, number: number, group: string, addedAt?: number, pinned?: boolean]> = [
    ["legacy10", 10, "Group 10"],
    ["pin-new", 8, "", 20, true],
    ["ungrouped", 1, " ", 25],
    ["legacy3", 3, "Group 2"],
    ["old", 2, "Group 2", 10],
    ["new", 7, "Group 10", 20],
    ["pin-old", 11, "Group 2", 1, true],
    ["new-tie", 4, "Group 2", 20],
  ];
  const commands = entries.map(([id, number, group, addedAt, pinned = false]) => ({ ...command, id, name: `Task ${number}`, group, addedAt, pinned }));
  const ids = (items: SavedCommand[]) => items.map(item => item.id);
  assert.deepEqual(ids(sortCommands(commands)), ["pin-new", "pin-old", "ungrouped", "old", "legacy3", "new-tie", "new", "legacy10"]);
  assert.deepEqual(ids(sortCommands(commands, "name-desc")), ["pin-old", "pin-new", "legacy10", "new", "new-tie", "legacy3", "old", "ungrouped"]);
  assert.deepEqual(ids(sortCommands(commands, "added-newest")), ["pin-new", "pin-old", "ungrouped", "new", "new-tie", "old", "legacy10", "legacy3"]);
  assert.deepEqual(ids(sortCommands(commands, "added-oldest")), ["pin-old", "pin-new", "legacy10", "legacy3", "old", "new", "new-tie", "ungrouped"]);
  assert.deepEqual(ids(sortCommands(commands, "group")), ["pin-old", "pin-new", "old", "legacy3", "new-tie", "new", "legacy10", "ungrouped"]);
  assert.deepEqual(ids(searchCommands(commands, "task", "Group 2", "added-newest")), ["pin-old", "new-tie", "old", "legacy3"]);
  assert.deepEqual(ids(commands), entries.map(([id]) => id));
});
test("successful saves record additions and retain dates for edits, imports and copies", async (t) => {
  let now = 1_000;
  t.mock.method(Date, "now", () => now);
  const store = fixture();
  const initial = parseCommandStorage(null).commands;
  const created = await saveCommands([...initial, command], null, store.access);
  assert.ok(created.ok);
  assert.deepEqual(created.snapshot.commands, [...initial, { ...command, addedAt: 1_000 }]);

  now = 2_000;
  const edited = await saveCommands([...initial, { ...command, name: "编辑" }], created.snapshot.raw, store.access);
  assert.ok(edited.ok);
  assert.equal(edited.snapshot.commands.at(-1)?.addedAt, 1_000);

  const imported = importCommands(edited.snapshot.commands, exportCommands([
    { ...command, name: "替换", addedAt: 100 },
    { ...command, id: "known", addedAt: 500 },
    { ...command, id: "undated" },
  ]), "replace");
  const withCopy = importCommands(imported, exportCommands([{ ...command, addedAt: 100 }]), "copy");
  const saved = await saveCommands(withCopy, edited.snapshot.raw, store.access);
  assert.ok(saved.ok);
  assert.deepEqual(saved.snapshot.commands.slice(initial.length).map(item => item.addedAt), [1_000, 500, 2_000, 2_000]);
  assert.equal(saved.snapshot.commands[initial.length].name, "替换");
});
test("manual moves preserve pinned tiers, hidden slots and saved metadata", async () => {
  const commands = [5, 3, 1, 4, 2].map(id => ({ ...command, id: String(id), name: `Command ${id}`, pinned: id <= 3, addedAt: id }));
  const visible = new Set(["1", "3", "4", "5"]);
  const move = (from: string, to: string, position: "before" | "after") =>
    reorderVisibleCommands(commands, "name-asc", visible, from, to, position);
  assert.equal(move("1", "4", "after"), null);
  assert.equal(move("3", "2", "before"), null);
  assert.equal(move("1", "3", "before"), null);
  const reordered = move("3", "1", "before");
  assert.ok(reordered);
  assert.deepEqual(reordered.map(item => item.id), ["3", "2", "1", "4", "5"]);
  const store = fixture(exportCommands(commands));
  const repository = new CommandRepositoryStore(store.access);
  assert.ok((await repository.save(reordered, repository.getSnapshot().raw)).ok);
  repository.setSortOrder("manual");
  const reopened = new CommandRepositoryStore(store.access);
  assert.equal(reopened.getSortOrder(), "manual");
  assert.deepEqual(sortCommands(reopened.getSnapshot().commands, "manual").filter(item => item.pinned).map(item => item.addedAt), [3, 2, 1]);
  assert.deepEqual(commands.map(item => item.id), ["5", "3", "1", "4", "2"]);
  repository.dispose();
  reopened.dispose();
});
test("repository sort preferences persist independently and notify subscribers", () => {
  const store = fixture(exportCommands([command]));
  const repository = new CommandRepositoryStore(store.access);
  const snapshot = repository.getSnapshot();
  assert.equal(repository.getSortOrder(), "name-asc");
  const orders: string[] = [];
  const unsubscribe = repository.subscribe(() => orders.push(repository.getSortOrder()));
  repository.setSortOrder("group");
  assert.equal(store.values.get(commandSortPreferenceKey), "group");
  assert.equal(repository.getSnapshot(), snapshot);
  const reopened = new CommandRepositoryStore(store.access);
  assert.equal(reopened.getSortOrder(), "group");
  reopened.dispose();

  store.fail();
  repository.setSortOrder("added-oldest");
  assert.deepEqual(orders, ["group", "added-oldest"]);
  assert.equal(store.values.get(commandSortPreferenceKey), "group");
  unsubscribe();
  repository.dispose();
});
test("pinned command preview defaults off when its preference is missing or malformed", () => {
  const store = fixture();
  const missing = new CommandRepositoryStore(store.access);
  assert.equal(missing.getPreviewBeforeFill(), false);
  missing.dispose();

  store.values.set(commandPreviewPreferenceKey, "invalid");
  const malformed = new CommandRepositoryStore(store.access);
  assert.equal(malformed.getPreviewBeforeFill(), false);
  assert.equal(store.values.get(commandPreviewPreferenceKey), "invalid");
  malformed.dispose();
});
test("pinned command preview changes persist independently of saved commands", () => {
  const raw = exportCommands([command]);
  const store = fixture(raw);
  const repository = new CommandRepositoryStore(store.access);
  const snapshot = repository.getSnapshot();
  const changes: boolean[] = [];
  repository.subscribe(() => changes.push(repository.getPreviewBeforeFill()));

  assert.ok(repository.setPreviewBeforeFill(true));
  assert.equal(store.values.get(commandPreviewPreferenceKey), "true");
  const reopened = new CommandRepositoryStore(store.access);
  assert.equal(reopened.getPreviewBeforeFill(), true);
  reopened.dispose();

  assert.ok(repository.setPreviewBeforeFill(false));
  assert.equal(store.values.get(commandPreviewPreferenceKey), "false");
  assert.deepEqual(changes, [true, false]);
  assert.equal(store.values.get(commandStorageKey), raw);
  assert.equal(repository.getSnapshot(), snapshot);
  repository.dispose();
});
test("a failed pinned command preview write retains the saved preference without notifying", () => {
  const store = fixture();
  store.values.set(commandPreviewPreferenceKey, "true");
  const repository = new CommandRepositoryStore(store.access);
  let notifications = 0;
  repository.subscribe(() => { notifications++; });

  store.fail();
  assert.equal(repository.setPreviewBeforeFill(false), false);
  assert.equal(repository.getPreviewBeforeFill(), true);
  assert.equal(store.values.get(commandPreviewPreferenceKey), "true");
  assert.equal(notifications, 0);
  repository.dispose();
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
test("sidebar grouping and free dragging support mixed pins, cross-group moves, and group reordering", () => {
  const items: SavedCommand[] = [
    { ...command, id: "a1", name: "安装工具", group: "VPS", pinned: true },
    { ...command, id: "a2", name: "配置节点", group: "VPS", pinned: true },
    { ...command, id: "b1", name: "查看目录", group: "常用", pinned: false },
    { ...command, id: "b2", name: "节点状态", group: "常用", pinned: false },
    { ...command, id: "c1", name: "suyi92.xyz", group: "独立组", pinned: false },
  ];
  const allVisible = new Set(items.map(item => item.id));

  // Drag lone unpinned command into another group before a pinned command.
  const crossed = moveSidebarCommand(items, "manual", allVisible, "c1", { kind: "command", id: "a2", position: "before" });
  assert.ok(crossed);
  assert.equal(crossed.find(item => item.id === "c1")?.group, "VPS");
  const afterCross = groupSidebarCommands(crossed, "", "manual");
  assert.deepEqual(afterCross.map(section => [section.group, section.commands.map(item => item.id)]), [
    ["VPS", ["a1", "c1", "a2"]],
    ["常用", ["b1", "b2"]],
  ]);

  // Dragging onto a collapsed/target group header appends or prepends cleanly.
  const movedToEnd = moveSidebarCommand(crossed, "manual", new Set(crossed.map(item => item.id)), "a1", { kind: "group", group: "常用", position: "end" });
  assert.ok(movedToEnd);
  assert.deepEqual(groupSidebarCommands(movedToEnd, "", "manual").map(section => [section.group, section.commands.map(item => item.id)]), [
    ["VPS", ["c1", "a2"]],
    ["常用", ["b1", "b2", "a1"]],
  ]);

  // Reordering groups preserves each group's command order and hidden group slots.
  const reorderedGroups = reorderSidebarGroups(items, "manual", new Set(["VPS", "独立组"]), "独立组", "VPS", "before");
  assert.ok(reorderedGroups);
  assert.deepEqual(groupSidebarCommands(reorderedGroups, "", "manual").map(section => [section.group, section.commands.map(item => item.id)]), [
    ["独立组", ["c1"]],
    ["常用", ["b1", "b2"]],
    ["VPS", ["a1", "a2"]],
  ]);

  // Dragging while in a non-manual sort order freezes the displayed order first.
  const fromNameAsc = moveSidebarCommand(items, "name-asc", allVisible, "b2", { kind: "command", id: "b1", position: "before" });
  assert.ok(fromNameAsc);
  assert.deepEqual(groupSidebarCommands(fromNameAsc, "", "manual").find(section => section.group === "常用")?.commands.map(item => item.id), ["b2", "b1"]);
});
