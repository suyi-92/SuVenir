import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button, IconButton, TextField, Tooltip } from "@mono-ui/core";
import type { SessionRuntime } from "./session-runtime";
import type { TerminalAction } from "./terminal-actions";

export function TerminalTools({ runtime, onAction }: {
  runtime: SessionRuntime | undefined;
  onAction: (action: TerminalAction) => void;
}) {
  const snapshot = runtime?.getSnapshot();
  const writable = snapshot?.enabled && snapshot.status !== "error" && snapshot.status !== "disconnected";
  return (
    <div className="terminal-tools" role="group" aria-label="终端操作">
      <Tooltip content="搜索终端 · Ctrl+Shift+F">
        <Button size="sm" variant="ghost" icon="search" data-terminal-search disabled={!runtime} onClick={() => onAction("search")}>搜索终端</Button>
      </Tooltip>
      <Tooltip content="复制选中内容 · Ctrl+Shift+C；有选择时 Ctrl+C">
        <IconButton icon="copy" size="sm" label="复制选中内容" data-terminal-action="copy" disabled={!runtime}
          onMouseDown={event => event.preventDefault()} onClick={() => onAction("copy")} />
      </Tooltip>
      <Tooltip content="粘贴到终端 · Ctrl+Shift+V / Shift+Insert">
        <Button size="sm" variant="ghost" aria-label="粘贴到终端" disabled={!writable} onClick={() => onAction("paste")}>粘贴</Button>
      </Tooltip>
      <span className="terminal-tools-divider" aria-hidden="true" />
      <Button size="sm" variant="ghost" aria-label="减小终端字号" title="Ctrl+-" disabled={!runtime || snapshot!.fontSize <= 10} onClick={() => onAction("font-decrease")}>A−</Button>
      <Button size="sm" variant="ghost" aria-label="重置终端字号" title="Ctrl+0 · 重置为终端设置中的默认字号" disabled={!runtime} onClick={() => onAction("font-reset")}>{snapshot?.fontSize ?? 14}px</Button>
      <Button size="sm" variant="ghost" aria-label="增大终端字号" title="Ctrl++" disabled={!runtime || snapshot!.fontSize >= 24} onClick={() => onAction("font-increase")}>A+</Button>
    </div>
  );
}

export function TerminalSearch({ runtime, focusRequest, onClose }: { runtime: SessionRuntime; focusRequest: number; onClose: () => void }) {
  const [query, setQuery] = useState(() => runtime.getSelection().split(/\r?\n/u)[0] ?? "");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [regex, setRegex] = useState(false);
  const [feedback, setFeedback] = useState("");
  const input = useRef<HTMLDivElement>(null);
  const composing = useRef(false);

  function find(direction: "next" | "previous" = "next") {
    if (!query) { runtime.clearSearch(); setFeedback(""); return; }
    const result = runtime.search(query, { caseSensitive, regex }, direction);
    setFeedback(result.error ?? (result.found ? "已找到匹配" : "未找到匹配"));
  }

  useLayoutEffect(() => {
    return () => runtime.clearSearch();
  }, [runtime]);
  useEffect(() => {
    input.current?.querySelector("input")?.focus();
    input.current?.querySelector("input")?.select();
  }, [runtime, focusRequest]);
  useEffect(() => { find(); }, [runtime, query, caseSensitive, regex]);

  return (
    <div className="terminal-search" data-terminal-search role="search" aria-label={`${runtime.getSnapshot().host.name} 终端搜索`}
      onCompositionStart={() => { composing.current = true; }}
      onCompositionEnd={() => { composing.current = false; }}
      onBlur={() => { composing.current = false; }}
      onKeyDown={event => {
        if (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); }
        if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
          event.preventDefault();
          find(event.shiftKey ? "previous" : "next");
        }
      }}>
      <div ref={input} className="terminal-search-input">
        <TextField label="搜索终端" value={query} onChange={event => setQuery(event.target.value)} autoComplete="off" />
      </div>
      <Button size="sm" variant="ghost" disabled={!query} onClick={() => find("previous")}>上一项</Button>
      <Button size="sm" variant="ghost" disabled={!query} onClick={() => find("next")}>下一项</Button>
      <Button size="sm" variant="ghost" aria-label="区分大小写" aria-pressed={caseSensitive} onClick={() => setCaseSensitive(value => !value)}>区分大小写</Button>
      <Button size="sm" variant="ghost" aria-label="正则表达式" aria-pressed={regex} onClick={() => setRegex(value => !value)}>正则表达式</Button>
      <span className="terminal-search-feedback" role="status">{feedback}</span>
      <IconButton icon="close" size="sm" label="关闭搜索" onClick={onClose} />
    </div>
  );
}
