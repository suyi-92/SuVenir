import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button, Notice } from "@sukit/primitives";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { NativeDialog as Dialog, useNativeWindows, type NativeInputFlushHandle } from "./native-windows";
import { isDesktop } from "./ssh";
import type { SftpEditorDocuments } from "./sftp-editor-model";

interface LifecycleRequest { id: number; action: "close" | "reload" }

export function ApplicationLifecycle({ documents, flushHistory }: {
  documents: SftpEditorDocuments;
  flushHistory(): Promise<void>;
}) {
  const windows = useNativeWindows();
  const drafts = useSyncExternalStore(documents.subscribe, documents.getSnapshot);
  const [request, setRequest] = useState<LifecycleRequest | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [persistenceCleanupFailed, setPersistenceCleanupFailed] = useState(false);
  const current = useRef<LifecycleRequest | null>(null);
  const processing = useRef(false);
  const flushFailed = useRef(false);
  const inputFlush = useRef<NativeInputFlushHandle | null>(null);
  const latest = useRef({ windows, flushHistory });
  latest.current = { windows, flushHistory };

  async function finish(value: LifecycleRequest) {
    if (current.current?.id !== value.id) return;
    await latest.current.flushHistory();
    if (current.current?.id !== value.id) return;
    const action = await invoke<string>("lifecycle_confirm", { id: value.id });
    if (action === "reload") location.reload();
  }

  useEffect(() => {
    if (!isDesktop()) return;
    let live = true;
    let cleanup: (() => void) | undefined;
    void listen<LifecycleRequest>("app-lifecycle-request", event => {
      const value = event.payload;
      if (!live || !Number.isSafeInteger(value?.id) || !["close", "reload"].includes(value.action)) return;
      if (current.current?.id === value.id) return;
      void inputFlush.current?.release().catch(() => undefined);
      current.current = value;
      flushFailed.current = false;
      setError("");
      setPersistenceCleanupFailed(false);
      setBusy(true);
      const input = latest.current.windows.flushInputs(); inputFlush.current = input;
      void input.completion.then(async () => {
        if (current.current?.id !== value.id) { await input.release(); return; }
        if (!documents.hasDirty()) await finish(value);
        else setRequest(value);
      }).catch(cause => { if (current.current?.id === value.id) { flushFailed.current = true; setError(String(cause)); setRequest(value); } }).finally(() => { if (live && current.current?.id === value.id) setBusy(false); });
    }).then(unlisten => {
      if (!live) { unlisten(); return; }
      cleanup = unlisten;
      void invoke("lifecycle_register");
    });
    const reload = (event: KeyboardEvent) => {
      if (event.key !== "F5" && !((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "r" && !event.shiftKey)) return;
      event.preventDefault();
      if (latest.current.windows.mainBlocked) return;
      void invoke("lifecycle_request", { action: "reload" });
    };
    window.addEventListener("keydown", reload, true);
    return () => { live = false; cleanup?.(); window.removeEventListener("keydown", reload, true); void inputFlush.current?.release().catch(() => undefined); inputFlush.current = null; };
  }, [documents]);

  useEffect(() => {
    const guard = (event: BeforeUnloadEvent) => {
      if (documents.hasDirty()) { event.preventDefault(); event.returnValue = ""; }
    };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [drafts, documents]);

  async function decide(save: boolean, allowPersistenceFailure = false) {
    const value = current.current;
    if (!value || processing.current) return;
    processing.current = true;
    setBusy(true); setError("");
    try {
      if (save && flushFailed.current) throw new Error("窗口输入同步尚未完成。请取消退出，回到编辑窗口核对输入后重试。");
      if (save) await documents.saveAll();
      else await documents.discardAll({ allowPersistenceFailure });
      if (documents.hasDirty()) throw new Error("还有未完成的编辑保存，请等待回执后重试。");
      await finish(value);
    } catch (cause) { setError(String(cause)); if (!save) setPersistenceCleanupFailed(true); }
    finally { processing.current = false; setBusy(false); }
  }
  function cancel() {
    if (busy || !current.current) return;
    void invoke("lifecycle_cancel", { id: current.current.id });
    const input = inputFlush.current; inputFlush.current = null;
    void input?.release().catch(cause => setError(String(cause)));
    current.current = null; setRequest(null); setError("");
  }

  return <Dialog nativeKind="app-exit" open={request !== null} onOpenChange={open => { if (!open) cancel(); }}
    nativeBusy={busy} title={request?.action === "reload" ? "刷新 SuTerm" : "退出 SuTerm"}
    description="处理远端文件编辑稿后继续。"
    footer={<><Button variant="secondary" disabled={busy} onClick={cancel}>取消</Button>
      <Button variant="secondary" disabled={busy} onClick={() => void decide(false)}>丢弃编辑稿并继续</Button>
      {persistenceCleanupFailed && <Button variant="secondary" disabled={busy} onClick={() => void decide(false, true)}>本地清理失败仍继续</Button>}
      <Button disabled={busy} onClick={() => void decide(true)}>保存全部并继续</Button></>}>
    {busy && <p role="status">正在同步窗口输入或等待保存结果。</p>}
    {error && <Notice tone="danger">{error}</Notice>}
    {persistenceCleanupFailed && <Notice tone="warning">本地草稿清理未完成。选择“本地清理失败仍继续”后，旧持久草稿可能在下次启动时再次出现。</Notice>}
    <ul>{drafts.filter(draft => draft.dirty || draft.saving).map(draft => <li key={draft.docId}>{draft.hostLabel} · {draft.path}{draft.saving ? " · 保存中" : " · 未保存"}</li>)}</ul>
  </Dialog>;
}
