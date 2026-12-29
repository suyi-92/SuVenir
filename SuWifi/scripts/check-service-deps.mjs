import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const tree = spawnSync("cargo", ["tree", "--manifest-path", "SuWifi/Cargo.toml", "-p", "suwifi-service"], {
  cwd: fileURLToPath(new URL("../../", import.meta.url)),
  encoding: "utf8",
});
if (tree.error) throw tree.error;
if (tree.status !== 0) {
  process.stderr.write(tree.stderr);
  process.exit(tree.status ?? 1);
}
const forbidden = /^(?:tauri|wry|tao|webview2(?:-com)?|winforms|eframe|egui|winit|iced|gtk[34]?|gdk[34]?|webkit2gtk|dioxus|slint|fltk|native-windows-gui|web-view|webview)(?:[-_]|$)/i;
const crates = new Set(Array.from(tree.stdout.matchAll(/([a-zA-Z0-9_-]+) v\d+\./g), match => match[1]));
if (!crates.has("suwifi-service")) throw new Error("未找到 suwifi-service 依赖树");
const gui = [...crates].filter(name => forbidden.test(name));
if (gui.length) throw new Error(`服务包含 GUI 依赖 ${gui.join(", ")}`);
console.log(`suwifi-service 依赖检查通过，共 ${crates.size} 个 crate，未发现 GUI 依赖。`);
