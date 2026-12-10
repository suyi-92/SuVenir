import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

const preference = "suterm.sidebar-width.v1";
const legacyPanelPreferences = [
  `${preference}.connection-panel`,
  `${preference}.commands-panel`,
  `${preference}.sftp-panel`,
  `${preference}.monitor-panel`,
  `${preference}.forward-panel`,
];
const minimum = 180;
const maximum = 840;
const mainReserve = 320;

function readSavedWidth(): number | null {
  const shared = localStorage.getItem(preference);
  if (shared !== null) {
    if (shared === "default") return null;
    const parsed = Number(shared);
    return Number.isInteger(parsed) && parsed >= minimum && parsed <= maximum ? parsed : null;
  }
  for (const key of legacyPanelPreferences) {
    const legacy = localStorage.getItem(key);
    if (legacy === null) continue;
    if (legacy === "default") return null;
    const parsed = Number(legacy);
    if (Number.isInteger(parsed) && parsed >= minimum && parsed <= maximum) return parsed;
  }
  return null;
}

export function SidebarResizeHandle({ panelId, onResizingChange }: { panelId: string; onResizingChange(resizing: boolean): void }) {
  const handle = useRef<HTMLDivElement>(null);
  const resizing = useRef(onResizingChange);
  resizing.current = onResizingChange;
  const drag = useRef<{ pointer: number; x: number; start: number; previous: string } | null>(null);
  const [range, setRange] = useState({ value: minimum, max: maximum });

  function measure() {
    const element = handle.current;
    const panel = document.getElementById(panelId);
    if (!element?.parentElement || !panel) return;
    const rail = element.parentElement.querySelector(".activity-bar");
    const style = getComputedStyle(element);
    const occupiedWidth = element.offsetWidth + (parseFloat(style.marginLeft) || 0) + (parseFloat(style.marginRight) || 0);
    const max = Math.max(minimum, Math.min(maximum, element.parentElement.clientWidth - (rail?.getBoundingClientRect().width ?? 44) - occupiedWidth - mainReserve));
    element.parentElement.style.setProperty("--sidebar-limit", max + "px");
    const value = Math.round(panel.getBoundingClientRect().width);
    setRange(old => old.value === value && old.max === max ? old : { value, max });
  }

  useLayoutEffect(() => {
    const parent = handle.current?.parentElement;
    const panel = document.getElementById(panelId);
    if (!parent || !panel) return;
    try {
      const saved = readSavedWidth();
      if (saved !== null)
        parent.style.setProperty("--sidebar-preferred", saved + "px");
      else parent.style.removeProperty("--sidebar-preferred");
    } catch { /* Width can still be adjusted for this window. */ }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(parent);
    observer.observe(panel);
    function escape(event: globalThis.KeyboardEvent) {
      if (event.key !== "Escape" || !drag.current) return;
      event.preventDefault();
      event.stopPropagation();
      finish(false);
    }
    window.addEventListener("keydown", escape, true);
    const cancel = () => finish(false);
    const onVisibility = () => { if (document.hidden) cancel(); };
    window.addEventListener("blur", cancel);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      observer.disconnect();
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", cancel);
      document.removeEventListener("visibilitychange", onVisibility);
      if (drag.current) {
        parent.style.setProperty("--sidebar-preferred", drag.current.previous);
        drag.current = null;
        resizing.current(false);
      }
      delete parent.dataset.sidebarResizing;
    };
  }, [panelId]);

  function setWidth(value: number) {
    const width = Math.round(Math.min(range.max, Math.max(minimum, value)));
    handle.current?.parentElement?.style.setProperty("--sidebar-preferred", width + "px");
    return width;
  }

  function save(width: number | null) {
    try {
      localStorage.setItem(preference, width === null ? "default" : String(width));
    } catch { /* The current width remains usable without storage. */ }
  }

  function finish(commit: boolean) {
    const active = drag.current;
    const element = handle.current;
    if (!active || !element?.parentElement) return;
    drag.current = null;
    delete element.parentElement.dataset.sidebarResizing;
    if (commit) {
      const width = element.parentElement.style.getPropertyValue("--sidebar-preferred");
      if (width && width !== active.previous) save(parseInt(width, 10));
    } else {
      element.parentElement.style.setProperty("--sidebar-preferred", active.previous);
    }
    if (element.hasPointerCapture(active.pointer)) element.releasePointerCapture(active.pointer);
    resizing.current(false);
  }

  function start(event: PointerEvent<HTMLDivElement>) {
    const element = event.currentTarget;
    element.setAttribute("data-pointer-focus", "");
    if (!event.isPrimary || event.button !== 0 || !element.parentElement) return;
    drag.current = { pointer: event.pointerId, x: event.clientX, start: range.value,
      previous: element.parentElement.style.getPropertyValue("--sidebar-preferred") };
    element.setPointerCapture(event.pointerId);
    element.parentElement.dataset.sidebarResizing = "true";
    resizing.current(true);
    event.preventDefault();
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!event.ctrlKey && !event.altKey && !event.metaKey
      && ["Tab", "ArrowLeft", "ArrowRight", "Home", "End", "F6", "F8"].includes(event.key)) {
      event.currentTarget.removeAttribute("data-pointer-focus");
    }
    const step = event.shiftKey ? 48 : 16;
    const target = { ArrowLeft: range.value - step, ArrowRight: range.value + step, Home: minimum, End: range.max }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    save(setWidth(target));
    measure();
  }

  return <div ref={handle} className="sidebar-resizer" role="separator" aria-orientation="vertical"
    aria-label="调整侧栏宽度" aria-controls={panelId} aria-valuemin={minimum} aria-valuemax={range.max}
    aria-valuenow={range.value} aria-valuetext={range.value + " 像素"} tabIndex={0}
    onFocus={event => {
      if (event.currentTarget.ownerDocument.documentElement.getAttribute("data-ui-input-modality") === "pointer") {
        event.currentTarget.setAttribute("data-pointer-focus", "");
      }
    }}
    onBlur={event => {
      if (event.currentTarget.ownerDocument.activeElement !== event.currentTarget) {
        event.currentTarget.removeAttribute("data-pointer-focus");
      }
    }}
    onKeyDown={onKeyDown} onPointerDown={start} onPointerMove={event => {
      const active = drag.current;
      if (active?.pointer === event.pointerId) setWidth(active.start + event.clientX - active.x);
    }} onPointerUp={event => { if (drag.current?.pointer === event.pointerId) finish(true); }}
    onPointerCancel={() => finish(false)} onLostPointerCapture={() => finish(false)}
    onDoubleClick={() => { handle.current?.parentElement?.style.removeProperty("--sidebar-preferred"); save(null); measure(); }} />;
}
