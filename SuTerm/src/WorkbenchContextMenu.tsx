import { cloneElement, useRef, type HTMLAttributes, type KeyboardEvent, type ReactElement } from "react";
import { ContextMenu, type ContextMenuItem } from "@sukit/primitives";
import { flushSync } from "react-dom";
import { writeTerminalClipboard } from "./terminal-clipboard";

export type WorkbenchMenuItem = ContextMenuItem & { onFocusAfterSelect?: () => void };

export function joinWorkbenchMenuGroups(groups: readonly (readonly WorkbenchMenuItem[])[]): WorkbenchMenuItem[] {
  const result: WorkbenchMenuItem[] = [];
  let groupIndex = 0;
  for (const group of groups) {
    if (!group.length) continue;
    if (groupIndex > 0) {
      result.push({ type: "separator", id: `sep-${groupIndex}` });
    }
    result.push(...group);
    groupIndex += 1;
  }
  return result;
}

export async function copyHostMetadata(
  value: string,
  label: string,
  notify: (title: string, options?: { tone?: "positive" }) => unknown,
): Promise<void> {
  const trimmed = value.trim();
  if (!trimmed) return;
  try {
    await writeTerminalClipboard(trimmed);
    notify(`${label}已复制`, { tone: "positive" });
  } catch {
    notify(`复制${label}失败，请重试。`);
  }
}

/** WebView2 and browser previews both open the same application menu for Menu / Shift+F10. */
function openKeyboardContextMenu(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== "ContextMenu" && !(event.key === "F10" && event.shiftKey)) return false;
  event.preventDefault();
  event.stopPropagation();
  const trigger = event.currentTarget;
  const rect = trigger.getBoundingClientRect();
  trigger.dispatchEvent(new MouseEvent("contextmenu", {
    bubbles: true, cancelable: true, button: 2, clientX: rect.left + 8, clientY: rect.bottom,
  }));
  return true;
}

export function WorkbenchContextMenu({ trigger, items, label, onOpenChange }: {
  trigger: ReactElement<HTMLAttributes<HTMLElement>>;
  items: WorkbenchMenuItem[];
  label: string;
  onOpenChange?(open: boolean): void;
}) {
  const pending = useRef<(() => void) | null>(null);
  return <ContextMenu label={label} onOpenChange={open => {
    if (open) pending.current = null;
    onOpenChange?.(open);
  }} items={items.map(item => item.type === "separator" || item.type === "label" ? item : {
    ...item, onSelect: () => {
      if (item.onFocusAfterSelect) {
        // The selection changes the layout now. Only focus waits for the menu's exit.
        pending.current = item.onFocusAfterSelect;
        flushSync(item.onSelect);
      } else pending.current = item.onSelect;
    },
  })} trigger={cloneElement(trigger, {
    onKeyDown(event) {
      if (!openKeyboardContextMenu(event)) trigger.props.onKeyDown?.(event);
    },
    onFocus(event) {
      trigger.props.onFocus?.(event);
      // The menu restores its trigger after exit. Only then may an action move
      // focus into another tab, pane or dialog, without the menu taking it back.
      const action = pending.current;
      pending.current = null;
      if (action) queueMicrotask(action);
    },
  })} />;
}
