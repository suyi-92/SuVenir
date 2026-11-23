import { invoke } from "@tauri-apps/api/core";
import { isDesktop } from "./ssh";

function useNativeWindowsClipboard(): boolean {
  return (
    isDesktop() &&
    typeof navigator !== "undefined" &&
    typeof navigator.platform === "string" &&
    navigator.platform.startsWith("Win")
  );
}

export async function writeTerminalClipboard(text: string): Promise<void> {
  if (useNativeWindowsClipboard()) {
    await invoke("terminal_write_clipboard", { text });
    return;
  }
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  throw new Error("当前环境不支持写入系统剪贴板。");
}

export async function readTerminalClipboard(): Promise<string> {
  if (useNativeWindowsClipboard()) {
    const nativeText = await invoke<string | null>("terminal_read_clipboard");
    if (nativeText !== null) return nativeText;
  }
  if (typeof navigator !== "undefined" && navigator.clipboard?.readText) {
    return navigator.clipboard.readText();
  }
  throw new Error("当前环境不支持读取系统剪贴板。");
}
