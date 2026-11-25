import React from 'react';
import { Search } from 'lucide-react';
import { Dialog, Kbd, cx, isImeComposingEvent } from '@sukit/primitives';

export interface CommandPaletteItem {
  id: string;
  label: string;
  group?: string;
  description?: string;
  icon?: React.ReactNode;
  shortcut?: string;
  keywords?: string[];
  onSelect: () => void;
}

export interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: readonly CommandPaletteItem[];
  placeholder?: string;
  emptyText?: string;
}

export function CommandPalette({
  open,
  onOpenChange,
  items,
  placeholder = '输入命令或搜索工作区…',
  emptyText = '没有找到匹配的命令',
}: CommandPaletteProps) {
  const [query, setQuery] = React.useState('');
  const [activeIndex, setActiveIndex] = React.useState(0);
  const inputRef = React.useRef<HTMLInputElement | null>(null);

  React.useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIndex(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  const filtered = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter((item) => {
      const hay = [item.label, item.group, item.description, ...(item.keywords ?? [])]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [items, query]);

  React.useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  const runItem = (item?: CommandPaletteItem) => {
    if (!item) return;
    onOpenChange(false);
    item.onSelect();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange} frameless draggable={false} size="md" className="sk-cmdk-dialog">
      <div className="sk-cmdk">
        <div className="sk-cmdk-input-row">
          <Search size={15} strokeWidth={1.7} className="sk-cmdk-search-icon" aria-hidden="true" />
          <input
            ref={inputRef}
            className="sk-cmdk-input"
            value={query}
            placeholder={placeholder}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (isImeComposingEvent(e)) return;
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActiveIndex((i) => (filtered.length ? (i + 1) % filtered.length : 0));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActiveIndex((i) => (filtered.length ? (i - 1 + filtered.length) % filtered.length : 0));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                runItem(filtered[activeIndex]);
              }
            }}
          />
          <Kbd>ESC</Kbd>
        </div>
        <div className="sk-cmdk-list sk-scroll" role="listbox">
          {filtered.length === 0 ? (
            <div className="sk-cmdk-empty">{emptyText}</div>
          ) : (
            filtered.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={idx === activeIndex}
                data-active={idx === activeIndex ? 'true' : undefined}
                className={cx('sk-cmdk-item')}
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => runItem(item)}
              >
                {item.icon ? <span className="sk-cmdk-item-icon" aria-hidden="true">{item.icon}</span> : null}
                <span className="sk-cmdk-item-copy">
                  <span className="sk-cmdk-item-label">{item.label}</span>
                  {item.description ? <span className="sk-cmdk-item-desc">{item.description}</span> : null}
                </span>
                {item.group ? <span className="sk-cmdk-item-group">{item.group}</span> : null}
                {item.shortcut ? <Kbd>{item.shortcut}</Kbd> : null}
              </button>
            ))
          )}
        </div>
      </div>
    </Dialog>
  );
}
