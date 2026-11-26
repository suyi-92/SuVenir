import assert from "node:assert/strict";
import test from "node:test";
import { resolveTerminalColorScheme, resolveTerminalTheme, terminalThemes, terminalThemesByPreset } from "../src/terminal-theme.ts";

test("terminal color defaults follow the interface while explicit choices stay independent", () => {
  for (const interfaceTheme of ["light", "dark"] as const) {
    assert.equal(resolveTerminalColorScheme(undefined, interfaceTheme), interfaceTheme);
    assert.equal(resolveTerminalColorScheme("follow", interfaceTheme), interfaceTheme);
    assert.equal(resolveTerminalColorScheme("light", interfaceTheme), "light");
    assert.equal(resolveTerminalColorScheme("dark", interfaceTheme), "dark");
  }
});

test("both terminal palettes define text, cursor, selection and every ANSI color", () => {
  const required = [
    "background", "foreground", "cursor", "cursorAccent", "selectionBackground", "selectionInactiveBackground", "selectionForeground",
    "scrollbarSliderBackground", "scrollbarSliderHoverBackground", "scrollbarSliderActiveBackground",
    "black", "red", "green", "yellow", "blue", "magenta", "cyan", "white",
    "brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan", "brightWhite",
  ] as const;
  for (const [presetName, schemes] of Object.entries(terminalThemesByPreset)) {
    for (const [schemeName, palette] of Object.entries(schemes)) {
      for (const color of required) assert.match(palette[color] ?? "", /^#[0-9a-f]{6}([0-9a-f]{2})?$/i, `${presetName}/${schemeName}.${color}`);
      assert.notEqual(palette.background, palette.foreground);
      assert.notEqual(palette.background, palette.cursor);
    }
    assert.notEqual(schemes.light.background, schemes.dark.background);
    assert.notEqual(schemes.light.foreground, schemes.dark.foreground);
  }
  assert.equal(resolveTerminalTheme("dark", "paper"), terminalThemes.dark);
  assert.equal(resolveTerminalTheme("light", "paper"), terminalThemes.light);
});
