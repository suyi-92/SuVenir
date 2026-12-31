import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createTauriRuntime} from '../src/runtime/tauri.ts';
import {compositeCaptionColors, parseCssColor, rgbContrastRatio, scaleCssAlpha} from '../src/runtime/preferences.ts';
import {defaultSettings} from '../src/domain/settings.ts';
import type {ApplyRequest, Ticket} from '../src/runtime/contracts.ts';

test('全部桌面 IPC 方法使用固定命令和 req 包装', async t => {
  const calls: unknown[] = [];
  const invoke = async (cmd: string, args: unknown) => { calls.push([cmd, args]); };
  Object.assign(globalThis, {window: {__TAURI_INTERNALS__: {invoke}}});
  t.after(() => { Reflect.deleteProperty(globalThis, 'window'); });
  const rt = createTauriRuntime();
  const guid = '00000000-0000-0000-0000-000000000001';
  const ticket = (job: Ticket['job']): Ticket => ({job, adapterGuid: guid, generation: 2, seq: 1});
  const apply: ApplyRequest = {baseline: {kind: 'missing'}, settings: defaultSettings(guid)};
  const remove = {baseline: apply.baseline};
  const policy = {family: 'Any', preset: 'China', targets: []} as const;
  const theme = {preset: 'silk', mode: 'system', closeAction: 'exit'} as const;
  const tray = {serviceSummary: '已注册', linkSummary: 'Lab', closeAction: 'tray'} as const;
  const frame = {theme: null, background: 0xeaeef6, foreground: 0x141625};
  const diagnostics = {source: 'previousEvents'} as const;
  const connect = {ticket: ticket('connect'), profileName: 'Lab', ssidHex: '4C6162', authTag: 'OPEN/NONE', allowOpen: true};
  const addWifi = {ticket: ticket('addProfile'), ssidHex: '4C616232', auth: 'WPA2PSK', cipher: 'AES', passphrase: 'password123', allowOpen: false, autoConnect: true};
  const forgetWifi = {ticket: ticket('forgetProfile'), profileName: 'Lab2'};
  await rt.readConfig();
  await rt.readConfig(ticket('config'));
  await rt.listAdapters(ticket('adapters'));
  await rt.listProfiles(ticket('profiles'));
  await rt.readLink(ticket('link'));
  await rt.connectProfile(connect);
  await rt.addWifiProfile!(addWifi);
  await rt.forgetWifiProfile!(forgetWifi);
  await rt.scanSignals(ticket('scan'), true);
  await rt.probe(ticket('probe'), {...policy, targets: []});
  await rt.readStatus(ticket('status'));
  await rt.readDiagnostics(diagnostics);
  await rt.validateApply(apply);
  await rt.apply(apply);
  await rt.remove(remove);
  await rt.readUiPreferences();
  await rt.saveUiPreferences(theme);
  await rt.saveUiPreferences(theme, 2);
  await rt.syncWindowFrame(frame);
  await rt.syncTrayState!(tray);
  await rt.hideToTray!();
  await rt.destroyWindow!();
  await rt.readLifecycleState!();
  await rt.cancel(ticket('scan'));
  assert.equal(rt.windowControls, undefined);
  assert.deepEqual(calls, [
    ['read_config', {}], ['read_config', {req: ticket('config')}], ['list_adapters', {req: ticket('adapters')}],
    ['list_profiles', {req: ticket('profiles')}], ['read_link', {req: ticket('link')}],
    ['connect_profile', {req: connect}], ['add_wifi_profile', {req: addWifi}], ['forget_wifi_profile', {req: forgetWifi}],
    ['scan_signals', {req: {ticket: ticket('scan'), fresh: true}}],
    ['probe_target', {req: {ticket: ticket('probe'), policy}}],
    ['read_status', {req: ticket('status')}], ['read_diagnostics', {req: diagnostics}],
    ['validate_apply', {req: apply}], ['apply_settings', {req: apply}], ['remove_service', {req: remove}],
    ['read_ui_preferences', {}], ['save_ui_preferences', {req: theme}],
    ['save_ui_preferences', {req: {...theme, revision: 2}}],
    ['sync_window_frame', {req: frame}], ['sync_tray_state', {req: tray}], ['hide_to_tray', {}],
    ['close_window', {}], ['read_lifecycle_state', {}], ['cancel_job', {req: ticket('scan')}],
  ]);
});

test('原生错误保留事务与退出码，非结构化错误转成 AppError', async t => {
  const cancelled = {kind: 'cancelled', message: '已取消', win32Code: 1223, transactionId: 'fixture'};
  Object.assign(globalThis, {window: {__TAURI_INTERNALS__: {
    invoke: async (cmd: string) => { throw cmd === 'remove_service' ? cancelled : 'invalid req'; },
  }}});
  t.after(() => { Reflect.deleteProperty(globalThis, 'window'); });
  const rt = createTauriRuntime();
  await assert.rejects(rt.remove({baseline: {kind: 'missing'}}), cancelled);
  await assert.rejects(rt.readConfig(), {kind: 'ipc', message: 'invalid req'});
});

test('检测到主窗口元数据时暴露自绘标题栏窗口控制并同步最大化状态', async t => {
  const calls: Array<[string, unknown]> = [];
  let maximized = false;
  let resizeHandler: ((event: unknown) => void) | undefined;
  Object.assign(globalThis, {
    window: {
      __TAURI_EVENT_PLUGIN_INTERNALS__: {
        unregisterListener() {},
      },
      __TAURI_INTERNALS__: {
        metadata: {currentWindow: {label: 'main'}},
        transformCallback(fn: (event: unknown) => void) {
          resizeHandler = fn;
          return 7;
        },
        unregisterCallback() {},
        async invoke(cmd: string, args: unknown) {
          calls.push([cmd, args]);
          if (cmd === 'plugin:event|listen') return 77;
          if (cmd === 'plugin:window|is_maximized') return maximized;
          if (cmd === 'plugin:window|toggle_maximize') {
            maximized = !maximized;
            return;
          }
        },
      },
    },
  });
  t.after(() => { Reflect.deleteProperty(globalThis, 'window'); });
  const rt = createTauriRuntime();
  assert.ok(rt.windowControls);
  const states: boolean[] = [];
  const stop = await rt.windowControls.onMaximizedChanged(value => states.push(value));
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(states, [false]);
  await rt.windowControls.minimize();
  await rt.windowControls.startDragging();
  assert.equal(await rt.windowControls.toggleMaximize(), true);
  resizeHandler?.({event: 'tauri://resize', id: 7, payload: {width: 1920, height: 1080}});
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(states.at(-1), true);
  stop();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.ok(calls.some(([cmd]) => cmd === 'plugin:window|minimize'));
  assert.ok(calls.some(([cmd]) => cmd === 'plugin:window|start_dragging'));
  assert.ok(calls.some(([cmd]) => cmd === 'plugin:window|toggle_maximize'));
  assert.ok(calls.some(([cmd]) => cmd === 'plugin:event|unlisten'));
});

test('最大化状态查询乱序完成与卸载后迟到结果均不会覆盖最新窗口状态', async t => {
  let resizeHandler: ((event: unknown) => void) | undefined;
  const pendingQueries: Array<(value: boolean) => void> = [];
  Object.assign(globalThis, {
    window: {
      __TAURI_EVENT_PLUGIN_INTERNALS__: {
        unregisterListener() {},
      },
      __TAURI_INTERNALS__: {
        metadata: {currentWindow: {label: 'main'}},
        transformCallback(fn: (event: unknown) => void) {
          resizeHandler = fn;
          return 11;
        },
        unregisterCallback() {},
        async invoke(cmd: string) {
          if (cmd === 'plugin:event|listen') return 111;
          if (cmd === 'plugin:window|is_maximized') {
            return new Promise<boolean>(resolve => pendingQueries.push(resolve));
          }
        },
      },
    },
  });
  t.after(() => { Reflect.deleteProperty(globalThis, 'window'); });
  const rt = createTauriRuntime();
  const states: boolean[] = [];
  const stop = await rt.windowControls!.onMaximizedChanged(value => states.push(value));
  // Initial t=0 query (#0) + post-registration calibration query (#1).
  assert.equal(pendingQueries.length, 2);
  resizeHandler?.({event: 'tauri://resize', id: 11, payload: {width: 1920, height: 1080}});
  assert.equal(pendingQueries.length, 3);
  // Newer resize query (#2) resolves true first; older queries (#0, #1) resolve false afterwards and must be discarded.
  pendingQueries[2](true);
  await new Promise(resolve => setTimeout(resolve, 0));
  pendingQueries[1](false);
  pendingQueries[0](false);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(states, [true]);

  // Late completion after unlisten must not notify listener.
  resizeHandler?.({event: 'tauri://resize', id: 11, payload: {width: 1280, height: 820}});
  assert.equal(pendingQueries.length, 4);
  stop();
  pendingQueries[3](false);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(states, [true]);
});

test('resize 监听注册失败后仍保留最大化按钮主动刷新并完整释放回调表', async t => {
  let maximized = false;
  let nextCbId = 1;
  const callbacks = new Map<number, unknown>();
  Object.assign(globalThis, {
    window: {
      __TAURI_EVENT_PLUGIN_INTERNALS__: {
        unregisterListener() {},
      },
      __TAURI_INTERNALS__: {
        metadata: {currentWindow: {label: 'main'}},
        transformCallback(fn: unknown) {
          const id = nextCbId++;
          callbacks.set(id, fn);
          return id;
        },
        unregisterCallback(id: number) {
          callbacks.delete(id);
        },
        async invoke(cmd: string) {
          if (cmd === 'plugin:event|listen') throw new Error('resize listen denied');
          if (cmd === 'plugin:window|is_maximized') return maximized;
          if (cmd === 'plugin:window|toggle_maximize') {
            maximized = !maximized;
            return;
          }
        },
      },
    },
  });
  t.after(() => { Reflect.deleteProperty(globalThis, 'window'); });
  const rt = createTauriRuntime();
  const states: boolean[] = [];
  const stop = await rt.windowControls!.onMaximizedChanged(value => states.push(value));
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(callbacks.size, 0);
  assert.deepEqual(states, [false]);
  assert.equal(await rt.windowControls!.toggleMaximize(), true);
  assert.equal(await rt.windowControls!.toggleMaximize(), false);
  assert.deepEqual(states, [false, true, false]);
  stop();
});

test('关闭监听部分失败或单通道挂起时互不阻塞、零回调泄漏且不覆盖后续接管的回退钩子', async t => {
  for (const failIndex of [0, 1, 2]) {
    let listenCall = 0;
    let nextCbId = 1;
    const callbacks = new Map<number, unknown>();
    const unlistened: number[] = [];
    let destroyed = 0;
    const win: Record<string, unknown> = {
      __TAURI_EVENT_PLUGIN_INTERNALS__: {
        unregisterListener() {},
      },
      __TAURI_INTERNALS__: {
        metadata: {currentWindow: {label: 'main'}},
        transformCallback(fn: unknown) {
          const id = nextCbId++;
          callbacks.set(id, fn);
          return id;
        },
        unregisterCallback(id: number) {
          callbacks.delete(id);
        },
        async invoke(cmd: string, args?: {eventId?: number}) {
          if (cmd === 'plugin:event|listen') {
            const index = listenCall++;
            if (index === failIndex) throw new Error('listen failed ' + index);
            return 200 + index;
          }
          if (cmd === 'plugin:event|unlisten') {
            unlistened.push(args?.eventId ?? -1);
            return;
          }
          if (cmd === 'close_window') {
            destroyed += 1;
            return;
          }
        },
      },
    };
    Object.assign(globalThis, {window: win});
    t.after(() => { Reflect.deleteProperty(globalThis, 'window'); });

    const rt = createTauriRuntime();
    const events: string[] = [];
    const cleanup = await rt.onCloseRequested!(
      forceExit => {
        events.push(forceExit ? 'exit' : 'close');
        return Boolean(forceExit);
      },
      action => events.push('action:' + action),
    );
    await new Promise(resolve => setTimeout(resolve, 0));

    // Only the 2 succeeded listeners remain in callbacks Map; the rejected one was immediately unregistered (F-02C).
    assert.equal(callbacks.size, 2, `active callbacks failIndex=${failIndex}`);

    if (failIndex === 0) {
      assert.equal(typeof win.__SUWIFI_FALLBACK_CLOSE__, 'function');
      assert.equal(win.__SUWIFI_FALLBACK_CLOSE_ACTION__, undefined);
      assert.equal(win.__SUWIFI_FALLBACK_EXIT__, undefined);
      (win.__SUWIFI_FALLBACK_CLOSE__ as () => void)();
      await new Promise(resolve => setTimeout(resolve, 0));
      assert.deepEqual(events, ['close']);
      assert.equal(destroyed, 1);
    } else if (failIndex === 1) {
      assert.equal(win.__SUWIFI_FALLBACK_CLOSE__, undefined);
      assert.equal(typeof win.__SUWIFI_FALLBACK_CLOSE_ACTION__, 'function');
      assert.equal(win.__SUWIFI_FALLBACK_EXIT__, undefined);
      (win.__SUWIFI_FALLBACK_CLOSE_ACTION__ as (a: string) => void)('tray');
      assert.deepEqual(events, ['action:tray']);
    } else {
      assert.equal(win.__SUWIFI_FALLBACK_CLOSE__, undefined);
      assert.equal(win.__SUWIFI_FALLBACK_CLOSE_ACTION__, undefined);
      assert.equal(typeof win.__SUWIFI_FALLBACK_EXIT__, 'function');
      (win.__SUWIFI_FALLBACK_EXIT__ as () => void)();
      assert.deepEqual(events, ['exit']);
    }

    cleanup();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(unlistened.length, 2, `failIndex=${failIndex}`);
    assert.equal(callbacks.size, 0, `cleaned callbacks failIndex=${failIndex}`);
    assert.equal(win.__SUWIFI_FALLBACK_CLOSE__, undefined);
    assert.equal(win.__SUWIFI_FALLBACK_CLOSE_ACTION__, undefined);
    assert.equal(win.__SUWIFI_FALLBACK_EXIT__, undefined);
  }

  // F-02B: hung channel 1 does NOT block channel 0 fallback or channel 2 cleanup, and late rejection never overwrites newer owner.
  let callIdx = 0;
  let rejectClose!: (err: Error) => void;
  let resolveHung!: (id: number) => void;
  const callbacks = new Map<number, unknown>();
  const unlistened: number[] = [];
  let cbSeq = 1;
  const win: Record<string, unknown> = {
    __TAURI_EVENT_PLUGIN_INTERNALS__: {unregisterListener() {}},
    __TAURI_INTERNALS__: {
      metadata: {currentWindow: {label: 'main'}},
      transformCallback(fn: unknown) {
        const id = cbSeq++;
        callbacks.set(id, fn);
        return id;
      },
      unregisterCallback(id: number) {
        callbacks.delete(id);
      },
      async invoke(cmd: string, args?: {eventId?: number}) {
        if (cmd === 'plugin:event|listen') {
          const i = callIdx++;
          if (i === 0) return new Promise<number>((_, rej) => {rejectClose = rej;});
          if (i === 1) return new Promise<number>(res => {resolveHung = res;});
          return 302;
        }
        if (cmd === 'plugin:event|unlisten') {
          unlistened.push(args?.eventId ?? -1);
        }
      },
    },
  };
  Object.assign(globalThis, {window: win});
  t.after(() => { Reflect.deleteProperty(globalThis, 'window'); });
  const rt = createTauriRuntime();
  const cleanup = await rt.onCloseRequested!(() => true, () => {});
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(typeof win.__SUWIFI_FALLBACK_CLOSE__, 'function');

  // Newer error boundary takes over __SUWIFI_FALLBACK_CLOSE__ after old App unmounts.
  cleanup();
  const replacementClose = () => {};
  win.__SUWIFI_FALLBACK_CLOSE__ = replacementClose;
  rejectClose(new Error('late reject'));
  resolveHung(301);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(win.__SUWIFI_FALLBACK_CLOSE__, replacementClose);
  assert.deepEqual(unlistened.sort(), [301, 302]);
  assert.equal(callbacks.size, 0);
});

test('同轮双通道关闭去重、永久挂起监听同步释放回调且延迟 resize 注册期间捕获最大化变更', async t => {
  // R3-04 & R3-05: same-turn native event + fallback eval fires once; permanently hung listen releases callback synchronously on cleanup.
  const callbacks = new Map<number, (event: {payload: unknown}) => void>();
  const domListeners = new Map<string, Set<() => void>>();
  const resolveListens: Array<(id: number) => void> = [];
  let cbSeq = 1;
  let maximized = false;
  let closedCount = 0;

  const win: Record<string, unknown> = {
    addEventListener(type: string, fn: () => void) {
      const set = domListeners.get(type) ?? new Set();
      set.add(fn);
      domListeners.set(type, set);
    },
    removeEventListener(type: string, fn: () => void) {
      domListeners.get(type)?.delete(fn);
    },
    __TAURI_EVENT_PLUGIN_INTERNALS__: {unregisterListener() {}},
    __TAURI_INTERNALS__: {
      metadata: {currentWindow: {label: 'main'}},
      transformCallback(fn: (event: {payload: unknown}) => void) {
        const id = cbSeq++;
        callbacks.set(id, fn);
        return id;
      },
      unregisterCallback(id: number) {
        callbacks.delete(id);
      },
      async invoke(cmd: string) {
        if (cmd === 'plugin:event|listen') {
          return new Promise<number>(resolve => resolveListens.push(resolve));
        }
        if (cmd === 'plugin:window|is_maximized') return maximized;
        if (cmd === 'close_window') {
          closedCount += 1;
        }
      },
    },
  };
  Object.assign(globalThis, {window: win});
  t.after(() => { Reflect.deleteProperty(globalThis, 'window'); });

  const rt = createTauriRuntime();

  // R3-06 & R4-06: while tauri://resize registration is still pending, native state flips WITHOUT firing DOM resize yet;
  // when tauri://resize listen resolves first, onFulfilled calibration immediately observes true and detaches DOM resize.
  const maxStates: boolean[] = [];
  const stopMax = await rt.windowControls!.onMaximizedChanged(v => maxStates.push(v));
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(maxStates, [false]);
  assert.equal(domListeners.get('resize')?.size, 1);
  maximized = true;
  resolveListens.shift()!(401);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(maxStates, [false, true]);
  assert.equal(domListeners.get('resize')?.size, 0);
  stopMax();
  assert.equal(callbacks.size, 0);

  // R3-04: while close listeners are pending, firing callback AND fallback in the same turn runs handler once.
  const events: string[] = [];
  const stopClose = await rt.onCloseRequested!(
    forceExit => {
      events.push(forceExit ? 'exit' : 'close');
      return false;
    },
    action => events.push('action:' + action),
  );
  assert.equal(callbacks.size, 3);
  const [closeCb, actionCb, exitCb] = [...callbacks.values()];
  closeCb({payload: null});
  (win.__SUWIFI_FALLBACK_CLOSE__ as (() => void) | undefined)?.();
  actionCb({payload: 'tray'});
  (win.__SUWIFI_FALLBACK_CLOSE_ACTION__ as ((a: string) => void) | undefined)?.('tray');
  exitCb({payload: null});
  (win.__SUWIFI_FALLBACK_EXIT__ as (() => void) | undefined)?.();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(events, ['close', 'action:tray', 'exit']);
  assert.equal(closedCount, 1);

  // R3-05: resolveListens are NEVER called (permanently hung listen); stopClose() must release all 3 callbacks synchronously!
  stopClose();
  assert.equal(callbacks.size, 0);
  assert.equal(win.__SUWIFI_FALLBACK_CLOSE__, undefined);
  assert.equal(win.__SUWIFI_FALLBACK_CLOSE_ACTION__, undefined);
  assert.equal(win.__SUWIFI_FALLBACK_EXIT__, undefined);
});

test('跨宏任务双通道关闭去重、挂起监听零业务闭包滞留（WeakRef GC）、销毁期冻结与跨重载部署继承', async t => {
  const {execFileSync} = await import('node:child_process');
  const {fileURLToPath} = await import('node:url');
  const {createController} = await import('../src/state/controller.ts');
  const {canDeploy, canRemove, ready} = await import('../src/state/selectors.ts');
  const {adapters, fixtureConfig, fixtureProfiles} = await import('../src/runtime/fixtures/scenarios.ts');
  const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

  // 1. R4-04: cross-macrotask dual-channel delivery in BOTH orders (event -> timer -> fallback AND fallback -> timer -> event) executes once.
  for (const eventFirst of [true, false]) {
    const callbacks = new Map<number, (event: {payload: unknown}) => void>();
    let cbSeq = 1;
    let closeCalls = 0;
    const actions: string[] = [];
    const win: Record<string, unknown> = {
      __TAURI_EVENT_PLUGIN_INTERNALS__: {unregisterListener() {}},
      __TAURI_INTERNALS__: {
        metadata: {currentWindow: {label: 'main'}},
        transformCallback(fn: (event: {payload: unknown}) => void) {
          const id = cbSeq++;
          callbacks.set(id, fn);
          return id;
        },
        unregisterCallback(id: number) {
          callbacks.delete(id);
        },
        async invoke(cmd: string) {
          if (cmd === 'plugin:event|listen') return new Promise<number>(() => {});
          if (cmd === 'close_window') closeCalls += 1;
        },
      },
    };
    Object.assign(globalThis, {window: win});
    const rt = createTauriRuntime();
    let preventCount = 0;
    let exitCount = 0;
    const stop = await rt.onCloseRequested!(
      forceExit => {
        if (forceExit) exitCount += 1;
        else preventCount += 1;
        return false;
      },
      a => actions.push(a),
    );
    const [closeCb, actionCb, exitCb] = [...callbacks.values()];
    if (eventFirst) {
      closeCb({payload: null});
      actionCb({payload: {action: 'tray', opId: 12}});
      exitCb({payload: 13});
      await new Promise(resolve => setTimeout(resolve, 15));
      (win.__SUWIFI_FALLBACK_CLOSE__ as ((id?: number) => void) | undefined)?.(11);
      (win.__SUWIFI_FALLBACK_CLOSE_ACTION__ as ((a: 'tray', id?: number) => void) | undefined)?.('tray', 12);
      (win.__SUWIFI_FALLBACK_EXIT__ as ((id?: number) => void) | undefined)?.(13);
    } else {
      (win.__SUWIFI_FALLBACK_CLOSE__ as ((id?: number) => void))(11);
      (win.__SUWIFI_FALLBACK_CLOSE_ACTION__ as ((a: 'tray', id?: number) => void))('tray', 12);
      (win.__SUWIFI_FALLBACK_EXIT__ as ((id?: number) => void))(13);
      await new Promise(resolve => setTimeout(resolve, 15));
      closeCb({payload: null});
      actionCb({payload: {action: 'tray', opId: 12}});
      exitCb({payload: 13});
    }
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(preventCount, 1, `preventCount eventFirst=${eventFirst}`);
    assert.equal(closeCalls, 1, `closeCalls eventFirst=${eventFirst}`);
    assert.deepEqual(actions, ['tray'], `actions eventFirst=${eventFirst}`);
    assert.equal(exitCount, 1, `exitCount eventFirst=${eventFirst}`);

    // F-06: next distinct opId arriving 10ms after a fallback+event pair must NOT be swallowed by residual credits!
    await new Promise(resolve => setTimeout(resolve, 10));
    actionCb({payload: {action: 'exit', opId: 14}});
    exitCb({payload: 15});
    assert.deepEqual(actions, ['tray', 'exit'], `follow-up opId action eventFirst=${eventFirst}`);
    assert.equal(exitCount, 2, `follow-up opId exit eventFirst=${eventFirst}`);

    // R-09: two distinct numeric opIds delivered in the SAME synchronous turn must both execute!
    actionCb({payload: {action: 'tray', opId: 20}});
    actionCb({payload: {action: 'exit', opId: 21}});
    assert.deepEqual(actions, ['tray', 'exit', 'tray', 'exit'], `same-turn distinct opIds eventFirst=${eventFirst}`);

    stop();
    Reflect.deleteProperty(globalThis, 'window');
  }

  // R-09 (fallback side) & R-10: pre-registration solo fallback credit is cleared when listen fulfills (onFulfilled),
  // so the first post-registration close event is NOT swallowed; same-turn distinct fallback opIds also both execute.
  {
    const callbacks = new Map<number, (event: {payload: unknown}) => void>();
    const listenResolvers: Array<(id: number) => void> = [];
    let cbSeq = 1;
    let closeCalls = 0;
    const actions: string[] = [];
    const win: Record<string, unknown> = {
      __TAURI_EVENT_PLUGIN_INTERNALS__: {unregisterListener() {}},
      __TAURI_INTERNALS__: {
        metadata: {currentWindow: {label: 'main'}},
        transformCallback(fn: (event: {payload: unknown}) => void) {
          const id = cbSeq++;
          callbacks.set(id, fn);
          return id;
        },
        unregisterCallback(id: number) {
          callbacks.delete(id);
        },
        invoke(cmd: string) {
          if (cmd === 'plugin:event|listen') {
            return new Promise<number>(res => {
              listenResolvers.push(res);
            });
          }
          if (cmd === 'close_window') closeCalls += 1;
          return Promise.resolve();
        },
      },
    };
    Object.assign(globalThis, {window: win});
    const rt = createTauriRuntime();
    let preventCount = 0;
    const stop = await rt.onCloseRequested!(
      () => {
        preventCount += 1;
        return false;
      },
      a => actions.push(a),
    );
    // Same-turn distinct fallback opIds before listen fulfills:
    (win.__SUWIFI_FALLBACK_CLOSE_ACTION__ as ((a: 'tray' | 'exit', id?: number) => void))('tray', 30);
    (win.__SUWIFI_FALLBACK_CLOSE_ACTION__ as ((a: 'tray' | 'exit', id?: number) => void))('exit', 31);
    assert.deepEqual(actions, ['tray', 'exit']);

    // Solo fallback close during registration (no paired tauri://close-requested event before listen fulfills):
    (win.__SUWIFI_FALLBACK_CLOSE__ as ((id?: number) => void))(32);
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(preventCount, 1);
    assert.equal(closeCalls, 1);

    // Fulfill all listen registrations -> onFulfilled must clear stale fallbackCredits!
    listenResolvers.forEach((res, idx) => res(idx + 1));
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(win.__SUWIFI_FALLBACK_CLOSE__, undefined);

    // Next independent post-registration native close event must execute cleanly:
    const [closeCb] = [...callbacks.values()];
    closeCb({payload: null});
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(preventCount, 2);
    assert.equal(closeCalls, 2);
    stop();
    Reflect.deleteProperty(globalThis, 'window');
  }

  // 2. R4-05, R-11 & R-12: subprocess with --expose-gc and dynamic repoRoot verifies real createController + immutable
  // const sentinel closure release (0/5 disposed survive GC while 1/1 un-disposed positive control stays alive).
  const gcOut = execFileSync(
    process.execPath,
    [
      '--expose-gc',
      '--experimental-strip-types',
      '--input-type=module',
      '-e',
      `
        import {createTauriRuntime} from './SuWifi/src/runtime/tauri.ts';
        import {createController} from './SuWifi/src/state/controller.ts';
        const callbacks = new Map();
        const hungResolvers = [];
        let seq = 1;
        globalThis.window = {
          __TAURI_EVENT_PLUGIN_INTERNALS__: {unregisterListener() {}},
          __TAURI_INTERNALS__: {
            metadata: {currentWindow: {label: 'main'}},
            transformCallback(fn) { const id = seq++; callbacks.set(id, fn); return id; },
            unregisterCallback(id) { callbacks.delete(id); },
            invoke(cmd) {
              if (cmd === 'plugin:event|listen') return new Promise(r => hungResolvers.push(r));
              if (cmd === 'plugin:window|is_maximized') return Promise.resolve(false);
              return Promise.resolve();
            },
          },
        };
        async function mountInstance(index, shouldDispose) {
          const sentinel = {index, payload: new Uint8Array(4096)};
          const rt = createTauriRuntime();
          const ctl = createController(rt, () => {});
          const stopClose = await rt.onCloseRequested(
            force => ctl.preventClose(force) && sentinel.payload[0] === 255,
            action => { ctl.setCloseAction(action); void sentinel.index; },
          );
          const stopMax = await rt.windowControls.onMaximizedChanged(() => {
            void ctl.protectClose;
            void sentinel.payload.byteLength;
          });
          if (shouldDispose) {
            stopClose();
            stopMax();
            ctl.dispose();
          }
          return new WeakRef(sentinel);
        }
        const cleanedRefs = [];
        for (let i = 0; i < 5; i++) {
          cleanedRefs.push(await mountInstance(i, true));
        }
        const retainedRef = await mountInstance(99, false);
        for (let g = 0; g < 8; g++) {
          globalThis.gc();
          await new Promise(r => setTimeout(r, 5));
        }
        const cleanedAlive = cleanedRefs.filter(r => r.deref() !== undefined).length;
        const retainedAlive = retainedRef.deref() !== undefined ? 1 : 0;
        process.stdout.write(JSON.stringify({
          cleanedAlive,
          retainedAlive,
          callbacks: callbacks.size,
          hung: hungResolvers.length,
        }));
      `,
    ],
    {cwd: repoRoot, encoding: 'utf8'},
  );
  assert.deepEqual(JSON.parse(gcOut), {cleanedAlive: 0, retainedAlive: 1, callbacks: 4, hung: 24});

  // 3. R4-01 (Frontend) & R4-03 (Inherited deployment across reload):
  const listeners = new Map<string, Set<(e: Event) => void>>();
  const mockWin = {
    __SUWIFI_NATIVE_DEPLOYING__: true,
    addEventListener(type: string, fn: (e: Event) => void) {
      const set = listeners.get(type) ?? new Set();
      set.add(fn);
      listeners.set(type, set);
    },
    removeEventListener(type: string, fn: (e: Event) => void) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(event: Event) {
      for (const fn of listeners.get(event.type) ?? []) fn(event);
      return true;
    },
  };
  Object.assign(globalThis, {window: mockWin});
  t.after(() => { Reflect.deleteProperty(globalThis, 'window'); });

  const adapter = adapters[0];
  const profiles = fixtureProfiles('installed', adapter.adapterGuid);
  let releaseDestroy!: () => void;
  let rejectDestroy: ((e: unknown) => void) | null = null;
  let removeCalls = 0;
  let hiddenCalls = 0;
  let restoredCalls = 0;
  let latestState = null as unknown as ReturnType<typeof import('../src/state/reducer.ts').initialState>;

  const runtime: import('../src/runtime/contracts.ts').SuWifiRuntime = {
    readConfig: async () => fixtureConfig('installed'),
    listAdapters: async () => [adapter],
    listProfiles: async () => profiles,
    readLink: async () => ({adapterGuid: adapter.adapterGuid, connected: true, profileName: profiles[0].name,
      ssid: profiles[0].ssid, quality: 88, addresses: [], gateways: [], radio: 'on'}),
    connectProfile: async () => { throw new Error('unused'); },
    scanSignals: async () => ({adapterGuid: adapter.adapterGuid, state: 'fresh', quality: {}, notice: ''}),
    probe: async () => ({online: true, scope: 'Internet', detail: 'ok'}),
    readStatus: async () => ({installed: true, running: true, automatic: true, validation: 'passed',
      target: 'reachable', targetScope: 'Internet', stateText: '联网正常', detail: '', stale: false, staleAfterSeconds: 180, hasLog: false}),
    readDiagnostics: async () => ({source: 'status', text: '', truncated: false}),
    validateApply: async req => ({...req, commandLength: 64}),
    apply: async () => ({baseline: {kind: 'valid', generation: '2'}, warnings: [], transactionId: 'a'.repeat(32)}),
    remove: async () => {
      removeCalls += 1;
      return {baseline: {kind: 'valid', generation: '2'}, warnings: [], transactionId: 'b'.repeat(32)};
    },
    readUiPreferences: async () => ({preset: 'paper', mode: 'system', closeAction: 'tray'}),
    saveUiPreferences: async () => {},
    syncWindowFrame: async () => {},
    hideToTray: async () => { hiddenCalls += 1; },
    restoreWindow: async () => { restoredCalls += 1; },
    destroyWindow: () => new Promise<void>((res, rej) => {
      releaseDestroy = res;
      rejectDestroy = rej;
    }),
    cancel: async () => {},
    dispose() {},
  };

  const ctl = createController(runtime, s => { latestState = s; }, undefined, 'tray');
  await ctl.start();
  await new Promise(resolve => setTimeout(resolve, 10));

  // R4-03 & F-01: while inherited native deployment is active, ready/editAdvanced/diagnostics/deploy/remove are locked and protectClose is true.
  assert.equal(latestState.inheritedDeploying, true);
  assert.equal(ready(latestState), false);
  assert.equal(canDeploy(latestState), false);
  assert.equal(canRemove(latestState), false);
  assert.equal(ctl.protectClose, true);
  ctl.editAdvanced();
  await ctl.diagnostics();
  assert.equal(latestState.dialog, null);

  // Hide to tray (idempotent under duplicate close) -> then tray thorough exit restores window and enters confirm wait.
  ctl.preventClose(false);
  ctl.preventClose(false);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(hiddenCalls, 1);
  assert.equal(latestState.inTray, true);

  ctl.preventClose(true);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(restoredCalls, 1);
  assert.equal(latestState.inTray, false);
  assert.equal(latestState.closeIntent, 'confirm');

  // Native deployment finishes -> controller refreshes config & status and keeps confirm prompt open.
  mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(latestState.inheritedDeploying, false);
  assert.equal(latestState.closeIntent, 'confirm');
  assert.equal(canRemove(latestState), true);

  // R4-01: confirm destroy -> while destroyWindow() is in flight, closingWindow freezes all edits and deployments!
  const destroyPromise = ctl.destroyWindow(false);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(latestState.closingWindow, true);
  assert.equal(ready(latestState), false);
  assert.equal(canDeploy(latestState), false);
  assert.equal(canRemove(latestState), false);
  ctl.requestRemove();
  ctl.confirm();
  assert.equal(removeCalls, 0);

  // Simulate destroy error -> closingWindow unlocks cleanly; then test F-04 (destroy fails while refresh is in flight).
  rejectDestroy!({kind: 'window', message: '模拟关闭失败'});
  await destroyPromise;
  assert.equal(latestState.closingWindow, false);
  assert.equal(canRemove(latestState), true);

  // F-04: clean window closes while a slow refresh is in flight; read finishes during closingWindow, then destroy rejects -> not stuck refreshing!
  let holdAdapters: (() => void) | null = null;
  runtime.listAdapters = () => new Promise(res => {
    if (holdAdapters === null) {
      holdAdapters = () => res([adapter]);
    } else {
      res([adapter]);
    }
  });
  const inFlightRefresh = ctl.refresh();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(latestState.refreshing, true);
  const failedDestroyDuringRefresh = ctl.destroyWindow(false);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(latestState.closingWindow, true);
  holdAdapters!();
  await inFlightRefresh;
  await new Promise(resolve => setTimeout(resolve, 10));
  rejectDestroy!({kind: 'window', message: '刷新期间关闭失败'});
  await failedDestroyDuringRefresh;
  assert.equal(latestState.closingWindow, false);
  assert.equal(latestState.refreshing, false);
  assert.equal(ready(latestState), true);
  runtime.listAdapters = async () => [adapter];

  const retryDestroy = ctl.destroyWindow(false);
  await new Promise(resolve => setTimeout(resolve, 0));
  releaseDestroy();
  await retryDestroy;
  ctl.dispose();

  // F-02 (true -> false before start, and false -> true before start) & F-05 (completion mid-initial-refresh supersedes stale config):
  mockWin.__SUWIFI_NATIVE_DEPLOYING__ = true;
  let preStartState = latestState;
  const ctlTrueToFalse = createController(runtime, s => { preStartState = s; }, undefined, 'tray');
  mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
  await ctlTrueToFalse.start();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(preStartState.inheritedDeploying, false);
  assert.equal(ready(preStartState), true);
  ctlTrueToFalse.dispose();

  mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
  const ctlFalseToTrue = createController(runtime, s => { preStartState = s; }, undefined, 'tray');
  mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: true}));
  await ctlFalseToTrue.start();
  assert.equal(preStartState.inheritedDeploying, true);
  assert.equal(ready(preStartState), false);
  ctlFalseToTrue.dispose();

  // F-05: inherited deployment finishes after initial readConfig fetched generation '1' while listAdapters was still pending -> must re-read generation '2'!
  mockWin.__SUWIFI_NATIVE_DEPLOYING__ = true;
  let diskGen = '1';
  let releaseInitialAdapters!: () => void;
  let adapterCall = 0;
  runtime.readConfig = async () => {
    const snap = fixtureConfig('installed');
    snap.baseline = {kind: 'valid', generation: diskGen};
    return snap;
  };
  runtime.listAdapters = () => {
    adapterCall += 1;
    if (adapterCall === 1) {
      return new Promise(res => { releaseInitialAdapters = () => res([adapter]); });
    }
    return Promise.resolve([adapter]);
  };
  const ctlMidRefresh = createController(runtime, s => { preStartState = s; }, undefined, 'tray');
  const startTask = ctlMidRefresh.start();
  await new Promise(resolve => setTimeout(resolve, 5));
  diskGen = '2';
  mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
  releaseInitialAdapters();
  await startTask;
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(preStartState.inheritedDeploying, false);
  assert.deepEqual(preStartState.baseline, {kind: 'valid', generation: '2'});
  ctlMidRefresh.dispose();

  // R-01 & R-06: back-to-back native deployments during settling reconciliation loop until generation '3' is read,
  // and immediately poll readLink upon unlocking inheritedDeploying!
  {
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = true;
    let gen = '1';
    let linkReads = 0;
    let holdPostDeployAdapters: (() => void) | null = null;
    let adapterSeq = 0;
    runtime.readConfig = async () => {
      const snap = fixtureConfig('installed');
      snap.baseline = {kind: 'valid', generation: gen};
      return snap;
    };
    runtime.listAdapters = () => {
      adapterSeq += 1;
      if (adapterSeq === 2) {
        return new Promise(res => {
          holdPostDeployAdapters = () => res([adapter]);
        });
      }
      return Promise.resolve([adapter]);
    };
    runtime.readLink = async () => {
      linkReads += 1;
      return {
        adapterGuid: adapter.adapterGuid,
        connected: true,
        profileName: profiles[0].name,
        ssid: profiles[0].ssid,
        quality: 91,
        addresses: [],
        gateways: [],
        radio: 'on',
      };
    };
    let s = latestState;
    const ctlBackToBack = createController(runtime, next => { s = next; }, undefined, 'tray');
    await ctlBackToBack.start();
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(s.inheritedDeploying, true);

    // First deployment completes -> reconciliation starts (adapterSeq === 2 held)
    gen = '2';
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.ok(holdPostDeployAdapters, 'first reconciliation refresh should be mid-flight');

    // Second native deployment starts and finishes while first refresh is still in flight!
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: true}));
    gen = '3';
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
    const linkReadsBeforeRelease = linkReads;
    (holdPostDeployAdapters as () => void)();
    await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(s.inheritedDeploying, false);
    assert.deepEqual(s.baseline, {kind: 'valid', generation: '3'});
    assert.ok(linkReads > linkReadsBeforeRelease, 'unlocking inheritedDeploying must immediately poll readLink');
    ctlBackToBack.dispose();
    runtime.listAdapters = async () => [adapter];
    runtime.readConfig = async () => fixtureConfig('installed');
  }

  // R-02: late suwifi://native-deploying arriving after user opened and dirtied AdvancedDialog preserves dialog & dialogDirty,
  // while blocking commitAdvanced with {kind: 'busy'} until deployment settles.
  {
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    let s = latestState;
    const ctlDirtyAdv = createController(runtime, next => { s = next; }, undefined, 'exit');
    await ctlDirtyAdv.start();
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(ready(s), true);

    ctlDirtyAdv.editAdvanced();
    ctlDirtyAdv.setDialogDirty(true);
    assert.equal(s.dialog?.kind, 'advanced');
    assert.equal(s.dialogDirty, true);

    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: true}));
    assert.equal(s.inheritedDeploying, true);
    assert.equal(ctlDirtyAdv.protectClose, true);
    const busyCommit = ctlDirtyAdv.commitAdvanced((s.dialog as Extract<typeof s.dialog, {kind: 'advanced'}>).settings);
    assert.equal(busyCommit?.kind, 'busy');

    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(s.inheritedDeploying, false);
    assert.equal(s.dialog?.kind, 'advanced');
    assert.equal(s.dialogDirty, true);
    assert.equal(ctlDirtyAdv.protectClose, true);
    ctlDirtyAdv.dispose();
  }

  // R-03 & F-05: two consecutive expired busy rejections do NOT lock inheritedDeploying, preserve windowError,
  // and reread configuration generation updated during closingWindow; close failure after native-deploying(true)
  // during closingWindow reconciles inheritedDeploying === true.
  {
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    let s = latestState;
    let destroyAttempt = 0;
    let edgeGen = '1';
    const baseDestroy = runtime.destroyWindow;
    runtime.readConfig = async () => {
      const snap = fixtureConfig('installed');
      snap.baseline = {kind: 'valid', generation: edgeGen};
      return snap;
    };
    runtime.destroyWindow = async () => {
      destroyAttempt += 1;
      if (destroyAttempt <= 2) {
        edgeGen = '2';
        mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: true}));
        mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
        throw {kind: 'busy', message: '部署刚结束的过期忙碌响应'};
      }
      mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: true}));
      throw {kind: 'window', message: '窗口销毁异常'};
    };
    const ctlCloseEdge = createController(runtime, next => { s = next; }, undefined, 'exit');
    t.after(() => ctlCloseEdge.dispose());
    await ctlCloseEdge.start();
    await new Promise(resolve => setTimeout(resolve, 10));

    await ctlCloseEdge.destroyWindow(false);
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(destroyAttempt, 2);
    assert.equal(s.closingWindow, false);
    assert.equal(s.inheritedDeploying, false);
    assert.equal(ready(s), true);
    assert.equal(s.hint?.windowError, true);
    assert.deepEqual(s.baseline, {kind: 'valid', generation: '2'});

    await ctlCloseEdge.destroyWindow(false);
    assert.equal(destroyAttempt, 3);
    assert.equal(s.closingWindow, false);
    assert.equal(s.inheritedDeploying, true);
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(s.inheritedDeploying, false);
    ctlCloseEdge.dispose();
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    runtime.destroyWindow = baseDestroy;
    runtime.readConfig = async () => fixtureConfig('installed');
  }

  // R-05 & R-07: cancelling remove (UAC 1223) after switching to slow adapter B auto-restarts listProfiles(B);
  // out-of-order hideToTray completion never overwrites a newer restoreFromTray intent.
  {
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    const adapterB = adapters[1];
    const profilesB = fixtureProfiles('installed', adapterB.adapterGuid);
    let holdFirstProfilesB = true;
    let releaseHide!: () => void;
    runtime.listAdapters = async () => [adapter, adapterB];
    runtime.listProfiles = ticket => {
      if (ticket?.adapterGuid === adapterB.adapterGuid) {
        if (holdFirstProfilesB) {
          holdFirstProfilesB = false;
          return new Promise(() => {});
        }
        return Promise.resolve(profilesB);
      }
      return Promise.resolve(profiles);
    };
    runtime.remove = async () => {
      throw {kind: 'cancelled', win32Code: 1223, message: '用户取消授权'};
    };
    runtime.hideToTray = () => new Promise<void>(res => {
      releaseHide = res;
    });

    let s = latestState;
    const ctlAdapterAndTray = createController(runtime, next => { s = next; }, undefined, 'tray');
    await ctlAdapterAndTray.start();
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(s.displayedAdapter, adapter.adapterGuid);

    // Switch to adapter B while first listProfiles(B) hangs, then trigger & cancel remove (1223):
    void ctlAdapterAndTray.selectAdapter(adapterB.adapterGuid);
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(s.selectedAdapter, adapterB.adapterGuid);
    assert.equal(s.displayedAdapter, null);
    ctlAdapterAndTray.requestRemove();
    await ctlAdapterAndTray.confirm();
    await new Promise(resolve => setTimeout(resolve, 15));
    assert.equal(s.displayedAdapter, adapterB.adapterGuid);
    assert.equal(s.refreshing, false);
    assert.equal(ready(s), true);

    // R-07: dirty draft -> start slow hideToTray -> tray thorough exit restores first -> stale hideToTray resolves later:
    ctlAdapterAndTray.bySignal(true);
    assert.equal(s.dirty, true);
    ctlAdapterAndTray.preventClose(false);
    ctlAdapterAndTray.preventClose(true);
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(s.inTray, false);
    assert.equal(s.closeIntent, 'confirm');
    releaseHide();
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(s.inTray, false);
    ctlAdapterAndTray.dispose();
  }

  // F-01: repeated back-to-back deployment reconciliations with disk baseline conflicts preserve dirty AdvancedDialog
  // (never replacing it with reload dialog or dropping protectClose / auto-destroying).
  {
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    let conflictGen = '1';
    let conflictDestroyCalls = 0;
    runtime.listAdapters = async () => [adapter];
    runtime.listProfiles = async () => profiles;
    runtime.readConfig = async () => {
      const snap = fixtureConfig('installed');
      snap.baseline = {kind: 'valid', generation: conflictGen};
      return snap;
    };
    runtime.destroyWindow = async () => {
      conflictDestroyCalls += 1;
    };
    let s = latestState;
    const ctlConflictAdv = createController(runtime, next => { s = next; }, undefined, 'exit');
    await ctlConflictAdv.start();
    await new Promise(resolve => setTimeout(resolve, 10));

    ctlConflictAdv.editAdvanced();
    ctlConflictAdv.setDialogDirty(true);
    assert.equal(s.dialog?.kind, 'advanced');
    assert.equal(s.dialogDirty, true);

    // First external native deployment updates disk baseline to '2' (sets externalChange = true while keeping dirty AdvancedDialog):
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: true}));
    conflictGen = '2';
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(s.externalChange, true);
    assert.equal(s.dialog?.kind, 'advanced');
    assert.equal(s.dialogDirty, true);

    // Second external native deployment with a deferred close request updates disk baseline to '3':
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: true}));
    ctlConflictAdv.preventClose(false);
    assert.equal(s.closeIntent, 'deferred');
    conflictGen = '3';
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(s.inheritedDeploying, false);
    assert.equal(s.externalChange, true);
    assert.equal(s.dialog?.kind, 'advanced');
    assert.equal(s.dialogDirty, true);
    assert.equal(ctlConflictAdv.protectClose, true);
    assert.equal(s.closeIntent, 'confirm');
    assert.equal(conflictDestroyCalls, 0);
    ctlConflictAdv.dispose();
  }

  // F-02: reporting dialogDirty while destroyWindow() is held and subsequently rejects preserves dialogDirty & protectClose.
  {
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    let rejectHeldDestroy!: (err: unknown) => void;
    let closeInvocations = 0;
    runtime.destroyWindow = () => {
      closeInvocations += 1;
      return new Promise<void>((_, rej) => {
        rejectHeldDestroy = rej;
      });
    };
    let s = latestState;
    const ctlCloseEdit = createController(runtime, next => { s = next; }, undefined, 'exit');
    await ctlCloseEdit.start();
    await new Promise(resolve => setTimeout(resolve, 10));

    ctlCloseEdit.editAdvanced();
    assert.equal(s.dialog?.kind, 'advanced');
    assert.equal(s.dialogDirty, false);

    const pendingClose = ctlCloseEdit.destroyWindow(false);
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(s.closingWindow, true);
    ctlCloseEdit.setDialogDirty(true);
    rejectHeldDestroy({kind: 'window', message: '关闭期间失败'});
    await pendingClose;

    assert.equal(s.closingWindow, false);
    assert.equal(s.dialogDirty, true);
    assert.equal(ctlCloseEdit.protectClose, true);
    ctlCloseEdit.preventClose(false);
    assert.equal(s.closeIntent, 'confirm');
    assert.equal(closeInvocations, 1);
    ctlCloseEdit.dispose();
  }

  // F-04 & F-06: lost suwifi://native-deploying(false) recovers via authoritative readLifecycleState backoff;
  // explicit tray exit encountering busy before native-deploying(true) restores window and requires confirmation!
  {
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    let nativeBusy = false;
    let trayRestores = 0;
    let trayDestroys = 0;
    runtime.hideToTray = async () => {};
    runtime.restoreWindow = async () => {
      trayRestores += 1;
    };
    runtime.readLifecycleState = async () => ({deploying: nativeBusy});
    runtime.destroyWindow = async () => {
      trayDestroys += 1;
      if (nativeBusy) throw {kind: 'busy', message: '后台部署仍在执行'};
    };
    let s = latestState;
    const ctlTrayBusy = createController(runtime, next => { s = next; }, undefined, 'tray');
    t.after(() => ctlTrayBusy.dispose());
    await ctlTrayBusy.start();
    await new Promise(resolve => setTimeout(resolve, 10));

    // Hide clean window to tray -> native deployment begins -> trigger explicit tray exit BEFORE suwifi://native-deploying(true) arrives:
    ctlTrayBusy.preventClose(false);
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(s.inTray, true);
    nativeBusy = true;
    ctlTrayBusy.preventClose(true);
    await new Promise(resolve => setTimeout(resolve, 15));
    assert.equal(trayDestroys, 1);
    assert.equal(trayRestores, 1);
    assert.equal(s.inTray, false);
    assert.equal(s.inheritedDeploying, true);
    assert.equal(s.closeIntent, 'confirm');

    // Now finish native deployment WITHOUT dispatching suwifi://native-deploying(false)!
    // Bounded-backoff readLifecycleState must unlock inheritedDeploying while keeping closeIntent === 'confirm' (0 auto-destroys).
    nativeBusy = false;
    await new Promise(resolve => setTimeout(resolve, 320));
    assert.equal(s.inheritedDeploying, false);
    assert.equal(s.closeIntent, 'confirm');
    assert.equal(trayDestroys, 1);

    // Also verify deferred non-tray close completes automatically on lost completion event via readLifecycleState:
    ctlTrayBusy.cancelClose();
    ctlTrayBusy.setCloseAction('exit');
    nativeBusy = true;
    ctlTrayBusy.preventClose(false);
    await new Promise(resolve => setTimeout(resolve, 15));
    assert.equal(s.inheritedDeploying, true);
    assert.equal(s.closeIntent, 'deferred');
    nativeBusy = false;
    await new Promise(resolve => setTimeout(resolve, 320));
    assert.equal(trayDestroys, 3);
    ctlTrayBusy.dispose();
    delete runtime.readLifecycleState;
  }

  // F-07: native tray click / second-instance restore via DOM visibility + focus invalidates an in-flight hideToTray()
  // so late hide resolution cannot leave a visible window stuck inTray=true with suppressed polling.
  {
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    const docListeners = new Map<string, Set<() => void>>();
    const prevDoc = (globalThis as Record<string, unknown>).document;
    const fakeDoc = {
      visibilityState: 'hidden',
      defaultView: mockWin,
      addEventListener(type: string, fn: () => void) {
        const set = docListeners.get(type) ?? new Set();
        set.add(fn);
        docListeners.set(type, set);
      },
      removeEventListener(type: string, fn: () => void) {
        docListeners.get(type)?.delete(fn);
      },
    };
    Object.assign(globalThis, {document: fakeDoc});
    const tickCallbacks = new Set<() => void>();
    const manualClock: import('../src/runtime/scheduler.ts').Clock = {
      now: () => 1000,
      every(_ms, tick) {
        tickCallbacks.add(tick);
        return () => { tickCallbacks.delete(tick); };
      },
      after(_ms, _run) {
        return () => {};
      },
    };
    let resolveDelayedHide!: () => void;
    let statusPolls = 0;
    runtime.hideToTray = () => new Promise<void>(res => {
      resolveDelayedHide = res;
    });
    const baseReadStatus = runtime.readStatus;
    runtime.readStatus = async ticket => {
      statusPolls += 1;
      return baseReadStatus(ticket);
    };
    let s = latestState;
    const ctlNativeRestore = createController(runtime, next => { s = next; }, manualClock, 'tray');
    await ctlNativeRestore.start();
    await new Promise(resolve => setTimeout(resolve, 10));

    // Start hideToTray (held), simulate native restore (visibility -> visible + window focus), THEN resolve delayed hideToTray:
    ctlNativeRestore.preventClose(false);
    fakeDoc.visibilityState = 'visible';
    for (const fn of docListeners.get('visibilitychange') ?? []) fn();
    mockWin.dispatchEvent(new Event('focus'));
    resolveDelayedHide();
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(s.inTray, false);

    const beforeTicks = statusPolls;
    for (const tick of tickCallbacks) tick();
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.ok(statusPolls > beforeTicks, 'restored visible window must continue scheduled status polling');

    ctlNativeRestore.dispose();
    runtime.readStatus = baseReadStatus;
    if (prevDoc === undefined) Reflect.deleteProperty(globalThis, 'document');
    else Object.assign(globalThis, {document: prevDoc});
  }

  // Round-8 F-01, F-03, F-04, F-05 & F-06 combined regressions:
  // (a) F-04 & F-03: missed page-load flag discovers active deployment via initial authoritative readLifecycleState,
  //     and a permanently hung first lifecycle read expires cleanly and unlocks on subsequent read / focus!
  // (b) F-01 & F-05: explicit tray exit encountering an already-expired busy rejection restores & prompts while
  //     re-reading the newly deployed configuration generation ('5'); dirty edits during an expired busy rejection
  //     also abort retry and prompt confirmation!
  // (c) F-06: cancelling a pending explicit tray exit (while theme save is held) never leaks forceExit into a later ordinary close!
  {
    const {setLifecycleQueryTimeoutForTest} = await import('../src/runtime/host.ts');
    setLifecycleQueryTimeoutForTest(40);
    let ctlMissedLoad: ReturnType<typeof createController> | undefined;
    try {
      mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
      let liveDeploy = true;
      let lifeReadCalls = 0;
      let diskGen = '4';
      runtime.readConfig = async () => {
        const snap = fixtureConfig('installed');
        snap.baseline = {kind: 'valid', generation: diskGen};
        return snap;
      };
      runtime.hideToTray = async () => {};
      let restores = 0;
      runtime.restoreWindow = async () => { restores += 1; };
      runtime.readLifecycleState = () => {
        lifeReadCalls += 1;
        // First read after deployment completes hangs forever!
        if (lifeReadCalls === 2) return new Promise(() => {});
        return Promise.resolve({deploying: liveDeploy});
      };

      let s = latestState;
      const ctl = createController(runtime, next => { s = next; }, undefined, 'tray');
      ctlMissedLoad = ctl;
      await ctl.start();
      await new Promise(resolve => setTimeout(resolve, 15));
      // F-04: even though __SUWIFI_NATIVE_DEPLOYING__ was false on boot, initial authoritative probe locked inheritedDeploying!
      assert.equal(s.inheritedDeploying, true);
      assert.equal(ready(s), false);

      // F-03: deployment completes with NO suwifi://native-deploying(false) event, and lifeReadCalls===2 hangs forever;
      // finite deadline expires the hung read and subsequent backoff read unlocks and refreshes diskGen '5'!
      liveDeploy = false;
      diskGen = '5';
      await new Promise(resolve => setTimeout(resolve, 750));
      assert.equal(s.inheritedDeploying, false);
      assert.deepEqual(s.baseline, {kind: 'valid', generation: '5'});
      assert.ok(lifeReadCalls >= 3, `expected retry after hung read, got ${lifeReadCalls}`);

      // F-01 (tray exit + expired busy) & F-05 (completed deployment during close rereads generation '6'):
      let closeCalls = 0;
      runtime.destroyWindow = async () => {
        closeCalls += 1;
        if (closeCalls === 1) {
          diskGen = '6';
          mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: true}));
          mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
          throw {kind: 'busy', message: '刚结束部署的过期忙碌响应'};
        }
      };
      ctl.preventClose(false);
      await new Promise(resolve => setTimeout(resolve, 5));
      assert.equal(s.inTray, true);
      const restoresBefore = restores;
      ctl.preventClose(true);
      await new Promise(resolve => setTimeout(resolve, 30));
      assert.equal(closeCalls, 1, 'explicit tray exit must not auto-retry close_window after expired busy');
      assert.equal(restores, restoresBefore + 1, 'explicit tray exit must restore window');
      assert.equal(s.inTray, false);
      assert.equal(s.closeIntent, 'confirm');
      assert.deepEqual(s.baseline, {kind: 'valid', generation: '6'});
      ctl.cancelClose();

      // F-01 (dirty edit during expired busy aborts auto-retry and prompts):
      ctl.setCloseAction('exit');
      ctl.editAdvanced();
      assert.equal(s.dialog?.kind, 'advanced');
      closeCalls = 0;
      runtime.destroyWindow = async () => {
        closeCalls += 1;
        ctl.setDialogDirty(true);
        mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: true}));
        mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
        throw {kind: 'busy', message: '编辑期间过期忙碌'};
      };
      await ctl.destroyWindow(false);
      await new Promise(resolve => setTimeout(resolve, 25));
      assert.equal(closeCalls, 1, 'dirty edit during expired busy must not auto-retry destroyWindow');
      assert.equal(s.dialogDirty, true);
      assert.equal(s.closeIntent, 'confirm');
      ctl.cancelClose();
      ctl.closeDialog();

      // F-06: cancel pending explicit tray exit during held theme save -> subsequent ordinary close does NOT inherit forceExit!
      ctl.setCloseAction('tray');
      let releaseSave!: () => void;
      runtime.saveUiPreferences = () => new Promise<void>(res => { releaseSave = res; });
      ctl.saveTheme({preset: 'silk', mode: 'dark', closeAction: 'tray'});
      await new Promise(resolve => setTimeout(resolve, 0));
      ctl.preventClose(false);
      await new Promise(resolve => setTimeout(resolve, 5));
      assert.equal(s.inTray, true);
      // Start explicit tray exit (waits on saving), then cancel it by hiding to tray again:
      ctl.preventClose(true);
      await new Promise(resolve => setTimeout(resolve, 0));
      ctl.preventClose(false);
      releaseSave();
      await new Promise(resolve => setTimeout(resolve, 15));
      runtime.saveUiPreferences = async () => {};

      // Restore window, switch to ordinary 'exit', and hit a busy rejection: must enter 'deferred' (0 restores, not 'confirm')!
      mockWin.dispatchEvent(new Event('focus'));
      ctl.setCloseAction('exit');
      liveDeploy = true;
      const restoresBeforeOrdinary = restores;
      runtime.destroyWindow = async () => {
        throw {kind: 'busy', message: '普通关闭遇到后台部署'};
      };
      ctl.preventClose(false);
      await new Promise(resolve => setTimeout(resolve, 15));
      assert.equal(restores, restoresBeforeOrdinary, 'ordinary close must not inherit cancelled forceExit restore');
      assert.equal(s.closeIntent, 'deferred');
      ctl.dispose();
      delete runtime.readLifecycleState;
      runtime.readConfig = async () => fixtureConfig('installed');
    } finally {
      ctlMissedLoad?.dispose();
      delete runtime.readLifecycleState;
      setLifecycleQueryTimeoutForTest(1500);
    }
  }
});

test('原生标题栏配色支持透明顶栏及全部 30 种主题深浅与单双层遮罩组合并满足 4.5:1 对比度', () => {
  assert.deepEqual(parseCssColor('transparent'), [0, 0, 0, 0]);
  assert.deepEqual(parseCssColor('#f6f3ec'), [246, 243, 236, 1]);
  assert.deepEqual(parseCssColor('rgb(24 21 18 / 42%)'), [24, 21, 18, 0.42]);
  assert.deepEqual(parseCssColor('rgba(24, 21, 18, 4.2e-8)'), [24, 21, 18, 4.2e-8]);
  assert.equal(scaleCssAlpha('rgba(24, 21, 18, 0.42)', 0), null);
  assert.equal(scaleCssAlpha('rgba(24, 21, 18, 0.42)', 1e-6), null);
  assert.equal(scaleCssAlpha('rgba(24, 21, 18, 0.42)', 0.5), 'rgba(24, 21, 18, 0.21)');
  assert.deepEqual(
    compositeCaptionColors('rgb(246, 243, 236)', '#ece6db', 'rgb(28, 25, 23)', []),
    {background: 0xece6db, foreground: 0x1c1917},
  );
  assert.deepEqual(
    compositeCaptionColors('rgb(246, 243, 236)', '#ece6db', 'rgb(28, 25, 23)', ['rgba(24, 21, 18, 0.42)']),
    {background: 0x938e87, foreground: 0x1c1917},
  );
  assert.deepEqual(
    compositeCaptionColors(
      'rgb(246, 243, 236)',
      'rgb(236, 230, 219)',
      'rgb(28, 25, 23)',
      ['rgba(24, 21, 18, 0.42)', 'rgba(24, 21, 18, 0.42)'],
    ),
    {background: 0x5f5b56, foreground: 0xe2e0dc},
  );
  assert.deepEqual(
    compositeCaptionColors(
      'rgb(238, 243, 250)',
      'rgba(242, 247, 254, 0.8)',
      'rgb(15, 23, 42)',
      ['rgba(15, 23, 42, 0.36)', 'rgba(15, 23, 42, 0.36)'],
    ),
    {background: 0x6c7380, foreground: 0xffffff},
  );
  const palettes: Array<[string, string, string, string, string, number]> = [
    ['paper-light', '#f6f3ec', '#ece6db', '#1c1917', 'rgba(24, 21, 18, 0.42)', 0xece6db],
    ['paper-dark', '#181715', '#121110', '#f3efe8', 'rgba(0, 0, 0, 0.64)', 0x121110],
    ['pure-light', '#ffffff', '#ffffff', '#0d1117', 'rgba(13, 17, 23, 0.42)', 0xffffff],
    ['pure-dark', '#0b0c0e', '#08090b', '#f3f5f7', 'rgba(0, 0, 0, 0.70)', 0x08090b],
    ['silk-light', '#f3f5fa', '#eaeef6', '#141625', 'rgba(17, 18, 29, 0.44)', 0xeaeef6],
    ['silk-dark', '#11121d', '#0c0d16', '#f2f3fa', 'rgba(6, 7, 14, 0.70)', 0x0c0d16],
    ['botanical-light', '#f3f0e8', '#e9e4d8', '#1f241f', 'rgba(22, 28, 23, 0.44)', 0xe9e4d8],
    ['botanical-dark', '#131714', '#0e120f', '#eff1ec', 'rgba(6, 10, 7, 0.68)', 0x0e120f],
    ['glass-light', '#eef3fa', 'rgba(242, 247, 254, 0.8)', '#0f172a', 'rgba(15, 23, 42, 0.36)', 0xf1f6fd],
    ['glass-dark', '#0d111a', 'rgba(15, 20, 32, 0.82)', '#f1f5ff', 'rgba(3, 6, 12, 0.80)', 0x0f131f],
  ];
  for (const [label, bg, chrome, fg, scrim, expected] of palettes) {
    for (const layers of [[], [scrim], [scrim, scrim], [scrim, 'rgba(6, 10, 18, 0.68)']]) {
      const result = compositeCaptionColors(bg, chrome, fg, layers);
      if (!layers.length) assert.equal(result.background, expected, label);
      const ratio = rgbContrastRatio(result.background, result.foreground);
      assert.ok(ratio >= 4.5, `${label} depth=${layers.length} contrast=${ratio}`);
    }
    if (label.endsWith('-dark')) {
      const [r, g, b] = [(expected >> 16) & 0xff, (expected >> 8) & 0xff, expected & 0xff];
      for (const op of [0.5, 0.25]) {
        const blended = `rgb(${Math.round(r * op + 255 * (1 - op))}, ${Math.round(g * op + 255 * (1 - op))}, ${Math.round(b * op + 255 * (1 - op))})`;
        const translucent = compositeCaptionColors(blended, 'transparent', fg, [], false);
        const ratio = rgbContrastRatio(translucent.background, translucent.foreground);
        assert.ok(ratio >= 4.5, `${label} html-opacity=${op} contrast=${ratio}`);
      }
    }
  }
});

test('Vite 入口隔离守卫拒绝顶层 await、内联业务模块、外部静态业务块及桌面 Mock 混入', async () => {
  const {parseAst} = await import('rollup/parseAst');
  const {verifyEntryIsolation} = await import('../vite.config.ts');

  const projectRoot = '/repo/SuWifi';
  const validBundle = {
    'assets/index.js': {
      type: 'chunk',
      isEntry: true,
      imports: ['assets/preload.js'],
      modules: {
        '/repo/SuWifi/index.html': {},
        '/repo/SuWifi/src/main.tsx': {},
        '/repo/SuWifi/src/styles/app.css': {},
      },
      code: 'void import("./boot.js").then(m => m.bootApp(document.getElementById("root")));',
    },
    'assets/preload.js': {
      type: 'chunk',
      isEntry: false,
      imports: [],
      modules: {'\0vite/preload-helper.js': {}},
      code: 'export function __vitePreload(fn) { return fn(); }',
    },
  };
  assert.doesNotThrow(() => verifyEntryIsolation(validBundle, {
    mode: 'desktop',
    projectRoot,
    parse: code => parseAst(code),
  }));

  // Negative 1: top-level await in entry module
  assert.throws(
    () => verifyEntryIsolation({
      'assets/index.js': {
        ...validBundle['assets/index.js'],
        imports: [],
        code: 'await new Promise(() => {});',
      },
    }, {mode: 'desktop', projectRoot, parse: code => parseAst(code)}),
    /顶层 await/,
  );

  // Negative 2: inlined extra business module inside entry chunk
  assert.throws(
    () => verifyEntryIsolation({
      'assets/index.js': {
        ...validBundle['assets/index.js'],
        imports: [],
        modules: {
          '/repo/SuWifi/src/main.tsx': {},
          '/repo/SuWifi/src/runtime/host.ts': {},
        },
      },
    }, {mode: 'desktop', projectRoot, parse: code => parseAst(code)}),
    /内联了非允许的业务或第三方模块/,
  );

  // Negative 3: arbitrary NUL-prefixed virtual business module inside entry chunk
  assert.throws(
    () => verifyEntryIsolation({
      'assets/index.js': {
        ...validBundle['assets/index.js'],
        imports: [],
        modules: {
          '/repo/SuWifi/src/main.tsx': {},
          '\0virtual:business': {},
        },
      },
    }, {mode: 'desktop', projectRoot, parse: code => parseAst(code)}),
    /内联了非允许的业务或第三方模块/,
  );

  // Negative 4: foreign /other/src/main.tsx outside projectRoot
  assert.throws(
    () => verifyEntryIsolation({
      'assets/index.js': {
        ...validBundle['assets/index.js'],
        imports: [],
        modules: {'/other-pkg/src/main.tsx': {}},
      },
    }, {mode: 'desktop', projectRoot, parse: code => parseAst(code)}),
    /内联了非允许的业务或第三方模块/,
  );

  // Negative 5: preload helper external chunk containing top-level await
  assert.throws(
    () => verifyEntryIsolation({
      ...validBundle,
      'assets/preload.js': {
        type: 'chunk',
        isEntry: false,
        imports: [],
        modules: {'\0vite/preload-helper.js': {}},
        code: 'await new Promise(() => {}); export function __vitePreload(fn) { return fn(); }',
      },
    }, {mode: 'desktop', projectRoot, parse: code => parseAst(code)}),
    /预加载辅助块.*顶层 await/,
  );

  // Negative 6: external static business chunk import
  assert.throws(
    () => verifyEntryIsolation({
      ...validBundle,
      'assets/preload.js': {
        type: 'chunk',
        isEntry: false,
        imports: [],
        modules: {'/repo/SuWifi/src/boot.tsx': {}},
        code: 'export const x = 1;',
      },
    }, {mode: 'desktop', projectRoot, parse: code => parseAst(code)}),
    /静态 JS 依赖/,
  );

  // Negative 7: desktop bundle containing mock runtime or scenario fixtures
  assert.throws(
    () => verifyEntryIsolation({
      ...validBundle,
      'assets/mock.js': {
        type: 'chunk',
        isEntry: false,
        imports: [],
        modules: {'/repo/SuWifi/src/runtime/mock.ts': {}},
        code: 'export const mock = true;',
      },
    }, {mode: 'desktop', projectRoot, parse: code => parseAst(code)}),
    /桌面产物包含模拟运行时或场景/,
  );

  // Negative 8 (Round-9 F-09): entry chunk containing only index.html without src/main.tsx bootstrap
  assert.throws(
    () => verifyEntryIsolation({
      'assets/index.js': {
        type: 'chunk',
        isEntry: true,
        imports: [],
        modules: {'/repo/SuWifi/index.html': {}},
        code: 'console.log("no bootstrap");',
      },
    }, {mode: 'desktop', projectRoot, parse: code => parseAst(code)}),
    /缺少无边框恢复引导模块/,
  );

  // Negative 9 (Round-9 F-09): entry chunk with empty modules map
  assert.throws(
    () => verifyEntryIsolation({
      'assets/index.js': {
        type: 'chunk',
        isEntry: true,
        imports: [],
        modules: {},
        code: 'console.log("empty modules");',
      },
    }, {mode: 'desktop', projectRoot, parse: code => parseAst(code)}),
    /缺少无边框恢复引导模块/,
  );

  // Negative 10–12 (Round-10 F-11): query-transformed src/main.tsx (?raw / ?url) or renderedLength <= 0 rejected
  for (const query of ['?raw', '?url']) {
    assert.throws(
      () => verifyEntryIsolation({
        'assets/index.js': {
          type: 'chunk',
          isEntry: true,
          imports: [],
          modules: {[`/repo/SuWifi/src/main.tsx${query}`]: {renderedLength: 64}},
          code: 'export default "raw";',
        },
      }, {mode: 'desktop', projectRoot, parse: code => parseAst(code)}),
      /非允许的业务或第三方模块/,
    );
  }
  assert.throws(
    () => verifyEntryIsolation({
      'assets/index.js': {
        type: 'chunk',
        isEntry: true,
        imports: [],
        modules: {'/repo/SuWifi/src/main.tsx': {renderedLength: 0}},
        code: 'console.log("tree-shaken bootstrap");',
      },
    }, {mode: 'desktop', projectRoot, parse: code => parseAst(code)}),
    /渲染体积为零/,
  );
});

test('初始探测拒绝/畸形快照恢复、首次挂起代次补刷、延迟空闲通知保留失败弹窗、在途关闭升级强制退出与隐藏退出失败显窗', async t => {
  const {createController} = await import('../src/state/controller.ts');
  const {ready} = await import('../src/state/selectors.ts');
  const {setLifecycleQueryTimeoutForTest} = await import('../src/runtime/host.ts');
  const {adapters, fixtureConfig, fixtureProfiles} = await import('../src/runtime/fixtures/scenarios.ts');

  const listeners = new Map<string, Set<(e: Event) => void>>();
  const mockWin = {
    __SUWIFI_NATIVE_DEPLOYING__: false,
    addEventListener(type: string, fn: (e: Event) => void) {
      const set = listeners.get(type) ?? new Set();
      set.add(fn);
      listeners.set(type, set);
    },
    removeEventListener(type: string, fn: (e: Event) => void) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(event: Event) {
      for (const fn of listeners.get(event.type) ?? []) fn(event);
      return true;
    },
  };
  Object.assign(globalThis, {window: mockWin});
  setLifecycleQueryTimeoutForTest(40);
  t.after(() => {
    setLifecycleQueryTimeoutForTest(1500);
    Reflect.deleteProperty(globalThis, 'window');
  });

  const adapter = adapters[0];
  const profiles = fixtureProfiles('installed', adapter.adapterGuid);
  let diskGen = '10';
  let restores = 0;

  const baseRuntime = (): import('../src/runtime/contracts.ts').SuWifiRuntime => ({
    readConfig: async () => {
      const snap = fixtureConfig('installed');
      snap.baseline = {kind: 'valid', generation: diskGen};
      return snap;
    },
    listAdapters: async () => [adapter],
    listProfiles: async () => profiles,
    readLink: async () => ({
      adapterGuid: adapter.adapterGuid,
      connected: true,
      profileName: profiles[0].name,
      ssid: profiles[0].ssid,
      quality: 85,
      addresses: [],
      gateways: [],
      radio: 'on',
    }),
    connectProfile: async () => { throw new Error('unused'); },
    scanSignals: async () => ({adapterGuid: adapter.adapterGuid, state: 'fresh', quality: {}, notice: ''}),
    probe: async () => ({online: true, scope: 'Internet', detail: 'ok'}),
    readStatus: async () => ({
      installed: true,
      running: true,
      automatic: true,
      validation: 'passed',
      target: 'reachable',
      targetScope: 'Internet',
      stateText: '联网正常',
      detail: '',
      stale: false,
      staleAfterSeconds: 180,
      hasLog: false,
    }),
    readDiagnostics: async () => ({source: 'status', text: '', truncated: false}),
    validateApply: async req => ({...req, commandLength: 64}),
    apply: async () => ({baseline: {kind: 'valid', generation: diskGen}, warnings: [], transactionId: 'a'.repeat(32)}),
    remove: async () => ({baseline: {kind: 'valid', generation: diskGen}, warnings: [], transactionId: 'b'.repeat(32)}),
    readUiPreferences: async () => ({preset: 'paper', mode: 'system', closeAction: 'tray'}),
    saveUiPreferences: async () => {},
    syncWindowFrame: async () => {},
    hideToTray: async () => {},
    restoreWindow: async () => { restores += 1; },
    destroyWindow: async () => {},
    cancel: async () => {},
    dispose() {},
  });

  // 1. Round-9 F-01: initial probe rejection (#1) + malformed snapshot (#2) still retries and discovers active deployment (#3):
  {
    const rt = baseRuntime();
    let calls = 0;
    let liveDeploy = true;
    rt.readLifecycleState = async () => {
      calls += 1;
      if (calls === 1) throw new Error('模拟首次读取瞬断');
      if (calls === 2) return {deploying: 'malformed' as unknown as boolean};
      return {deploying: liveDeploy};
    };
    let s!: ReturnType<typeof import('../src/state/reducer.ts').initialState>;
    const ctl = createController(rt, next => { s = next; }, undefined, 'tray');
    t.after(() => ctl.dispose());
    await ctl.start();
    await new Promise(r => setTimeout(r, 720));
    assert.equal(s.inheritedDeploying, true);
    assert.equal(ready(s), false);
    liveDeploy = false;
    diskGen = '11';
    mockWin.dispatchEvent(new Event('focus'));
    await new Promise(r => setTimeout(r, 40));
    assert.equal(s.inheritedDeploying, false);
    assert.deepEqual(s.baseline, {kind: 'valid', generation: '11'});
    ctl.dispose();
  }

  // 2. Round-9 F-02: first lifecycle read (#1) hangs and times out while generation '11' loads; deployment finishes
  //    at generation '12' with NO native events; retry (#2) returns deploying=false -> controller reconciles generation '12'!
  {
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    const rt = baseRuntime();
    let calls = 0;
    diskGen = '11';
    rt.readLifecycleState = () => {
      calls += 1;
      if (calls === 1) {
        return new Promise(() => {
          setTimeout(() => { diskGen = '12'; }, 10);
        });
      }
      return Promise.resolve({deploying: false});
    };
    let s!: ReturnType<typeof import('../src/state/reducer.ts').initialState>;
    const ctl = createController(rt, next => { s = next; }, undefined, 'tray');
    t.after(() => ctl.dispose());
    await ctl.start();
    await new Promise(r => setTimeout(r, 340));
    assert.ok(calls >= 2);
    assert.equal(s.inheritedDeploying, false);
    assert.deepEqual(s.baseline, {kind: 'valid', generation: '12'});
    ctl.dispose();
  }

  // 3. Round-9 F-03: delayed suwifi://native-deploying(false) arriving AFTER failed validateApply, apply, remove,
  //    and UAC 1223 cancellation never dismisses the failure dialog or cancellation notice!
  {
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    const rt = baseRuntime();
    let s!: ReturnType<typeof import('../src/state/reducer.ts').initialState>;
    const ctl = createController(rt, next => { s = next; }, undefined, 'exit');
    t.after(() => ctl.dispose());
    await ctl.start();
    await new Promise(r => setTimeout(r, 10));

    // (a) validateApply failure + delayed idle event
    rt.validateApply = async () => {
      throw {kind: 'invalidSettings', message: '校验阶段失败'};
    };
    await ctl.requestApply();
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
    await new Promise(r => setTimeout(r, 25));
    assert.equal(s.dialog?.kind, 'failure');
    assert.equal((s.dialog as Extract<typeof s.dialog, {kind: 'failure'}>).error.message, '校验阶段失败');
    ctl.closeDialog();
    rt.validateApply = async req => ({...req, commandLength: 64});

    // (b) apply failure with transactionId + delayed idle event
    const txId = 'c'.repeat(32);
    rt.apply = async () => {
      throw {kind: 'deployFailed', transactionId: txId, message: '服务部署事务失败'};
    };
    await ctl.requestApply();
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
    await new Promise(r => setTimeout(r, 25));
    assert.equal(s.dialog?.kind, 'failure');
    assert.equal((s.dialog as Extract<typeof s.dialog, {kind: 'failure'}>).error.transactionId, txId);
    ctl.closeDialog();

    // (c) remove failure + delayed idle event
    rt.remove = async () => {
      throw {kind: 'removeFailed', transactionId: 'd'.repeat(32), message: '服务卸载事务失败'};
    };
    ctl.requestRemove();
    await ctl.confirm();
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
    await new Promise(r => setTimeout(r, 25));
    assert.equal(s.dialog?.kind, 'failure');
    assert.equal((s.dialog as Extract<typeof s.dialog, {kind: 'failure'}>).error.message, '服务卸载事务失败');
    ctl.closeDialog();

    // (d) UAC 1223 cancellation + delayed idle event
    rt.remove = async () => {
      throw {kind: 'cancelled', win32Code: 1223, message: '用户取消提权'};
    };
    ctl.requestRemove();
    await ctl.confirm();
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
    await new Promise(r => setTimeout(r, 25));
    assert.equal(s.dialog, null);
    assert.equal(s.hint?.message, '已取消授权，草稿已保留。');
    ctl.dispose();
  }

  // 4. Round-9 F-04 & F-07:
  //    (a) F-04: explicit tray Quit arriving while an ordinary close_window is already in flight upgrades forceExit
  //        for both ongoing and expired busy responses (restoring and prompting instead of auto-retrying);
  //    (b) F-07: failed clean tray Quit on a hidden window restores the window and displays windowError, succeeding on retry.
  {
    for (const expired of [false, true]) {
      mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
      const rt = baseRuntime();
      let rejectPendingClose!: (err: unknown) => void;
      let closeCount = 0;
      const beforeRestores = restores;
      rt.destroyWindow = () => {
        closeCount += 1;
        return new Promise<void>((_, rej) => {
          rejectPendingClose = rej;
        });
      };
      let s!: ReturnType<typeof import('../src/state/reducer.ts').initialState>;
      const ctl = createController(rt, next => { s = next; }, undefined, 'exit');
      t.after(() => ctl.dispose());
      await ctl.start();
      await new Promise(r => setTimeout(r, 10));

      // Start ordinary close (closingWindow === true), then deliver explicit tray Quit (preventClose(true)):
      ctl.preventClose(false);
      await new Promise(r => setTimeout(r, 0));
      assert.equal(s.closingWindow, true);
      mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: true}));
      ctl.preventClose(true);
      if (expired) {
        mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
      }
      rejectPendingClose({kind: 'busy', message: '重叠关闭忙碌'});
      await new Promise(r => setTimeout(r, 25));
      assert.equal(closeCount, 1, `overlapping Quit must not auto-retry (expired=${expired})`);
      assert.equal(restores, beforeRestores + 1, `overlapping Quit must restore (expired=${expired})`);
      assert.equal(s.closeIntent, 'confirm');
      if (!expired) {
        mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
        await new Promise(r => setTimeout(r, 25));
        assert.equal(closeCount, 1);
        assert.equal(s.closeIntent, 'confirm');
      }
      ctl.dispose();
    }

    // F-07: clean hidden window Quit fails with non-busy window error -> restores window & shows error -> retry succeeds!
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    const rt = baseRuntime();
    let failOnce = true;
    let destroyed = false;
    const beforeRestores = restores;
    rt.destroyWindow = async () => {
      if (failOnce) {
        failOnce = false;
        throw {kind: 'window', message: '隐藏态退出失败'};
      }
      destroyed = true;
    };
    let s!: ReturnType<typeof import('../src/state/reducer.ts').initialState>;
    const ctl = createController(rt, next => { s = next; }, undefined, 'tray');
    t.after(() => ctl.dispose());
    await ctl.start();
    await new Promise(r => setTimeout(r, 10));

    ctl.preventClose(false);
    await new Promise(r => setTimeout(r, 5));
    assert.equal(s.inTray, true);

    ctl.preventClose(true);
    await new Promise(r => setTimeout(r, 15));
    assert.equal(restores, beforeRestores + 1, 'failed clean tray Quit must restore hidden window');
    assert.equal(s.inTray, false);
    assert.equal(s.hint?.windowError, true);
    assert.equal(s.hint?.message, '隐藏态退出失败');
    assert.equal(destroyed, false);

    ctl.preventClose(true);
    await new Promise(r => setTimeout(r, 10));
    assert.equal(destroyed, true);
    ctl.dispose();
  }

  // 5. Round-10 F-01: write-before-dispatch order from commands.rs (__SUWIFI_NATIVE_DEPLOYING__ = false before
  //    dispatching detail=false) right after a quick local deploy must NOT consume a local echo credit or leave
  //    inheritedDeploying stuck true!
  {
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    const rt = baseRuntime();
    let s!: ReturnType<typeof import('../src/state/reducer.ts').initialState>;
    const ctl = createController(rt, next => { s = next; }, undefined, 'exit');
    t.after(() => ctl.dispose());
    await ctl.start();
    await new Promise(r => setTimeout(r, 15));

    ctl.requestRemove();
    await ctl.confirm();
    assert.equal(s.deploying, false);
    assert.equal(s.inheritedDeploying, false);

    // Exact native sync_native_deploying order: set property FIRST, then dispatch CustomEvent:
    diskGen = '13';
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = true;
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: true}));
    assert.equal(s.inheritedDeploying, true);
    assert.equal(ready(s), false);

    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
    await new Promise(r => setTimeout(r, 30));
    assert.equal(s.inheritedDeploying, false);
    assert.equal(ready(s), true);
    assert.deepEqual(s.baseline, {kind: 'valid', generation: '13'});
    ctl.dispose();
  }

  // 6. Round-10 F-02:
  //    (a) local remove rejected with {kind: 'busy'} latches inheritedDeploying=true and reconciles when external finishes;
  //    (b) initial probe resolving {deploying: true} while local deploy is active retains unresolvedBusyDuringLocal
  //        even if local deploy rejects with UAC cancel (1223), unlocking once external deploy completes.
  {
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    const rt = baseRuntime();
    let externalBusy = true;
    let releaseInitialProbe!: () => void;
    let firstCall = true;
    rt.readLifecycleState = async () => {
      if (firstCall) {
        firstCall = false;
        await new Promise<void>(res => { releaseInitialProbe = res; });
      }
      return {deploying: externalBusy};
    };
    rt.remove = async () => {
      throw {kind: 'busy', message: '其他部署事务正在执行'};
    };
    let s!: ReturnType<typeof import('../src/state/reducer.ts').initialState>;
    const ctl = createController(rt, next => { s = next; }, undefined, 'exit');
    t.after(() => ctl.dispose());
    await ctl.start();
    await new Promise(r => setTimeout(r, 10));
    ctl.requestRemove();
    assert.equal(s.dialog?.kind, 'remove');
    const pendingRemove = ctl.confirm();
    releaseInitialProbe();
    await pendingRemove;
    await new Promise(r => setTimeout(r, 5));
    assert.equal(s.inheritedDeploying, true);
    assert.equal(ready(s), false);
    externalBusy = false;
    diskGen = '14';
    mockWin.dispatchEvent(new Event('focus'));
    await new Promise(r => setTimeout(r, 35));
    assert.equal(s.inheritedDeploying, false);
    assert.deepEqual(s.baseline, {kind: 'valid', generation: '14'});
    ctl.dispose();
  }
  {
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    const rt = baseRuntime();
    let externalBusy = true;
    let releaseInitialProbe!: () => void;
    let releaseRemove!: () => void;
    let firstCall = true;
    rt.readLifecycleState = async () => {
      if (firstCall) {
        firstCall = false;
        await new Promise<void>(res => { releaseInitialProbe = res; });
      }
      return {deploying: externalBusy};
    };
    rt.remove = async () => {
      await new Promise<void>(res => { releaseRemove = res; });
      throw {kind: 'cancelled', win32Code: 1223, message: '用户取消提权'};
    };
    let s!: ReturnType<typeof import('../src/state/reducer.ts').initialState>;
    const ctl = createController(rt, next => { s = next; }, undefined, 'exit');
    t.after(() => ctl.dispose());
    await ctl.start();
    await new Promise(r => setTimeout(r, 10));
    ctl.requestRemove();
    assert.equal(s.dialog?.kind, 'remove');
    const pendingRemove = ctl.confirm();
    await new Promise(r => setTimeout(r, 5));
    releaseInitialProbe();
    await new Promise(r => setTimeout(r, 10));
    releaseRemove();
    await pendingRemove;
    assert.equal(s.inheritedDeploying, true);
    externalBusy = false;
    diskGen = '15';
    mockWin.dispatchEvent(new Event('focus'));
    await new Promise(r => setTimeout(r, 35));
    assert.equal(s.inheritedDeploying, false);
    assert.deepEqual(s.baseline, {kind: 'valid', generation: '15'});
    ctl.dispose();
  }

  // 7. Round-10 F-03: focus event superseding an unresolved in-flight initial probe sets initialProbeUncertain=true,
  //    reconciling silently advanced disk generation when the replacement probe returns {deploying: false}.
  {
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    const rt = baseRuntime();
    let calls = 0;
    diskGen = '15';
    rt.readLifecycleState = () => {
      calls += 1;
      if (calls === 1) return new Promise(() => {});
      return Promise.resolve({deploying: false});
    };
    let s!: ReturnType<typeof import('../src/state/reducer.ts').initialState>;
    const ctl = createController(rt, next => { s = next; }, undefined, 'exit');
    t.after(() => ctl.dispose());
    await ctl.start();
    await new Promise(r => setTimeout(r, 10));
    diskGen = '16';
    mockWin.dispatchEvent(new Event('focus'));
    await new Promise(r => setTimeout(r, 35));
    assert.ok(calls >= 2);
    assert.equal(s.inheritedDeploying, false);
    assert.deepEqual(s.baseline, {kind: 'valid', generation: '16'});
    ctl.dispose();
  }

  // 8. Round-10 F-04: local UAC prompt taking >2500ms mints echo credit on COMPLETION (not start), so a trailing
  //    idle echo after reopening the remove dialog never dismisses the dialog; and a genuine external deploy
  //    completion with unchanged baseline also preserves an open remove confirmation dialog.
  {
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    const rt = baseRuntime();
    let configReads = 0;
    const origReadConfig = rt.readConfig;
    rt.readConfig = async req => {
      configReads += 1;
      return origReadConfig(req);
    };
    rt.remove = async () => {
      await new Promise(r => setTimeout(r, 2550));
      throw {kind: 'cancelled', win32Code: 1223, message: '用户取消提权'};
    };
    let s!: ReturnType<typeof import('../src/state/reducer.ts').initialState>;
    const ctl = createController(rt, next => { s = next; }, undefined, 'exit');
    t.after(() => ctl.dispose());
    await ctl.start();
    await new Promise(r => setTimeout(r, 15));

    ctl.requestRemove();
    await ctl.confirm();
    assert.equal(s.hint?.message, '已取消授权，草稿已保留。');
    const readsBeforeEcho = configReads;
    ctl.requestRemove();
    assert.equal(s.dialog?.kind, 'remove');

    // Trailing local idle echo arrives after the >2.5s UAC cancel and reopened remove dialog:
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
    await new Promise(r => setTimeout(r, 25));
    assert.equal(configReads, readsBeforeEcho, 'completion-minted echo credit must absorb trailing local false');
    assert.equal(s.dialog?.kind, 'remove');

    // Even if a genuine external true -> false cycle reconciles while baseline is unchanged, remove dialog stays open:
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = true;
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: true}));
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
    await new Promise(r => setTimeout(r, 35));
    assert.ok(configReads > readsBeforeEcho);
    assert.equal(s.dialog?.kind, 'remove');
    ctl.dispose();
  }

  // 9. Round-10 F-05: failed explicit tray Quit while hideToTray is still pending (s.inTray === false) unconditionally
  //    calls restoreWindow() and invalidates the pending hide sequence so late resolution never flips inTray back true.
  {
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    const rt = baseRuntime();
    let resolveHide!: () => void;
    rt.hideToTray = () => new Promise<void>(res => { resolveHide = res; });
    rt.destroyWindow = async () => {
      throw {kind: 'window', message: '挂起隐藏期间退出失败'};
    };
    const beforeRestores = restores;
    let s!: ReturnType<typeof import('../src/state/reducer.ts').initialState>;
    const ctl = createController(rt, next => { s = next; }, undefined, 'tray');
    t.after(() => ctl.dispose());
    await ctl.start();
    await new Promise(r => setTimeout(r, 10));

    ctl.preventClose(false);
    assert.equal(s.inTray, false);
    ctl.preventClose(true);
    await new Promise(r => setTimeout(r, 20));
    assert.equal(restores, beforeRestores + 1, 'failed explicit Quit must restore even when inTray was still false');
    assert.equal(s.hint?.windowError, true);
    resolveHide();
    await new Promise(r => setTimeout(r, 10));
    assert.equal(s.inTray, false, 'superseded hideToTray must not mark window inTray after restore');
    ctl.dispose();
  }

  // 10. Round-11 F-01: confirming an open apply confirmation while background reconciliation refresh is in flight
  //     is rejected without deadlocking settlingTask or leaving refreshing stuck true; once refresh completes with
  //     unchanged baseline, confirmation succeeds cleanly.
  {
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    const rt = baseRuntime();
    diskGen = '20';
    let lifecycleCalls = 0;
    rt.readLifecycleState = () => {
      lifecycleCalls += 1;
      if (lifecycleCalls === 1) return new Promise(() => {});
      return Promise.resolve({deploying: false});
    };
    let holdReconcileConfig = false;
    let releaseReconcileConfig!: () => void;
    const origReadConfig = rt.readConfig;
    rt.readConfig = async req => {
      if (holdReconcileConfig) {
        holdReconcileConfig = false;
        await new Promise<void>(res => { releaseReconcileConfig = res; });
      }
      return origReadConfig(req);
    };
    let validateCalls = 0;
    rt.validateApply = async req => {
      validateCalls += 1;
      return {...req, commandLength: 64};
    };
    let s!: ReturnType<typeof import('../src/state/reducer.ts').initialState>;
    const ctl = createController(rt, next => { s = next; }, undefined, 'exit');
    t.after(() => ctl.dispose());
    await ctl.start();
    await new Promise(r => setTimeout(r, 15));

    const openRow = s.drafts.get(adapter.adapterGuid)!.rows.find(r => r.profile.open)!;
    ctl.toggle(openRow.rowId);
    ctl.requestApply();
    assert.equal(s.dialog?.kind, 'apply');

    holdReconcileConfig = true;
    mockWin.dispatchEvent(new Event('focus'));
    await new Promise(r => setTimeout(r, 15));
    assert.equal(s.refreshing, true);
    assert.equal(s.dialog?.kind, 'apply');

    // Attempt confirm during in-flight background refresh: must NOT start deploy or deadlock settlingTask!
    await ctl.confirm();
    assert.equal(validateCalls, 0);
    assert.equal(s.dialog?.kind, 'apply');

    releaseReconcileConfig();
    await new Promise(r => setTimeout(r, 30));
    assert.equal(s.refreshing, false);
    assert.equal(ready(s), true);
    assert.equal(s.dialog?.kind, 'apply');

    await ctl.confirm();
    assert.equal(validateCalls, 1);
    assert.equal(s.refreshing, false);
    assert.equal(ready(s), true);
    ctl.dispose();
  }

  // 11. Round-11 F-02: inherited deployment completion arriving while local validateApply is pending (and before
  //     validateApply rejects with a non-busy error) is NOT swallowed while state.deploying is still true —
  //     reconciliation rereads the new disk generation while preserving the failure dialog.
  {
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    const rt = baseRuntime();
    diskGen = '20';
    let releaseInitialProbe!: () => void;
    let firstProbe = true;
    rt.readLifecycleState = async () => {
      if (firstProbe) {
        firstProbe = false;
        await new Promise<void>(res => { releaseInitialProbe = res; });
        return {deploying: true};
      }
      return {deploying: false};
    };
    let rejectValidate!: (err: unknown) => void;
    rt.validateApply = () => new Promise((_, rej) => { rejectValidate = rej; });
    let configReads = 0;
    const origReadConfig = rt.readConfig;
    rt.readConfig = async req => {
      configReads += 1;
      return origReadConfig(req);
    };
    let s!: ReturnType<typeof import('../src/state/reducer.ts').initialState>;
    const ctl = createController(rt, next => { s = next; }, undefined, 'exit');
    t.after(() => ctl.dispose());
    await ctl.start();
    await new Promise(r => setTimeout(r, 10));
    assert.equal(configReads, 1);

    const applyPromise = ctl.requestApply();
    await new Promise(r => setTimeout(r, 5));
    releaseInitialProbe();
    await new Promise(r => setTimeout(r, 5));
    diskGen = '21';
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
    rejectValidate({kind: 'invalidSettings', message: '本地校验被拒'});
    await applyPromise;
    await new Promise(r => setTimeout(r, 35));

    assert.equal(s.dialog?.kind, 'failure');
    assert.ok(configReads >= 2, 'must reread config after external completion');
    assert.deepEqual(s.baseline, {kind: 'valid', generation: '21'});
    ctl.dispose();
  }

  // 12. Round-11 F-03: an in-flight readLifecycleState query started BEFORE a busy close rejection cannot clear
  //     the newer busy latch when it later resolves {deploying: false}.
  {
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    const rt = baseRuntime();
    let resolveStaleProbe!: (snap: {deploying: boolean}) => void;
    let probeCalls = 0;
    let liveBusy = true;
    rt.readLifecycleState = () => {
      probeCalls += 1;
      if (probeCalls === 1) {
        return new Promise<{deploying: boolean}>(res => { resolveStaleProbe = res; });
      }
      return Promise.resolve({deploying: liveBusy});
    };
    rt.destroyWindow = async () => {
      if (liveBusy) throw {kind: 'busy', message: '关闭门禁忙碌'};
    };
    let s!: ReturnType<typeof import('../src/state/reducer.ts').initialState>;
    const ctl = createController(rt, next => { s = next; }, undefined, 'exit');
    t.after(() => ctl.dispose());
    await ctl.start();
    await new Promise(r => setTimeout(r, 10));

    ctl.preventClose(true);
    await new Promise(r => setTimeout(r, 10));
    assert.equal(s.inheritedDeploying, true);
    assert.equal(s.closeIntent, 'confirm');

    // Resolve the stale pre-rejection query with deploying=false while native host is STILL busy:
    resolveStaleProbe({deploying: false});
    await new Promise(r => setTimeout(r, 20));
    ctl.cancelClose();
    assert.equal(s.inheritedDeploying, true, 'stale pre-rejection idle snapshot must not clear busy latch');
    assert.equal(ready(s), false);

    // Wait past the first 200ms post-rejection recheck while liveBusy=true, then release liveBusy=false:
    await new Promise(r => setTimeout(r, 230));
    assert.ok(probeCalls >= 2, 'fresh post-rejection lifecycle recheck must run');
    assert.equal(s.inheritedDeploying, true);
    liveBusy = false;
    mockWin.dispatchEvent(new Event('focus'));
    await new Promise(r => setTimeout(r, 30));
    assert.equal(s.inheritedDeploying, false);
    assert.equal(ready(s), true);
    ctl.dispose();
  }

  // 13. Round-11 F-04 & F-06:
  //     - F-04: background reconciliation that cleanly reloads a new disk baseline ('21' -> '22') dismisses an
  //       obsolete baseline-bound remove confirmation dialog instead of letting confirm() hit an avoidable conflict.
  //     - F-06: background reconciliation preserves an open diagnostics drawer (including an in-flight readDiagnostics).
  {
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    const rt = baseRuntime();
    diskGen = '21';
    let appliedBaseline: unknown = null;
    rt.remove = async req => {
      appliedBaseline = req.baseline;
      if (req.baseline.kind !== 'valid' || req.baseline.generation !== diskGen) {
        throw {kind: 'conflict', message: '基线冲突'};
      }
      return {baseline: {kind: 'valid', generation: diskGen}, warnings: [], transactionId: 'e'.repeat(32)};
    };
    let s!: ReturnType<typeof import('../src/state/reducer.ts').initialState>;
    const ctl = createController(rt, next => { s = next; }, undefined, 'exit');
    t.after(() => ctl.dispose());
    await ctl.start();
    await new Promise(r => setTimeout(r, 15));

    ctl.requestRemove();
    assert.equal(s.dialog?.kind, 'remove');
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = true;
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: true}));
    diskGen = '22';
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
    await new Promise(r => setTimeout(r, 35));

    assert.deepEqual(s.baseline, {kind: 'valid', generation: '22'});
    assert.equal(s.externalChange, false);
    assert.equal(s.dialog, null, 'stale baseline-bound remove dialog must close when baseline advances');

    ctl.requestRemove();
    await ctl.confirm();
    assert.deepEqual(appliedBaseline, {kind: 'valid', generation: '22'});
    assert.equal(s.externalChange, false);
    ctl.dispose();
  }
  {
    // F-06: open diagnostics('events') with held readDiagnostics across an external true -> false reconciliation:
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    const rt = baseRuntime();
    let resolveDiag!: (res: {source: 'events'; text: string; truncated: boolean}) => void;
    rt.readDiagnostics = () => new Promise(res => { resolveDiag = res; });
    let s!: ReturnType<typeof import('../src/state/reducer.ts').initialState>;
    const ctl = createController(rt, next => { s = next; }, undefined, 'exit');
    t.after(() => ctl.dispose());
    await ctl.start();
    await new Promise(r => setTimeout(r, 15));

    const diagTask = ctl.diagnostics({source: 'events'});
    assert.equal(s.dialog?.kind, 'diagnostics');
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = true;
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: true}));
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
    await new Promise(r => setTimeout(r, 35));
    assert.equal(s.dialog?.kind, 'diagnostics', 'diagnostics drawer must stay open across inherited refresh');
    resolveDiag({source: 'events', text: '守护运行日志样例', truncated: false});
    await diagTask;
    assert.equal(s.dialog?.kind, 'diagnostics');
    assert.equal((s.dialog as Extract<typeof s.dialog, {kind: 'diagnostics'}>).result?.text, '守护运行日志样例');
    ctl.dispose();
  }

  // 14. Round-12 F-01: during local validateApply, initial probe resolves {deploying: true} (unresolvedBusyDuringLocal)
  //     and the automatic 200ms query resolves {deploying: false} before validateApply rejects with an offline error
  //     and a delayed native idle event arrives — epoch still advances and reconciles the new disk generation.
  {
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    const rt = baseRuntime();
    diskGen = '30';
    let releaseInitialProbe!: () => void;
    let probeCalls = 0;
    rt.readLifecycleState = async () => {
      probeCalls += 1;
      if (probeCalls === 1) {
        await new Promise<void>(res => { releaseInitialProbe = res; });
        return {deploying: true};
      }
      return {deploying: false};
    };
    let rejectValidate!: (err: unknown) => void;
    rt.validateApply = () => new Promise((_, rej) => { rejectValidate = rej; });
    let configReads = 0;
    const origReadConfig = rt.readConfig;
    rt.readConfig = async req => {
      configReads += 1;
      return origReadConfig(req);
    };
    let s!: ReturnType<typeof import('../src/state/reducer.ts').initialState>;
    const ctl = createController(rt, next => { s = next; }, undefined, 'exit');
    t.after(() => ctl.dispose());
    await ctl.start();
    await new Promise(r => setTimeout(r, 10));
    assert.equal(configReads, 1);

    const applyTask = ctl.requestApply();
    await new Promise(r => setTimeout(r, 5));
    releaseInitialProbe();
    diskGen = '31';
    // Wait past the automatic 200ms recheck so query #2 resolves {deploying: false} while validateApply is still held:
    await new Promise(r => setTimeout(r, 240));
    assert.ok(probeCalls >= 2);
    rejectValidate({kind: 'offline', message: '校验期间网卡离线'});
    await applyTask;
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
    await new Promise(r => setTimeout(r, 35));

    assert.equal(s.dialog?.kind, 'failure');
    assert.ok(configReads >= 2, 'idle lifecycle query after unresolvedBusyDuringLocal must trigger config reread');
    assert.deepEqual(s.baseline, {kind: 'valid', generation: '31'});
    ctl.dispose();
  }

  // 15. Round-12 F-02: epoch-only reconciliation (interrupted initial probe -> idle) keeps s.reconciling=true and
  //     blocks remove confirmation until read_status completes (even after list_profiles already cleared refreshing),
  //     then atomically dismisses the obsolete remove dialog when service is no longer installed.
  {
    const {canRemove} = await import('../src/state/selectors.ts');
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    const rt = baseRuntime();
    diskGen = '31';
    let probeCalls = 0;
    rt.readLifecycleState = () => {
      probeCalls += 1;
      if (probeCalls === 1) return new Promise(() => {});
      return Promise.resolve({deploying: false});
    };
    let holdStatus = false;
    let releaseStatus!: () => void;
    let serviceInstalled = true;
    const origStatus = rt.readStatus;
    rt.readStatus = async req => {
      if (holdStatus) {
        await new Promise<void>(res => { releaseStatus = res; });
      }
      const snap = await origStatus(req);
      return {...snap, installed: serviceInstalled, running: serviceInstalled};
    };
    const cancelledJobs: string[] = [];
    rt.cancel = async ticket => { cancelledJobs.push(ticket.job); };
    let removeCalls = 0;
    rt.remove = async () => {
      removeCalls += 1;
      return {baseline: {kind: 'valid', generation: diskGen}, warnings: [], transactionId: 'f'.repeat(32)};
    };
    let s!: ReturnType<typeof import('../src/state/reducer.ts').initialState>;
    const ctl = createController(rt, next => { s = next; }, undefined, 'exit');
    t.after(() => ctl.dispose());
    await ctl.start();
    await new Promise(r => setTimeout(r, 15));

    ctl.requestRemove();
    assert.equal(s.dialog?.kind, 'remove');
    serviceInstalled = false;
    holdStatus = true;
    mockWin.dispatchEvent(new Event('focus'));
    await new Promise(r => setTimeout(r, 25));

    // listProfiles has already completed (s.refreshing === false), while readStatus is still held:
    assert.equal(s.refreshing, false);
    assert.equal(s.reconciling, true);
    assert.equal(canRemove(s), false);
    await ctl.confirm();
    assert.equal(removeCalls, 0, 'confirm must be blocked while reconciliation awaits readStatus');
    assert.equal(cancelledJobs.includes('status'), false, 'status read must not be cancelled');

    holdStatus = false;
    releaseStatus();
    await new Promise(r => setTimeout(r, 25));
    assert.equal(s.reconciling, false);
    assert.equal(s.dialog, null, 'remove dialog must auto-close once readStatus reports installed=false');
    assert.equal(removeCalls, 0);
    ctl.dispose();
  }

  // 16. Round-12 F-03: readConfig timeout during inherited reconciliation sets readFailed=true without advancing
  //     lastReconciledDeployEpoch or auto-destroying a deferred close, and bounded retry ingests the new generation.
  {
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    const rt = baseRuntime();
    diskGen = '31';
    let nowMs = 1000;
    const timers = new Map<number, {due: number; fn: () => void}>();
    let timerSeq = 1;
    const fakeClock: import('../src/runtime/scheduler.ts').Clock = {
      now: () => nowMs,
      every: () => () => {},
      after(ms, fn) {
        const id = timerSeq++;
        timers.set(id, {due: nowMs + ms, fn});
        return () => { timers.delete(id); };
      },
    };
    const advanceClock = async (ms: number) => {
      nowMs += ms;
      for (const [id, entry] of [...timers.entries()]) {
        if (entry.due <= nowMs) {
          timers.delete(id);
          entry.fn();
        }
      }
      await new Promise(r => setTimeout(r, 20));
    };

    let hangConfigOnce = false;
    let destroyCalls = 0;
    const origReadConfig = rt.readConfig;
    rt.readConfig = req => {
      if (hangConfigOnce) {
        hangConfigOnce = false;
        return new Promise(() => {});
      }
      return origReadConfig(req);
    };
    rt.destroyWindow = async () => { destroyCalls += 1; };

    let s!: ReturnType<typeof import('../src/state/reducer.ts').initialState>;
    const ctl = createController(rt, next => { s = next; }, fakeClock, 'exit');
    t.after(() => ctl.dispose());
    await ctl.start();
    await new Promise(r => setTimeout(r, 15));

    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = true;
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: true}));
    ctl.preventClose(false);
    assert.equal(s.closeIntent, 'deferred');
    diskGen = '32';
    hangConfigOnce = true;
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
    await new Promise(r => setTimeout(r, 15));

    // Expire the 9000ms timedRead deadline on readConfig:
    await advanceClock(9100);
    assert.equal(s.readFailed, true);
    assert.equal(s.inheritedDeploying, false);
    assert.equal(s.reconciling, false);
    assert.equal(s.closeIntent, 'idle', 'deferred close must not auto-destroy when config read timed out');
    assert.equal(destroyCalls, 0);
    assert.deepEqual(s.baseline, {kind: 'valid', generation: '31'});

    // Bounded 1000ms reconciliation retry runs and ingests generation '32':
    await advanceClock(1100);
    assert.equal(s.readFailed, false);
    assert.deepEqual(s.baseline, {kind: 'valid', generation: '32'});
    ctl.dispose();
  }

  // 17. Round-12 F-04: inherited refresh invalidates an open connect confirmation dialog both when the adapter
  //     becomes offline (listAdapters -> []) and when fresh readLink reports the target is already connected.
  {
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    const rt = baseRuntime();
    let onlineAdapters = [adapter];
    let connectedProfile = profiles[0];
    rt.listAdapters = async () => onlineAdapters;
    rt.readLink = async () => ({
      adapterGuid: adapter.adapterGuid,
      connected: true,
      profileName: connectedProfile.name,
      ssid: connectedProfile.ssid,
      ssidHex: connectedProfile.ssidHex,
      quality: 88,
      addresses: [],
      gateways: [],
      radio: 'on',
    });

    let s!: ReturnType<typeof import('../src/state/reducer.ts').initialState>;
    const activeDialog = () => s.dialog;
    const ctl = createController(rt, next => { s = next; }, undefined, 'exit');
    t.after(() => ctl.dispose());
    await ctl.start();
    await new Promise(r => setTimeout(r, 15));

    const openRow = s.drafts.get(adapter.adapterGuid)!.rows.find(r => r.profile.open)!;
    ctl.connectProfile(openRow.rowId);
    assert.equal(activeDialog()?.kind, 'connect');

    // (a) Adapter goes offline during inherited reconciliation -> connect dialog closes:
    onlineAdapters = [];
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = true;
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: true}));
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
    await new Promise(r => setTimeout(r, 35));
    assert.equal(ready(s), false);
    assert.equal(activeDialog(), null, 'connect dialog must close when adapter goes offline');

    // (b) Adapter comes back online; open connect dialog again; target becomes current connection during reconciliation:
    onlineAdapters = [adapter];
    await ctl.refresh();
    await new Promise(r => setTimeout(r, 15));
    const openRow2 = s.drafts.get(adapter.adapterGuid)!.rows.find(r => r.profile.open)!;
    ctl.connectProfile(openRow2.rowId);
    assert.equal(activeDialog()?.kind, 'connect');

    connectedProfile = openRow2.profile;
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = true;
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: true}));
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
    await new Promise(r => setTimeout(r, 35));
    assert.equal(activeDialog(), null, 'connect dialog must close when fresh link poll shows target already connected');
    ctl.dispose();
  }

  // 18. Round-13 F-01: epoch-only reconciliation (interrupted initial probe -> idle) awaits an already-in-flight
  //     readLink started by select() before clearing s.reconciling, blocking confirm() and dismissing the stale
  //     open-network connect dialog once the held readLink reports the target is already connected.
  {
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    const rt = baseRuntime();
    let probeCalls = 0;
    rt.readLifecycleState = () => {
      probeCalls += 1;
      if (probeCalls === 1) return new Promise(() => {});
      return Promise.resolve({deploying: false});
    };
    let holdLink = false;
    let releaseLink!: () => void;
    let connectedProfile = profiles[0];
    rt.readLink = async () => {
      if (holdLink) {
        await new Promise<void>(res => { releaseLink = res; });
      }
      return {
        adapterGuid: adapter.adapterGuid,
        connected: true,
        profileName: connectedProfile.name,
        ssid: connectedProfile.ssid,
        ssidHex: connectedProfile.ssidHex,
        quality: 89,
        addresses: [],
        gateways: [],
        radio: 'on',
      };
    };
    const cancelledJobs: string[] = [];
    rt.cancel = async ticket => { cancelledJobs.push(ticket.job); };
    let connectCalls = 0;
    rt.connectProfile = async () => {
      connectCalls += 1;
      throw new Error('should not connect');
    };
    let s!: ReturnType<typeof import('../src/state/reducer.ts').initialState>;
    const activeDialog = () => s.dialog;
    const ctl = createController(rt, next => { s = next; }, undefined, 'exit');
    t.after(() => ctl.dispose());
    await ctl.start();
    await new Promise(r => setTimeout(r, 15));

    const openRow = s.drafts.get(adapter.adapterGuid)!.rows.find(r => r.profile.open)!;
    ctl.connectProfile(openRow.rowId);
    assert.equal(activeDialog()?.kind, 'connect');

    connectedProfile = openRow.profile;
    holdLink = true;
    mockWin.dispatchEvent(new Event('focus'));
    await new Promise(r => setTimeout(r, 25));

    assert.equal(s.refreshing, false);
    assert.equal(s.reconciling, true, 'reconciling must stay true while select()-initiated readLink is pending');
    assert.equal(ready(s), false, 'Round-14 F-04: ready(s) must be false during reconciling so ProfileList disables Connect');
    await ctl.confirm();
    assert.equal(connectCalls, 0);
    assert.equal(cancelledJobs.includes('link'), false);

    holdLink = false;
    releaseLink();
    await new Promise(r => setTimeout(r, 25));
    assert.equal(s.reconciling, false);
    assert.equal(ready(s), true);
    assert.equal(activeDialog(), null);
    assert.equal(connectCalls, 0);
    ctl.dispose();
  }

  // 19. Round-13 F-02: when initial lifecycle probe #1 rejects (initialProbeUncertain=true) and a native idle event
  //     arrives while local validateApply is in flight (before validateApply rejects), initialProbeUncertain still
  //     advances nativeEventEpoch so the external configuration generation is reconciled on local completion.
  {
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    const rt = baseRuntime();
    diskGen = '32';
    let probeCalls = 0;
    rt.readLifecycleState = async () => {
      probeCalls += 1;
      if (probeCalls === 1) throw new Error('初始生命周期探测瞬断');
      return {deploying: false};
    };
    let rejectValidate!: (err: unknown) => void;
    rt.validateApply = () => new Promise((_, rej) => { rejectValidate = rej; });
    let configReads = 0;
    const origReadConfig = rt.readConfig;
    rt.readConfig = async req => {
      configReads += 1;
      return origReadConfig(req);
    };
    let s!: ReturnType<typeof import('../src/state/reducer.ts').initialState>;
    const ctl = createController(rt, next => { s = next; }, undefined, 'exit');
    t.after(() => ctl.dispose());
    await ctl.start();
    await new Promise(r => setTimeout(r, 15));
    assert.equal(probeCalls, 1);
    assert.equal(configReads, 1);

    const applyTask = ctl.requestApply();
    await new Promise(r => setTimeout(r, 5));
    diskGen = '33';
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
    rejectValidate({kind: 'offline', message: '校验期间网卡离线'});
    await applyTask;
    await new Promise(r => setTimeout(r, 35));

    assert.equal(s.dialog?.kind, 'failure');
    assert.ok(configReads >= 2, 'idle event after uncertain initial probe must reconcile disk generation');
    assert.deepEqual(s.baseline, {kind: 'valid', generation: '33'});
    ctl.dispose();
  }

  // 20. Round-13 F-03: local remove UAC cancellation (1223) with an advanced external epoch and a pending deferred
  //     exit hands deferred-close ownership to reconcileInheritedDeployment() instead of destroying the window
  //     before configuration verification finishes (or when that reread fails).
  {
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    const rt = baseRuntime();
    diskGen = '33';
    let releaseInitialProbe!: () => void;
    let firstProbe = true;
    rt.readLifecycleState = async () => {
      if (firstProbe) {
        firstProbe = false;
        await new Promise<void>(res => { releaseInitialProbe = res; });
        return {deploying: true};
      }
      return {deploying: false};
    };
    let rejectRemove!: (err: unknown) => void;
    rt.remove = () => new Promise((_, rej) => { rejectRemove = rej; });
    let failNextConfig = false;
    const origReadConfig = rt.readConfig;
    rt.readConfig = async req => {
      if (failNextConfig) {
        failNextConfig = false;
        throw {kind: 'unreadable', message: '配置重读失败'};
      }
      return origReadConfig(req);
    };
    let destroyCalls = 0;
    rt.destroyWindow = async () => { destroyCalls += 1; };

    let s!: ReturnType<typeof import('../src/state/reducer.ts').initialState>;
    const ctl = createController(rt, next => { s = next; }, undefined, 'exit');
    t.after(() => ctl.dispose());
    await ctl.start();
    await new Promise(r => setTimeout(r, 15));

    ctl.requestRemove();
    const removeTask = ctl.confirm();
    await new Promise(r => setTimeout(r, 5));
    releaseInitialProbe();
    await new Promise(r => setTimeout(r, 5));
    ctl.preventClose(false);
    assert.equal(s.closeIntent, 'deferred');
    diskGen = '34';
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
    failNextConfig = true;
    rejectRemove({kind: 'cancelled', win32Code: 1223, message: '用户取消提权'});
    await removeTask;
    await new Promise(r => setTimeout(r, 35));

    assert.equal(destroyCalls, 0, 'window must not destroy before or after failed post-deploy config reread');
    assert.equal(s.readFailed, true);
    assert.equal(s.closeIntent, 'idle');
    ctl.dispose();
  }

  // 21. Round-14 F-01: held initial read_lifecycle_state #1 (initialProbePending=true, initialProbeUncertain=false),
  //     start local validateApply, advance disk generation, deliver suwifi://native-deploying(false), resolve the
  //     held initial probe with {deploying: true}, then reject validateApply with offline error -> epoch still
  //     advances and reconciles the new disk generation!
  {
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    const rt = baseRuntime();
    diskGen = '34';
    let resolveInitialProbe!: (snap: {deploying: boolean}) => void;
    let probeCalls = 0;
    rt.readLifecycleState = () => {
      probeCalls += 1;
      if (probeCalls === 1) {
        return new Promise<{deploying: boolean}>(res => { resolveInitialProbe = res; });
      }
      return Promise.resolve({deploying: false});
    };
    let rejectValidate!: (err: unknown) => void;
    rt.validateApply = () => new Promise((_, rej) => { rejectValidate = rej; });
    let configReads = 0;
    const origReadConfig = rt.readConfig;
    rt.readConfig = async req => {
      configReads += 1;
      return origReadConfig(req);
    };
    let s!: ReturnType<typeof import('../src/state/reducer.ts').initialState>;
    const ctl = createController(rt, next => { s = next; }, undefined, 'exit');
    t.after(() => ctl.dispose());
    await ctl.start();
    await new Promise(r => setTimeout(r, 10));
    assert.equal(configReads, 1);

    const applyTask = ctl.requestApply();
    await new Promise(r => setTimeout(r, 5));
    diskGen = '35';
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
    resolveInitialProbe({deploying: true});
    await new Promise(r => setTimeout(r, 5));
    rejectValidate({kind: 'offline', message: '校验期间网卡离线'});
    await applyTask;
    await new Promise(r => setTimeout(r, 35));

    assert.equal(s.dialog?.kind, 'failure');
    assert.ok(configReads >= 2, 'idle event during pending initial probe must advance epoch and reread config');
    assert.deepEqual(s.baseline, {kind: 'valid', generation: '35'});
    ctl.dispose();
  }

  // 22. Round-14 F-02: initial lifecycle probe #1 rejects, local remove starts with deferred exit, retry #2 is held,
  //     and remove rejects with Win32 1223 -> deferred exit waits for post-local retry #3 and resulting config reread
  //     before calling close_window (and never calls close_window while retry #3 is still pending).
  {
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    const rt = baseRuntime();
    diskGen = '35';
    let probeCalls = 0;
    let resolveProbe3!: (snap: {deploying: boolean}) => void;
    rt.readLifecycleState = () => {
      probeCalls += 1;
      if (probeCalls === 1) return Promise.reject(new Error('首次探测失败'));
      if (probeCalls === 2) return new Promise(() => {});
      if (probeCalls === 3) return new Promise<{deploying: boolean}>(res => { resolveProbe3 = res; });
      return Promise.resolve({deploying: false});
    };
    let rejectRemove!: (err: unknown) => void;
    rt.remove = () => new Promise((_, rej) => { rejectRemove = rej; });
    let configReads = 0;
    const origReadConfig = rt.readConfig;
    rt.readConfig = async req => {
      configReads += 1;
      return origReadConfig(req);
    };
    let destroyCalls = 0;
    let configReadsAtDestroy = 0;
    rt.destroyWindow = async () => {
      destroyCalls += 1;
      configReadsAtDestroy = configReads;
    };

    let s!: ReturnType<typeof import('../src/state/reducer.ts').initialState>;
    const ctl = createController(rt, next => { s = next; }, undefined, 'exit');
    t.after(() => ctl.dispose());
    await ctl.start();
    await new Promise(r => setTimeout(r, 15));

    ctl.requestRemove();
    const removeTask = ctl.confirm();
    ctl.preventClose(false);
    assert.equal(s.closeIntent, 'deferred');
    // Let retry #2 enter in-flight before UAC cancel completes:
    await new Promise(r => setTimeout(r, 220));
    assert.equal(probeCalls, 2);
    diskGen = '36';
    // Prevent 40ms test timeout from firing on held probe #3 while we assert pre-resolution state:
    setLifecycleQueryTimeoutForTest(1500);
    rejectRemove({kind: 'cancelled', win32Code: 1223, message: '用户取消提权'});
    await removeTask;
    await new Promise(r => setTimeout(r, 20));

    assert.equal(probeCalls, 3, 'post-local lifecycle retry #3 must have started');
    assert.equal(destroyCalls, 0, 'window must NOT destroy before post-local lifecycle retry #3 and config verification');
    assert.equal(s.closeIntent, 'deferred');

    resolveProbe3({deploying: false});
    await new Promise(r => setTimeout(r, 40));
    setLifecycleQueryTimeoutForTest(40);
    assert.equal(destroyCalls, 1, 'clean deferred close proceeds after post-local verification & config reread');
    assert.ok(configReadsAtDestroy >= 2, 'config reread must complete before close_window');
    ctl.dispose();
  }

  // 23. Round-14 F-03: while deferred destroyWindow() is suspended awaiting preference persistence (waitForTheme),
  //     a second inherited deployment whose configuration reread fails cancels automatic deferred destruction,
  //     while still allowing subsequent explicit user-initiated exit.
  {
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    const rt = baseRuntime();
    diskGen = '36';
    let releasePrefs!: () => void;
    rt.saveUiPreferences = () => new Promise<void>(res => { releasePrefs = res; });
    let failConfig = false;
    const origReadConfig = rt.readConfig;
    rt.readConfig = async req => {
      if (failConfig) throw {kind: 'unreadable', message: '第二次对账读取失败'};
      return origReadConfig(req);
    };
    let destroyCalls = 0;
    rt.destroyWindow = async () => { destroyCalls += 1; };

    let s!: ReturnType<typeof import('../src/state/reducer.ts').initialState>;
    const ctl = createController(rt, next => { s = next; }, undefined, 'exit');
    t.after(() => ctl.dispose());
    await ctl.start();
    await new Promise(r => setTimeout(r, 15));

    ctl.saveTheme({preset: 'silk', mode: 'dark', closeAction: 'exit'});
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = true;
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: true}));
    ctl.preventClose(false);
    assert.equal(s.closeIntent, 'deferred');
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
    await new Promise(r => setTimeout(r, 35));
    // Deferred close is now awaiting saveUiPreferences inside finishClose():
    assert.equal(destroyCalls, 0);
    assert.equal(s.readFailed, false);

    // Second inherited busy -> idle cycle occurs and its configuration reread FAILS before prefs finish saving:
    failConfig = true;
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = true;
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: true}));
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
    await new Promise(r => setTimeout(r, 35));
    assert.equal(s.readFailed, true);
    assert.equal(destroyCalls, 0);

    // Releasing preference save must NOT invoke close_window for the invalidated deferred close:
    releasePrefs();
    await new Promise(r => setTimeout(r, 35));
    assert.equal(s.readFailed, true);
    assert.equal(destroyCalls, 0, 'failed reconciliation during preference flush must cancel deferred close');

    // Explicit user-initiated exit remains permitted:
    await ctl.destroyWindow(false);
    assert.equal(destroyCalls, 1);
    ctl.dispose();
  }

  // 24. Round-15 F-01: an older preference-waiting close attempt cannot bypass a newer explicit tray Quit confirmation
  //     under EITHER completion order (preferences finishing first OR second inherited deployment finishing first).
  for (const prefsFirst of [true, false]) {
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    const rt = baseRuntime();
    diskGen = '40';
    let releasePrefs!: () => void;
    rt.saveUiPreferences = () => new Promise<void>(res => { releasePrefs = res; });
    let destroyCalls = 0;
    rt.destroyWindow = async () => { destroyCalls += 1; };

    let s!: ReturnType<typeof import('../src/state/reducer.ts').initialState>;
    const ctl = createController(rt, next => { s = next; }, undefined, 'exit');
    t.after(() => ctl.dispose());
    await ctl.start();
    await new Promise(r => setTimeout(r, 15));

    ctl.saveTheme({preset: 'silk', mode: 'dark', closeAction: 'exit'});
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = true;
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: true}));
    ctl.preventClose(false);
    assert.equal(s.closeIntent, 'deferred');
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
    await new Promise(r => setTimeout(r, 35));

    // Older deferred attempt is now suspended in waitForTheme; start second inherited deployment & explicit tray Quit:
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = true;
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: true}));
    ctl.preventClose(true);
    assert.equal(s.closeIntent, 'confirm');

    if (prefsFirst) {
      releasePrefs();
      await new Promise(r => setTimeout(r, 20));
      assert.equal(s.closeIntent, 'confirm', 'releasing prefs first must not downgrade confirm to deferred');
      assert.equal(destroyCalls, 0);
      mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
      mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
      await new Promise(r => setTimeout(r, 35));
    } else {
      mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
      mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
      await new Promise(r => setTimeout(r, 35));
      assert.equal(s.closeIntent, 'confirm');
      assert.equal(destroyCalls, 0);
      releasePrefs();
      await new Promise(r => setTimeout(r, 20));
    }

    assert.equal(s.closeIntent, 'confirm', `explicit Quit confirmation must remain open (prefsFirst=${prefsFirst})`);
    assert.equal(destroyCalls, 0, `window must not close without confirmation (prefsFirst=${prefsFirst})`);
    await ctl.destroyWindow(false);
    assert.equal(destroyCalls, 1);
    ctl.dispose();
  }

  // 25. Round-15 F-02: if an external idle event advances nativeEventEpoch AFTER local post-deployment read_config
  //     already ran (e.g. while post-remove read_status is still held), deploy() does NOT stamp the newer epoch as
  //     reconciled — reconcileInheritedDeployment() rereads the newer generation before settling deferred exit.
  {
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    const rt = baseRuntime();
    diskGen = '41';
    rt.readLifecycleState = () => new Promise(() => {});
    let holdPostStatus = false;
    let releasePostStatus!: () => void;
    const origStatus = rt.readStatus;
    rt.readStatus = async req => {
      if (holdPostStatus) {
        holdPostStatus = false;
        await new Promise<void>(res => { releasePostStatus = res; });
      }
      return origStatus(req);
    };
    let configReads = 0;
    const origReadConfig = rt.readConfig;
    rt.readConfig = async req => {
      configReads += 1;
      return origReadConfig(req);
    };
    let destroyCalls = 0;
    let baselineAtDestroy: unknown = null;
    rt.destroyWindow = async () => {
      destroyCalls += 1;
      baselineAtDestroy = s.baseline;
    };

    let s!: ReturnType<typeof import('../src/state/reducer.ts').initialState>;
    const ctl = createController(rt, next => { s = next; }, undefined, 'exit');
    t.after(() => ctl.dispose());
    await ctl.start();
    await new Promise(r => setTimeout(r, 15));
    assert.equal(configReads, 1);

    holdPostStatus = true;
    ctl.requestRemove();
    const removeTask = ctl.confirm();
    ctl.preventClose(false);
    // Wait until post-remove read_config has completed (configReads === 2) and read_status is held:
    await new Promise(r => setTimeout(r, 25));
    assert.equal(configReads, 2);

    // External completion advances disk generation to '42' while local deploy is still awaiting read_status:
    diskGen = '42';
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
    releasePostStatus();
    await removeTask;
    await new Promise(r => setTimeout(r, 40));

    assert.ok(configReads >= 3, 'newer epoch during post-remove read_status must trigger generation-42 reread');
    assert.equal(destroyCalls, 1);
    assert.deepEqual(baselineAtDestroy, {kind: 'valid', generation: '42'});
    ctl.dispose();
  }

  // 26. Round-15 F-03: an expired busy rejection on a deferred close_window rolls back closingWindow and reconciles
  //     the new deployment epoch BEFORE retrying close_window (aborting automatic exit when that reread fails).
  {
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    const rt = baseRuntime();
    diskGen = '42';
    let failGen43 = false;
    const origReadConfig = rt.readConfig;
    rt.readConfig = async req => {
      if (failGen43) throw {kind: 'unreadable', message: '第三代配置读取失败'};
      return origReadConfig(req);
    };
    let closeCalls = 0;
    let rejectFirstClose!: (err: unknown) => void;
    rt.destroyWindow = () => {
      closeCalls += 1;
      if (closeCalls === 1) {
        return new Promise<void>((_, rej) => { rejectFirstClose = rej; });
      }
      return Promise.resolve();
    };

    let s!: ReturnType<typeof import('../src/state/reducer.ts').initialState>;
    const ctl = createController(rt, next => { s = next; }, undefined, 'exit');
    t.after(() => ctl.dispose());
    await ctl.start();
    await new Promise(r => setTimeout(r, 15));

    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = true;
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: true}));
    ctl.preventClose(false);
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
    await new Promise(r => setTimeout(r, 35));
    assert.equal(closeCalls, 1);

    // While first deferred close_window is in flight, a new deployment runs and finishes at generation '43' (unreadable):
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = true;
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: true}));
    diskGen = '43';
    failGen43 = true;
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
    rejectFirstClose({kind: 'busy', message: '关闭期间刚好完成新部署'});
    await new Promise(r => setTimeout(r, 40));

    assert.equal(closeCalls, 1, 'deferred close must reconcile before retrying and abort on failed reread');
    assert.equal(s.readFailed, true);
    assert.equal(s.closeIntent, 'idle');
    ctl.dispose();
  }

  // 27. Round-15 F-04 & F-05:
  //     - F-04: startup probe uncertainty alone does NOT trap explicit clean user exit behind an unresponsive confirm dialog;
  //     - F-05: controller.editAdvanced() rejects opening AdvancedDialog during post-apply status verification (deploying=true).
  {
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    const rt = baseRuntime();
    let probeCalls = 0;
    rt.readLifecycleState = () => {
      probeCalls += 1;
      if (probeCalls === 1) return Promise.reject(new Error('首次探测失败'));
      return new Promise(() => {});
    };
    let holdPostApplyStatus = false;
    let releasePostApplyStatus!: () => void;
    const origStatus = rt.readStatus;
    rt.readStatus = async req => {
      if (holdPostApplyStatus) {
        holdPostApplyStatus = false;
        await new Promise<void>(res => { releasePostApplyStatus = res; });
      }
      return origStatus(req);
    };
    let destroyCalls = 0;
    rt.destroyWindow = async () => { destroyCalls += 1; };

    let s!: ReturnType<typeof import('../src/state/reducer.ts').initialState>;
    const activeDialog = () => s.dialog;
    const ctl = createController(rt, next => { s = next; }, undefined, 'exit');
    t.after(() => ctl.dispose());
    await ctl.start();
    await new Promise(r => setTimeout(r, 230));
    assert.ok(probeCalls >= 2);

    // F-05: hold post-apply read_status so ready(s) === true && s.deploying === true -> editAdvanced() is a no-op:
    holdPostApplyStatus = true;
    const applyTask = ctl.requestApply();
    await new Promise(r => setTimeout(r, 25));
    assert.equal(s.deploying, true);
    assert.equal(ready(s), true);
    ctl.editAdvanced();
    assert.equal(activeDialog(), null, 'editAdvanced must not open locked dialog while s.deploying is true');
    releasePostApplyStatus();
    await applyTask;

    // F-04: explicit clean exit during hung startup probe retry proceeds directly to close_window without dead confirm:
    ctl.preventClose(false);
    await new Promise(r => setTimeout(r, 20));
    assert.equal(destroyCalls, 1);
    ctl.dispose();
  }

  // 28. Round-16 F-02: if read_config captures its startup snapshot before the first read_lifecycle_state sample
  //     resolves {deploying: false} (and an inherited deployment finishes in between without delivering an event),
  //     the provisional startup snapshot is automatically reconciled once idle lifecycle state is established.
  {
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    const rt = baseRuntime();
    let currentInterval = 8;
    let currentGen = '50';
    let resolveInitialProbe!: (snap: {deploying: boolean}) => void;
    let firstProbe = true;
    rt.readLifecycleState = () => {
      if (firstProbe) {
        firstProbe = false;
        return new Promise<{deploying: boolean}>(res => { resolveInitialProbe = res; });
      }
      return Promise.resolve({deploying: false});
    };
    let configReads = 0;
    rt.readConfig = async () => {
      configReads += 1;
      const snap = fixtureConfig('installed');
      snap.baseline = {kind: 'valid', generation: currentGen};
      if (snap.settings) snap.settings.interval = currentInterval;
      return snap;
    };

    let s!: ReturnType<typeof import('../src/state/reducer.ts').initialState>;
    const ctl = createController(rt, next => { s = next; }, undefined, 'exit');
    t.after(() => ctl.dispose());
    await ctl.start();
    await new Promise(r => setTimeout(r, 15));
    assert.equal(configReads, 1);
    assert.equal(s.drafts.get(adapter.adapterGuid)?.settings.interval, 8);

    // Inherited deployment finishes on disk without delivering suwifi://native-deploying(false), then probe #1 resolves idle:
    currentInterval = 45;
    currentGen = '51';
    resolveInitialProbe({deploying: false});
    await new Promise(r => setTimeout(r, 35));

    assert.ok(configReads >= 2, 'provisional startup config must reconcile once delayed first idle probe resolves');
    assert.deepEqual(s.baseline, {kind: 'valid', generation: '51'});
    assert.equal(s.drafts.get(adapter.adapterGuid)?.settings.interval, 45);
    ctl.dispose();
  }

  // 29. Round-16 F-05: restoring from tray while inherited reconciliation is still awaiting read_status (ready=false)
  //     does NOT strand trayScan — reconciliation completion automatically issues the pending generation scan once.
  {
    const prevDoc = (globalThis as Record<string, unknown>).document;
    const page = Object.assign(new EventTarget(), {visibilityState: 'visible', defaultView: mockWin});
    Object.assign(globalThis, {document: page});
    try {
      mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
      const rt = baseRuntime();
      diskGen = '52';
      let holdReconcileStatus = false;
      let releaseReconcileStatus!: () => void;
      const origStatus = rt.readStatus;
      rt.readStatus = async req => {
        if (holdReconcileStatus) {
          holdReconcileStatus = false;
          await new Promise<void>(res => { releaseReconcileStatus = res; });
        }
        return origStatus(req);
      };
      const scanGens: number[] = [];
      rt.scanSignals = async ticket => {
        scanGens.push(ticket.generation);
        return {
          adapterGuid: adapter.adapterGuid,
          state: 'fresh',
          quality: {[profiles[0].name]: 88, [profiles[1].name]: 74},
          notice: '',
        };
      };
      rt.restoreWindow = async () => {
        page.visibilityState = 'visible';
        mockWin.dispatchEvent(new Event('focus'));
        page.dispatchEvent(new Event('visibilitychange'));
      };

      let s!: ReturnType<typeof import('../src/state/reducer.ts').initialState>;
      const ctl = createController(rt, next => { s = next; }, undefined, 'tray');
      t.after(() => ctl.dispose());
      await ctl.start();
      await new Promise(r => setTimeout(r, 15));
      const initialScans = scanGens.length;

      // Hide to tray during inherited deployment:
      mockWin.__SUWIFI_NATIVE_DEPLOYING__ = true;
      mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: true}));
      ctl.preventClose(false);
      await new Promise(r => setTimeout(r, 10));
      assert.equal(s.inTray, true);

      // Finish inherited deployment with read_status held after list_profiles completes in tray:
      diskGen = '53';
      holdReconcileStatus = true;
      mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
      mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
      await new Promise(r => setTimeout(r, 20));
      assert.equal(s.reconciling, true);
      assert.equal(scanGens.length, initialScans, 'must not scan while hidden in tray');

      // Restore from tray BEFORE read_status finishes (while s.reconciling is still true):
      await rt.restoreWindow();
      await new Promise(r => setTimeout(r, 10));
      assert.equal(s.inTray, false);
      assert.equal(s.reconciling, true);

      // Release read_status -> reconciliation finishes and must immediately issue the pending scan for the current generation:
      releaseReconcileStatus();
      await new Promise(r => setTimeout(r, 30));
      assert.equal(s.reconciling, false);
      assert.equal(ready(s), true);
      assert.equal(scanGens.length, initialScans + 1, 'pending trayScan must run once upon reconciliation completion');
      assert.equal(scanGens[scanGens.length - 1], s.listGeneration);
      assert.equal(s.drafts.get(adapter.adapterGuid)?.rows[1].scanned, 74);
      ctl.dispose();
    } finally {
      if (prevDoc === undefined) Reflect.deleteProperty(globalThis, 'document');
      else Object.assign(globalThis, {document: prevDoc});
    }
  }
});

test('listen 成功后删除全局函数时，原生退出与关闭偏好 CustomEvent 回退仍按 opId 去重送达', async t => {
  const {createTauriRuntime} = await import('../src/runtime/tauri.ts');
  const listeners = new Map<string, Set<(e: Event) => void>>();
  let nextId = 100;
  const win: Record<string, unknown> = {
    addEventListener(type: string, fn: (e: Event) => void) {
      const set = listeners.get(type) ?? new Set();
      set.add(fn);
      listeners.set(type, set);
    },
    removeEventListener(type: string, fn: (e: Event) => void) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(event: Event) {
      for (const fn of listeners.get(event.type) ?? []) fn(event);
      return true;
    },
    __TAURI_EVENT_PLUGIN_INTERNALS__: {unregisterListener() {}},
    __TAURI_INTERNALS__: {
      metadata: {currentWindow: {label: 'main'}},
      transformCallback() { return nextId++; },
      unregisterCallback() {},
      async invoke(cmd: string) {
        if (cmd === 'plugin:event|listen') return nextId++;
      },
    },
  };
  Object.assign(globalThis, {window: win});
  t.after(() => { Reflect.deleteProperty(globalThis, 'window'); });

  const rt = createTauriRuntime();
  const events: string[] = [];
  const cleanup = await rt.onCloseRequested!(
    forceExit => {
      events.push(forceExit ? 'exit' : 'close');
      return true;
    },
    action => events.push('action:' + action),
  );
  await new Promise(r => setTimeout(r, 0));

  // Round-10 F-06: __SUWIFI_FALLBACK_* globals are deleted once listen() fulfills, yet post-subscribe emit failure
  // dispatching suwifi://native-exit-fallback / suwifi://native-close-action-fallback still delivers with opId dedup.
  assert.equal(win.__SUWIFI_FALLBACK_EXIT__, undefined);
  assert.equal(win.__SUWIFI_FALLBACK_CLOSE_ACTION__, undefined);
  (win.dispatchEvent as (e: Event) => boolean)(new CustomEvent('suwifi://native-exit-fallback', {detail: 501}));
  (win.dispatchEvent as (e: Event) => boolean)(new CustomEvent('suwifi://native-exit-fallback', {detail: 501}));
  (win.dispatchEvent as (e: Event) => boolean)(
    new CustomEvent('suwifi://native-close-action-fallback', {detail: {action: 'exit', opId: 601}}),
  );
  (win.dispatchEvent as (e: Event) => boolean)(
    new CustomEvent('suwifi://native-close-action-fallback', {detail: {action: 'exit', opId: 601}}),
  );
  assert.deepEqual(events, ['exit', 'action:exit']);

  cleanup();
  (win.dispatchEvent as (e: Event) => boolean)(new CustomEvent('suwifi://native-exit-fallback', {detail: 502}));
  assert.deepEqual(events, ['exit', 'action:exit']);
});

test('忘记无线网络支持组策略拒绝内联报错、断开当前关联并同步守护白名单变更状态', async () => {
  const {createController} = await import('../src/state/controller.ts');
  const {createMockRuntime} = await import('../src/runtime/mock.ts');
  const {currentDraft} = await import('../src/state/selectors.ts');
  const {profileKey} = await import('../src/state/model.ts');

  let latest = null as unknown as ReturnType<typeof import('../src/state/reducer.ts').initialState>;
  const baseRt = createMockRuntime('installed');
  let denyNext = true;
  const rt: import('../src/runtime/contracts.ts').SuWifiRuntime = {
    ...baseRt,
    async forgetWifiProfile(req) {
      if (denyNext) {
        denyNext = false;
        throw {
          kind: 'accessDenied',
          win32Code: 5,
          message: '系统拒绝删除此无线配置（可能由组策略下发，或需管理员权限移除所有用户配置）。',
        };
      }
      return baseRt.forgetWifiProfile!(req);
    },
  };
  const ctl = createController(rt, s => { latest = s; });
  await ctl.start();
  await new Promise(r => setTimeout(r, 40));

  const guid = latest.selectedAdapter!;
  const connectedName = latest.link?.profileName!;
  assert.ok(connectedName);
  const rowId = profileKey(guid, connectedName);
  ctl.requestForgetWifi(rowId);
  assert.equal(latest.dialog?.kind, 'forgetWifi');
  if (latest.dialog?.kind === 'forgetWifi') {
    assert.equal(latest.dialog.isCurrent, true);
    assert.equal(latest.dialog.isSavedInService, true);
  }

  // First attempt denied by GPO -> dialog remains open with inline error, row still preserved:
  await ctl.confirm();
  assert.equal(latest.forgettingWifi, false);
  assert.equal(latest.dialog?.kind, 'forgetWifi');
  if (latest.dialog?.kind === 'forgetWifi') {
    assert.ok(latest.dialog.error?.includes('系统拒绝删除'));
  }
  assert.ok(currentDraft(latest)?.rows.some(r => r.profile.name === connectedName));

  // Second attempt succeeds -> row removed from saved list, link disconnected, dirty=true for deployed service sync:
  await ctl.confirm();
  await new Promise(r => setTimeout(r, 30));
  assert.equal(latest.dialog, null);
  assert.equal(latest.forgettingWifi, false);
  assert.equal(currentDraft(latest)?.rows.some(r => r.profile.name === connectedName), false);
  assert.equal(latest.link?.connected, false);
  assert.equal(latest.dirty, true);
  assert.ok(latest.scan?.nearby?.some(n => n.ssid === connectedName));
  assert.ok(latest.hint?.transient);
  ctl.dismissHint();
  assert.equal(latest.hint, null);
  ctl.dispose();
});

test('一次性操作回执支持 dismissHint 即时清除且开放网络勾选不再触发常驻黄条', async () => {
  const {createController} = await import('../src/state/controller.ts');
  const {createMockRuntime} = await import('../src/runtime/mock.ts');
  const {bannerNotice, currentDraft} = await import('../src/state/selectors.ts');
  let latest = null as unknown as ReturnType<typeof import('../src/state/reducer.ts').initialState>;
  const rt = createMockRuntime('open');
  const ctl = createController(rt, s => { latest = s; });
  await ctl.start();
  await new Promise(r => setTimeout(r, 30));

  const openRow = currentDraft(latest)!.rows.find(r => r.profile.open)!;
  ctl.toggle(openRow.rowId);
  // Checking an open network no longer mounts a permanent bottom warning banner (confirmation happens on Apply):
  assert.equal(bannerNotice(latest), null);

  await ctl.requestApply();
  // Step through open-risk confirmation dialog -> save succeeds -> positive hint can be dismissed immediately:
  await ctl.confirm();
  assert.equal(latest.hint?.tone, 'positive');
  assert.match(latest.hint?.message ?? '', /守护配置已保存/);
  ctl.dismissHint();
  assert.equal(latest.hint, null);
  assert.equal(bannerNotice(latest), null);
  ctl.dispose();
});
