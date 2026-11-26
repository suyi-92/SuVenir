import { useRef, useState, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { DropdownMenu, IconButton, type MenuItem } from "@sukit/primitives";
import type { PaneDropSide } from "./workspace";
import { dockingGuideLayouts, type PaneDockingGuideState, type PaneDragPreview, type TabReorderTarget } from "./use-pane-docking";
import "./pane-docking.css";

interface PaneSession { id: string; host: { name: string }; number: number }
export const paneDropPositions: readonly { side: PaneDropSide; label: string }[] = [
  { side: "left", label: "左侧" }, { side: "right", label: "右侧" },
  { side: "top", label: "上方" }, { side: "bottom", label: "下方" },
];

interface PaneDragHandleProps {
  actions?: MenuItem[];
  session: PaneSession;
  sessions: readonly PaneSession[];
  dragging: boolean;
  detachError: string | null;
  moveError: (targetId: string, side: PaneDropSide) => string | null;
  onStart: (event: PointerEvent<HTMLButtonElement>, onTap: () => void) => void;
  onDetach: () => void;
  onMove: (targetId: string, side: PaneDropSide) => void;
}

import { HORIZONTAL_GRIP_ICON } from "./HorizontalGripIcon";

export function PaneDragHandle({ session, sessions, actions = [], dragging, detachError, moveError, onStart, onDetach, onMove }: PaneDragHandleProps) {
  const [open, setOpen] = useState(false);
  const pendingPlacement = useRef<"detach" | { targetId: string; side: PaneDropSide } | null>(null);
  const items: MenuItem[] = open ? [
    ...actions,
    { id: "detach", label: "移至独立标签", disabled: Boolean(detachError), onSelect: () => { pendingPlacement.current = "detach"; } },
    ...sessions.filter(item => item.id !== session.id).flatMap(target => paneDropPositions.map(({ side, label }) => ({
      id: `${target.id}-${side}`,
      label: `放到 ${target.host.name} 会话 ${target.number} ${label}`,
      disabled: Boolean(moveError(target.id, side)),
      onSelect: () => { pendingPlacement.current = { targetId: target.id, side }; },
    }))),
  ] : [];
  return (
    <span className="pane-drag-handle" data-dragging={dragging || undefined} data-open={open || undefined}>
      <DropdownMenu
        align="center"
        open={open && !dragging}
        onOpenChange={next => {
          if (next) pendingPlacement.current = null;
          setOpen(next);
        }}
        items={items}
        trigger={
          <IconButton
            icon={HORIZONTAL_GRIP_ICON}
            size="sm"
            label={`拖动 ${session.host.name} 会话 ${session.number}`}
            aria-description="按住拖动到面板边缘或标签栏，点击可选择放置位置"
            onFocus={() => {
              const placement = pendingPlacement.current;
              pendingPlacement.current = null;
              if (placement === "detach") onDetach();
              else if (placement) onMove(placement.targetId, placement.side);
            }}
            onPointerDown={event => {
              event.currentTarget.setAttribute("data-pointer-focus", "");
              const wasOpen = open;
              setOpen(false);
              onStart(event, () => setOpen(!wasOpen));
            }}
          />
        }
      />
    </span>
  );
}

export function PaneDockingPreview({ preview, accent }: { preview: PaneDragPreview | null; accent?: string }) {
  const target = preview?.target;
  if (!target) return null;
  return createPortal(
    <div
      className="pane-drop-preview"
      data-side={target.side}
      data-valid={!target.error}
      data-target-session-id={target.side === "tab" ? undefined : target.sessionId}
      data-target-tab-id={target.side === "tab" ? target.tabId : undefined}
      data-placement={target.side === "tab" ? target.placement : undefined}
      data-guide-zone={target.side === "tab" ? undefined : target.guideZoneId}
      aria-hidden="true"
      style={{ left: target.rect.left, top: target.rect.top, width: target.rect.width, height: target.rect.height, color: accent }}
    />, document.body,
  );
}

export function PaneDockingGuide({ guide }: { guide: PaneDockingGuideState | null }) {
  if (!guide) return null;
  return createPortal(
    <div
      className="pane-docking-guide"
      role="group"
      aria-label="拖放分屏布局"
      style={{
        left: guide.viewport.left + guide.viewport.width / 2,
        top: guide.viewport.top + guide.viewport.height / 2,
        maxWidth: guide.viewport.width - 24,
      }}
    >
      {dockingGuideLayouts.map(layout => (
        <div className="pane-docking-layout" key={layout.id} data-layout={layout.id} data-direction={layout.direction}
          role="group" aria-label={layout.label}
          style={layout.direction === "horizontal"
            ? { gridTemplateColumns: `${layout.ratio}fr ${1 - layout.ratio}fr` }
            : { gridTemplateRows: `${layout.ratio}fr ${1 - layout.ratio}fr` }}>
          {layout.sides.map(side => {
            const id = `${layout.id}-${side}`;
            const zone = guide.zones.find(item => item.id === id)!;
            const label = paneDropPositions.find(item => item.side === side)!.label;
            return <div
              className="pane-docking-zone"
              key={side}
              role="img"
              aria-label={`${layout.label}，${label}`}
              aria-description={zone.error ?? "松开放置到此区域"}
              data-dock-guide-zone={id}
              data-active={guide.activeZoneId === id || undefined}
              data-disabled={Boolean(zone.error) || undefined}
            />;
          })}
        </div>
      ))}
    </div>, document.body,
  );
}

export function TabReorderIndicator({ target }: { target: TabReorderTarget | null }) {
  if (!target) return null;
  return createPortal(
    <div className="tab-reorder-indicator" data-placement={target.placement} data-target-tab-id={target.tabId}
      style={{ left: target.rect.left, top: target.rect.top, width: target.rect.width, height: target.rect.height }} />,
    document.body,
  );
}
