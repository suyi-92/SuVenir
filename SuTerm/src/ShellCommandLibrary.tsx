import { useRef, type ReactNode } from "react";
import { Dialog, type DialogProps } from "@mono-ui/core";

function hasTextSelection(surface: Element) {
  const selection = surface.ownerDocument.getSelection();
  return selection && !selection.isCollapsed && selection.containsNode(surface, true);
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

export function ShellCommandCard({ children, "data-selected": selected, onClick }: {
  children: ReactNode; "data-selected": boolean; onClick?(): void;
}) {
  return <section className="shell-command-item shell-command-card" data-selected={selected} onClick={event => {
    const card = event.currentTarget;
    const target = event.target;
    if (!onClick || event.defaultPrevented || !(target instanceof Element) || !card.contains(target)) return;
    const button = target.closest("button");
    if (button && !button.hasAttribute("data-shell-command-select")) return;
    if (event.detail > 0 && hasTextSelection(card)) return;
    card.querySelector<HTMLButtonElement>("[data-shell-command-select]")?.focus({ preventScroll: true });
    onClick();
  }}>{children}</section>;
}

/** The library may live in its own webview. Open the editor in that same surface. */
export function ShellCommandEditorDialog(props: Pick<DialogProps, "open" | "onOpenChange" | "title" | "children" | "footer">) {
  return <Dialog {...props} draggable={false} dismissOnOutsidePointer={false} />;
}
