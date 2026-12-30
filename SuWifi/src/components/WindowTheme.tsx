import {useLayoutEffect, useRef} from 'react';
import {useTheme} from '@sukit/tokens';
import type {CloseAction, SuWifiRuntime, UiPreferences, WindowFrameRequest} from '../runtime/contracts';
import {cacheTheme, compositeCaptionColors} from '../runtime/preferences';

function sameFrame(a: WindowFrameRequest | null, b: WindowFrameRequest | null): boolean {
  return Boolean(a && b && a.theme === b.theme && a.background === b.background && a.foreground === b.foreground);
}

export function WindowTheme({runtime, pending, save, closeAction, setCloseAction}: {
  runtime: SuWifiRuntime; pending?: Promise<UiPreferences | null>; save: (prefs: UiPreferences) => void;
  closeAction: CloseAction; setCloseAction: (value: CloseAction) => void;
}) {
  const {preset, mode, resolvedMode, setMode, setPreset} = useTheme();
  const previous = useRef({preset, mode, closeAction});
  const edited = useRef(false);
  const currentMode = useRef({mode, resolvedMode});
  currentMode.current = {mode, resolvedMode};
  const scheduleRef = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    if (previous.current.preset === preset && previous.current.mode === mode && previous.current.closeAction === closeAction) return;
    edited.current = true;
    previous.current = {preset, mode, closeAction};
    cacheTheme(previous.current);
    save(previous.current);
  }, [save, preset, mode, closeAction]);

  useLayoutEffect(() => {
    let active = true;
    void pending?.then(theme => {
      if (!theme || !active || edited.current) return;
      previous.current = {...theme, closeAction: theme.closeAction ?? 'tray'};
      cacheTheme(previous.current);
      setCloseAction(previous.current.closeAction);
      setPreset(theme.preset);
      setMode(theme.mode);
    });
    return () => {active = false;};
  }, [pending, setPreset, setMode, setCloseAction]);

  useLayoutEffect(() => {
    const contrast = matchMedia('(forced-colors: active)');
    let active = true;
    let queued = false;
    let inFlight = false;
    let applied: WindowFrameRequest | null = null;
    let failed: WindowFrameRequest | null = null;
    let retryCount = 0;
    let retryPending = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;

    const clearRetry = () => {
      if (retryTimer !== undefined) {
        clearTimeout(retryTimer);
        retryTimer = undefined;
      }
    };

    const readDesired = (): WindowFrameRequest => {
      const {mode: activeMode, resolvedMode: activeResolved} = currentMode.current;
      const theme = activeMode === 'system' ? null : activeResolved;
      if (contrast.matches) {
        return {theme, background: null, foreground: null};
      }
      const body = getComputedStyle(document.body);
      const chrome = document.querySelector<HTMLElement>('.suwifi-titlebar, .app-header') ?? document.body;
      return {
        theme,
        ...compositeCaptionColors(
          body.backgroundColor,
          getComputedStyle(chrome).backgroundColor,
          body.color,
          [],
        ),
      };
    };

    const pump = async (allowFailedRetry = false) => {
      if (inFlight || !active) return;
      inFlight = true;
      let canRetryFailed = allowFailedRetry;
      try {
        while (active) {
          const target = readDesired();
          if (sameFrame(applied, target)) return;
          if (sameFrame(failed, target)) {
            if (!canRetryFailed) return;
            canRetryFailed = false;
          } else {
            failed = null;
            retryCount = 0;
            clearRetry();
          }
          try {
            await runtime.syncWindowFrame(target);
            if (!active) return;
            applied = target;
            failed = null;
            retryCount = 0;
            clearRetry();
          } catch {
            if (!active) return;
            applied = null;
            const current = readDesired();
            if (!sameFrame(current, target)) continue;
            if (!sameFrame(failed, target)) {
              failed = target;
              retryCount = 0;
            }
            if (retryCount < 1) {
              retryCount += 1;
              clearRetry();
              retryTimer = setTimeout(() => {
                retryTimer = undefined;
                schedule(true);
              }, 120);
            }
            return;
          }
        }
      } finally {
        inFlight = false;
      }
    };

    // The parent ThemeProvider applies its tokens after child layout effects.
    const schedule = (isRetry = false) => {
      if (isRetry) retryPending = true;
      if (queued || !active) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        const timerDriven = retryPending;
        retryPending = false;
        if (!active || inFlight) return;
        const next = readDesired();
        if (!sameFrame(failed, next)) {
          failed = null;
          retryCount = 0;
          clearRetry();
        } else if (!timerDriven && (retryTimer !== undefined || retryCount >= 1)) {
          return;
        }
        void pump(timerDriven);
      });
    };

    const onSignal = () => schedule(false);
    const onFocus = () => {
      if (!active || inFlight || sameFrame(applied, readDesired())) return;
      failed = null;
      retryCount = 0;
      clearRetry();
      schedule(false);
    };

    scheduleRef.current = onSignal;
    onSignal();
    contrast.addEventListener('change', onSignal);
    window.addEventListener('focus', onFocus);
    return () => {
      active = false;
      clearRetry();
      if (scheduleRef.current === onSignal) scheduleRef.current = null;
      contrast.removeEventListener('change', onSignal);
      window.removeEventListener('focus', onFocus);
    };
  }, [runtime]);

  useLayoutEffect(() => {
    scheduleRef.current?.();
  }, [runtime, preset, mode, resolvedMode]);

  return null;
}
