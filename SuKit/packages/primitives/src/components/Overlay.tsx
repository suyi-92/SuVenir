import React from 'react';
import * as RadixAlertDialog from '@radix-ui/react-alert-dialog';
import * as RadixDialog from '@radix-ui/react-dialog';
import * as RadixPopover from '@radix-ui/react-popover';
import * as RadixToast from '@radix-ui/react-toast';
import * as RadixTooltip from '@radix-ui/react-tooltip';
import { X } from 'lucide-react';
import { useDialogDrag } from '../internal/dialog-drag.ts';
import { cancelPendingEscape } from '../internal/escape-cancellation.ts';
import { registerPopoverTrigger } from '../internal/menu-focus.ts';
import { enterDialogTabOrder, useModalFocus } from '../internal/modal-focus.ts';
import { ModalScopeContext } from '../internal/modal-scope.ts';
import { PresentationScopeContext, useOwnedOpen, useOwnedPortal, usePresentationScope } from '../internal/presentation-scope.tsx';
import { cx, isImeComposingEvent, mergeRefs } from '../internal/utils.ts';
import { Button } from './Button.tsx';
import type { Tone } from './Feedback.tsx';

export interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title?: React.ReactNode;
  description?: React.ReactNode;
  footer?: React.ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  draggable?: boolean;
  frameless?: boolean;
  modal?: boolean;
  className?: string;
  children: React.ReactNode;
}

export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  footer,
  size = 'md',
  draggable = true,
  frameless = false,
  modal = true,
  className,
  children,
}: DialogProps) {
  const contentRef = React.useRef<HTMLDivElement | null>(null);
  const owned = useOwnedOpen(open, onOpenChange, false);
  const { scope, bindOwner } = usePresentationScope(owned.open);
  const bindPortal = useOwnedPortal();
  const focus = useModalFocus(owned.open, contentRef, owned.active);
  const drag = useDialogDrag(owned.open, draggable && !frameless);

  return (
    <RadixDialog.Root open={owned.open} onOpenChange={owned.changeOpen} modal={modal}>
      <RadixDialog.Portal>
        {modal ? <RadixDialog.Overlay className="sk-dialog-overlay" /> : null}
        <RadixDialog.Content
          ref={mergeRefs<HTMLDivElement>(contentRef, bindOwner, bindPortal, (node) => drag.bind(node))}
          aria-modal={modal ? 'true' : undefined}
          data-size={size}
          data-frameless={frameless ? 'true' : undefined}
          className={cx('sk-dialog-content', className)}
          onOpenAutoFocus={focus.onOpenAutoFocus}
          onCloseAutoFocus={focus.onCloseAutoFocus}
          onKeyDown={(e) => enterDialogTabOrder(e, modal)}
          onEscapeKeyDown={(e) => {
            if (isImeComposingEvent(e)) {
              e.preventDefault();
              return;
            }
            cancelPendingEscape(e);
          }}
        >
          <ModalScopeContext.Provider value={modal ? contentRef : null}>
            <PresentationScopeContext.Provider value={scope}>
              {!frameless && title !== undefined ? (
                <div
                  className="sk-dialog-header"
                  data-draggable={draggable ? 'true' : undefined}
                  onPointerDown={drag.onPointerDown}
                  onDoubleClick={drag.onDoubleClick}
                >
                  <div className="sk-dialog-heading">
                    <RadixDialog.Title className="sk-dialog-title">{title}</RadixDialog.Title>
                    {description ? <RadixDialog.Description className="sk-dialog-desc">{description}</RadixDialog.Description> : null}
                  </div>
                  <RadixDialog.Close asChild>
                    <button type="button" className="sk-dialog-close" aria-label="关闭对话框">
                      <X size={15} strokeWidth={1.8} />
                    </button>
                  </RadixDialog.Close>
                </div>
              ) : null}
              <div className={cx('sk-dialog-body sk-scroll', frameless && 'sk-dialog-body-frameless')}>{children}</div>
              {footer ? <div className="sk-dialog-footer">{footer}</div> : null}
            </PresentationScopeContext.Provider>
          </ModalScopeContext.Provider>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}

export interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: React.ReactNode;
  description?: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'primary' | 'danger';
  loading?: boolean;
  onConfirm: () => void | Promise<void>;
}

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = '确认',
  cancelLabel = '取消',
  tone = 'primary',
  loading = false,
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
  const owned = useOwnedOpen(requested, handleChange, true, contentRef);
  const { scope, bindOwner } = usePresentationScope(owned.open);
  const bindPortal = useOwnedPortal();

  const bindContent = React.useCallback(
    (node: HTMLDivElement | null) => {
      contentRef.current = node;
      bindOwner(node);
      bindPortal(node);
      registerPopoverTrigger(node, triggerRef.current);
    },
    [bindOwner, bindPortal],
  );

  return (
    <RadixPopover.Root open={owned.open} onOpenChange={owned.changeOpen}>
      <RadixPopover.Trigger
        asChild
        ref={(node) => {
          triggerRef.current = node;
          registerPopoverTrigger(contentRef.current, node);
        }}
      >
        {trigger}
      </RadixPopover.Trigger>
      <RadixPopover.Portal>
        <RadixPopover.Content
          ref={bindContent}
          data-sk-popover-content=""
          side={side}
          align={align}
          sideOffset={sideOffset}
          collisionPadding={12}
          className={cx('sk-popover-content', className)}
          onEscapeKeyDown={(e) => {
            if (isImeComposingEvent(e)) {
              e.preventDefault();
              return;
            }
            cancelPendingEscape(e);
          }}
        >
          <PresentationScopeContext.Provider value={scope}>
            {title || description ? (
              <div className="sk-popover-header">
                {title ? <div className="sk-popover-title">{title}</div> : null}
                {description ? <div className="sk-popover-desc">{description}</div> : null}
              </div>
            ) : null}
            <div className="sk-popover-body">{children}</div>
          </PresentationScopeContext.Provider>
        </RadixPopover.Content>
      </RadixPopover.Portal>
    </RadixPopover.Root>
  );
}

export function TooltipProvider({ children, delayDuration = 280 }: { children: React.ReactNode; delayDuration?: number }) {
  return <RadixTooltip.Provider delayDuration={delayDuration}>{children}</RadixTooltip.Provider>;
}

export interface TooltipProps {
  content: React.ReactNode;
  side?: 'top' | 'right' | 'bottom' | 'left';
  children: React.ReactElement;
}

export function Tooltip({ content, side = 'top', children }: TooltipProps) {
  if (!content) return children;
  return (
    <RadixTooltip.Root>
      <RadixTooltip.Trigger asChild>{children}</RadixTooltip.Trigger>
      <RadixTooltip.Portal>
        <RadixTooltip.Content side={side} sideOffset={6} className="sk-tooltip">
          {content}
        </RadixTooltip.Content>
      </RadixTooltip.Portal>
    </RadixTooltip.Root>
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

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = React.useState<ToastItem[]>([]);
  const seqRef = React.useRef(1);

  const toast = React.useCallback((message: React.ReactNode, options?: { tone?: Tone; duration?: number }) => {
    const id = seqRef.current++;
    setItems((prev) => [...prev.slice(-4), { id, message, tone: options?.tone ?? 'neutral', duration: options?.duration ?? 3200 }]);
  }, []);

  const value = React.useMemo(() => ({ toast }), [toast]);

  return (
    <ToastContext.Provider value={value}>
      <RadixToast.Provider swipeDirection="right">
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
        <RadixToast.Viewport className="sk-toast-viewport" />
      </RadixToast.Provider>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = React.useContext(ToastContext);
  if (!ctx) throw new Error('useToast() must be called inside <ToastProvider>.');
  return ctx;
}
