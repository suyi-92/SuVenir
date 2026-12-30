import type {SuWifiRuntime, UiPreferences} from './contracts.ts';

export const themeKey = 'suwifi-theme-v2';
const defaults: UiPreferences = {preset: 'paper', mode: 'system', closeAction: 'tray'};

function validTheme(theme: UiPreferences | null): UiPreferences | null {
  if (!theme || !['paper', 'pure', 'silk', 'botanical', 'glass'].includes(theme.preset)
    || !['light', 'dark', 'system'].includes(theme.mode)) return null;
  if (theme.closeAction !== undefined && theme.closeAction !== 'tray' && theme.closeAction !== 'exit') return null;
  return {preset: theme.preset, mode: theme.mode, closeAction: theme.closeAction ?? 'tray'};
}

export function normalizeTheme(theme: UiPreferences | null): UiPreferences {
  return validTheme(theme) ?? {...defaults};
}

export function cachedTheme() {
  try {
    return normalizeTheme(JSON.parse(window.localStorage.getItem(themeKey) ?? 'null'));
  } catch {
    return {...defaults};
  }
}

export function cacheTheme(theme: UiPreferences) {
  try {
    localStorage.setItem(themeKey, JSON.stringify(theme));
  } catch {
    // The provider can still use the in-memory defaults when storage is disabled.
  }
}

export async function loadTheme(runtime: SuWifiRuntime) {
  const read = Promise.resolve().then(() => runtime.readUiPreferences()).then(validTheme).catch(() => null);
  let timer: ReturnType<typeof setTimeout>;
  const deadline = new Promise<undefined>(resolve => {timer = setTimeout(() => resolve(undefined), 600);});
  const theme = await Promise.race([read, deadline]);
  clearTimeout(timer!);
  if (theme) cacheTheme(theme);
  return {theme: theme ?? cachedTheme(), pending: theme === undefined ? read : undefined};
}

type Rgb = [number, number, number];
type Rgba = [number, number, number, number];

export function parseCssColor(raw: string): Rgba {
  const value = raw.trim().toLowerCase();
  if (!value || value === 'transparent') return [0, 0, 0, 0];
  if (/^#[0-9a-f]{6}$/.test(value)) {
    const n = Number.parseInt(value.slice(1), 16);
    return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff, 1];
  }
  const parts = value.match(/[+-]?\d*\.?\d+(?:e[+-]?\d+)?%?/g);
  if (!parts || parts.length < 3) return [0, 0, 0, 0];
  const channel = (token: string) => token.endsWith('%') ? (Number.parseFloat(token) * 255) / 100 : Number.parseFloat(token);
  const alpha = parts[3] === undefined ? 1 : parts[3].endsWith('%') ? Number.parseFloat(parts[3]) / 100 : Number.parseFloat(parts[3]);
  return [channel(parts[0]), channel(parts[1]), channel(parts[2]), Math.max(0, Math.min(1, alpha))];
}

export function scaleCssAlpha(raw: string, opacity: number): string | null {
  const factor = Number.isFinite(opacity) ? Math.max(0, Math.min(1, opacity)) : 1;
  if (factor <= 0) return null;
  const [r, g, b, a] = parseCssColor(raw);
  const alpha = Math.max(0, Math.min(1, a * factor));
  if (alpha < 1e-3) return null;
  return `rgba(${r}, ${g}, ${b}, ${Number(alpha.toFixed(6))})`;
}

function blend(base: Rgb, [r, g, b, a]: Rgba): Rgb {
  if (a <= 0) return base;
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  if (a >= 1) return [clamp(r), clamp(g), clamp(b)];
  return [
    clamp(r * a + base[0] * (1 - a)),
    clamp(g * a + base[1] * (1 - a)),
    clamp(b * a + base[2] * (1 - a)),
  ];
}

function pack([r, g, b]: Rgb): number {
  return (r << 16) | (g << 8) | b;
}

function luminance([r, g, b]: Rgb): number {
  const linear = (channel: number) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

export function rgbContrastRatio(rgbA: number, rgbB: number): number {
  const unpack = (n: number): Rgb => [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
  return contrastRatio(unpack(rgbA), unpack(rgbB));
}

export function compositeCaptionColors(
  bodyBg: string,
  headerBg: string,
  bodyFg: string,
  scrimBgs: readonly string[],
  forceDimmed = false,
): {background: number; foreground: number} {
  let bg = blend(blend([0, 0, 0], parseCssColor(bodyBg)), parseCssColor(headerBg));
  let scrimCount = 0;
  for (const raw of scrimBgs) {
    const rgba = parseCssColor(raw);
    if (rgba[3] <= 0) continue;
    bg = blend(bg, rgba);
    scrimCount += 1;
  }
  const baseFg = blend(bg, parseCssColor(bodyFg));
  const dimmed = scrimCount > 0 || forceDimmed;
  const softFg = blend(baseFg, [bg[0], bg[1], bg[2], 0.28]);
  const preferred: Rgb[] = dimmed ? [softFg, baseFg] : [baseFg];
  const fallbacks: Rgb[] = luminance(bg) < 0.18
    ? [[226, 224, 220], [255, 255, 255], [24, 22, 20], [0, 0, 0]]
    : [[24, 22, 20], [0, 0, 0], [226, 224, 220], [255, 255, 255]];
  const fg = [...preferred, ...fallbacks].find(candidate => contrastRatio(bg, candidate) >= 4.5)
    ?? (contrastRatio(bg, [255, 255, 255]) >= contrastRatio(bg, [0, 0, 0]) ? [255, 255, 255] : [0, 0, 0]);
  return {background: pack(bg), foreground: pack(fg)};
}
