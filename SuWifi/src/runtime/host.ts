import type {CloseAction, WindowControls} from './contracts.ts';

export type NativeCloseFallbacks = {
  __SUWIFI_FALLBACK_CLOSE__?: (opId?: number) => void;
  __SUWIFI_FALLBACK_CLOSE_ACTION__?: (action: CloseAction, opId?: number) => void;
  __SUWIFI_FALLBACK_EXIT__?: (opId?: number) => void;
  __SUWIFI_NATIVE_DEPLOYING__?: boolean;
  __SUWIFI_LIFECYCLE_TIMEOUT_MS__?: number;
};

type TauriInternalsShape = {
  metadata?: {currentWindow?: {label?: unknown}};
  invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
  transformCallback: (fn: (event: {payload: unknown}) => void, once?: boolean) => number;
  unregisterCallback?: (id: number) => void;
};

type HostWindowShape = Window & NativeCloseFallbacks & {
  __TAURI_INTERNALS__?: TauriInternalsShape;
  __TAURI_EVENT_PLUGIN_INTERNALS__?: {
    unregisterListener?: (event: string, eventId: number) => void;
  };
} & Record<string, unknown>;

export type SubscribeHooks = {
  onFulfilled?: () => void;
  onRejected?: (error: unknown) => void;
};

type ListenerSlot<T> = {
  cancelled: boolean;
  cleaned: boolean;
  resolvedEventId: number | null;
  handler: ((payload: T) => void) | null;
  hooks: SubscribeHooks | null;
};

function hostWindow(): HostWindowShape | undefined {
  return (globalThis as unknown as {window?: HostWindowShape}).window;
}

export function hasNativeWindow(): boolean {
  const label = hostWindow()?.__TAURI_INTERNALS__?.metadata?.currentWindow?.label;
  return typeof label === 'string';
}

export function currentWindowLabel(): string {
  const label = hostWindow()?.__TAURI_INTERNALS__?.metadata?.currentWindow?.label;
  return typeof label === 'string' ? label : 'main';
}

export async function invokePlugin<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const internals = hostWindow()?.__TAURI_INTERNALS__;
  if (!internals) throw new Error('Tauri internals unavailable');
  return (await internals.invoke(command, args)) as T;
}

function releaseSlot<T>(
  win: HostWindowShape,
  internals: TauriInternalsShape,
  callbackId: number,
  slot: ListenerSlot<T>,
) {
  slot.handler = null;
  slot.hooks = null;
  if (slot.cleaned) return;
  slot.cleaned = true;
  internals.unregisterCallback?.(callbackId);
  Reflect.deleteProperty(win, `_${callbackId}`);
}

function bindTransformCallback<T>(internals: TauriInternalsShape, slot: ListenerSlot<T>): number {
  return internals.transformCallback(e => {
    if (slot.cancelled) return;
    slot.handler?.(e.payload as T);
  });
}

function attachListenCall<T>(
  win: HostWindowShape,
  internals: TauriInternalsShape,
  label: string,
  event: string,
  callbackId: number,
  slot: ListenerSlot<T>,
) {
  // R4-05: module-level helper never lexically captures caller handler/hooks parameters;
  // once cleanup() nulls slot.handler and slot.hooks, a permanently hung Promise retains zero business closures.
  void internals.invoke('plugin:event|listen', {
    event,
    target: {kind: 'Window', label},
    handler: callbackId,
  }).then(
    rawId => {
      const eventId = rawId as number;
      if (slot.cancelled) {
        releaseSlot(win, internals, callbackId, slot);
        win.__TAURI_EVENT_PLUGIN_INTERNALS__?.unregisterListener?.(event, eventId);
        void Promise.resolve(internals.invoke('plugin:event|unlisten', {event, eventId})).catch(() => {});
        return;
      }
      slot.resolvedEventId = eventId;
      const hooks = slot.hooks;
      slot.hooks = null;
      hooks?.onFulfilled?.();
    },
    error => {
      const hooks = slot.hooks;
      releaseSlot(win, internals, callbackId, slot);
      if (!slot.cancelled) hooks?.onRejected?.(error);
    },
  );
}

export function subscribeWindowEvent<T>(
  event: string,
  handler: (payload: T) => void,
  hooks?: SubscribeHooks,
): () => void {
  const win = hostWindow();
  const internals = win?.__TAURI_INTERNALS__;
  const label = internals?.metadata?.currentWindow?.label;
  if (!win || !internals || typeof label !== 'string') {
    const rejected = hooks?.onRejected;
    if (rejected) queueMicrotask(() => rejected(new Error('Native window metadata unavailable')));
    return () => {};
  }
  const slot: ListenerSlot<T> = {
    cancelled: false,
    cleaned: false,
    resolvedEventId: null,
    handler,
    hooks: hooks ?? null,
  };
  const callbackId = bindTransformCallback(internals, slot);
  attachListenCall(win, internals, label, event, callbackId, slot);

  return () => {
    if (slot.cancelled) return;
    slot.cancelled = true;
    releaseSlot(win, internals, callbackId, slot);
    if (slot.resolvedEventId !== null) {
      const eventId = slot.resolvedEventId;
      slot.resolvedEventId = null;
      win.__TAURI_EVENT_PLUGIN_INTERNALS__?.unregisterListener?.(event, eventId);
      void Promise.resolve(internals.invoke('plugin:event|unlisten', {event, eventId})).catch(() => {});
    }
  };
}

export function createDualChannelBridge<Args extends unknown[]>(
  fn: (...args: Args) => void,
  clearHostFallback: () => void,
) {
  let target: ((...args: Args) => void) | null = fn;
  let clearRef: (() => void) | null = clearHostFallback;
  let fallbackEnabled = true;
  let listenRejected = false;
  let sameTurnLocked = false;
  let fallbackCredits = 0;
  const creditTimers = new Set<ReturnType<typeof setTimeout>>();
  const seenOpIds: number[] = [];

  const clearCredits = () => {
    fallbackCredits = 0;
    for (const timer of creditTimers) clearTimeout(timer);
    creditTimers.clear();
  };

  const isValidOpId = (opId: number | undefined): opId is number =>
    typeof opId === 'number' && Number.isFinite(opId);

  const hasSeenOp = (opId: number): boolean => {
    if (seenOpIds.includes(opId)) return true;
    seenOpIds.push(opId);
    if (seenOpIds.length > 64) seenOpIds.shift();
    return false;
  };

  const runOnceInTurn = (args: Args) => {
    if (sameTurnLocked || !target) return;
    sameTurnLocked = true;
    queueMicrotask(() => {
      sameTurnLocked = false;
    });
    target(...args);
  };

  const deactivateFallback = () => {
    fallbackEnabled = false;
    clearRef?.();
  };

  return {
    onEvent(args: Args, opId?: number) {
      if (!target) return;
      deactivateFallback();
      if (isValidOpId(opId)) {
        if (hasSeenOp(opId)) return;
        target(...args);
        return;
      }
      if (fallbackCredits > 0) {
        fallbackCredits -= 1;
        const first = creditTimers.values().next().value;
        if (first !== undefined) {
          clearTimeout(first);
          creditTimers.delete(first);
        }
        return;
      }
      runOnceInTurn(args);
    },
    onFallback(args: Args, opId?: number) {
      if (!target || !fallbackEnabled) return;
      if (isValidOpId(opId)) {
        if (hasSeenOp(opId)) return;
        target(...args);
        return;
      }
      if (sameTurnLocked) return;
      if (!listenRejected) {
        fallbackCredits += 1;
        const timer = setTimeout(() => {
          creditTimers.delete(timer);
          if (fallbackCredits > 0) fallbackCredits -= 1;
        }, 1000);
        (timer as unknown as {unref?: () => void}).unref?.();
        creditTimers.add(timer);
      }
      runOnceInTurn(args);
    },
    onFulfilled() {
      deactivateFallback();
      clearCredits();
    },
    onRejected() {
      listenRejected = true;
      clearCredits();
    },
    dispose() {
      fallbackEnabled = false;
      clearCredits();
      clearRef?.();
      clearRef = null;
      target = null;
    },
  };
}

let activeDeployments = 0;
let acceptedExternalBusy = false;
let unresolvedBusyDuringLocal = false;
let pendingLocalIdleEchoes = 0;
const localEchoTimers = new Set<ReturnType<typeof setTimeout>>();
let nativeEventEpoch = 0;
let latchedBusyEpoch: number | null = null;
let boundDeployWindow: HostWindowShape | undefined;
let lifecycleRecheckTimer: ReturnType<typeof setTimeout> | null = null;
let lifecycleRecheckInFlight = false;
let lifecycleRecheckAttempt = 0;
let lifecycleRecheckSeq = 0;
let initialProbePending = false;
let initialProbeUncertain = false;
let provisionalReadDuringInitialProbe = false;
let initialProbeRetries = 0;
let lifecycleQueryTimeoutMs = 1500;
const deploymentListeners = new Set<() => void>();
const lifecycleReaders = new Set<() => Promise<{deploying?: unknown} | null | undefined>>();

const LIFECYCLE_BACKOFF_MS = [200, 400, 800, 1500, 2000];
const MAX_INITIAL_PROBE_RETRIES = 6;

function clearLocalEchoCredits() {
  pendingLocalIdleEchoes = 0;
  for (const timer of localEchoTimers) clearTimeout(timer);
  localEchoTimers.clear();
}

function addLocalEchoCredit() {
  pendingLocalIdleEchoes += 1;
  const timer = setTimeout(() => {
    localEchoTimers.delete(timer);
    if (pendingLocalIdleEchoes > 0) pendingLocalIdleEchoes -= 1;
  }, 2500);
  (timer as unknown as {unref?: () => void}).unref?.();
  localEchoTimers.add(timer);
}

function consumeLocalEchoCredit(): boolean {
  if (pendingLocalIdleEchoes <= 0) return false;
  pendingLocalIdleEchoes -= 1;
  const first = localEchoTimers.values().next().value;
  if (first !== undefined) {
    clearTimeout(first);
    localEchoTimers.delete(first);
  }
  return true;
}

function effectiveLifecycleTimeoutMs(): number {
  const override = hostWindow()?.__SUWIFI_LIFECYCLE_TIMEOUT_MS__;
  if (typeof override === 'number' && Number.isFinite(override) && override > 0) {
    return override;
  }
  return lifecycleQueryTimeoutMs;
}

export function setLifecycleQueryTimeoutForTest(ms: number) {
  lifecycleQueryTimeoutMs = ms > 0 ? ms : 1500;
}

function syncWindowBusyPromotion() {
  if (activeDeployments === 0 && Boolean(hostWindow()?.__SUWIFI_NATIVE_DEPLOYING__) && !acceptedExternalBusy) {
    acceptedExternalBusy = true;
    clearLocalEchoCredits();
  }
}

function isExternallyLatched(): boolean {
  syncWindowBusyPromotion();
  return acceptedExternalBusy || (latchedBusyEpoch !== null && latchedBusyEpoch === nativeEventEpoch);
}

function needsLifecycleProbe(): boolean {
  return isExternallyLatched() || initialProbePending;
}

function shouldScheduleAutomaticProbe(): boolean {
  return isExternallyLatched() || (initialProbePending && initialProbeRetries < MAX_INITIAL_PROBE_RETRIES);
}

function hasActiveConsumers(): boolean {
  return deploymentListeners.size > 0 || lifecycleReaders.size > 0;
}

function currentLifecycleReader(): (() => Promise<{deploying?: unknown} | null | undefined>) | null {
  const customReaders = [...lifecycleReaders];
  if (customReaders.length > 0) return customReaders[customReaders.length - 1];
  return hasNativeWindow() ? () => invokePlugin<{deploying?: unknown}>('read_lifecycle_state') : null;
}

function stopLifecycleRecheck(abortInFlight = false) {
  if (lifecycleRecheckTimer !== null) {
    clearTimeout(lifecycleRecheckTimer);
    lifecycleRecheckTimer = null;
  }
  if (abortInFlight && lifecycleRecheckInFlight) {
    if (initialProbePending) {
      initialProbeUncertain = true;
    }
    ++lifecycleRecheckSeq;
    lifecycleRecheckInFlight = false;
  }
  lifecycleRecheckAttempt = 0;
}

function emitDeploymentChange() {
  for (const listener of deploymentListeners) listener();
}

async function runLifecycleRecheck() {
  if (lifecycleRecheckInFlight || !needsLifecycleProbe() || !hasActiveConsumers()) return;
  const reader = currentLifecycleReader();
  if (!reader) {
    return;
  }
  lifecycleRecheckInFlight = true;
  const attemptId = ++lifecycleRecheckSeq;
  const queryEpoch = nativeEventEpoch;
  let timedOut = false;
  let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
  const invokeReader = () => {
    try {
      return Promise.resolve(reader());
    } catch (err) {
      return Promise.reject(err);
    }
  };
  try {
    const snap = await Promise.race([
      invokeReader(),
      new Promise<undefined>(resolve => {
        timeoutHandle = setTimeout(() => {
          timedOut = true;
          resolve(undefined);
        }, effectiveLifecycleTimeoutMs());
        (timeoutHandle as unknown as {unref?: () => void}).unref?.();
      }),
    ]);
    if (timeoutHandle !== null) {
      clearTimeout(timeoutHandle);
      timeoutHandle = null;
    }
    if (attemptId !== lifecycleRecheckSeq) return;
    if (nativeEventEpoch !== queryEpoch) return;
    if (!timedOut && snap && typeof snap === 'object' && typeof snap.deploying === 'boolean') {
      const win = hostWindow();
      if (!snap.deploying) {
        const hadUncertainty = initialProbeUncertain || provisionalReadDuringInitialProbe;
        const wasLatched = isExternallyLatched() || unresolvedBusyDuringLocal;
        initialProbePending = false;
        initialProbeUncertain = false;
        provisionalReadDuringInitialProbe = false;
        initialProbeRetries = 0;
        unresolvedBusyDuringLocal = false;
        acceptedExternalBusy = false;
        if (wasLatched || hadUncertainty) {
          if (win) win.__SUWIFI_NATIVE_DEPLOYING__ = false;
          latchedBusyEpoch = null;
          nativeEventEpoch += 1;
          stopLifecycleRecheck();
          emitDeploymentChange();
        }
        return;
      }
      // snap.deploying === true
      if (activeDeployments > 0) {
        // Retain unresolved inherited busy observation until local attempt finishes, then recheck authoritatively.
        unresolvedBusyDuringLocal = true;
        return;
      }
      initialProbePending = false;
      initialProbeUncertain = false;
      provisionalReadDuringInitialProbe = false;
      initialProbeRetries = 0;
      const wasLatched = isExternallyLatched();
      acceptedExternalBusy = true;
      clearLocalEchoCredits();
      if (win) win.__SUWIFI_NATIVE_DEPLOYING__ = true;
      if (!wasLatched) {
        nativeEventEpoch += 1;
        emitDeploymentChange();
      }
      return;
    }
    if (initialProbePending) {
      initialProbeUncertain = true;
      initialProbeRetries += 1;
    }
  } catch {
    if (attemptId === lifecycleRecheckSeq && initialProbePending) {
      initialProbeUncertain = true;
      initialProbeRetries += 1;
    }
  } finally {
    if (timeoutHandle !== null) clearTimeout(timeoutHandle);
    if (attemptId === lifecycleRecheckSeq) {
      lifecycleRecheckInFlight = false;
      if (shouldScheduleAutomaticProbe() && hasActiveConsumers()) {
        scheduleLifecycleRecheck(true);
      } else {
        if (!needsLifecycleProbe()) {
          stopLifecycleRecheck();
        }
        if (initialProbePending && initialProbeUncertain) {
          emitDeploymentChange();
        }
      }
    }
  }
}

function scheduleLifecycleRecheck(advance = false) {
  if (!shouldScheduleAutomaticProbe() || !hasActiveConsumers() || !currentLifecycleReader()) {
    stopLifecycleRecheck();
    return;
  }
  if (lifecycleRecheckTimer !== null || lifecycleRecheckInFlight) return;
  const idx = Math.min(lifecycleRecheckAttempt, LIFECYCLE_BACKOFF_MS.length - 1);
  const delay = LIFECYCLE_BACKOFF_MS[idx];
  if (advance) lifecycleRecheckAttempt = Math.min(lifecycleRecheckAttempt + 1, LIFECYCLE_BACKOFF_MS.length - 1);
  const timer = setTimeout(() => {
    lifecycleRecheckTimer = null;
    void runLifecycleRecheck();
  }, delay);
  (timer as unknown as {unref?: () => void}).unref?.();
  lifecycleRecheckTimer = timer;
}

function armInitialLifecycleProbe() {
  if (isExternallyLatched()) {
    scheduleLifecycleRecheck(false);
    return;
  }
  if (!currentLifecycleReader() || !hasActiveConsumers()) return;
  initialProbePending = true;
  initialProbeRetries = 0;
  if (!lifecycleRecheckInFlight && lifecycleRecheckTimer === null) {
    void runLifecycleRecheck();
  }
}

function ensureNativeDeployListener() {
  const win = hostWindow();
  if (!win || typeof win.addEventListener !== 'function' || boundDeployWindow === win) return;
  boundDeployWindow = win;
  nativeEventEpoch = 0;
  latchedBusyEpoch = null;
  acceptedExternalBusy = Boolean(win.__SUWIFI_NATIVE_DEPLOYING__);
  unresolvedBusyDuringLocal = false;
  clearLocalEchoCredits();
  initialProbePending = Boolean(hasNativeWindow() && !acceptedExternalBusy);
  initialProbeUncertain = false;
  provisionalReadDuringInitialProbe = false;
  initialProbeRetries = 0;
  stopLifecycleRecheck(true);
  win.addEventListener('suwifi://native-deploying', (event: Event) => {
    if (event instanceof CustomEvent && typeof event.detail === 'boolean') {
      if (event.detail === true) {
        if (activeDeployments > 0) {
          if (initialProbePending) {
            unresolvedBusyDuringLocal = true;
          }
          win.__SUWIFI_NATIVE_DEPLOYING__ = false;
          return;
        }
        initialProbePending = false;
        initialProbeUncertain = false;
        provisionalReadDuringInitialProbe = false;
        initialProbeRetries = 0;
        acceptedExternalBusy = true;
        clearLocalEchoCredits();
        win.__SUWIFI_NATIVE_DEPLOYING__ = true;
      } else {
        const wasExternallyLatched = acceptedExternalBusy
          || unresolvedBusyDuringLocal
          || initialProbePending
          || initialProbeUncertain
          || (latchedBusyEpoch !== null && latchedBusyEpoch === nativeEventEpoch);
        initialProbePending = false;
        initialProbeUncertain = false;
        provisionalReadDuringInitialProbe = false;
        initialProbeRetries = 0;
        unresolvedBusyDuringLocal = false;
        acceptedExternalBusy = false;
        win.__SUWIFI_NATIVE_DEPLOYING__ = false;
        latchedBusyEpoch = null;
        if (!wasExternallyLatched && (activeDeployments > 0 || consumeLocalEchoCredit())) {
          stopLifecycleRecheck(true);
          return;
        }
      }
      nativeEventEpoch += 1;
      latchedBusyEpoch = null;
      stopLifecycleRecheck(true);
      if (isExternallyLatched()) scheduleLifecycleRecheck(false);
      emitDeploymentChange();
    }
  });
  win.addEventListener('focus', () => {
    if (needsLifecycleProbe()) {
      initialProbeRetries = 0;
      stopLifecycleRecheck(true);
      void runLifecycleRecheck();
    }
  });
}

function resetWhenNoConsumers() {
  if (!hasActiveConsumers()) {
    initialProbePending = false;
    initialProbeUncertain = false;
    provisionalReadDuringInitialProbe = false;
    initialProbeRetries = 0;
    unresolvedBusyDuringLocal = false;
    acceptedExternalBusy = Boolean(hostWindow()?.__SUWIFI_NATIVE_DEPLOYING__);
    clearLocalEchoCredits();
    stopLifecycleRecheck(true);
  }
}

export function registerLifecycleReader(
  reader: () => Promise<{deploying?: unknown} | null | undefined>,
): () => void {
  ensureNativeDeployListener();
  lifecycleReaders.add(reader);
  armInitialLifecycleProbe();
  return () => {
    lifecycleReaders.delete(reader);
    resetWhenNoConsumers();
  };
}

export function recheckNativeLifecycleNow() {
  ensureNativeDeployListener();
  if (needsLifecycleProbe()) {
    initialProbeRetries = 0;
    stopLifecycleRecheck(true);
    void runLifecycleRecheck();
  }
}

export function getNativeDeployEpoch(): number {
  ensureNativeDeployListener();
  return nativeEventEpoch;
}

export function isNativeDeploying(): boolean {
  ensureNativeDeployListener();
  return activeDeployments > 0 || isExternallyLatched();
}

export function isNativeLifecyclePending(): boolean {
  ensureNativeDeployListener();
  if (isNativeDeploying()) return true;
  if (!initialProbePending || !initialProbeUncertain) return false;
  return lifecycleRecheckInFlight || lifecycleRecheckTimer !== null || shouldScheduleAutomaticProbe();
}

export function hasUnresolvedLifecycleUncertainty(): boolean {
  ensureNativeDeployListener();
  return initialProbePending && initialProbeUncertain;
}

export function isInitialLifecycleProbePending(): boolean {
  ensureNativeDeployListener();
  return initialProbePending;
}

export function noteProvisionalConfigSnapshot() {
  ensureNativeDeployListener();
  if (initialProbePending) {
    provisionalReadDuringInitialProbe = true;
  }
}

export function latchExternalDeploymentBusy() {
  ensureNativeDeployListener();
  initialProbePending = false;
  initialProbeUncertain = false;
  provisionalReadDuringInitialProbe = false;
  initialProbeRetries = 0;
  unresolvedBusyDuringLocal = false;
  clearLocalEchoCredits();
  stopLifecycleRecheck(true);
  const wasLatched = isExternallyLatched();
  acceptedExternalBusy = true;
  const win = hostWindow();
  if (win) win.__SUWIFI_NATIVE_DEPLOYING__ = true;
  if (!wasLatched) {
    nativeEventEpoch += 1;
    emitDeploymentChange();
  }
  scheduleLifecycleRecheck(false);
}

export function handleBusyCloseRejection(sentEpoch: number): 'retry-now' | 'wait' {
  ensureNativeDeployListener();
  if (!isNativeDeploying() && nativeEventEpoch !== sentEpoch) {
    return 'retry-now';
  }
  initialProbePending = false;
  initialProbeUncertain = false;
  provisionalReadDuringInitialProbe = false;
  initialProbeRetries = 0;
  clearLocalEchoCredits();
  stopLifecycleRecheck(true);
  if (!acceptedExternalBusy) {
    latchedBusyEpoch = sentEpoch;
    emitDeploymentChange();
  }
  scheduleLifecycleRecheck(false);
  return 'wait';
}

export function onNativeDeploymentChange(listener: () => void): () => void {
  ensureNativeDeployListener();
  deploymentListeners.add(listener);
  if (isExternallyLatched()) scheduleLifecycleRecheck(false);
  else if (initialProbePending || currentLifecycleReader()) armInitialLifecycleProbe();
  return () => {
    deploymentListeners.delete(listener);
    resetWhenNoConsumers();
  };
}

export function beginLocalDeployment(): (rejectedAsBusy?: boolean) => void {
  ensureNativeDeployListener();
  let ended = false;
  const startedWhileInitialUnresolved = initialProbePending;
  activeDeployments += 1;
  if (activeDeployments === 1) emitDeploymentChange();
  return (rejectedAsBusy = false) => {
    if (ended) return;
    ended = true;
    activeDeployments = Math.max(0, activeDeployments - 1);
    if (activeDeployments === 0) {
      if (rejectedAsBusy || unresolvedBusyDuringLocal) {
        unresolvedBusyDuringLocal = false;
        latchExternalDeploymentBusy();
      } else if (!acceptedExternalBusy) {
        addLocalEchoCredit();
        if (startedWhileInitialUnresolved && initialProbePending) {
          initialProbeUncertain = true;
          recheckNativeLifecycleNow();
        }
      } else {
        scheduleLifecycleRecheck(false);
      }
      emitDeploymentChange();
    }
  };
}

export async function trackNativeDeployment<T>(task: () => Promise<T>): Promise<T> {
  const end = beginLocalDeployment();
  let rejectedAsBusy = false;
  try {
    return await task();
  } catch (err) {
    rejectedAsBusy = Boolean(err && typeof err === 'object' && 'kind' in err && (err as {kind?: unknown}).kind === 'busy');
    throw err;
  } finally {
    end(rejectedAsBusy);
  }
}

export function cachedPreviewCloseAction(): CloseAction {
  try {
    const raw = hostWindow()?.localStorage?.getItem('suwifi-theme-v2');
    if (raw && JSON.parse(raw)?.closeAction === 'exit') return 'exit';
  } catch {
    // ignore storage errors in restricted contexts
  }
  return 'tray';
}

export function createWindowControls(): WindowControls {
  let seq = 0;
  let latest = false;
  const listeners = new Set<(maximized: boolean) => void>();

  const refresh = async (): Promise<boolean> => {
    const current = ++seq;
    const value = await invokePlugin<boolean>('plugin:window|is_maximized', {
      label: currentWindowLabel(),
    });
    if (current === seq) {
      latest = value;
      for (const listener of listeners) listener(value);
    }
    return latest;
  };

  return {
    minimize: () => invokePlugin<void>('plugin:window|minimize', {label: currentWindowLabel()}),
    async toggleMaximize() {
      ++seq;
      await invokePlugin<void>('plugin:window|toggle_maximize', {label: currentWindowLabel()});
      return refresh();
    },
    isMaximized: () => refresh(),
    startDragging: () => invokePlugin<void>('plugin:window|start_dragging', {label: currentWindowLabel()}),
    async onMaximizedChanged(listener) {
      let active = true;
      const notify = (value: boolean) => {
        if (active) listener(value);
      };
      listeners.add(notify);
      const sync = () => {
        if (active) void refresh().catch(() => {});
      };
      const win = hostWindow();
      let domBound = false;
      const bindDom = () => {
        if (domBound || !win || typeof win.addEventListener !== 'function') return;
        domBound = true;
        win.addEventListener('resize', sync);
        win.addEventListener('focus', sync);
      };
      const unbindDom = () => {
        if (!domBound || !win || typeof win.removeEventListener !== 'function') return;
        domBound = false;
        win.removeEventListener('resize', sync);
        win.removeEventListener('focus', sync);
      };
      // R3-06 & R4-06: attach DOM fallback at t=0, perform one seq-guarded calibration query
      // immediately when native tauri://resize attaches, and keep DOM fallback if calibration fails.
      bindDom();
      const stopTauriResize = subscribeWindowEvent('tauri://resize', sync, {
        onFulfilled: () => {
          if (!active) return;
          void refresh().then(
            () => {
              if (active) unbindDom();
            },
            () => {},
          );
        },
      });
      sync();
      return () => {
        active = false;
        listeners.delete(notify);
        unbindDom();
        stopTauriResize();
      };
    },
  };
}
