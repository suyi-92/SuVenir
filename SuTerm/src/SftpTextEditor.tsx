import { useCallback, useEffect, useRef, useState } from "react";
import { Badge, Button, Notice, TextArea, TextField } from "@mono-ui/core";
import { editorEncodedBytes, editorPatchedBytes, editorTextPatch, SFTP_EDITOR_FILE_LIMIT, type SftpEditorAck, type SftpEditorInitial, type SftpEditorMetadata, type SftpEditorPatch } from "./sftp-editor-model";

export interface SftpTextEditorProps {
  disabled?: boolean;
  docId: string;
  version: number;
  metadata: Omit<SftpEditorMetadata, "target">;
  onRequestDocument: () => Promise<SftpEditorInitial>;
  onPatch: (patch: SftpEditorPatch) => Promise<SftpEditorAck>;
  onSave: (docId: string, sequence: number) => Promise<void>;
  onClose: (docId: string, sequence: number) => Promise<void>;
}
interface InputRange { start: number; end: number; inputType: string }
type Edit = Pick<SftpEditorPatch, "start" | "deleteCount" | "text">;
interface UndoEntry { sequence: number; forward: Edit; backward: Edit; bytes: number }

/** The view owns one local text value. Only ordered deltas reach the main owner. */
export function SftpTextEditor({ docId, metadata, onRequestDocument, onPatch, onSave, onClose, disabled = false }: SftpTextEditorProps) {
  const [text, setText] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [frozen, setFrozen] = useState(false);
  const frozenInput = useRef(false);
  const freezeTokens = useRef(new Set<string>());
  const [find, setFind] = useState("");
  const [replace, setReplace] = useState("");
  const [searchMessage, setSearchMessage] = useState("");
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
  const handlers = useRef({ onRequestDocument, onPatch, onSave, onClose });
  handlers.current = { onRequestDocument, onPatch, onSave, onClose };
  const inputDisabled = disabled || frozen;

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

  function change(next: string, range: InputRange | null = null, recordHistory = true, historyIntent: Pick<SftpEditorPatch, "undoOf" | "redoOf"> = {}): void {
    if (disabled || frozenInput.current) { if (textarea.current) textarea.current.value = current.current; return; }
    const previous = current.current;
    if (next === previous) return;
    let patch: Pick<SftpEditorPatch, "start" | "deleteCount" | "text">;
    const inserted = range ? next.length - (previous.length - (range.end - range.start)) : -1;
    if (range && range.inputType.startsWith("insert") && inserted >= 0) {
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
      return;
    }
    const nextSequence = ++sequence.current;
    if (recordHistory) {
      const backward = { start: patch.start, deleteCount: patch.text.length, text: previous.slice(patch.start, patch.start + patch.deleteCount) };
      const bytes = (patch.text.length + backward.text.length) * 2;
      historyBytes.current -= redo.current.reduce((total, entry) => total + entry.bytes, 0);
      redo.current = [];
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
    }).catch(reason => { syncError.current = new Error(String(reason)); setError(String(reason)); });
  }
  function history(backward: boolean): void {
    if (inputDisabled || busy || metadata.saving || loading) return;
    const source = backward ? undo.current : redo.current;
    const target = backward ? redo.current : undo.current;
    const entry = source.pop();
    if (!entry) return;
    const edit = backward ? entry.backward : entry.forward;
    const next = current.current.slice(0, edit.start) + edit.text + current.current.slice(edit.start + edit.deleteCount);
    change(next, { start: edit.start, end: edit.start + edit.deleteCount, inputType: "insertReplacementText" }, false, backward ? { undoOf: entry.sequence } : { redoOf: entry.sequence });
    target.push(entry);
    requestAnimationFrame(() => { textarea.current?.focus(); textarea.current?.setSelectionRange(edit.start + edit.text.length, edit.start + edit.text.length); });
  }
  async function action(close: boolean): Promise<void> {
    if (busy || inputDisabled) return;
    setBusy(true); setError("");
    try {
      await flush();
      if (close) await handlers.current.onClose(docId, sequence.current);
      else await handlers.current.onSave(docId, sequence.current);
    } catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  }
  function findNext(): void {
    const input = textarea.current;
    if (!input || !find || inputDisabled) return;
    const start = input.selectionEnd;
    const index = current.current.indexOf(find, start);
    const match = index >= 0 ? index : current.current.indexOf(find);
    if (match < 0) { setSearchMessage("未找到匹配文本。"); return; }
    input.focus(); input.setSelectionRange(match, match + find.length);
    setSearchMessage(index < 0 ? "已从文首继续查找。" : "已选中匹配文本。");
  }
  function replaceSelection(): void {
    const input = textarea.current;
    if (!input || !find || inputDisabled) return;
    if (current.current.slice(input.selectionStart, input.selectionEnd) !== find) { findNext(); return; }
    const start = input.selectionStart, end = input.selectionEnd;
    // setRangeText keeps browser selection coherent. The ordered edit is sent once.
    input.setRangeText(replace, start, end, "end");
    change(input.value, { start, end, inputType: "insertReplacementText" });
    input.focus();
  }
  function replaceAll(): void {
    if (!find || inputDisabled) return;
    const parts = current.current.split(find);
    setSearchMessage(`已替换 ${parts.length - 1} 处。`);
    change(parts.join(replace));
  }

  return <section className="sftp-editor" aria-label="SFTP文本编辑器">
    <div className="sftp-editor-heading"><span className="sftp-path">{metadata.hostLabel}{"\n"}{metadata.path}</span><Badge tone={metadata.dirty ? "neutral" : "positive"}>{metadata.dirty ? "未保存" : "已保存"}</Badge></div>
    <p className="ssh-hint">{metadata.encoding.toUpperCase()} · {metadata.bom ? "BOM" : "无BOM"} · {metadata.newlines} · mode {metadata.permissions === null ? "未知" : (metadata.permissions & 0o7777).toString(8).padStart(4, "0")}</p>
    <div className="sftp-editor-search"><TextField label="查找" value={find} disabled={inputDisabled} onChange={event => setFind(event.target.value)} /><TextField label="替换为" value={replace} disabled={inputDisabled} onChange={event => setReplace(event.target.value)} /><Button size="sm" variant="secondary" disabled={inputDisabled || !find || loading} onClick={findNext}>查找下一个</Button><Button size="sm" variant="secondary" disabled={inputDisabled || !find || loading || busy || metadata.saving} onClick={replaceSelection}>替换</Button><Button size="sm" variant="secondary" disabled={inputDisabled || !find || loading || busy || metadata.saving} onClick={replaceAll}>全部替换</Button></div>
    {searchMessage && <p role="status" className="ssh-hint">{searchMessage}</p>}
    <div className="sftp-actions"><Button size="sm" variant="secondary" disabled={inputDisabled || busy || loading || !undo.current.length} onClick={() => history(true)}>撤销</Button><Button size="sm" variant="secondary" disabled={inputDisabled || busy || loading || !redo.current.length} onClick={() => history(false)}>重做</Button></div>
    <div className="sftp-editor-content" ref={node => { textarea.current = node?.querySelector("textarea") ?? null; }}><TextArea label="文件内容" value={text} spellCheck={false} disabled={inputDisabled || loading || busy || metadata.saving} onChange={event => { const range = beforeInput.current; beforeInput.current = null; change(event.target.value, (event.nativeEvent as InputEvent).isComposing || range?.inputType.includes("Composition") ? null : range); }} onKeyDown={event => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") { event.preventDefault(); void action(false); }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") { event.preventDefault(); history(!event.shiftKey); }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "y") { event.preventDefault(); history(false); }
    }} /></div>
    {(error || metadata.error) && <Notice tone="danger">{error || metadata.error}</Notice>}
    {metadata.uncertainPath && <Notice tone="warning">上次保存结果待核实，草稿保留。精确证据路径<span className="sftp-path">{metadata.uncertainPath}</span></Notice>}
    <p className="ssh-hint">保存前及发布前完整读取远端SHA，临时对象完整回读后原子替换。SFTP v3路径检查与修改之间仍存在外部并发窗口。原子替换按新对象语义处理属主、ACL、扩展属性及硬链接关联。</p>
    <div className="sftp-actions"><Button disabled={inputDisabled || loading || busy || metadata.saving || !!syncError.current} onClick={() => void action(false)}>{metadata.saving || busy ? "正在处理…" : "保存"}</Button><Button variant="secondary" disabled={inputDisabled || loading || busy || metadata.saving} onClick={() => void action(true)}>关闭编辑稿</Button></div>
  </section>;
}
