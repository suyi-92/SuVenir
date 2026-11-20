import { IconButton } from "@mono-ui/core";
import type { ComponentProps } from "react";
import { SuTermTooltip as Tooltip } from "./SuTermTooltip";

export function UnavailableTerminalAction({ icon, label, reason, pressed }: {
  icon: ComponentProps<typeof IconButton>["icon"];
  label: string;
  reason: string;
  pressed?: boolean | "mixed";
}) {
  return <Tooltip content={`${label} · ${reason}`} side="bottom">
    <span className="workspace-terminal-action-unavailable" role="button" tabIndex={0}
      aria-label={label} aria-disabled="true" aria-description={reason} aria-pressed={pressed}>
      <IconButton icon={icon} label="" size="sm" variant="ghost" disabled aria-hidden="true" />
    </span>
  </Tooltip>;
}
