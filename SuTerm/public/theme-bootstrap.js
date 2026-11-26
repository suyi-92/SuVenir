(() => {
  const palettes = {
    paper: { light: ["#f6f3ec", "#1c1917"], dark: ["#181715", "#f3efe8"] },
    pure: { light: ["#ffffff", "#0d1117"], dark: ["#0b0c0e", "#f3f5f7"] },
    silk: { light: ["#f4f5fa", "#141625"], dark: ["#11121d", "#f2f3fa"] },
    botanical: { light: ["#f3efe6", "#1f241f"], dark: ["#131714", "#eff1ec"] },
    glass: { light: ["#edf2fa", "#0f172a"], dark: ["#0d111a", "#f1f5ff"] },
  };
  let preset = "paper";
  let mode;
  try {
    if (!localStorage.getItem("suterm.design.v3")) {
      localStorage.setItem("mono-theme", "dark");
      localStorage.setItem("suterm.design.v3", "1");
    }
    const rawV2 = localStorage.getItem("suterm-theme-v2");
    if (rawV2) {
      const parsed = JSON.parse(rawV2);
      if (parsed && typeof parsed.preset === "string" && Object.prototype.hasOwnProperty.call(palettes, parsed.preset)) {
        preset = parsed.preset;
      }
      if (parsed && (parsed.mode === "light" || parsed.mode === "dark" || parsed.mode === "system")) {
        mode = parsed.mode;
      }
    }
    const legacy = localStorage.getItem("mono-theme");
    if (legacy === "light" || legacy === "dark" || legacy === "system") mode = legacy;
  } catch {
    // Match ThemeProvider fallback when storage is unavailable.
  }
  const dark = mode === "dark" || (mode === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  const resolved = dark ? "dark" : "light";
  const [bg, fg] = palettes[preset][resolved];
  const root = document.documentElement;
  root.setAttribute("data-sukit-theme", preset);
  root.setAttribute("data-sukit-mode", resolved);
  root.dataset.theme = resolved;
  root.style.colorScheme = resolved;
  root.style.setProperty("--startup-background", bg);
  root.style.setProperty("--startup-foreground", fg);
  if (/[?&](?:appWindow|sftpWindow)=/.test(location.search)) {
    root.dataset.childWindow = "1";
  }
})();
