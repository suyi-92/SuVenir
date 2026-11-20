import { useLayoutEffect, useState } from "react";
import { Button, Dialog, TextField } from "@mono-ui/core";

export interface TerminalCommand {
  id: string;
  label: string;
  keywords?: string;
  disabled?: boolean;
  reason?: string;
  onSelect(): void;
}

export function TerminalActionMenu({ groups, target, onClose, onCancel }: {
  groups: { label: string; items: TerminalCommand[]; initialLimit?: number }[];
  target?: string;
  onClose(): void;
  onCancel(): void;
}) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const term = query.trim().toLowerCase();
  const title = target ? "终端命令" : "工作台命令";
  const sections = groups.map(group => ({ ...group, items: group.items.filter(item =>
    `${group.label} ${item.label} ${item.keywords ?? ""}`.toLowerCase().includes(term))
    .slice(0, group.initialLimit === undefined ? undefined : term ? 80 : group.initialLimit) })).filter(group => group.items.length);
  const entries = sections.flatMap(group => group.items);
  const enabled = entries.filter(item => !item.disabled);
  const current = enabled[Math.min(index, enabled.length - 1)];
  useLayoutEffect(() => {
    if (!root) return;
    // The modal first focuses its panel. Move to the search after the portal mounts.
    const frame = requestAnimationFrame(() => root.querySelector("input")?.focus());
    return () => cancelAnimationFrame(frame);
  }, [root]);
  useLayoutEffect(() => {
    root?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [current?.id, root]);
  function execute(command?: TerminalCommand) {
    if (!command || command.disabled) return;
    onClose();
    command.onSelect();
  }
  return <Dialog title={title} description={target} open onOpenChange={open => { if (!open) onCancel(); }}>
    <div className="terminal-command-picker" ref={setRoot} onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        if (enabled.length) setIndex((enabled.indexOf(current) + enabled.length + (event.key === "ArrowDown" ? 1 : -1)) % enabled.length);
      } else if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
        event.preventDefault();
        execute(current);
      }
    }}>
      <TextField label={`搜索${title}`} hideLabel placeholder={`搜索${title}`} value={query} autoFocus
        role="combobox" aria-expanded aria-controls="terminal-command-results" aria-autocomplete="list"
        aria-activedescendant={current ? `terminal-command-${current.id}` : undefined}
        onChange={event => { setQuery(event.target.value); setIndex(0); }} />
      <div className="terminal-command-results ui-scroll-area" role="listbox" id="terminal-command-results" aria-label={title}>
        {sections.map(group => <div key={group.label} role="group" aria-label={group.label} className="terminal-command-section">
          <p aria-hidden="true">{group.label}</p>
          {group.items.map(item => <Button key={item.id} id={`terminal-command-${item.id}`} role="option"
            aria-label={item.label} aria-description={item.disabled ? item.reason ?? "当前终端不可用" : undefined}
            aria-selected={current?.id === item.id} disabled={item.disabled} tabIndex={-1}
            variant="ghost" size="sm" fullWidth onClick={() => execute(item)}>
            {item.label}{item.disabled && item.reason && <small>{item.reason}</small>}
          </Button>)}
        </div>)}
      </div>
      {!entries.length && <p role="status">没有匹配的命令</p>}
    </div>
  </Dialog>;
}
