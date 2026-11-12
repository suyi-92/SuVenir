import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { SPLIT_GAP, type SplitDivider } from "./workspace";
import "./split-separators.css";

interface SplitSeparatorsProps {
  dividers: readonly SplitDivider[];
  onResize: (id: string, ratio: number) => void;
  onResizingChange: (resizing: boolean) => void;
}

function SplitSeparator({ divider, onResize, onResizingChange }: {
  divider: SplitDivider;
  onResize: SplitSeparatorsProps["onResize"];
  onResizingChange: SplitSeparatorsProps["onResizingChange"];
}) {
  const drag = useRef<{ pointerId: number; offset: number } | null>(null);
  const element = useRef<HTMLDivElement>(null);
  const resizingCallback = useRef(onResizingChange);
  resizingCallback.current = onResizingChange;
  const [dragging, setDragging] = useState(false);
  const [pointerFocus, setPointerFocus] = useState(false);
  const horizontal = divider.direction === "horizontal";
  const label = horizontal ? "左右分屏比例" : "上下分屏比例";

  function stopDrag() {
    const current = drag.current;
    if (!current) return;
    drag.current = null;
    setDragging(false);
    resizingCallback.current(false);
    document.documentElement.removeAttribute("data-split-resizing");
    if (element.current?.hasPointerCapture(current.pointerId)) {
      element.current.releasePointerCapture(current.pointerId);
    }
  }

  useEffect(() => {
    function visibility() { if (document.hidden) stopDrag(); }
    function escape(event: globalThis.KeyboardEvent) {
      if (!drag.current || event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      stopDrag();
    }
    window.addEventListener("blur", stopDrag);
    document.addEventListener("visibilitychange", visibility);
    document.addEventListener("keydown", escape, true);
    return () => {
      window.removeEventListener("blur", stopDrag);
      document.removeEventListener("visibilitychange", visibility);
      document.removeEventListener("keydown", escape, true);
      stopDrag();
    };
  }, []);

  function resize(ratio: number) {
    onResize(divider.id, Math.max(divider.minRatio, Math.min(divider.maxRatio, ratio)));
  }

  function pointerPosition(event: PointerEvent<HTMLDivElement>) {
    const stage = event.currentTarget.parentElement!.parentElement!;
    const rect = stage.getBoundingClientRect();
    return horizontal
      ? event.clientX - rect.left + stage.scrollLeft - divider.bounds.x
      : event.clientY - rect.top + stage.scrollTop - divider.bounds.y;
  }

  function startDrag(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    setPointerFocus(true);
    event.currentTarget.focus({ preventScroll: true });
    const available = (horizontal ? divider.bounds.width : divider.bounds.height) - SPLIT_GAP;
    drag.current = {
      pointerId: event.pointerId,
      offset: pointerPosition(event) - divider.ratio * available,
    };
    resizingCallback.current(true);
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      stopDrag();
      return;
    }
    document.documentElement.dataset.splitResizing = divider.direction;
    setDragging(true);
  }

  function moveDrag(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointerId !== event.pointerId) return;
    if ((event.buttons & 1) === 0) { stopDrag(); return; }
    const available = (horizontal ? divider.bounds.width : divider.bounds.height) - SPLIT_GAP;
    resize((pointerPosition(event) - drag.current.offset) / available);
  }

  function endDrag(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointerId !== event.pointerId) return;
    stopDrag();
  }

  function adjustWithKeyboard(event: KeyboardEvent<HTMLDivElement>) {
    setPointerFocus(false);
    let ratio: number;
    switch (event.key) {
      case horizontal ? "ArrowLeft" : "ArrowUp": ratio = divider.ratio - 0.05; break;
      case horizontal ? "ArrowRight" : "ArrowDown": ratio = divider.ratio + 0.05; break;
      case "Home": ratio = divider.minRatio; break;
      case "End": ratio = divider.maxRatio; break;
      default: return;
    }
    event.preventDefault();
    resize(ratio);
  }

  return (
    <div
      className="split-divider-shell"
      data-direction={divider.direction}
      data-dragging={dragging || undefined}
      style={{ left: divider.x, top: divider.y, width: divider.width, height: divider.height }}
    >
      <div
        className="split-divider"
        ref={element}
        data-pointer-focus={pointerFocus || undefined}
        role="separator"
        tabIndex={0}
        aria-label={label}
        aria-orientation={horizontal ? "vertical" : "horizontal"}
        aria-valuemin={Math.round(divider.minRatio * 100)}
        aria-valuemax={Math.round(divider.maxRatio * 100)}
        aria-valuenow={Math.round(divider.ratio * 100)}
        aria-valuetext={`前面板 ${Math.round(divider.ratio * 100)}%`}
        onPointerDown={startDrag}
        onPointerMove={moveDrag}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}
        onKeyDown={adjustWithKeyboard}
        onBlur={() => setPointerFocus(false)}
        onDoubleClick={() => resize(0.5)}
      />
    </div>
  );
}

export function SplitSeparators({ dividers, onResize, onResizingChange }: SplitSeparatorsProps) {
  return dividers.map(divider => <SplitSeparator key={divider.id} divider={divider} onResize={onResize} onResizingChange={onResizingChange} />);
}
