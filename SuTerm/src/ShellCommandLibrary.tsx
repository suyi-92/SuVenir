import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { Dialog, type DialogProps } from "@mono-ui/core";
import { GripVertical } from "lucide-react";

type CommandDropPosition = "before" | "after";
interface ShellCommandListProps {
  children: ReactNode;
  className?: string;
  "aria-label"?: string;
  "data-shell-command-background"?: boolean;
  "data-reorder-scope"?: string;
  "data-reorder-disabled"?: boolean;
  onReorder?(sourceId: string, targetId: string, position: CommandDropPosition): void;
}

interface CommandDrop {
  card: HTMLElement;
  position: CommandDropPosition;
}

interface CommandDrag {
  list: HTMLDivElement;
  card: HTMLElement;
  handle: HTMLButtonElement;
  pointerId: number;
  startX: number;
  startY: number;
  x: number;
  y: number;
  scroll: Element | null;
  frame?: number;
  active: boolean;
  drop: CommandDrop | null;
}

const commandCardSelector = ".shell-command-card[data-command-id]";
const reorderHandleSelector = ".shell-command-reorder";
const CommandReorder = createContext<"absent" | "enabled" | "disabled">("absent");

function hasTextSelection(surface: Element) {
  const selection = surface.ownerDocument.getSelection();
  return selection && !selection.isCollapsed && selection.containsNode(surface, true);
}

function scrollContainer(element: HTMLElement): Element | null {
  const doc = element.ownerDocument;
  for (let parent: HTMLElement | null = element; parent; parent = parent.parentElement) {
    if (parent.scrollHeight > parent.clientHeight && /^(auto|scroll)$/u.test(getComputedStyle(parent).overflowY)) return parent;
  }
  return doc.scrollingElement;
}

function dropAtPointer({ list, card: source, x, y }: CommandDrag): CommandDrop | null {
  const card = list.ownerDocument.elementFromPoint(x, y)?.closest<HTMLElement>(commandCardSelector);
  if (!card || card.parentElement !== list || card === source || card.dataset.commandPinned !== source.dataset.commandPinned) return null;
  const bounds = card.getBoundingClientRect();
  const position = y < bounds.top + bounds.height / 2 ? "before" : "after";
  const neighbor = position === "before" ? card.previousElementSibling : card.nextElementSibling;
  return neighbor === source ? null : { card, position };
}

function showDrop(drag: CommandDrag, drop: CommandDrop | null) {
  if (drag.drop?.card === drop?.card && drag.drop?.position === drop?.position) return;
  drag.drop?.card.removeAttribute("data-command-drop");
  drag.drop = drop;
  if (drop) drop.card.dataset.commandDrop = drop.position;
}

function scrollAtPointer({ list, scroll, x, y }: CommandDrag) {
  if (!scroll) return;
  const doc = list.ownerDocument;
  const viewportHeight = doc.documentElement.clientHeight;
  const scrollBounds = scroll === doc.scrollingElement ? { top: 0, bottom: viewportHeight } : scroll.getBoundingClientRect();
  const top = Math.max(0, scrollBounds.top);
  const bottom = Math.min(viewportHeight, scrollBounds.bottom);
  const bounds = list.getBoundingClientRect();
  if (x < bounds.left || x >= bounds.right || y < top || y >= bottom) return;
  const edge = Math.min(40, (bottom - top) / 4);
  const distance = y < top + edge ? y - (top + edge) : Math.max(0, y - (bottom - edge));
  if (distance) scroll.scrollTop += Math.sign(distance) * Math.ceil(Math.abs(distance) / 3);
}

/** Reorder gestures use display DOM geometry. Only the final move crosses the native window bridge. */
export function ShellCommandList({ children, className = "shell-command-list", "aria-label": label = "已保存命令",
  "data-shell-command-background": background = true, "data-reorder-scope": scope, "data-reorder-disabled": disabled, onReorder }: ShellCommandListProps) {
  const list = useRef<HTMLDivElement>(null);
  const drag = useRef<CommandDrag | null>(null);
  const reorder = typeof onReorder !== "function" ? "absent" : disabled ? "disabled" : "enabled";
  const cancelDrag = useCallback(() => {
    const current = drag.current;
    if (!current) return;
    drag.current = null;
    if (current.frame !== undefined) cancelAnimationFrame(current.frame);
    current.card.removeAttribute("data-command-drag-source");
    current.list.removeAttribute("data-command-dragging");
    showDrop(current, null);
    if (current.handle.hasPointerCapture(current.pointerId)) current.handle.releasePointerCapture(current.pointerId);
  }, []);

  useLayoutEffect(() => cancelDrag, [scope, reorder, cancelDrag]);
  useEffect(() => {
    const win = list.current?.ownerDocument.defaultView;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !drag.current) return;
      event.preventDefault();
      event.stopPropagation();
      cancelDrag();
    };
    // Embedded dialogs may handle Escape during document capture.
    win?.addEventListener("keydown", escape, true);
    win?.addEventListener("blur", cancelDrag);
    return () => {
      win?.removeEventListener("keydown", escape, true);
      win?.removeEventListener("blur", cancelDrag);
    };
  }, [cancelDrag]);

  const scrollDuringDrag = () => {
    const current = drag.current;
    if (!current) return;
    if (!current.handle.isConnected || current.list.closest("[inert]")) { cancelDrag(); return; }
    const before = current.scroll?.scrollTop;
    scrollAtPointer(current);
    if (current.scroll?.scrollTop !== before) showDrop(current, dropAtPointer(current));
    current.frame = requestAnimationFrame(scrollDuringDrag);
  };

  return <CommandReorder.Provider value={reorder}>
    <div ref={list} className={className} aria-label={label} data-shell-command-background={background || undefined}
      onPointerDown={event => {
        if (reorder !== "enabled" || drag.current || event.button !== 0 || !event.isPrimary || !(event.target instanceof Element)) return;
        const handle = event.target.closest<HTMLButtonElement>(reorderHandleSelector);
        const card = handle?.closest<HTMLElement>(commandCardSelector);
        const root = event.currentTarget;
        if (!handle || !card || card.parentElement !== root) return;
        const { pointerId, clientX: x, clientY: y } = event;
        handle.setPointerCapture(pointerId);
        drag.current = { list: root, card, handle, pointerId, startX: x, startY: y, x, y, scroll: scrollContainer(root), active: false, drop: null };
        event.preventDefault();
        handle.focus({ preventScroll: true });
      }}
      onPointerMove={event => {
        const current = drag.current;
        if (!current || current.pointerId !== event.pointerId) return;
        current.x = event.clientX;
        current.y = event.clientY;
        if (!current.active) {
          if (Math.hypot(current.x - current.startX, current.y - current.startY) < 4) return;
          current.active = true;
          current.list.ownerDocument.getSelection()?.removeAllRanges();
          current.list.dataset.commandDragging = "";
          current.card.dataset.commandDragSource = "";
          current.frame = requestAnimationFrame(scrollDuringDrag);
        }
        showDrop(current, dropAtPointer(current));
        event.preventDefault();
      }}
      onPointerUp={event => {
        const current = drag.current;
        if (!current || current.pointerId !== event.pointerId) return;
        current.x = event.clientX;
        current.y = event.clientY;
        const drop = current.active && !current.list.closest("[inert]") ? dropAtPointer(current) : null;
        cancelDrag();
        if (drop) onReorder?.(current.card.dataset.commandId!, drop.card.dataset.commandId!, drop.position);
      }}
      onPointerCancel={event => { if (drag.current?.pointerId === event.pointerId) cancelDrag(); }}
      onLostPointerCapture={event => { if (drag.current?.pointerId === event.pointerId) cancelDrag(); }}
      onKeyDown={event => {
        if (reorder !== "enabled" || !onReorder || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
          || (event.key !== "ArrowUp" && event.key !== "ArrowDown")
          || !(event.target instanceof HTMLElement) || !event.target.matches(reorderHandleSelector)) return;
        const card = event.target.closest<HTMLElement>(commandCardSelector);
        if (!card || card.parentElement !== event.currentTarget) return;
        event.preventDefault();
        if (drag.current) return;
        const up = event.key === "ArrowUp";
        const neighbor = up ? card.previousElementSibling : card.nextElementSibling;
        if (neighbor instanceof HTMLElement && neighbor.matches(commandCardSelector) && neighbor.dataset.commandPinned === card.dataset.commandPinned) {
          onReorder(card.dataset.commandId!, neighbor.dataset.commandId!, up ? "before" : "after");
        }
      }}
    >{children}</div>
  </CommandReorder.Provider>;
}

// Pointer targets and text selection are only available in the display window.
export function ShellCommandLibrary({ children, onClick }: { children: ReactNode; onClick?(): void }) {
  const pressedBackground = useRef<Element | null>(null);
  return <div className="shell-commands shell-command-library" data-shell-commands data-shell-command-background
    onPointerDown={event => {
      const target = event.target;
      pressedBackground.current = target instanceof Element && target.hasAttribute("data-shell-command-background") ? target : null;
    }}
    onClick={event => {
      const background = pressedBackground.current;
      pressedBackground.current = null;
      if (onClick && background && event.target === background && !event.defaultPrevented && !hasTextSelection(event.currentTarget)) onClick();
    }}>{children}</div>;
}

export function ShellCommandCard({ children, "data-selected": selected, "data-command-id": id,
  "data-command-pinned": pinned, "data-command-name": name, onClick }: {
  children: ReactNode; "data-selected": boolean; "data-command-id"?: string; "data-command-pinned"?: boolean; "data-command-name"?: string; onClick?(): void;
}) {
  const reorder = useContext(CommandReorder);
  return <section className="shell-command-item shell-command-card" data-selected={selected} data-command-id={id} data-command-pinned={pinned} onClick={event => {
    const card = event.currentTarget;
    const target = event.target;
    if (!onClick || event.defaultPrevented || !(target instanceof Element) || !card.contains(target)) return;
    const button = target.closest("button");
    if (button && !button.hasAttribute("data-shell-command-select")) return;
    if (event.detail > 0 && hasTextSelection(card)) return;
    card.querySelector<HTMLButtonElement>("[data-shell-command-select]")?.focus({ preventScroll: true });
    onClick();
  }}>
    {reorder !== "absent" && id && <button type="button" className="shell-command-reorder" aria-disabled={reorder === "disabled" || undefined}
      aria-label={name ? `调整「${name}」的顺序` : "调整命令顺序"} aria-keyshortcuts="ArrowUp ArrowDown"
      onClick={event => event.stopPropagation()}>
      <GripVertical size={16} aria-hidden="true" />
    </button>}
    {children}
  </section>;
}

/** The library may live in its own webview. Open the editor in that same surface. */
export function ShellCommandEditorDialog(props: Pick<DialogProps, "open" | "onOpenChange" | "title" | "children" | "footer">) {
  return <Dialog {...props} draggable={false} dismissOnOutsidePointer={false} />;
}
