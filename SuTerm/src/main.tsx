import React from "react";
import { createRoot } from "react-dom/client";
import { Button } from "@mono-ui/core";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import "@mono-ui/core/styles.css";
import "./app.css";

const root = document.getElementById("root");
if (!root) throw new Error("Missing root element");

// Object menus handle the event at their trigger. Blank chrome has no browser commands.
document.addEventListener("contextmenu", event => {
  const target = event.target;
  if (!(target instanceof Element) || !target.closest('input, textarea, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]')) {
    event.preventDefault();
  }
});

function StartupFailure({ error }: { error: unknown }) {
  const message = error instanceof Error ? error.message : String(error);
  return (
    <main className="startup-failure" role="alert">
      <h1>SuTerm 界面加载失败</h1>
      <p>{isChildWindow ? "可以重新加载当前视图，后台作业仍由主窗口管理。" : "可以重新加载窗口。重新加载会结束当前窗口的 SSH 会话。"}</p>
      <pre>{message}</pre>
      <Button onClick={() => window.location.reload()}>重新加载窗口</Button>
    </main>
  );
}

class StartupBoundary extends React.Component<React.PropsWithChildren, { failed: boolean; error: unknown }> {
  state = { failed: false, error: undefined as unknown };

  static getDerivedStateFromError(error: unknown) {
    return { failed: true, error };
  }

  render() {
    if (this.state.failed) return <StartupFailure error={this.state.error} />;
    return this.props.children;
  }
}

try {
  if (!localStorage.getItem("suterm.design.v3")) {
    localStorage.setItem("mono-theme", "dark");
    localStorage.setItem("suterm.design.v3", "1");
  }
} catch {
  // The workbench remains available when preferences cannot be persisted.
}

const appRoot = createRoot(root);
const isChildWindow = isTauri() && getCurrentWindow().label !== "main";
const isLegacySftpWindow = isTauri() && getCurrentWindow().label === "sftp";
void (isLegacySftpWindow ? import("./NativeSftpWindow").then(module => module.NativeSftpWindow) : isChildWindow ? import("./native-window-client").then(module => module.NativeWindowClient) : import("./App").then(module => module.App))
  .then((Entry) => {
    appRoot.render(
        <StartupBoundary>
          {isChildWindow ? <Entry /> : <React.StrictMode><Entry /></React.StrictMode>}
        </StartupBoundary>
    );
  })
  .catch((error: unknown) => appRoot.render(<StartupFailure error={error} />));
