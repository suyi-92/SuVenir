import { useEffect } from "react";
import { useTheme } from "@mono-ui/core";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

export function WindowTheme() {
  const { resolved } = useTheme();

  useEffect(() => {
    if (!isTauri()) return;

    void getCurrentWindow()
      .setTheme(resolved)
      .catch((error) => {
        console.warn("SuTerm window theme could not be synchronized.", error);
      });
  }, [resolved]);

  return null;
}
