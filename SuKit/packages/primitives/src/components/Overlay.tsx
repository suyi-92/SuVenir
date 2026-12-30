import React from 'react';
import * as RadixAlertDialog from '@radix-ui/react-alert-dialog';
import * as RadixDialog from '@radix-ui/react-dialog';
import * as RadixPopover from '@radix-ui/react-popover';
import * as RadixToast from '@radix-ui/react-toast';
import * as RadixTooltip from '@radix-ui/react-tooltip';
import { X } from 'lucide-react';
import {
  useDialogActivation,
  type DialogActivationOptions,
  type DialogHandle,
} from '../internal/dialog-activation.ts';
import { useDialogDrag } from '../internal/dialog-drag.ts';
import { cancelPendingEscape } from '../internal/escape-cancellation.ts';
import { useExitPresentation } from '../internal/exit-presentation.ts';
import { isPointerInteraction, retainInputModality } from '../internal/input-modality.ts';
import { registerPopoverTrigger } from '../internal/menu-focus.ts';
import { enterDialogTabOrder, useModalFocus } from '../internal/modal-focus.ts';
import { ModalScopeContext } from '../internal/modal-scope.ts';
import {
  ownsPresentationFocus,
  PresentationScopeContext,
  useOwnedOpen,
  useOwnedPortal,
  usePresentationScope,
} from '../internal/presentation-scope.tsx';
import { useScrollArea } from '../internal/scroll-area.ts';
import { cx, isImeComposingEvent } from '../internal/utils.ts';
import { Button, IconButton } from './Button.tsx';
import type { Tone } from './Feedback.tsx';

export type { DialogActivationOptions, DialogHandle };

const TRANSIENT_OPEN_SELECTOR =
  '.sk-select-content[data-state="open"],[data-sk-menu-content][data-state="open"],[data-sk-popover-content][data-state="open"],.sk-combobox-list[data-state="open"]';

export interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title?: React.ReactNode;
  description?: React.ReactNode;
  footer?: React.ReactNode;
  placement?: 'center' | 'side';
  size?: 'sm' | 'md' | 'lg' | 'xl' | 'default' | 'wide';
  draggable?: boolean;
  frameless?: boolean;
  modal?: boolean;
  dismissOnOutsidePointer?: boolean;
  activationKey?: string | number;
  className?: string;
  ref?: React.Ref<DialogHandle>;
  children: React.ReactNode;
}

export function Dialog({
  open: requestedOpen,
  onOpenChange,
  title,
  description,
  footer,
  placement = 'center',
  size = 'md',
  draggable = true,
  frameless = false,
  modal: requestedModal = true,
  dismissOnOutsidePointer = true,
  activationKey,
  className,
  ref: handle,
  children,
}: DialogProps) {
  const parentModal = React.useContext(ModalScopeContext);
  const modal = requestedModal || parentModal !== null;
  const contentRef = React.useRef<HTMLDivElement | null>(null);
  const owned = useOwnedOpen(requestedOpen, onOpenChange, false);
  const { scope, bindOwner } = usePresentationScope(owned.open);
  const bindPortal = useOwnedPortal();
  const { shown, release, blockClosed } = useExitPresentation(owned.open, {
    title,
    description,
    footer,
    placement,
    size,
    draggable,
    frameless,
    modal,
    children,
  });
  const focus = useModalFocus(owned.open, contentRef, owned.active);
  const drag = useDialogDrag(owned.open, shown.draggable && !shown.frameless && shown.placement === 'center');
  const bindDrag = drag.bind;
  const bodyScroll = useScrollArea<HTMLDivElement>();
  const composingRef = React.useRef<EventTarget | null>(null);
  const isComposing = React.useCallback(
    (event: KeyboardEvent) => event.isComposing || event.keyCode === 229 || composingRef.current === event.target,
    [],
  );
  React.useLayoutEffect(() => {
    composingRef.current = null;
  }, [owned.open]);

  const activation = useDialogActivation(
    owned.open,
    modal,
    contentRef,
    handle,
    () => owned.changeOpen(false),
    focus.activate,
    isComposing,
    activationKey,
  );
  const bindActivation = activation.bind;
  const popoverBackdropRef = React.useRef<Event | null>(null);

  const bindContent = React.useCallback(
    (node: HTMLDivElement | null) => {
      contentRef.current = node;
      bindDrag(node);
      bindOwner(node);
      bindPortal(node);
      bindActivation();
      if (!node) release();
    },
    [bindDrag, bindOwner, bindPortal, bindActivation, release],
  );

  const normalizedSize = shown.size === 'default' ? 'md' : shown.size === 'wide' ? 'lg' : shown.size;

  return (
    <RadixDialog.Root open={owned.open} onOpenChange={owned.changeOpen} modal={shown.modal}>
      <ModalScopeContext.Provider value={shown.modal ? contentRef : parentModal}>
        <PresentationScopeContext.Provider value={scope}>
          {owned.active ? (
            <RadixDialog.Portal>
              {shown.modal ? (
                <RadixDialog.Overlay
                  className="sk-dialog-overlay"
                  data-placement={shown.placement}
                  onPointerDown={(event) => {
                    if (!owned.open) return;
                    const doc = event.currentTarget.ownerDocument;
                    if (doc.querySelector(TRANSIENT_OPEN_SELECTOR)) {
                      popoverBackdropRef.current = event.nativeEvent;
                    }
                    const panelRect = contentRef.current?.getBoundingClientRect();
                    const insidePanel = Boolean(
                      panelRect &&
                        panelRect.width > 0 &&
                        event.clientX >= panelRect.left &&
                        event.clientX <= panelRect.right &&
                        event.clientY >= panelRect.top &&
                        event.clientY <= panelRect.bottom,
                    );
                    if (!dismissOnOutsidePointer || insidePanel) event.preventDefault();
                    if (
                      dismissOnOutsidePointer &&
                      !insidePanel &&
                      event.target === event.currentTarget &&
                      event.button === 0 &&
                      !event.ctrlKey &&
                      !doc.querySelector(TRANSIENT_OPEN_SELECTOR)
                    ) {
                      owned.changeOpen(false);
                    }
                  }}
                />
              ) : null}
              <RadixDialog.Content
                ref={bindContent}
                aria-modal={shown.modal ? 'true' : undefined}
                tabIndex={-1}
                inert={focus.inert}
                data-placement={shown.placement}
                data-size={normalizedSize}
                data-frameless={shown.frameless ? 'true' : undefined}
                data-draggable={shown.draggable && !shown.frameless && shown.placement === 'center' ? 'true' : undefined}
                className={cx('sk-dialog-content', className)}
                onOpenAutoFocus={focus.onOpenAutoFocus}
                onCloseAutoFocus={focus.onCloseAutoFocus}
                onKeyDown={(e) => enterDialogTabOrder(e, shown.modal)}
                onClickCapture={blockClosed}
                onSubmitCapture={blockClosed}
                onPointerDownCapture={activation.onPointerDownCapture}
                onFocusCapture={activation.onFocusCapture}
                onCompositionStartCapture={(e) => {
                  composingRef.current = e.target;
                }}
                onCompositionEndCapture={(e) => {
                  if (composingRef.current === e.target) composingRef.current = null;
                }}
                onBlurCapture={(e) => {
                  if (composingRef.current === e.target) composingRef.current = null;
                }}
                onEscapeKeyDown={(e) => {
                  if (!owned.open || isComposing(e)) {
                    e.preventDefault();
                    return;
                  }
                  cancelPendingEscape(e);
                  if (e.defaultPrevented) return;
                  if (!shown.modal) {
                    activation.onEscapeKeyDown(e);
                    return;
                  }
                  const panel = contentRef.current;
                  if (!shown.modal && panel && !ownsPresentationFocus(panel, panel.ownerDocument.activeElement ?? panel.ownerDocument.body)) {
                    e.preventDefault();
                  }
                }}
                onInteractOutside={(e) => {
                  if (!shown.modal) e.preventDefault();
                }}
                onPointerDownOutside={(e) => {
                  if (!owned.open) {
                    e.preventDefault();
                    return;
                  }
                  if (shown.modal && !dismissOnOutsidePointer) {
                    e.detail.originalEvent.preventDefault();
                    e.preventDefault();
                  }
                  const origEvent = e.detail.originalEvent;
                  const panelRect = contentRef.current?.getBoundingClientRect();
                  const insidePanel = Boolean(
                    panelRect &&
                      panelRect.width > 0 &&
                      origEvent.clientX >= panelRect.left &&
                      origEvent.clientX <= panelRect.right &&
                      origEvent.clientY >= panelRect.top &&
                      origEvent.clientY <= panelRect.bottom,
                  );
                  if (
                    insidePanel ||
                    origEvent === popoverBackdropRef.current ||
                    (e.target instanceof Element &&
                      e.target.closest(
                        '.sk-select-content,[data-sk-popover-content],[data-sk-menu-content],.sk-combobox-list,[data-radix-popper-content-wrapper]',
                      )) ||
                    contentRef.current?.ownerDocument.querySelector(TRANSIENT_OPEN_SELECTOR)
                  ) {
                    e.preventDefault();
                  }
                }}
              >
                {!shown.frameless && shown.title !== undefined ? (
                  <div
                    className="sk-dialog-header"
                    data-draggable={shown.draggable && shown.placement === 'center' ? 'true' : undefined}
                    onPointerDown={drag.onPointerDown}
                    onDoubleClick={drag.onDoubleClick}
                  >
                    <div className="sk-dialog-heading" title={shown.draggable && shown.placement === 'center' ? '拖动标题移动弹窗，双击标题居中' : undefined}>
                      <RadixDialog.Title className="sk-dialog-title">{shown.title}</RadixDialog.Title>
                      {shown.description ? <RadixDialog.Description className="sk-dialog-desc">{shown.description}</RadixDialog.Description> : null}
                    </div>
                    <Tooltip content="关闭弹窗">
                      <IconButton
                        icon="close"
                        size="sm"
                        variant="ghost"
                        label="关闭弹窗"
                        className="sk-dialog-close"
                        onClick={() => {
                          if (owned.open) owned.changeOpen(false);
                        }}
                      />
                    </Tooltip>
                  </div>
                ) : null}
                <div ref={bodyScroll} className={cx('sk-dialog-body sk-scroll', shown.frameless && 'sk-dialog-body-frameless')}>
                  {shown.children}
                </div>
                {shown.footer ? <div className="sk-dialog-footer">{shown.footer}</div> : null}
              </RadixDialog.Content>
            </RadixDialog.Portal>
          ) : null}
        </PresentationScopeContext.Provider>
      </ModalScopeContext.Provider>
    </RadixDialog.Root>
  );
}

export interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: React.ReactNode;
  description?: React.ReactNode;
  children?: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'primary' | 'danger';
  loading?: boolean;
  confirmDisabled?: boolean;
  onConfirm: () => void | Promise<void>;
}

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  confirmLabel = '确认',
  cancelLabel = '取消',
  tone = 'primary',
  loading = false,
  confirmDisabled = false,
  onConfirm,
}: ConfirmDialogProps) {
  return (
    <RadixAlertDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixAlertDialog.Portal>
        <RadixAlertDialog.Overlay className="sk-dialog-overlay" />
        <RadixAlertDialog.Content
          className="sk-dialog-content"
          data-size="sm"
          onEscapeKeyDown={(e) => {
            if (isImeComposingEvent(e)) e.preventDefault();
          }}
        >
          <div className="sk-dialog-header">
            <div className="sk-dialog-heading">
              <RadixAlertDialog.Title className="sk-dialog-title">{title}</RadixAlertDialog.Title>
              {description ? <RadixAlertDialog.Description className="sk-dialog-desc">{description}</RadixAlertDialog.Description> : null}
            </div>
          </div>
          {children ? <div className="sk-dialog-body sk-scroll">{children}</div> : null}
          <div className="sk-dialog-footer">
            <RadixAlertDialog.Cancel asChild>
              <Button variant="secondary" size="sm" disabled={loading}>
                {cancelLabel}
              </Button>
            </RadixAlertDialog.Cancel>
            <Button
              variant={tone === 'danger' ? 'danger' : 'primary'}
              size="sm"
              loading={loading}
              disabled={confirmDisabled}
              onClick={() => void onConfirm()}
            >
              {confirmLabel}
            </Button>
          </div>
        </RadixAlertDialog.Content>
      </RadixAlertDialog.Portal>
    </RadixAlertDialog.Root>
  );
}

export interface PopoverProps {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  trigger: React.ReactNode;
  tooltip?: React.ReactNode;
  title?: React.ReactNode;
  description?: React.ReactNode;
  side?: 'top' | 'right' | 'bottom' | 'left';
  align?: 'start' | 'center' | 'end';
  sideOffset?: number;
  className?: string;
  children: React.ReactNode;
}

export function Popover({
  open: controlledOpen,
  defaultOpen = false,
  onOpenChange,
  trigger,
  tooltip,
  title,
  description,
  side = 'bottom',
  align = 'start',
  sideOffset = 8,
  className,
  children,
}: PopoverProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(defaultOpen);
  const isControlled = controlledOpen !== undefined;
  const requested = isControlled ? controlledOpen : uncontrolledOpen;
  const handleChange = React.useCallback(
    (next: boolean) => {
      if (!isControlled) setUncontrolledOpen(next);
      onOpenChange?.(next);
    },
    [isControlled, onOpenChange],
  );

  const contentRef = React.useRef<HTMLDivElement | null>(null);
  const triggerRef = React.useRef<HTMLElement | null>(null);
  const openedByPointerRef = React.useRef(false);
  const dismissedOutsideRef = React.useRef(false);
  const escapedRef = React.useRef(false);
  const titleId = React.useId();
  const descId = React.useId();
  const owned = useOwnedOpen(requested, handleChange, true, contentRef);
  const { scope, bindOwner } = usePresentationScope(owned.open);
  const bindPortal = useOwnedPortal();

  React.useLayoutEffect(() => {
    if (owned.open) {
      dismissedOutsideRef.current = false;
      escapedRef.current = false;
    }
  }, [owned.open]);

  const bindContent = React.useCallback(
    (node: HTMLDivElement | null) => {
      contentRef.current = node;
      bindOwner(node);
      bindPortal(node);
      registerPopoverTrigger(node, triggerRef.current);
    },
    [bindOwner, bindPortal],
  );

  const bindTrigger = React.useCallback((node: HTMLElement | null) => {
    triggerRef.current = node;
    registerPopoverTrigger(contentRef.current, node);
  }, []);

  const triggerNode = (
    <RadixPopover.Trigger
      asChild
      ref={bindTrigger}
      onPointerDown={() => {
        openedByPointerRef.current = true;
      }}
      onKeyDown={() => {
        openedByPointerRef.current = false;
      }}
    >
      {trigger}
    </RadixPopover.Trigger>
  );

  return (
    <RadixPopover.Root modal={false} open={owned.open} onOpenChange={owned.changeOpen}>
      {tooltip ? (
        <Tooltip content={tooltip} disabled={owned.open}>
          {triggerNode}
        </Tooltip>
      ) : (
        triggerNode
      )}
      {owned.active ? (
        <RadixPopover.Portal>
          <RadixPopover.Content
            ref={bindContent}
            data-sk-popover-content=""
            aria-modal={false}
            aria-labelledby={title ? titleId : undefined}
            aria-describedby={description ? descId : undefined}
            side={side}
            align={align}
            sideOffset={sideOffset}
            collisionPadding={12}
            className={cx('sk-popover-content', className)}
            onPointerDownOutside={() => {
              dismissedOutsideRef.current = true;
            }}
            onFocusOutside={(e) => {
              // Do not prevent focus moving directly to another interactive control (e.g. DropdownMenu trigger)
              if (e.target instanceof Element) {
                dismissedOutsideRef.current = true;
              }
            }}
            onEscapeKeyDown={(e) => {
              if (isImeComposingEvent(e)) {
                e.preventDefault();
                return;
              }
              escapedRef.current = true;
              cancelPendingEscape(e);
            }}
            onCloseAutoFocus={(event) => {
              const dismissedOutside = dismissedOutsideRef.current;
              const escapedAfterPointer = escapedRef.current && openedByPointerRef.current;
              dismissedOutsideRef.current = false;
              escapedRef.current = false;
              const doc = triggerRef.current?.ownerDocument ?? document;
              if (dismissedOutside) {
                event.preventDefault();
                return;
              }
              if (doc.querySelector('[data-sk-menu-content][data-state="open"], [data-sk-popover-content][data-state="open"], .sk-select-content[data-state="open"]')) {
                event.preventDefault();
                return;
              }
              if (escapedAfterPointer) {
                event.preventDefault();
                triggerRef.current?.blur();
              }
            }}
          >
            <PresentationScopeContext.Provider value={scope}>
              {title || description ? (
                <div className="sk-popover-header">
                  {title ? <div id={titleId} className="sk-popover-title">{title}</div> : null}
                  {description ? <div id={descId} className="sk-popover-desc">{description}</div> : null}
                </div>
              ) : null}
              <div className="sk-popover-body">{children}</div>
              {title && <IconButton className="sk-popover-close" icon={<X size={14} />} size="sm"
                label={typeof title === 'string' ? `关闭${title}` : '关闭弹出窗口'} onClick={() => owned.changeOpen(false)} />}
            </PresentationScopeContext.Provider>
          </RadixPopover.Content>
        </RadixPopover.Portal>
      ) : null}
    </RadixPopover.Root>
  );
}

interface TooltipCoordinatorValue {
  activeId: string | null;
  claim: (id: string, customDelayMs?: number, anchor?: HTMLElement) => void;
  release: (id: string) => void;
  dismissAll: () => void;
}

const TooltipCoordinatorContext = React.createContext<TooltipCoordinatorValue | null>(null);

export function TooltipProvider({
  children,
  delayDuration = 65,
  skipDelayDuration = 300,
}: {
  children: React.ReactNode;
  delayDuration?: number;
  skipDelayDuration?: number;
}) {
  React.useLayoutEffect(() => (typeof document !== 'undefined' ? retainInputModality(document) : undefined), []);

  const [activeId, setActiveId] = React.useState<string | null>(null);
  const activeIdRef = React.useRef<string | null>(null);
  const pendingIdRef = React.useRef<string | null>(null);
  const activeAnchorRef = React.useRef<HTMLElement | null>(null);
  const timerRef = React.useRef<number | null>(null);
  const warmUntilRef = React.useRef<number>(0);

  const clearPendingTimer = React.useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    pendingIdRef.current = null;
  }, []);

  const setActiveSync = React.useCallback((next: string | null) => {
    activeIdRef.current = next;
    setActiveId(next);
  }, []);

  const dismissAll = React.useCallback(() => {
    clearPendingTimer();
    warmUntilRef.current = 0;
    if (activeIdRef.current !== null) {
      setActiveSync(null);
    }
  }, [clearPendingTimer, setActiveSync]);

  const claim = React.useCallback(
    (id: string, customDelayMs?: number, anchor?: HTMLElement) => {
      activeAnchorRef.current = anchor ?? null;
      clearPendingTimer();
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const isWarm = activeIdRef.current !== null || now < warmUntilRef.current;
      const waitMs = customDelayMs ?? (isWarm ? 0 : delayDuration);
      if (waitMs <= 0) {
        setActiveSync(id);
        return;
      }
      if (activeIdRef.current !== null && activeIdRef.current !== id) {
        setActiveSync(null);
      }
      pendingIdRef.current = id;
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        if (pendingIdRef.current === id) {
          pendingIdRef.current = null;
          setActiveSync(id);
        }
      }, waitMs);
    },
    [clearPendingTimer, delayDuration, setActiveSync],
  );

  const release = React.useCallback(
    (id: string) => {
      if (pendingIdRef.current === id) {
        clearPendingTimer();
      }
      if (activeIdRef.current === id) {
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
        warmUntilRef.current = now + skipDelayDuration;
        setActiveSync(null);
      }
    },
    [clearPendingTimer, setActiveSync, skipDelayDuration],
  );

  React.useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const onDismiss = () => dismissAll();
    const onScroll = () => { if (!activeAnchorRef.current?.matches(':hover')) dismissAll(); };
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeComposingEvent(e)) return;
      if (e.key !== 'Escape') { dismissAll(); return; }
      const openTransient = document.querySelector('[data-sk-menu-content][data-state="open"], [data-sk-popover-content][data-state="open"], .sk-select-content[data-state="open"]');
      const openTooltip =
        activeIdRef.current !== null &&
        document.querySelector('.sk-tooltip[data-state="instant-open"], .sk-tooltip[data-state="delayed-open"]');
      dismissAll();
      if (openTooltip && !openTransient) {
        e.preventDefault();
      }
    };
    const docEl = document.documentElement;
    window.addEventListener('blur', onDismiss);
    window.addEventListener('scroll', onScroll, true);
    document.addEventListener('pointerdown', onDismiss, true);
    document.addEventListener('keydown', onKeyDown, true);
    docEl.addEventListener('mouseleave', onDismiss);
    return () => {
      clearPendingTimer();
      window.removeEventListener('blur', onDismiss);
      window.removeEventListener('scroll', onScroll, true);
      document.removeEventListener('pointerdown', onDismiss, true);
      document.removeEventListener('keydown', onKeyDown, true);
      docEl.removeEventListener('mouseleave', onDismiss);
    };
  }, [clearPendingTimer, dismissAll]);

  const coordinatorActions = React.useMemo(
    () => ({ claim, release, dismissAll }),
    [claim, release, dismissAll],
  );
  const ctxValue = React.useMemo<TooltipCoordinatorValue>(
    () => ({ activeId, ...coordinatorActions }),
    [activeId, coordinatorActions],
  );

  return (
    <TooltipCoordinatorContext.Provider value={ctxValue}>
      <RadixTooltip.Provider delayDuration={0} skipDelayDuration={0} disableHoverableContent>
        {children}
      </RadixTooltip.Provider>
    </TooltipCoordinatorContext.Provider>
  );
}

export interface TooltipProps {
  content: React.ReactNode;
  side?: 'top' | 'right' | 'bottom' | 'left';
  align?: 'start' | 'center' | 'end';
  sideOffset?: number;
  collisionPadding?: number | Partial<Record<'top' | 'right' | 'bottom' | 'left', number>>;
  delayDuration?: number;
  disabled?: boolean;
  children: React.ReactElement;
}

const DEFAULT_TOOLTIP_COLLISION_PADDING = { top: 40, right: 10, bottom: 8, left: 8 } as const;

export function Tooltip({
  content,
  side = 'top',
  align = 'center',
  sideOffset = 6,
  collisionPadding = DEFAULT_TOOLTIP_COLLISION_PADDING,
  delayDuration,
  disabled = false,
  children,
}: TooltipProps) {
  const tooltipId = React.useId();
  const coordinator = React.useContext(TooltipCoordinatorContext);
  const coordinatorRef = React.useRef(coordinator);
  coordinatorRef.current = coordinator;

  const [fallbackOpen, setFallbackOpen] = React.useState(false);
  const isRequestedOpen = coordinator ? coordinator.activeId === tooltipId : fallbackOpen;
  const setRequestedOpen = React.useCallback(
    (next: boolean) => {
      const cur = coordinatorRef.current;
      if (cur) {
        if (next) cur.claim(tooltipId, delayDuration);
        else cur.release(tooltipId);
      } else {
        setFallbackOpen(next);
      }
    },
    [delayDuration, tooltipId],
  );
  const owned = useOwnedOpen(isRequestedOpen, setRequestedOpen, true);
  const bindPortal = useOwnedPortal();
  const triggerProps = (children.props ?? {}) as { disabled?: boolean; loading?: boolean };
  const unavailable = disabled || !content || Boolean(triggerProps.disabled) || Boolean(triggerProps.loading);

  React.useEffect(() => {
    if (unavailable) {
      if (coordinatorRef.current) coordinatorRef.current.release(tooltipId);
      else setFallbackOpen(false);
    }
  }, [tooltipId, unavailable]);

  React.useEffect(() => {
    return () => {
      coordinatorRef.current?.release(tooltipId);
    };
  }, [tooltipId]);

  if (!content) return children;

  const rootNode = (
    <RadixTooltip.Root
      open={owned.open && !unavailable}
      delayDuration={0}
      disableHoverableContent
      onOpenChange={
        coordinator
          ? undefined
          : (next) => {
              owned.changeOpen(next && !unavailable);
            }
      }
    >
      <RadixTooltip.Trigger
        asChild
        onPointerEnter={(event) => {
          if (unavailable || event.pointerType === 'touch') return;
          if (coordinator) coordinator.claim(tooltipId, delayDuration, event.currentTarget);
          else setFallbackOpen(true);
        }}
        onPointerLeave={() => {
          if (coordinator) coordinator.release(tooltipId);
          else setFallbackOpen(false);
        }}
        onPointerDown={() => {
          if (coordinator) coordinator.dismissAll();
          else setFallbackOpen(false);
        }}
        onClick={() => {
          if (coordinator) coordinator.dismissAll();
          else setFallbackOpen(false);
        }}
        onFocus={(event) => {
          if (isPointerInteraction(event.currentTarget.ownerDocument)) {
            event.preventDefault();
            return;
          }
          if (!unavailable) {
            if (coordinator) coordinator.claim(tooltipId, 0, event.currentTarget);
            else setFallbackOpen(true);
          }
        }}
        onBlur={() => {
          if (coordinator) coordinator.release(tooltipId);
          else setFallbackOpen(false);
        }}
      >
        {children}
      </RadixTooltip.Trigger>
      {owned.active && owned.open && !unavailable ? (
        <RadixTooltip.Portal>
          <RadixTooltip.Content
            ref={bindPortal}
            side={side}
            align={align}
            sideOffset={sideOffset}
            collisionPadding={collisionPadding}
            className="sk-tooltip"
          >
            {content}
          </RadixTooltip.Content>
        </RadixTooltip.Portal>
      ) : null}
    </RadixTooltip.Root>
  );

  return coordinator ? (
    rootNode
  ) : (
    <RadixTooltip.Provider delayDuration={0} skipDelayDuration={0} disableHoverableContent>
      {rootNode}
    </RadixTooltip.Provider>
  );
}

interface ToastItem {
  id: number;
  message: React.ReactNode;
  tone: Tone;
  duration: number;
}

interface ToastContextValue {
  toast: (message: React.ReactNode, options?: { tone?: Tone; duration?: number }) => void;
}

const ToastContext = React.createContext<ToastContextValue | null>(null);

export interface ToastProviderProps {
  children: React.ReactNode;
  duration?: number;
  placement?: 'bottom-right' | 'bottom-center';
}

export function ToastProvider({
  children,
  duration = 3200,
  placement = 'bottom-right',
}: ToastProviderProps) {
  const [items, setItems] = React.useState<ToastItem[]>([]);
  const seqRef = React.useRef(1);

  const toast = React.useCallback(
    (message: React.ReactNode, options?: { tone?: Tone; duration?: number }) => {
      const id = seqRef.current++;
      setItems((prev) => [
        ...prev.slice(-4),
        { id, message, tone: options?.tone ?? 'neutral', duration: options?.duration ?? duration },
      ]);
    },
    [duration],
  );

  const value = React.useMemo(() => ({ toast }), [toast]);

  return (
    <ToastContext.Provider value={value}>
      <RadixToast.Provider swipeDirection="right" duration={duration}>
        {children}
        {items.map((item) => (
          <RadixToast.Root
            key={item.id}
            open
            duration={item.duration}
            onOpenChange={(open) => {
              if (!open) setItems((prev) => prev.filter((x) => x.id !== item.id));
            }}
            data-tone={item.tone}
            className="sk-toast"
          >
            <RadixToast.Description className="sk-toast-msg">{item.message}</RadixToast.Description>
            <RadixToast.Close className="sk-toast-close" aria-label="关闭通知">
              <X size={13} strokeWidth={1.8} />
            </RadixToast.Close>
          </RadixToast.Root>
        ))}
        <RadixToast.Viewport className="sk-toast-viewport" data-placement={placement} />
      </RadixToast.Provider>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = React.useContext(ToastContext);
  if (!ctx) throw new Error('useToast() must be called inside <ToastProvider>.');
  return ctx;
}
