import { useEffect, useRef } from "react";
import "@xterm/xterm/css/xterm.css";
import type { SessionRuntime } from "./session-runtime";

interface TerminalPaneProps {
  runtime: SessionRuntime;
  visible: boolean;
  onFocus: () => void;
  inputRequest?: { id: string; text: string };
}

export function TerminalPane({ runtime, visible, onFocus, inputRequest }: TerminalPaneProps) {
  const container = useRef<HTMLDivElement>(null);
  const focusCallback = useRef(onFocus);
  focusCallback.current = onFocus;

  useEffect(() => {
    if (!container.current) return;
    return runtime.attach(container.current, () => focusCallback.current());
  }, [runtime]);

  useEffect(() => runtime.setVisible(visible), [runtime, visible]);

  useEffect(() => {
    if (inputRequest) runtime.sendSnippet(inputRequest.id, inputRequest.text);
  }, [runtime, inputRequest?.id]);

  return <div ref={container} style={{ display: "contents" }} />;
}
