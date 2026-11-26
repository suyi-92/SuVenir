import { useLayoutEffect, useRef } from "react";
import { useTheme } from "@sukit/primitives";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

function parseCssRgba(raw: string): [number, number, number, number] | null {
  const value = raw.trim();
  if (/^#[0-9a-f]{6}$/i.test(value)) {
    const n = parseInt(value.slice(1), 16);
    return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff, 1];
  }
  const match = value.match(
    /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/i,
  );
  if (!match) return null;
  return [
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
    match[4] === undefined ? 1 : Number(match[4]),
  ];
}

function toRgbInt(r: number, g: number, b: number): number {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return (clamp(r) << 16) | (clamp(g) << 8) | clamp(b);
}

function resolveElementRgb(el: Element, backdropEl: Element): number | null {
  const fg = parseCssRgba(getComputedStyle(el).backgroundColor);
  if (!fg) return null;
  const [r, g, b, a] = fg;
  if (a >= 0.999) return toRgbInt(r, g, b);
  const bg = parseCssRgba(getComputedStyle(backdropEl).backgroundColor) ?? [255, 255, 255, 1];
  return toRgbInt(
    r * a + bg[0] * (1 - a),
    g * a + bg[1] * (1 - a),
    b * a + bg[2] * (1 - a),
  );
}

function resolveTokenRgb(style: CSSStyleDeclaration, token: string): number | null {
  const parsed = parseCssRgba(style.getPropertyValue(token));
  if (!parsed) return null;
  return toRgbInt(parsed[0], parsed[1], parsed[2]);
}

export function WindowTheme() {
  const { preset, mode, resolved } = useTheme();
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
      const isChildApp = win.label.startsWith("app-");
      const surface = isMain
        ? document.querySelector(".workbench")
        : isChildApp
          ? document.querySelector(".native-window-client") ?? document.body
          : null;
      if (!surface) {
        await win.setTheme(theme);
        return;
      }
      const style = getComputedStyle(surface);
      const titlebar = isMain ? document.querySelector(".workbench-titlebar") : null;
      const background = contrast.matches
        ? null
        : titlebar
          ? resolveElementRgb(titlebar, surface) ?? resolveTokenRgb(style, "--sk-chrome-bg")
          : isChildApp
            ? resolveTokenRgb(style, "--sk-chrome-bg") ?? resolveElementRgb(surface, document.body) ?? resolveTokenRgb(style, "--sk-bg-canvas")
            : resolveElementRgb(surface, document.body) ?? resolveTokenRgb(style, "--app-canvas");
      const foreground = contrast.matches
        ? null
        : resolveTokenRgb(style, isMain ? "--app-text" : "--sk-fg");
      await invoke("workbench_caption", {
        theme,
        background,
        foreground,
      });
    }
    update();
    contrast.addEventListener("change", update);
    return () => { active = false; contrast.removeEventListener("change", update); };
  }, [preset, mode, resolved]);

  return null;
}
