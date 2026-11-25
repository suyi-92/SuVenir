import { useCallback, useEffect, useRef, useState } from "react";
import { Badge, Button, Checkbox, Notice, TextArea, TextField } from "@sukit/primitives";
import { SftpEditorPreview, sftpEditorPreviewLanguage } from "./SftpEditorPreview";
import { editorEncodedBytes, editorPatchedBytes, editorTextPatch, SFTP_EDITOR_FILE_LIMIT, type SftpEditorAck, type SftpEditorHistoryStep, type SftpEditorInitial, type SftpEditorMetadata, type SftpEditorPatch } from "./sftp-editor-model";
import type { EditorSearchAction, EditorSearchRequest, EditorSearchResult } from "./sftp-editor-search";
import "./sftp-editor.css";

export interface SftpTextEditorProps {
  disabled?: boolean;
  docId: string;
  version: number;
  metadata: Omit<SftpEditorMetadata, "target">;
  onRequestDocument: () => Promise<SftpEditorInitial>;
  onRequestHistory?: (backward: boolean) => Promise<SftpEditorHistoryStep | null>;
  onPatch: (patch: SftpEditorPatch) => Promise<SftpEditorAck>;
  onSave: (docId: string, sequence: number) => Promise<void>;
  onClose: (docId: string, sequence: number) => Promise<void>;
}
interface InputRange { start: number; end: number; inputType: string }
type Edit = Pick<SftpEditorPatch, "start" | "deleteCount" | "text" | "newlineEdits">;
interface UndoEntry { sequence: number; forward: Edit; backward: Edit; bytes: number }
interface RunningSearch { worker: Worker; timer: number }

/** The view owns one local text value. Only ordered deltas reach the main owner. */
export function SftpTextEditor({ docId, metadata, onRequestDocument, onRequestHistory, onPatch, onSave, onClose, disabled = false }: SftpTextEditorProps) {
  const [text, setText] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [frozen, setFrozen] = useState(false);
  const frozenInput = useRef(false);
  const freezeTokens = useRef(new Set<string>());
  const [find, setFind] = useState("");
  const [replace, setReplace] = useState("");
  const [regex, setRegex] = useState(false);
  const [matchCase, setMatchCase] = useState(true);
  const [searchMessage, setSearchMessage] = useState("");
  const [searching, setSearching] = useState(false);
  const [preview, setPreview] = useState(false);
  const [retainedHistory, setRetainedHistory] = useState({ canUndo: false, canRedo: false });
  const [historyReading, setHistoryReading] = useState(false);
  const historyRequest = useRef<object | null>(null);
  const searchJob = useRef<RunningSearch | null>(null);
  const lastMatch = useRef<{ start: number; end: number } | null>(null);
  const textarea = useRef<HTMLTextAreaElement | null>(null);
  const current = useRef("");
  const byteCount = useRef(0);
  const undo = useRef<UndoEntry[]>([]);
  const redo = useRef<UndoEntry[]>([]);
  const historyBytes = useRef(0);
  const version = useRef(0);
  const sequence = useRef(0);
  const chain = useRef<Promise<void>>(Promise.resolve());
  const syncError = useRef<Error | null>(null);
  const beforeInput = useRef<InputRange | null>(null);
  const loadedDocId = useRef<string | null>(null);
  const handlers = useRef({ onRequestDocument, onRequestHistory, onPatch, onSave, onClose });
  handlers.current = { onRequestDocument, onRequestHistory, onPatch, onSave, onClose };
  const inputDisabled = disabled || frozen;
  const searchDisabled = useRef(false);
  searchDisabled.current = inputDisabled || busy || metadata.saving || loading || historyReading;
  const previewLanguage = sftpEditorPreviewLanguage(metadata.path);

  useEffect(() => () => {
    historyRequest.current = null;
    if (searchJob.current) {
      searchJob.current.worker.terminate();
      window.clearTimeout(searchJob.current.timer);
      searchJob.current = null;
    }
  }, []);

  useEffect(() => {
    if (disabled || loadedDocId.current === docId) return;
    let alive = true;
    setLoading(true); setError(""); syncError.current = null;
    chain.current = handlers.current.onRequestDocument().then(initial => {
      if (!alive || initial.docId !== docId) return;
      current.current = initial.text; version.current = initial.version; sequence.current = initial.sequence;
      loadedDocId.current = docId;
      byteCount.current = editorEncodedBytes(initial.text, metadata.encoding, metadata.bom);
      undo.current = []; redo.current = []; historyBytes.current = 0;
      setRetainedHistory({ canUndo: initial.canUndo, canRedo: initial.canRedo });
      setText(initial.text); setLoading(false);
    }).catch(reason => { if (alive) { syncError.current = new Error(String(reason)); setError(String(reason)); setLoading(false); } });
    return () => { alive = false; };
  }, [docId, disabled]);
  useEffect(() => {
    const input = textarea.current;
    if (!input) return;
    const before = (event: InputEvent) => { beforeInput.current = { start: input.selectionStart, end: input.selectionEnd, inputType: event.inputType }; };
    input.addEventListener("beforeinput", before);
    return () => input.removeEventListener("beforeinput", before);
  }, [docId]);

  const flush = useCallback(async () => {
    await chain.current;
    if (syncError.current) throw syncError.current;
  }, []);
  useEffect(() => {
    const listener = (event: Event) => {
      const detail = (event as CustomEvent<{ waitUntil: (promise: Promise<void>) => void }>).detail;
      detail?.waitUntil(flush());
    };
    window.addEventListener("native-editor-flush", listener);
    const freeze = (event: Event) => {
      const detail = (event as CustomEvent<boolean | { frozen: boolean; token?: string }>).detail;
      const value = typeof detail === "boolean" ? detail : detail?.frozen === true;
      const token = typeof detail === "object" && typeof detail?.token === "string" && detail.token ? detail.token : "legacy";
      if (value) freezeTokens.current.add(token); else freezeTokens.current.delete(token);
      frozenInput.current = freezeTokens.current.size > 0; setFrozen(frozenInput.current);
    };
    window.addEventListener("native-editor-freeze", freeze);
    return () => { window.removeEventListener("native-editor-flush", listener); window.removeEventListener("native-editor-freeze", freeze); };
  }, [flush]);

  function change(next: string, range: InputRange | null = null, recordHistory = true, historyIntent: Pick<SftpEditorPatch, "undoOf" | "redoOf"> = {}, edit?: Edit): boolean {
    if (disabled || frozenInput.current) { if (textarea.current) textarea.current.value = current.current; return false; }
    const previous = current.current;
    if (next === previous) return true;
    resetSearch();
    let patch: Edit;
    const inserted = range ? next.length - (previous.length - (range.end - range.start)) : -1;
    if (edit) patch = edit;
    else if (range && range.inputType.startsWith("insert") && inserted >= 0) {
      patch = { start: range.start, deleteCount: range.end - range.start, text: next.slice(range.start, range.start + inserted) };
    } else if (range && range.start !== range.end && range.inputType.startsWith("delete")) {
      patch = { start: range.start, deleteCount: range.end - range.start, text: "" };
    } else if (range?.inputType.startsWith("delete") && previous.length > next.length) {
      const count = previous.length - next.length;
      patch = { start: range.inputType.endsWith("Backward") ? range.start - count : range.start, deleteCount: count, text: "" };
    } else patch = editorTextPatch(previous, next);
    const bytes = editorPatchedBytes(previous, byteCount.current, patch, metadata.encoding);
    if (bytes > SFTP_EDITOR_FILE_LIMIT) {
      setError("内容超过单文件2MiB预算，本次输入尚未应用。");
      if (textarea.current) textarea.current.value = previous;
      return false;
    }
    const nextSequence = ++sequence.current;
    if (recordHistory) {
      const backward = { start: patch.start, deleteCount: patch.text.length, text: previous.slice(patch.start, patch.start + patch.deleteCount) };
      const bytes = (patch.text.length + backward.text.length) * 2;
      historyBytes.current -= redo.current.reduce((total, entry) => total + entry.bytes, 0);
      redo.current = [];
      setRetainedHistory(previous => previous.canRedo ? { ...previous, canRedo: false } : previous);
      undo.current.push({ sequence: nextSequence, forward: patch, backward, bytes }); historyBytes.current += bytes;
      while (undo.current.length > 128 || historyBytes.current > 8 * 1024 * 1024) historyBytes.current -= undo.current.shift()!.bytes;
    }
    byteCount.current = bytes;
    current.current = next; setText(next);
    chain.current = chain.current.then(async () => {
      if (syncError.current) return;
      const ack = await handlers.current.onPatch({ docId, baseVersion: version.current, sequence: nextSequence, ...patch, ...historyIntent });
      if (ack.docId !== docId || ack.sequence !== nextSequence || ack.version !== version.current + 1) throw new Error("主窗编辑确认与本次输入不一致，当前输入已保留。");
      version.current = ack.version;
      if (sequence.current === nextSequence) setRetainedHistory({ canUndo: ack.canUndo, canRedo: ack.canRedo });
    }).catch(reason => { syncError.current = new Error(String(reason)); setError(String(reason)); });
    return true;
  }
  function applyHistory(edit: Edit, id: number, backward: boolean): boolean {
    const next = current.current.slice(0, edit.start) + edit.text + current.current.slice(edit.start + edit.deleteCount);
    const applied = change(next, { start: edit.start, end: edit.start + edit.deleteCount, inputType: "insertReplacementText" }, false,
      backward ? { undoOf: id } : { redoOf: id });
    if (applied) requestAnimationFrame(() => {
      textarea.current?.focus();
      textarea.current?.setSelectionRange(edit.start + edit.text.length, edit.start + edit.text.length);
    });
    return applied;
  }
  function history(backward: boolean): void {
    if (inputDisabled || busy || metadata.saving || loading || historyRequest.current) return;
    const source = backward ? undo.current : redo.current;
    const target = backward ? redo.current : undo.current;
    const entry = source.pop();
    if (entry) {
      if (applyHistory(backward ? entry.backward : entry.forward, entry.sequence, backward)) target.push(entry);
      else source.push(entry);
      return;
    }
    const readHistory = handlers.current.onRequestHistory;
    if (!readHistory || !(backward ? retainedHistory.canUndo : retainedHistory.canRedo)) return;
    undo.current = []; redo.current = []; historyBytes.current = 0;
    const request = {};
    historyRequest.current = request;
    resetSearch();
    setHistoryReading(true);
    void flush().then(() => readHistory(backward)).then(step => {
      if (historyRequest.current !== request || frozenInput.current) return;
      if (!step) {
        setRetainedHistory(previous => ({ ...previous, [backward ? "canUndo" : "canRedo"]: false }));
      } else if (step.docId !== docId || step.sequence !== sequence.current || step.version !== version.current) {
        setError("编辑历史已变化，请重新打开文件。");
      } else applyHistory(step.edit, step.historyId, backward);
    }).catch(reason => { if (historyRequest.current === request && !frozenInput.current) setError(String(reason)); }).finally(() => {
      if (historyRequest.current === request) {
        historyRequest.current = null;
        setHistoryReading(false);
      }
    });
  }
  async function action(close: boolean): Promise<void> {
    if (busy || inputDisabled || historyRequest.current) return;
    resetSearch();
    setBusy(true); setError("");
    try {
      await flush();
      if (close) await handlers.current.onClose(docId, sequence.current);
      else await handlers.current.onSave(docId, sequence.current);
    } catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  }
  function stopSearch() {
    if (!searchJob.current) return;
    searchJob.current.worker.terminate();
    window.clearTimeout(searchJob.current.timer);
    searchJob.current = null;
    setSearching(false);
  }
  function resetSearch() {
    stopSearch();
    lastMatch.current = null;
    setSearchMessage("");
  }
  function search(action: EditorSearchAction) {
    const input = textarea.current;
    if (!input || !find || searchDisabled.current || searchJob.current) return;
    const selection = { start: input.selectionStart, end: input.selectionEnd };
    const request: EditorSearchRequest = {
      text: current.current, query: find, replacement: replace, regex, matchCase, selection, action,
      skipCurrent: lastMatch.current?.start === selection.start && lastMatch.current?.end === selection.end,
    };
    const startSequence = sequence.current;
    let worker: Worker;
    try { worker = new Worker(new URL("./sftp-editor-search.worker.ts", import.meta.url), { type: "module" }); }
    catch { setSearchMessage("无法启动查找，请重试。"); return; }
    setSearching(true); setSearchMessage("");
    const finish = (message: { result?: EditorSearchResult; error?: string }) => {
      if (searchJob.current?.worker !== worker) return;
      stopSearch();
      if (searchDisabled.current || frozenInput.current || startSequence !== sequence.current) return;
      if (action !== "all" && (input.selectionStart !== selection.start || input.selectionEnd !== selection.end)) return;
      if (message.error) { setSearchMessage(message.error); return; }
      const result = message.result;
      if (!result || result.type === "missing") { setSearchMessage("未找到匹配文本。"); return; }
      if (result.type === "match") {
        input.focus(); input.setSelectionRange(result.range.start, result.range.end);
        lastMatch.current = result.range;
        setSearchMessage(result.wrapped ? "已从文件另一端继续查找。" : "已选中匹配文本。");
      } else if (result.edit) {
        const edit = result.edit;
        const next = request.text.slice(0, edit.start) + edit.text + request.text.slice(edit.start + edit.deleteCount);
        if (change(next, null, true, {}, edit)) {
          setSearchMessage(`已替换 ${result.count} 处。`);
          if (action === "replace") requestAnimationFrame(() => {
            input.focus(); input.setSelectionRange(edit.start + edit.text.length, edit.start + edit.text.length);
          });
        }
      }
    };
    searchJob.current = { worker, timer: window.setTimeout(() => finish({ error: "查找超时，请缩小表达式或查找范围。" }), 2000) };
    worker.onmessage = event => finish(event.data);
    worker.onerror = () => finish({ error: "查找失败，请重试。" });
    try { worker.postMessage(request); }
    catch { finish({ error: "无法读取查找内容，请重试。" }); }
  }

  return <section className="sftp-editor" aria-label="SFTP文本编辑器">
    <div className="sftp-editor-heading"><span className="sftp-path">{metadata.hostLabel}{"\n"}{metadata.path}</span><Badge tone={metadata.dirty ? "neutral" : "positive"}>{metadata.dirty ? "未保存" : "已保存"}</Badge></div>
    <p className="ssh-hint">{metadata.encoding.toUpperCase()} · {metadata.bom ? "BOM" : "无BOM"} · {metadata.newlines} · mode {metadata.permissions === null ? "未知" : (metadata.permissions & 0o7777).toString(8).padStart(4, "0")}</p>
    {previewLanguage && <div className="sftp-actions" role="group" aria-label="编辑器视图">
      <Button size="sm" variant="secondary" disabled={inputDisabled || loading} aria-pressed={!preview} onClick={() => setPreview(false)}>编辑</Button>
      <Button size="sm" variant="secondary" disabled={inputDisabled || loading} aria-pressed={preview} onClick={() => { resetSearch(); setPreview(true); }}>{previewLanguage === "markdown" ? "Markdown 预览" : "语法预览"}</Button>
    </div>}
    {!preview && <>
      <div className="sftp-editor-search">
        <TextField label="查找" value={find} disabled={inputDisabled} onChange={event => { resetSearch(); setFind(event.target.value); }}
          onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); search(event.shiftKey ? "previous" : "next"); } }} />
        <TextField label="替换为" value={replace} disabled={inputDisabled} onChange={event => { resetSearch(); setReplace(event.target.value); }} />
        <Button size="sm" variant="secondary" disabled={searchDisabled.current || !find || searching} onClick={() => search("previous")}>查找上一个</Button>
        <Button size="sm" variant="secondary" disabled={searchDisabled.current || !find || searching} onClick={() => search("next")}>查找下一个</Button>
        <Button size="sm" variant="secondary" disabled={searchDisabled.current || !find || searching} onClick={() => search("replace")}>替换</Button>
        <Button size="sm" variant="secondary" disabled={searchDisabled.current || !find || searching} onClick={() => search("all")}>全部替换</Button>
      </div>
      <div className="sftp-actions">
        <Checkbox label="正则表达式" checked={regex} disabled={inputDisabled} onCheckedChange={checked => { resetSearch(); setRegex(checked === true); }} />
        <Checkbox label="区分大小写" checked={matchCase} disabled={inputDisabled} onCheckedChange={checked => { resetSearch(); setMatchCase(checked === true); }} />
      </div>
      {searchMessage && <p role="status" className="ssh-hint">{searchMessage}</p>}
      <div className="sftp-actions"><Button size="sm" variant="secondary" disabled={searchDisabled.current || !undo.current.length && !retainedHistory.canUndo} onClick={() => history(true)}>撤销</Button><Button size="sm" variant="secondary" disabled={searchDisabled.current || !redo.current.length && !retainedHistory.canRedo} onClick={() => history(false)}>重做</Button></div>
    </>}
    <div className="sftp-editor-content" hidden={preview} ref={node => { textarea.current = node?.querySelector("textarea") ?? null; }}><TextArea label="文件内容" value={text} spellCheck={false} disabled={searchDisabled.current} onChange={event => { const range = beforeInput.current; beforeInput.current = null; change(event.target.value, (event.nativeEvent as InputEvent).isComposing || range?.inputType.includes("Composition") ? null : range); }} onKeyDown={event => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") { event.preventDefault(); void action(false); }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") { event.preventDefault(); history(!event.shiftKey); }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "y") { event.preventDefault(); history(false); }
    }} /></div>
    {preview && previewLanguage && <SftpEditorPreview text={text} language={previewLanguage} />}
    {(error || metadata.error) && <Notice tone="danger">{error || metadata.error}</Notice>}
    {metadata.uncertainPath && <Notice tone="warning">上次保存结果待核实，草稿保留。精确证据路径<span className="sftp-path">{metadata.uncertainPath}</span></Notice>}
    <p className="ssh-hint">保存前及发布前完整读取远端SHA，临时对象完整回读后原子替换。SFTP v3路径检查与修改之间仍存在外部并发窗口。原子替换按新对象语义处理属主、ACL、扩展属性及硬链接关联。</p>
    <div className="sftp-actions"><Button disabled={searchDisabled.current || !!syncError.current} onClick={() => void action(false)}>{metadata.saving || busy ? "正在处理…" : "保存"}</Button><Button variant="secondary" disabled={searchDisabled.current} onClick={() => void action(true)}>关闭编辑稿</Button></div>
  </section>;
}
