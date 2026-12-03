import { useCallback, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react';

type Point = { x: number; y: number };
type Size = { width: number; height: number };
type Bounds = { left: number; right: number; top: number; bottom: number };
const interactive = 'button,a[href],input,textarea,select,label,[contenteditable]:not([contenteditable="false"]),[tabindex],[role="button"]';
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function useDialogDrag(open: boolean, enabled: boolean) {
  const [panel, bind] = useState<HTMLDivElement | null>(null);
  const offset = useRef<Point>({ x: 0, y: 0 });
  const size = useRef<Size>({ width: 0, height: 0 });
  const operation = useRef<{ stop: () => void } | null>(null);
  const latest = useRef({ open, enabled });
  latest.current = { open, enabled };
  const stop = useCallback(() => operation.current?.stop(), []);

  const bounds = useCallback((): Bounds | null => {
    if (!panel) return null;
    const win = panel.ownerDocument.defaultView;
    if (!win) return null;
    const viewport = win.visualViewport;
    const style = win.getComputedStyle(panel);
    const width = panel.offsetWidth;
    const height = panel.offsetHeight;
    const baseX = parseFloat(style.left) - width / 2;
    const baseY = parseFloat(style.top) - height / 2;
    const left = viewport?.offsetLeft ?? 0;
    const top = viewport?.offsetTop ?? 0;
    const visibleWidth = viewport?.width ?? win.innerWidth;
    const visibleHeight = viewport?.height ?? win.innerHeight;
    const gapX = Math.min(12, Math.max(0, (visibleWidth - width) / 2));
    const gapY = Math.min(12, Math.max(0, (visibleHeight - height) / 2));
    return {
      left: left + gapX - baseX,
      right: Math.max(left + gapX, left + visibleWidth - gapX - width) - baseX,
      top: top + gapY - baseY,
      bottom: Math.max(top + gapY, top + visibleHeight - gapY - height) - baseY,
    };
  }, [panel]);

  const move = useCallback((point: Point, limits: Bounds | null) => {
    if (!panel || !limits) return;
    offset.current = {
      x: clamp(point.x, limits.left, limits.right),
      y: clamp(point.y, limits.top, limits.bottom),
    };
    panel.style.setProperty('--sk-dialog-drag-x', `${offset.current.x}px`);
    panel.style.setProperty('--sk-dialog-drag-y', `${offset.current.y}px`);
  }, [panel]);

  useLayoutEffect(() => {
    stop();
    if (!panel) {
      size.current = { width: 0, height: 0 };
      return;
    }
    if (!enabled) {
      offset.current = { x: 0, y: 0 };
      size.current = { width: 0, height: 0 };
      panel.style.removeProperty('--sk-dialog-drag-x');
      panel.style.removeProperty('--sk-dialog-drag-y');
      return;
    }
    if (!open) {
      size.current = { width: 0, height: 0 };
      return;
    }
    size.current = { width: panel.offsetWidth, height: panel.offsetHeight };
    move({ x: 0, y: 0 }, bounds());
    const win = panel.ownerDocument.defaultView;
    if (!win) return;
    const onPanelResize = () => {
      const width = panel.offsetWidth;
      const height = panel.offsetHeight;
      const prev = size.current;
      size.current = { width, height };
      if (prev.width > 0 && prev.height > 0 && (width !== prev.width || height !== prev.height)) {
        stop();
        move(
          {
            x: offset.current.x + (width - prev.width) / 2,
            y: offset.current.y + (height - prev.height) / 2,
          },
          bounds(),
        );
      }
    };
    const onViewportResize = () => {
      stop();
      size.current = { width: panel.offsetWidth, height: panel.offsetHeight };
      move(offset.current, bounds());
    };
    const observer = new ResizeObserver(onPanelResize);
    observer.observe(panel);
    win.addEventListener('resize', onViewportResize);
    win.visualViewport?.addEventListener('resize', onViewportResize);
    win.visualViewport?.addEventListener('scroll', onViewportResize);
    return () => {
      stop();
      observer.disconnect();
      win.removeEventListener('resize', onViewportResize);
      win.visualViewport?.removeEventListener('resize', onViewportResize);
      win.visualViewport?.removeEventListener('scroll', onViewportResize);
    };
  }, [panel, open, enabled, stop, move, bounds]);

  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (!panel || !latest.current.open || !latest.current.enabled || event.defaultPrevented || !event.isPrimary || event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (!(event.target instanceof Element)) return;
    const control = event.target.closest(interactive);
    if (control && event.currentTarget.contains(control)) return;
    const limits = bounds();
    if (!limits) return;
    event.preventDefault();
    stop();
    const handle = event.currentTarget;
    const doc = handle.ownerDocument;
    const win = doc.defaultView;
    const pointerId = event.pointerId;
    const start = { x: event.clientX, y: event.clientY };
    const origin = { ...offset.current };
    const current = {
      stop: () => {
        if (operation.current !== current) return;
        operation.current = null;
        doc.removeEventListener('pointermove', pointerMove);
        doc.removeEventListener('pointerup', pointerEnd);
        doc.removeEventListener('pointercancel', pointerEnd);
        handle.removeEventListener('lostpointercapture', pointerEnd);
        win?.removeEventListener('blur', current.stop);
        delete panel.dataset.dragging;
        if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
      },
    };
    const pointerMove = (next: PointerEvent) => {
      if (operation.current !== current || next.pointerId !== pointerId) return;
      if (!latest.current.open || !latest.current.enabled || (next.buttons & 1) === 0) {
        current.stop();
        return;
      }
      if (next.cancelable) next.preventDefault();
      move({ x: origin.x + next.clientX - start.x, y: origin.y + next.clientY - start.y }, limits);
    };
    const pointerEnd = (next: PointerEvent) => {
      if (next.pointerId === pointerId) current.stop();
    };
    operation.current = current;
    panel.dataset.dragging = 'true';
    doc.addEventListener('pointermove', pointerMove, { passive: false });
    doc.addEventListener('pointerup', pointerEnd);
    doc.addEventListener('pointercancel', pointerEnd);
    handle.addEventListener('lostpointercapture', pointerEnd);
    win?.addEventListener('blur', current.stop);
    try {
      handle.setPointerCapture(pointerId);
    } catch {
      // Document listeners handle cleanup
    }
  };

  const onDoubleClick = (event: ReactMouseEvent<HTMLElement>) => {
    if (!latest.current.open || !latest.current.enabled || event.button !== 0 || !(event.target instanceof Element)) return;
    const control = event.target.closest(interactive);
    if (control && event.currentTarget.contains(control)) return;
    event.preventDefault();
    stop();
    if (panel) size.current = { width: panel.offsetWidth, height: panel.offsetHeight };
    move({ x: 0, y: 0 }, bounds());
  };

  return { bind, onPointerDown, onDoubleClick };
}
