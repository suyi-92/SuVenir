import { useImperativeHandle, useRef, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { IconButton, type DialogProps } from "@sukit/primitives";
import "./tool-sidebar.css";

type Props = Pick<DialogProps, "ref" | "open" | "onOpenChange" | "title" | "children" | "footer"> & {
  panelId: string;
  blocked?: boolean;
  headerActions?: ReactNode;
  statusFooter?: ReactNode;
  bodyRef?: Ref<HTMLDivElement>;
};

export function ToolSidebar({ ref, panelId, open, onOpenChange, title, children, footer, blocked, headerActions, statusFooter, bodyRef }: Props) {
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
      || document.querySelector('[aria-modal="true"], [role="listbox"], [role="menu"], [data-sk-popover-content][data-state="open"]')) return;
    event.preventDefault();
    onOpenChange(false);
  }
  const close = <IconButton size="sm" icon="close" label={`收起${title}侧栏`} onClick={() => onOpenChange(false)} />;
  return <aside id={panelId} ref={panel} className="tool-sidebar" aria-label={typeof title === "string" ? title : undefined} hidden={!open} inert={blocked} tabIndex={-1}
    onKeyDown={handleKey} onCompositionStartCapture={event => { composing.current = event.target; }}
    onCompositionEndCapture={() => { composing.current = null; }} onBlurCapture={event => { if (composing.current === event.target) composing.current = null; }}>
    <header className="tool-sidebar-heading"><h1>{title}</h1>
      {headerActions ? <div className="tool-sidebar-heading-actions">{headerActions}{close}</div> : close}
    </header>
    <div ref={bodyRef} className="tool-sidebar-body sk-scroll">{children}{footer}</div>
    {statusFooter && <footer className="tool-sidebar-status-footer">{statusFooter}</footer>}
  </aside>;
}
