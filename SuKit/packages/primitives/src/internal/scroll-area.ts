import { useCallback, useRef, type RefObject } from 'react';

interface ScrollController {
  retain: () => () => void;
  stop: (node: HTMLElement) => void;
}
const controllers = new WeakMap<Document, ScrollController>();
const bindings = new WeakMap<HTMLElement, { users: number; authored: boolean }>();

function isScrollbarPoint(node: HTMLElement, x: number, y: number): boolean {
  const doc = node.ownerDocument;
  const view = doc.defaultView;
  if (!view) return false;
  const style = view.getComputedStyle(node);
  const root = node === doc.scrollingElement;
  const vertical = node.scrollHeight > node.clientHeight && (root ? !/^(hidden|clip)$/.test(style.overflowY) : /^(auto|scroll|overlay)$/.test(style.overflowY));
  const horizontal = node.scrollWidth > node.clientWidth && (root ? !/^(hidden|clip)$/.test(style.overflowX) : /^(auto|scroll|overlay)$/.test(style.overflowX));
  const rtl = style.direction === 'rtl';
  if (root) {
    const width = view.innerWidth;
    const height = view.innerHeight;
    const gutterX = Math.max(0, width - doc.documentElement.clientWidth);
    const gutterY = Math.max(0, height - doc.documentElement.clientHeight);
    return (
      (vertical && gutterX > 0 && y >= 0 && y < height - gutterY && (rtl ? x >= 0 && x < gutterX : x >= width - gutterX && x < width)) ||
      (horizontal && gutterY > 0 && y >= height - gutterY && y < height && x >= (rtl ? gutterX : 0) && x < (rtl ? width : width - gutterX))
    );
  }
  const rect = node.getBoundingClientRect();
  if (node.offsetWidth <= 0 || node.offsetHeight <= 0 || rect.width <= 0 || rect.height <= 0) return false;
  const localX = ((x - rect.left) * node.offsetWidth) / rect.width;
  const localY = ((y - rect.top) * node.offsetHeight) / rect.height;
  const left = parseFloat(style.borderLeftWidth) || 0;
  const right = node.offsetWidth - (parseFloat(style.borderRightWidth) || 0);
  const top = parseFloat(style.borderTopWidth) || 0;
  const bottom = node.offsetHeight - (parseFloat(style.borderBottomWidth) || 0);
  const contentLeft = node.clientLeft;
  const contentRight = contentLeft + node.clientWidth;
  const contentBottom = node.clientTop + node.clientHeight;
  return (
    (vertical && localY >= top && localY < contentBottom && (rtl ? contentLeft > left && localX >= left && localX < contentLeft : contentRight < right && localX >= contentRight && localX < right)) ||
    (horizontal && contentBottom < bottom && localY >= contentBottom && localY < bottom && localX >= contentLeft && localX < contentRight)
  );
}

function controllerFor(doc: Document): ScrollController {
  const existing = controllers.get(doc);
  if (existing) return existing;
  const view = doc.defaultView;
  const idle = new Map<HTMLElement, number>();
  let hovered: HTMLElement | null = null;
  let dragging: { node: HTMLElement; pointerId: number } | null = null;
  let observing = false;
  const observer = view
    ? new view.MutationObserver(() => {
        for (const node of idle.keys()) if (!node.isConnected) stop(node);
        if (hovered && !hovered.isConnected) stop(hovered);
        if (dragging && !dragging.node.isConnected) stop(dragging.node);
      })
    : null;
  let users = 0;
  const observe = () => {
    const needed = idle.size > 0 || hovered !== null || dragging !== null;
    if (needed && !observing) {
      observer?.observe(doc, { subtree: true, childList: true });
      observing = true;
    } else if (!needed && observing) {
      observer?.disconnect();
      observing = false;
    }
  };
  const hover = (node: HTMLElement | null) => {
    if (hovered === node) return;
    hovered?.removeAttribute('data-scrollbar-hover');
    hovered = node;
    hovered?.setAttribute('data-scrollbar-hover', 'true');
    observe();
  };
  const drag = (next: { node: HTMLElement; pointerId: number } | null) => {
    dragging?.node.removeAttribute('data-scrollbar-dragging');
    dragging = next;
    dragging?.node.setAttribute('data-scrollbar-dragging', 'true');
    observe();
  };
  const stopScroll = (node: HTMLElement) => {
    const timer = idle.get(node);
    if (timer !== undefined) view?.clearTimeout(timer);
    idle.delete(node);
    node.removeAttribute('data-scrolling');
    observe();
  };
  const stop = (node: HTMLElement) => {
    stopScroll(node);
    if (hovered === node) hover(null);
    if (dragging?.node === node) drag(null);
  };
  const hit = (event: PointerEvent) => {
    if (!view) return null;
    for (const target of event.composedPath()) {
      if (target instanceof view.HTMLElement && target.classList.contains('sk-scroll') && isScrollbarPoint(target, event.clientX, event.clientY)) {
        return target;
      }
    }
    return null;
  };
  const move = (event: PointerEvent) => { if (event.pointerType !== 'touch') hover(hit(event)); };
  const down = (event: PointerEvent) => {
    if (event.pointerType === 'touch' || event.button !== 0 || !event.isPrimary) return;
    const node = hit(event);
    hover(node);
    if (node) drag({ node, pointerId: event.pointerId });
  };
  const up = (event: PointerEvent) => {
    if (dragging?.pointerId === event.pointerId) drag(null);
    if (event.pointerType !== 'touch') hover(hit(event));
  };
  const cancel = (event: PointerEvent) => {
    if (dragging?.pointerId === event.pointerId) drag(null);
    hover(null);
  };
  const out = (event: PointerEvent) => { if (event.relatedTarget === null) hover(null); };
  const reset = () => {
    hover(null);
    drag(null);
    for (const node of idle.keys()) stopScroll(node);
  };
  const scroll = (event: Event) => {
    const node = event.target === doc ? doc.scrollingElement : event.target;
    if (!view || !(node instanceof view.HTMLElement) || !node.classList.contains('sk-scroll')) return;
    const timer = idle.get(node);
    if (timer !== undefined) view.clearTimeout(timer);
    node.setAttribute('data-scrolling', 'true');
    idle.set(node, view.setTimeout(() => stopScroll(node), 500));
    observe();
  };
  const controller: ScrollController = {
    stop,
    retain: () => {
      if (users++ === 0) {
        doc.addEventListener('scroll', scroll, { capture: true, passive: true });
        doc.addEventListener('pointermove', move, { capture: true, passive: true });
        doc.addEventListener('pointerdown', down, { capture: true, passive: true });
        doc.addEventListener('pointerup', up, { capture: true, passive: true });
        doc.addEventListener('pointercancel', cancel, { capture: true, passive: true });
        doc.addEventListener('pointerout', out, { capture: true, passive: true });
        view?.addEventListener('blur', reset);
        view?.addEventListener('resize', reset);
      }
      let retained = true;
      return () => {
        if (!retained) return;
        retained = false;
        if (--users === 0) {
          doc.removeEventListener('scroll', scroll, true);
          doc.removeEventListener('pointermove', move, true);
          doc.removeEventListener('pointerdown', down, true);
          doc.removeEventListener('pointerup', up, true);
          doc.removeEventListener('pointercancel', cancel, true);
          doc.removeEventListener('pointerout', out, true);
          view?.removeEventListener('blur', reset);
          view?.removeEventListener('resize', reset);
          reset();
          controllers.delete(doc);
        }
      };
    },
  };
  controllers.set(doc, controller);
  return controller;
}

export function retainScrollAreas(doc: Document) {
  return controllerFor(doc).retain();
}

export function bindScrollArea(node: HTMLElement) {
  const controller = controllerFor(node.ownerDocument);
  const release = controller.retain();
  const binding = bindings.get(node) ?? { users: 0, authored: node.classList.contains('sk-scroll') };
  binding.users++;
  bindings.set(node, binding);
  node.classList.add('sk-scroll');
  let bound = true;
  return () => {
    if (!bound) return;
    bound = false;
    if (--binding.users === 0) {
      controller.stop(node);
      if (!binding.authored) node.classList.remove('sk-scroll');
      bindings.delete(node);
    }
    release();
  };
}

export function useScrollArea<T extends HTMLElement>(target?: RefObject<T | null>) {
  const current = useRef<T | null>(null);
  const cleanup = useRef<(() => void) | undefined>(undefined);
  return useCallback((node: T | null) => {
    if (current.current === node) return;
    cleanup.current?.();
    cleanup.current = undefined;
    current.current = node;
    if (target) target.current = node;
    if (node) cleanup.current = bindScrollArea(node);
  }, [target]);
}
