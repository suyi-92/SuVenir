import { useLayoutEffect, useRef } from "react";
import { useTheme } from "@mono-ui/core";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

export function WindowTheme() {
  const { mode, resolved } = useTheme();
  const updates = useRef(Promise.resolve());

  useLayoutEffect(() => {
    if (!isTauri()) return;

    const win = getCurrentWindow();
    const contrast = window.matchMedia("(forced-colors: active)");
    const theme = mode === "system" ? null : resolved;
    let active = true;
    function update() {
      // ThemeProvider sets data-theme in its parent layout effect. Read the new tokens
      // after that effect, before the browser paints the next frame.
      queueMicrotask(() => {
        if (!active) return;
        updates.current = updates.current.then(async () => {
          if (active) await synchronize();
        }).catch(error => console.warn("SuTerm window theme could not be synchronized.", error));
      });
    }
    async function synchronize() {
      const isMain = win.label === "main";
      const surface = isMain ? document.querySelector(".workbench") : win.label.startsWith("app-") ? document.documentElement : null;
      if (!surface) {
        await win.setTheme(theme);
        return;
      }
      const style = getComputedStyle(surface);
      const color = (token: string) => {
        const hex = style.getPropertyValue(token).trim();
        return !contrast.matches && /^#[0-9a-f]{6}$/i.test(hex) ? parseInt(hex.slice(1), 16) : null;
      };
      await invoke("workbench_caption", {
        theme,
        background: color(isMain ? "--app-canvas" : "--ui-bg"),
        foreground: color(isMain ? "--app-text" : "--ui-text"),
      });
    }
    update();
    contrast.addEventListener("change", update);
    return () => { active = false; contrast.removeEventListener("change", update); };
  }, [mode, resolved]);

  return null;
}
