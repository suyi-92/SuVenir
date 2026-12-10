import "@sukit/primitives/styles.css";
import "../../src/app.css";
import type { ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { ThemeProvider, TooltipProvider } from "@sukit/primitives";
import { NativeWindowSurface, type NativeWindowView } from "../../src/native-window-client";

// Render the production native surface and its actual serialized host form offscreen.
const root = createRoot(document.getElementById("root")!);
export function mountNativeHost(view: NativeWindowView, options: {revision?: number; send?: ComponentProps<typeof NativeWindowSurface>["send"]} = {}) {
  root.render(
    <ThemeProvider defaultPreset="paper" defaultMode="dark"><TooltipProvider>
      <div className="native-window-client"><NativeWindowSurface view={view} revision={options.revision ?? 1}
        send={options.send ?? (async () => undefined)} onClose={() => undefined} /></div>
    </TooltipProvider></ThemeProvider>,
  );
}
