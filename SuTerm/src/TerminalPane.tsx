import { useEffect, useLayoutEffect, useRef } from "react";
import "@xterm/xterm/css/xterm.css";
import type { SessionRuntime } from "./session-runtime";
import type { TerminalAction } from "./terminal-actions";

interface TerminalPaneProps {
  runtime: SessionRuntime;
  visible: boolean;
  onFocus: () => void;
  onAction: (action: TerminalAction) => void;
  onPaste: (text: string, paneId?: string) => void;
  inputRequest?: { id: string; text: string };
}

export function TerminalPane({ runtime, visible, onFocus, onAction, onPaste, inputRequest }: TerminalPaneProps) {
  const container = useRef<HTMLDivElement>(null);
  const focusCallback = useRef(onFocus);
  focusCallback.current = onFocus;
  const actionCallback = useRef(onAction);
  actionCallback.current = onAction;
  const pasteCallback = useRef(onPaste);
  pasteCallback.current = onPaste;

  useEffect(() => {
    if (!container.current) return;
    return runtime.attach(container.current, () => focusCallback.current());
  }, [runtime]);

  useLayoutEffect(() => runtime.setVisible(visible), [runtime, visible]);

  useEffect(() => runtime.setActionHandler(action => actionCallback.current(action)), [runtime]);
  useEffect(() => runtime.setPasteHandler((text, paneId) => pasteCallback.current(text, paneId)), [runtime]);

  useEffect(() => {
    if (inputRequest) runtime.sendSnippet(inputRequest.id, inputRequest.text);
  }, [runtime, inputRequest?.id]);

  return <div ref={container} style={{ display: "contents" }} />;
}
