import { WebLinksAddon } from "@xterm/addon-web-links";
import type { Terminal } from "@xterm/xterm";
import { invoke, isTauri } from "@tauri-apps/api/core";

interface LinkPress {
  pointerId: number;
  x: number;
  y: number;
  url?: string;
}

function isCtrlLeftClick(event: MouseEvent): boolean {
  return event.isTrusted && event.button === 0 && event.ctrlKey &&
    !event.altKey && !event.metaKey && !event.shiftKey;
}

function movedFrom(press: LinkPress, event: MouseEvent): boolean {
  return Math.hypot(event.clientX - press.x, event.clientY - press.y) > 3;
}

function parseWebLink(text: string): string | undefined {
  if (!/^https?:\/\/[^/?#]/i.test(text) || /[\p{White_Space}\p{Cc}\\]/u.test(text)) return;
  try {
    const url = new URL(text);
    if (url.hostname) return url.href;
  } catch {
    return;
  }
}

export function installTerminalLinks(terminal: Terminal, onError?: (message: string) => void): void {
  const element = terminal.element!;
  const view = element.ownerDocument.defaultView;
  const listeners = new AbortController();
  const { signal } = listeners;
  let press: LinkPress | undefined;
  const clearPress = () => { press = undefined; };
  const hasRemoteMouse = () => terminal.modes.mouseTrackingMode !== "none";

  // xterm resolves links on mouseup. Open only when the browser also produces
  // a click for the same Ctrl+left gesture, after xterm has handled selection.
  const activate = (event: MouseEvent, text: string) => {
    if (!press || !isCtrlLeftClick(event) || event.buttons !== 0 || movedFrom(press, event) || hasRemoteMouse()) return;
    press.url = parseWebLink(text);
  };

  const webLinks = new WebLinksAddon(activate);
  terminal.loadAddon({
    activate: () => {
      terminal.options.linkHandler = { activate };
      webLinks.activate(terminal);
      element.addEventListener("pointerdown", (event) => {
        clearPress();
        if (!isCtrlLeftClick(event) || !event.isPrimary || event.pointerType !== "mouse" || event.buttons !== 1 || hasRemoteMouse()) return;
        press = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
      }, { capture: true, signal });
      element.addEventListener("pointermove", (event) => {
        if (press?.pointerId === event.pointerId && (event.buttons !== 1 || movedFrom(press, event))) clearPress();
      }, { signal });
      for (const type of ["pointercancel", "pointerleave", "dragstart"]) {
        element.addEventListener(type, clearPress, { signal });
      }
      view?.addEventListener("blur", clearPress, { signal });
      element.addEventListener("click", (event) => {
        const gesture = press;
        clearPress();
        if (!gesture?.url || !isCtrlLeftClick(event) || event.detail !== 1 || movedFrom(gesture, event) || hasRemoteMouse() || terminal.hasSelection()) return;

        event.preventDefault();
        if (isTauri()) {
          void invoke("open_terminal_link", { url: gesture.url }).catch((error: unknown) => {
            onError?.(typeof error === "string" ? error : "无法打开终端链接。");
          });
        } else {
          view?.open(gesture.url, "_blank", "noopener,noreferrer");
        }
      }, { capture: true, signal });
    },
    dispose: () => {
      listeners.abort();
      webLinks.dispose();
    },
  });
}
