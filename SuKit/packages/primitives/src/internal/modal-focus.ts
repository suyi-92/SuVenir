import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type React from 'react';
import { captureReturnFocus, isUsableFocusTarget, restoreReturnFocus } from './menu-focus.ts';
import { ownsPresentationFocus } from './presentation-scope.tsx';
import { openModalSelector } from './modal-scope.ts';
import { retainInputModality } from './input-modality.ts';

export interface DialogActivationOptions {
  returnFocus?: HTMLElement | null;
  fallbackFocus?: HTMLElement | null;
}

export interface DialogHandle {
  activate: (options?: DialogActivationOptions) => boolean;
}

type AutoFocusEvent = Event;
const candidates = 'button,input:not([type="hidden"]),textarea,select,a[href],summary,[tabindex],[contenteditable="true"]';

function tabStops(root: HTMLElement) {
  return Array.from(root.querySelectorAll<HTMLElement>(candidates))
    .filter((node) => node.tabIndex >= 0 && !node.hasAttribute('data-radix-focus-guard') && isUsableFocusTarget(node))
    .sort((a, b) => (a.tabIndex || Infinity) - (b.tabIndex || Infinity));
}

export function enterDialogTabOrder(event: React.KeyboardEvent<HTMLElement>, modal = true) {
  const panel = event.currentTarget;
  const target = event.target;
  if (event.key !== 'Tab' || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || !(target instanceof HTMLElement) || !panel.contains(target)) return;
  if (target !== panel && modal) return;
  const stops = tabStops(panel);
  if (target === panel) {
    event.preventDefault();
    (event.shiftKey ? stops.at(-1) : stops[0])?.focus();
  } else if (target === (event.shiftKey ? stops[0] : stops.at(-1))) {
    const page = tabStops(panel.ownerDocument.body);
    const origin = page.indexOf(target);
    const step = event.shiftKey ? -1 : 1;
    if (origin < 0) return;
    for (let distance = 1; distance < page.length; distance++) {
      const next = page[(origin + step * distance + page.length) % page.length];
      if (next && !panel.contains(next)) {
        event.preventDefault();
        next.focus();
        break;
      }
    }
  }
}

export function useModalFocus(open: boolean, content: RefObject<HTMLDivElement | null>, active = true) {
  useLayoutEffect(() => retainInputModality(content.current?.ownerDocument ?? document), [content]);
  const saved = useRef<ReturnType<typeof captureReturnFocus> | null>(null);
  if (saved.current === null && typeof document !== 'undefined') {
    saved.current = captureReturnFocus(document.activeElement instanceof HTMLElement ? document.activeElement : null);
  }
  const pinnedReturn = useRef(false);
  const current = useRef({ open, active });
  const opening = useRef(open);
  const [unlocked, setUnlocked] = useState(false);
  if (!open || !current.current.open) opening.current = open;
  if (open && !current.current.open) pinnedReturn.current = false;
  current.current = { open, active };
  const openingEntry = useRef<HTMLElement | null>(null);
  const fallback = useRef<HTMLElement | null>(null);

  const remember = useCallback(() => {
    if (pinnedReturn.current) return;
    const panel = content.current;
    const doc = panel?.ownerDocument ?? document;
    const activeEl = doc.activeElement;
    if (activeEl instanceof HTMLElement && isUsableFocusTarget(activeEl) && (!panel || !ownsPresentationFocus(panel, activeEl))) {
      saved.current = captureReturnFocus(activeEl);
    }
  }, [content]);

  const focusContent = useCallback(() => {
    const panel = content.current;
    if (!current.current.open || !panel) return;
    const autoTarget = panel.querySelector<HTMLElement>('[autofocus], [data-autofocus="true"]');
    if (autoTarget && isUsableFocusTarget(autoTarget)) {
      if (panel.ownerDocument.activeElement !== autoTarget) {
        autoTarget.focus({ preventScroll: true });
      }
      return;
    }
    if (isUsableFocusTarget(panel) && panel.ownerDocument.activeElement !== panel) {
      panel.focus({ preventScroll: true });
    }
  }, [content]);

  const unlock = useCallback(() => {
    const panel = content.current;
    if (!current.current.open || !panel || !opening.current) return;
    opening.current = false;
    panel.inert = false;
    setUnlocked(true);
  }, [content]);

  const repair = useCallback(() => {
    const panel = content.current;
    if (!current.current.open || !panel) return;
    const activeEl = panel.ownerDocument.activeElement;
    if (activeEl instanceof HTMLElement && isUsableFocusTarget(activeEl)) {
      if (ownsPresentationFocus(panel, activeEl)) return;
      if (openingEntry.current !== activeEl) return;
    }
    focusContent();
  }, [content, focusContent]);

  useLayoutEffect(() => {
    const doc = content.current?.ownerDocument ?? document;
    const focused = () => {
      openingEntry.current = null;
      if (!open) remember();
    };
    doc.addEventListener('focusin', focused);
    if (open) {
      remember();
      unlock();
      repair();
      const frame = doc.defaultView?.requestAnimationFrame(() => {
        repair();
        openingEntry.current = null;
      });
      return () => {
        if (frame !== undefined) doc.defaultView?.cancelAnimationFrame(frame);
        doc.removeEventListener('focusin', focused);
        openingEntry.current = null;
      };
    }
    if (content.current) content.current.inert = true;
    setUnlocked(false);
    let expiry: ReturnType<typeof setTimeout> | undefined;
    const clicked = (event: MouseEvent) => {
      if (!event.isTrusted) return;
      remember();
      const target = doc.activeElement;
      openingEntry.current = target instanceof HTMLElement && isUsableFocusTarget(target) ? target : null;
      if (expiry !== undefined) clearTimeout(expiry);
      expiry = setTimeout(() => { openingEntry.current = null; }, 0);
    };
    doc.addEventListener('click', clicked, true);
    return () => {
      doc.removeEventListener('focusin', focused);
      doc.removeEventListener('click', clicked, true);
      if (expiry !== undefined) clearTimeout(expiry);
      if (!current.current.open) openingEntry.current = null;
    };
  }, [open, content, remember, repair, unlock]);

  const onOpenAutoFocus = useCallback((event: AutoFocusEvent) => {
    event.preventDefault();
    if (!current.current.open) return;
    remember();
    unlock();
    const panel = content.current;
    const activeEl = panel?.ownerDocument.activeElement;
    const other = activeEl instanceof HTMLElement ? activeEl.closest(openModalSelector) : null;
    if (other && other !== panel && saved.current?.scope !== other) return;
    if (activeEl instanceof HTMLElement && panel && ownsPresentationFocus(panel, activeEl)) return;
    focusContent();
  }, [content, remember, focusContent, unlock]);

  const onCloseAutoFocus = useCallback((event: AutoFocusEvent) => {
    event.preventDefault();
    if (!current.current.active) return;
    if (current.current.open) {
      repair();
      return;
    }
    const panel = event.target instanceof HTMLElement ? event.target : content.current;
    const doc = panel?.ownerDocument ?? document;
    const activeEl = doc.activeElement;
    if (activeEl instanceof HTMLElement && isUsableFocusTarget(activeEl) && (!panel || !ownsPresentationFocus(panel, activeEl))) return;
    if (!isUsableFocusTarget(saved.current?.target) && isUsableFocusTarget(fallback.current) && !doc.querySelector(openModalSelector)) {
      fallback.current.focus({ preventScroll: true });
      return;
    }
    if (saved.current) restoreReturnFocus(saved.current, doc);
  }, [content, repair]);

  const activate = useCallback((options?: DialogActivationOptions, preferredTarget?: HTMLElement | null) => {
    const panel = content.current;
    if (!current.current.open || !panel) return;
    const activeEl = panel.ownerDocument.activeElement;
    if (options?.returnFocus !== undefined) {
      saved.current = captureReturnFocus(options.returnFocus);
      pinnedReturn.current = true;
    } else {
      pinnedReturn.current = false;
      remember();
    }
    if (options?.fallbackFocus !== undefined) fallback.current = options.fallbackFocus;
    if (activeEl && ownsPresentationFocus(panel, activeEl)) return;
    if (isUsableFocusTarget(preferredTarget) && ownsPresentationFocus(panel, preferredTarget)) {
      preferredTarget.focus({ preventScroll: true });
    } else {
      focusContent();
    }
  }, [content, remember, focusContent]);

  return { inert: !open || !unlocked, onOpenAutoFocus, onCloseAutoFocus, activate };
}
