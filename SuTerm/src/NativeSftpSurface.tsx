import { useImperativeHandle, useRef } from "react";
import { IconButton, type DialogProps } from "@mono-ui/core";

/** A view inside the native SFTP window; jobs remain owned by the main window. */
export function NativeSftpSurface({ ref, title, description, children, footer, onOpenChange }: DialogProps) {
  const root = useRef<HTMLElement>(null);
  const composing = useRef<EventTarget | null>(null);
  useImperativeHandle(ref, () => ({
    activate() {
      if (document.querySelector('[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]')) return false;
      if (!root.current?.contains(document.activeElement)) root.current?.focus({ preventScroll: true });
      return true;
    },
  }), []);
  return <main ref={root} className="sftp-native-surface" aria-label={title} tabIndex={-1}
    onCompositionStartCapture={event => { composing.current = event.target; }}
    onCompositionEndCapture={() => { composing.current = null; }}
    onBlurCapture={event => { if (composing.current === event.target) composing.current = null; }}
    onKeyDown={event => {
      if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229
        || composing.current === event.target || document.querySelector('[aria-modal="true"], .ui-select-menu[data-state="open"], [data-ui-menu-content][data-state="open"], [data-ui-popover-content][data-state="open"], .ui-combobox-list[data-state="open"], .ui-tooltip[data-state="instant-open"], .ui-tooltip[data-state="delayed-open"]')) return;
      event.preventDefault(); onOpenChange(false);
    }}>
    <header className="sftp-native-header"><div><h1>{title}</h1>{description && <p>{description}</p>}</div><IconButton icon="close" label="关闭文件视图" onClick={() => onOpenChange(false)} /></header>
    <div className="sftp-native-body ui-scroll-area">{children}</div>
    {footer && <footer className="sftp-native-footer">{footer}</footer>}
  </main>;
}
