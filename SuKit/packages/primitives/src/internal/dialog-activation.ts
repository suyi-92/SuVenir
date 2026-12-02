import { useCallback, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref, type RefObject } from 'react';
import { cancelPendingEscape } from './escape-cancellation.ts';
import { isUsableFocusTarget } from './menu-focus.ts';
import { openModalSelector } from './modal-scope.ts';
import { ownsPresentationFocus } from './presentation-scope.tsx';

export interface DialogActivationOptions {
  returnFocus?: HTMLElement | null;
  fallbackFocus?: HTMLElement | null;
}

export interface DialogHandle {
  /** Activate an already open top-level non-modal dialog. False means no change. */
  activate: (options?: DialogActivationOptions) => boolean;
}

interface Entry {
  node: HTMLDivElement;
  close: () => void;
  isComposing: (event: KeyboardEvent) => boolean;
}

const TRANSIENT_OPEN_SELECTOR =
  '.sk-select-content[data-state="open"],[data-sk-menu-content][data-state="open"],[data-sk-popover-content][data-state="open"],.sk-combobox-list[data-state="open"],.sk-tooltip[data-state="instant-open"],.sk-tooltip[data-state="delayed-open"]';

const stacks = new WeakMap<Document, Entry[]>();
const listeners = new WeakMap<Document, (event: KeyboardEvent) => void>();

function update(doc: Document) {
  const stack = stacks.get(doc) ?? [];
  stack.forEach((entry, index) => {
    const isFront = index === stack.length - 1;
    entry.node.dataset.skDialogFront = isFront ? 'true' : 'false';
    if (isFront) {
      entry.node.style.removeProperty('--sk-dialog-stack-offset');
    } else {
      entry.node.style.setProperty('--sk-dialog-stack-offset', String(stack.length - 1 - index));
    }
  });
  if (!stack.length) {
    const listener = listeners.get(doc);
    if (listener) doc.removeEventListener('keydown', listener, true);
    listeners.delete(doc);
    return;
  }
  if (listeners.has(doc)) return;
  const listener = (event: KeyboardEvent) => {
    if (
      event.key !== 'Escape' ||
      event.isComposing ||
      event.keyCode === 229 ||
      doc.querySelector(openModalSelector) ||
      doc.querySelector(TRANSIENT_OPEN_SELECTOR)
    ) {
      return;
    }
    cancelPendingEscape(event);
    if (event.defaultPrevented) return;
    const top = (stacks.get(doc) ?? []).at(-1);
    const active = doc.activeElement;
    if (!top || top.isComposing(event) || !active || !ownsPresentationFocus(top.node, active)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    top.close();
  };
  listeners.set(doc, listener);
  doc.addEventListener('keydown', listener, true);
}

export function useDialogActivation(
  open: boolean,
  modal: boolean,
  content: RefObject<HTMLDivElement | null>,
  handle: Ref<DialogHandle> | undefined,
  close: () => void,
  focus: (options?: DialogActivationOptions, preferred?: HTMLElement | null) => void,
  isComposing: (event: KeyboardEvent) => boolean,
  activationKey?: string | number,
) {
  const latest = useRef({ open, modal, close, focus, isComposing });
  latest.current = { open, modal, close, focus, isComposing };
  const [panel, setPanel] = useState<HTMLDivElement | null>(null);
  const entry = useRef<Entry | null>(null);
  const lastFocus = useRef<HTMLElement | null>(null);
  const previousOpen = useRef(false);
  const previousActivationKey = useRef(activationKey);

  const remove = useCallback(() => {
    const item = entry.current;
    if (!item) return;
    const doc = item.node.ownerDocument;
    stacks.set(doc, (stacks.get(doc) ?? []).filter((value) => value !== item));
    delete item.node.dataset.skDialogFront;
    item.node.style.removeProperty('--sk-dialog-stack-offset');
    entry.current = null;
    update(doc);
  }, []);

  const sync = useCallback(() => {
    const node = content.current;
    setPanel((current) => (current === node ? current : node));
    if (!latest.current.open || latest.current.modal || !node) {
      remove();
      return;
    }
    if (entry.current?.node === node) return;
    remove();
    const item: Entry = {
      node,
      close: () => latest.current.close(),
      isComposing: (event: KeyboardEvent) => latest.current.isComposing(event),
    };
    entry.current = item;
    stacks.set(node.ownerDocument, [...(stacks.get(node.ownerDocument) ?? []), item]);
    update(node.ownerDocument);
  }, [content, remove]);

  const front = useCallback(() => {
    sync();
    const item = entry.current;
    if (!item) return false;
    if (item.node.ownerDocument.querySelector(openModalSelector)) return false;
    const stack = stacks.get(item.node.ownerDocument) ?? [];
    stacks.set(item.node.ownerDocument, [...stack.filter((value) => value !== item), item]);
    update(item.node.ownerDocument);
    return true;
  }, [sync]);

  useImperativeHandle<DialogHandle | null, DialogHandle | null>(
    handle,
    () =>
      !panel || !open
        ? null
        : {
            activate(options) {
              if (!front()) return false;
              latest.current.focus(options, lastFocus.current);
              return true;
            },
          },
    [front, panel, open],
  );

  useLayoutEffect(() => {
    sync();
    return remove;
  }, [open, modal, sync, remove]);

  useLayoutEffect(() => {
    const wasOpen = previousOpen.current;
    const keyChanged = activationKey !== undefined && previousActivationKey.current !== activationKey;
    previousOpen.current = open;
    previousActivationKey.current = activationKey;
    if (open && wasOpen && keyChanged && !modal && front()) {
      latest.current.focus(undefined, lastFocus.current);
    }
  }, [open, modal, activationKey, front]);

  return {
    bind: sync,
    onPointerDownCapture: () => {
      front();
    },
    onFocusCapture: () => {
      const node = content.current;
      const active = node?.ownerDocument.activeElement;
      if (node && active instanceof HTMLElement && ownsPresentationFocus(node, active)) {
        front();
        lastFocus.current = active;
      }
    },
    onEscapeKeyDown: (event: KeyboardEvent) => {
      if (latest.current.modal) return;
      if (latest.current.isComposing(event)) {
        event.preventDefault();
        return;
      }
      if (event.defaultPrevented) return;
      event.preventDefault();
      const node = content.current;
      if (!node || node.ownerDocument.querySelector(openModalSelector)) return;
      const top = (stacks.get(node.ownerDocument) ?? []).at(-1);
      if (
        top &&
        isUsableFocusTarget(node.ownerDocument.activeElement as HTMLElement) &&
        ownsPresentationFocus(top.node, node.ownerDocument.activeElement!)
      ) {
        top.close();
      }
    },
  };
}
