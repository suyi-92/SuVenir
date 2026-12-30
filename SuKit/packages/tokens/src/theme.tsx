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
    lightSurface: string;
    darkSurface: string;
    accent: string;
    darkAccent: string;
  };
}

export const THEME_PRESETS: readonly ThemePresetMeta[] = [
  {
    id: 'paper',
    name: 'Editorial Paper',
    label: '人文纸墨',
    description: '温润暖纸与暖炭 · 低噪陶橙',
    swatches: {
      lightCanvas: '#f6f3ec',
      darkCanvas: '#181715',
      lightSurface: '#faf7f0',
      darkSurface: '#201e1b',
      accent: '#c96442',
      darkAccent: '#e07d59',
    },
  },
  {
    id: 'pure',
    name: 'Mintlify Pure',
    label: '无界纯白',
    description: '纯白画布与墨黑 · 极简细线',
    swatches: {
      lightCanvas: '#ffffff',
      darkCanvas: '#0b0c0e',
      lightSurface: '#ffffff',
      darkSurface: '#121417',
      accent: '#0f766e',
      darkAccent: '#2dd4bf',
    },
  },
  {
    id: 'silk',
    name: 'Mercury Silk',
    label: '水银柔紫',
    description: '丝雾白卡与夜空 · 无框柔影',
    swatches: {
      lightCanvas: '#f3f5fa',
      darkCanvas: '#11121d',
      lightSurface: '#fafbfe',
      darkSurface: '#181a29',
      accent: '#4f46e5',
      darkAccent: '#7c7aff',
    },
  },
  {
    id: 'botanical',
    name: 'Oura Botanical',
    label: '大地青瓷',
    description: '亚麻燕麦与深森 · 温润青瓷',
    swatches: {
      lightCanvas: '#f3f0e8',
      darkCanvas: '#131714',
      lightSurface: '#f8f6ef',
      darkSurface: '#1a201b',
      accent: '#1d7a66',
      darkAccent: '#4ec4a7',
    },
  },
  {
    id: 'glass',
    name: 'Spatial Glass',
    label: '空气玻璃',
    description: '冰透磨砂与夜幕 · 晴空高光',
    swatches: {
      lightCanvas: '#eef3fa',
      darkCanvas: '#0d111a',
      lightSurface: 'rgba(246, 250, 255, 0.72)',
      darkSurface: 'rgba(24, 31, 46, 0.78)',
      accent: '#0071e3',
      darkAccent: '#3b9eff',
    },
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
  storageKey?: string | null;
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
    return storageKey === null ? defaultPreset : readStored(storageKey).preset ?? defaultPreset;
  });
  const [mode, setModeState] = React.useState<ThemeMode>(() => {
    return storageKey === null ? defaultMode : readLegacyMode(legacyModeStorageKey) ?? readStored(storageKey).mode ?? defaultMode;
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
  const previousPresetRef = React.useRef<ThemePreset>(preset);
  const changingTimerRef = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const changingFrameRef = React.useRef<number | undefined>(undefined);

  React.useLayoutEffect(() => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    const themeChanged = previousResolvedRef.current !== resolvedMode || previousPresetRef.current !== preset;
    if (
      themeChanged &&
      typeof window !== 'undefined' &&
      !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    ) {
      if (changingTimerRef.current !== undefined) clearTimeout(changingTimerRef.current);
      if (changingFrameRef.current !== undefined) cancelAnimationFrame(changingFrameRef.current);
      root.dataset.themeChanging = 'true';
      const clearFlag = () => {
        if (changingTimerRef.current !== undefined) clearTimeout(changingTimerRef.current);
        if (changingFrameRef.current !== undefined) cancelAnimationFrame(changingFrameRef.current);
        delete root.dataset.themeChanging;
        changingTimerRef.current = undefined;
        changingFrameRef.current = undefined;
      };
      changingFrameRef.current = requestAnimationFrame(() => {
        changingFrameRef.current = requestAnimationFrame(clearFlag);
      });
      changingTimerRef.current = setTimeout(clearFlag, 180);
    }
    previousResolvedRef.current = resolvedMode;
    previousPresetRef.current = preset;
    root.setAttribute('data-sukit-theme', preset);
    root.setAttribute('data-sukit-mode', resolvedMode);
    root.setAttribute('data-theme', resolvedMode);
    root.style.colorScheme = resolvedMode;
  }, [preset, resolvedMode]);

  React.useEffect(() => {
    return () => {
      if (changingTimerRef.current !== undefined) clearTimeout(changingTimerRef.current);
      if (changingFrameRef.current !== undefined) cancelAnimationFrame(changingFrameRef.current);
    };
  }, []);

  React.useEffect(() => {
    if (typeof window === 'undefined' || storageKey === null) return;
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
