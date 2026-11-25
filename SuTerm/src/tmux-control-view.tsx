import { useState, useSyncExternalStore } from "react";
import { Button, TextField } from "@sukit/primitives";
import type { TmuxManagedTerminal } from "./tmux-control-runtime";

export function TmuxControlView({
  controller,
}: {
  controller: TmuxManagedTerminal;
}) {
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState("");
  return (
    <div className="tmux-control-toolbar">
      <div
        className="tmux-control-window-tabs"
        role="tablist"
        aria-label="远端 tmux 窗口"
      >
        {state.windows.map((window) => (
          <Button
            key={window.id}
            size="sm"
            variant={window.active ? "secondary" : "ghost"}
            role="tab"
            aria-selected={window.active}
            onClick={() => controller.selectWindow(window.id)}
          >
            {window.index} · {window.name}
          </Button>
        ))}
      </div>
      <div className="tmux-control-actions">
        <Button
          size="sm"
          variant="ghost"
          disabled={!state.connected}
          onClick={() => controller.newWindow()}
        >
          新窗口
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={!state.activePaneId || !state.connected}
          onClick={() => controller.split("horizontal")}
        >
          左右分屏
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={!state.activePaneId || !state.connected}
          onClick={() => controller.split("vertical")}
        >
          上下分屏
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={!state.activePaneId || !state.connected}
          onClick={() => {
            setName(state.windows.find((window) => window.active)?.name ?? "");
            setRenaming((value) => !value);
          }}
        >
          重命名
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={!state.activePaneId || !state.connected}
          onClick={() => controller.closePane()}
        >
          关闭远端面板
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={!state.connected}
          onClick={() => controller.refresh()}
        >
          刷新布局
        </Button>
      </div>
      {renaming && (
        <form
          className="tmux-control-rename"
          onSubmit={(event) => {
            event.preventDefault();
            controller.rename(name);
            setRenaming(false);
          }}
        >
          <TextField
            label="远端窗口名称"
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={512}
          />
          <Button type="submit" size="sm" disabled={!name.trim()}>
            保存
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => setRenaming(false)}
          >
            取消
          </Button>
        </form>
      )}
      {state.message && <span role="status">{state.message}</span>}
    </div>
  );
}
