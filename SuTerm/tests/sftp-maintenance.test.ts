import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import ts from "typescript";
import { editorEncodedBytes, editorPatchedBytes, editorTextPatch, parseSftpEditorText, serializeSftpEditorText, SftpEditorDocuments, SFTP_EDITOR_FILE_LIMIT, type SavedSftpDraft, type SftpDraftPersistence, type SftpEditorTarget } from "../src/sftp-editor-model.ts";
import { sftpMode, sftpModeText } from "../src/sftp-maintenance.ts";
import { searchEditorText, type EditorSearchRequest } from "../src/sftp-editor-search.ts";

const target: SftpEditorTarget = { hostId: "host", address: "192.0.2.10", port: 22, user: "tester", sshAlias: "", auth: "default", keyPath: "", commonKeyPath: "", configRevision: null };

test("mirror picker handlers return their pending operation to the native owner", async () => {
  const source = await readFile(new URL("../src/SftpMaintenance.tsx", import.meta.url), "utf8");
  const file = ts.createSourceFile("SftpMaintenance.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const actions = new Set(["planMirror", "execute"]);
  function inspect(node: ts.Node) {
    if (ts.isJsxSelfClosingElement(node) && node.tagName.getText(file) === "NativeSftpMaintenanceAction") {
      const action = node.attributes.properties.find(item => ts.isJsxAttribute(item) && item.name.getText(file) === "action");
      if (action && ts.isJsxAttribute(action) && action.initializer && ts.isStringLiteral(action.initializer) && actions.has(action.initializer.text)) {
        const attribute = node.attributes.properties.find(item => ts.isJsxAttribute(item) && item.name.getText(file) === "onExecute");
        assert.ok(attribute && ts.isJsxAttribute(attribute) && attribute.initializer && ts.isJsxExpression(attribute.initializer));
        const handler = attribute.initializer.expression;
        assert.ok(handler && ts.isArrowFunction(handler) && ts.isCallExpression(handler.body));
        assert.equal(handler.body.expression.getText(file), "run");
        actions.delete(action.initializer.text);
      }
    }
    ts.forEachChild(node, inspect);
  }
  inspect(file);
  assert.equal(actions.size, 0);
});
class MemoryDrafts implements SftpDraftPersistence {
  values = new Map<string, SavedSftpDraft>();
  async read(): Promise<SavedSftpDraft[]> { return structuredClone([...this.values.values()]); }
  async write(value: SavedSftpDraft | null, id: string): Promise<void> { if (value) this.values.set(id, structuredClone(value)); else this.values.delete(id); }
}
function fixture(raw: string, encoding = "utf8", bom = false) {
  const calls: Record<string, unknown>[] = [];
  const drafts = new MemoryDrafts();
  let saveState = "completed";
  const documents = new SftpEditorDocuments(async <T>(_jobId: string, request: Record<string, unknown>) => {
    calls.push(request);
    if (request.type === "open") return { path: "/root/file", text: raw, encoding, bom, sha: "a".repeat(64), permissions: 0o6751, bytes: editorEncodedBytes(raw, encoding, bom) } as T;
    return { state: saveState, sha: saveState === "completed" ? "b".repeat(64) : undefined, path: "/root/file", temporary: "/root/.suterm-edit-original.part", message: "synthetic failure" } as T;
  }, drafts);
  return { documents, calls, drafts, state(value: string) { saveState = value; } };
}

test("editor search supports escaped literals, captures and repeated zero-width navigation", () => {
  const request: EditorSearchRequest = {
    text: "a+b A+B 😀x", query: "a+b", replacement: "$&", regex: false, matchCase: false,
    selection: { start: 0, end: 0 }, skipCurrent: false, action: "all",
  };
  assert.deepEqual(searchEditorText(request), { type: "replace", count: 2,
    edit: { start: 0, deleteCount: 7, text: "$& $&", newlineEdits: [] } });
  assert.deepEqual(searchEditorText({ ...request, text: "name=42", query: "(?<name>name)=(\\d+)", replacement: "$2:$<name>", regex: true }),
    { type: "replace", count: 1, edit: { start: 0, deleteCount: 7, text: "42:name", newlineEdits: [] } });
  const zero = { ...request, text: "😀x", query: "(?=.)", regex: true, action: "next" as const };
  assert.deepEqual(searchEditorText(zero), { type: "match", range: { start: 0, end: 0 }, wrapped: false });
  assert.deepEqual(searchEditorText({ ...zero, skipCurrent: true }), { type: "match", range: { start: 2, end: 2 }, wrapped: false });
  assert.throws(() => searchEditorText({ ...zero, query: "(" }), /正则表达式无效/u);
});

test("regex bulk edits preserve unaffected mixed line endings through save, undo and redo", async () => {
  const raw = "remove\rfirst\r\nremove\nsecond\rthird";
  const { documents, calls } = fixture(raw);
  const docId = await documents.open("job", "/root/file", "host", target);
  const { text } = documents.read(docId);
  const result = searchEditorText({
    text, action: "all", query: "remove\\n", replacement: "", regex: true, matchCase: true,
    selection: { start: 0, end: 0 }, skipCurrent: false,
  });
  assert.ok(result.type === "replace" && result.edit);
  const edit = result.edit;
  documents.patch({ docId, baseVersion: 0, sequence: 1, ...edit });
  await documents.save(docId, 1);
  assert.equal(calls.at(-1)?.text, "first\r\nsecond\rthird");
  documents.patch({ docId, baseVersion: 1, sequence: 2, start: edit.start, deleteCount: edit.text.length, text: text.slice(edit.start, edit.start + edit.deleteCount), undoOf: 1 });
  await documents.save(docId, 2);
  assert.equal(calls.at(-1)?.text, raw);
  const { newlineEdits: _newlineEdits, ...redo } = edit;
  documents.patch({ docId, baseVersion: 2, sequence: 3, ...redo, redoOf: 1 });
  await documents.save(docId, 3);
  assert.equal(calls.at(-1)?.text, "first\r\nsecond\rthird");
});

test("text editor canonicalizes DOM text while preserving CRLF, CR and mixed original line endings", async () => {
  for (const raw of ["a\r\nb", "a\rb", "a\r\nb\rc\nd", "中😀\r\nlast\r"]) {
    const parsed = parseSftpEditorText(raw);
    assert.equal(serializeSftpEditorText(parsed.text, parsed.endings), raw);
    const { documents, calls } = fixture(raw);
    const id = await documents.open("job", "/root/file", "host", target);
    const initial = documents.read(id);
    assert.ok(!initial.text.includes("\r"));
    documents.patch({ docId: id, baseVersion: 0, sequence: 1, start: initial.text.length, deleteCount: 0, text: "末尾X" });
    await documents.save(id, 1);
    assert.equal(calls.at(-1)?.text, raw + "末尾X");
    assert.equal(documents.getSnapshot()[0].dirty, false);
    await documents.discardAll();
  }
});
test("new lines use original dominant rule and untouched mixed lines retain exact encoding", async () => {
  const { documents, calls } = fixture("one\r\ntwo\r\nthree\rfour\n", "utf16be", true);
  const id = await documents.open("job", "/root/file", "host", target);
  documents.patch({ docId: id, baseVersion: 0, sequence: 1, start: 4, deleteCount: 0, text: "inserted\n" });
  await documents.save(id, 1);
  assert.equal(calls.at(-1)?.text, "one\r\ninserted\r\ntwo\r\nthree\rfour\n");
  assert.equal(calls.at(-1)?.encoding, "utf16be"); assert.equal(calls.at(-1)?.bom, true);
  await documents.discardAll();
});
test("undo and redo restore the original mixed-newline tokens", async () => {
  const raw = "a\r\nb\rc";
  const { documents, calls } = fixture(raw);
  const id = await documents.open("job", "/root/file", "host", target);
  documents.patch({ docId: id, baseVersion: 0, sequence: 1, start: 3, deleteCount: 1, text: "" });
  documents.patch({ docId: id, baseVersion: 1, sequence: 2, start: 3, deleteCount: 0, text: "\n", undoOf: 1 });
  await documents.save(id, 2);
  assert.equal(calls.at(-1)?.text, raw);
  documents.patch({ docId: id, baseVersion: 2, sequence: 3, start: 3, deleteCount: 1, text: "", redoOf: 1 });
  documents.patch({ docId: id, baseVersion: 3, sequence: 4, start: 3, deleteCount: 0, text: "\n", undoOf: 1 });
  await documents.save(id, 4);
  assert.equal(calls.at(-1)?.text, raw);
  await documents.discardAll();
});
test("ordered document edits reject stale versions and close cannot omit the final input", async () => {
  const { documents, calls } = fixture("hello");
  const id = await documents.open("job", "/root/file", "host", target);
  const patch = { docId: id, baseVersion: 0, sequence: 1, start: 5, deleteCount: 0, text: "末" };
  assert.equal(documents.patch(patch).version, 1);
  assert.equal(documents.patch(patch).version, 1);
  assert.throws(() => documents.patch({ ...patch, sequence: 2 }), /编辑顺序/);
  await assert.rejects(() => documents.close(id, "save", 0), /最后输入/);
  assert.equal(await documents.close(id, "save", 1), true);
  assert.equal(calls.at(-1)?.text, "hello末");
  assert.equal(documents.getSnapshot().length, 0);
});
test("failed and uncertain saves preserve a durable draft and unknown results cannot replay", async () => {
  const { documents, state, drafts, calls } = fixture("original");
  const id = await documents.open("job", "/root/file", "host", target);
  documents.patch({ docId: id, baseVersion: 0, sequence: 1, start: 8, deleteCount: 0, text: "!" });
  state("failed"); await assert.rejects(() => documents.save(id, 1), /synthetic/);
  assert.equal(documents.read(id).text, "original!"); assert.equal(drafts.values.size, 1);
  state("uncertain"); await assert.rejects(() => documents.save(id, 1), /synthetic/);
  const count = calls.length;
  await assert.rejects(() => documents.save(id, 1), /发布结果未确定/);
  assert.equal(calls.length, count); assert.equal(documents.getSnapshot()[0].uncertainPath, "/root/.suterm-edit-original.part");
  await documents.discardAll();
});
test("refresh restores owner text and requires exact original target reauthorization", async () => {
  const { documents, drafts } = fixture("a\r\nb");
  const id = await documents.open("old-job", "/root/file", "host", target);
  documents.patch({ docId: id, baseVersion: 0, sequence: 1, start: 3, deleteCount: 0, text: "!" });
  await documents.persistAll();
  const saves: unknown[] = [];
  const restored = new SftpEditorDocuments(async <T>(_jobId: string, request: Record<string, unknown>) => { saves.push(request); return { state: "completed", sha: "c".repeat(64) } as T; }, drafts);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(restored.read(id).text, "a\nb!"); assert.equal(restored.getSnapshot()[0].restored, true);
  await assert.rejects(() => restored.save(id), /重新绑定/);
  assert.throws(() => restored.rebind(id, "new-job", { ...target, address: "192.0.2.11" }), /原主机/);
  assert.throws(() => restored.rebind(id, "new-job", { ...target, configRevision: "changed-alias" }), /原主机/);
  restored.rebind(id, "new-job", target); await restored.save(id, 1);
  assert.equal((saves.at(-1) as Record<string, unknown>).text, "a\r\nb!");
  await restored.discardAll(); await documents.discardAll();
});
test("editor rebinding requires the actual SSH context or an exact explicit adoption", async () => {
  const { documents, drafts, calls, state } = fixture("original\r\ntext");
  const original = { ...target, securityContext: "context-a", effectiveTarget: "tester@192.0.2.10:22" };
  const changed = { ...target, securityContext: "context-b", effectiveTarget: "tester@192.0.2.11:22" };
  const id = await documents.open("old-job", "/root/file", "host", original);
  documents.patch({ docId: id, baseVersion: 0, sequence: 1, start: 13, deleteCount: 0, text: "最后输入" });
  assert.throws(() => documents.rebind(id, "next-job", changed), /实际 SSH 目标或安全代际/);
  assert.throws(() => documents.rebind(id, "next-job", changed, "context-a"), /实际 SSH 目标或安全代际/);
  assert.throws(() => documents.rebind(id, "next-job", target, "context-b"), /实际 SSH 目标或安全代际/);
  documents.rebind(id, "same-context-job", { ...original, effectiveTarget: "display refresh" });
  documents.rebind(id, "next-job", changed, "context-b");
  await documents.persist(id);
  assert.equal(drafts.values.get(id)!.document.metadata.target.securityContext, "context-b");
  assert.equal(documents.read(id).text, "original\ntext最后输入");
  state("conflict");
  await assert.rejects(() => documents.save(id, 1), /synthetic/);
  assert.equal(calls.at(-1)!.baselineSha, "a".repeat(64));
  assert.equal(calls.at(-1)!.text, "original\r\ntext最后输入");
  const legacy = await documents.open("legacy-job", "/root/file", "host", target);
  assert.throws(() => documents.rebind(legacy, "next-job", changed), /实际 SSH 目标或安全代际/);
  documents.rebind(legacy, "next-job", changed, "context-b");
  assert.equal(documents.getSnapshot().find(value => value.docId === legacy)!.target.securityContext, "context-b");
  assert.throws(() => documents.rebind(legacy, "later-job", { ...changed, securityContext: "context-c" }, "context-b"), /实际 SSH 目标或安全代际/);
  Object.assign(drafts.values.get(id)!.document.metadata.target, { securityContext: 123, effectiveTarget: { damaged: true } });
  const restored = new SftpEditorDocuments(async <T>() => ({ state: "completed", sha: "c".repeat(64) }) as T, drafts);
  await new Promise(resolve => setTimeout(resolve, 0));
  const restoredTarget = restored.getSnapshot().find(value => value.docId === id)!.target;
  assert.equal(restoredTarget.securityContext, undefined);
  assert.equal(restoredTarget.effectiveTarget, undefined);
  assert.equal(restored.read(id).text, "original\ntext最后输入");
  assert.throws(() => restored.rebind(id, "current-job", changed), /实际 SSH 目标或安全代际/);
  restored.rebind(id, "current-job", changed, "context-b");
  await restored.discardAll();
  await documents.discardAll();
});

test("a document capability cannot patch, save or close a different draft", async () => {
  const { documents, calls } = fixture("original");
  const first = await documents.open("job-a", "/root/file", "host", target);
  const second = await documents.open("job-b", "/root/file", "host", target);
  const capability = documents.bindDocument(first);
  const count = calls.length;
  assert.throws(() => capability.patch({ docId: second, baseVersion: 0, sequence: 1, start: 0, deleteCount: 8, text: "changed" }), /原文档/);
  await assert.rejects(() => capability.save(second, 0), /原文档/);
  assert.throws(() => capability.assert(second), /原文档/);
  assert.equal(documents.read(second).text, "original"); assert.equal(calls.length, count);
  documents.rebind(first, "job-c", target);
  assert.throws(() => capability.read(), /连接归属/);
  const saving = documents.save(first);
  assert.throws(() => documents.rebind(first, "job-d", target), /保存正在进行/);
  await saving;
  await documents.discardAll();
});
test("explicit persistence-failure discard reports exact drafts and clears memory", async () => {
  const store = new MemoryDrafts();
  const documents = new SftpEditorDocuments(async <T>() => ({ path: "/root/file", text: "original", encoding: "utf8", bom: false, sha: "a".repeat(64), permissions: 0o644, bytes: 8 }) as T, store);
  const id = await documents.open("job", "/root/file", "Original host", target);
  documents.patch({ docId: id, baseVersion: 0, sequence: 1, start: 8, deleteCount: 0, text: "!" });
  store.write = async () => { throw new Error("synthetic database failure"); };
  await assert.rejects(() => documents.discardAll(), /database failure/);
  assert.equal(documents.getSnapshot().length, 1);
  assert.deepEqual(await documents.discardAll({ allowPersistenceFailure: true }), ["Original host · /root/file"]);
  assert.equal(documents.getSnapshot().length, 0);
});
test("2MiB document accepts small ordered tail edits without full text in snapshots", async () => {
  const raw = "x".repeat(SFTP_EDITOR_FILE_LIMIT - 128);
  const { documents } = fixture(raw);
  const id = await documents.open("job", "/root/file", "host", target);
  const began = performance.now();
  for (let index = 1; index <= 64; index++) documents.patch({ docId: id, baseVersion: index - 1, sequence: index, start: raw.length + index - 1, deleteCount: 0, text: "x" });
  const elapsed = performance.now() - began;
  assert.equal(documents.read(id).text.length, raw.length + 64);
  assert.ok(JSON.stringify(documents.getSnapshot()).length < 2048);
  assert.ok(elapsed < 3000, `64 tail patches took ${elapsed}ms`);
  await documents.close(id, "discard", 64);
});
test("encoded byte accounting handles surrogate joins, deletions and POSIX special bits", () => {
  for (const before of ["中😀x", "\ud83dx", "x\ude00", "ascii"]) for (const after of ["中😀y", "😀", "", "ascii\n"]) {
    const patch = editorTextPatch(before, after);
    assert.equal(editorPatchedBytes(before, editorEncodedBytes(before, "utf8", false), patch, "utf8"), editorEncodedBytes(after, "utf8", false));
  }
  assert.equal(sftpMode("6751"), 0o6751); assert.equal(sftpMode("0999"), null); assert.equal(sftpModeText(0o4750), "4750");
});
