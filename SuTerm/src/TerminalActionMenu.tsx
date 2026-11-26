import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Button, IconButton, TextField } from "@sukit/primitives";

export interface TerminalCommand {
  id: string;
  label: string;
  shortcut?: string;
  keywords?: string;
  disabled?: boolean;
  reason?: string;
  onSelect(): void;
}

export function TerminalActionMenu({ groups, target, onDismiss, onSelect }: {
  groups: { label: string; items: TerminalCommand[]; initialLimit?: number }[];
  target?: string;
  onDismiss(): void;
  onSelect(action: () => void): void;
}) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const dismiss = useRef<HTMLButtonElement>(null);
  const composing = useRef(false);
  const heldKeys = useRef(new Map<string, EventTarget>());
  const afterKeyRelease = useRef<"dismiss" | { commandId: string } | null>(null);
  const backdropPressed = useRef(false);
  const term = query.trim().toLowerCase();
  const title = target ? "终端命令" : "工作台命令";
  const sections = groups.map(group => ({ ...group, items: group.items.filter(item =>
    `${group.label} ${item.label} ${item.keywords ?? ""}`.toLowerCase().includes(term))
    .slice(0, group.initialLimit === undefined ? undefined : term ? 80 : group.initialLimit) })).filter(group => group.items.length);
  const entries = sections.flatMap(group => group.items);
  const enabled = entries.filter(item => !item.disabled);
  const current = enabled[Math.min(index, enabled.length - 1)];
  useLayoutEffect(() => {
    const panel = dialog.current;
    if (!panel) return;
    panel.showModal();
    panel.querySelector("input")?.focus({ preventScroll: true });
    function resetKeys() {
      heldKeys.current.clear();
      afterKeyRelease.current = null;
    }
    window.addEventListener("blur", resetKeys);
    return () => { window.removeEventListener("blur", resetKeys); panel.close(); };
  }, []);
  useLayoutEffect(() => {
    dialog.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [current?.id]);
  function execute(command?: TerminalCommand) {
    if (!command || command.disabled) return;
    if (!heldKeys.current.size) onSelect(command.onSelect);
    else afterKeyRelease.current ??= { commandId: command.id };
  }
  function close() {
    if (!heldKeys.current.size) onDismiss();
    else afterKeyRelease.current = "dismiss";
  }
  function isComposing(event: KeyboardEvent) {
    return composing.current || event.nativeEvent.isComposing || event.keyCode === 229;
  }
  function onKeyDown(event: KeyboardEvent<HTMLDialogElement>) {
    if (isComposing(event)) return;
    if (event.key === "Tab" && !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      (event.target instanceof HTMLInputElement ? dismiss.current : dialog.current?.querySelector("input"))?.focus();
    } else if (event.target instanceof HTMLInputElement && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      if (enabled.length) setIndex((enabled.indexOf(current) + enabled.length + step) % enabled.length);
    } else if (event.key === "Escape" || event.key === "Enter") {
      event.preventDefault();
      // The selected command can return to xterm or open another editor. Wait for
      // release so a held Enter cannot type into the destination.
      if (!event.repeat) heldKeys.current.set(event.key, event.target);
    }
  }
  function onKeyUp(event: KeyboardEvent<HTMLDialogElement>) {
    const pressed = heldKeys.current.get(event.key);
    if (!pressed) return;
    heldKeys.current.delete(event.key);
    event.preventDefault();
    if (isComposing(event)) { afterKeyRelease.current = null; return; }
    if (event.key === "Escape") {
      afterKeyRelease.current = null;
      close();
    } else if (!heldKeys.current.size) {
      const action = afterKeyRelease.current;
      afterKeyRelease.current = null;
      if (action === "dismiss") close();
      else if (action) execute(entries.find(item => item.id === action.commandId));
      else if (event.target === pressed) {
        if (event.target === dismiss.current) close();
        else if (event.target instanceof HTMLInputElement) execute(current);
      }
    }
  }
  return <dialog ref={dialog} className="terminal-command-dialog" id="workbench-command-dialog"
    role="dialog" aria-modal="true" aria-label={title} aria-describedby={target ? "terminal-command-target" : undefined}
    onKeyDown={onKeyDown} onKeyUp={onKeyUp}
    onCancel={event => { event.preventDefault(); if (!composing.current && !heldKeys.current.has("Escape")) close(); }}
    onPointerDown={event => { backdropPressed.current = event.button === 0 && event.target === event.currentTarget; }}
    onClick={event => { if (backdropPressed.current && event.target === event.currentTarget) close(); }}>
    <div className="terminal-command-picker">
      <div className="terminal-command-search">
        <TextField label={`搜索${title}`} hideLabel placeholder={`搜索${title}`} value={query} icon="search"
          role="combobox" aria-expanded aria-controls="terminal-command-results" aria-autocomplete="list"
          aria-activedescendant={current ? `terminal-command-${current.id}` : undefined}
          onChange={event => { setQuery(event.target.value); setIndex(0); }}
          onCompositionStart={() => { composing.current = true; afterKeyRelease.current = null; }}
          onCompositionEnd={() => { composing.current = false; }}
          onBlur={() => { composing.current = false; }} />
        <IconButton ref={dismiss} size="md" variant="ghost" icon="close" label="关闭命令搜索" onClick={close} />
      </div>
      {target && <p className="terminal-command-target" id="terminal-command-target">{target}</p>}
      <div className="terminal-command-results sk-scroll" role="listbox" id="terminal-command-results" aria-label={title}>
        {sections.map(group => <div key={group.label} role="group" aria-label={group.label} className="terminal-command-section">
          <p aria-hidden="true">{group.label}</p>
          {group.items.map(item => <Button key={item.id} id={`terminal-command-${item.id}`} role="option"
            aria-label={item.label} aria-description={item.disabled ? item.reason ?? "当前终端不可用" : undefined}
            aria-selected={current?.id === item.id} disabled={item.disabled} tabIndex={-1}
            variant="ghost" size="sm" fullWidth onMouseDown={event => event.preventDefault()} onClick={() => execute(item)}>
            <span className="terminal-command-item-row">
              <span className="terminal-command-item-label">{item.label}</span>
              {item.disabled && item.reason
                ? <small>{item.reason}</small>
                : item.shortcut ? <kbd className="terminal-command-kbd" aria-hidden="true">{item.shortcut}</kbd> : null}
            </span>
          </Button>)}
        </div>)}
      </div>
      {!entries.length && <p className="terminal-command-empty" role="status">没有匹配的命令</p>}
      <div className="terminal-command-footer" aria-hidden="true">
        <span>↑↓ 选择</span>
        <span>Enter 执行</span>
        <span>Esc 关闭</span>
      </div>
    </div>
  </dialog>;
}
