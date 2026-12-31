import {cloneElement, type KeyboardEvent, type MouseEvent, type MouseEventHandler, type KeyboardEventHandler, type ReactElement} from 'react';
import {ContextMenu, type MenuItemEntry} from '@sukit/primitives';
import {shouldAllowNativeEditingContextMenu} from '../runtime/contextMenuGuard';

function openKeyboardContextMenu(event: KeyboardEvent<HTMLElement>): boolean {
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
      clientX: Math.round(rect.left + Math.min(28, Math.max(10, rect.width * 0.2))),
      clientY: Math.round(rect.top + Math.min(24, Math.max(8, rect.height * 0.6))),
    }),
  );
  return true;
}

export interface DesktopContextMenuProps {
  label: string;
  items: readonly MenuItemEntry[];
  disabled?: boolean;
  className?: string;
  children: ReactElement<{
    onContextMenu?: MouseEventHandler<HTMLElement>;
    onKeyDown?: KeyboardEventHandler<HTMLElement>;
  }>;
}

export function DesktopContextMenu({
  label,
  items,
  disabled = false,
  className,
  children,
}: DesktopContextMenuProps) {
  if (disabled || items.length === 0) {
    return children;
  }

  const enhancedChild = cloneElement(children, {
    onContextMenu: (event: MouseEvent<HTMLElement>) => {
      children.props.onContextMenu?.(event);
      if (!disabled && !shouldAllowNativeEditingContextMenu(event.target)) {
        event.stopPropagation();
      }
    },
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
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
