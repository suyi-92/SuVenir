(() => {
  let mode;
  try {
    if (!localStorage.getItem("suterm.design.v3")) {
      localStorage.setItem("mono-theme", "dark");
      localStorage.setItem("suterm.design.v3", "1");
    }
    mode = localStorage.getItem("mono-theme");
  } catch {
    // Match ThemeProvider's light fallback when storage is unavailable.
  }
  const dark = mode === "dark" || mode === "system" && matchMedia("(prefers-color-scheme: dark)").matches;
  document.documentElement.dataset.theme = dark ? "dark" : "light";
})();
