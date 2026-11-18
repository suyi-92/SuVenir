import { useRef } from "react";
import { DropdownMenu, IconButton, type DropdownMenuItem } from "@mono-ui/core";
import { toolNames, type ToolKind } from "./tool-workflow";

export type OpenHostTool = (kind: ToolKind, hostId: string, entry: HTMLElement | null) => void;

interface HostToolMenuProps {
  hostId: string;
  hostName: string;
  identityLabel?: string;
  onOpenTool: OpenHostTool;
  actions: {
    openNew(): void;
    details(entry: HTMLElement | null): void;
    edit(entry: HTMLElement | null): void;
    editLabel: string;
  };
}

export function HostToolMenu({ hostId, hostName, identityLabel, onOpenTool, actions }: HostToolMenuProps) {
  const trigger = useRef<HTMLButtonElement>(null);
  const items: DropdownMenuItem[] = [
    { id: "new-session", label: "另开终端会话", icon: "plus", onSelect: actions.openNew },
    { id: "details", label: "主机详情", icon: "info", onSelect: () => actions.details(trigger.current) },
    { id: "edit", label: actions.editLabel, icon: "sliders", onSelect: () => actions.edit(trigger.current) },
    { id: "tools", type: "separator" },
  ];
  for (const kind of Object.keys(toolNames) as ToolKind[]) {
    items.push({ id: kind, label: toolNames[kind], onSelect: () => onOpenTool(kind, hostId, trigger.current) });
  }
  const label = identityLabel ? `${hostName} 操作 · ${identityLabel}` : `${hostName} 操作`;
  return <DropdownMenu trigger={<IconButton ref={trigger} icon="more" label={label} size="sm" />} items={items} />;
}
