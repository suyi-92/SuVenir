import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { isDesktop } from "./ssh";

export interface DropTarget { directory: string; revision: string }
interface NativeDrag { phase: "enter" | "over" | "drop" | "leave"; id: number; x: number; y: number }

/** A drag stays bound to the visible job and root that existed on window entry. */
export function useSftpDrop(mainSidebar: boolean, scope: string | null, resolve: (element: Element) => DropTarget | null,
  upload: (id: number, directory: string) => void, fail: (reason: unknown) => void) {
  const [highlight, setHighlight] = useState<string | null>(null);
  const current = useRef({ scope, resolve, upload, fail });
  const active = useRef<{ id: number; x: number; y: number; target: DropTarget | null } | null>(null);
  useLayoutEffect(() => { current.current = { scope, resolve, upload, fail }; });
  useLayoutEffect(() => { active.current = null; setHighlight(null); }, [scope]);
  useEffect(() => {
    if (!mainSidebar || !isDesktop()) return;
    let disposed = false;
    const unlisten = listen<NativeDrag>("sftp-native-drag", ({ payload }) => {
      if (disposed) return;
      const { phase, id, x, y } = payload;
      const { scope, resolve, upload } = current.current;
      if (phase === "enter") active.current = scope ? { id, x, y, target: null } : null;
      const drag = active.current;
      if (!scope || drag?.id !== id) return;
      const element = phase !== "leave" ? document.elementFromPoint(x / window.devicePixelRatio, y / window.devicePixelRatio) : null;
      const target = element && resolve(element);
      if (phase === "enter" || phase === "over") {
        active.current = { id, x, y, target };
        setHighlight(target?.directory ?? null);
      } else {
        active.current = null;
        setHighlight(null);
        // Windows can coalesce the last pointer move. At a stationary pointer,
        // reject a row that moved or refreshed underneath the highlighted target.
        if (phase === "drop" && target && (drag.x !== x || drag.y !== y
          || drag.target?.directory === target.directory && drag.target.revision === target.revision)) {
          upload(id, target.directory);
        }
      }
    }, { target: "main" });
    void unlisten.catch(reason => { if (!disposed && current.current.scope) current.current.fail(reason); });
    return () => { disposed = true; void unlisten.then(remove => remove()).catch(() => undefined); };
  }, [mainSidebar]);
  return highlight;
}
