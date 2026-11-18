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
      const workbench = document.querySelector(".workbench");
      if (!active || win.label !== "main" || !workbench) return;
      const style = getComputedStyle(workbench);
      const color = (token: string) => {
        const hex = style.getPropertyValue(token).trim();
        return !contrast.matches && /^#[0-9a-f]{6}$/i.test(hex) ? parseInt(hex.slice(1), 16) : null;
      };
      await invoke("workbench_caption", { background: color("--app-canvas"), foreground: color("--app-text") });
    }
    const update = () => { void synchronize().catch(error => console.warn("SuTerm window theme could not be synchronized.", error)); };
    update();
    contrast.addEventListener("change", update);
    return () => { active = false; contrast.removeEventListener("change", update); };
  }, [resolved]);

  return null;
}
