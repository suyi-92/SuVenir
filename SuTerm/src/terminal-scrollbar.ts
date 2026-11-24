import type { Terminal } from "@xterm/xterm";

/** Keep xterm's scrollbar geometry and input handling, with bounded visual activity. */
export function createTerminalScrollbarVisibility(element: HTMLElement, terminal: Terminal) {
  const document = element.ownerDocument;
  const window = document.defaultView!;
  let paneVisible = false;
  let windowActive = true;
  let hideTimer: number | undefined;
  let drag: { target: Element; pointerId: number; pointerType: string } | undefined;

  const finishDrag = () => {
    const interrupted = drag;
    drag = undefined;
    if (!interrupted) return;
    const release = { bubbles: true, pointerId: interrupted.pointerId, pointerType: interrupted.pointerType, button: 0, buttons: 0 };
    // Let xterm's own pointer monitor end an interrupted gutter drag.
    interrupted.target.dispatchEvent(new PointerEvent("pointerup", release));
    if (!interrupted.target.isConnected) document.dispatchEvent(new PointerEvent("pointerup", release));
  };

  const clearActivity = () => {
    window.clearTimeout(hideTimer);
    hideTimer = undefined;
    element.removeAttribute("data-terminal-scrolling");
  };
  const reset = () => {
    clearActivity();
    element.removeAttribute("data-scrollbar-pointer");
  };
  let lastSuspended: boolean | undefined;
  const updateAvailability = () => {
    const suspended = !paneVisible || !windowActive || document.hidden;
    if (lastSuspended === suspended) return;
    lastSuspended = suspended;
    element.toggleAttribute("data-scrollbar-suspended", suspended);
    if (suspended) {
      finishDrag();
      reset();
    }
  };
  const reveal = () => {
    if (!paneVisible || !windowActive || document.hidden) return;
    window.clearTimeout(hideTimer);
    element.setAttribute("data-terminal-scrolling", "");
    hideTimer = window.setTimeout(clearActivity, 600);
  };
  const blur = () => {
    windowActive = false;
    updateAvailability();
  };
  const focus = () => {
    windowActive = true;
    updateAvailability();
  };
  const rememberPointer = () => {
    if (paneVisible && windowActive && !document.hidden) element.setAttribute("data-scrollbar-pointer", "");
  };
  const startDrag = (event: PointerEvent) => {
    if (event.button !== 0 || !(event.target instanceof Element)) return;
    const gutter = event.target.closest(".xterm-scrollable-element > .scrollbar.vertical");
    if (gutter && element.contains(gutter)) drag = { target: event.target, pointerId: event.pointerId, pointerType: event.pointerType };
  };
  const endDrag = (event: PointerEvent) => {
    if (drag?.pointerId === event.pointerId) drag = undefined;
  };
  const cancelDrag = (event: PointerEvent) => {
    if (drag?.pointerId !== event.pointerId) return;
    finishDrag();
    reset();
  };
  const scrolling = terminal.onScroll(reveal);
  element.addEventListener("wheel", reveal, { passive: true, capture: true });
  element.addEventListener("pointerenter", rememberPointer);
  element.addEventListener("pointermove", rememberPointer);
  element.addEventListener("pointerdown", startDrag, true);
  element.addEventListener("mouseleave", reset);
  element.addEventListener("lostpointercapture", cancelDrag);
  document.addEventListener("pointerup", endDrag, true);
  document.addEventListener("pointercancel", cancelDrag);
  document.addEventListener("visibilitychange", updateAvailability);
  window.addEventListener("blur", blur);
  window.addEventListener("focus", focus);
  updateAvailability();

  return {
    setVisible(visible: boolean) {
      paneVisible = visible;
      updateAvailability();
    },
    dispose() {
      finishDrag();
      reset();
      scrolling.dispose();
      element.removeEventListener("wheel", reveal, true);
      element.removeEventListener("pointerenter", rememberPointer);
      element.removeEventListener("pointermove", rememberPointer);
      element.removeEventListener("pointerdown", startDrag, true);
      element.removeEventListener("mouseleave", reset);
      element.removeEventListener("lostpointercapture", cancelDrag);
      document.removeEventListener("pointerup", endDrag, true);
      document.removeEventListener("pointercancel", cancelDrag);
      document.removeEventListener("visibilitychange", updateAvailability);
      window.removeEventListener("blur", blur);
      window.removeEventListener("focus", focus);
    },
  };
}
