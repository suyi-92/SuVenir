import { IconButton } from "@sukit/primitives";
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
      aria-label={label} aria-disabled="true" aria-description={reason} aria-pressed={pressed}
      onPointerDown={event => event.currentTarget.setAttribute("data-pointer-focus", "")}
      onFocus={event => {
        if (event.currentTarget.ownerDocument.documentElement.getAttribute("data-ui-input-modality") === "pointer") {
          event.currentTarget.setAttribute("data-pointer-focus", "");
        }
      }}
      onKeyDown={event => {
        if (!event.ctrlKey && !event.altKey && !event.metaKey
          && ["Tab", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "Enter", " ", "F6", "F8", "F10"].includes(event.key)) {
          event.currentTarget.removeAttribute("data-pointer-focus");
        }
      }}
      onBlur={event => {
        if (event.currentTarget.ownerDocument.activeElement !== event.currentTarget) {
          event.currentTarget.removeAttribute("data-pointer-focus");
        }
      }}>
      <IconButton icon={icon} label="" size="sm" variant="secondary" disabled aria-hidden="true" />
    </span>
  </Tooltip>;
}
