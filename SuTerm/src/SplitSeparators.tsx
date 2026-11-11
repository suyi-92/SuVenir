import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { Button } from "@mono-ui/core";
import { SPLIT_GAP, type SplitDivider } from "./workspace";
import "./split-separators.css";

interface SplitSeparatorsProps {
  dividers: readonly SplitDivider[];
  onResize: (id: string, ratio: number) => void;
}

function SplitSeparator({ divider, onResize }: {
  divider: SplitDivider;
  onResize: SplitSeparatorsProps["onResize"];
}) {
  const drag = useRef<{ pointerId: number; offset: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const horizontal = divider.direction === "horizontal";
  const label = horizontal ? "左右分屏比例" : "上下分屏比例";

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
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    const available = (horizontal ? divider.bounds.width : divider.bounds.height) - SPLIT_GAP;
    drag.current = {
      pointerId: event.pointerId,
      offset: pointerPosition(event) - divider.ratio * available,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
  }

  function moveDrag(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointerId !== event.pointerId) return;
    const available = (horizontal ? divider.bounds.width : divider.bounds.height) - SPLIT_GAP;
    resize((pointerPosition(event) - drag.current.offset) / available);
  }

  function endDrag(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointerId !== event.pointerId) return;
    drag.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function adjustWithKeyboard(event: KeyboardEvent<HTMLDivElement>) {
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
        role="separator"
        tabIndex={0}
        aria-label={label}
        aria-orientation={horizontal ? "vertical" : "horizontal"}
        aria-valuemin={Math.round(divider.minRatio * 100)}
        aria-valuemax={Math.round(divider.maxRatio * 100)}
        aria-valuenow={Math.round(divider.ratio * 100)}
        aria-valuetext={`前面板 ${Math.round(divider.ratio * 100)}%`}
        title="拖动或使用方向键调整比例，双击均分"
        onPointerDown={startDrag}
        onPointerMove={moveDrag}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}
        onKeyDown={adjustWithKeyboard}
        onDoubleClick={() => resize(0.5)}
      />
      <div className="split-divider-controls" role="group" aria-label={`${label}调整`}>
        <Button size="sm" variant="secondary" aria-label={`${label}，缩小前面板`} onClick={() => resize(divider.ratio - 0.05)} disabled={divider.ratio <= divider.minRatio}>
          −
        </Button>
        <Button size="sm" variant="secondary" aria-label={`${label}，均分`} onClick={() => resize(0.5)}>
          均分
        </Button>
        <Button size="sm" variant="secondary" aria-label={`${label}，扩大前面板`} onClick={() => resize(divider.ratio + 0.05)} disabled={divider.ratio >= divider.maxRatio}>
          +
        </Button>
      </div>
    </div>
  );
}

export function SplitSeparators({ dividers, onResize }: SplitSeparatorsProps) {
  return dividers.map(divider => <SplitSeparator key={divider.id} divider={divider} onResize={onResize} />);
}
