import type {SuWifiRuntime, UiPreferences} from './contracts.ts';

export const themeKey = 'suwifi-theme-v2';
const defaults: UiPreferences = {preset: 'paper', mode: 'light'};

export function normalizeTheme(theme: UiPreferences | null): UiPreferences {
  if (!theme || !['paper', 'pure', 'silk', 'botanical', 'glass'].includes(theme.preset)
    || !['light', 'dark', 'system'].includes(theme.mode)) return {...defaults};
  return {preset: theme.preset, mode: theme.mode};
}

export async function loadTheme(runtime: SuWifiRuntime) {
  const theme = normalizeTheme(await runtime.readUiPreferences().catch(() => null));
  try {
    localStorage.setItem(themeKey, JSON.stringify(theme));
  } catch {
    // The provider can still use the in-memory defaults when storage is disabled.
  }
  return theme;
}
