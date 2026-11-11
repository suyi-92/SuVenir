import { useEffect, useRef, useState } from "react";
import {
  writeWorkspaceStorage,
  type WorkspaceDocument,
  type WorkspaceStorageSnapshot,
} from "./workspace-storage";

/** Serialize writes and stop on errors; a stale window never overwrites a newer archive. */
export function useWorkspaceStorage(initial: WorkspaceStorageSnapshot, document: WorkspaceDocument, ready: boolean) {
  const base = useRef(initial.raw);
  const saved = useRef(JSON.stringify(initial.document));
  const pending = useRef<string | null>(null);
  const writing = useRef(false);
  const epoch = useRef(0);
  const paused = useRef(initial.status === "invalid" || initial.status === "unavailable");
  const [message, setMessage] = useState(initial.message);
  const [raw, setRaw] = useState(initial.raw);
  const [retryable, setRetryable] = useState(false);
  const serialized = JSON.stringify(document);

  async function drain() {
    if (writing.current || paused.current) return;
    writing.current = true;
    const generation = epoch.current;
    try {
      while (pending.current !== null && !paused.current && generation === epoch.current) {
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
          setMessage(result.message ?? result.snapshot.message);
          setRetryable(result.reason === "write" || result.reason === "lock" || result.reason === "lock-unavailable");
          // Keep the actual archive available for export, including conflicting bytes.
          setRaw(result.snapshot.raw);
          break;
        }
        base.current = result.snapshot.raw;
        saved.current = candidate;
        setRaw(result.snapshot.raw);
        setMessage("");
      }
    } finally {
      writing.current = false;
      if (pending.current !== null && !paused.current) void drain();
    }
  }

  useEffect(() => {
    if (!ready) return;
    pending.current = serialized;
    void drain();
  }, [serialized, ready]);

  useEffect(() => () => { epoch.current++; pending.current = null; }, []);

  return {
    message, raw, retryable,
    retry() {
      paused.current = false;
      pending.current = serialized;
      void drain();
    },
    reset(snapshot: WorkspaceStorageSnapshot) {
      epoch.current++;
      base.current = snapshot.raw;
      saved.current = JSON.stringify(snapshot.document);
      pending.current = null;
      paused.current = snapshot.status === "invalid" || snapshot.status === "unavailable";
      setMessage(snapshot.message);
      setRaw(snapshot.raw);
      setRetryable(false);
    },
  };
}
