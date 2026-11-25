import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button, IconButton, TextField } from "@sukit/primitives";
import type { SessionRuntime } from "./session-runtime";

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
