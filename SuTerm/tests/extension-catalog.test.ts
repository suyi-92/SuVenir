import assert from "node:assert/strict";
import { test } from "node:test";
import { commandStorageKey, CommandRepositoryStore, exportCommands, isSavedCommand, prepareCommand, type SavedCommand } from "../src/command-storage.ts";
import { extensionCatalog, extensionEntries, extensionFileLimit, installedLocalExtensions, installExtension, parseLocalExtension, removeBundledExtension } from "../src/extension-catalog.ts";

const sample = { version: 1, id: "test", name: "本地扩展", description: "示例", commands: [
  { id: "entry", name: "首行", description: "读取指定文件首行。", template: "head -n 1 -- {{file}}",
    parameters: [{ name: "file", label: "文件", kind: "text", required: true }] },
] };

test("bundled packs install valid commands once and preserve customized commands during removal", () => {
  for (const pack of extensionCatalog) {
    const installed = installExtension(pack, []);
    assert.equal(installed.length, pack.commands.length);
    assert.ok(installed.every(isSavedCommand));
    assert.ok(installed.every(command => !command.pinned && !command.parameters.length && prepareCommand(command, {}, "bash").text === command.template));
    assert.deepEqual(installExtension(pack, installed), installed);
    const customized = { ...installed[0], pinned: true, template: `${installed[0].template} # edited` };
    assert.equal(extensionEntries(pack, [customized, ...installed.slice(1)]).modified, 1);
    const remainder = removeBundledExtension(pack, [customized, ...installed.slice(1)]);
    assert.deepEqual(remainder, [customized]);
    const reinstalled = installExtension(pack, remainder);
    assert.equal(reinstalled[0], customized);
    assert.ok(reinstalled.slice(1).every(command => !installed.some(previous => command.id === previous.id)));
  }
});

test("local preview rejects executable metadata, invalid placeholders, and oversized data", () => {
  for (const candidate of [
    { ...sample, version: 2 }, { ...sample, onInstall: "uname" }, { ...sample, id: "bad:pack" },
    { ...sample, commands: [sample.commands[0], sample.commands[0]] },
    { ...sample, commands: [{ ...sample.commands[0], parameters: null }] },
    { ...sample, commands: [{ ...sample.commands[0], template: "printf {{missing}}" }] },
    { ...sample, commands: [{ ...sample.commands[0], template: "printf \u001b" }] },
    { ...sample, name: "标题\u200f" },
    { ...sample, description: "\u200e描述" },
    { ...sample, commands: [{ ...sample.commands[0], template: "printf \u202e隐藏\u202c" }] },
    { ...sample, commands: [{ ...sample.commands[0], description: "\u2067重新排序\u2069" }] },
    { ...sample, commands: [{ ...sample.commands[0], parameters: [{ ...sample.commands[0].parameters[0], defaultValue: "\u061c值" }] }] },
  ]) assert.throws(() => parseLocalExtension(JSON.stringify(candidate)), /JSON 无效/u);
  assert.throws(() => parseLocalExtension("测".repeat(extensionFileLimit / 2)), /128 KiB/u);
  const parsed = parseLocalExtension(JSON.stringify(sample));
  const installed = installExtension(parsed, []);
  assert.equal(installed.length, 1);
  assert.equal(prepareCommand(installed[0], { file: "test file" }, "bash").text, "head -n 1 -- 'test file'");
  assert.deepEqual(installedLocalExtensions(installed), [{ id: "test", name: "本地扩展", count: 1 }]);
  assert.throws(() => removeBundledExtension(parsed, installed), /命令库/u);
});

test("catalog merges save atomically through the existing command repository", async (t) => {
  t.mock.method(Date, "now", () => 1_000);
  const values = new Map<string, string>();
  const repository = new CommandRepositoryStore({ storage: {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
  }, withLock: async action => action() });
  const base = repository.getSnapshot();
  const pack = extensionCatalog[0];
  const next = installExtension(pack, base.commands);
  assert.ok((await repository.save(next, base.raw)).ok);
  assert.deepEqual(repository.getSnapshot().commands, [
    ...base.commands,
    ...next.slice(base.commands.length).map(command => ({ ...command, addedAt: 1_000 })),
  ]);
  assert.equal(extensionEntries(pack, repository.getSnapshot().commands).modified, 0);
  const stale = repository.getSnapshot();
  const custom: SavedCommand = { ...next[0], name: "另一个窗口刚编辑" };
  const external = exportCommands([custom, ...next.slice(1)]);
  values.set(commandStorageKey, external);
  assert.equal((await repository.save(removeBundledExtension(pack, stale.commands), stale.raw)).ok, false);
  assert.equal(values.get(commandStorageKey), external);
  repository.dispose();
});
