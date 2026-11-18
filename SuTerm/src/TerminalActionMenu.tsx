import { useLayoutEffect, useRef, useState, type ReactElement, type RefObject } from "react";
import { DropdownMenu, type DropdownMenuItem } from "@mono-ui/core";

interface ActionGroup { label: string; items: DropdownMenuItem[] }

export function TerminalActionMenu({ trigger, triggerRef, groups, emergencyStop, onOpenChange }: {
  trigger: ReactElement;
  triggerRef: RefObject<HTMLButtonElement | null>;
  groups: ActionGroup[];
  emergencyStop?: () => void;
  onOpenChange(open: boolean): void;
}) {
  const [open, setOpen] = useState(false);
  const [groupLabel, setGroupLabel] = useState("");
  const moving = useRef(false);
  const group = groups.find(item => item.label === groupLabel);
  function navigate(label: string) {
    moving.current = true;
    setGroupLabel(label);
  }
  useLayoutEffect(() => {
    if (!open || !moving.current) return;
    const frame = requestAnimationFrame(() => {
      moving.current = false;
      const id = triggerRef.current?.getAttribute("aria-controls");
      const menu = id && document.getElementById(id);
      if (menu) menu.querySelector<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])')?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [groupLabel, open, triggerRef]);
  const items: DropdownMenuItem[] = group
    ? [...group.items, { id: "back-separator", type: "separator" }, { id: "back", label: "返回更多终端操作", onSelect: () => navigate("") }]
    : [...groups.map(item => ({ id: item.label, label: item.label, onSelect: () => navigate(item.label) })),
      ...(emergencyStop ? [{ id: "emergency-stop", label: "紧急停止广播与触发动作", onSelect: emergencyStop }] : [])];
  return <DropdownMenu trigger={trigger} tooltip="更多终端操作 · Alt+F10" open={open} items={items}
    onOpenChange={next => {
      if (!next && moving.current) return;
      setOpen(next);
      setGroupLabel("");
      onOpenChange(next);
    }} />;
}
