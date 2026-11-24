import { useEffect, useMemo, useRef, useState } from "react";
import {
  readWorkspaceStorage,
  writeWorkspaceStorage,
  type WorkspaceDocument,
  type WorkspaceStorageSnapshot,
  type WorkspaceWriteResult,
} from "./workspace-storage";

type WorkspaceCommitResult = WorkspaceWriteResult & { applied: boolean; message?: string };
const AUTOSAVE_DEBOUNCE_MS = 180;

/** Serialize writes and stop on errors; a stale window never overwrites a newer archive. */
export function useWorkspaceStorage(initial: WorkspaceStorageSnapshot, document: WorkspaceDocument, ready: boolean) {
  const base = useRef(initial.raw);
  const saved = useRef(JSON.stringify(initial.document));
  const pending = useRef<string | null>(null);
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const writing = useRef(false);
  const committing = useRef(false);
  const idle = useRef(new Set<() => void>());
  const epoch = useRef(0);
  const paused = useRef(initial.status === "invalid" || initial.status === "unavailable");
  const [status, setStatus] = useState({ message: initial.message, raw: initial.raw, retryable: false });
  const currentStatus = useRef(status);
  const serialized = useMemo(() => JSON.stringify(document), [document]);
  const currentDocument = useRef(serialized);
  currentDocument.current = serialized;

  function clearDebounce() {
    if (debounceTimer.current !== undefined) {
      clearTimeout(debounceTimer.current);
      debounceTimer.current = undefined;
    }
  }

  function report(next: typeof status) {
    currentStatus.current = next;
    setStatus(prev => (
      prev.message === next.message &&
      prev.retryable === next.retryable &&
      prev.raw === next.raw
    ) ? prev : next);
  }

  function notifyIdle() {
    for (const resolve of idle.current) resolve();
    idle.current.clear();
  }

  async function drain() {
    if (writing.current || paused.current || committing.current) return;
    writing.current = true;
    const generation = epoch.current;
    try {
      while (pending.current !== null && !paused.current && !committing.current && generation === epoch.current) {
        const candidate = pending.current;
        pending.current = null;
        if (candidate === saved.current) continue;
        const result = await writeWorkspaceStorage(JSON.parse(candidate) as WorkspaceDocument, base.current, {
          shouldWrite: () => generation === epoch.current,
        });
        if (generation !== epoch.current) break;
        if (!result.ok) {
          pending.current ??= candidate;
          paused.current = true;
          // Keep the actual archive available for export, including conflicting bytes.
          report({ message: result.message, raw: result.snapshot.raw,
            retryable: result.reason === "write" || result.reason === "lock" || result.reason === "lock-unavailable" });
          break;
        }
        base.current = result.snapshot.raw;
        saved.current = candidate;
        report({ message: "", raw: result.snapshot.raw, retryable: false });
      }
    } finally {
      writing.current = false;
      notifyIdle();
      if (pending.current !== null && !paused.current && !committing.current) void drain();
    }
  }

  function scheduleDrain() {
    if (paused.current || committing.current) return;
    clearDebounce();
    if (base.current === null) {
      void drain();
      return;
    }
    debounceTimer.current = setTimeout(() => {
      debounceTimer.current = undefined;
      void drain();
    }, AUTOSAVE_DEBOUNCE_MS);
  }

  useEffect(() => {
    if (!ready) {
      clearDebounce();
      return;
    }
    pending.current = serialized;
    if (serialized === saved.current && !writing.current) {
      clearDebounce();
      pending.current = null;
      return;
    }
    scheduleDrain();
  }, [serialized, ready]);

  useEffect(() => {
    const flushPending = () => {
      if (pending.current !== null && !paused.current && !committing.current) {
        clearDebounce();
        void drain();
      }
    };
    const onVisibilityChange = () => {
      if (typeof globalThis.document !== "undefined" && globalThis.document.visibilityState === "hidden") {
        flushPending();
      }
    };
    window.addEventListener("pagehide", flushPending);
    window.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("pagehide", flushPending);
      window.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, []);

  useEffect(() => () => { clearDebounce(); epoch.current++; pending.current = null; }, []);

  return {
    ...status,
    async flush() {
      clearDebounce();
      await drain();
      while (writing.current || committing.current) await new Promise<void>(resolve => idle.current.add(resolve));
      return { ok: !paused.current, ...currentStatus.current };
    },
    async commit(candidate: WorkspaceDocument, applyCommitted: () => void): Promise<WorkspaceCommitResult> {
      if (committing.current) throw new Error("终端设置正在保存，请等待原操作完成。");
      clearDebounce();
      const generation = epoch.current;
      const sourceDocument = currentDocument.current;
      const wasPaused = paused.current;
      committing.current = true;
      try {
        while (writing.current) await new Promise<void>(resolve => idle.current.add(resolve));
        if (generation !== epoch.current || currentDocument.current !== sourceDocument) {
          return { ok: false, applied: false, reason: "cancelled", snapshot: readWorkspaceStorage(),
            message: "工作区上下文已更新，本次终端设置未保存或应用。请核对后重试。" };
        }
        const result = await writeWorkspaceStorage(candidate, base.current, {
          shouldWrite: () => generation === epoch.current && currentDocument.current === sourceDocument,
        });
        if (generation !== epoch.current) {
          // A successful write stays successful even if its reply follows reset/unmount.
          // The old reply must never replace the new generation's storage baseline.
          return { ...result, applied: false, message: result.ok
            ? "终端设置已保存，但工作区上下文已更新，尚未应用到当前窗口。请重新读取工作区核实。"
            : "工作区上下文已更新，本次终端设置未保存或应用。" };
        }
        if (!result.ok) {
          if (result.reason === "cancelled" && currentDocument.current !== sourceDocument) {
            pending.current = currentDocument.current;
            if (!wasPaused) {
              paused.current = false;
              report({ message: "", raw: currentStatus.current.raw, retryable: false });
            }
            return { ...result, applied: false, message: "当前工作区布局已变化，本次终端设置未保存或应用。请核对后重试。" };
          }
          paused.current = true;
          report({ message: result.message, raw: result.snapshot.raw,
            retryable: result.reason === "write" || result.reason === "lock" || result.reason === "lock-unavailable" });
          return { ...result, applied: false };
        }
        if (currentDocument.current !== sourceDocument) {
          // Persistence has already succeeded. Pause instead of autosaving the
          // newer layout with old settings over that committed archive.
          paused.current = true;
          const snapshot = readWorkspaceStorage();
          const message = "终端设置已保存，但当前布局已变化，尚未应用。请重新读取工作区核实后继续保存。";
          report({ message, raw: snapshot.raw, retryable: false });
          return { ...result, applied: false, message };
        }
        base.current = result.snapshot.raw;
        saved.current = JSON.stringify(candidate);
        pending.current = null;
        try {
          applyCommitted();
        } catch (error) {
          paused.current = true;
          const message = `终端设置已保存，但应用到当前终端失败。请重新读取工作区核实。${String(error)}`;
          report({ message, raw: result.snapshot.raw, retryable: false });
          return { ...result, applied: false, message };
        }
        paused.current = false;
        // The caller synchronously applies the matching React/runtime state.
        // Resume from its actual latest document, including any newer layout.
        pending.current = currentDocument.current;
        report({ message: "", raw: result.snapshot.raw, retryable: false });
        return { ...result, applied: true };
      } finally {
        committing.current = false;
        notifyIdle();
        if (pending.current !== null && !paused.current) void drain();
      }
    },
    retry() {
      clearDebounce();
      paused.current = false;
      pending.current = serialized;
      void drain();
    },
    reset(snapshot: WorkspaceStorageSnapshot) {
      clearDebounce();
      epoch.current++;
      base.current = snapshot.raw;
      saved.current = JSON.stringify(snapshot.document);
      pending.current = null;
      paused.current = snapshot.status === "invalid" || snapshot.status === "unavailable";
      report({ message: snapshot.message, raw: snapshot.raw, retryable: false });
    },
  };
}
