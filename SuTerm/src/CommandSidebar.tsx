import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Button, EmptyState, IconButton, SearchField } from "@sukit/primitives";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { Check, ChevronDown, ChevronRight, ListOrdered, Pencil, Pin } from "lucide-react";
import {
  commandApplies,
  groupSidebarCommands,
  moveSidebarCommand,
  reorderSidebarGroups,
  type CommandDropPosition,
  type CommandRepositoryStore,
  type CommandSidebarDropTarget,
  type SavedCommand,
} from "./command-storage";
import { commandSortOptions, type QuickCommandTarget } from "./ShellCommands";
import { SuTermTooltip } from "./SuTermTooltip";
import "./ConnectionPanel.css";
import "./command-sidebar.css";

interface CommandSidebarProps {
  open: boolean;
  disabled: boolean;
  repository: CommandRepositoryStore;
  target: QuickCommandTarget | null;
  onSelect(command: SavedCommand, target: QuickCommandTarget, source: HTMLButtonElement): void;
  onEdit(command: SavedCommand | undefined, source: HTMLButtonElement, defaultGroup?: string): void;
  onManage(source: HTMLButtonElement): void;
}

interface MeasuredRow {
  id: string;
  el: HTMLElement;
  groupIndex: number;
  rowIndex: number;
  top: number;
  height: number;
}

interface MeasuredGroup {
  group: string;
  el: HTMLElement;
  headingEl: HTMLElement | null;
  headingBottom: number;
  expanded: boolean;
  top: number;
  height: number;
  rows: MeasuredRow[];
}

interface CommandDragMotion {
  groups: MeasuredGroup[];
  sourceGroupIndex: number;
  sourceRowIndex: number;
  sourceRow: MeasuredRow;
  listWidth: number;
  listHeight: number;
  scrollLimit: number;
  shifted: Set<HTMLElement>;
}

interface GroupDragMotion {
  groups: MeasuredGroup[];
  sourceGroupIndex: number;
  sourceGroup: MeasuredGroup;
  slotTops: number[];
  listWidth: number;
  listHeight: number;
  scrollLimit: number;
  shifted: Set<HTMLElement>;
}

interface CommandDragTarget {
  drop: CommandSidebarDropTarget;
  targetGroupIndex: number;
  targetRowIndex?: number;
  insertIndex: number;
  collapsedGroup: boolean;
  commandEl?: HTMLElement;
  commandDrop?: CommandDropPosition;
  groupEl?: HTMLElement;
  groupDrop?: "inside";
}

interface GroupDragTarget {
  targetGroup: string;
  targetGroupIndex: number;
  position: CommandDropPosition;
  groupEl: HTMLElement;
}

type SidebarDragState =
  | {
      kind: "command";
      sourceId: string;
      sourceGroup: string;
      sourceEl: HTMLElement;
      pointerId: number;
      fromHandle: boolean;
      scope: string;
      startX: number;
      startY: number;
      gripOffset: number;
      x: number;
      y: number;
      active: boolean;
      scroll: Element | null;
      frame?: number;
      motion: CommandDragMotion | null;
      target: CommandDragTarget | null;
    }
  | {
      kind: "group";
      sourceGroup: string;
      sourceEl: HTMLElement;
      pointerId: number;
      fromHandle: boolean;
      scope: string;
      startX: number;
      startY: number;
      gripOffset: number;
      x: number;
      y: number;
      active: boolean;
      scroll: Element | null;
      frame?: number;
      motion: GroupDragMotion | null;
      target: GroupDragTarget | null;
    };

const commandRowSelector = "[data-command-id]";
const commandHandleSelector = "button[data-shell-command-reorder]";
const groupSelector = "[data-command-group]";
const groupHandleSelector = "button[data-command-group-reorder]";
const groupOffsetVar = "--group-drag-y";
const headingOffsetVar = "--heading-drag-y";
const rowOffsetVar = "--row-drag-y";
const dragEasing = "cubic-bezier(.2, .75, .25, 1)";
const dragDuration = 160;

function offsetVarFor(element: HTMLElement): string {
  if (element.matches(groupSelector)) return groupOffsetVar;
  if (element.matches(".command-group-heading")) return headingOffsetVar;
  return rowOffsetVar;
}

function scrollContainer(element: HTMLElement): Element | null {
  const doc = element.ownerDocument;
  for (let parent: HTMLElement | null = element; parent; parent = parent.parentElement) {
    if (/^(auto|scroll)$/u.test(getComputedStyle(parent).overflowY)) return parent;
  }
  return doc.scrollingElement;
}

function readTranslateY(element: HTMLElement): number {
  const value = getComputedStyle(element).translate;
  if (!value || value === "none") return 0;
  const parts = value.split(/\s+/u);
  return Number.parseFloat(parts[1] ?? "0") || 0;
}

function setOffsetY(element: HTMLElement, offset: number) {
  const prop = offsetVarFor(element);
  if (offset) element.style.setProperty(prop, `${offset}px`);
  else element.style.removeProperty(prop);
}

function visibleScrollBounds(root: HTMLElement, scroll: Element | null) {
  const doc = root.ownerDocument;
  const viewportHeight = doc.documentElement.clientHeight;
  const bounds = scroll && scroll !== doc.scrollingElement
    ? scroll.getBoundingClientRect()
    : { top: 0, bottom: viewportHeight };
  const panel = root.closest<HTMLElement>(".command-sidebar")?.getBoundingClientRect();
  const rootRect = panel ? null : root.getBoundingClientRect();
  return {
    top: Math.max(0, bounds.top),
    bottom: Math.min(viewportHeight, bounds.bottom),
    contentEdge: scroll ? bounds.top + scroll.clientTop + scroll.clientHeight : viewportHeight,
    panelLeft: panel ? panel.left : rootRect!.left,
    panelRight: panel ? panel.right : rootRect!.right,
    panelTop: panel ? Math.max(0, panel.top) : Math.max(0, bounds.top),
    panelBottom: panel ? Math.min(viewportHeight, panel.bottom) : Math.min(viewportHeight, bounds.bottom),
  };
}

function autoScroll(
  scroll: Element | null,
  scrollLimit: number,
  bounds: DOMRect,
  visible: ReturnType<typeof visibleScrollBounds>,
  x: number,
  y: number,
) {
  if (!scroll || scrollLimit <= 0 || x < Math.min(bounds.left, visible.panelLeft) - 32 || x > Math.max(bounds.right, visible.panelRight) + 32) return;
  if (y < visible.panelTop - 24 || y > visible.panelBottom + 24) return;
  const edge = Math.min(36, (visible.bottom - visible.top) / 4);
  const distance = y < visible.top + edge ? y - (visible.top + edge) : Math.max(0, y - (visible.bottom - edge));
  if (distance) {
    const next = scroll.scrollTop + Math.sign(distance) * Math.ceil(Math.abs(distance) / 3);
    scroll.scrollTop = Math.max(0, Math.min(scrollLimit, next));
  }
}

function groupSlotTops(groups: readonly MeasuredGroup[], sourceGroupIndex: number): number[] {
  if (!groups.length) return [];
  const tops: number[] = [];
  let cursor = groups[0].top;
  tops.push(cursor);
  for (let index = 0; index < groups.length; index++) {
    if (index === sourceGroupIndex) continue;
    cursor += groups[index].height;
    tops.push(cursor);
  }
  return tops;
}

function measureTree(root: HTMLElement): { bounds: DOMRect; groups: MeasuredGroup[] } {
  const bounds = root.getBoundingClientRect();
  const groupEls = Array.from(root.children).filter(
    (child): child is HTMLElement => child instanceof HTMLElement && child.matches(groupSelector),
  );
  const groups: MeasuredGroup[] = groupEls.map((el, groupIndex) => {
    const rect = el.getBoundingClientRect();
    const top = rect.top - bounds.top - readTranslateY(el);
    const headingEl = el.querySelector<HTMLElement>(":scope > .command-group-heading");
    const headingRect = headingEl?.getBoundingClientRect();
    const headingBottom = headingRect && headingEl
      ? headingRect.bottom - bounds.top - readTranslateY(el) - readTranslateY(headingEl)
      : top;
    const list = el.querySelector<HTMLElement>(":scope > .command-group-list");
    const expanded = Boolean(list && !list.hidden);
    const rows: MeasuredRow[] = expanded && list
      ? Array.from(list.children)
          .filter((child): child is HTMLElement => child instanceof HTMLElement && child.matches(commandRowSelector))
          .map((rowEl, rowIndex) => {
            const rowRect = rowEl.getBoundingClientRect();
            return {
              id: rowEl.dataset.commandId ?? "",
              el: rowEl,
              groupIndex,
              rowIndex,
              top: rowRect.top - bounds.top - readTranslateY(el) - readTranslateY(rowEl),
              height: rowRect.height,
            };
          })
      : [];
    return {
      group: el.dataset.commandGroup ?? "",
      el,
      headingEl,
      headingBottom,
      expanded,
      top,
      height: rect.height,
      rows,
    };
  });
  return { bounds, groups };
}

function clearDropIndicators(root: HTMLElement) {
  for (const el of root.querySelectorAll<HTMLElement>("[data-command-drop]")) {
    el.removeAttribute("data-command-drop");
  }
  for (const el of root.querySelectorAll<HTMLElement>("[data-group-drop]")) {
    el.removeAttribute("data-group-drop");
  }
}

function applyShiftedElements(shifted: Set<HTMLElement>, nextShifts: Map<HTMLElement, number>) {
  for (const el of Array.from(shifted)) {
    if (!nextShifts.has(el)) {
      setOffsetY(el, 0);
      shifted.delete(el);
    }
  }
  for (const [el, offset] of nextShifts) {
    setOffsetY(el, offset);
    shifted.add(el);
  }
}

function resolveCommandTarget(
  drag: Extract<SidebarDragState, { kind: "command" }>,
  bounds: DOMRect,
  visible: ReturnType<typeof visibleScrollBounds>,
  motion: CommandDragMotion,
): CommandDragTarget | null {
  const { x, y, gripOffset } = drag;
  if (
    x < Math.min(bounds.left, visible.panelLeft) - 32
    || x > Math.max(bounds.right, visible.panelRight) + 32
    || y < Math.min(visible.top, visible.panelTop) - 24
    || y > Math.max(visible.bottom, visible.panelBottom) + 24
  ) {
    return null;
  }
  const { groups, sourceGroupIndex, sourceRowIndex, sourceRow } = motion;
  if (!groups.length) return null;

  const localY = y - bounds.top;
  const center = localY - gripOffset + sourceRow.height / 2;

  let targetGroupIndex = groups.length - 1;
  for (let index = 0; index < groups.length; index++) {
    const group = groups[index];
    if (localY < group.top + group.height) {
      targetGroupIndex = index;
      break;
    }
  }
  const group = groups[targetGroupIndex];

  if (!group.expanded) {
    if (targetGroupIndex === sourceGroupIndex) return null;
    return {
      drop: { kind: "group", group: group.group, position: "end" },
      targetGroupIndex,
      insertIndex: 0,
      collapsedGroup: true,
      groupEl: group.el,
      groupDrop: "inside",
    };
  }

  if (!group.rows.length) {
    if (targetGroupIndex === sourceGroupIndex) return null;
    return {
      drop: { kind: "group", group: group.group, position: "end" },
      targetGroupIndex,
      insertIndex: 0,
      collapsedGroup: false,
      groupEl: group.el,
      groupDrop: "inside",
    };
  }

  if (localY <= group.headingBottom) {
    if (targetGroupIndex === sourceGroupIndex && sourceRowIndex === 0) return null;
    const first = group.rows[0];
    return {
      drop: { kind: "group", group: group.group, position: "start" },
      targetGroupIndex,
      targetRowIndex: 0,
      insertIndex: 0,
      collapsedGroup: false,
      commandEl: first.el !== sourceRow.el ? first.el : undefined,
      commandDrop: first.el !== sourceRow.el ? "before" : undefined,
      groupEl: targetGroupIndex !== sourceGroupIndex ? group.el : undefined,
      groupDrop: targetGroupIndex !== sourceGroupIndex ? "inside" : undefined,
    };
  }

  if (targetGroupIndex === sourceGroupIndex) {
    const { rows } = group;
    let slot = sourceRowIndex;
    while (slot > 0 && center < rows[slot - 1].top + rows[slot - 1].height / 2) slot--;
    while (slot < rows.length - 1 && center >= rows[slot + 1].top + rows[slot + 1].height / 2) slot++;
    if (slot === sourceRowIndex) return null;
    const position: CommandDropPosition = slot < sourceRowIndex ? "before" : "after";
    const targetRow = rows[slot];
    return {
      drop: { kind: "command", id: targetRow.id, position },
      targetGroupIndex,
      targetRowIndex: slot,
      insertIndex: slot,
      collapsedGroup: false,
      commandEl: targetRow.el,
      commandDrop: position,
    };
  }

  const { rows } = group;
  let insertIndex = rows.length;
  for (let index = 0; index < rows.length; index++) {
    if (center < rows[index].top + rows[index].height / 2) {
      insertIndex = index;
      break;
    }
  }
  const position: CommandDropPosition = insertIndex < rows.length ? "before" : "after";
  const targetRow = rows[Math.min(insertIndex, rows.length - 1)];
  return {
    drop: { kind: "command", id: targetRow.id, position },
    targetGroupIndex,
    targetRowIndex: Math.min(insertIndex, rows.length - 1),
    insertIndex,
    collapsedGroup: false,
    commandEl: targetRow.el,
    commandDrop: position,
    groupEl: group.el,
    groupDrop: "inside",
  };
}

function applyCommandPeers(motion: CommandDragMotion, target: CommandDragTarget | null) {
  const nextShifts = new Map<HTMLElement, number>();
  if (target && !target.collapsedGroup) {
    const { groups, sourceGroupIndex, sourceRowIndex, sourceRow } = motion;
    const shiftSize = sourceRow.height;
    if (target.targetGroupIndex === sourceGroupIndex && target.targetRowIndex !== undefined) {
      const rows = groups[sourceGroupIndex].rows;
      const dst = target.targetRowIndex;
      for (let index = 0; index < rows.length; index++) {
        if (index === sourceRowIndex) continue;
        if (index < sourceRowIndex && index >= dst) nextShifts.set(rows[index].el, shiftSize);
        else if (index > sourceRowIndex && index <= dst) nextShifts.set(rows[index].el, -shiftSize);
      }
    } else if (target.targetGroupIndex > sourceGroupIndex) {
      const sourceRows = groups[sourceGroupIndex].rows;
      for (let index = sourceRowIndex + 1; index < sourceRows.length; index++) {
        nextShifts.set(sourceRows[index].el, -shiftSize);
      }
      for (let g = sourceGroupIndex + 1; g < target.targetGroupIndex; g++) {
        nextShifts.set(groups[g].el, -shiftSize);
      }
      const targetGroup = groups[target.targetGroupIndex];
      if (targetGroup.headingEl) nextShifts.set(targetGroup.headingEl, -shiftSize);
      for (let index = 0; index < target.insertIndex; index++) {
        nextShifts.set(targetGroup.rows[index].el, -shiftSize);
      }
    } else if (target.targetGroupIndex < sourceGroupIndex) {
      const targetGroup = groups[target.targetGroupIndex];
      for (let index = target.insertIndex; index < targetGroup.rows.length; index++) {
        nextShifts.set(targetGroup.rows[index].el, shiftSize);
      }
      for (let g = target.targetGroupIndex + 1; g < sourceGroupIndex; g++) {
        nextShifts.set(groups[g].el, shiftSize);
      }
      const sourceGroup = groups[sourceGroupIndex];
      if (sourceGroup.headingEl) nextShifts.set(sourceGroup.headingEl, shiftSize);
      for (let index = 0; index < sourceRowIndex; index++) {
        nextShifts.set(sourceGroup.rows[index].el, shiftSize);
      }
    }
  }
  applyShiftedElements(motion.shifted, nextShifts);
}

function commandLandingTop(motion: CommandDragMotion, target: CommandDragTarget): number | null {
  if (target.collapsedGroup) return null;
  const { groups, sourceGroupIndex, sourceRowIndex, sourceRow } = motion;
  const shiftSize = sourceRow.height;
  const targetGroup = groups[target.targetGroupIndex];
  if (target.targetGroupIndex === sourceGroupIndex && target.targetRowIndex !== undefined) {
    const dst = targetGroup.rows[target.targetRowIndex];
    return target.targetRowIndex < sourceRowIndex ? dst.top : dst.top + dst.height - shiftSize;
  }
  if (!targetGroup.rows.length) return targetGroup.headingBottom;
  if (target.targetGroupIndex > sourceGroupIndex) {
    if (target.insertIndex < targetGroup.rows.length) {
      return targetGroup.rows[target.insertIndex].top - shiftSize;
    }
    const last = targetGroup.rows[targetGroup.rows.length - 1];
    return last.top + last.height - shiftSize;
  }
  if (target.insertIndex < targetGroup.rows.length) {
    return targetGroup.rows[target.insertIndex].top;
  }
  const last = targetGroup.rows[targetGroup.rows.length - 1];
  return last.top + last.height;
}

function resolveGroupTarget(
  drag: Extract<SidebarDragState, { kind: "group" }>,
  bounds: DOMRect,
  visible: ReturnType<typeof visibleScrollBounds>,
  motion: GroupDragMotion,
): GroupDragTarget | null {
  const { x, y, gripOffset } = drag;
  if (
    x < Math.min(bounds.left, visible.panelLeft) - 32
    || x > Math.max(bounds.right, visible.panelRight) + 32
    || y < Math.min(visible.top, visible.panelTop) - 24
    || y > Math.max(visible.bottom, visible.panelBottom) + 24
  ) {
    return null;
  }
  const { groups, sourceGroupIndex, slotTops } = motion;
  if (groups.length < 2) return null;

  // Compare the dragged group's top edge against the exact top of each candidate slot.
  // For unequal group heights this matches crossing the neighbor's midpoint on the leading edge.
  const dragTop = y - bounds.top - gripOffset;
  let slot = sourceGroupIndex;
  while (slot > 0 && dragTop < (slotTops[slot - 1] + slotTops[slot]) / 2) slot--;
  while (slot < groups.length - 1 && dragTop >= (slotTops[slot] + slotTops[slot + 1]) / 2) slot++;
  if (slot === sourceGroupIndex) return null;

  const targetGroup = groups[slot];
  return {
    targetGroup: targetGroup.group,
    targetGroupIndex: slot,
    position: slot < sourceGroupIndex ? "before" : "after",
    groupEl: targetGroup.el,
  };
}

function applyGroupPeers(motion: GroupDragMotion, target: GroupDragTarget | null) {
  const nextShifts = new Map<HTMLElement, number>();
  if (target) {
    const { groups, sourceGroupIndex, sourceGroup } = motion;
    const shiftSize = sourceGroup.height;
    const dst = target.targetGroupIndex;
    for (let index = 0; index < groups.length; index++) {
      if (index === sourceGroupIndex) continue;
      if (index < sourceGroupIndex && index >= dst) nextShifts.set(groups[index].el, shiftSize);
      else if (index > sourceGroupIndex && index <= dst) nextShifts.set(groups[index].el, -shiftSize);
    }
  }
  applyShiftedElements(motion.shifted, nextShifts);
}

function clearMotion(root: HTMLElement, drag: SidebarDragState, animate: boolean, rebase = false): Animation[] {
  const motion = drag.motion;
  const win = root.ownerDocument.defaultView;
  const shouldAnimate = Boolean(
    animate && motion && root.isConnected && !root.closest("[inert]") && win
    && !win.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  const touched = motion ? [drag.sourceEl, ...motion.shifted] : [drag.sourceEl];
  const listTop = rebase && shouldAnimate ? root.getBoundingClientRect().top : 0;

  let sourcePrevTop = 0;
  const prevTops = new Map<HTMLElement, number>();
  if (shouldAnimate && motion) {
    if (!rebase) {
      for (const el of touched) {
        if (el.isConnected) prevTops.set(el, el.getBoundingClientRect().top);
      }
    } else {
      const originMap = new Map<HTMLElement, number>();
      for (const group of motion.groups) {
        originMap.set(group.el, group.top);
        if (group.headingEl) originMap.set(group.headingEl, group.top);
        for (const row of group.rows) originMap.set(row.el, row.top);
      }
      const sourceOrigin = drag.kind === "command"
        ? drag.motion!.sourceRow.top
        : drag.motion!.sourceGroup.top;
      sourcePrevTop = listTop + sourceOrigin + readTranslateY(drag.sourceEl);
      for (const el of touched) {
        const origin = originMap.get(el);
        if (origin !== undefined) {
          prevTops.set(el, listTop + origin + readTranslateY(el));
        }
      }
    }
  }

  root.removeAttribute("data-command-sidebar-dragging");
  root.removeAttribute("data-command-drag-landing");
  clearDropIndicators(root);
  if (drag.kind === "command") drag.sourceEl.removeAttribute("data-command-drag-source");
  else drag.sourceEl.removeAttribute("data-group-drag-source");
  for (const el of touched) setOffsetY(el, 0);
  motion?.shifted.clear();

  const animations: Animation[] = [];
  if (shouldAnimate) {
    const animated = new Set<HTMLElement>();
    for (const [el, prevTop] of prevTops) {
      if (!el.isConnected || !root.contains(el)) continue;
      const offset = prevTop - el.getBoundingClientRect().top;
      if (Math.abs(offset) >= 0.5) {
        animations.push(el.animate(
          [{ translate: `0 ${offset}px` }, { translate: "0 0px" }],
          { duration: dragDuration, easing: dragEasing },
        ));
        animated.add(el);
      }
    }
    if (rebase && drag.kind === "command") {
      const movedEl = root.querySelector<HTMLElement>(`[data-command-id="${CSS.escape(drag.sourceId)}"]`);
      if (movedEl && !animated.has(movedEl)) {
        const offset = sourcePrevTop - movedEl.getBoundingClientRect().top;
        if (Math.abs(offset) >= 0.5) {
          animations.push(movedEl.animate(
            [{ translate: `0 ${offset}px` }, { translate: "0 0px" }],
            { duration: dragDuration, easing: dragEasing },
          ));
        }
      }
    }
  }
  return animations;
}

function CommandGroup({
  group,
  count,
  expanded,
  reorderable,
  reorderDisabled,
  createDisabled,
  onToggle,
  onCreateInGroup,
  children,
}: {
  group: string;
  count: number;
  expanded: boolean;
  reorderable: boolean;
  reorderDisabled: boolean;
  createDisabled: boolean;
  onToggle(): void;
  onCreateInGroup(group: string, source: HTMLButtonElement): void;
  children: ReactNode;
}) {
  const listId = useId();
  const Chevron = expanded ? ChevronDown : ChevronRight;
  const name = group || "未分组";
  const createLabel = `在「${name}」中新建命令`;
  return <li className="connection-host-group command-sidebar-group" data-command-group={group}>
    <div className="connection-group-heading command-group-heading">
      {reorderable && (
        <IconButton
          icon="grip"
          size="sm"
          data-command-group-reorder=""
          label={`调整分组「${name}」的顺序`}
          aria-disabled={reorderDisabled || undefined}
          aria-keyshortcuts="ArrowUp ArrowDown"
          onClick={event => event.stopPropagation()}
        />
      )}
      <div className="command-group-toggle">
        <Button variant="ghost" size="sm" fullWidth aria-expanded={expanded} aria-controls={listId} onClick={onToggle}>
          <span className="connection-group-label">
            <Chevron size={13} aria-hidden="true" />
            <span>{name}</span><small aria-hidden="true">{count}</small>
          </span>
        </Button>
      </div>
      <SuTermTooltip content={createLabel}>
        <IconButton
          icon="plus"
          size="sm"
          data-command-group-add=""
          label={createLabel}
          aria-haspopup="dialog"
          disabled={createDisabled}
          onClick={event => onCreateInGroup(group, event.currentTarget)}
        />
      </SuTermTooltip>
    </div>
    <ul className="connection-host-list command-group-list" id={listId} hidden={!expanded} aria-label={name}>
      {children}
    </ul>
  </li>;
}

function CommandRow({
  command,
  target,
  saving,
  reorderable,
  reorderDisabled,
  onSelect,
  onPin,
  onEdit,
}: {
  command: SavedCommand;
  target: QuickCommandTarget | null;
  saving: boolean;
  reorderable: boolean;
  reorderDisabled: boolean;
  onSelect(command: SavedCommand, target: QuickCommandTarget, source: HTMLButtonElement): void;
  onPin(command: SavedCommand): void;
  onEdit(command: SavedCommand, source: HTMLButtonElement): void;
}) {
  const enterPressed = useRef<{ command: SavedCommand; target: QuickCommandTarget } | null>(null);
  const applicable = target !== null && commandApplies(command, target);
  const pinLabel = `${command.pinned ? "取消置顶" : "置顶"}「${command.name}」`;
  const editLabel = `编辑「${command.name}」`;
  const fillLabel = !target ? "请先连接 SSH 终端" : !applicable ? "当前主机不在此命令适用范围内" : "填入当前 SSH 终端";
  return <li className="host-row command-sidebar-row" data-command-id={command.id} data-command-pinned={command.pinned}
    aria-description={!applicable ? fillLabel : undefined}
    onPointerDownCapture={event => { if (event.button !== 0) event.preventDefault(); }}
    onContextMenu={event => event.preventDefault()}>
    {reorderable && (
      <IconButton
        icon="grip"
        size="sm"
        data-shell-command-reorder=""
        label={`调整「${command.name}」的顺序`}
        aria-disabled={reorderDisabled || undefined}
        aria-keyshortcuts="ArrowUp ArrowDown"
        onClick={event => event.stopPropagation()}
      />
    )}
    <div className="host-row-action" title={applicable ? command.name : `${command.name} · ${fillLabel}`}>
      {applicable ? <Button size="sm" variant="ghost" fullWidth aria-description={fillLabel}
        onBlur={() => { enterPressed.current = null; }} onKeyDown={event => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          // Let Enter finish on this button before filling and focusing the terminal.
          if (!event.repeat) enterPressed.current = !event.nativeEvent.isComposing && event.keyCode !== 229
            && event.currentTarget.ownerDocument.activeElement === event.currentTarget
            ? { command, target } : null;
        }} onKeyUp={event => {
          if (event.key !== "Enter") return;
          const armed = enterPressed.current;
          enterPressed.current = null;
          event.preventDefault();
          if (armed?.command === command && !event.nativeEvent.isComposing && event.keyCode !== 229
            && armed.target.sessionId === target.sessionId && armed.target.attempt === target.attempt
            && armed.target.paneId === target.paneId && armed.target.hostId === target.hostId && armed.target.group === target.group) {
            event.currentTarget.click();
          }
        }} onClick={event => { if (event.button === 0) onSelect(command, target, event.currentTarget); }}>
        <span className="host-row-content">
          <span className="host-row-name">{command.name}</span>
        </span>
      </Button> : <span className="host-row-name command-sidebar-label">{command.name}</span>}
    </div>
    <SuTermTooltip content={pinLabel}>
      <Button size="sm" variant="ghost" data-icon-only data-command-action="pin" aria-label={pinLabel} aria-pressed={command.pinned}
        aria-disabled={saving || undefined} onClick={() => { if (!saving) onPin(command); }}>
        <Pin size={14} aria-hidden="true" />
      </Button>
    </SuTermTooltip>
    <SuTermTooltip content={editLabel}>
      <Button size="sm" variant="ghost" data-icon-only data-command-action="edit" aria-label={editLabel} aria-haspopup="dialog"
        disabled={saving} onClick={event => onEdit(command, event.currentTarget)}>
        <Pencil size={14} aria-hidden="true" />
      </Button>
    </SuTermTooltip>
  </li>;
}

export function CommandSidebar({ open, disabled, repository, target, onSelect, onEdit, onManage }: CommandSidebarProps) {
  const saved = useSyncExternalStore(repository.subscribe, repository.getSnapshot);
  const sortOrder = useSyncExternalStore(repository.subscribe, repository.getSortOrder);
  const [query, setQuery] = useState("");
  const [sortOpen, setSortOpen] = useState(false);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [searchCollapsed, setSearchCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const pendingChange = useRef(false);
  const listScroll = useRef(0);
  const rootListRef = useRef<HTMLUListElement | null>(null);
  const dragRef = useRef<SidebarDragState | null>(null);
  const landingRef = useRef<SidebarDragState | null>(null);
  const animationsRef = useRef<Animation[]>([]);
  const suppressClickPointerRef = useRef<number | null>(null);
  const pendingKeyboardFocusRef = useRef<{ kind: "command"; id: string } | { kind: "group"; group: string } | null>(null);

  const bindList = useCallback((list: HTMLDivElement | null) => {
    if (!list) return;
    list.scrollTop = listScroll.current;
    return () => { listScroll.current = list.scrollTop; };
  }, []);

  const filtering = query.trim() !== "";
  const blocked = !open || disabled;
  const ready = saved.status === "ready";
  const reorderDisabled = blocked || !ready || saving;

  const groups = useMemo(
    () => groupSidebarCommands(saved.commands, query, sortOrder),
    [saved.commands, query, sortOrder],
  );
  const visible = useMemo(() => groups.flatMap(section => section.commands), [groups]);
  const canDragCommands = visible.length > 1;
  const canDragGroups = groups.length > 1;
  // A drop applies only to the groups and visual order where the gesture began.
  const reorderScope = useMemo(() => crypto.randomUUID(), [groups]);

  const cancelDrag = useCallback((animate: boolean) => {
    const current = dragRef.current;
    if (!current) return;
    dragRef.current = null;
    if (current.frame !== undefined) cancelAnimationFrame(current.frame);
    const root = rootListRef.current;
    if (root) {
      if (root.hasPointerCapture(current.pointerId)) {
        try { root.releasePointerCapture(current.pointerId); } catch { /* ignore */ }
      }
      if (current.motion) {
        animationsRef.current = clearMotion(root, current, animate, false);
      } else {
        root.removeAttribute("data-command-sidebar-dragging");
        clearDropIndicators(root);
      }
    }
  }, []);

  const finishLanding = useCallback((current: SidebarDragState) => {
    if (landingRef.current !== current) return;
    landingRef.current = null;
    const root = rootListRef.current;
    if (root) {
      animationsRef.current = clearMotion(root, current, true, true);
    }
  }, []);

  useLayoutEffect(() => {
    const current = dragRef.current;
    if (current && (current.scope !== reorderScope || reorderDisabled)) {
      cancelDrag(false);
    }
    const landing = landingRef.current;
    if (landing && landing.scope !== reorderScope) {
      finishLanding(landing);
    }
  }, [reorderScope, reorderDisabled, cancelDrag, finishLanding]);

  useLayoutEffect(() => {
    const pending = pendingKeyboardFocusRef.current;
    const root = rootListRef.current;
    if (!pending || !root || reorderDisabled) return;
    pendingKeyboardFocusRef.current = null;
    const selector = pending.kind === "command"
      ? `[data-command-id="${CSS.escape(pending.id)}"] > ${commandHandleSelector}`
      : `[data-command-group="${CSS.escape(pending.group)}"] > .command-group-heading > ${groupHandleSelector}`;
    root.querySelector<HTMLButtonElement>(selector)?.focus({ preventScroll: true });
  }, [groups, reorderDisabled]);

  useLayoutEffect(() => () => {
    cancelDrag(false);
    const root = rootListRef.current;
    if (landingRef.current && root) clearMotion(root, landingRef.current, false, false);
    landingRef.current = null;
    for (const animation of animationsRef.current) animation.cancel();
  }, [cancelDrag]);

  useEffect(() => { if (blocked) setSortOpen(false); }, [blocked]);

  const saveChange = useCallback(async (commands: SavedCommand[], nextSortOrder?: "manual"): Promise<boolean> => {
    if (pendingChange.current || blocked || !ready) return false;
    pendingChange.current = true;
    setSaving(true);
    setSaveError("");
    try {
      const latestRaw = repository.getSnapshot().raw;
      const result = await repository.save(commands, latestRaw, nextSortOrder);
      if (!result.ok) {
        if (result.snapshot.raw !== latestRaw) repository.reload();
        setSaveError(result.message);
        return false;
      }
      return true;
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : String(error));
      return false;
    } finally {
      pendingChange.current = false;
      setSaving(false);
    }
  }, [blocked, ready, repository]);

  const commitMoveCommand = useCallback(async (sourceId: string, drop: CommandSidebarDropTarget): Promise<boolean> => {
    const latest = repository.getSnapshot();
    if (latest.status !== "ready") return false;
    const currentOrder = repository.getSortOrder();
    const visibleIds = new Set(visible.map(command => command.id));
    const next = moveSidebarCommand(latest.commands, currentOrder, visibleIds, sourceId, drop);
    if (!next) return false;
    return saveChange(next, currentOrder !== "manual" ? "manual" : undefined);
  }, [repository, visible, saveChange]);

  const commitReorderGroup = useCallback(async (sourceGroup: string, targetGroup: string, position: CommandDropPosition): Promise<boolean> => {
    const latest = repository.getSnapshot();
    if (latest.status !== "ready") return false;
    const currentOrder = repository.getSortOrder();
    const visibleGroups = new Set(groups.map(section => section.group));
    const next = reorderSidebarGroups(latest.commands, currentOrder, visibleGroups, sourceGroup, targetGroup, position);
    if (!next) return false;
    return saveChange(next, currentOrder !== "manual" ? "manual" : undefined);
  }, [repository, groups, saveChange]);

  const updateDragFrame = useCallback(() => {
    const current = dragRef.current;
    const root = rootListRef.current;
    if (!current || !current.active || !current.motion || !root) return;
    if (!root.isConnected || !current.sourceEl.isConnected || root.closest("[inert]")) {
      cancelDrag(false);
      return;
    }
    let bounds = root.getBoundingClientRect();
    if (Math.abs(bounds.width - current.motion.listWidth) > 1 || Math.abs(bounds.height - current.motion.listHeight) > 1) {
      cancelDrag(false);
      return;
    }
    const visibleRect = visibleScrollBounds(root, current.scroll);
    const beforeScroll = current.scroll?.scrollTop;
    autoScroll(current.scroll, current.motion.scrollLimit, bounds, visibleRect, current.x, current.y);
    if (current.scroll?.scrollTop !== beforeScroll) bounds = root.getBoundingClientRect();

    clearDropIndicators(root);
    const contentBottom = Math.max(
      bounds.bottom,
      visibleRect.contentEdge + current.motion.scrollLimit - (current.scroll?.scrollTop ?? 0),
    );
    if (current.kind === "command") {
      const motion = current.motion;
      const { top, height } = motion.sourceRow;
      const clampedTop = Math.max(bounds.top, Math.min(current.y - current.gripOffset, contentBottom - height));
      setOffsetY(current.sourceEl, clampedTop - bounds.top - top);

      const resolved = resolveCommandTarget(current, bounds, visibleRect, motion);
      current.target = resolved;
      applyCommandPeers(motion, resolved);
      if (resolved?.commandEl && resolved.commandDrop) {
        resolved.commandEl.dataset.commandDrop = resolved.commandDrop;
      }
      if (resolved?.groupEl && resolved.groupDrop) {
        resolved.groupEl.dataset.groupDrop = resolved.groupDrop;
      }
    } else {
      const motion = current.motion;
      const { top, height } = motion.sourceGroup;
      const clampedTop = Math.max(bounds.top, Math.min(current.y - current.gripOffset, contentBottom - height));
      setOffsetY(current.sourceEl, clampedTop - bounds.top - top);

      const resolved = resolveGroupTarget(current, bounds, visibleRect, motion);
      current.target = resolved;
      applyGroupPeers(motion, resolved);
      if (resolved) {
        resolved.groupEl.dataset.groupDrop = resolved.position;
      }
    }
    current.frame = requestAnimationFrame(updateDragFrame);
  }, [cancelDrag]);

  useEffect(() => {
    const win = rootListRef.current?.ownerDocument.defaultView ?? window;
    const onPointerMove = (event: PointerEvent) => {
      const current = dragRef.current;
      const root = rootListRef.current;
      if (!current || !root || current.pointerId !== event.pointerId) return;
      current.x = event.clientX;
      current.y = event.clientY;
      if (!current.active) {
        const threshold = current.fromHandle ? 4 : 5;
        if (Math.hypot(current.x - current.startX, current.y - current.startY) < threshold) return;
        for (const animation of animationsRef.current) animation.cancel();
        animationsRef.current = [];
        const { bounds, groups: measured } = measureTree(root);
        const scrollLimit = current.scroll ? current.scroll.scrollHeight - current.scroll.clientHeight : 0;
        if (current.kind === "command") {
          let sourceGroupIndex = -1;
          let sourceRowIndex = -1;
          for (let g = 0; g < measured.length; g++) {
            const r = measured[g].rows.findIndex(row => row.el === current.sourceEl);
            if (r >= 0) { sourceGroupIndex = g; sourceRowIndex = r; break; }
          }
          if (sourceGroupIndex < 0) { dragRef.current = null; return; }
          current.motion = {
            groups: measured,
            sourceGroupIndex,
            sourceRowIndex,
            sourceRow: measured[sourceGroupIndex].rows[sourceRowIndex],
            listWidth: bounds.width,
            listHeight: bounds.height,
            scrollLimit,
            shifted: new Set(),
          };
          current.sourceEl.dataset.commandDragSource = "";
        } else {
          const sourceGroupIndex = measured.findIndex(group => group.el === current.sourceEl);
          if (sourceGroupIndex < 0) { dragRef.current = null; return; }
          current.motion = {
            groups: measured,
            sourceGroupIndex,
            sourceGroup: measured[sourceGroupIndex],
            slotTops: groupSlotTops(measured, sourceGroupIndex),
            listWidth: bounds.width,
            listHeight: bounds.height,
            scrollLimit,
            shifted: new Set(),
          };
          current.sourceEl.dataset.groupDragSource = "";
        }
        current.active = true;
        suppressClickPointerRef.current = event.pointerId;
        try { root.setPointerCapture(event.pointerId); } catch { /* ignore */ }
        root.ownerDocument.getSelection()?.removeAllRanges();
        root.dataset.commandSidebarDragging = current.kind;
        updateDragFrame();
      }
      event.preventDefault();
    };
    const onPointerUp = (event: PointerEvent) => {
      const current = dragRef.current;
      const root = rootListRef.current;
      if (!current || current.pointerId !== event.pointerId) return;
      if (!current.active || !current.motion || !root || root.closest("[inert]")) {
        cancelDrag(true);
        return;
      }
      current.x = event.clientX;
      current.y = event.clientY;
      const bounds = root.getBoundingClientRect();
      const visibleRect = visibleScrollBounds(root, current.scroll);
      if (Math.abs(bounds.width - current.motion.listWidth) > 1 || Math.abs(bounds.height - current.motion.listHeight) > 1) {
        cancelDrag(true);
        return;
      }

      if (current.kind === "command") {
        const motion = current.motion;
        const resolved = resolveCommandTarget(current, bounds, visibleRect, motion);
        if (!resolved) {
          cancelDrag(true);
          return;
        }
        applyCommandPeers(motion, resolved);
        dragRef.current = null;
        if (current.frame !== undefined) cancelAnimationFrame(current.frame);
        if (root.hasPointerCapture(current.pointerId)) {
          try { root.releasePointerCapture(current.pointerId); } catch { /* ignore */ }
        }
        landingRef.current = current;
        clearDropIndicators(root);
        root.dataset.commandDragLanding = "";
        root.removeAttribute("data-command-sidebar-dragging");
        const destTop = commandLandingTop(motion, resolved);
        if (destTop !== null) {
          setOffsetY(current.sourceEl, destTop - motion.sourceRow.top);
        }
        void commitMoveCommand(current.sourceId, resolved.drop).then(
          () => {
            if (landingRef.current === current) requestAnimationFrame(() => finishLanding(current));
          },
          () => finishLanding(current),
        );
      } else {
        const motion = current.motion;
        const resolved = resolveGroupTarget(current, bounds, visibleRect, motion);
        if (!resolved) {
          cancelDrag(true);
          return;
        }
        applyGroupPeers(motion, resolved);
        dragRef.current = null;
        if (current.frame !== undefined) cancelAnimationFrame(current.frame);
        if (root.hasPointerCapture(current.pointerId)) {
          try { root.releasePointerCapture(current.pointerId); } catch { /* ignore */ }
        }
        landingRef.current = current;
        clearDropIndicators(root);
        root.dataset.commandDragLanding = "";
        root.removeAttribute("data-command-sidebar-dragging");
        const destTop = motion.slotTops[resolved.targetGroupIndex] ?? motion.sourceGroup.top;
        setOffsetY(current.sourceEl, destTop - motion.sourceGroup.top);
        void commitReorderGroup(current.sourceGroup, resolved.targetGroup, resolved.position).then(
          () => {
            if (landingRef.current === current) requestAnimationFrame(() => finishLanding(current));
          },
          () => finishLanding(current),
        );
      }
    };
    const onPointerCancel = (event: PointerEvent) => {
      if (dragRef.current?.pointerId === event.pointerId) cancelDrag(true);
    };
    const onBlur = () => cancelDrag(true);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !dragRef.current) return;
      event.preventDefault();
      event.stopPropagation();
      cancelDrag(true);
    };
    win.addEventListener("pointermove", onPointerMove, true);
    win.addEventListener("pointerup", onPointerUp, true);
    win.addEventListener("pointercancel", onPointerCancel, true);
    win.addEventListener("blur", onBlur);
    win.addEventListener("keydown", onKeyDown, true);
    return () => {
      win.removeEventListener("pointermove", onPointerMove, true);
      win.removeEventListener("pointerup", onPointerUp, true);
      win.removeEventListener("pointercancel", onPointerCancel, true);
      win.removeEventListener("blur", onBlur);
      win.removeEventListener("keydown", onKeyDown, true);
    };
  }, [cancelDrag, finishLanding, updateDragFrame, commitMoveCommand, commitReorderGroup]);

  function changeSort(value: string) {
    if (pendingChange.current) return;
    const option = commandSortOptions.find(([order]) => order === value);
    if (option) repository.setSortOrder(option[0]);
  }

  function expandGroup(group: string) {
    const update = filtering ? setSearchCollapsed : setCollapsed;
    update(current => {
      if (!current.has(group)) return current;
      const next = new Set(current);
      next.delete(group);
      return next;
    });
  }

  function toggleGroup(group: string) {
    const update = filtering ? setSearchCollapsed : setCollapsed;
    update(current => {
      const next = new Set(current);
      if (next.has(group)) next.delete(group);
      else next.add(group);
      return next;
    });
  }

  function togglePin(command: SavedCommand) {
    const commands = saved.commands.map(item => item.id === command.id ? { ...item, pinned: !item.pinned } : item);
    return saveChange(commands);
  }

  return <aside id="commands-panel" className="connection-browser command-sidebar" aria-label="常用指令面板" hidden={!open} inert={disabled}>
    {open && <>
      <header className="connection-browser-heading">
        <h1>常用指令</h1>
        <Menu.Root modal={false} open={!blocked && sortOpen} onOpenChange={setSortOpen}>
          <SuTermTooltip content="排序命令" side="bottom" disabled={sortOpen}>
            <Menu.Trigger asChild data-ui-popup-trigger="">
              <Button size="sm" variant="ghost" data-icon-only aria-label="排序命令"
                aria-description="可拖动指令或分组调整顺序，拖动后自动切换为手动排序"
                disabled={!ready || saving}>
                <ListOrdered size={15} aria-hidden="true" />
              </Button>
            </Menu.Trigger>
          </SuTermTooltip>
          <Menu.Portal>
            <Menu.Content className="sk-menu-content sk-scroll" data-sk-menu-content="" data-sk-primitive="dropdown-menu"
              align="end" sideOffset={6} collisionPadding={12} loop>
              <Menu.RadioGroup aria-label="命令排序方式" value={sortOrder} onValueChange={changeSort}>
                {commandSortOptions.map(([value, label]) => <Menu.RadioItem key={value} value={value} className="sk-menu-item">
                  <span className="command-sidebar-sort-indicator"><Menu.ItemIndicator><Check size={14} aria-hidden="true" /></Menu.ItemIndicator></span>
                  <span>{label}</span>
                </Menu.RadioItem>)}
              </Menu.RadioGroup>
            </Menu.Content>
          </Menu.Portal>
        </Menu.Root>
        <SuTermTooltip content="新建命令" side="bottom">
          <IconButton icon="plus" size="sm" label="新建命令" aria-haspopup="dialog" disabled={!ready || saving} onClick={event => onEdit(undefined, event.currentTarget)} />
        </SuTermTooltip>
        <SuTermTooltip content="管理命令" side="bottom">
          <IconButton icon="more" size="sm" label="管理命令" aria-haspopup="dialog" disabled={saving} onClick={event => onManage(event.currentTarget)} />
        </SuTermTooltip>
      </header>
      <div className="connection-browser-filters">
        <SearchField label="搜索命令" placeholder="搜索命令" value={query} onValueChange={value => {
          setQuery(value);
          setSearchCollapsed(new Set());
        }} />
      </div>
      <div className="connection-browser-results" role="status" aria-label="匹配命令数量">
        匹配 {visible.length} 条命令，共 {saved.commands.length} 条
      </div>
      <div className="connection-browser-results-area">
        {saveError && <p className="command-sidebar-error" role="alert">{saveError}</p>}
        <div className="connection-list-frame" data-framed={visible.length > 0 || undefined}>
          <div className="connection-browser-list sk-scroll" ref={bindList}>
            {visible.length > 0 ? <ul
              ref={rootListRef}
              className="connection-host-list command-sidebar-tree"
              aria-label="命令列表"
              onPointerDownCapture={event => { if (event.isPrimary) suppressClickPointerRef.current = null; }}
              onPointerDown={event => {
                if (reorderDisabled || dragRef.current || landingRef.current || event.button !== 0 || !event.isPrimary || !(event.target instanceof Element)) return;
                if (event.target.closest("[data-command-action], [data-command-group-add]")) return;
                const root = event.currentTarget;
                const cmdRow = event.target.closest<HTMLElement>(commandRowSelector);
                if (cmdRow && root.contains(cmdRow)) {
                  if (!canDragCommands) return;
                  const sourceId = cmdRow.dataset.commandId;
                  if (!sourceId) return;
                  const handle = event.target.closest<HTMLButtonElement>(commandHandleSelector);
                  const fromHandle = Boolean(handle && cmdRow.contains(handle));
                  if (fromHandle) {
                    event.preventDefault();
                    handle!.focus({ preventScroll: true });
                  }
                  const sourceGroup = cmdRow.closest<HTMLElement>(groupSelector)?.dataset.commandGroup ?? "";
                  dragRef.current = {
                    kind: "command",
                    sourceId,
                    sourceGroup,
                    sourceEl: cmdRow,
                    pointerId: event.pointerId,
                    fromHandle,
                    scope: reorderScope,
                    startX: event.clientX,
                    startY: event.clientY,
                    gripOffset: event.clientY - cmdRow.getBoundingClientRect().top,
                    x: event.clientX,
                    y: event.clientY,
                    active: false,
                    scroll: scrollContainer(root),
                    motion: null,
                    target: null,
                  };
                  return;
                }
                const heading = event.target.closest<HTMLElement>(".command-group-heading");
                const groupEl = heading?.closest<HTMLElement>(groupSelector);
                if (groupEl && root.contains(groupEl)) {
                  if (!canDragGroups) return;
                  const handle = event.target.closest<HTMLButtonElement>(groupHandleSelector);
                  const fromHandle = Boolean(handle && groupEl.contains(handle));
                  if (fromHandle) {
                    event.preventDefault();
                    handle!.focus({ preventScroll: true });
                  }
                  dragRef.current = {
                    kind: "group",
                    sourceGroup: groupEl.dataset.commandGroup ?? "",
                    sourceEl: groupEl,
                    pointerId: event.pointerId,
                    fromHandle,
                    scope: reorderScope,
                    startX: event.clientX,
                    startY: event.clientY,
                    gripOffset: event.clientY - groupEl.getBoundingClientRect().top,
                    x: event.clientX,
                    y: event.clientY,
                    active: false,
                    scroll: scrollContainer(root),
                    motion: null,
                    target: null,
                  };
                }
              }}
              onLostPointerCapture={event => {
                if (dragRef.current?.pointerId === event.pointerId) cancelDrag(true);
              }}
              onClickCapture={event => {
                if (event.detail === 0 || suppressClickPointerRef.current === null) return;
                const native = event.nativeEvent;
                if (native instanceof PointerEvent && native.pointerId !== suppressClickPointerRef.current) return;
                suppressClickPointerRef.current = null;
                event.preventDefault();
                event.stopPropagation();
              }}
              onKeyDown={event => {
                if (reorderDisabled || dragRef.current || landingRef.current || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
                  || (event.key !== "ArrowUp" && event.key !== "ArrowDown")
                  || !(event.target instanceof HTMLButtonElement)) return;
                const up = event.key === "ArrowUp";
                if (event.target.matches(commandHandleSelector)) {
                  const row = event.target.closest<HTMLElement>(commandRowSelector);
                  const sourceId = row?.dataset.commandId;
                  if (!sourceId) return;
                  const groupIndex = groups.findIndex(section => section.commands.some(item => item.id === sourceId));
                  if (groupIndex < 0) return;
                  const section = groups[groupIndex];
                  const commandIndex = section.commands.findIndex(item => item.id === sourceId);
                  event.preventDefault();
                  let drop: CommandSidebarDropTarget | null = null;
                  if (up) {
                    if (commandIndex > 0) {
                      drop = { kind: "command", id: section.commands[commandIndex - 1].id, position: "before" };
                    } else if (groupIndex > 0) {
                      const previousGroup = groups[groupIndex - 1].group;
                      expandGroup(previousGroup);
                      drop = { kind: "group", group: previousGroup, position: "end" };
                    }
                  } else if (commandIndex < section.commands.length - 1) {
                    drop = { kind: "command", id: section.commands[commandIndex + 1].id, position: "after" };
                  } else if (groupIndex < groups.length - 1) {
                    const nextGroup = groups[groupIndex + 1].group;
                    expandGroup(nextGroup);
                    drop = { kind: "group", group: nextGroup, position: "start" };
                  }
                  if (drop) {
                    pendingKeyboardFocusRef.current = { kind: "command", id: sourceId };
                    void commitMoveCommand(sourceId, drop);
                  }
                  return;
                }
                if (event.target.matches(groupHandleSelector)) {
                  const groupEl = event.target.closest<HTMLElement>(groupSelector);
                  const sourceGroup = groupEl?.dataset.commandGroup;
                  if (sourceGroup === undefined) return;
                  const groupIndex = groups.findIndex(section => section.group === sourceGroup);
                  if (groupIndex < 0) return;
                  event.preventDefault();
                  const targetIndex = up ? groupIndex - 1 : groupIndex + 1;
                  if (targetIndex >= 0 && targetIndex < groups.length) {
                    pendingKeyboardFocusRef.current = { kind: "group", group: sourceGroup };
                    void commitReorderGroup(sourceGroup, groups[targetIndex].group, up ? "before" : "after");
                  }
                }
              }}
            >
              {groups.map(({ group, commands }) => {
                const expanded = !(filtering ? searchCollapsed : collapsed).has(group);
                return <CommandGroup
                  key={group}
                  group={group}
                  count={commands.length}
                  expanded={expanded}
                  reorderable={canDragGroups}
                  reorderDisabled={reorderDisabled}
                  createDisabled={!ready || saving}
                  onToggle={() => toggleGroup(group)}
                  onCreateInGroup={(targetGroup, source) => onEdit(undefined, source, targetGroup)}
                >
                  {expanded && commands.map(command => <CommandRow
                    key={command.id}
                    command={command}
                    target={target}
                    saving={saving}
                    reorderable={canDragCommands}
                    reorderDisabled={reorderDisabled}
                    onSelect={onSelect}
                    onPin={item => void togglePin(item)}
                    onEdit={(item, source) => onEdit(item, source)}
                  />)}
                </CommandGroup>;
              })}
            </ul> : <EmptyState title={!ready ? "命令仓库不可用" : filtering ? "没有匹配的命令" : "暂无命令"}
              icon="code" description={!ready ? saved.message : filtering ? "试试其他关键词。" : "从右上角新建命令。"} />}
          </div>
        </div>
      </div>
      <footer className="hosts-page-footer">
        <span aria-label="命令数量">{filtering ? `${visible.length} / ${saved.commands.length}` : saved.commands.length} 条命令</span>
        <span aria-live="polite">{target ? "填入当前 SSH 终端" : "请先连接 SSH 终端"}</span>
      </footer>
    </>}
  </aside>;
}
