import assert from "node:assert/strict";
import test from "node:test";
import { inactiveTerminalThemes, resolveTerminalColorScheme, terminalThemes } from "../src/terminal-theme.ts";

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
  for (const palette of Object.values(terminalThemes)) {
    for (const color of required) assert.match(palette[color] ?? "", /^#[0-9a-f]{6}([0-9a-f]{2})?$/i);
    assert.notEqual(palette.background, palette.foreground);
    assert.notEqual(palette.background, palette.cursor);
  }
  assert.notEqual(terminalThemes.light.background, terminalThemes.dark.background);
  assert.notEqual(terminalThemes.light.foreground, terminalThemes.dark.foreground);
  for (const scheme of ["light", "dark"] as const) {
    const active = terminalThemes[scheme];
    const inactive = inactiveTerminalThemes[scheme];
    assert.notEqual(inactive.foreground, active.foreground);
    assert.notEqual(inactive.background, active.background);
    for (const color of required.filter(color => color !== "foreground" && color !== "background")) {
      assert.equal(inactive[color], active[color]);
    }
  }
});
