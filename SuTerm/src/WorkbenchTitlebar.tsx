import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";

export function WorkbenchTitlebar({ children, dragEnabled }: { children: ReactNode; dragEnabled: boolean }) {
  const [captionStyle, setCaptionStyle] = useState<CSSProperties>();

  useEffect(() => {
    if (!isTauri()) return;

    let active = true;
    let frame = 0;
    let revision = 0;
    function update() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const request = ++revision;
        void invoke<[number, number, number] | null>("workbench_titlebar_bounds").then(bounds => {
          if (!active || request !== revision || !bounds) return;
          const [height, reserve, top] = bounds;
          const scale = window.devicePixelRatio;
          setCaptionStyle({
            "--workbench-caption-height": `${height / scale}px`,
            "--workbench-caption-reserve": `${Math.ceil(reserve / scale) + 8}px`,
            "--workbench-caption-top-inset": `${top / scale}px`,
          } as CSSProperties);
        }).catch(error => console.warn("SuTerm titlebar bounds could not be read.", error));
      });
    }
    update();
    window.addEventListener("resize", update);
    window.addEventListener("suterm-window-shown", update);
    return () => {
      active = false;
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", update);
      window.removeEventListener("suterm-window-shown", update);
    };
  }, []);

  return <div className="workbench-titlebar" data-drag={captionStyle && dragEnabled ? true : undefined} style={captionStyle}>
    {captionStyle && <div className="workbench-titlebar-brand" aria-hidden="true"><img src="./icon.png" alt="" draggable={false} />SuTerm</div>}
    {children}
  </div>;
}
