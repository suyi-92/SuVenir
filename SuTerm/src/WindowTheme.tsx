import { useEffect } from "react";
import { useTheme } from "@mono-ui/core";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

export function WindowTheme() {
  const { resolved } = useTheme();

  useEffect(() => {
    if (!isTauri()) return;

    const win = getCurrentWindow();
    const contrast = window.matchMedia("(forced-colors: active)");
    let active = true;
    async function synchronize() {
      await win.setTheme(resolved);
      const isMain = win.label === "main";
      const surface = isMain ? document.querySelector(".workbench") : win.label.startsWith("app-") ? document.documentElement : null;
      if (!active || !surface) return;
      const style = getComputedStyle(surface);
      const color = (token: string) => {
        const hex = style.getPropertyValue(token).trim();
        return !contrast.matches && /^#[0-9a-f]{6}$/i.test(hex) ? parseInt(hex.slice(1), 16) : null;
      };
      await invoke("workbench_caption", {
        background: color(isMain ? "--app-canvas" : "--ui-bg"),
        foreground: color(isMain ? "--app-text" : "--ui-text"),
      });
    }
    const update = () => { void synchronize().catch(error => console.warn("SuTerm window theme could not be synchronized.", error)); };
    update();
    contrast.addEventListener("change", update);
    return () => { active = false; contrast.removeEventListener("change", update); };
  }, [resolved]);

  return null;
}
