import type { ITheme } from "@xterm/xterm";

export type TerminalColorScheme = "light" | "dark";
export type TerminalColorPreference = "follow" | TerminalColorScheme;

export function isTerminalColorPreference(value: unknown): value is TerminalColorPreference {
  return value === "follow" || value === "light" || value === "dark";
}

export function resolveTerminalColorScheme(
  preference: TerminalColorPreference | undefined,
  interfaceTheme: TerminalColorScheme,
): TerminalColorScheme {
  return preference === "light" || preference === "dark" ? preference : interfaceTheme;
}

export const terminalThemes: Readonly<Record<TerminalColorScheme, Readonly<ITheme>>> = {
  light: {
    background: "#f7f9fc",
    foreground: "#252b35",
    cursor: "#365f9d",
    cursorAccent: "#f7f9fc",
    selectionBackground: "#5c82c744",
    selectionInactiveBackground: "#5c82c726",
    selectionForeground: "#252b35",
    scrollbarSliderBackground: "#626f8047",
    scrollbarSliderHoverBackground: "#626f8073",
    scrollbarSliderActiveBackground: "#626f8094",
    black: "#26313f",
    red: "#b23545",
    green: "#276a43",
    yellow: "#87620b",
    blue: "#355fa5",
    magenta: "#8251a8",
    cyan: "#14717f",
    white: "#566172",
    brightBlack: "#626f80",
    brightRed: "#ba354b",
    brightGreen: "#2c7448",
    brightYellow: "#88620b",
    brightBlue: "#3a65af",
    brightMagenta: "#8652ad",
    brightCyan: "#1d7380",
    brightWhite: "#3e4654",
  },
  dark: {
    background: "#14171c",
    foreground: "#d5dbe6",
    cursor: "#91b4fa",
    cursorAccent: "#14171c",
    selectionBackground: "#91b4fa38",
    selectionInactiveBackground: "#91b4fa1c",
    selectionForeground: "#eef2f8",
    scrollbarSliderBackground: "#a0adbf47",
    scrollbarSliderHoverBackground: "#a0adbf73",
    scrollbarSliderActiveBackground: "#a0adbf94",
    black: "#14171c",
    red: "#e58989",
    green: "#8ec599",
    yellow: "#d8bb83",
    blue: "#91b4fa",
    magenta: "#bea5e4",
    cyan: "#8cc4ce",
    white: "#d5dbe6",
    brightBlack: "#a0adbf",
    brightRed: "#f0a5a5",
    brightGreen: "#a7d7b0",
    brightYellow: "#e6ce9f",
    brightBlue: "#b3cbff",
    brightMagenta: "#d3bbf5",
    brightCyan: "#a8dce4",
    brightWhite: "#eef2f8",
  },
};

export const inactiveTerminalThemes: Readonly<Record<TerminalColorScheme, Readonly<ITheme>>> = {
  light: {
    ...terminalThemes.light,
    background: "#f1f4f8",
    foreground: "#454b55",
  },
  dark: {
    ...terminalThemes.dark,
    background: "#1a1d24",
    foreground: "#b8bec9",
  },
};
