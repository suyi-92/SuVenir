export type TerminalAction =
  | "copy"
  | "copy-and-clear"
  | "paste"
  | "search"
  | "focus-actions"
  | "font-increase"
  | "font-decrease"
  | "font-reset"
  | "close-pane"
  | "reconnect"
  | "new-session"
  | "split-horizontal"
  | "split-vertical"
  | "next-tab"
  | "previous-tab"
  | "toggle-sudex";

export interface TerminalShortcutEvent {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  isComposing?: boolean;
  keyCode?: number;
  getModifierState?: (key: string) => boolean;
}

const shiftedActions: Readonly<Record<string, TerminalAction>> = {
  c: "copy",
  v: "paste",
  f: "search",
  w: "close-pane",
  r: "reconnect",
  t: "new-session",
  e: "split-horizontal",
  o: "split-vertical",
  i: "toggle-sudex",
};

/** Resolve only application shortcuts; ordinary shell control keys pass through. */
export function resolveTerminalShortcut(
  event: TerminalShortcutEvent,
  hasSelection = false,
): TerminalAction | null {
  if (event.isComposing || event.keyCode === 229 || event.getModifierState?.("AltGraph")
    || event.key === "Process" || event.key === "Dead") return null;
  const key = event.key.toLowerCase();
  if (event.altKey) {
    return key === "f10" && !event.ctrlKey && !event.metaKey && !event.shiftKey ? "focus-actions" : null;
  }
  if (!event.ctrlKey && !event.metaKey) {
    return event.shiftKey && key === "insert" ? "paste" : null;
  }
  if (event.ctrlKey && event.metaKey) return null;
  // Command+Tab belongs to the operating system; Ctrl+Tab switches workspace tabs.
  if (key === "tab") {
    return event.ctrlKey ? (event.shiftKey ? "previous-tab" : "next-tab") : null;
  }
  if (key === "+" || key === "=") return "font-increase";
  if (event.shiftKey) return shiftedActions[key] ?? null;
  if (key === "-") return "font-decrease";
  if (key === "0") return "font-reset";
  if (key === "c" && hasSelection) return "copy";
  if (key === "v") return "paste";
  return null;
}

/** All line breaks can submit a command when bracketed paste is unavailable. */
export function pasteNeedsConfirmation(text: string): boolean {
  return /[\r\n]/u.test(text);
}

export const multilinePasteConfirmationPreferenceKey = "suterm.paste.confirm-multiline.v1";

export function readMultilinePasteConfirmationPreference(): boolean {
  try { return localStorage.getItem(multilinePasteConfirmationPreferenceKey) === "true"; }
  catch { return false; }
}

/** Terminal.paste supplies bracketed-paste framing according to the remote mode. */
export function normalizeTerminalPaste(text: string): string {
  return text.replace(/\r?\n/gu, "\r");
}
