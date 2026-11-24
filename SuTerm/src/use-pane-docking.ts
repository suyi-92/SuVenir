import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { PaneDropSide } from "./workspace";

export interface DropRect {
  left: number;
  top: number;
  width: number;
  height: number;
}
interface DropArea {
  rect: DropRect;
  error: string | null;
}
export type PaneDropTarget = DropArea & (
  | { side: "tab"; tabId: string; placement: "before" | "after" }
  | { side: PaneDropSide; sessionId: string; splitRatio?: number; guideZoneId?: string }
);
export const dockingGuideLayouts: readonly {
  id: string;
  label: string;
  direction: "horizontal" | "vertical";
  ratio: number;
  sides: readonly [PaneDropSide, PaneDropSide];
}[] = [
  { id: "columns", label: "左右均分", direction: "horizontal", ratio: 0.5, sides: ["left", "right"] },
  { id: "wide-left", label: "左宽右窄", direction: "horizontal", ratio: 2 / 3, sides: ["left", "right"] },
  { id: "wide-right", label: "左窄右宽", direction: "horizontal", ratio: 1 / 3, sides: ["left", "right"] },
  { id: "rows", label: "上下均分", direction: "vertical", ratio: 0.5, sides: ["top", "bottom"] },
];
interface GuideZone {
  id: string;
  side: PaneDropSide;
  splitRatio: number;
  error: string | null;
  target: PaneDropTarget | null;
}
export interface PaneDockingGuideState {
  viewport: DropRect;
  zones: readonly GuideZone[];
  activeZoneId: string | null;
}
export interface TabReorderTarget extends DropArea {
  side: "reorder";
  tabId: string;
  placement: "before" | "after";
}
type DropTarget = PaneDropTarget | TabReorderTarget;
interface DockingOptions {
  activeTabId: string | null;
  activeSessionId: string | null;
  layoutVersion: unknown;
  width: number;
  height: number;
  sessionIds: readonly string[];
  tabIds: readonly string[];
  detachError: (sourceId: string) => string | null;
  moveError: (sourceId: string, targetId: string, side: PaneDropSide, splitRatio?: number) => string | null;
  onDetach: (sourceId: string, targetTabId?: string, placement?: "before" | "after") => string | null;
  onMove: (sourceId: string, targetId: string, side: PaneDropSide, splitRatio?: number) => string | null;
  tabMoveError: (tabId: string, targetId: string, side: PaneDropSide, splitRatio?: number) => string | null;
  onDockTab: (tabId: string, targetId: string, side: PaneDropSide, splitRatio?: number) => string | null;
  placementRect: (kind: "pane" | "tab", sourceId: string, targetId: string, side: PaneDropSide, splitRatio: number) => DropRect | null;
  canReorder: (sourceId: string, targetId: string, placement: "before" | "after") => boolean;
  onReorder: (sourceId: string, targetId: string, placement: "before" | "after") => void;
  onPreviewTab: (tabId: string) => void;
  onFocus: (sessionId: string) => void;
  onFocusTab: (tabId: string, pointerOrigin?: boolean) => void;
  onError: (error: string) => void;
}
interface PointerDrag {
  kind: "pane" | "tab";
  pointerId: number;
  sourceId: string;
  tabId: string | null;
  startX: number;
  startY: number;
  x: number;
  y: number;
  active: boolean;
  onTap: () => void;
}
export interface PaneDragPreview {
  kind: "pane" | "tab";
  sourceId: string;
  target: PaneDropTarget | null;
}
interface DragPreview {
  kind: "pane" | "tab";
  sourceId: string;
  target: DropTarget | null;
  guide: PaneDockingGuideState | null;
}

export function usePaneDocking(options: DockingOptions) {
  const latest = useRef(options);
  latest.current = options;
  const pointer = useRef<PointerDrag | null>(null);
  const cancel = useRef<(focus?: boolean) => void>(() => undefined);
  const refreshPreview = useRef<() => void>(() => undefined);
  const [preview, setPreview] = useState<DragPreview | null>(null);

  useEffect(() => {
    const root = document.documentElement;
    let hoverTab: string | null = null;
    let hoverTimer: ReturnType<typeof setTimeout> | undefined;
    let scrollFrame: number | undefined;

    function clearHover() {
      clearTimeout(hoverTimer);
      hoverTimer = undefined;
      hoverTab = null;
    }

    function tabTarget(strip: HTMLElement, drag: PointerDrag): DropTarget | null {
      const tabs = Array.from(strip.querySelectorAll<HTMLElement>("[data-dock-tab-id]"))
        .filter(tab => !tab.hidden && (drag.kind !== "tab" || tab.dataset.dockTabId !== drag.sourceId)
          && latest.current.tabIds.includes(tab.dataset.dockTabId!));
      const before = tabs.find(tab => {
        const rect = tab.getBoundingClientRect();
        return drag.x < rect.left + rect.width / 2;
      });
      const target = before ?? tabs[tabs.length - 1];
      if (!target) return null;
      const placement = before ? "before" : "after";
      const tabId = target.dataset.dockTabId!;
      if (drag.kind === "tab" && !latest.current.canReorder(drag.sourceId, tabId, placement)) return null;
      const rect = target.getBoundingClientRect();
      const list = strip.querySelector<HTMLElement>(".session-tabs")!.getBoundingClientRect();
      const left = Math.max(list.left, Math.min(list.right - 2, placement === "before" ? rect.left - 2 : rect.right + 1));
      const marker = { left, top: rect.top + 3, width: 2, height: rect.height - 6 };
      return drag.kind === "tab"
        ? { side: "reorder", tabId, placement, error: null, rect: marker }
        : { side: "tab", tabId, placement, error: latest.current.detachError(drag.sourceId), rect: marker };
    }

    function guideFor(drag: PointerDrag): PaneDockingGuideState | null {
      const viewport = document.querySelector<HTMLElement>(".terminal-stage-viewport");
      if (!viewport || viewport.closest<HTMLElement>(".terminal-page")?.hidden) return null;
      const bounds = viewport.getBoundingClientRect();
      const left = Math.max(0, bounds.left);
      const top = Math.max(0, bounds.top);
      const width = Math.min(window.innerWidth, bounds.right) - left;
      const height = Math.min(window.innerHeight, bounds.bottom) - top;
      if (width <= 0 || height <= 0) return null;
      const panes = Array.from(viewport.querySelectorAll<HTMLElement>("[data-pane-session-id]"))
        .filter(pane => !pane.hidden && (drag.kind === "pane"
          ? pane.dataset.paneSessionId !== drag.sourceId
          : latest.current.activeTabId !== drag.sourceId));
      const pane = panes.find(item => item.dataset.paneSessionId === latest.current.activeSessionId) ?? panes[0];
      const sessionId = pane?.dataset.paneSessionId;
      const zones = dockingGuideLayouts.flatMap(layout => layout.sides.map(side => {
        const id = `${layout.id}-${side}`;
        const error = sessionId ? (drag.kind === "tab"
          ? latest.current.tabMoveError(drag.sourceId, sessionId, side, layout.ratio)
          : latest.current.moveError(drag.sourceId, sessionId, side, layout.ratio)) : "请先选择另一个面板或标签";
        const rect = sessionId && !error
          ? latest.current.placementRect(drag.kind, drag.sourceId, sessionId, side, layout.ratio) : null;
        return {
          id, side, splitRatio: layout.ratio, error: error ?? (rect ? null : "此位置无法放置"),
          target: sessionId && rect ? { side, sessionId, splitRatio: layout.ratio, guideZoneId: id, error, rect } : null,
        };
      }));
      return { viewport: { left, top, width, height }, zones, activeZoneId: null };
    }

    function targetAt(drag: PointerDrag, guide: PaneDockingGuideState | null): DropTarget | null {
      const element = document.elementFromPoint(drag.x, drag.y);
      const guideSlot = element?.closest<HTMLElement>("[data-dock-guide-zone]");
      if (element?.closest(".pane-docking-guide")) {
        clearHover();
        const zone = guide?.zones.find(item => item.id === guideSlot?.dataset.dockGuideZone);
        if (guide && zone) guide.activeZoneId = zone.id;
        return zone?.target ?? null;
      }
      const tab = element?.closest<HTMLElement>("[data-dock-tab-id]");
      const tabId = tab?.dataset.dockTabId;
      if (tabId && tabId !== latest.current.activeTabId) {
        if (hoverTab !== tabId) {
          clearHover();
          hoverTab = tabId;
          hoverTimer = setTimeout(() => {
            hoverTimer = undefined;
            latest.current.onPreviewTab(tabId);
          }, 500);
        }
      } else clearHover();

      const strip = element?.closest<HTMLElement>("[data-pane-tab-strip]");
      if (strip) return element?.closest("[data-session-overflow]") ? null : tabTarget(strip, drag);
      const pane = element?.closest<HTMLElement>("[data-pane-session-id]");
      const sessionId = pane?.dataset.paneSessionId;
      if (!pane || !sessionId || (drag.kind === "pane" && sessionId === drag.sourceId) || pane.hidden) return null;
      const rect = pane.getBoundingClientRect();
      const bandX = Math.min(28, Math.max(16, rect.width * 0.12));
      const bandY = Math.min(28, Math.max(16, rect.height * 0.12));
      const distances = [
        { side: "left" as const, distance: (drag.x - rect.left) / bandX },
        { side: "right" as const, distance: (rect.right - drag.x) / bandX },
        { side: "top" as const, distance: (drag.y - rect.top) / bandY },
        { side: "bottom" as const, distance: (rect.bottom - drag.y) / bandY },
      ];
      const edge = distances.reduce((closest, item) => item.distance < closest.distance ? item : closest);
      if (edge.distance < 0 || edge.distance > 1) return null;
      const horizontal = edge.side === "left" || edge.side === "right";
      const viewport = pane.closest<HTMLElement>(".terminal-stage-viewport")!.getBoundingClientRect();
      const start = horizontal ? Math.max(rect.top, viewport.top, 0) : Math.max(rect.left, viewport.left, 0);
      const end = horizontal ? Math.min(rect.bottom, viewport.bottom, window.innerHeight) : Math.min(rect.right, viewport.right, window.innerWidth);
      const length = Math.min(112, Math.max(0, end - start - 12));
      if (length === 0) return null;
      const position = horizontal ? drag.y : drag.x;
      const offset = Math.max(start + 6, Math.min(end - 6 - length, position - length / 2));
      const error = drag.kind === "tab"
        ? latest.current.tabMoveError(drag.sourceId, sessionId, edge.side)
        : latest.current.moveError(drag.sourceId, sessionId, edge.side);
      return {
        side: edge.side,
        sessionId,
        rect: {
          left: horizontal ? (edge.side === "left" ? rect.left + 4 : rect.right - 7) : offset,
          top: horizontal ? offset : (edge.side === "top" ? rect.top + 4 : rect.bottom - 7),
          width: horizontal ? 3 : length,
          height: horizontal ? length : 3,
        },
        error,
      };
    }

    function release() {
      const drag = pointer.current;
      pointer.current = null;
      clearHover();
      cancelAnimationFrame(scrollFrame ?? 0);
      scrollFrame = undefined;
      setPreview(null);
      root.removeAttribute("data-pane-dragging");
      root.removeAttribute("data-tab-reordering");
      if (drag) {
        if (root.hasPointerCapture(drag.pointerId)) root.releasePointerCapture(drag.pointerId);
      }
      return drag;
    }

    function cancelDrag(focus = false) {
      const drag = release();
      if (!drag) return;
      if (drag.tabId) latest.current.onPreviewTab(drag.tabId);
      if (focus) {
        if (drag.kind === "tab") latest.current.onFocusTab(drag.sourceId);
        else latest.current.onFocus(drag.sourceId);
      }
    }
    cancel.current = cancelDrag;

    function refresh() {
      const drag = pointer.current;
      if (drag?.active) {
        const guide = guideFor(drag);
        const target = targetAt(drag, guide);
        setPreview({ kind: drag.kind, sourceId: drag.sourceId, target, guide });
      }
    }
    refreshPreview.current = refresh;

    function autoScroll() {
      const drag = pointer.current;
      if (!drag?.active) return;
      const list = document.querySelector<HTMLElement>("[data-pane-tab-strip] .session-tabs");
      if (list && list.scrollWidth > list.clientWidth) {
        const rect = list.getBoundingClientRect();
        if (drag.x >= rect.left && drag.x <= rect.right && drag.y >= rect.top && drag.y <= rect.bottom) {
          let delta = 0;
          if (drag.x < rect.left + 32) delta = -Math.min(12, (rect.left + 32 - drag.x) / 3);
          else if (drag.x > rect.right - 32) delta = Math.min(12, (drag.x - rect.right + 32) / 3);
          const previous = list.scrollLeft;
          list.scrollLeft += delta;
          if (list.scrollLeft !== previous) refresh();
        }
      }
      scrollFrame = requestAnimationFrame(autoScroll);
    }

    function move(event: PointerEvent) {
      const drag = pointer.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      if ((event.buttons & 1) === 0) { cancelDrag(); return; }
      drag.x = event.clientX;
      drag.y = event.clientY;
      if (!drag.active && Math.hypot(drag.x - drag.startX, drag.y - drag.startY) < 6) return;
      drag.active = true;
      root.toggleAttribute("data-pane-dragging", drag.kind === "pane");
      root.toggleAttribute("data-tab-reordering", drag.kind === "tab");
      if (scrollFrame === undefined) scrollFrame = requestAnimationFrame(autoScroll);
      event.preventDefault();
      refresh();
    }

    function drop(event: PointerEvent) {
      const drag = pointer.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      drag.x = event.clientX;
      drag.y = event.clientY;
      const target = drag.active ? targetAt(drag, guideFor(drag)) : null;
      release();
      if (!drag.active) { drag.onTap(); return; }
      let error = target?.error ?? null;
      if (target && !error) {
        if (target.side === "reorder") {
          if (drag.tabId) latest.current.onPreviewTab(drag.tabId);
          latest.current.onReorder(drag.sourceId, target.tabId, target.placement);
          latest.current.onFocusTab(drag.sourceId, true);
          return;
        }
        if (target.side === "tab") error = latest.current.onDetach(drag.sourceId, target.tabId, target.placement);
        else if (drag.kind === "tab") error = latest.current.onDockTab(drag.sourceId, target.sessionId, target.side, target.splitRatio);
        else error = latest.current.onMove(drag.sourceId, target.sessionId, target.side, target.splitRatio);
        if (!error) return;
      }
      if (drag.tabId) latest.current.onPreviewTab(drag.tabId);
      if (drag.kind === "tab") latest.current.onFocusTab(drag.sourceId, true);
      else latest.current.onFocus(drag.sourceId);
      if (error) latest.current.onError(error);
    }

    function interrupted(event: PointerEvent) {
      if (pointer.current?.pointerId === event.pointerId) cancelDrag();
    }
    function keyDown(event: KeyboardEvent) {
      if (!pointer.current || event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      cancelDrag(true);
    }
    function blur() { cancelDrag(); }
    function visibility() { if (document.hidden) cancelDrag(); }

    document.addEventListener("pointermove", move, { capture: true, passive: false });
    document.addEventListener("pointerup", drop, true);
    document.addEventListener("pointercancel", interrupted, true);
    root.addEventListener("lostpointercapture", interrupted);
    document.addEventListener("keydown", keyDown, true);
    document.addEventListener("scroll", refresh, true);
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("blur", blur);
    window.addEventListener("resize", refresh);
    return () => {
      release();
      document.removeEventListener("pointermove", move, true);
      document.removeEventListener("pointerup", drop, true);
      document.removeEventListener("pointercancel", interrupted, true);
      root.removeEventListener("lostpointercapture", interrupted);
      document.removeEventListener("keydown", keyDown, true);
      document.removeEventListener("scroll", refresh, true);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("blur", blur);
      window.removeEventListener("resize", refresh);
    };
  }, []);

  useEffect(() => {
    const drag = pointer.current;
    const ids = drag?.kind === "tab" ? options.tabIds : options.sessionIds;
    if (drag && !ids.includes(drag.sourceId)) cancel.current();
  }, [options.sessionIds, options.tabIds]);

  useEffect(() => {
    refreshPreview.current();
  }, [options.layoutVersion, options.width, options.height]);

  const begin = useCallback((event: ReactPointerEvent<HTMLButtonElement>, kind: "pane" | "tab", sourceId: string, onTap: () => void) => {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    cancel.current();
    event.currentTarget.focus({ preventScroll: true });
    pointer.current = {
      kind, pointerId: event.pointerId, sourceId, tabId: latest.current.activeTabId,
      startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY,
      active: false, onTap,
    };
    document.documentElement.setPointerCapture(event.pointerId);
  }, []);

  const start = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>, sourceId: string, onTap: () => void) => begin(event, "pane", sourceId, onTap),
    [begin],
  );
  const startTab = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>, tabId: string, onTap: () => void) => begin(event, "tab", tabId, onTap),
    [begin],
  );

  const target = preview?.target;
  const panePreview: PaneDragPreview | null = preview && target?.side !== "reorder"
    ? { kind: preview.kind, sourceId: preview.sourceId, target: target ?? null } : null;
  return {
    preview: panePreview,
    guide: preview?.guide ?? null,
    draggedTabId: preview?.kind === "tab" ? preview.sourceId : null,
    tabInsertion: target?.side === "reorder" ? target : null,
    start,
    startTab,
  };
}
