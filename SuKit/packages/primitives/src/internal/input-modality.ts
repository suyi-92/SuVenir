import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type React from 'react';

type InputState = { users: number; pointer: boolean; dispose: () => void };
const documents = new WeakMap<Document, InputState>();

const modifierAndLockKeys = new Set([
  'Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'OS', 'Super', 'Hyper',
  'CapsLock', 'NumLock', 'ScrollLock', 'Fn', 'FnLock', 'Symbol', 'SymbolLock', 'Process', 'Dead', 'Unidentified',
]);
const nonTextInputTypes = new Set([
  'button', 'submit', 'reset', 'checkbox', 'radio', 'range', 'color', 'file', 'image', 'hidden',
]);
const keyboardNavigationAndActivationKeys = new Set([
  'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'Home', 'End', 'PageUp', 'PageDown',
  'Enter', ' ', 'Spacebar', 'Escape',
  'F6', 'F8', 'F10', 'ContextMenu',
]);

function isTextEditingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const element = target.closest('input,textarea,[contenteditable]');
  if (!element) return false;
  if (element.tagName === 'TEXTAREA') return true;
  if (element.tagName === 'INPUT') {
    const type = ((element as HTMLInputElement).type || 'text').toLowerCase();
    return !nonTextInputTypes.has(type);
  }
  if (element instanceof HTMLElement && element.isContentEditable) return true;
  const attr = element.getAttribute('contenteditable');
  return attr === '' || attr === 'true';
}

function isCompositeKeyboardNavigation(event: KeyboardEvent): boolean {
  if (event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) return true;
  if ((event.altKey || event.shiftKey) && !event.ctrlKey && !event.metaKey && event.key === 'F10') return true;
  return false;
}

export function shouldEnterKeyboardModality(event: KeyboardEvent): boolean {
  if (!event.isTrusted) return false;
  if (event.isComposing || event.keyCode === 229) return false;
  if (modifierAndLockKeys.has(event.key)) return false;
  if (!isTextEditingTarget(event.target) && isCompositeKeyboardNavigation(event)) return true;
  if (event.ctrlKey || event.altKey || event.metaKey) return false;
  if (event.key === 'Tab' || event.key === 'F6' || event.key === 'F8') return true;
  if (isTextEditingTarget(event.target)) return false;
  return keyboardNavigationAndActivationKeys.has(event.key);
}

export function shouldClearPointerFocus(event: KeyboardEvent): boolean {
  if (event.isComposing || event.keyCode === 229) return false;
  if (modifierAndLockKeys.has(event.key)) return false;
  if (isCompositeKeyboardNavigation(event)) return true;
  if (event.ctrlKey || event.altKey || event.metaKey) return false;
  return keyboardNavigationAndActivationKeys.has(event.key);
}

/** Keep pointer-derived focus separate from deliberate keyboard navigation. */
export function retainInputModality(doc: Document) {
  let state = documents.get(doc);
  if (!state) {
    const root = doc.documentElement;
    const previous = root.getAttribute('data-ui-input-modality');
    state = { users: 0, pointer: false, dispose: () => {} };
    const current = state;
    const update = (pointer: boolean) => {
      current.pointer = pointer;
      root.setAttribute('data-ui-input-modality', pointer ? 'pointer' : 'keyboard');
    };
    const pointer = (event: PointerEvent) => { if (event.isTrusted) update(true); };
    const keyboard = (event: KeyboardEvent) => { if (shouldEnterKeyboardModality(event)) update(false); };
    doc.addEventListener('pointerdown', pointer, true);
    doc.addEventListener('keydown', keyboard, true);
    update(false);
    current.dispose = () => {
      doc.removeEventListener('pointerdown', pointer, true);
      doc.removeEventListener('keydown', keyboard, true);
      if (previous === null) root.removeAttribute('data-ui-input-modality');
      else root.setAttribute('data-ui-input-modality', previous);
    };
    documents.set(doc, current);
  }
  state.users++;
  let retained = true;
  return () => {
    if (!retained) return;
    retained = false;
    if (--state.users === 0) {
      state.dispose();
      documents.delete(doc);
    }
  };
}

export function isPointerInteraction(doc: Document): boolean {
  return documents.get(doc)?.pointer ?? false;
}

export function usePointerFocus(disabled = false) {
  useLayoutEffect(() => (typeof document !== 'undefined' ? retainInputModality(document) : undefined), []);
  const [pointerFocus, setPointerFocus] = useState(false);
  const pointerDown = useRef(false);

  useEffect(() => {
    if (disabled) {
      pointerDown.current = false;
      setPointerFocus(false);
    }
  }, [disabled]);

  const onPointerDown = useCallback((event: React.PointerEvent<HTMLElement>) => {
    if (disabled) return;
    pointerDown.current = true;
    event.currentTarget.setAttribute('data-pointer-focus', '');
    setPointerFocus(true);
    const clear = () => { pointerDown.current = false; };
    const view = event.currentTarget.ownerDocument.defaultView;
    view?.addEventListener('pointerup', clear, { once: true, capture: true });
    view?.addEventListener('pointercancel', clear, { once: true, capture: true });
  }, [disabled]);

  const onFocus = useCallback((event: React.FocusEvent<HTMLElement>) => {
    if (disabled) return;
    if (pointerDown.current || isPointerInteraction(event.currentTarget.ownerDocument)) {
      event.currentTarget.setAttribute('data-pointer-focus', '');
      setPointerFocus(true);
    }
  }, [disabled]);

  const onKeyDown = useCallback((event: React.KeyboardEvent<HTMLElement>) => {
    if (shouldClearPointerFocus(event.nativeEvent)) {
      pointerDown.current = false;
      event.currentTarget.removeAttribute('data-pointer-focus');
      setPointerFocus(false);
    }
  }, []);

  const onBlur = useCallback((event: React.FocusEvent<HTMLElement>) => {
    pointerDown.current = false;
    if (event.currentTarget.ownerDocument.activeElement !== event.currentTarget) {
      event.currentTarget.removeAttribute('data-pointer-focus');
      setPointerFocus(false);
    }
  }, []);

  return { pointerFocus, setPointerFocus, onPointerDown, onFocus, onKeyDown, onBlur };
}
