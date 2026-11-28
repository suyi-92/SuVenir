import React from 'react';
import { ContextMenu, type MenuItemEntry } from '@sukit/primitives';
import { shouldAllowNativeEditingContextMenu } from '../lib/contextMenuGuard.ts';

function openKeyboardContextMenu(event: React.KeyboardEvent<HTMLElement>): boolean {
  if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return false;
  if (shouldAllowNativeEditingContextMenu(event.target)) return false;
  event.preventDefault();
  event.stopPropagation();
  const el = event.currentTarget;
  const rect = el.getBoundingClientRect();
  el.dispatchEvent(
    new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      button: 2,
      clientX: Math.round(rect.left + Math.min(24, Math.max(8, rect.width * 0.2))),
      clientY: Math.round(rect.bottom - 2),
    }),
  );
  return true;
}

export interface MemoContextMenuProps {
  label: string;
  items: readonly MenuItemEntry[];
  disabled?: boolean;
  className?: string;
  children: React.ReactElement<{
    onContextMenu?: React.MouseEventHandler<HTMLElement>;
    onKeyDown?: React.KeyboardEventHandler<HTMLElement>;
  }>;
}

/**
 * Desktop-grade context menu wrapper around `@sukit/primitives` `ContextMenu`:
 * 1. Stops `contextmenu` propagation on non-editable targets so nested entity menus
 *    (e.g. an item row inside a canvas or a calendar entry inside a day cell) never
 *    open parent menus simultaneously, while letting Radix open the innermost menu.
 * 2. Supports keyboard `ContextMenu` / `Shift+F10` invocation.
 */
export function MemoContextMenu({
  label,
  items,
  disabled = false,
  className,
  children,
}: MemoContextMenuProps) {
  if (disabled || items.length === 0) {
    return children;
  }

  const enhancedChild = React.cloneElement(children, {
    onContextMenu: (event: React.MouseEvent<HTMLElement>) => {
      children.props.onContextMenu?.(event);
      if (!disabled && !shouldAllowNativeEditingContextMenu(event.target)) {
        event.stopPropagation();
      }
    },
    onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => {
      if (!disabled && openKeyboardContextMenu(event)) return;
      children.props.onKeyDown?.(event);
    },
  });

  return (
    <ContextMenu label={label} items={items} disabled={disabled} className={className}>
      {enhancedChild}
    </ContextMenu>
  );
}
