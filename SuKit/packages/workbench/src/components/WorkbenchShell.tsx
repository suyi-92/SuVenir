import React from 'react';
import { cx } from '@sukit/primitives';

export interface WorkbenchShellProps extends React.HTMLAttributes<HTMLDivElement> {
  titlebar?: React.ReactNode;
  sidebar?: React.ReactNode;
  sidebarWidth?: number;
  sidebarOpen?: boolean;
  sidebarResizable?: boolean;
  sidebarMinWidth?: number;
  sidebarMaxWidth?: number;
  defaultSidebarWidth?: number;
  onSidebarWidthChange?: (width: number) => void;
  inspector?: React.ReactNode;
  inspectorWidth?: number;
  inspectorOpen?: boolean;
  inspectorResizable?: boolean;
  inspectorMinWidth?: number;
  inspectorMaxWidth?: number;
  defaultInspectorWidth?: number;
  onInspectorWidthChange?: (width: number) => void;
  minMainWidth?: number;
  statusbar?: React.ReactNode;
  children: React.ReactNode;
}

function clampWidth(value: number, min: number, max: number): number {
  return Math.round(Math.max(min, Math.min(max, value)));
}

function ResizeHandle({
  side,
  value,
  min,
  max,
  defaultValue,
  ariaLabel,
  onChange,
}: {
  side: 'sidebar' | 'inspector';
  value: number;
  min: number;
  max: number;
  defaultValue: number;
  ariaLabel: string;
  onChange: (next: number) => void;
}) {
  const [dragging, setDragging] = React.useState(false);
  const dragRef = React.useRef<{ startX: number; startWidth: number } | null>(null);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { startX: e.clientX, startWidth: value };
    setDragging(true);
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const state = dragRef.current;
    if (!state) return;
    const delta = e.clientX - state.startX;
    const raw = side === 'sidebar' ? state.startWidth + delta : state.startWidth - delta;
    onChange(clampWidth(raw, min, max));
  };

  const endDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    setDragging(false);
    document.body.style.userSelect = '';
    document.body.style.cursor = '';
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 24 : 12;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      onChange(clampWidth(side === 'sidebar' ? value - step : value + step, min, max));
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      onChange(clampWidth(side === 'sidebar' ? value + step : value - step, min, max));
    } else if (e.key === 'Home') {
      e.preventDefault();
      onChange(min);
    } else if (e.key === 'End') {
      e.preventDefault();
      onChange(max);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onChange(clampWidth(defaultValue, min, max));
    }
  };

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={ariaLabel}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      data-side={side}
      data-dragging={dragging ? 'true' : undefined}
      className="sk-wb-resizer"
      title="拖动调整宽度，双击复位"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onDoubleClick={() => onChange(clampWidth(defaultValue, min, max))}
      onKeyDown={handleKeyDown}
    />
  );
}

export function WorkbenchShell({
  titlebar,
  sidebar,
  sidebarWidth = 260,
  sidebarOpen = true,
  sidebarResizable = false,
  sidebarMinWidth = 170,
  sidebarMaxWidth = 420,
  defaultSidebarWidth,
  onSidebarWidthChange,
  inspector,
  inspectorWidth = 360,
  inspectorOpen = false,
  inspectorResizable = false,
  inspectorMinWidth = 280,
  inspectorMaxWidth = 760,
  defaultInspectorWidth,
  onInspectorWidthChange,
  minMainWidth = 280,
  statusbar,
  className,
  children,
  ...rest
}: WorkbenchShellProps) {
  const bodyRef = React.useRef<HTMLDivElement | null>(null);
  const [bodyWidth, setBodyWidth] = React.useState(0);
  const [innerSidebarW, setInnerSidebarW] = React.useState(sidebarWidth);
  const [innerInspectorW, setInnerInspectorW] = React.useState(inspectorWidth);

  React.useEffect(() => {
    setInnerSidebarW(sidebarWidth);
  }, [sidebarWidth]);

  React.useEffect(() => {
    setInnerInspectorW(inspectorWidth);
  }, [inspectorWidth]);

  React.useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const sync = () => setBodyWidth(el.clientWidth);
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const resolvedSidebarW = onSidebarWidthChange ? sidebarWidth : innerSidebarW;
  const resolvedInspectorW = onInspectorWidthChange ? inspectorWidth : innerInspectorW;

  const hasSidebar = Boolean(sidebar && sidebarOpen);
  const hasInspector = Boolean(inspector && inspectorOpen);

  const dynamicSidebarMax =
    bodyWidth > 0
      ? Math.max(
          sidebarMinWidth,
          Math.min(
            sidebarMaxWidth,
            bodyWidth - minMainWidth - (hasInspector ? inspectorMinWidth : 0),
          ),
        )
      : sidebarMaxWidth;
  const effectiveSidebarW = hasSidebar ? clampWidth(resolvedSidebarW, sidebarMinWidth, dynamicSidebarMax) : 0;

  const dynamicInspectorMax =
    bodyWidth > 0
      ? Math.max(
          inspectorMinWidth,
          Math.min(
            inspectorMaxWidth,
            bodyWidth - minMainWidth - (hasSidebar ? effectiveSidebarW : 0),
          ),
        )
      : inspectorMaxWidth;
  const effectiveInspectorW = hasInspector
    ? clampWidth(resolvedInspectorW, inspectorMinWidth, dynamicInspectorMax)
    : 0;

  const updateSidebarW = React.useCallback(
    (next: number) => {
      if (onSidebarWidthChange) onSidebarWidthChange(next);
      else setInnerSidebarW(next);
    },
    [onSidebarWidthChange],
  );

  const updateInspectorW = React.useCallback(
    (next: number) => {
      if (onInspectorWidthChange) onInspectorWidthChange(next);
      else setInnerInspectorW(next);
    },
    [onInspectorWidthChange],
  );

  return (
    <div className={cx('sk-wb-shell', className)} {...rest}>
      {titlebar ? <div className="sk-wb-titlebar-slot">{titlebar}</div> : null}
      <div ref={bodyRef} className="sk-wb-body">
        {hasSidebar ? (
          <aside className="sk-wb-sidebar" style={{ width: effectiveSidebarW }}>
            {sidebar}
            {sidebarResizable ? (
              <ResizeHandle
                side="sidebar"
                value={effectiveSidebarW}
                min={sidebarMinWidth}
                max={dynamicSidebarMax}
                defaultValue={defaultSidebarWidth ?? 224}
                ariaLabel="调整左侧栏宽度"
                onChange={updateSidebarW}
              />
            ) : null}
          </aside>
        ) : null}
        <main className="sk-wb-main">{children}</main>
        {hasInspector ? (
          <aside className="sk-wb-inspector" style={{ width: effectiveInspectorW }}>
            {inspectorResizable ? (
              <ResizeHandle
                side="inspector"
                value={effectiveInspectorW}
                min={inspectorMinWidth}
                max={dynamicInspectorMax}
                defaultValue={defaultInspectorWidth ?? 480}
                ariaLabel="调整右侧编辑栏宽度"
                onChange={updateInspectorW}
              />
            ) : null}
            {inspector}
          </aside>
        ) : null}
      </div>
      {statusbar ? <footer className="sk-wb-statusbar">{statusbar}</footer> : null}
    </div>
  );
}
