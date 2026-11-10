import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "@mono-ui/core/styles.css";
import "./app.css";

const root = document.getElementById("root");
if (!root) throw new Error("Missing root element");

try {
  if (!localStorage.getItem("suterm.design.v3")) {
    localStorage.setItem("mono-theme", "dark");
    localStorage.setItem("suterm.design.v3", "1");
  }
} catch {
  // The workbench remains available when preferences cannot be persisted.
}

createRoot(root).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
