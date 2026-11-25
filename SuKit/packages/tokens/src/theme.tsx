import React from 'react';

export type ThemePreset = 'paper' | 'pure' | 'silk' | 'botanical' | 'glass';
export type ThemeMode = 'light' | 'dark' | 'system';
export type ResolvedThemeMode = 'light' | 'dark';

export interface ThemePresetMeta {
  id: ThemePreset;
  name: string;
  label: string;
  description: string;
  swatches: {
    lightCanvas: string;
    darkCanvas: string;
    accent: string;
  };
}

export const THEME_PRESETS: readonly ThemePresetMeta[] = [
  {
    id: 'paper',
    name: 'Editorial Paper',
    label: '人文纸墨（默认）',
    description: '温润暖米纸与暖炭暗黑，低噪护眼，陶橙单点强调',
    swatches: { lightCanvas: '#faf9f5', darkCanvas: '#181715', accent: '#c96442' },
  },
  {
    id: 'pure',
    name: 'Mintlify Pure',
    label: '无界纯白',
    description: '100% 纯白画布与极净墨黑，极细发丝线 + 薄荷强调',
    swatches: { lightCanvas: '#ffffff', darkCanvas: '#0b0c0e', accent: '#0c8c5e' },
  },
  {
    id: 'silk',
    name: 'Mercury Silk',
    label: '水银柔紫',
    description: '淡雾丝绸白卡与墨紫夜空，零硬框柔影 + 靛紫主色',
    swatches: { lightCanvas: '#f6f7fb', darkCanvas: '#11121d', accent: '#4f46e5' },
  },
  {
    id: 'botanical',
    name: 'Oura Botanical',
    label: '大地青瓷',
    description: '亚麻燕麦白与深墨橄榄，深森绿主操作 + 植物矿物色',
    swatches: { lightCanvas: '#f5f2eb', darkCanvas: '#131714', accent: '#2d7a57' },
  },
  {
    id: 'glass',
    name: 'Spatial Glass',
    label: '空气玻璃',
    description: '雪白冰透与夜幕磨砂，1px 顶部高光 + 局部柔雾浮层',
    swatches: { lightCanvas: '#f1f5fb', darkCanvas: '#0d111a', accent: '#0071e3' },
  },
] as const;

const VALID_PRESETS = new Set<string>(THEME_PRESETS.map((p) => p.id));
const VALID_MODES = new Set<string>(['light', 'dark', 'system']);

export interface ThemeContextValue {
  preset: ThemePreset;
  mode: ThemeMode;
  resolvedMode: ResolvedThemeMode;
  resolved: ResolvedThemeMode;
  setPreset: (preset: ThemePreset) => void;
  setMode: (mode: ThemeMode) => void;
  toggleMode: () => void;
  presets: readonly ThemePresetMeta[];
}

const ThemeContext = React.createContext<ThemeContextValue | null>(null);

function getSystemMode(): ResolvedThemeMode {
  if (typeof window === 'undefined' || !window.matchMedia) return 'light';
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function readStored(key: string): { preset?: ThemePreset; mode?: ThemeMode } {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as { preset?: string; mode?: string };
    return {
      preset: parsed.preset && VALID_PRESETS.has(parsed.preset) ? (parsed.preset as ThemePreset) : undefined,
      mode: parsed.mode && VALID_MODES.has(parsed.mode) ? (parsed.mode as ThemeMode) : undefined,
    };
  } catch {
    return {};
  }
}

function readLegacyMode(legacyKey?: string): ThemeMode | undefined {
  if (!legacyKey || typeof window === 'undefined') return undefined;
  try {
    const v = window.localStorage.getItem(legacyKey);
    return v && VALID_MODES.has(v) ? (v as ThemeMode) : undefined;
  } catch {
    return undefined;
  }
}

export interface ThemeProviderProps {
  children: React.ReactNode;
  defaultPreset?: ThemePreset;
  defaultMode?: ThemeMode;
  storageKey?: string;
  legacyModeStorageKey?: string;
  enableViewTransition?: boolean;
  onResolvedModeChange?: (mode: ResolvedThemeMode, preset: ThemePreset) => void;
}

export function ThemeProvider({
  children,
  defaultPreset = 'paper',
  defaultMode = 'system',
  storageKey = 'sukit-theme-v2',
  legacyModeStorageKey,
  enableViewTransition = false,
  onResolvedModeChange,
}: ThemeProviderProps) {
  const [preset, setPresetState] = React.useState<ThemePreset>(() => {
    return readStored(storageKey).preset ?? defaultPreset;
  });
  const [mode, setModeState] = React.useState<ThemeMode>(() => {
    return readLegacyMode(legacyModeStorageKey) ?? readStored(storageKey).mode ?? defaultMode;
  });
  const [systemMode, setSystemMode] = React.useState<ResolvedThemeMode>(getSystemMode);

  React.useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent) => setSystemMode(e.matches ? 'dark' : 'light');
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const resolvedMode: ResolvedThemeMode = mode === 'system' ? systemMode : mode;
  const previousResolvedRef = React.useRef<ResolvedThemeMode>(resolvedMode);
  const changingTimerRef = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  React.useLayoutEffect(() => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    if (
      previousResolvedRef.current !== resolvedMode &&
      typeof window !== 'undefined' &&
      !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    ) {
      if (changingTimerRef.current !== undefined) clearTimeout(changingTimerRef.current);
      root.dataset.themeChanging = 'true';
      changingTimerRef.current = setTimeout(() => {
        delete root.dataset.themeChanging;
        changingTimerRef.current = undefined;
      }, 220);
    }
    previousResolvedRef.current = resolvedMode;
    root.setAttribute('data-sukit-theme', preset);
    root.setAttribute('data-sukit-mode', resolvedMode);
    root.setAttribute('data-theme', resolvedMode);
    root.style.colorScheme = resolvedMode;
  }, [preset, resolvedMode]);

  React.useEffect(() => {
    return () => {
      if (changingTimerRef.current !== undefined) clearTimeout(changingTimerRef.current);
    };
  }, []);

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(storageKey, JSON.stringify({ preset, mode }));
      if (legacyModeStorageKey) {
        window.localStorage.setItem(legacyModeStorageKey, mode);
      }
    } catch {
      // Ignore storage quota / privacy restrictions
    }
  }, [storageKey, legacyModeStorageKey, preset, mode]);

  const onChangeRef = React.useRef(onResolvedModeChange);
  onChangeRef.current = onResolvedModeChange;
  React.useEffect(() => {
    onChangeRef.current?.(resolvedMode, preset);
  }, [resolvedMode, preset]);

  const applyWithOptionalTransition = React.useCallback(
    (mutate: () => void) => {
      const doc = typeof document !== 'undefined' ? (document as Document & { startViewTransition?: (cb: () => void) => void }) : null;
      const reduced =
        typeof window !== 'undefined' &&
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      if (enableViewTransition && doc?.startViewTransition && !reduced) {
        doc.startViewTransition(mutate);
      } else {
        mutate();
      }
    },
    [enableViewTransition],
  );

  const setPreset = React.useCallback(
    (next: ThemePreset) => applyWithOptionalTransition(() => setPresetState(next)),
    [applyWithOptionalTransition],
  );

  const setMode = React.useCallback(
    (next: ThemeMode) => applyWithOptionalTransition(() => setModeState(next)),
    [applyWithOptionalTransition],
  );

  const toggleMode = React.useCallback(() => {
    applyWithOptionalTransition(() => {
      setModeState((cur) => {
        const effective = cur === 'system' ? getSystemMode() : cur;
        return effective === 'dark' ? 'light' : 'dark';
      });
    });
  }, [applyWithOptionalTransition]);

  const value = React.useMemo<ThemeContextValue>(
    () => ({
      preset,
      mode,
      resolvedMode,
      resolved: resolvedMode,
      setPreset,
      setMode,
      toggleMode,
      presets: THEME_PRESETS,
    }),
    [preset, mode, resolvedMode, setPreset, setMode, toggleMode],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = React.useContext(ThemeContext);
  if (!ctx) {
    throw new Error('useTheme() must be called inside <ThemeProvider>.');
  }
  return ctx;
}
