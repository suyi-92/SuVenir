import { useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent } from "react";

export const assistantMinimumWidth = 280;
export const assistantDefaultWidth = 400;
export const assistantMaximumWidth = 640;

export function AssistantResizeHandle({ width, maximum, onWidthChange, onResizingChange }: {
  width: number;
  maximum: number;
  onWidthChange(width: number): void;
  onResizingChange(resizing: boolean): void;
}) {
  const handle = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointer: number; x: number; width: number } | null>(null);
  const resizing = useRef(onResizingChange);
  resizing.current = onResizingChange;

  function finish() {
    const active = drag.current;
    if (!active) return;
    drag.current = null;
    const element = handle.current;
    if (element) {
      delete element.dataset.resizing;
      if (element.hasPointerCapture(active.pointer)) element.releasePointerCapture(active.pointer);
    }
    resizing.current(false);
  }

  useLayoutEffect(() => {
    function escape(event: globalThis.KeyboardEvent) {
      if (event.key !== "Escape" || !drag.current) return;
      event.preventDefault();
      event.stopPropagation();
      finish();
    }
    function visibility() { if (document.hidden) finish(); }
    window.addEventListener("keydown", escape, true);
    window.addEventListener("blur", finish);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", finish);
      document.removeEventListener("visibilitychange", visibility);
      finish();
    };
  }, []);

  function update(next: number) {
    onWidthChange(Math.min(maximum, Math.max(assistantMinimumWidth, Math.round(next))));
  }

  function start(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0 || drag.current) return;
    drag.current = { pointer: event.pointerId, x: event.clientX, width };
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.dataset.resizing = "true";
    resizing.current(true);
    event.preventDefault();
  }

  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    const step = event.shiftKey ? 48 : 16;
    const next = { ArrowLeft: width + step, ArrowRight: width - step, Home: assistantMinimumWidth, End: maximum }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    update(next);
  }

  return <div ref={handle} className="sidebar-resizer assistant-resizer" role="separator" aria-orientation="vertical"
    aria-label="调整 AI 助手宽度" aria-controls="ai-assistant-panel" aria-valuemin={assistantMinimumWidth}
    aria-valuemax={maximum} aria-valuenow={width} aria-valuetext={width + " 像素"} tabIndex={0}
    onKeyDown={keyboard} onPointerDown={start} onPointerMove={event => {
      const active = drag.current;
      if (active?.pointer === event.pointerId) update(active.width + active.x - event.clientX);
    }} onPointerUp={event => { if (drag.current?.pointer === event.pointerId) finish(); }}
    onPointerCancel={finish} onLostPointerCapture={finish} onDoubleClick={() => onWidthChange(assistantDefaultWidth)} />;
}
