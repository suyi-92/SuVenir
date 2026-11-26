import { useEffect, useRef } from "react";
import { flushSync } from "react-dom";
import { useTheme, type ThemeMode } from "@sukit/primitives";

const systemDarkQuery = "(prefers-color-scheme: dark)";
const disableMotionQuery = "(prefers-reduced-motion: reduce), (forced-colors: active)";

function resolveMode(mode: ThemeMode) {
  return mode === "system" ? (matchMedia(systemDarkQuery).matches ? "dark" : "light") : mode;
}

export function useThemeTransition() {
  const { mode, resolved, setMode } = useTheme();
  const intendedMode = useRef(mode);
  const active = useRef<{ stop(): void } | null>(null);

  useEffect(() => {
    intendedMode.current = mode;
  }, [mode]);

  useEffect(() => () => {
    const request = active.current;
    active.current = null;
    request?.stop();
  }, []);

  function changeMode(next: ThemeMode, surface?: Element | null) {
    if (next === intendedMode.current) return;
    intendedMode.current = next;
    const current = active.current;
    if (current) {
      active.current = null;
      current.stop();
      setMode(next);
      return;
    }

    const motion = matchMedia(disableMotionQuery);
    if (!surface || resolveMode(next) === resolved || document.hidden || typeof document.startViewTransition !== "function" || motion.matches) {
      setMode(next);
      return;
    }

    const root = document.documentElement;
    const guards = new AbortController();
    const options = { capture: true, signal: guards.signal };
    const request = { stop };
    let transition: ViewTransition;
    function clearSurface() {
      guards.abort();
      root.removeAttribute("data-suterm-theme-transition");
      surface?.removeAttribute("data-suterm-theme-surface");
    }
    function stop(event?: Event) {
      const targetNode = event?.target instanceof Node ? event.target : null;
      const missedCapturedSurface =
        event instanceof PointerEvent &&
        Boolean(surface) &&
        targetNode !== null &&
        !surface!.contains(targetNode);
      transition.skipTransition();
      clearSurface();
      if (missedCapturedSurface && event instanceof PointerEvent && surface) {
        const intended = document.elementFromPoint(event.clientX, event.clientY);
        if (intended instanceof HTMLElement && surface.contains(intended)) {
          event.stopImmediatePropagation();
          event.preventDefault();
          const focusable = intended.closest<HTMLElement>(
            'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
          );
          focusable?.focus({ preventScroll: true });
          intended.dispatchEvent(
            new PointerEvent("pointerdown", {
              bubbles: true,
              cancelable: true,
              composed: true,
              view: window,
              pointerId: event.pointerId,
              pointerType: event.pointerType,
              isPrimary: event.isPrimary,
              button: event.button,
              buttons: event.buttons || 1,
              clientX: event.clientX,
              clientY: event.clientY,
            }),
          );
          const swallowFollowupClick = (clickEvent: MouseEvent) => {
            if (clickEvent.target && !surface.contains(clickEvent.target as Node)) {
              clickEvent.stopImmediatePropagation();
              clickEvent.preventDefault();
              intended.click();
            }
          };
          document.addEventListener("click", swallowFollowupClick, { capture: true, once: true });
        }
      }
    }
    function finish() {
      if (active.current !== request) return;
      active.current = null;
      clearSurface();
    }

    root.setAttribute("data-suterm-theme-transition", "");
    surface.setAttribute("data-suterm-theme-surface", "");
    active.current = request;
    try {
      transition = document.startViewTransition(() => {
        if (active.current === request) flushSync(() => setMode(next));
      });
    } catch {
      finish();
      setMode(next);
      return;
    }

    // Release the snapshot as soon as a new interaction or visibility change starts.
    document.addEventListener("pointerdown", stop, options);
    document.addEventListener("keydown", stop, options);
    document.addEventListener("wheel", stop, { ...options, passive: true });
    document.addEventListener("visibilitychange", stop, options);
    motion.addEventListener("change", stop, options);
    void transition.ready.catch(() => {});
    void transition.finished.then(finish, finish);
  }

  function toggle(surface?: Element | null) {
    changeMode(resolveMode(intendedMode.current) === "dark" ? "light" : "dark", surface);
  }

  return { mode, resolved, changeMode, toggle };
}
