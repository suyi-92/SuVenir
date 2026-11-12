import { useEffect, useRef } from "react";
import "@xterm/xterm/css/xterm.css";
import type { SessionRuntime } from "./session-runtime";
import type { TerminalAction } from "./terminal-actions";

interface TerminalPaneProps {
  runtime: SessionRuntime;
  visible: boolean;
  active?: boolean;
  onFocus: () => void;
  onAction: (action: TerminalAction) => void;
  onPaste: (text: string) => void;
  inputRequest?: { id: string; text: string };
}

export function TerminalPane({ runtime, visible, active = true, onFocus, onAction, onPaste, inputRequest }: TerminalPaneProps) {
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

  useEffect(() => runtime.setVisible(visible), [runtime, visible]);
  useEffect(() => runtime.setActive(active), [runtime, active]);

  useEffect(() => runtime.setActionHandler(action => actionCallback.current(action)), [runtime]);
  useEffect(() => runtime.setPasteHandler(text => pasteCallback.current(text)), [runtime]);

  useEffect(() => {
    if (inputRequest) runtime.sendSnippet(inputRequest.id, inputRequest.text);
  }, [runtime, inputRequest?.id]);

  return <div ref={container} style={{ display: "contents" }} />;
}
