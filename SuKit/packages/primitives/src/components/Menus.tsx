import React from 'react';
import * as RadixContextMenu from '@radix-ui/react-context-menu';
import * as RadixDropdownMenu from '@radix-ui/react-dropdown-menu';
import { registerMenuTrigger } from '../internal/menu-focus.ts';
import { useOwnedOpen, useOwnedPortal } from '../internal/presentation-scope.tsx';
import { cx } from '../internal/utils.ts';
import { Tooltip } from './Overlay.tsx';

export type MenuItemEntry =
  | {
      type?: 'item';
      id: string;
      label: React.ReactNode;
      icon?: React.ReactNode;
      shortcut?: string;
      tone?: 'default' | 'danger';
      disabled?: boolean;
      onSelect: () => void;
    }
  | { type: 'separator'; id: string }
  | { type: 'label'; id: string; label: React.ReactNode };

export interface DropdownMenuProps {
  trigger: React.ReactElement;
  items: readonly MenuItemEntry[];
  align?: 'start' | 'center' | 'end';
  side?: 'top' | 'right' | 'bottom' | 'left';
  tooltip?: React.ReactNode;
  onOpenChange?: (open: boolean) => void;
  className?: string;
}

export function DropdownMenu({
  trigger,
  items,
  align = 'end',
  side = 'bottom',
  tooltip,
  onOpenChange,
  className,
}: DropdownMenuProps) {
  const [requestedOpen, setRequestedOpen] = React.useState(false);
  const handleOpenChange = React.useCallback(
    (next: boolean) => {
      setRequestedOpen(next);
      onOpenChange?.(next);
    },
    [onOpenChange],
  );
  const owned = useOwnedOpen(requestedOpen, handleOpenChange, true);
  const bindPortal = useOwnedPortal();
  const triggerRef = React.useRef<HTMLElement | null>(null);
  const contentRef = React.useRef<HTMLDivElement | null>(null);

  const triggerNode = (
    <RadixDropdownMenu.Trigger
      asChild
      ref={(node) => {
        triggerRef.current = node;
        registerMenuTrigger(contentRef.current, node);
      }}
    >
      {trigger}
    </RadixDropdownMenu.Trigger>
  );

  return (
    <RadixDropdownMenu.Root open={owned.open} onOpenChange={owned.changeOpen}>
      {tooltip ? <Tooltip content={tooltip}>{triggerNode}</Tooltip> : triggerNode}
      <RadixDropdownMenu.Portal>
        <RadixDropdownMenu.Content
          ref={(node) => {
            contentRef.current = node;
            bindPortal(node);
            registerMenuTrigger(node, triggerRef.current);
          }}
          data-sk-menu-content=""
          side={side}
          align={align}
          sideOffset={6}
          collisionPadding={10}
          className={cx('sk-menu-content', className)}
        >
          {items.map((entry) => {
            if (entry.type === 'separator') {
              return <RadixDropdownMenu.Separator key={entry.id} className="sk-menu-sep" />;
            }
            if (entry.type === 'label') {
              return (
                <RadixDropdownMenu.Label key={entry.id} className="sk-menu-label">
                  {entry.label}
                </RadixDropdownMenu.Label>
              );
            }
            return (
              <RadixDropdownMenu.Item
                key={entry.id}
                disabled={entry.disabled}
                data-tone={entry.tone ?? 'default'}
                className="sk-menu-item"
                onSelect={() => entry.onSelect()}
              >
                {entry.icon ? <span className="sk-menu-icon" aria-hidden="true">{entry.icon}</span> : null}
                <span className="sk-menu-text">{entry.label}</span>
                {entry.shortcut ? <span className="sk-menu-shortcut">{entry.shortcut}</span> : null}
              </RadixDropdownMenu.Item>
            );
          })}
        </RadixDropdownMenu.Content>
      </RadixDropdownMenu.Portal>
    </RadixDropdownMenu.Root>
  );
}

export interface ContextMenuProps {
  children: React.ReactNode;
  items: readonly MenuItemEntry[];
  className?: string;
}

export function ContextMenu({ children, items, className }: ContextMenuProps) {
  const bindPortal = useOwnedPortal();
  return (
    <RadixContextMenu.Root>
      <RadixContextMenu.Trigger asChild>{children}</RadixContextMenu.Trigger>
      <RadixContextMenu.Portal>
        <RadixContextMenu.Content
          ref={bindPortal}
          data-sk-menu-content=""
          collisionPadding={10}
          className={cx('sk-menu-content', className)}
        >
          {items.map((entry) => {
            if (entry.type === 'separator') {
              return <RadixContextMenu.Separator key={entry.id} className="sk-menu-sep" />;
            }
            if (entry.type === 'label') {
              return (
                <RadixContextMenu.Label key={entry.id} className="sk-menu-label">
                  {entry.label}
                </RadixContextMenu.Label>
              );
            }
            return (
              <RadixContextMenu.Item
                key={entry.id}
                disabled={entry.disabled}
                data-tone={entry.tone ?? 'default'}
                className="sk-menu-item"
                onSelect={() => entry.onSelect()}
              >
                {entry.icon ? <span className="sk-menu-icon" aria-hidden="true">{entry.icon}</span> : null}
                <span className="sk-menu-text">{entry.label}</span>
                {entry.shortcut ? <span className="sk-menu-shortcut">{entry.shortcut}</span> : null}
              </RadixContextMenu.Item>
            );
          })}
        </RadixContextMenu.Content>
      </RadixContextMenu.Portal>
    </RadixContextMenu.Root>
  );
}
