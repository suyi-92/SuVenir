import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { Button, Dialog, IconButton, type DialogProps } from "@sukit/primitives";
import type { CommandDropPosition } from "./command-storage";

interface ShellCommandListProps {
  children: ReactNode;
  as?: "div" | "ul";
  className?: string;
  id?: string;
  hidden?: boolean;
  "aria-label"?: string;
  "data-shell-command-background"?: boolean;
  "data-reorder-scope"?: string;
  "data-reorder-disabled"?: boolean;
  onReorder?(sourceId: string, targetId: string, position: CommandDropPosition): void | Promise<unknown>;
}

interface CommandSlot {
  card: HTMLElement;
  top: number;
  height: number;
}

interface CommandMotion {
  slots: CommandSlot[];
  source: number;
  target: number;
  moved: Set<number>;
  width: number;
  height: number;
  scrollLimit: number;
}

interface CommandDrag {
  list: HTMLElement;
  card: HTMLElement;
  handle: HTMLButtonElement;
  pointerId: number;
  scope: string | undefined;
  startX: number;
  startY: number;
  gripOffset: number;
  x: number;
  y: number;
  scroll: Element | null;
  frame?: number;
  motion: CommandMotion | null;
}

const commandCardSelector = "[data-command-id]";
import { HORIZONTAL_GRIP_ICON } from "./HorizontalGripIcon";
const dragOffsetProperty = "--shell-command-drag-offset";
const CommandReorder = createContext<"absent" | "enabled" | "disabled">("absent");

function hasTextSelection(surface: Element) {
  const selection = surface.ownerDocument.getSelection();
  return selection && !selection.isCollapsed && selection.containsNode(surface, true);
}

function scrollContainer(element: HTMLElement): Element | null {
  const doc = element.ownerDocument;
  for (let parent: HTMLElement | null = element; parent; parent = parent.parentElement) {
    if (/^(auto|scroll)$/u.test(getComputedStyle(parent).overflowY)) return parent;
  }
  return doc.scrollingElement;
}

function commandLane(list: HTMLElement, card: HTMLElement) {
  return Array.from(list.children).filter((child): child is HTMLElement => child instanceof HTMLElement
    && child.matches(commandCardSelector) && child.dataset.commandPinned === card.dataset.commandPinned);
}

function dragOffset(card: HTMLElement) {
  return Number.parseFloat(getComputedStyle(card).translate.split(" ")[1]) || 0;
}

function measureMotion({ list, card, scroll }: CommandDrag): CommandMotion {
  const bounds = list.getBoundingClientRect();
  const cards = commandLane(list, card);
  const source = cards.indexOf(card);
  const slots = cards.map(card => {
    const rect = card.getBoundingClientRect();
    return { card, top: rect.top - bounds.top - dragOffset(card), height: rect.height };
  });
  return { slots, source, target: source, moved: new Set(), width: bounds.width, height: bounds.height,
    scrollLimit: scroll ? scroll.scrollHeight - scroll.clientHeight : 0 };
}

function scrollBounds({ list, scroll }: CommandDrag) {
  const doc = list.ownerDocument;
  const viewportHeight = doc.documentElement.clientHeight;
  const bounds = scroll && scroll !== doc.scrollingElement ? scroll.getBoundingClientRect() : { top: 0, bottom: viewportHeight };
  return { top: Math.max(0, bounds.top), bottom: Math.min(viewportHeight, bounds.bottom),
    contentEdge: scroll ? bounds.top + scroll.clientTop + scroll.clientHeight : viewportHeight };
}

function scrollAtPointer(drag: CommandDrag, bounds: DOMRect, visible: ReturnType<typeof scrollBounds>, motion: CommandMotion) {
  const { scroll, x, y } = drag;
  if (!scroll || motion.scrollLimit <= 0 || x < bounds.left || x >= bounds.right) return;
  const { top, bottom } = visible;
  if (y < top || y >= bottom) return;
  const edge = Math.min(40, (bottom - top) / 4);
  const distance = y < top + edge ? y - (top + edge) : Math.max(0, y - (bottom - edge));
  if (distance) {
    const next = scroll.scrollTop + Math.sign(distance) * Math.ceil(Math.abs(distance) / 3);
    scroll.scrollTop = Math.max(0, Math.min(motion.scrollLimit, next));
  }
}

function setDragOffset(card: HTMLElement, offset: number) {
  if (offset) card.style.setProperty(dragOffsetProperty, `0 ${offset}px`);
  else card.style.removeProperty(dragOffsetProperty);
}

function slotAtPointer(drag: CommandDrag, bounds: DOMRect, visible: ReturnType<typeof scrollBounds>, motion: CommandMotion) {
  const { x, y, gripOffset } = drag;
  const { slots, source } = motion;
  const localY = y - bounds.top;
  const lastSlot = slots[slots.length - 1];
  if (x < bounds.left || x >= bounds.right || y < visible.top || y >= visible.bottom
    || localY < slots[0].top || localY >= lastSlot.top + lastSlot.height) return source;

  // Collision uses the original slot centers, even while the visible cards slide aside.
  const center = localY - gripOffset + slots[source].height / 2;
  let target = source;
  while (target > 0 && center < slots[target - 1].top + slots[target - 1].height / 2) target--;
  while (target < slots.length - 1 && center >= slots[target + 1].top + slots[target + 1].height / 2) target++;
  return target;
}

function placePeers(motion: CommandMotion, target: number) {
  const { slots, source, target: previous, moved } = motion;
  if (previous === target) return;
  slots[previous].card.removeAttribute("data-command-drop");
  motion.target = target;
  if (target !== source) slots[target].card.dataset.commandDrop = target < source ? "before" : "after";

  const sourceSlot = slots[source];
  const above = slots[source - 1], below = slots[source + 1];
  const shiftDown = above ? sourceSlot.top - (above.top + above.height) + sourceSlot.height : 0;
  const shiftUp = below ? sourceSlot.top - below.top : 0;
  for (let index = Math.min(previous, target); index <= Math.max(previous, target); index++) {
    if (index === source) continue;
    const shift = index < source && index >= target ? shiftDown : index > source && index <= target ? shiftUp : 0;
    setDragOffset(slots[index].card, shift);
    if (shift) moved.add(index);
  }
}

function previewDrag(drag: CommandDrag, bounds: DOMRect, visible: ReturnType<typeof scrollBounds>, motion: CommandMotion) {
  const { top, height, card } = motion.slots[motion.source];
  // Contain the card below the list toolbar and within the original scroll extent.
  const contentBottom = Math.max(bounds.bottom, visible.contentEdge + motion.scrollLimit - (drag.scroll?.scrollTop ?? 0));
  const cardTop = Math.max(bounds.top, Math.min(drag.y - drag.gripOffset, contentBottom - height));
  setDragOffset(card, cardTop - bounds.top - top);
  placePeers(motion, slotAtPointer(drag, bounds, visible, motion));
}

function stopPointer(drag: CommandDrag) {
  if (drag.frame !== undefined) cancelAnimationFrame(drag.frame);
  if (drag.handle.hasPointerCapture(drag.pointerId)) drag.handle.releasePointerCapture(drag.pointerId);
}

function clearMotion(drag: CommandDrag, animate: boolean, rebase = false) {
  const { list, card, motion } = drag;
  if (!motion) return [];
  const { slots, source, target, moved } = motion;
  const win = list.ownerDocument.defaultView;
  const shouldAnimate = animate && list.isConnected && !list.closest("[inert]") && win
    && !win.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const touched = [source, ...moved].map(index => slots[index]);
  const listTop = rebase && shouldAnimate ? list.getBoundingClientRect().top : 0;
  const previous = shouldAnimate ? touched.map(({ card, top }) => {
    if (!rebase) return card.getBoundingClientRect().top;
    // The DOM has reordered. Recover the pre-update position from the old slot and the current translation.
    return listTop + top + dragOffset(card);
  }) : [];
  list.removeAttribute("data-command-dragging");
  list.removeAttribute("data-command-drag-landing");
  card.removeAttribute("data-command-drag-source");
  slots[target].card.removeAttribute("data-command-drop");
  for (const slot of touched) setDragOffset(slot.card, 0);

  const animations: Animation[] = [];
  if (shouldAnimate) touched.forEach(({ card }, index) => {
    if (card.parentElement !== list) return;
    const offset = previous[index] - card.getBoundingClientRect().top;
    if (Math.abs(offset) >= .5) animations.push(card.animate(
      [{ translate: `0 ${offset}px` }, { translate: "0 0px" }],
      { duration: 160, easing: "cubic-bezier(.2, .75, .25, 1)" },
    ));
  });
  return animations;
}

async function requestReorder(onReorder: NonNullable<ShellCommandListProps["onReorder"]>,
  source: HTMLElement, target: HTMLElement, position: CommandDropPosition) {
  await onReorder(source.dataset.commandId!, target.dataset.commandId!, position);
}

/** Reorder gestures use display DOM geometry. Only the final move crosses the native window bridge. */
export function ShellCommandList({ children, as: List = "div", className = "shell-command-list", id, hidden, "aria-label": label = "已保存命令",
  "data-shell-command-background": background = true, "data-reorder-scope": scope, "data-reorder-disabled": disabled, onReorder }: ShellCommandListProps) {
  const list = useRef<HTMLElement | null>(null);
  const bindList = useCallback((element: HTMLElement | null) => { list.current = element; }, []);
  const drag = useRef<CommandDrag | null>(null);
  const landing = useRef<CommandDrag | null>(null);
  const animations = useRef<Animation[]>([]);
  const gesturePointer = useRef<number | null>(null);
  const reorder = typeof onReorder !== "function" ? "absent" : disabled ? "disabled" : "enabled";
  const cancelDrag = useCallback((animate: boolean) => {
    const current = drag.current;
    if (!current) return;
    drag.current = null;
    stopPointer(current);
    if (current.motion) animations.current = clearMotion(current, animate);
  }, []);
  const finishLanding = useCallback((current: CommandDrag) => {
    if (landing.current !== current) return;
    landing.current = null;
    animations.current = clearMotion(current, true, true);
  }, []);

  useLayoutEffect(() => {
    const current = drag.current;
    if (current && (current.scope !== scope || reorder !== "enabled")) cancelDrag(false);
    const pending = landing.current;
    const motion = pending?.motion;
    if (!pending || !motion || pending.scope === scope) return;
    const lane = commandLane(pending.list, pending.card);
    // A busy snapshot can keep the old order while the native owner saves.
    if (reorder !== "disabled" || lane.length !== motion.slots.length || lane.some((card, index) => card !== motion.slots[index].card)) {
      finishLanding(pending);
    }
  }, [scope, reorder, cancelDrag, finishLanding]);
  useLayoutEffect(() => () => {
    cancelDrag(false);
    if (landing.current) clearMotion(landing.current, false);
    landing.current = null;
    for (const animation of animations.current) animation.cancel();
  }, [cancelDrag]);
  useEffect(() => {
    const win = list.current?.ownerDocument.defaultView;
    const blur = () => cancelDrag(true);
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !drag.current) return;
      event.preventDefault();
      event.stopPropagation();
      cancelDrag(true);
    };
    // Embedded dialogs may handle Escape during document capture.
    win?.addEventListener("keydown", escape, true);
    win?.addEventListener("blur", blur);
    return () => {
      win?.removeEventListener("keydown", escape, true);
      win?.removeEventListener("blur", blur);
    };
  }, [cancelDrag]);

  const scrollDuringDrag = () => {
    const current = drag.current;
    if (!current?.motion) return;
    if (!current.handle.isConnected || current.list.closest("[inert]")) { cancelDrag(false); return; }
    const motion = current.motion;
    let bounds = current.list.getBoundingClientRect();
    if (bounds.width !== motion.width || bounds.height !== motion.height) { cancelDrag(false); return; }
    const visible = scrollBounds(current);
    const before = current.scroll?.scrollTop;
    scrollAtPointer(current, bounds, visible, motion);
    if (current.scroll?.scrollTop !== before) bounds = current.list.getBoundingClientRect();
    previewDrag(current, bounds, visible, motion);
    current.frame = requestAnimationFrame(scrollDuringDrag);
  };

  return <CommandReorder.Provider value={reorder}>
    <List ref={bindList} className={className} id={id} hidden={hidden} aria-label={label}
      data-command-reorder-list data-shell-command-background={background || undefined}
      onPointerDownCapture={event => { if (event.isPrimary) gesturePointer.current = null; }}
      onPointerDown={event => {
        if (reorder !== "enabled" || drag.current || landing.current || event.button !== 0 || !event.isPrimary || !(event.target instanceof Element)) return;
        const handle = event.target.closest(reorderHandleSelector);
        if (!(handle instanceof HTMLButtonElement)) return;
        const card = handle.closest<HTMLElement>(commandCardSelector);
        const root = event.currentTarget;
        if (!card || card.parentElement !== root) return;
        const { pointerId, clientX: x, clientY: y } = event;
        handle.setPointerCapture(pointerId);
        gesturePointer.current = pointerId;
        drag.current = { list: root, card, handle, pointerId, scope, startX: x, startY: y,
          gripOffset: y - card.getBoundingClientRect().top, x, y, scroll: scrollContainer(root), motion: null };
        event.preventDefault();
        handle.focus({ preventScroll: true });
      }}
      onPointerMove={event => {
        const current = drag.current;
        if (!current || current.pointerId !== event.pointerId) return;
        current.x = event.clientX;
        current.y = event.clientY;
        if (!current.motion) {
          if (Math.hypot(current.x - current.startX, current.y - current.startY) < 4) return;
          for (const animation of animations.current) animation.cancel();
          animations.current = [];
          current.motion = measureMotion(current);
          current.list.ownerDocument.getSelection()?.removeAllRanges();
          current.list.dataset.commandDragging = "";
          current.card.dataset.commandDragSource = "";
          scrollDuringDrag();
        }
        event.preventDefault();
      }}
      onPointerUp={event => {
        const current = drag.current;
        if (!current || current.pointerId !== event.pointerId) return;
        const motion = current.motion;
        const hit = current.list.ownerDocument.elementFromPoint(event.clientX, event.clientY);
        if (!motion || !onReorder || current.list.closest("[inert]") || !current.list.contains(hit)) {
          cancelDrag(true);
          return;
        }
        current.x = event.clientX;
        current.y = event.clientY;
        const bounds = current.list.getBoundingClientRect();
        const target = slotAtPointer(current, bounds, scrollBounds(current), motion);
        if (target === motion.source || bounds.width !== motion.width || bounds.height !== motion.height) {
          cancelDrag(true);
          return;
        }
        placePeers(motion, target);
        drag.current = null;
        stopPointer(current);
        landing.current = current;
        current.list.dataset.commandDragLanding = "";
        current.list.removeAttribute("data-command-dragging");
        const from = motion.slots[motion.source], to = motion.slots[target];
        const up = target < motion.source;
        to.card.removeAttribute("data-command-drop");
        setDragOffset(from.card, to.top - from.top + (up ? 0 : to.height - from.height));
        void requestReorder(onReorder, from.card, to.card, up ? "before" : "after")
          .then(() => {
            if (landing.current === current) requestAnimationFrame(() => finishLanding(current));
          }, () => finishLanding(current));
      }}
      onPointerCancel={event => { if (drag.current?.pointerId === event.pointerId) cancelDrag(true); }}
      onLostPointerCapture={event => { if (drag.current?.pointerId === event.pointerId) cancelDrag(true); }}
      onClickCapture={event => {
        const click = event.nativeEvent;
        if (event.detail === 0 || gesturePointer.current === null
          || click instanceof PointerEvent && click.pointerId !== gesturePointer.current) return;
        gesturePointer.current = null;
        event.preventDefault();
        event.stopPropagation();
      }}
      onKeyDown={event => {
        if (reorder !== "enabled" || !onReorder || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
          || (event.key !== "ArrowUp" && event.key !== "ArrowDown")
          || !(event.target instanceof HTMLButtonElement) || !event.target.matches(reorderHandleSelector)) return;
        const card = event.target.closest<HTMLElement>(commandCardSelector);
        if (!card || card.parentElement !== event.currentTarget) return;
        event.preventDefault();
        if (drag.current || landing.current) return;
        const up = event.key === "ArrowUp";
        const neighbor = up ? card.previousElementSibling : card.nextElementSibling;
        if (neighbor instanceof HTMLElement && neighbor.matches(commandCardSelector) && neighbor.dataset.commandPinned === card.dataset.commandPinned) {
          void requestReorder(onReorder, card, neighbor, up ? "before" : "after").catch(() => undefined);
        }
      }}
    >{children}</List>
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

const reorderHandleSelector = "button[data-shell-command-reorder]";

export function ShellCommandReorderHandle({ name }: { name?: string }) {
  const reorder = useContext(CommandReorder);
  if (reorder === "absent") return null;
  return <IconButton icon={HORIZONTAL_GRIP_ICON} size="sm" data-shell-command-reorder
    label={name ? `调整「${name}」的顺序` : "调整命令顺序"}
    aria-disabled={reorder === "disabled" || undefined} aria-keyshortcuts="ArrowUp ArrowDown"
    onClick={event => event.stopPropagation()} />;
}

export function ShellCommandCard({ children, "data-selected": selected, "data-command-id": id,
  "data-command-pinned": pinned, "data-command-name": name, onClick }: {
  children: ReactNode; "data-selected": boolean; "data-command-id"?: string; "data-command-pinned"?: boolean; "data-command-name"?: string; onClick?(): void;
}) {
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
    {id && <ShellCommandReorderHandle name={name} />}
    {children}
  </section>;
}

/** The library may live in its own webview. Open the editor in that same surface. */
export function ShellCommandEditorDialog(props: Pick<DialogProps, "open" | "onOpenChange" | "title" | "children" | "footer">) {
  return <Dialog {...props} modal={false} draggable dismissOnOutsidePointer={false} />;
}

export function ShellCommandFillButton({ disabled, onClick, "data-native-focus-key": focusKey }: {
  disabled: boolean;
  onClick(): void;
  "data-native-focus-key"?: string;
}) {
  const armed = useRef(false);
  useEffect(() => {
    function disarm() { armed.current = false; }
    window.addEventListener("blur", disarm);
    return () => window.removeEventListener("blur", disarm);
  }, []);

  return <Button type="button" disabled={disabled} onClick={onClick} data-native-focus-key={focusKey}
    onBlur={() => { armed.current = false; }}
    onKeyDown={event => {
      if (event.key !== "Enter") return;
      // Hold focus here until keyup so repeated Enter cannot reach the terminal.
      event.preventDefault();
      if (!event.repeat && !event.nativeEvent.isComposing && event.keyCode !== 229) armed.current = true;
    }}
    onKeyUp={event => {
      if (event.key !== "Enter") return;
      const wasArmed = armed.current;
      armed.current = false;
      event.preventDefault();
      if (wasArmed && !disabled && !event.nativeEvent.isComposing && event.keyCode !== 229) event.currentTarget.click();
    }}>填入终端</Button>;
}
