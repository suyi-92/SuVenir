import React from 'react';
import { CornerDownLeft, Search, X } from 'lucide-react';
import { Badge, IconButton, Inline, Kbd, Text } from '@sukit/primitives';
import { isImeComposing } from '../ime.ts';

export interface CommandPaletteAction {
  id: string;
  group: string;
  label: string;
  hint?: string;
  keywords?: string;
  shortcut?: string[];
  icon?: React.ReactNode;
  active?: boolean;
  disabled?: boolean;
  onSelect: () => void | Promise<void>;
}

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  actions: CommandPaletteAction[];
}

export function CommandPalette({ open, onClose, actions }: CommandPaletteProps) {
  const [query, setQuery] = React.useState('');
  const [activeIdx, setActiveIdx] = React.useState(0);
  const inputRef = React.useRef<HTMLInputElement | null>(null);
  const listRef = React.useRef<HTMLDivElement | null>(null);
  const composingRef = React.useRef(false);

  React.useEffect(() => {
    if (!open) return;
    setQuery('');
    setActiveIdx(0);
    const frame = requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  const filtered = React.useMemo(() => {
    const terms = query
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    if (terms.length === 0) {
      return actions;
    }
    return actions.filter((act) => {
      const haystack = `${act.label} ${act.group} ${act.hint ?? ''} ${act.keywords ?? ''}`.toLowerCase();
      return terms.every((t) => haystack.includes(t));
    });
  }, [actions, query]);

  const enabledIndices = React.useMemo(() => {
    const out: number[] = [];
    filtered.forEach((act, idx) => {
      if (!act.disabled) out.push(idx);
    });
    return out;
  }, [filtered]);

  React.useEffect(() => {
    if (enabledIndices.length === 0) {
      setActiveIdx(0);
      return;
    }
    setActiveIdx((cur) => (enabledIndices.includes(cur) ? cur : enabledIndices[0]!));
  }, [enabledIndices]);

  React.useEffect(() => {
    if (!open) return;
    const container = listRef.current;
    if (!container) return;
    const activeEl = container.querySelector<HTMLElement>('[data-active="true"]');
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [activeIdx, open]);

  if (!open) return null;

  const groupedEntries = (() => {
    const groups: Array<{ group: string; items: Array<{ action: CommandPaletteAction; flatIndex: number }> }> = [];
    const map = new Map<string, Array<{ action: CommandPaletteAction; flatIndex: number }>>();
    filtered.forEach((action, flatIndex) => {
      let arr = map.get(action.group);
      if (!arr) {
        arr = [];
        map.set(action.group, arr);
        groups.push({ group: action.group, items: arr });
      }
      arr.push({ action, flatIndex });
    });
    return groups;
  })();

  const triggerAction = (action: CommandPaletteAction) => {
    if (action.disabled) return;
    onClose();
    void action.onSelect();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    const legacyKeyCode = (e.nativeEvent as KeyboardEvent & { keyCode?: number }).keyCode;
    if (
      isImeComposing({
        isComposing: e.nativeEvent.isComposing,
        keyCode: legacyKeyCode,
        composingTracked: composingRef.current,
      })
    ) {
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (enabledIndices.length === 0) return;
      const pos = enabledIndices.indexOf(activeIdx);
      const nextPos = pos >= 0 ? (pos + 1) % enabledIndices.length : 0;
      setActiveIdx(enabledIndices[nextPos]!);
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (enabledIndices.length === 0) return;
      const pos = enabledIndices.indexOf(activeIdx);
      const prevPos =
        pos >= 0 ? (pos - 1 + enabledIndices.length) % enabledIndices.length : enabledIndices.length - 1;
      setActiveIdx(enabledIndices[prevPos]!);
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const chosen = filtered[activeIdx];
      if (chosen && !chosen.disabled) {
        triggerAction(chosen);
      }
    }
  };

  return (
    <div
      className="sudex-cmd-palette-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
      data-testid="sudex-command-palette-backdrop"
    >
      <div
        className="sudex-cmd-palette-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="全局命令面板"
        onKeyDown={handleKeyDown}
        data-testid="sudex-command-palette"
      >
        <div className="sudex-cmd-palette-search-row">
          <Search size={15} strokeWidth={1.85} className="sudex-cmd-palette-search-icon" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            className="sudex-cmd-palette-input"
            aria-label="搜索工作台命令"
            placeholder="输入命令、模型、思考档位或工作流（↑↓ 选择，Enter 执行）…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={() => {
              composingRef.current = false;
            }}
            data-testid="sudex-command-palette-input"
          />
          {query ? (
            <IconButton
              icon={<X size={13} strokeWidth={1.85} />}
              label="清空搜索词"
              variant="ghost"
              size="xs"
              onClick={() => {
                setQuery('');
                inputRef.current?.focus();
              }}
            />
          ) : (
            <Kbd>Esc</Kbd>
          )}
        </div>

        <div
          ref={listRef}
          className="sudex-cmd-palette-list sk-scroll"
          role="listbox"
          aria-label="可执行命令列表"
          data-testid="sudex-command-palette-list"
        >
          {groupedEntries.length === 0 ? (
            <div className="sudex-cmd-palette-empty" data-testid="sudex-command-palette-empty">
              <Text size="small" tone="muted">
                未找到匹配的命令或模型
              </Text>
            </div>
          ) : (
            groupedEntries.map((grp) => (
              <div key={grp.group} className="sudex-cmd-palette-group">
                <div className="sudex-cmd-palette-group-title">{grp.group}</div>
                <div className="sudex-cmd-palette-group-items">
                  {grp.items.map(({ action, flatIndex }) => {
                    const isActive = flatIndex === activeIdx && !action.disabled;
                    return (
                      <button
                        key={action.id}
                        type="button"
                        role="option"
                        aria-selected={isActive}
                        disabled={action.disabled}
                        className="sudex-cmd-palette-item"
                        data-active={isActive ? 'true' : undefined}
                        onMouseEnter={() => {
                          if (!action.disabled) {
                            setActiveIdx(flatIndex);
                          }
                        }}
                        onClick={() => triggerAction(action)}
                        data-testid={`sudex-command-palette-item-${action.id}`}
                      >
                        <span className="sudex-cmd-palette-item-icon" aria-hidden="true">
                          {action.icon}
                        </span>
                        <span className="sudex-cmd-palette-item-main">
                          <span className="sudex-cmd-palette-item-label">{action.label}</span>
                          {action.hint ? (
                            <span className="sudex-cmd-palette-item-hint">{action.hint}</span>
                          ) : null}
                        </span>
                        <Inline gap={1}>
                          {action.active ? <Badge tone="accent">当前</Badge> : null}
                          {action.shortcut && action.shortcut.length > 0
                            ? action.shortcut.map((k, ki) => <Kbd key={ki}>{k}</Kbd>)
                            : isActive
                              ? <CornerDownLeft size={12} strokeWidth={1.85} className="sudex-cmd-palette-enter-icon" aria-hidden="true" />
                              : null}
                        </Inline>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
