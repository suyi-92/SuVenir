import {invoke as nativeInvoke} from '@tauri-apps/api/core';
import {getCurrentWindow} from '@tauri-apps/api/window';
import type {AppError, CloseAction, SuWifiRuntime} from './contracts.ts';
import {
  createDualChannelBridge,
  createWindowControls,
  hasNativeWindow,
  subscribeWindowEvent,
  trackNativeDeployment,
  type NativeCloseFallbacks,
} from './host.ts';

export {createWindowControls, hasNativeWindow};

async function invoke<T>(command: string, args?: {req: unknown}): Promise<T> {
  try {
    return await nativeInvoke<T>(command, args);
  } catch (error) {
    if (error && typeof error === 'object' && 'kind' in error && 'message' in error) throw error;
    throw {kind: 'ipc', message: String(error)} satisfies AppError;
  }
}

type CloseActionPayload = CloseAction | {action?: unknown; opId?: unknown};

function parseCloseActionPayload(payload: CloseActionPayload): {action: CloseAction | null; opId?: number} {
  if (payload === 'tray' || payload === 'exit') return {action: payload};
  if (payload && typeof payload === 'object') {
    const action = payload.action === 'tray' || payload.action === 'exit' ? payload.action : null;
    const opId = typeof payload.opId === 'number' ? payload.opId : undefined;
    return {action, opId};
  }
  return {action: null};
}

export function createTauriRuntime(): SuWifiRuntime {
  const closeWindow = (): Promise<void> => invoke('close_window');
  return {
    readConfig: req => invoke('read_config', req && {req}),
    listAdapters: req => invoke('list_adapters', {req}),
    listProfiles: req => invoke('list_profiles', {req}),
    readLink: req => invoke('read_link', {req}),
    connectProfile: req => invoke('connect_profile', {req}),
    addWifiProfile: req => invoke('add_wifi_profile', {req}),
    forgetWifiProfile: req => invoke('forget_wifi_profile', {req}),
    scanSignals: (ticket, fresh, passive) => invoke('scan_signals', {
      req: {ticket, fresh, ...(passive ? {passive: true} : {})},
    }),
    probe: (ticket, policy) => invoke('probe_target', {req: {ticket, policy}}),
    readStatus: req => invoke('read_status', {req}),
    readDiagnostics: req => invoke('read_diagnostics', {req}),
    validateApply: req => trackNativeDeployment(() => invoke('validate_apply', {req})),
    apply: req => trackNativeDeployment(() => invoke('apply_settings', {req})),
    remove: req => trackNativeDeployment(() => invoke('remove_service', {req})),
    readUiPreferences: () => invoke('read_ui_preferences'),
    saveUiPreferences: (preferences, sequence) => invoke('save_ui_preferences', {
      req: {...preferences, ...(sequence !== undefined && {revision: sequence})},
    }),
    syncWindowFrame: req => invoke('sync_window_frame', {req}),
    ...(hasNativeWindow() && {windowControls: createWindowControls()}),
    syncTrayState: req => invoke('sync_tray_state', {req}),
    hideToTray: () => invoke('hide_to_tray'),
    async restoreWindow() {
      const main = getCurrentWindow();
      await main.show();
      await main.unminimize();
      await main.setFocus();
    },
    async onCloseRequested(prevent, change) {
      if (!hasNativeWindow()) {
        throw new Error('Native window metadata unavailable');
      }
      const host = (globalThis as unknown as {window?: Window & NativeCloseFallbacks}).window;
      let active = true;

      let closeFallback: ((opId?: number) => void) | null = null;
      let actionFallback: ((action: CloseAction, opId?: number) => void) | null = null;
      let exitFallback: ((opId?: number) => void) | null = null;

      const closeBridge = createDualChannelBridge(
        () => {
          if (!active) return;
          if (!prevent()) void closeWindow().catch(() => {});
        },
        () => {
          if (host && closeFallback && host.__SUWIFI_FALLBACK_CLOSE__ === closeFallback) {
            delete host.__SUWIFI_FALLBACK_CLOSE__;
          }
        },
      );

      const actionBridge = createDualChannelBridge(
        (action: CloseAction) => {
          if (!active) return;
          change(action);
        },
        () => {
          if (host && actionFallback && host.__SUWIFI_FALLBACK_CLOSE_ACTION__ === actionFallback) {
            delete host.__SUWIFI_FALLBACK_CLOSE_ACTION__;
          }
        },
      );

      const exitBridge = createDualChannelBridge(
        () => {
          if (!active) return;
          prevent(true);
        },
        () => {
          if (host && exitFallback && host.__SUWIFI_FALLBACK_EXIT__ === exitFallback) {
            delete host.__SUWIFI_FALLBACK_EXIT__;
          }
        },
      );

      closeFallback = () => closeBridge.onFallback([]);
      actionFallback = (action: CloseAction, opId?: number) => {
        if (action === 'tray' || action === 'exit') actionBridge.onFallback([action], opId);
      };
      exitFallback = (opId?: number) => exitBridge.onFallback([], opId);

      if (host) {
        host.__SUWIFI_FALLBACK_CLOSE__ = closeFallback;
        host.__SUWIFI_FALLBACK_CLOSE_ACTION__ = actionFallback;
        host.__SUWIFI_FALLBACK_EXIT__ = exitFallback;
      }

      const stopClose = subscribeWindowEvent<unknown>(
        'tauri://close-requested',
        () => closeBridge.onEvent([]),
        {
          onFulfilled: () => closeBridge.onFulfilled(),
          onRejected: () => {
            closeBridge.onRejected();
            if (active && host && typeof host.dispatchEvent === 'function') {
              host.dispatchEvent(new Event('suwifi://close-fallback-active'));
            }
          },
        },
      );

      const stopAction = subscribeWindowEvent<CloseActionPayload>(
        'suwifi://close-action',
        payload => {
          const {action, opId} = parseCloseActionPayload(payload);
          if (action) actionBridge.onEvent([action], opId);
        },
        {
          onFulfilled: () => actionBridge.onFulfilled(),
          onRejected: () => actionBridge.onRejected(),
        },
      );

      const stopExit = subscribeWindowEvent<unknown>(
        'suwifi://exit',
        payload => exitBridge.onEvent([], typeof payload === 'number' ? payload : undefined),
        {
          onFulfilled: () => exitBridge.onFulfilled(),
          onRejected: () => exitBridge.onRejected(),
        },
      );

      const onNativeActionFallback = (event: Event) => {
        if (!active || !(event instanceof CustomEvent)) return;
        const {action, opId} = parseCloseActionPayload(event.detail as CloseActionPayload);
        if (action) actionBridge.onEvent([action], opId);
      };
      const onNativeExitFallback = (event: Event) => {
        if (!active || !(event instanceof CustomEvent)) return;
        exitBridge.onEvent([], typeof event.detail === 'number' ? event.detail : undefined);
      };
      if (host && typeof host.addEventListener === 'function') {
        host.addEventListener('suwifi://native-close-action-fallback', onNativeActionFallback);
        host.addEventListener('suwifi://native-exit-fallback', onNativeExitFallback);
      }

      return () => {
        active = false;
        if (host && typeof host.removeEventListener === 'function') {
          host.removeEventListener('suwifi://native-close-action-fallback', onNativeActionFallback);
          host.removeEventListener('suwifi://native-exit-fallback', onNativeExitFallback);
        }
        closeBridge.dispose();
        actionBridge.dispose();
        exitBridge.dispose();
        closeFallback = null;
        actionFallback = null;
        exitFallback = null;
        stopClose();
        stopAction();
        stopExit();
      };
    },
    destroyWindow: closeWindow,
    readLifecycleState: () => invoke('read_lifecycle_state'),
    cancel: req => invoke('cancel_job', {req}),
    dispose() {},
  };
}
