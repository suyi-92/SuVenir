import React from 'react';
import * as RadixContextMenu from '@radix-ui/react-context-menu';
import * as RadixDropdownMenu from '@radix-ui/react-dropdown-menu';
import { renderIcon, type IconInput, type IconName } from '../internal/icons.tsx';
import { isPointerInteraction, retainInputModality, shouldClearPointerFocus } from '../internal/input-modality.ts';
import {
  captureReturnFocus,
  focusEnteredAnotherDialog,
  isUsableFocusTarget,
  registerMenuTrigger,
  restoreReturnFocus,
} from '../internal/menu-focus.ts';
import { useOwnedOpen, useOwnedPortal } from '../internal/presentation-scope.tsx';
import { useScrollArea } from '../internal/scroll-area.ts';
import { cx, isImeComposingEvent } from '../internal/utils.ts';
import type { ActionKind, ButtonProps } from './Button.tsx';
import { Tooltip } from './Overlay.tsx';

const ACTION_MENU_DEFAULTS: Record<ActionKind, { label: string; icon?: IconName; danger?: boolean }> = {
  create: { label: '新建项目', icon: 'plus' },
  save: { label: '保存更改', icon: 'check' },
  delete: { label: '删除', icon: 'trash', danger: true },
  cancel: { label: '取消' },
  confirm: { label: '确认' },
  refresh: { label: '刷新', icon: 'refresh' },
  copy: { label: '复制', icon: 'copy' },
};

export type MenuItemEntry =
  | {
      type?: 'item';
      id: string;
      action?: ActionKind;
      label?: React.ReactNode;
      icon?: IconInput;
      shortcut?: string;
      tone?: 'default' | 'danger';
      danger?: boolean;
      disabled?: boolean;
      onSelect: () => void;
    }
  | { type: 'separator'; id: string }
  | { type: 'label'; id: string; label: React.ReactNode };

export type MenuItem = MenuItemEntry;
export type DropdownMenuItem = MenuItemEntry;
export type ContextMenuItem = MenuItemEntry;

function resolveEntry(entry: Extract<MenuItemEntry, { type?: 'item' }>) {
  const spec = entry.action ? ACTION_MENU_DEFAULTS[entry.action] : undefined;
  return {
    label: entry.label ?? spec?.label ?? '',
    icon: entry.icon ?? spec?.icon,
    tone: entry.tone ?? (entry.danger || spec?.danger ? 'danger' : 'default'),
  };
}

export interface DropdownMenuProps {
  trigger: React.ReactElement;
  items: readonly MenuItemEntry[];
  align?: 'start' | 'center' | 'end';
  side?: 'top' | 'right' | 'bottom' | 'left';
  tooltip?: React.ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
}

export function DropdownMenu({
  trigger,
  items,
  align = 'end',
  side = 'bottom',
  tooltip,
  open: controlledOpen,
  onOpenChange,
  className,
}: DropdownMenuProps) {
  const [internalOpen, setInternalOpen] = React.useState(false);
  const triggerRef = React.useRef<HTMLButtonElement | null>(null);
  const contentRef = React.useRef<HTMLDivElement | null>(null);
  const scrollRef = useScrollArea<HTMLDivElement>();
  const bindPortal = useOwnedPortal();
  const returningFocusRef = React.useRef(false);
  const [pointerFocus, setPointerFocus] = React.useState(false);
  const pointerInteractedRef = React.useRef(false);
  const openedByPointerRef = React.useRef(false);
  const escapedRef = React.useRef(false);
  const pointerDismissRef = React.useRef(false);
  const dismissedOutsideRef = React.useRef(false);
  const closeTimerRef = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const latestOnOpenChange = React.useRef(onOpenChange);
  latestOnOpenChange.current = onOpenChange;

  const requestOpen = (next: boolean) => {
    const defer = !next && pointerDismissRef.current && triggerRef.current?.closest('[data-sk-popover-content]');
    pointerDismissRef.current = false;
    if (closeTimerRef.current !== undefined) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = undefined;
    }
    if (defer) {
      closeTimerRef.current = setTimeout(() => {
        closeTimerRef.current = undefined;
        setInternalOpen(false);
        latestOnOpenChange.current?.(false);
      }, 0);
    } else {
      setInternalOpen(next);
      onOpenChange?.(next);
    }
  };

  const owned = useOwnedOpen(controlledOpen ?? internalOpen, requestOpen, true);
  const returnFocusRef = React.useRef<ReturnType<typeof captureReturnFocus>>({ target: null, scope: null });

  React.useLayoutEffect(() => {
    if (owned.open) {
      dismissedOutsideRef.current = false;
      escapedRef.current = false;
      returnFocusRef.current = captureReturnFocus(triggerRef.current);
    }
  }, [owned.open]);

  React.useLayoutEffect(() => {
    if (closeTimerRef.current !== undefined) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = undefined;
    }
    return () => {
      if (closeTimerRef.current !== undefined) clearTimeout(closeTimerRef.current);
    };
  }, [controlledOpen]);

  const bindContent = React.useCallback(
    (node: HTMLDivElement | null) => {
      contentRef.current = node;
      scrollRef(node);
      bindPortal(node);
      registerMenuTrigger(node, triggerRef.current);
    },
    [scrollRef, bindPortal],
  );

  const triggerProps = (trigger.props ?? {}) as ButtonProps;
  const triggerNode = (
    <RadixDropdownMenu.Trigger
      ref={triggerRef}
      asChild
      data-pointer-focus={pointerFocus ? '' : undefined}
      disabled={Boolean(triggerProps.disabled || triggerProps.loading)}
      onPointerDown={() => {
        pointerInteractedRef.current = true;
        openedByPointerRef.current = true;
        setPointerFocus(true);
      }}
      onKeyDown={(e) => {
        if (shouldClearPointerFocus(e.nativeEvent)) {
          pointerInteractedRef.current = false;
          openedByPointerRef.current = false;
          setPointerFocus(false);
        }
      }}
      onBlur={(e) => {
        if (e.currentTarget.ownerDocument.activeElement !== e.currentTarget) setPointerFocus(false);
      }}
      onFocus={(e) => {
        if (returningFocusRef.current) {
          returningFocusRef.current = false;
          e.preventDefault();
        }
      }}
    >
      {trigger}
    </RadixDropdownMenu.Trigger>
  );

  return (
    <RadixDropdownMenu.Root modal={false} open={owned.open} onOpenChange={owned.changeOpen}>
      {tooltip ? (
        <Tooltip content={tooltip} disabled={owned.open}>
          {triggerNode}
        </Tooltip>
      ) : (
        triggerNode
      )}
      {owned.active ? (
        <RadixDropdownMenu.Portal>
          <RadixDropdownMenu.Content
            ref={bindContent}
            data-sk-menu-content=""
            data-sk-primitive="dropdown-menu"
            data-ui-primitive="dropdown-menu"
            side={side}
            align={align}
            sideOffset={6}
            collisionPadding={12}
            loop
            className={cx('sk-menu-content sk-scroll', className)}
            onPointerDownCapture={() => {
              pointerInteractedRef.current = true;
              setPointerFocus(true);
            }}
            onKeyDownCapture={(e) => {
              if (e.key !== 'Escape' && shouldClearPointerFocus(e.nativeEvent)) {
                pointerInteractedRef.current = false;
                openedByPointerRef.current = false;
                setPointerFocus(false);
              }
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Escape' || event.defaultPrevented || isImeComposingEvent(event.nativeEvent)) return;
              event.preventDefault();
              event.stopPropagation();
              escapedRef.current = true;
              owned.changeOpen(false);
            }}
            onEscapeKeyDown={() => {
              escapedRef.current = true;
            }}
            onPointerDownOutside={() => {
              pointerInteractedRef.current = true;
              dismissedOutsideRef.current = true;
              setPointerFocus(true);
              pointerDismissRef.current = true;
              queueMicrotask(() => {
                pointerDismissRef.current = false;
              });
            }}
            onCloseAutoFocus={(event) => {
              const dismissedOutside = dismissedOutsideRef.current;
              const escapedAfterPointer = escapedRef.current && openedByPointerRef.current;
              dismissedOutsideRef.current = false;
              escapedRef.current = false;
              if (!owned.isActive()) {
                event.preventDefault();
                return;
              }
              if (dismissedOutside || escapedAfterPointer) {
                event.preventDefault();
                if (!event.currentTarget || !(event.currentTarget as HTMLElement).ownerDocument.querySelector('[data-sk-menu-content][data-state="open"], [data-sk-popover-content][data-state="open"], .sk-select-content[data-state="open"]')) {
                  triggerRef.current?.blur();
                }
                return;
              }
              const doc = event.target instanceof HTMLElement ? event.target.ownerDocument : document;
              if (doc.querySelector('[data-sk-menu-content][data-state="open"], [data-sk-popover-content][data-state="open"], .sk-select-content[data-state="open"]')) {
                event.preventDefault();
                return;
              }
              if (pointerInteractedRef.current) {
                setPointerFocus(true);
              }
              const saved = returnFocusRef.current;
              if (saved.scope && (!saved.scope.isConnected || saved.scope.dataset.state !== 'open')) {
                event.preventDefault();
                return;
              }
              returningFocusRef.current = true;
              if (focusEnteredAnotherDialog(triggerRef.current ?? saved.scope ?? saved.target, doc)) {
                event.preventDefault();
              } else {
                if (!isUsableFocusTarget(triggerRef.current)) {
                  event.preventDefault();
                  restoreReturnFocus(saved, doc);
                }
                queueMicrotask(() => {
                  returningFocusRef.current = false;
                });
              }
            }}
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
              const resolved = resolveEntry(entry);
              return (
                <RadixDropdownMenu.Item
                  key={entry.id}
                  disabled={entry.disabled}
                  data-tone={resolved.tone}
                  data-danger={resolved.tone === 'danger' ? 'true' : undefined}
                  data-sk-action={entry.action}
                  className="sk-menu-item"
                  onSelect={() => {
                    if (!owned.open) return;
                    owned.changeOpen(false);
                    entry.onSelect();
                  }}
                >
                  {resolved.icon ? <span className="sk-menu-icon" aria-hidden="true">{renderIcon(resolved.icon, 15)}</span> : null}
                  <span className="sk-menu-text">{resolved.label}</span>
                  {entry.shortcut ? <span className="sk-menu-shortcut">{entry.shortcut}</span> : null}
                </RadixDropdownMenu.Item>
              );
            })}
          </RadixDropdownMenu.Content>
        </RadixDropdownMenu.Portal>
      ) : null}
    </RadixDropdownMenu.Root>
  );
}

const NATIVE_EDITING_SELECTOR = 'input,textarea,select,[contenteditable]:not([contenteditable="false"])';

export interface ContextMenuProps {
  trigger?: React.ReactElement;
  children?: React.ReactNode;
  label?: string;
  items: readonly MenuItemEntry[];
  disabled?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
}

export function ContextMenu({ trigger, children, label, items, disabled = false, onOpenChange, className }: ContextMenuProps) {
  React.useLayoutEffect(() => (typeof document !== 'undefined' ? retainInputModality(document) : undefined), []);
  const [requestedOpen, setRequestedOpen] = React.useState(false);
  const owned = useOwnedOpen(
    requestedOpen,
    (next) => {
      setRequestedOpen(next);
      onOpenChange?.(next);
    },
    true,
  );
  const triggerRef = React.useRef<HTMLElement | null>(null);
  const dismissedOutsideRef = React.useRef(false);
  const openedByPointerRef = React.useRef(false);
  const scrollRef = useScrollArea<HTMLDivElement>();
  const bindPortal = useOwnedPortal();
  const returnFocusRef = React.useRef<ReturnType<typeof captureReturnFocus>>({ target: null, scope: null });

  React.useLayoutEffect(() => {
    if (owned.open) {
      dismissedOutsideRef.current = false;
    }
  }, [owned.open]);

  const bindContent = React.useCallback(
    (node: HTMLDivElement | null) => {
      scrollRef(node);
      bindPortal(node);
      registerMenuTrigger(node, triggerRef.current);
    },
    [scrollRef, bindPortal],
  );

  const targetNode = trigger ?? children;
  const targetProps = (React.isValidElement(targetNode) ? targetNode.props : {}) as {
    tabIndex?: number;
    disabled?: boolean;
    loading?: boolean;
  };
  const isDisabled = disabled || Boolean(targetProps.disabled || targetProps.loading);

  return (
    <RadixContextMenu.Root modal={false} open={owned.open} onOpenChange={owned.changeOpen}>
      <RadixContextMenu.Trigger
        asChild
        ref={triggerRef}
        tabIndex={trigger ? (targetProps.tabIndex ?? 0) : targetProps.tabIndex}
        aria-haspopup={trigger ? 'menu' : undefined}
        aria-disabled={isDisabled || undefined}
        disabled={isDisabled}
        onContextMenuCapture={(event) => {
          if (event.target instanceof Element && event.target.closest(NATIVE_EDITING_SELECTOR)) {
            event.stopPropagation();
          }
        }}
        onContextMenu={(event) => {
          openedByPointerRef.current = event.button === 2 || isPointerInteraction(event.currentTarget.ownerDocument);
          returnFocusRef.current = captureReturnFocus(event.currentTarget);
        }}
      >
        {targetNode}
      </RadixContextMenu.Trigger>
      {owned.active ? (
        <RadixContextMenu.Portal>
          <RadixContextMenu.Content
            ref={bindContent}
            aria-label={label}
            onKeyDown={(event) => {
              if (event.key !== 'Escape' || event.defaultPrevented || isImeComposingEvent(event.nativeEvent)) return;
              event.preventDefault();
              event.stopPropagation();
              owned.changeOpen(false);
            }}
            data-sk-menu-content=""
            data-sk-primitive="context-menu"
            collisionPadding={12}
            loop
            className={cx('sk-menu-content sk-scroll', className)}
            onPointerDownOutside={() => {
              dismissedOutsideRef.current = true;
            }}
            onCloseAutoFocus={(event) => {
              const dismissedOutside = dismissedOutsideRef.current;
              const wasPointer = openedByPointerRef.current;
              dismissedOutsideRef.current = false;
              openedByPointerRef.current = false;
              event.preventDefault();
              if (!owned.isActive() || dismissedOutside) return;
              const doc = triggerRef.current?.ownerDocument ?? document;
              if (doc.querySelector('[data-sk-menu-content][data-state="open"], [data-sk-popover-content][data-state="open"], .sk-select-content[data-state="open"]')) {
                return;
              }
              if (focusEnteredAnotherDialog(triggerRef.current, doc)) return;
              const scope = returnFocusRef.current.scope;
              if (scope && (!scope.isConnected || scope.dataset.state !== 'open')) return;
              if (wasPointer && returnFocusRef.current.target) {
                returnFocusRef.current.target.setAttribute('data-pointer-focus', '');
              }
              restoreReturnFocus(returnFocusRef.current, doc);
            }}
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
              const resolved = resolveEntry(entry);
              return (
                <RadixContextMenu.Item
                  key={entry.id}
                  disabled={entry.disabled}
                  data-tone={resolved.tone}
                  data-danger={resolved.tone === 'danger' ? 'true' : undefined}
                  data-sk-action={entry.action}
                  className="sk-menu-item"
                  onSelect={() => {
                    if (!owned.open) return;
                    owned.changeOpen(false);
                    entry.onSelect();
                  }}
                >
                  {resolved.icon ? <span className="sk-menu-icon" aria-hidden="true">{renderIcon(resolved.icon, 15)}</span> : null}
                  <span className="sk-menu-text">{resolved.label}</span>
                  {entry.shortcut ? <span className="sk-menu-shortcut">{entry.shortcut}</span> : null}
                </RadixContextMenu.Item>
              );
            })}
          </RadixContextMenu.Content>
        </RadixContextMenu.Portal>
      ) : null}
    </RadixContextMenu.Root>
  );
}
