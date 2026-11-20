import React, { useLayoutEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { useWorkspaceStorage } from "../../../src/use-workspace-storage";
import { parseWorkspaceStorage, readWorkspaceStorage, workspaceStorageKey, type WorkspaceDocument } from "../../../src/workspace-storage";

const initialDocument = parseWorkspaceStorage(null).document;
localStorage.setItem(workspaceStorageKey, JSON.stringify(initialDocument));
const initial = readWorkspaceStorage();
const control: any = {
  model: initial.document,
  commit: { status: "not-started" },
  applies: [],
  persisted: () => JSON.parse(localStorage.getItem(workspaceStorageKey)!),
};
(window as any).__workspaceCommit = control;

function Model({ document, setDocument }: { document: WorkspaceDocument; setDocument: React.Dispatch<React.SetStateAction<WorkspaceDocument>> }) {
  const storage = useWorkspaceStorage(initial, document, true);
  useLayoutEffect(() => {
    control.model = document;
    control.message = storage.message;
    control.raw = storage.raw;
    control.flush = () => storage.flush();
    control.change = (label: string) => flushSync(() => setDocument(current => ({
      ...current, recentHostIds: [label], preferences: { ...current.preferences, commandsOpen: !current.preferences.commandsOpen },
    })));
    control.reset = () => {
      const snapshot = readWorkspaceStorage();
      storage.reset(snapshot);
      flushSync(() => setDocument(snapshot.document));
    };
    control.save = () => {
      const candidate = { ...document, terminalSettings: { ...document.terminalSettings, fontSize: 18, lineHeight: 1.7, scrollback: 9000 } };
      control.commit = { status: "pending" };
      control.commitTask = storage.commit(candidate, () => {
        control.applies.push({ stored: control.persisted(), modelBefore: control.model });
        flushSync(() => setDocument(candidate));
      }).then(result => {
        control.commit = { status: "resolved", result };
      }, error => {
        control.commit = { status: "rejected", error: String(error) };
      });
    };
  });
  return <section>
    <pre>{JSON.stringify(document)}</pre>
    <p>{storage.message}</p>
    <button onClick={() => control.save()}>Save settings</button>
    <button onClick={() => control.change("changed-by-button")}>Change document</button>
    <button onClick={() => control.reset()}>Reset from storage</button>
  </section>;
}

function Root() {
  const [document, setDocument] = useState(initial.document);
  const [mounted, setMounted] = useState(true);
  control.unmount = () => flushSync(() => setMounted(false));
  return mounted ? <Model document={document} setDocument={setDocument} /> : <p>Unmounted</p>;
}

createRoot(document.getElementById("root")!).render(<Root />);
