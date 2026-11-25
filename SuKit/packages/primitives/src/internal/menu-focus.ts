import { closedModalSelector, modalSelector, openModalSelector } from './modal-scope.ts';

const returnTargets = new WeakMap<HTMLElement, HTMLElement>();
const popoverTriggers = new WeakMap<HTMLElement, HTMLElement>();

export function registerMenuTrigger(content: HTMLElement | null, trigger: HTMLElement | null) {
  if (content && trigger) returnTargets.set(content, trigger);
}

export function registerPopoverTrigger(content: HTMLElement | null, trigger: HTMLElement | null) {
  if (content && trigger) popoverTriggers.set(content, trigger);
}

function containingScope(target: HTMLElement | null, selector = modalSelector): HTMLElement | null {
  const visited = new Set<HTMLElement>();
  while (target && !visited.has(target)) {
    visited.add(target);
    const scope = target.closest<HTMLElement>(selector);
    if (scope) return scope;
    const panel = target.closest<HTMLElement>('[data-sk-popover-content][data-state="open"]');
    const trigger = panel && popoverTriggers.get(panel);
    target = trigger?.isConnected ? trigger : null;
  }
  return null;
}

export function captureReturnFocus(active: HTMLElement | null) {
  const menu = active?.closest<HTMLElement>('[data-sk-menu-content]');
  const target = (menu ? returnTargets.get(menu) : null) ?? active;
  return { target, scope: containingScope(target ?? null) };
}

type ReturnFocus = ReturnType<typeof captureReturnFocus>;

export function isUsableFocusTarget(target: HTMLElement | null | undefined): target is HTMLElement {
  if (
    !target?.isConnected ||
    target === target.ownerDocument.body ||
    target === target.ownerDocument.documentElement ||
    target.matches(':disabled,[aria-disabled="true"]') ||
    target.closest(`[hidden],[inert],${closedModalSelector},[data-sk-popover-content][data-state="closed"]`) ||
    !target.getClientRects().length
  ) {
    return false;
  }
  const visibility = target.ownerDocument.defaultView?.getComputedStyle(target).visibility;
  return visibility !== 'hidden' && visibility !== 'collapse';
}

function focusNode(target: HTMLElement | null | undefined): boolean {
  if (!isUsableFocusTarget(target)) return false;
  target.focus({ preventScroll: true });
  return target.ownerDocument.activeElement === target;
}

export function restoreReturnFocus(saved: ReturnFocus, doc: Document) {
  const dialogs = doc.querySelectorAll<HTMLElement>(openModalSelector);
  const scope = dialogs.item(dialogs.length - 1);
  if ((!scope || containingScope(saved.target ?? null) === scope) && focusNode(saved.target)) return;
  const selector = 'button:not(:disabled),input:not(:disabled):not([type="hidden"]),textarea:not(:disabled),select:not(:disabled),a[href],[tabindex]:not([tabindex="-1"])';
  for (const candidate of (scope ?? doc.querySelector('main') ?? doc.body).querySelectorAll<HTMLElement>(selector)) {
    if (focusNode(candidate)) return;
  }
}

export function focusEnteredAnotherDialog(trigger: HTMLElement | null, doc: Document): boolean {
  const selector = ':is([role="dialog"],[role="alertdialog"]):not([data-sk-popover-content])';
  const active = doc.activeElement instanceof HTMLElement ? doc.activeElement : null;
  const dialog = containingScope(active, selector);
  return isUsableFocusTarget(active) && Boolean(dialog) && dialog!.dataset.state === 'open' && dialog !== containingScope(trigger, selector);
}
