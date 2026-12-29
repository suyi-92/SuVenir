import type {
  AppError, ApplyRequest, ConfigSnapshot, DeploymentResult, DiagnosticsRequest, Settings, SuWifiRuntime, UiPreferences,
} from '../runtime/contracts.ts';
import {systemClock, startPolling, type Clock} from '../runtime/scheduler.ts';
import {confirmationQueue} from '../domain/deployment.ts';
import {cloneSettings, validateTiming} from '../domain/settings.ts';
import {validateProbe} from '../domain/probePolicy.ts';
import {initialState, reducer} from './reducer.ts';
import {RequestCoordinator} from './requestCoordinator.ts';
import {canDeploy, canRemove, currentDraft, ready, selectedSettings} from './selectors.ts';
import type {WindowDialog, WindowState} from './model.ts';

function errorOf(error: unknown): AppError {
  if (typeof error === 'object' && error && 'message' in error) {
    return {kind: 'runtime', ...error, message: String(error.message)};
  }
  return {kind: 'runtime', message: String(error)};
}

export function createController(runtime: SuWifiRuntime, render: (state: WindowState) => void, clock: Clock = systemClock) {
  const requests = new RequestCoordinator(runtime);
  let state = initialState();
  let observation = 0;
  let disposed = false;
  let stopPolling: (() => void) | undefined;
  let saving = Promise.resolve();

  function dispatch(action: Parameters<typeof reducer>[1]) {
    if (disposed) return;
    state = reducer(state, action);
    render(state);
  }
  const patch = (patch: Partial<WindowState>) => dispatch({type: 'patch', patch});
  const warn = (error: unknown) => patch({hint: {tone: 'warning', message: errorOf(error).message}});

  async function poll(job: 'status' | 'link') {
    if (state.refreshing || state.busy || requests.running(job)) return;
    if (job === 'status') {
      return requests.run(job, t => runtime.readStatus(t),
        service => patch({service, serviceError: false}), () => patch({service: null, serviceError: true}));
    }
    if (!ready(state)) return;
    const seq = ++observation;
    return requests.run(job, t => runtime.readLink(t),
      link => dispatch({type: 'link', link, observation: seq}),
      error => dispatch({type: 'linkFailed', message: errorOf(error).message}));
  }

  function scan() {
    const seq = ++observation;
    return requests.run('scan', t => runtime.scanSignals(t, true),
      scan => dispatch({type: 'scan', scan, observation: seq}), warn);
  }

  function select(guid: string | null) {
    if (disposed || state.busy) return;
    dispatch({type: 'select', guid, generation: requests.reset(guid)});
    void poll('status');
    if (!guid || state.adapterError || state.adapters.find(a => a.adapterGuid === guid)?.offline) return;
    return requests.run('profiles', t => runtime.listProfiles(t), profiles => {
      dispatch({type: 'profiles', profiles});
      void scan();
      void poll('link');
    }, error => patch({adapterError: errorOf(error).message}));
  }

  function refresh(force = false) {
    if (disposed || state.busy || state.refreshing) return;
    if (state.externalChange && !force) {
      patch({dialog: {kind: 'reload'}});
      return;
    }
    const generation = requests.reset(state.selectedAdapter);
    patch({refreshing: true, listGeneration: generation, probing: false, dialog: null, hint: null});
    let enumerated = false;
    return requests.run('adapters', async ticket => {
      const [config, adapters] = await Promise.all([
        runtime.readConfig().catch((error): ConfigSnapshot => ({
          baseline: {kind: 'unreadable', reason: errorOf(error).message}, settings: null,
        })),
        runtime.listAdapters(ticket).then(items => ({items, error: undefined}),
          error => ({items: [], error: errorOf(error).message})),
      ]);
      return {config, adapters};
    }, ({config, adapters}) => {
      if (force && config.baseline.kind === 'unreadable') {
        patch({readFailed: true, refreshing: false});
        return;
      }
      dispatch({type: 'refresh', config, adapters: adapters.items, force, error: adapters.error});
      enumerated = true;
    }, e => patch({adapterError: errorOf(e).message, refreshing: false, readFailed: true}),
    () => {if (enumerated) void select(state.selectedAdapter);});
  }

  function probe() {
    const draft = currentDraft(state);
    if (!ready(state) || !draft || state.probing) return;
    const {preset, family, targets} = cloneSettings(draft.settings);
    const started = clock.now();
    patch({probing: true, probeError: null});
    return requests.run('probe', t => runtime.probe(t, {preset, family, targets}),
      (health, ticket) => {
        const time = new Date().toTimeString().slice(0, 8);
        patch({probe: {health, time, elapsedMs: Math.round(clock.now() - started)}});
        if (requests.accepts(ticket) && currentDraft(state)?.settings.bySignal) void scan();
      },
      error => patch({probeError: errorOf(error).message, probe: null}),
      () => patch({probing: false}));
  }

  function editAdvanced() {
    const draft = currentDraft(state);
    if (ready(state) && draft) patch({dialog: {kind: 'advanced', settings: cloneSettings(draft.settings)}});
  }

  function commitAdvanced(settings: Settings): AppError | null {
    if (state.dialog?.kind !== 'advanced' || state.dialog.settings.adapter !== settings.adapter) {
      return {kind: 'invalidAdapter', message: '参数与当前编辑的网卡不匹配。'};
    }
    const invalid = validateTiming(settings) ?? validateProbe(settings, state.saved?.targets);
    if (invalid) return invalid;
    if (settings.adapter === state.selectedAdapter) requests.cancel('probe');
    dispatch({type: 'advanced', settings});
    return null;
  }

  async function diagnostics(request: DiagnosticsRequest = {source: 'events'}) {
    if (state.busy) return;
    const dialog: WindowDialog = {kind: 'diagnostics', request};
    patch({dialog});
    try {
      if (request.source === 'status') void poll('status');
      const result = await runtime.readDiagnostics(request);
      if (state.dialog === dialog) patch({dialog: {...dialog, result}});
    } catch (error) {
      if (state.dialog === dialog) patch({dialog: {...dialog, error: errorOf(error)}});
    }
  }

  type Deployment = Extract<WindowDialog, {kind: 'apply' | 'remove'}>;

  async function deploy(flow: Deployment) {
    if (state.busy || disposed || state.externalChange || state.readFailed) return;
    const generation = requests.reset(state.selectedAdapter);
    patch({busy: true, listGeneration: generation, probing: false, hint: null});
    try {
      let result: DeploymentResult;
      if (flow.kind === 'apply') {
        const validated = await runtime.validateApply(flow.request);
        if (disposed) return;
        result = await runtime.apply({...flow.request, settings: validated.settings});
      } else {
        result = await runtime.remove(flow.request);
      }
      if (disposed) return;
      patch({busy: false});
      await refresh(true);
      if (result.warnings.length) {
        warn(result.warnings.join('\n'));
        return;
      }
      patch({hint: {tone: 'positive', message: flow.kind === 'apply'
        ? '守护配置已保存，服务已启动。' : '服务已卸载，配置和日志已保留。'}});
    } catch (e) {
      const error = errorOf(e);
      patch({busy: false, dialog: null, externalChange: state.externalChange || error.kind === 'conflict',
        readFailed: state.readFailed || error.kind === 'unreadable'});
      if (error.win32Code === 1223) warn('已取消授权，草稿已保留。');
      else patch({dialog: {kind: 'failure', error}});
    }
  }

  function requestApply() {
    const draft = currentDraft(state);
    if (!draft || state.dialog || !canDeploy(state)) return;
    const request: ApplyRequest = structuredClone({settings: selectedSettings(draft), baseline: state.baseline});
    const steps = confirmationQueue(request, {
      profiles: draft.rows.map(r => r.profile), saved: state.saved, reservedMissing: draft.reservedMissing,
    }, new Set(draft.rows.filter(r => r.identityChanged).map(r => r.profile.name)));
    const flow: Deployment = {kind: 'apply', request, steps};
    if (steps.length) patch({dialog: flow});
    else return deploy(flow);
  }

  function confirm(expected = state.dialog) {
    const dialog = state.dialog;
    if (state.busy || !dialog || expected !== dialog) return;
    if (dialog.kind === 'reload') return refresh(true);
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

  return {
    start() {
      if (stopPolling || disposed) return;
      stopPolling = startPolling(poll, clock);
      return refresh();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      stopPolling?.();
      requests.dispose();
      runtime.dispose();
    },
    selectAdapter(guid: string) {
      if (!state.refreshing && state.adapters.some(a => a.adapterGuid === guid)) return select(guid);
    },
    refresh: () => refresh(),
    probe, editAdvanced, commitAdvanced, requestApply, confirm, diagnostics,
    requestRemove() {
      if (!state.dialog && canRemove(state)) patch({dialog: {kind: 'remove', request: {baseline: structuredClone(state.baseline)}}});
    },
    closeDialog: () => {if (!state.busy) patch({dialog: null});},
    focus: (rowId: string) => dispatch({type: 'focus', rowId}),
    toggle: (rowId: string) => dispatch({type: 'toggle', rowId}),
    clearMissing: () => dispatch({type: 'clearMissing'}),
    move: (rowId: string, index: number) => dispatch({type: 'move', rowId, index}),
    bySignal(checked: boolean) {
      if (!ready(state) || currentDraft(state)?.settings.bySignal === checked) return;
      requests.cancel('probe');
      dispatch({type: 'bySignal', checked});
    },
    saveTheme(preferences: UiPreferences) {
      saving = saving.then(() => disposed ? undefined : runtime.saveUiPreferences(preferences))
        .catch(() => warn('主题偏好写入失败，本次窗口仍使用所选主题。'));
    },
  };
}

export type Controller = ReturnType<typeof createController>;
