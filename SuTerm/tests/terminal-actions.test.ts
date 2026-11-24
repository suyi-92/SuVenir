import assert from "node:assert/strict";
import test from "node:test";
import {
  normalizeTerminalPaste,
  pasteNeedsConfirmation,
  resolveTerminalShortcut,
  type TerminalAction,
  type TerminalShortcutEvent,
} from "../src/terminal-actions.ts";

const key = (value: string, modifiers: Partial<TerminalShortcutEvent> = {}): TerminalShortcutEvent => ({
  key: value, ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, ...modifiers,
});

test("application shortcuts resolve independently of button and keyboard callers", () => {
  const actions: Record<string, TerminalAction> = {
    C: "copy", V: "paste", F: "search", W: "close-pane", R: "reconnect",
    T: "new-session", E: "split-horizontal", O: "split-vertical", I: "toggle-sudex",
  };
  for (const [letter, action] of Object.entries(actions)) {
    assert.equal(resolveTerminalShortcut(key(letter, { shiftKey: true })), action);
    assert.equal(resolveTerminalShortcut(key(letter.toLowerCase(), { shiftKey: true })), action);
  }
  assert.equal(resolveTerminalShortcut(key("Insert", { ctrlKey: false, shiftKey: true })), "paste");
  assert.equal(resolveTerminalShortcut(key("Tab")), "next-tab");
  assert.equal(resolveTerminalShortcut(key("Tab", { shiftKey: true })), "previous-tab");
  const toolbar = { ctrlKey: false, altKey: true };
  assert.equal(resolveTerminalShortcut(key("F10", toolbar)), "focus-actions");
  for (const extra of [{ ctrlKey: true }, { shiftKey: true }, { metaKey: true }, { isComposing: true },
    { keyCode: 229 }, { getModifierState: (name: string) => name === "AltGraph" }]) {
    assert.equal(resolveTerminalShortcut(key("F10", { ...toolbar, ...extra })), null);
  }
});

test("copy uses selection while ordinary shell controls and navigation remain available", () => {
  assert.equal(resolveTerminalShortcut(key("c"), true), "copy");
  assert.equal(resolveTerminalShortcut(key("c")), null);
  assert.equal(resolveTerminalShortcut(key("v")), "paste");
  for (const letter of ["f", "w", "r", "t", "e", "o", "i", "a", "d", "z"]) {
    assert.equal(resolveTerminalShortcut(key(letter), true), null, `Ctrl+${letter}`);
  }
  for (const value of ["ArrowUp", "Enter", "Escape", "Insert"]) {
    assert.equal(resolveTerminalShortcut(key(value)), null);
  }
  assert.equal(resolveTerminalShortcut(key("c", { ctrlKey: false }), true), null);
});

test("font shortcuts support plus and equal layouts without consuming shifted shell keys", () => {
  assert.equal(resolveTerminalShortcut(key("=")), "font-increase");
  assert.equal(resolveTerminalShortcut(key("+", { shiftKey: true })), "font-increase");
  assert.equal(resolveTerminalShortcut(key("-")), "font-decrease");
  assert.equal(resolveTerminalShortcut(key("0")), "font-reset");
  assert.equal(resolveTerminalShortcut(key("_", { shiftKey: true })), null);
  assert.equal(resolveTerminalShortcut(key("-", { shiftKey: true })), null);
  assert.equal(resolveTerminalShortcut(key(")", { shiftKey: true })), null);
});

test("IME, AltGraph and unrelated modifier combinations never invoke actions", () => {
  for (const modifiers of [
    { isComposing: true }, { keyCode: 229 }, { altKey: true }, { metaKey: true },
    { getModifierState: (modifier: string) => modifier === "AltGraph" },
  ]) {
    assert.equal(resolveTerminalShortcut(key("F", { shiftKey: true, ...modifiers })), null);
  }
  assert.equal(resolveTerminalShortcut(key("Process", { shiftKey: true })), null);
  assert.equal(resolveTerminalShortcut(key("Dead", { shiftKey: true })), null);
  assert.equal(resolveTerminalShortcut(key("Tab", { ctrlKey: false, metaKey: true })), null);
  assert.equal(resolveTerminalShortcut(key("F", { ctrlKey: false, metaKey: true, shiftKey: true })), "search");
});

test("paste confirmation catches every command-submitting line break and normalizes mixed endings", () => {
  assert.equal(pasteNeedsConfirmation("echo 中文\t😀"), false);
  assert.equal(pasteNeedsConfirmation(""), false);
  for (const text of ["echo a\n", "echo a\r", "echo a\r\necho b", "\n", "\r"]) {
    assert.equal(pasteNeedsConfirmation(text), true, JSON.stringify(text));
  }
  const text = "echo 中文\r\nprintf 😀\necho final\r";
  assert.equal(normalizeTerminalPaste(text), "echo 中文\rprintf 😀\recho final\r");
  assert.equal(normalizeTerminalPaste(normalizeTerminalPaste(text)), normalizeTerminalPaste(text));
});
