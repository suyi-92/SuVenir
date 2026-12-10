import { DropdownMenu, Tooltip } from "@sukit/primitives";
import type { ComponentProps } from "react";

const SUTERM_TOOLTIP_PADDING = { top: 42, right: 12, bottom: 8, left: 8 } as const;

// Share the displaying window's coordinator so only one tooltip can be open.
export function SuTermTooltip(props: ComponentProps<typeof Tooltip>) {
  return <Tooltip delayDuration={0} sideOffset={8} collisionPadding={SUTERM_TOOLTIP_PADDING} {...props} />;
}

export function SuTermTooltipMenu(props: ComponentProps<typeof DropdownMenu>) {
  return <DropdownMenu {...props} />;
}
