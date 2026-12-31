import type {
  AdapterInfo, AppError, ApplyRequest, CloseAction, ConfigSnapshot, DeploymentResult, DiagnosticsRequest, NearbyNetwork,
  ServiceSnapshot, Settings, SuWifiRuntime, Ticket, UiPreferences,
} from '../runtime/contracts.ts';
import {
  beginLocalDeployment,
  getNativeDeployEpoch,
  handleBusyCloseRejection,
  hasUnresolvedLifecycleUncertainty,
  isInitialLifecycleProbePending,
  isNativeDeploying,
  isNativeLifecyclePending,
  noteProvisionalConfigSnapshot,
  onNativeDeploymentChange,
  recheckNativeLifecycleNow,
  registerLifecycleReader,
} from '../runtime/host.ts';
import {systemClock, startPolling, type Clock} from '../runtime/scheduler.ts';
import {checkBaseline, confirmationQueue} from '../domain/deployment.ts';
import {canConnect, identityChanged} from '../domain/profiles.ts';
import {cloneSettings, normalize, validateTiming} from '../domain/settings.ts';
import {validateProbe} from '../domain/probePolicy.ts';
import {cachedScan, canonicalSsidKey, initialState, reducer, type RefreshReason} from './reducer.ts';
import {RequestCoordinator} from './requestCoordinator.ts';
import {canDeploy, canPollLink, canRemove, canScanAdapter, currentDraft, linkMatchesProfile, ready, selectedSettings} from './selectors.ts';
import {profileKey, type Hint, type WindowDialog, type WindowState} from './model.ts';

function errorOf(error: unknown): AppError {
  if (typeof error === 'object' && error && 'message' in error) {
    return {kind: 'runtime', ...error, message: String(error.message)};
  }
  return {kind: 'runtime', message: String(error)};
}

function verified(kind: 'apply' | 'remove', service: ServiceSnapshot) {
  return kind === 'apply' ? service.installed && service.running : !service.installed;
}

function deploymentWarning(kind: 'apply' | 'remove', service: ServiceSnapshot | null, transactionWarning?: string): Hint | null {
  let status = '';
  if (!service) {
    status = kind === 'apply' ? '守护配置已写入，但当前服务运行状态暂不可核实，请刷新或查看日志。'
      : '卸载指令已执行，但当前服务状态暂不可核实，请刷新确认。';
  } else if (!verified(kind, service)) {
    status = kind === 'apply' ? '守护配置已保存，但服务当前未运行，请查看日志核实。'
      : '卸载指令已执行，但服务仍处于注册状态，请刷新或查看日志。';
  }
  if (!status && !transactionWarning) return null;
  return {tone: 'warning', message: [transactionWarning, status].filter(Boolean).join('\n'),
    deployment: status ? kind : undefined, transactionWarning};
}

export function createController(runtime: SuWifiRuntime, render: (state: WindowState) => void, clock: Clock = systemClock,
  closeAction: CloseAction = 'tray') {
  const requests = new RequestCoordinator(runtime);
  const approvedOpen = new Set<string>();
  let state = initialState(closeAction);
  if (isNativeDeploying()) {
    state = {...state, inheritedDeploying: true};
  }
  let dialogTrigger: HTMLElement | null = null;
  let observation = 0;
  let disposed = false;
  let closeTrigger: HTMLElement | null = null;
  type CloseAttemptContext = {forceExit: boolean; fromDeferred: boolean; cancelled: boolean};
  let polling: ReturnType<typeof startPolling> | undefined;
  let stopRescan: (() => void) | undefined;
  let stopNativeDeploy: (() => void) | undefined;
  let stopLifecycleReader: (() => void) | undefined;
  let localDeployActive = false;
  let lastReconciledDeployEpoch = getNativeDeployEpoch();
  let reconcileLoop: Promise<void> | undefined;
  let settlingTask: Promise<void> | undefined;
  let stopReconcileTimer: (() => void) | undefined;
  let reconcileRetryCount = 0;
  let deferredBusyRetries = 0;
  let lastSeenRetryEpoch = lastReconciledDeployEpoch;
  const MAX_RECONCILE_RETRIES = 2;

  function stopReconcileRetry() {
    stopReconcileTimer?.();
    stopReconcileTimer = undefined;
  }

  function scheduleReconcileRetry() {
    if (disposed || stopReconcileTimer || reconcileRetryCount >= MAX_RECONCILE_RETRIES) return;
    reconcileRetryCount += 1;
    stopReconcileTimer = clock.after(1000, () => {
      stopReconcileTimer = undefined;
      reconcileInheritedDeployment();
    });
  }
  let visibilitySeq = 0;
  let activeHideSeq = 0;
  let pendingDialogDirty: boolean | undefined;
  let activeCloseCtx: CloseAttemptContext | undefined;
  let cooldown: {guid: string; until: number} | undefined;
  let trayScan: {guid: string; generation: number; retry: boolean} | undefined;
  let pendingInterruptedScan: {guid: string; retry: boolean} | undefined;
  const backoff = {status: {failures: 0, until: 0}, link: {failures: 0, until: 0}};
  let queuedTheme: UiPreferences | undefined;
  // Native preference revisions outlive a WebView reload.
  let themeSeq = Math.floor(performance.timeOrigin);
  let saving: Promise<void> | undefined;
  let statusRun: Promise<void> | undefined;
  let linkRun: Promise<void> | undefined;
  let closingFlush = false;
  let destroying: Promise<void> | undefined;
  let cancelDestroy: (() => void) | undefined;

  const USER_EDIT_ACTIONS = new Set<Parameters<typeof reducer>[1]['type']>([
    'applied', 'advanced', 'bySignal', 'sortOrderBySignal', 'profileAdded', 'profileForgotten',
    'clearMissing', 'restoreMissing', 'focus', 'toggle', 'move',
  ]);

  function dispatch(action: Parameters<typeof reducer>[1]) {
    if (disposed || (state.closingWindow && USER_EDIT_ACTIONS.has(action.type))) return;
    const next = reducer(state, action);
    if (next.probeGeneration !== state.probeGeneration) requests.cancel('probe');
    const cooldownActive = Boolean(cooldown && cooldown.guid === next.selectedAdapter && clock.now() < cooldown.until);
    const radioRestored = action.type === 'link' && state.link?.radio !== 'on' && next.link?.radio === 'on' &&
      currentDraft(next)?.scanInvalidated && (state.link?.radio === 'off' || (!requests.running('scan') && !cooldownActive));
    if (action.type === 'link' && next.link?.radio === 'off') {
      requests.cancel('scan');
      stopRescan?.();
      stopRescan = undefined;
      cooldown = undefined;
      pendingInterruptedScan = undefined;
    }
    const interrupt = cancelDestroy && ((!state.busy && next.busy) || (!state.dialogDirty && next.dialogDirty) ||
      (next.dirty && (!state.dirty || currentDraft(next)?.settings !== currentDraft(state)?.settings)));
    if (!state.dialog && !state.busy && (next.dialog || next.busy) && typeof document !== 'undefined') {
      dialogTrigger = typeof HTMLElement !== 'undefined' && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    }
    state = next;
    if (interrupt) {
      cancelDestroy?.();
      if (state.closeIntent !== 'confirm') return promptClose();
    }
    render(state);
    if (radioRestored) void scan();
    else if (action.type === 'link' && next.link?.radio === 'on' && currentDraft(next)?.scanInvalidated && cooldownActive && !stopRescan) {
      resumeScan();
    }
  }
  const patch = (patch: Partial<WindowState>) => dispatch({type: 'patch', patch});
  const warn = (error: unknown) => patch({hint: {tone: 'warning', message: errorOf(error).message}});

  function timedRead<T>(read: (t: Ticket) => Promise<T>, timeout = 9000) {
    return async (ticket: Ticket, signal: AbortSignal) => {
      let stop: () => void;
      const deadline = new Promise<never>((_, reject) => {
        signal.onabort = () => reject(signal.reason);
        stop = clock.after(timeout, () => {
          reject(new Error('读取超时，请刷新重试。'));
          void runtime.cancel(ticket).catch(() => {});
        });
      });
      try {
        return await Promise.race([read(ticket), deadline]);
      } finally {
        stop!();
        signal.onabort = null;
      }
    };
  }

  function updateService(service: ServiceSnapshot | null) {
    let {hint} = state;
    if (hint?.deployment) {
      if (hint.tone === 'warning') hint = deploymentWarning(hint.deployment, service, hint.transactionWarning);
      else if (!service || !verified(hint.deployment, service)) hint = null;
    }
    patch({service, serviceError: !service, hint});
  }

  async function poll(job: 'status' | 'link' | 'passiveScan' | 'periodicScan', scheduled = false) {
    if (job === 'passiveScan' || job === 'periodicScan') {
      if (
        disposed
        || state.inTray
        || state.busy
        || state.refreshing
        || state.reconciling
        || state.connecting
        || state.addingWifi
        || state.forgettingWifi
        || Boolean(trayScan)
        || Boolean(pendingInterruptedScan)
        || !ready(state)
        || state.link?.radio === 'off'
        || requests.running('scan')
      ) {
        return;
      }
      const draft = currentDraft(state);
      if (!draft) return;
      const cooldownActive = Boolean(cooldown && cooldown.guid === state.selectedAdapter && clock.now() < cooldown.until);
      const needsFresh = !draft.hasScanned || draft.scanInvalidated;
      const isPassive = job === 'passiveScan' && (!needsFresh || cooldownActive);
      const seq = ++observation;
      return requests.run('scan', timedRead(t => runtime.scanSignals(t, !isPassive, isPassive)), result => {
        if (result.adapterGuid !== state.selectedAdapter) return;
        dispatch({type: 'scan', scan: result, observation: seq});
      }, () => {});
    }
    const retry = backoff[job];
    if (disposed || state.busy) return;
    if (requests.running(job)) return job === 'status' ? statusRun : linkRun;
    if (scheduled && (state.refreshing || clock.now() < retry.until)) return;
    const reset = () => {retry.failures = retry.until = 0;};
    const failed = (error: unknown) => {
      retry.until = clock.now() + Math.min(30000, 3000 * 2 ** ++retry.failures);
      if (job === 'status') updateService(null);
      else dispatch({type: 'linkFailed', message: errorOf(error).message});
    };
    if (job === 'status') {
      const current = requests.run(job, timedRead(runtime.readStatus), service => {
        reset();
        updateService(service);
      }, failed).finally(() => {
        if (statusRun === current) statusRun = undefined;
      });
      statusRun = current;
      return current;
    }
    const linkReady = scheduled ? canPollLink(state) : canPollLink({...state, reconciling: false});
    if (!linkReady || state.connecting || state.addingWifi || state.forgettingWifi) return;
    const seq = ++observation;
    const current = requests.run(job, timedRead(runtime.readLink), link => {
      reset();
      dispatch({type: 'link', link, observation: seq});
      if (state.dialog?.kind === 'connect') {
        const d = state.dialog;
        if (state.link?.radio === 'off' || linkMatchesProfile(state.link, {
          name: d.name,
          ssid: d.ssid,
          ssidHex: d.ssidHex,
          metadataError: 0,
          availability: 'available',
        })) {
          patch({dialog: null});
        }
      }
    }, failed).finally(() => {
      if (linkRun === current) linkRun = undefined;
    });
    linkRun = current;
    return current;
  }

  function resumeScan() {
    stopRescan?.();
    stopRescan = undefined;
    if (!cooldown || cooldown.guid !== state.selectedAdapter || disposed || state.inTray) return;
    const delay = cooldown.until - clock.now();
    if (delay <= 0) void scan(false);
    else stopRescan = clock.after(delay, () => scan(false));
  }

  function scan(retry = true) {
    if (cooldown && (cooldown.guid !== state.selectedAdapter || clock.now() >= cooldown.until)) {
      cooldown = undefined;
    }
    if (disposed || !state.selectedAdapter || state.link?.radio === 'off') return;
    if (state.inTray) {
      trayScan = {guid: state.selectedAdapter, generation: state.listGeneration, retry};
      return;
    }
    if (pendingInterruptedScan?.guid === state.selectedAdapter) {
      pendingInterruptedScan = undefined;
    }
    trayScan = undefined;
    stopRescan?.();
    stopRescan = undefined;
    cooldown = undefined;
    const seq = ++observation;
    return requests.run('scan', timedRead(t => runtime.scanSignals(t, true)), result => {
      if (result.adapterGuid !== state.selectedAdapter) return;
      dispatch({type: 'scan', scan: result, observation: seq});
      const draft = currentDraft(state);
      const stale = draft?.scanInvalidated || draft?.rows.some(r => r.scanStale);
      if ((retry && result.state === 'cooldown') || (stale && cachedScan(result.state))) {
        cooldown = {guid: result.adapterGuid, until: clock.now() + 10000};
        resumeScan();
      }
    }, warn);
  }

  function recoverPendingScan(interrupted?: {guid: string | null; retry: boolean}) {
    if (disposed || !state.selectedAdapter || state.link?.radio === 'off') return;
    const effective = interrupted && interrupted.guid === state.selectedAdapter
      ? {guid: state.selectedAdapter, retry: interrupted.retry}
      : pendingInterruptedScan?.guid === state.selectedAdapter
        ? pendingInterruptedScan
        : undefined;
    if (state.inTray) {
      const draft = currentDraft(state);
      if (effective || draft?.scanInvalidated || draft?.rows.some(r => r.scanStale)) {
        trayScan = {
          guid: state.selectedAdapter,
          generation: state.listGeneration,
          retry: effective ? effective.retry : (trayScan?.retry ?? false),
        };
      }
      return;
    }
    if (!canScanAdapter(state) || requests.running('scan')) return;
    if (cooldown?.guid === state.selectedAdapter) {
      if (pendingInterruptedScan?.guid === state.selectedAdapter) {
        pendingInterruptedScan = undefined;
      }
      resumeScan();
      return;
    }
    const pending = trayScan?.guid === state.selectedAdapter && trayScan.generation === state.listGeneration
      ? trayScan
      : undefined;
    const draft = currentDraft(state);
    const stale = Boolean(draft?.scanInvalidated || draft?.rows.some(r => r.scanStale));
    if (pending) {
      void scan(pending.retry);
    } else if (effective) {
      void scan(effective.retry);
    } else if (stale) {
      void scan(false);
    }
  }

  function resetRequests(guid: string | null, deploying = false) {
    if (!guid || guid !== state.selectedAdapter) {
      pendingInterruptedScan = undefined;
    } else if (requests.running('scan')) {
      pendingInterruptedScan = {guid, retry: true};
    } else if (trayScan && trayScan.guid === guid) {
      pendingInterruptedScan = {
        guid,
        retry: Boolean(trayScan.retry || (pendingInterruptedScan?.guid === guid && pendingInterruptedScan.retry)),
      };
    }
    trayScan = undefined;
    stopRescan?.();
    stopRescan = undefined;
    if (!deploying) cooldown = undefined;
    return requests.reset(guid);
  }

  function select(guid: string | null) {
    if (disposed || state.busy) return;
    dispatch({type: 'select', guid, generation: resetRequests(guid)});
    const status = poll('status');
    if (!guid || state.adapterError || state.adapters.find(a => a.adapterGuid === guid)?.offline) return {status};
    const profiles = requests.run('profiles', timedRead(t => runtime.listProfiles(t)), profiles => {
      dispatch({type: 'profiles', profiles});
      void scan();
      void poll('link');
    }, error => {
      patch({adapterError: errorOf(error).message, refreshing: false});
      if (!state.inTray) void poll('link');
    });
    return {status, profiles};
  }

  function recoverAdapterOrScan(interrupted?: {guid: string | null; retry: boolean}) {
    const selected = state.selectedAdapter;
    const selectedOffline = selected ? state.adapters.find(a => a.adapterGuid === selected)?.offline : false;
    if (selected && state.displayedAdapter !== selected && !state.adapterError && !selectedOffline && !requests.running('profiles')) {
      select(selected);
      return;
    }
    recoverPendingScan(interrupted);
  }

  type RefreshOutcome = 'ok' | 'failed' | 'skipped';

  function isConnectDialogValidAfterRefresh(s: WindowState): boolean {
    const d = s.dialog;
    if (d?.kind !== 'connect') return true;
    const effective = {...s, inheritedDeploying: false, reconciling: false, refreshing: false};
    if (s.externalChange || s.readFailed || !ready(effective) || s.link?.radio === 'off') return false;
    if (d.adapterGuid !== s.selectedAdapter) return false;
    const row = currentDraft(s)?.rows.find(r => r.rowId === d.rowId);
    if (!row || !canConnect(row.profile)) return false;
    if (normalize(row.profile.ssidHex) !== normalize(d.ssidHex)
      || normalize(row.profile.authTag) !== normalize(d.authTag)) {
      return false;
    }
    return !linkMatchesProfile(s.link, row.profile);
  }

  async function refresh(reason: RefreshReason = 'manual', initial = false, fromInherited = false): Promise<RefreshOutcome> {
    const afterDeployment = typeof reason === 'object';
    const blockedByDeploy = (state.deploying && !afterDeployment)
      || (state.inheritedDeploying && !initial && !fromInherited && !afterDeployment);
    if (disposed || state.closingWindow || state.busy || (state.refreshing && !fromInherited)
      || (state.reconciling && !fromInherited) || blockedByDeploy) return 'skipped';
    if (state.externalChange && reason === 'manual' && !fromInherited) {
      patch({dialog: {kind: 'reload'}});
      return 'skipped';
    }
    const refreshStartEpoch = getNativeDeployEpoch();
    const interruptedByRefresh = requests.running('scan')
      ? {guid: state.selectedAdapter, retry: true}
      : trayScan && trayScan.guid === state.selectedAdapter
        ? {guid: trayScan.guid, retry: trayScan.retry}
        : undefined;
    const priorCooldown = cooldown && cooldown.guid === state.selectedAdapter
      ? cooldown
      : undefined;
    const generation = resetRequests(state.selectedAdapter, afterDeployment);
    const priorBaseline = state.baseline;
    const hint = state.hint;
    const preserveInheritedDialog = fromInherited && (
      (state.dialog?.kind === 'advanced' && (state.dialogDirty || !state.externalChange))
      || state.dialog?.kind === 'failure'
      || state.dialog?.kind === 'diagnostics'
      || (!state.externalChange && (state.dialog?.kind === 'remove' || state.dialog?.kind === 'apply' || state.dialog?.kind === 'connect'))
    );
    const preservedDialog = preserveInheritedDialog ? state.dialog : null;
    patch({refreshing: true, listGeneration: generation, probing: false, connecting: null, addingWifi: false, forgettingWifi: false,
      ...(preserveInheritedDialog ? {} : {dialog: null}),
      hint: hint?.tone === 'warning' && (hint.deployment || hint.transactionWarning || (fromInherited && (hint.windowError || hint.localCancel))) ? hint : null});
    const result: {
      config?: ConfigSnapshot;
      adapters?: AdapterInfo[];
      error?: string;
      configTimeout?: string;
      adaptersTimeout?: string;
    } = {};
    await Promise.all([
      requests.run('config', timedRead(async (t): Promise<ConfigSnapshot> => {
        if (isInitialLifecycleProbePending()) {
          await Promise.resolve();
          await Promise.resolve();
          await Promise.resolve();
        }
        if (isInitialLifecycleProbePending()) {
          noteProvisionalConfigSnapshot();
        }
        try {
          return await runtime.readConfig(t);
        } catch (error) {
          return {baseline: {kind: 'unreadable', reason: errorOf(error).message}, settings: null};
        }
      }), config => {result.config = config;}, error => {result.configTimeout = errorOf(error).message;}),
      requests.run('adapters', timedRead(t => runtime.listAdapters(t).catch(error => {
        result.error = errorOf(error).message;
        return [];
      })), items => {result.adapters = items;}, error => {result.adaptersTimeout = errorOf(error).message;}),
    ]);
    if (disposed) return 'skipped';
    if (generation !== state.listGeneration) {
      if (!fromInherited && settlingTask) await settlingTask;
      return 'skipped';
    }
    const {config, adapters, error, configTimeout, adaptersTimeout} = result;
    if (!config || !adapters || (reason !== 'manual' && config.baseline.kind === 'unreadable')) {
      const dropPreserved = Boolean(preservedDialog && state.dialog === preservedDialog && (
        preservedDialog.kind === 'remove'
        || preservedDialog.kind === 'apply'
        || preservedDialog.kind === 'connect'
        || (preservedDialog.kind === 'advanced' && !state.dialogDirty)
      ));
      dispatch({
        type: 'refreshFailed',
        adapters,
        adapterError: adaptersTimeout ?? (adapters ? (error ?? null) : null),
        adapterListError: Boolean(adaptersTimeout || error),
        readTimeout: configTimeout ?? null,
        dropDialog: dropPreserved,
      });
      const selectedOffline = Boolean(state.selectedAdapter && state.adapters.find(a => a.adapterGuid === state.selectedAdapter)?.offline);
      if (!cooldown && priorCooldown && priorCooldown.guid === state.selectedAdapter && !selectedOffline && !state.adapterError) {
        cooldown = priorCooldown;
      } else if (selectedOffline || state.adapterError || (cooldown && cooldown.guid !== state.selectedAdapter)) {
        cooldown = undefined;
      }
      if (selectedOffline || state.adapterError || (pendingInterruptedScan && pendingInterruptedScan.guid !== state.selectedAdapter)) {
        pendingInterruptedScan = undefined;
      }
      if (afterDeployment) await poll('status');
      else if (!fromInherited) recoverAdapterOrScan(interruptedByRefresh);
      return 'failed';
    }
    dispatch({type: 'refresh', config, adapters, reason, error});
    const configIngested = !state.readFailed && config.baseline.kind !== 'unreadable';
    if (configIngested && !fromInherited && !localDeployActive && !isNativeDeploying()
      && getNativeDeployEpoch() === refreshStartEpoch) {
      lastReconciledDeployEpoch = refreshStartEpoch;
      reconcileRetryCount = 0;
      stopReconcileRetry();
    }
    if (preservedDialog && state.dialog === preservedDialog) {
      if (preservedDialog.kind === 'remove' || preservedDialog.kind === 'apply') {
        if (state.externalChange || state.readFailed || !!checkBaseline(preservedDialog.request.baseline, state.baseline)) {
          patch({dialog: null});
        }
      } else if (preservedDialog.kind === 'advanced' && !state.dialogDirty) {
        if (state.externalChange || state.readFailed || !!checkBaseline(priorBaseline, state.baseline)
          || preservedDialog.settings.adapter !== state.selectedAdapter) {
          patch({dialog: null});
        }
      } else if (preservedDialog.kind === 'connect') {
        if (state.externalChange || state.readFailed || preservedDialog.adapterGuid !== state.selectedAdapter) {
          patch({dialog: null});
        }
      }
    }
    const reads = select(state.selectedAdapter);
    if (afterDeployment) await reads?.status;
    if (!initial) await reads?.profiles;
    if (preservedDialog && state.dialog === preservedDialog) {
      if (preservedDialog.kind === 'apply') {
        const draft = currentDraft(state);
        const nextReq = draft ? selectedSettings(draft) : null;
        const sameCandidates = !!nextReq
          && nextReq.adapter === preservedDialog.request.settings.adapter
          && nextReq.profiles.length === preservedDialog.request.settings.profiles.length
          && nextReq.profiles.every((p, i) => {
            const prev = preservedDialog.request.settings.profiles[i];
            return p.name === prev.name
              && normalize(p.ssidHex) === normalize(prev.ssidHex)
              && normalize(p.authTag) === normalize(prev.authTag);
          });
        if (!canDeploy({...state, inheritedDeploying: false, reconciling: false}) || !sameCandidates) {
          patch({dialog: null});
        }
      } else if (preservedDialog.kind === 'connect') {
        if (!isConnectDialogValidAfterRefresh(state)) {
          patch({dialog: null});
        }
      }
    }
    return configIngested ? 'ok' : 'failed';
  }

  function connect(rowId: string, confirmed?: Extract<WindowDialog, {kind: 'connect'}>) {
    const draft = currentDraft(state);
    const row = draft?.rows.find(r => r.rowId === rowId);
    if (!draft || !row || !ready(state) || state.reconciling || state.connecting || state.link?.radio === 'off' || !canConnect(row.profile)) return;
    const adapterGuid = state.selectedAdapter!;
    if (confirmed && confirmed.adapterGuid !== adapterGuid) return;
    const {name, ssid, ssidHex, authTag} = confirmed ?? row.profile;
    const allowOpen = !!confirmed || row.profile.open;
    if (linkMatchesProfile(state.link, confirmed ? {...row.profile, name, ssid, ssidHex, authTag} : row.profile)) return;
    const key = JSON.stringify([rowId, ssidHex, authTag]);
    if (allowOpen) {
      const saved = state.saved;
      const authorized = saved && saved.adapter === adapterGuid && !row.identityChanged &&
        !identityChanged(saved, row.profile) && !identityChanged({...draft.settings, profiles: draft.baselineProfiles}, row.profile) &&
        saved.profiles.some(p => p.name === name && p.allowOpen);
      if (confirmed) approvedOpen.add(key);
      if (!authorized && !approvedOpen.has(key)) {
        patch({dialog: {kind: 'connect', rowId, adapterGuid, name, ssid, ssidHex, authTag}});
        return;
      }
    }
    requests.cancel('link');
    requests.cancel('probe');
    patch({connecting: rowId, probing: false, probe: null, probeError: null, hint: null});
    const request = {profileName: name, ssidHex, authTag, allowOpen};
    return requests.run('connect', timedRead(ticket => runtime.connectProfile({ticket, ...request}), 12000), result => {
      if (result.adapterGuid !== state.selectedAdapter || result.profileName !== name) return;
      const {link} = result;
      dispatch({type: 'link', link, observation: ++observation});
      const expectedKey = canonicalSsidKey(ssid, ssidHex);
      const observedKey = canonicalSsidKey(link.ssid, link.ssidHex);
      const hasExpected = expectedKey !== null && expectedKey.length > 0;
      const hasObserved = observedKey !== null && observedKey.length > 0;
      const ssidMismatch = Boolean(link.connected && hasExpected && hasObserved && expectedKey !== observedKey);
      const ssidMissing = Boolean(link.connected && hasExpected && !hasObserved);
      if (result.connected && !ssidMismatch && !ssidMissing) {
        patch({hint: {tone: 'positive', connection: name, message: '已切换至 ' + name}});
      } else if (ssidMismatch || link.radio === 'off' || link.state === 'disconnected' || (link.connected && link.profileName !== name)) {
        patch({hint: {tone: 'warning', connection: name, message: '未能确认切换至 ' + name + '，请核对当前无线状态。'}});
      } else {
        const detail = result.connected && ssidMissing
          ? '已发送连接请求，系统正在完成无线关联…'
          : result.detail;
        patch({hint: {tone: 'info', connection: name, message: detail}});
      }
    }, error => {
      const {kind, message, win32Code} = errorOf(error);
      if (kind === 'identityChanged') approvedOpen.delete(key);
      if (kind === 'radioOff' || win32Code === 0x80342002) {
        dispatch({type: 'link', observation: ++observation, link: {adapterGuid, profileName: null, ssid: null,
          connected: false, quality: null, addresses: [], gateways: [], radio: 'off'}});
      }
      patch({hint: {tone: 'warning', connection: name, message}});
    }, () => patch({connecting: null}));
  }

  function probe() {
    const draft = currentDraft(state);
    if (!ready(state) || !draft || state.probing || state.connecting) return;
    const {preset, family, targets} = cloneSettings(draft.settings);
    const generation = state.probeGeneration;
    const probeObs = ++observation;
    const started = clock.now();
    patch({probing: true, probeError: null, probeObservation: probeObs});
    return requests.run('probe', t => runtime.probe(t, {preset, family, targets}),
      (health, ticket) => {
        if (generation !== state.probeGeneration) return;
        if (health.online && state.lastOfflineObservation > probeObs
          && (state.lastLinkMode === 'disconnected' || state.lastLinkMode === 'radioOff')) {
          return;
        }
        const time = new Date().toTimeString().slice(0, 8);
        patch({probe: {health, time, elapsedMs: Math.round(clock.now() - started)}});
        if (requests.accepts(ticket) && currentDraft(state)?.settings.bySignal) void scan();
      },
      error => {
        if (generation === state.probeGeneration) patch({probeError: errorOf(error).message, probe: null});
      },
      () => patch({probing: false}));
  }

  function editAdvanced() {
    const draft = currentDraft(state);
    if (ready(state) && !state.deploying && draft) patch({dialog: {kind: 'advanced', settings: cloneSettings(draft.settings)}});
  }

  function commitAdvanced(settings: Settings): AppError | null {
    if (state.busy || state.deploying || state.inheritedDeploying || state.reconciling || state.closingWindow) {
      return {kind: 'busy', message: '正在完成当前部署操作，请稍候再确认参数。'};
    }
    if (state.readTimeout) {
      return {kind: 'timeout', message: state.readTimeout};
    }
    if (state.dialog?.kind !== 'advanced' || state.dialog.settings.adapter !== settings.adapter) {
      return {kind: 'invalidAdapter', message: '参数与当前编辑的网卡不匹配。'};
    }
    const invalid = validateTiming(settings) ?? validateProbe(settings, state.saved?.targets);
    if (invalid) return invalid;
    const previous = state.drafts.get(settings.adapter);
    dispatch({type: 'advanced', settings});
    if (settings.adapter === state.selectedAdapter && currentDraft(state) !== previous) requests.cancel('probe');
    return null;
  }

  async function diagnostics(request: DiagnosticsRequest = {source: 'status'}, force = false) {
    if (state.busy || state.deploying || state.inheritedDeploying || state.closingWindow) return;
    const current = state.dialog;
    const same = current?.kind === 'diagnostics' && current.request.source === request.source &&
      current.request.transactionId === request.transactionId;
    if (!force && same && !current.error) return;
    const dialog: WindowDialog = {kind: 'diagnostics', request, result: same ? current.result : undefined, refreshing: true};
    patch({dialog});
    try {
      if (request.source === 'status') {
        await poll('status');
        if (state.dialog === dialog) patch({dialog: {...dialog, refreshing: false}});
        return;
      }
      const result = await runtime.readDiagnostics(request);
      if (state.dialog === dialog) patch({dialog: {...dialog, result, refreshing: false}});
    } catch (error) {
      if (state.dialog === dialog) patch({dialog: {...dialog, error: errorOf(error), refreshing: false}});
    }
  }

  async function settleDeferredClose() {
    if (disposed || localDeployActive || state.deploying || state.inheritedDeploying || state.reconciling
      || reconcileLoop || isNativeLifecyclePending()) {
      return;
    }
    if (state.closeIntent !== 'deferred') return;
    const epochReconciled = lastReconciledDeployEpoch === getNativeDeployEpoch()
      && !state.readFailed
      && !state.externalChange
      && !state.unverifiedApplied
      && !hasUnresolvedLifecycleUncertainty();
    if (state.dirty || state.dialogDirty) {
      promptClose();
      return;
    }
    if (!epochReconciled || state.dialog?.kind === 'failure') {
      patch({closeIntent: 'idle'});
      return;
    }
    patch({closeIntent: 'idle'});
    await destroyWindow(false, false, true);
  }

  function dispose() {
    if (disposed) return;
    cancelDestroy?.();
    disposed = true;
    trayScan = undefined;
    pendingDialogDirty = undefined;
    activeCloseCtx = undefined;
    stopLifecycleReader?.();
    stopLifecycleReader = undefined;
    stopNativeDeploy?.();
    stopNativeDeploy = undefined;
    stopReconcileRetry();
    polling?.stop();
    stopRescan?.();
    requests.dispose();
    runtime.dispose();
  }

  function saveQueuedTheme() {
    if (!queuedTheme) return;
    const next = queuedTheme;
    queuedTheme = undefined;
    const seq = ++themeSeq;
    saving = runtime.saveUiPreferences(next, seq).catch(() => {
      if (seq === themeSeq && !queuedTheme) warn('主题偏好写入失败，本次窗口仍使用所选主题。');
    }).then(() => {
      if (seq !== themeSeq) return;
      saving = undefined;
      saveQueuedTheme();
    });
  }

  function rollbackClosingWindow(extraPatch: Partial<WindowState>) {
    const dirtyPatch = state.dialog?.kind === 'advanced' && pendingDialogDirty !== undefined
      ? {dialogDirty: pendingDialogDirty}
      : {};
    pendingDialogDirty = undefined;
    patch({closingWindow: false, ...dirtyPatch, ...extraPatch});
  }

  async function finishClose(confirmedDirty: boolean, ctx: CloseAttemptContext) {
    if (saving || queuedTheme) {
      const waitForTheme = async (ms: number) => {
        let expired = false;
        let stop: () => void;
        const deadline = new Promise<void>(resolve => {
          stop = clock.after(ms, () => {expired = true; resolve();});
          cancelDestroy = () => {
            ctx.cancelled = true;
            ctx.forceExit = false;
            if (activeCloseCtx === ctx) activeCloseCtx = undefined;
            cancelDestroy = undefined;
            destroying = undefined;
            resolve();
          };
        });
        while (saving && !expired && !ctx.cancelled) await Promise.race([saving, deadline]);
        stop!();
        return expired;
      };
      try {
        if (!saving && queuedTheme) saveQueuedTheme();
        if (await waitForTheme(500) && !ctx.cancelled) {
          closingFlush = true;
          if (queuedTheme) saveQueuedTheme();
          await waitForTheme(200);
          while (!ctx.cancelled && queuedTheme) {
            saveQueuedTheme();
            await waitForTheme(50);
          }
        }
      } finally {
        closingFlush = false;
      }
      if (ctx.cancelled) return;
      cancelDestroy = undefined;
    }
    if (disposed || ctx.cancelled) return;
    if (state.inheritedDeploying) recheckNativeLifecycleNow();
    if (state.deploying || state.inheritedDeploying || state.reconciling || state.busy || state.addingWifi || state.forgettingWifi
      || (!confirmedDirty && (state.dirty || state.dialogDirty))) {
      if (ctx.fromDeferred && !ctx.forceExit && !(state.dirty || state.dialogDirty)) {
        patch({closeIntent: 'deferred'});
        return;
      }
      if (ctx.forceExit) void restoreFromTray();
      if (state.closeIntent !== 'confirm') promptClose();
      return;
    }
    if (ctx.fromDeferred && !ctx.forceExit) {
      if (isNativeLifecyclePending()) {
        patch({closeIntent: 'deferred'});
        return;
      }
      const epochReconciled = lastReconciledDeployEpoch === getNativeDeployEpoch()
        && !state.readFailed
        && !state.externalChange
        && !state.unverifiedApplied
        && !hasUnresolvedLifecycleUncertainty();
      if (!epochReconciled || state.dialog?.kind === 'failure') {
        patch({closeIntent: 'idle'});
        return;
      }
    }
    patch({closingWindow: true});
    for (let attempt = 0; attempt < 2; attempt++) {
      const sentEpoch = getNativeDeployEpoch();
      try {
        await runtime.destroyWindow!();
        pendingDialogDirty = undefined;
        lastReconciledDeployEpoch = getNativeDeployEpoch();
        patch({closingWindow: false, closeIntent: 'idle', dialog: null});
        dispose();
        return;
      } catch (error) {
        const appErr = errorOf(error);
        if (appErr.kind === 'busy') {
          const expiredBusy = handleBusyCloseRejection(sentEpoch) === 'retry-now';
          const becameDirty = !confirmedDirty && (state.dirty || state.dialogDirty || pendingDialogDirty === true);
          if (ctx.forceExit || becameDirty) {
            if (ctx.forceExit) void restoreFromTray();
            if (state.closeIntent !== 'confirm') promptClose();
            rollbackClosingWindow({
              ...(expiredBusy ? {} : {inheritedDeploying: true}),
              closeIntent: 'confirm',
            });
            reconcileInheritedDeployment();
            return;
          }
          if (expiredBusy) {
            if (ctx.fromDeferred && !ctx.forceExit) {
              if (deferredBusyRetries < 2) {
                deferredBusyRetries += 1;
                rollbackClosingWindow({closeIntent: 'deferred'});
                reconcileInheritedDeployment();
                void settleDeferredClose();
                return;
              }
              deferredBusyRetries = 0;
              rollbackClosingWindow({closeIntent: 'idle', hint: {tone: 'warning', windowError: true, message: appErr.message}});
              reconcileInheritedDeployment();
              return;
            }
            if (attempt === 0) continue;
            if (ctx.forceExit) void restoreFromTray();
            rollbackClosingWindow({closeIntent: 'idle', hint: {tone: 'warning', windowError: true, message: appErr.message}});
            reconcileInheritedDeployment();
            return;
          }
          const confirmPrompt = state.closeIntent === 'confirm';
          rollbackClosingWindow({
            inheritedDeploying: true,
            closeIntent: confirmPrompt ? 'confirm' : 'deferred',
          });
          reconcileInheritedDeployment();
          return;
        }
        if (ctx.forceExit) void restoreFromTray();
        rollbackClosingWindow({closeIntent: 'idle', hint: {tone: 'warning', windowError: true, message: appErr.message}});
        reconcileInheritedDeployment();
        return;
      }
    }
  }

  function destroyWindow(confirmedDirty = false, fromForceExit = false, fromDeferred = false) {
    if (disposed) return Promise.resolve();
    if (!fromDeferred) deferredBusyRetries = 0;
    if (destroying && activeCloseCtx && !activeCloseCtx.cancelled) {
      if (fromForceExit) activeCloseCtx.forceExit = true;
      if (!fromDeferred) activeCloseCtx.fromDeferred = false;
      return destroying;
    }
    const ctx: CloseAttemptContext = {forceExit: fromForceExit, fromDeferred, cancelled: false};
    activeCloseCtx = ctx;
    const attempt = finishClose(confirmedDirty, ctx).finally(() => {
      if (destroying === attempt) destroying = undefined;
      if (activeCloseCtx === ctx) activeCloseCtx = undefined;
    });
    destroying = attempt;
    return attempt;
  }

  function promptClose(): void {
    cancelDestroy?.();
    deferredBusyRetries = 0;
    const focused = typeof document !== 'undefined' && document.activeElement;
    closeTrigger = focused && focused !== document.body && focused instanceof HTMLElement ? focused : dialogTrigger;
    patch({closeIntent: 'confirm'});
  }

  function restoreFromTray() {
    const seq = ++visibilitySeq;
    activeHideSeq = 0;
    return runtime.restoreWindow?.().then(() => {
      if (seq !== visibilitySeq) return;
      if (polling) polling.restore();
      else patch({inTray: false});
    }, error => {
      if (seq === visibilitySeq) warn(error);
    });
  }

  function preventClose(forceExit = false) {
    if (disposed) return true;
    if (state.closingWindow) {
      if (forceExit && activeCloseCtx && !activeCloseCtx.cancelled) {
        activeCloseCtx.forceExit = true;
      }
      return true;
    }
    const activelyDeploying = state.deploying || state.inheritedDeploying || state.reconciling || state.addingWifi || state.forgettingWifi;
    const hideToTray = !forceExit && state.closeAction === 'tray' && runtime.hideToTray;
    if (state.closeIntent === 'confirm' && !(hideToTray && cancelDestroy)) {
      cancelDestroy?.();
      if (forceExit) void restoreFromTray();
      return true;
    }
    if (hideToTray) {
      cancelDestroy?.();
      deferredBusyRetries = 0;
      if (state.connecting) requests.cancel('connect');
      // F-03: never cancel an in-flight addProfile/forgetProfile write on tray hide; let the ~20ms profile write commit into state.
      patch({connecting: null, closeIntent: 'idle', dialog: (state.dialogDirty || state.addingWifi || state.forgettingWifi) ? state.dialog : null,
        hint: state.hint?.windowError ? null : state.hint});
      if (activeHideSeq === 0 || activeHideSeq !== visibilitySeq) {
        const hideSeq = ++visibilitySeq;
        activeHideSeq = hideSeq;
        void hideToTray().then(() => {
          if (hideSeq !== visibilitySeq) return;
          if (polling) polling.hide();
          else patch({inTray: true});
        }, error => {
          if (hideSeq !== visibilitySeq) return;
          patch({hint: {tone: 'warning', windowError: true, message: errorOf(error).message}});
        }).finally(() => {
          if (activeHideSeq === hideSeq) activeHideSeq = 0;
        });
      }
    } else if (activelyDeploying && !forceExit) {
      cancelDestroy?.();
      deferredBusyRetries = 0;
      recheckNativeLifecycleNow();
      patch({closeIntent: 'deferred'});
    } else if (activelyDeploying || state.dirty || state.dialogDirty) {
      cancelDestroy?.();
      if (activelyDeploying) recheckNativeLifecycleNow();
      if (forceExit) void restoreFromTray();
      promptClose();
    } else if (state.closeAction === 'exit' || forceExit || saving || destroying) {
      void destroyWindow(false, forceExit);
    } else return false;
    return true;
  }

  type Deployment = Extract<WindowDialog, {kind: 'apply' | 'remove'}>;

  async function deploy(flow: Deployment) {
    if (state.deploying || state.inheritedDeploying || state.reconciling || state.refreshing || state.closingWindow || disposed || state.externalChange || state.readFailed) return;
    localDeployActive = true;
    const endLocalTrack = beginLocalDeployment();
    let rejectedAsBusy = false;
    let refreshedDeployEpoch: number | null = null;
    const interruptedScan = requests.running('scan')
      ? {guid: state.selectedAdapter, retry: true}
      : trayScan && trayScan.guid === state.selectedAdapter
        ? {guid: trayScan.guid, retry: trayScan.retry}
        : undefined;
    const generation = resetRequests(state.selectedAdapter, true);
    patch({deploying: true, busy: true, busyKind: flow.kind, refreshing: false, listGeneration: generation,
      probing: false, connecting: null, hint: null});
    try {
      let result: DeploymentResult;
      if (flow.kind === 'apply') {
        const validated = await runtime.validateApply(flow.request);
        if (disposed) return;
        result = await runtime.apply({...flow.request, settings: validated.settings});
        dispatch({type: 'applied', baseline: result.baseline, settings: validated.settings});
      } else {
        result = await runtime.remove(flow.request);
        dialogTrigger = null;
      }
      if (disposed) return;
      const txWarning = result.warnings.join('\n') || undefined;
      patch({busy: false, busyKind: null, service: null, serviceError: false,
        hint: txWarning ? {tone: 'warning', message: txWarning, transactionWarning: txWarning} : null});
      const epochBeforeRefresh = getNativeDeployEpoch();
      const refreshOutcome = await refresh({kind: flow.kind, baseline: flow.kind === 'apply' ? result.baseline : flow.request.baseline});
      if (refreshOutcome === 'ok' && getNativeDeployEpoch() === epochBeforeRefresh) {
        refreshedDeployEpoch = epochBeforeRefresh;
      }
      if (disposed) return;
      const warning = deploymentWarning(flow.kind, state.serviceError ? null : state.service, txWarning);
      if (warning) patch({hint: warning});
      else if (!state.externalChange && !state.readFailed && !state.adapterError) {
        patch({hint: {tone: 'positive', deployment: flow.kind, message: flow.kind === 'apply'
          ? '守护配置已保存，服务已启动。' : '服务已卸载，配置和日志已保留。'}});
      }
    } catch (e) {
      const error = errorOf(e);
      if (error.kind === 'busy') {
        rejectedAsBusy = true;
        patch({busy: false, busyKind: null, dialog: null, inheritedDeploying: true,
          hint: {tone: 'warning', message: error.message}});
      } else {
        const cancelled = error.win32Code === 1223;
        patch({busy: false, busyKind: null, dialog: cancelled ? null : {kind: 'failure', error},
          externalChange: state.externalChange || error.kind === 'conflict',
          readFailed: state.readFailed || error.kind === 'unreadable',
          hint: cancelled ? {tone: 'warning', localCancel: true, message: '已取消授权，草稿已保留。'} : null});
      }
    } finally {
      endLocalTrack(rejectedAsBusy);
      if (refreshedDeployEpoch !== null && !isNativeDeploying() && getNativeDeployEpoch() === refreshedDeployEpoch) {
        lastReconciledDeployEpoch = refreshedDeployEpoch;
      }
      patch({deploying: false});
      localDeployActive = false;
      reconcileInheritedDeployment();
      if (refreshedDeployEpoch === null && !state.reconciling && !state.inheritedDeploying) {
        recoverAdapterOrScan(interruptedScan);
      }
      await settleDeferredClose();
    }
  }

  function requestApply() {
    const draft = currentDraft(state);
    if (!draft || state.dialog || state.closingWindow || !canDeploy(state)) return;
    const request: ApplyRequest = structuredClone({settings: selectedSettings(draft), baseline: state.baseline});
    const steps = confirmationQueue(request, {
      profiles: draft.rows.map(r => r.profile), saved: state.saved, reservedMissing: draft.reservedMissing,
      clearedMissing: draft.clearedMissing, baselineProfiles: draft.baselineProfiles,
    }, new Set(draft.rows.filter(r => r.identityChanged).map(r => r.profile.name)));
    const flow: Deployment = {kind: 'apply', request, steps, total: steps.length};
    if (steps.length) patch({dialog: flow});
    else return deploy(flow);
  }

  function submitForgetWifi(dialog: Extract<WindowDialog, {kind: 'forgetWifi'}>) {
    if (!runtime.forgetWifiProfile || state.forgettingWifi || state.addingWifi || state.busy || state.deploying
      || state.inheritedDeploying || state.reconciling || state.closingWindow || state.readTimeout) {
      return;
    }
    const {adapterGuid, rowId, profileName, isCurrent, isSavedInService} = dialog;
    if (adapterGuid !== state.selectedAdapter) {
      patch({dialog: null});
      return;
    }
    if (state.connecting === rowId) {
      requests.cancel('connect');
    }
    if (isCurrent) {
      requests.cancel('link');
      requests.cancel('probe');
    }
    requests.cancel('scan');
    patch({
      forgettingWifi: true,
      ...(state.connecting === rowId ? {connecting: null} : {}),
      dialog: {...dialog, error: undefined},
      ...(isCurrent ? {probing: false, probe: null, probeError: null} : {}),
    });
    return requests.run('forgetProfile', timedRead(ticket => runtime.forgetWifiProfile!({
      ticket,
      profileName,
    }), 9000), result => {
      if (result.adapterGuid !== state.selectedAdapter) return;
      requests.cancel('scan');
      dispatch({type: 'profileForgotten', profileName: result.profileName});
      if (result.link) {
        dispatch({type: 'link', link: result.link, observation: ++observation});
      } else if (isCurrent) {
        void poll('link');
      }
      const serviceNote = isSavedInService
        ? (currentDraft(state)?.rows.some(r => r.checked)
            ? '（该网络原在守护服务中，请点击右下角「保存并重启守护服务」同步后台配置）'
            : '（该网络原在守护服务中，请勾选其他网络保存或停用守护服务）')
        : '';
      patch({
        forgettingWifi: false,
        dialog: null,
        hint: {
          tone: isSavedInService ? 'warning' : 'positive',
          transient: true,
          message: result.detail.replace(/。$/, '') + serviceNote + '。',
        },
      });
      if (!state.inTray && state.link?.radio !== 'off') {
        void scan(false);
      }
    }, error => {
      const err = errorOf(error);
      const current = state.dialog;
      if (current?.kind === 'forgetWifi' && current.adapterGuid === adapterGuid && current.profileName === profileName) {
        patch({forgettingWifi: false, dialog: {...current, error: err.message}});
      } else {
        patch({forgettingWifi: false, hint: {tone: 'warning', message: err.message}});
      }
    });
  }

  function confirm(expected = state.dialog) {
    const dialog = state.dialog;
    if (state.busy || state.forgettingWifi || state.addingWifi || state.refreshing || state.reconciling || state.deploying || state.inheritedDeploying || state.closingWindow || !dialog || expected !== dialog) return;
    if (dialog.kind === 'connect') {
      patch({dialog: null});
      return connect(dialog.rowId, dialog);
    }
    if (dialog.kind === 'forgetWifi') return submitForgetWifi(dialog);
    if (dialog.kind === 'reload') return refresh('reload').then(() => {});
    if (dialog.kind === 'remove') return canRemove(state) ? deploy(dialog) : patch({dialog: null});
    if (dialog.kind !== 'apply') return;
    const [step, ...steps] = dialog.steps;
    const request = structuredClone(dialog.request);
    if (step.kind === 'openRisk') {
      for (const candidate of request.settings.profiles) {
        if (step.names.includes(candidate.name)) candidate.allowOpen = true;
      }
    }
    const next = {...dialog, request, steps};
    if (steps.length) patch({dialog: next});
    else return deploy(next);
  }

  function reconcileInheritedDeployment() {
    if (disposed || localDeployActive || state.deploying || state.busy || state.closingWindow) return;
    if (isNativeDeploying()) {
      stopReconcileRetry();
      if (!state.inheritedDeploying) patch({inheritedDeploying: true});
      return;
    }
    const currentEpoch = getNativeDeployEpoch();
    if (currentEpoch !== lastSeenRetryEpoch) {
      lastSeenRetryEpoch = currentEpoch;
      reconcileRetryCount = 0;
    }
    const epochChanged = currentEpoch !== lastReconciledDeployEpoch;
    if ((!state.inheritedDeploying && !epochChanged) || reconcileLoop) {
      if (!reconcileLoop && state.closeIntent === 'deferred') {
        void settleDeferredClose();
      }
      return;
    }
    stopReconcileRetry();
    let task: Promise<void> | undefined;
    task = (async () => {
      try {
        if (!state.reconciling) patch({reconciling: true});
        while (!disposed && !localDeployActive && !state.deploying && !state.busy && !state.closingWindow) {
          if (isNativeDeploying()) {
            patch({inheritedDeploying: true, reconciling: false});
            return;
          }
          const targetEpoch = getNativeDeployEpoch();
          const outcome = await refresh('manual', false, true);
          if (outcome === 'skipped' || disposed || localDeployActive || state.deploying || state.busy || state.closingWindow) {
            if (state.reconciling) patch({reconciling: false});
            return;
          }
          await poll('status');
          if (disposed || localDeployActive || state.deploying || state.busy || state.closingWindow) {
            if (state.reconciling) patch({reconciling: false});
            return;
          }
          if (isNativeDeploying()) {
            patch({inheritedDeploying: true, reconciling: false});
            return;
          }
          if (getNativeDeployEpoch() !== targetEpoch) {
            continue;
          }
          if (outcome === 'failed') {
            patch({
              ...(state.inheritedDeploying ? {inheritedDeploying: false} : {}),
              reconciling: false,
            });
            recoverAdapterOrScan();
            scheduleReconcileRetry();
            break;
          }
          lastReconciledDeployEpoch = targetEpoch;
          reconcileRetryCount = 0;
          stopReconcileRetry();
          if (state.inheritedDeploying) {
            patch({inheritedDeploying: false});
          }
          if (!state.inTray) {
            await poll('link');
            if (disposed || localDeployActive || state.deploying || state.busy || state.closingWindow) {
              if (state.reconciling) patch({reconciling: false});
              return;
            }
            if (isNativeDeploying()) {
              patch({inheritedDeploying: true, reconciling: false});
              return;
            }
            if (getNativeDeployEpoch() !== targetEpoch) {
              continue;
            }
          }
          const postState = {...state, reconciling: false};
          const dropDialog = (state.dialog?.kind === 'remove' && !canRemove(postState))
            || (state.dialog?.kind === 'apply' && !canDeploy(postState))
            || (state.dialog?.kind === 'connect' && !isConnectDialogValidAfterRefresh(postState));
          patch({
            reconciling: false,
            ...(dropDialog ? {dialog: null} : {}),
          });
          recoverPendingScan();
          break;
        }
      } finally {
        if (!disposed && state.reconciling && reconcileLoop === task) {
          patch({reconciling: false});
        }
        if (reconcileLoop === task) reconcileLoop = undefined;
        if (settlingTask === task) settlingTask = undefined;
      }
      await settleDeferredClose();
    })();
    reconcileLoop = task;
    settlingTask = task;
  }

  return {
    get dialogTrigger() {return dialogTrigger;},
    get closeTrigger() {return closeTrigger;},
    get protectClose() {
      return !disposed && (state.deploying || state.inheritedDeploying || state.reconciling || state.addingWifi || state.forgettingWifi || state.dirty || state.dialogDirty);
    },
    get supportsTray() {return !!runtime.hideToTray;},
    get canForgetProfiles() {return Boolean(runtime.forgetWifiProfile);},
    setCloseAction(action: CloseAction) {
      if (!state.closingWindow && action !== state.closeAction) patch({closeAction: action});
    },
    setDialogDirty(dialogDirty: boolean) {
      if (state.dialog?.kind !== 'advanced' && state.dialog?.kind !== 'addWifi') {
        pendingDialogDirty = undefined;
        return;
      }
      if (state.closingWindow) {
        pendingDialogDirty = dialogDirty;
        return;
      }
      pendingDialogDirty = undefined;
      if (state.dialogDirty !== dialogDirty) patch({dialogDirty});
    },
    preventClose,
    cancelClose() {
      if (state.closingWindow) return;
      cancelDestroy?.();
      patch({closeIntent: 'idle'});
    },
    start() {
      if (polling || disposed) return;
      if (!stopLifecycleReader && runtime.readLifecycleState) {
        stopLifecycleReader = registerLifecycleReader(() => runtime.readLifecycleState!());
      }
      if (!stopNativeDeploy && (typeof (globalThis as unknown as {window?: unknown}).window !== 'undefined' || runtime.readLifecycleState)) {
        stopNativeDeploy = onNativeDeploymentChange(reconcileInheritedDeployment);
      }
      polling = startPolling(poll, clock, inTray => {
        if (!inTray) {
          ++visibilitySeq;
          activeHideSeq = 0;
        }
        if (state.inTray === inTray) return;
        patch({inTray});
        if (inTray) {
          stopRescan?.();
          stopRescan = undefined;
        } else {
          recoverPendingScan();
        }
      });
      reconcileInheritedDeployment();
      if (settlingTask) return settlingTask;
      return refresh('manual', true).then(() => {});
    },
    dispose, destroyWindow,
    selectAdapter(guid: string) {
      if (!state.deploying && !state.inheritedDeploying && !state.reconciling && !state.closingWindow && !state.refreshing
        && state.adapters.some(a => a.adapterGuid === guid)) {
        return select(guid)?.profiles;
      }
    },
    refresh: () => {
      if (state.inheritedDeploying) recheckNativeLifecycleNow();
      return refresh().then(() => {});
    },
    connectProfile(rowId: string) {if (!state.dialog && !state.closingWindow) return connect(rowId);},
    probe, editAdvanced, commitAdvanced, requestApply, confirm, diagnostics,
    requestRemove() {
      if (!state.dialog && !state.closingWindow && canRemove(state)) {
        patch({dialog: {kind: 'remove', request: {baseline: structuredClone(state.baseline)}}});
      }
    },
    closeDialog: () => {if (!state.busy && !state.addingWifi && !state.forgettingWifi && !state.closingWindow) patch({dialog: null});},
    dismissHint() {
      if (state.hint) patch({hint: null});
    },
    openAddWifi(network: NearbyNetwork, overwriteProfileName?: string) {
      if (!ready(state) || state.dialog || state.closingWindow || state.addingWifi || state.forgettingWifi || !state.selectedAdapter || !runtime.addWifiProfile) return;
      patch({dialog: {kind: 'addWifi', adapterGuid: state.selectedAdapter, network, ...(overwriteProfileName ? {overwriteProfileName} : {})}});
    },
    requestForgetWifi(rowId: string) {
      const draft = currentDraft(state);
      const row = draft?.rows.find(r => r.rowId === rowId);
      if (!draft || !row || !ready(state) || state.dialog || state.closingWindow || state.addingWifi || state.forgettingWifi
        || !state.selectedAdapter || !runtime.forgetWifiProfile || row.profile.availability === 'missing') {
        return;
      }
      const adapterGuid = state.selectedAdapter;
      const isCurrent = linkMatchesProfile(state.link, row.profile);
      const isSavedInService = Boolean(
        state.service?.installed
        && state.saved?.adapter === adapterGuid
        && state.saved.profiles.some(c => c.name === row.profile.name),
      );
      patch({
        dialog: {
          kind: 'forgetWifi',
          adapterGuid,
          rowId,
          profileName: row.profile.name,
          ssid: row.profile.ssid || row.profile.name,
          isCurrent,
          isChecked: row.checked,
          isSavedInService,
        },
      });
    },
    submitAddWifi(options: {passphrase: string; allowOpen: boolean; connectNow: boolean; whitelist: boolean}) {
      const dialog = state.dialog;
      if (dialog?.kind !== 'addWifi' || !runtime.addWifiProfile || state.addingWifi || state.busy || state.deploying
        || state.inheritedDeploying || state.reconciling || state.closingWindow || state.readTimeout) return;
      const {adapterGuid, network, overwriteProfileName} = dialog;
      if (adapterGuid !== state.selectedAdapter) {
        patch({dialog: null});
        return;
      }
      if (options.connectNow) {
        requests.cancel('link');
        requests.cancel('probe');
      }
      patch({
        addingWifi: true,
        dialog: {...dialog, error: undefined},
        ...(options.connectNow ? {probing: false, probe: null, probeError: null, hint: null} : {}),
      });
      return requests.run('addProfile', timedRead(ticket => runtime.addWifiProfile!({
        ticket,
        ssidHex: network.ssidHex,
        auth: network.auth,
        cipher: network.cipher,
        passphrase: options.passphrase,
        allowOpen: options.allowOpen,
        autoConnect: options.connectNow && network.security !== 'open',
        ...(overwriteProfileName ? {overwriteProfileName} : {}),
      }), 9000), result => {
        if (result.adapterGuid !== state.selectedAdapter) return;
        // F-08: cancel any pre-save in-flight scan so its stale payload cannot overwrite the promoted signal.
        requests.cancel('scan');
        dispatch({
          type: 'profileAdded',
          profile: result.profile,
          quality: network.quality,
          whitelist: options.whitelist,
        });
        const newRowId = profileKey(adapterGuid, result.profile.name);
        const addedRow = currentDraft(state)?.rows.find(r => r.rowId === newRowId);
        const whitelistSkipped = options.whitelist && !addedRow?.checked;
        const skipReason = whitelistSkipped
          ? (result.userOnly ? '（当前用户配置无法用于开机前守护）' : '（守护名额已满 128 项，未自动勾选守护）')
          : '';
        patch({
          addingWifi: false,
          dialog: null,
          dialogDirty: false,
          hint: {
            tone: whitelistSkipped ? 'warning' : 'positive',
            transient: true,
            message: result.detail.replace(/。$/, '') + skipReason + '。',
          },
        });
        if (options.connectNow && !state.inTray && state.link?.radio !== 'off') {
          void connect(newRowId, result.profile.open ? {
            kind: 'connect',
            rowId: newRowId,
            adapterGuid,
            name: result.profile.name,
            ssid: result.profile.ssid,
            ssidHex: result.profile.ssidHex,
            authTag: result.profile.authTag,
          } : undefined);
        }
      }, error => {
        const err = errorOf(error);
        const current = state.dialog;
        if (current?.kind === 'addWifi' && current.adapterGuid === adapterGuid && current.network.ssidHex === network.ssidHex) {
          patch({addingWifi: false, dialog: {...current, error: err.message}});
        } else {
          patch({addingWifi: false, hint: {tone: 'warning', message: err.message}});
        }
      });
    },
    sortOrderBySignal: () => {
      if (!ready(state)) return;
      dispatch({type: 'sortOrderBySignal'});
    },
    focus: (rowId: string) => dispatch({type: 'focus', rowId}),
    toggle: (rowId: string) => dispatch({type: 'toggle', rowId}),
    clearMissing: () => dispatch({type: 'clearMissing'}),
    restoreMissing: () => dispatch({type: 'restoreMissing'}),
    move: (rowId: string, index: number) => dispatch({type: 'move', rowId, index}),
    bySignal(checked: boolean) {
      if (!ready(state) || currentDraft(state)?.settings.bySignal === checked) return;
      requests.cancel('probe');
      dispatch({type: 'bySignal', checked});
    },
    saveTheme(preferences: UiPreferences) {
      if (disposed || state.closingWindow) return;
      queuedTheme = preferences;
      if (!saving || closingFlush) saveQueuedTheme();
    },
  };
}

export type Controller = ReturnType<typeof createController>;
