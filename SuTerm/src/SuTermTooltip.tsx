import { DropdownMenu, Tooltip, TooltipProvider } from "@sukit/primitives";
import type { ComponentProps } from "react";

// Keep each tooltip's pointer grace area from blocking the next trigger.
// The component library still closes the previous tooltip when another opens.
export function SuTermTooltip(props: ComponentProps<typeof Tooltip>) {
  return <TooltipProvider delayDuration={0}><Tooltip sideOffset={8} {...props} /></TooltipProvider>;
}

export function SuTermTooltipMenu(props: ComponentProps<typeof DropdownMenu>) {
  return <TooltipProvider delayDuration={0}><DropdownMenu {...props} /></TooltipProvider>;
}
