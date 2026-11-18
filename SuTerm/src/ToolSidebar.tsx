import { useImperativeHandle, useRef, type KeyboardEvent } from "react";
import { IconButton, type DialogProps } from "@mono-ui/core";
import "./tool-sidebar.css";

type Props = Pick<DialogProps, "ref" | "open" | "onOpenChange" | "title" | "children" | "footer"> & {
  panelId: string;
  blocked?: boolean;
};

export function ToolSidebar({ ref, panelId, open, onOpenChange, title, children, footer, blocked }: Props) {
  const panel = useRef<HTMLElement>(null);
  const composing = useRef<EventTarget | null>(null);
  useImperativeHandle(ref, () => ({
    activate() {
      if (!panel.current || panel.current.hidden || panel.current.inert) return false;
      if (!panel.current.contains(document.activeElement)) panel.current.focus({ preventScroll: true });
      return true;
    },
  }), []);
  function handleKey(event: KeyboardEvent) {
    if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229
      || composing.current === event.target || !panel.current?.contains(event.target as Node)
      || document.querySelector('[aria-modal="true"], [role="listbox"], [role="menu"], [data-ui-popover-content][data-state="open"]')) return;
    event.preventDefault();
    onOpenChange(false);
  }
  return <aside id={panelId} ref={panel} className="tool-sidebar" aria-label={title} hidden={!open} inert={blocked} tabIndex={-1}
    onKeyDown={handleKey} onCompositionStartCapture={event => { composing.current = event.target; }}
    onCompositionEndCapture={() => { composing.current = null; }} onBlurCapture={event => { if (composing.current === event.target) composing.current = null; }}>
    <header className="tool-sidebar-heading"><h1>{title}</h1>
      <IconButton size="sm" icon="close" label={`收起${title}侧栏`} onClick={() => onOpenChange(false)} />
    </header>
    <div className="tool-sidebar-body ui-scroll-area">{children}{footer}</div>
  </aside>;
}
