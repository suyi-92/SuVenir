import React from "react";
import { createRoot } from "react-dom/client";
import { Button } from "@mono-ui/core";
import "@mono-ui/core/styles.css";
import "./app.css";

const root = document.getElementById("root");
if (!root) throw new Error("Missing root element");

function StartupFailure({ error }: { error: unknown }) {
  const message = error instanceof Error ? error.message : String(error);
  return (
    <main className="startup-failure" role="alert">
      <h1>SuTerm 界面加载失败</h1>
      <p>可以重新加载窗口。重新加载会结束当前窗口的 SSH 会话。</p>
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
void import("./App")
  .then(({ App }) => {
    appRoot.render(
      <React.StrictMode>
        <StartupBoundary>
          <App />
        </StartupBoundary>
      </React.StrictMode>,
    );
  })
  .catch((error: unknown) => appRoot.render(<StartupFailure error={error} />));
