/// <reference lib="es2024.promise" />
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setImmediate as flush} from 'node:timers/promises';
import type {Health, Ticket, SuWifiRuntime} from '../src/runtime/contracts.ts';
import {createMockRuntime} from '../src/runtime/mock.ts';
import {adapters, scenarios, type Scenario} from '../src/runtime/fixtures/scenarios.ts';
import type {Clock} from '../src/runtime/scheduler.ts';
import {createController} from '../src/state/controller.ts';
import {initialState, reducer} from '../src/state/reducer.ts';
import {canClearMissing, canDeploy, canRemove, currentDraft, notice, ready, selectedSettings} from '../src/state/selectors.ts';
import {RequestCoordinator} from '../src/state/requestCoordinator.ts';

const [A, B] = adapters.map(a => a.adapterGuid);
const ticket: Ticket = {job: 'scan', adapterGuid: A, generation: 1, seq: 1};

class TestClock implements Clock {
  ms = 0;
  callbacks = new Set<() => void>();
  now = () => this.ms;
  every(ms: number, tick: () => void) {
    assert.equal(ms, 3000);
    this.callbacks.add(tick);
    return () => this.callbacks.delete(tick);
  }
  async ticks(n: number) {
    for (let i = 0; i < n; ++i) {
      this.ms += 3000;
      this.callbacks.forEach(run => run());
      await flush();
    }
  }
}

async function windowFor(scene: Scenario, change?: (rt: SuWifiRuntime) => void) {
  const clock = new TestClock();
  const runtime = createMockRuntime(scene, clock);
  change?.(runtime);
  let state = initialState();
  const actions = createController(runtime, value => {state = value;}, clock);
  await actions.start();
  await flush();
  return {clock, actions, runtime, get state() {return state;}, get draft() {return currentDraft(state)!;}};
}

test('全部 20 个场景通过同一控制器初始化与刷新', async () => {
  assert.equal(new Set(scenarios).size, 20);
  for (const scene of scenarios) {
    const w = await windowFor(scene);
    assert.equal(w.state.refreshing, false, scene);
    assert.ok(w.state.service, scene);
    assert.equal(ready(w.state), !['no-wlan', 'wlan-stopped', 'no-adapter', 'offline', 'race'].includes(scene), scene);
    if (scene === 'degraded') {
      assert.equal(w.state.service.validation, 'review');
      assert.equal(w.state.service.target, 'unreachable');
    }
    if (scene === 'stale') assert.equal(w.state.service.stale, true);
    if (scene === 'denied') assert.match(notice(w.state).message, /定位/);
    if (scene === 'unreadable') {
      assert.equal(w.state.baseline.kind, 'unreadable');
      assert.ok(!canDeploy(w.state) && !canRemove(w.state));
    }
    const revision = w.state.listGeneration;
    await w.actions.refresh();
    assert.ok(w.state.listGeneration > revision, scene);
    w.actions.dispose();
    assert.equal(w.clock.callbacks.size, 0);
  }
});

test('A → B → A 保留焦点、顺序、策略，跨卡仅继承已部署策略', async () => {
  const w = await windowFor('installed');
  const saved = structuredClone(w.state.saved);
  const id = w.draft.rows[3].rowId;
  w.actions.toggle(id);
  w.actions.move(id, 0);
  w.actions.bySignal(true);
  w.actions.editAdvanced();
  assert.equal(w.actions.commitAdvanced({...w.draft.settings, interval: 43, preset: 'Global'}), null);
  await w.actions.selectAdapter(B);
  assert.equal(w.draft.settings.interval, 8);
  assert.equal(w.draft.settings.bySignal, false);
  assert.deepEqual(w.draft.settings.profiles, []);
  w.actions.toggle(w.draft.rows[0].rowId);
  await w.actions.selectAdapter(A);
  assert.equal(w.draft.activeRow, id);
  assert.ok(w.draft.rows[0].checked && w.draft.rows[0].rowId === id);
  assert.equal(w.draft.settings.interval, 43);
  assert.equal(w.draft.settings.preset, 'Global');
  assert.equal(w.draft.settings.bySignal, true);
  assert.deepEqual(w.state.saved, saved);
  assert.equal(selectedSettings(w.draft).profiles[0].name, 'Workshop-Lab');
  w.actions.dispose();
});

test('主动取消勾选刷新不恢复，开放授权仅在确认时写入提交副本', async () => {
  const w = await windowFor('installed');
  const row = w.draft.rows[0];
  const open = w.draft.rows.find(r => r.profile.open)!;
  w.actions.toggle(row.rowId);
  w.actions.toggle(open.rowId);
  await w.actions.refresh();
  assert.ok(w.state.explicitlyUnchecked.has(row.rowId));
  assert.ok(w.state.pendingOpen.has(open.rowId));
  assert.equal(w.draft.rows[0].checked, false);
  assert.deepEqual(w.draft.reservedMissing, []);
  w.actions.requestApply();
  assert.equal(w.state.dialog?.kind, 'apply');
  w.actions.closeDialog();
  assert.ok(w.draft.settings.profiles.every(p => !p.allowOpen));
  w.actions.requestApply();
  await w.actions.confirm();
  assert.equal(w.state.saved?.profiles.find(p => p.name === open.profile.name)?.allowOpen, true);
  assert.equal(w.state.pendingOpen.size, 0);
  w.actions.dispose();
});

test('短暂消失的候选恢复原位置和身份，待确认授权始终绑定原网卡', async () => {
  let missing = false;
  const w = await windowFor('installed', rt => {
    const read = rt.listProfiles;
    rt.listProfiles = async t => (await read(t)).filter(p => !missing || p.name !== 'Atrium-Guest');
  });
  const row = w.draft.rows.find(r => r.profile.open)!;
  w.actions.toggle(row.rowId);
  w.actions.move(row.rowId, 1);
  missing = true;
  await w.actions.refresh();
  await flush();
  assert.deepEqual(w.draft.reservedMissing, [row.profile.name]);
  const candidate = w.draft.settings.profiles[1];
  assert.equal(candidate.ssidHex, row.profile.ssidHex);
  assert.equal(candidate.allowOpen, false);
  w.actions.editAdvanced();
  const settings = structuredClone(w.draft.settings);
  await w.actions.selectAdapter(B);
  assert.equal(w.actions.commitAdvanced({...settings, failures: 8}), null);
  assert.equal(w.draft.settings.failures, 3);
  assert.deepEqual(w.draft.settings.profiles, []);
  missing = false;
  await w.actions.selectAdapter(A);
  assert.equal(w.draft.settings.failures, 8);
  assert.equal(w.draft.rows[1].rowId, row.rowId);
  assert.ok(w.draft.rows[1].checked && w.draft.rows[1].pendingOpen);
  assert.deepEqual(w.draft.reservedMissing, []);
  w.actions.dispose();
});

test('读取受阻保留上次有效基线，恢复后保留编辑，提交时再遇读失败即阻止重试', async () => {
  const w = await windowFor('installed');
  const baseline = w.state.baseline;
  w.actions.bySignal(true);
  const read = w.runtime.readConfig;
  w.runtime.readConfig = async () => {throw new Error('文件暂时不可读');};
  await w.actions.refresh();
  assert.equal(w.state.baseline, baseline);
  assert.ok(w.state.readFailed && !canDeploy(w.state) && !canRemove(w.state));
  w.runtime.readConfig = read;
  await w.actions.refresh();
  assert.ok(canDeploy(w.state) && w.draft.settings.bySignal);
  w.runtime.validateApply = async () => {throw {kind: 'unreadable', message: '读取受阻'};};
  await w.actions.requestApply();
  assert.ok(w.state.readFailed && !canDeploy(w.state) && !canRemove(w.state));
  w.actions.dispose();
});

test('提权后发生代次冲突或读取失败，应用与卸载均进入对应保护态并保留诊断', async () => {
  for (const kind of ['conflict', 'unreadable']) {
    for (const operation of ['apply', 'remove'] as const) {
      const w = await windowFor('installed');
      const error = {kind, message: 'setup detail', transactionId: 'a'.repeat(32), win32Code: 1};
      w.runtime[operation] = async () => {throw error;};
      if (operation === 'apply') await w.actions.requestApply();
      else {
        w.actions.requestRemove();
        await w.actions.confirm();
      }
      const dialog = w.state.dialog;
      assert.ok(dialog?.kind === 'failure');
      assert.deepEqual(dialog.error, error);
      w.actions.closeDialog();
      assert.equal(w.state.externalChange, kind === 'conflict');
      assert.equal(w.state.readFailed, kind === 'unreadable');
      assert.ok(!canDeploy(w.state) && !canRemove(w.state));
      w.actions.dispose();
    }
  }
});

test('首次进入新网卡保留已部署的高级策略，取消的确认不影响源数据', async () => {
  const w = await windowFor('installed');
  w.actions.bySignal(true);
  w.actions.editAdvanced();
  w.actions.commitAdvanced({...w.draft.settings, preset: 'Custom',
    targets: [{host: 'fixture.test', port: 443, protocol: 'Tls', expectedStatus: 0}]});
  await w.actions.requestApply();
  await w.actions.selectAdapter(B);
  assert.equal(w.draft.settings.bySignal, true);
  assert.equal(w.draft.settings.targets[0].host, 'fixture.test');
  assert.notEqual(w.draft.settings.targets, w.state.saved!.targets);
  assert.deepEqual(w.draft.settings.profiles, []);
  w.actions.toggle(w.draft.rows[0].rowId);
  w.actions.requestApply();
  const flow = w.state.dialog;
  assert.ok(flow?.kind === 'apply' && flow.steps[0].kind === 'switchAdapter');
  w.actions.closeDialog();
  assert.equal(w.state.saved?.adapter, A);
  w.actions.dispose();
});

test('未编辑时自动重载新代次，已编辑时阻止提交与卸载直到确认重载', async () => {
  const clean = await windowFor('conflict');
  await clean.actions.refresh();
  assert.equal(clean.draft.settings.interval, 30);
  assert.equal(clean.state.externalChange, false);
  clean.actions.dispose();
  const w = await windowFor('conflict');
  w.actions.bySignal(true);
  await w.actions.selectAdapter(B);
  w.actions.toggle(w.draft.rows[0].rowId);
  await w.actions.refresh();
  assert.ok(w.state.externalChange);
  assert.ok(!canDeploy(w.state) && !canRemove(w.state));
  assert.equal(w.state.drafts.get(A)?.settings.bySignal, true);
  assert.equal(w.draft.rows[0].checked, true);
  w.actions.refresh();
  assert.equal(w.state.dialog?.kind, 'reload');
  w.actions.closeDialog();
  assert.ok(w.state.externalChange);
  w.actions.refresh();
  await w.actions.confirm();
  assert.equal(w.state.externalChange, false);
  assert.equal(w.state.dirty, false);
  assert.equal(w.state.drafts.size, 1);
  assert.equal(w.draft.settings.interval, 30);
  w.actions.dispose();
});

test('离线恢复、暂不可读保护和身份变更重选', async () => {
  const offline = await windowFor('offline');
  assert.equal(offline.state.selectedAdapter, A);
  assert.ok(!canDeploy(offline.state));
  await offline.actions.refresh();
  assert.ok(canDeploy(offline.state));
  assert.equal(offline.draft.rows.filter(r => r.checked).length, 3);
  offline.actions.dispose();
  const transient = await windowFor('transient');
  assert.ok(!canDeploy(transient.state));
  assert.match(notice(transient.state).message, /暂不可读/);
  transient.actions.dispose();
  const w = await windowFor('identity');
  const changed = w.draft.rows.find(r => r.identityChanged)!;
  assert.equal(changed.checked, false);
  w.actions.toggle(changed.rowId);
  await w.actions.refresh();
  assert.equal(w.draft.rows.find(r => r.identityChanged)?.checked, true);
  w.actions.requestApply();
  const dialog = w.state.dialog;
  assert.ok(dialog?.kind === 'apply' && dialog.steps[0].kind === 'identityChanged');
  await w.actions.confirm();
  assert.ok(w.draft.rows.every(r => !r.identityChanged));
  w.actions.dispose();
});

test('仅名称的白名单固定首次身份，跨卡刷新后重建必须重选并确认', async () => {
  for (const change of [{ssidHex: '616263'}, {authTag: 'WPA2PSK/AES'}]) {
    let rebuilt = false;
    const w = await windowFor('installed', rt => {
      const read = rt.readConfig;
      const list = rt.listProfiles;
      rt.readConfig = async () => {
        const config = await read();
        const {name} = config.settings!.profiles[0];
        config.settings!.profiles = [{name, allowOpen: false}];
        return config;
      };
      rt.listProfiles = async t => {
        const rows = await list(t);
        if (rebuilt && t.adapterGuid === A) Object.assign(rows[0], change);
        return rows;
      };
    });
    const {name, ssidHex, authTag} = w.draft.rows[0].profile;
    assert.deepEqual(w.state.saved?.profiles, [{name, allowOpen: false}]);
    assert.deepEqual(w.draft.settings.profiles, [{name, ssidHex, authTag, allowOpen: false}]);
    assert.ok(w.draft.rows[0].checked && !w.state.dirty);
    await w.actions.selectAdapter(B);
    assert.deepEqual(w.draft.settings.profiles, []);
    rebuilt = true;
    await w.actions.selectAdapter(A);
    await w.actions.refresh();
    await flush();
    assert.ok(w.draft.rows[0].identityChanged && !w.draft.rows[0].checked);
    assert.ok(!canClearMissing(w.state) && !canDeploy(w.state));
    w.actions.toggle(w.draft.rows[0].rowId);
    await w.actions.refresh();
    await flush();
    w.actions.requestApply();
    const flow = w.state.dialog;
    assert.ok(flow?.kind === 'apply' && flow.steps[0].kind === 'identityChanged');
    assert.deepEqual(flow.request.settings.profiles[0], {name, ssidHex, authTag, allowOpen: false, ...change});
    assert.deepEqual(w.state.saved?.profiles, [{name, allowOpen: false}]);
    w.actions.dispose();
  }
});

test('128 项全部缺失时显式清除、刷新、选择替代项并保存', async () => {
  const w = await windowFor('capacity', rt => {
    const read = rt.readConfig;
    rt.readConfig = async () => {
      const config = await read();
      if (config.settings!.profiles.length === 128) {
        config.settings!.profiles = Array.from({length: 128}, (_, i) => ({name: 'Gone-' + i, allowOpen: false}));
      }
      return config;
    };
  });
  const row = w.draft.rows[0];
  w.actions.toggle(row.rowId);
  assert.equal(w.draft.reservedMissing.length, 128);
  assert.ok(canClearMissing(w.state) && !canDeploy(w.state));
  w.actions.clearMissing();
  assert.ok(w.state.dirty && !canClearMissing(w.state));
  assert.equal(w.state.explicitlyUnchecked.size, 128);
  assert.equal(w.state.saved?.profiles.length, 128);
  assert.deepEqual(w.draft.settings.profiles, []);
  await w.actions.refresh();
  assert.deepEqual(w.draft.reservedMissing, []);
  w.actions.toggle(row.rowId);
  assert.ok(canDeploy(w.state));
  await w.actions.requestApply();
  assert.deepEqual(w.state.saved?.profiles.map(p => p.name), [row.profile.name]);
  w.actions.dispose();
});

test('明确缺失与暂不可读并存时禁止释放任何占位', async () => {
  const w = await windowFor('transient', rt => {
    const read = rt.listProfiles;
    rt.listProfiles = async t => (await read(t)).slice(1);
  });
  assert.equal(w.draft.confirmedMissing.length, 1);
  assert.equal(w.draft.reservedMissing.length, 2);
  assert.ok(!canClearMissing(w.state));
  w.actions.clearMissing();
  assert.equal(w.draft.reservedMissing.length, 2);
  assert.equal(w.state.explicitlyUnchecked.size, 0);
  assert.ok(!w.state.dirty && !canDeploy(w.state));
  w.actions.dispose();
});

test('128 上限含保留名额，释放名额后允许新增', async () => {
  for (const scene of ['capacity', 'missing'] as const) {
    const w = await windowFor(scene);
    const extra = w.draft.rows.find(r => !r.checked)!;
    const size = w.draft.rows.filter(r => r.checked).length;
    assert.equal(size + w.draft.reservedMissing.length, 128);
    w.actions.toggle(extra.rowId);
    assert.match(notice(w.state).message, /128/);
    assert.equal(w.draft.rows.filter(r => r.checked).length, size);
    w.actions.toggle(w.draft.rows[0].rowId);
    w.actions.toggle(extra.rowId);
    assert.ok(w.draft.rows.find(r => r.rowId === extra.rowId)?.checked);
    if (scene === 'missing') {
      w.actions.requestApply();
      const dialog = w.state.dialog;
      assert.ok(dialog?.kind === 'apply' && dialog.steps[0].kind === 'removeMissing');
    }
    w.actions.dispose();
  }
});

test('同类请求序号独立，迟到成功、异常、finally、后续动作均失效', async () => {
  const runtime = createMockRuntime();
  const cancelled: Ticket[] = [];
  runtime.cancel = async t => {cancelled.push(t);};
  const requests = new RequestCoordinator(runtime);
  const completed: string[] = [];
  const first = Promise.withResolvers<string>();
  const second = Promise.withResolvers<string>();
  const run = (job: Ticket['job'], value: Promise<string>) => requests.run(job, (ticket, signal) => {
    signal.addEventListener('abort', () => completed.push('abort:' + ticket.seq));
    return value;
  }, (text, t) => completed.push(text + t.seq), () => completed.push('error'), () => completed.push('finish'));
  requests.reset(A);
  const late = run('probe', first.promise);
  requests.reset(B);
  const rejected = run('probe', second.promise);
  requests.reset(A);
  await run('probe', Promise.resolve('probe'));
  await run('link', Promise.resolve('link'));
  first.resolve('late');
  second.reject(new Error('late'));
  await Promise.all([late, rejected]);
  assert.deepEqual(completed, ['abort:1', 'abort:2', 'probe3', 'finish', 'link1', 'finish']);
  assert.equal(cancelled.length, 2);
  assert.ok(cancelled.every(t => !requests.accepts(t)));
  requests.dispose();
  runtime.dispose();
});

test('冻结确认快照，提交期间忽略关闭与重复提交，授权仅作用于提交副本', async () => {
  const block = Promise.withResolvers<void>();
  let submits = 0;
  const w = await windowFor('open', rt => {
    const apply = rt.apply;
    rt.apply = async req => {
      submits++;
      await block.promise;
      return apply(req);
    };
  });
  w.actions.toggle(w.draft.rows[0].rowId);
  w.actions.requestApply();
  const step = w.state.dialog;
  const pending = w.actions.confirm();
  w.actions.closeDialog();
  w.actions.confirm();
  w.actions.requestApply();
  await flush();
  assert.equal(w.state.dialog, step);
  assert.ok(w.state.busy && !w.draft.settings.profiles[0].allowOpen);
  assert.equal(submits, 1);
  block.resolve();
  await pending;
  assert.equal(w.state.dialog, null);
  assert.equal(w.state.saved?.profiles[0].allowOpen, true);
  w.actions.dispose();
});

test('诊断切页时忽略迟到结果，偏好写入按选择顺序串行完成', async () => {
  const w = await windowFor('installed');
  const read = Promise.withResolvers<void>();
  const save = Promise.withResolvers<void>();
  const writes: string[] = [];
  w.runtime.readDiagnostics = async request => {
    if (request.source === 'events') await read.promise;
    return {...request, text: request.source, truncated: false};
  };
  const late = w.actions.diagnostics({source: 'events'});
  await w.actions.diagnostics({source: 'setup'});
  read.resolve();
  await late;
  const dialog = w.state.dialog;
  assert.ok(dialog?.kind === 'diagnostics' && dialog.result?.text === 'setup');
  w.runtime.saveUiPreferences = async theme => {
    writes.push(theme.mode);
    if (theme.mode === 'light') await save.promise;
  };
  w.actions.saveTheme({preset: 'pure', mode: 'light'});
  w.actions.saveTheme({preset: 'pure', mode: 'system'});
  await flush();
  assert.deepEqual(writes, ['light']);
  save.resolve();
  await flush();
  assert.deepEqual(writes, ['light', 'system']);
  w.actions.dispose();
});

test('race 场景拒绝 A → B → A 的过期返回，取消检测不触发扫描', async () => {
  let scans = 0;
  const w = await windowFor('race', runtime => {
    const scan = runtime.scanSignals;
    runtime.scanSignals = (...args) => {scans++; return scan(...args);};
  });
  const b = w.actions.selectAdapter(B);
  await w.actions.selectAdapter(A);
  await b;
  assert.equal(w.state.adapterError, null);
  assert.equal(w.draft.rows[0].profile.name, 'Office-5G-Lab');
  w.actions.bySignal(true);
  const late = w.actions.probe();
  const before = scans;
  w.actions.editAdvanced();
  w.actions.commitAdvanced({...w.draft.settings, failures: 7});
  await late;
  assert.equal(w.state.probeError, null);
  assert.equal(w.state.probing, false);
  assert.equal(scans, before);
  w.actions.dispose();
});

test('3 秒状态与每四次链路轮询跳过同类未完请求并可清理', async () => {
  const w = await windowFor('installed');
  const block = Promise.withResolvers<void>();
  const calls: string[] = [];
  const {readStatus, readLink} = w.runtime;
  w.runtime.readStatus = async t => {calls.push(t.job); await block.promise; return readStatus(t);};
  w.runtime.readLink = t => {calls.push(t.job); return readLink(t);};
  await w.clock.ticks(8);
  assert.deepEqual(calls, ['status', 'link', 'link']);
  block.resolve();
  await flush();
  await w.clock.ticks(1);
  assert.equal(calls.length, 4);
  w.actions.dispose();
  await w.clock.ticks(5);
  assert.equal(calls.length, 4);
});

test('旧网卡状态及链路轮询均未返回时新网卡仍按 3 秒和 12 秒轮询', async () => {
  const w = await windowFor('installed');
  const block = Promise.withResolvers<void>();
  const {readStatus, readLink} = w.runtime;
  let status = 0, links = 0;
  w.runtime.readStatus = async t => {
    if (t.adapterGuid === A) await block.promise;
    else status++;
    return readStatus(t);
  };
  w.runtime.readLink = async t => {
    if (t.adapterGuid === A) await block.promise;
    else links++;
    return readLink(t);
  };
  await w.clock.ticks(4);
  await w.actions.selectAdapter(B);
  await flush();
  await w.clock.ticks(20);
  assert.deepEqual([status, links], [21, 6]);
  block.resolve();
  await flush();
  assert.equal(w.state.link?.adapterGuid, B);
  w.actions.dispose();
});

test('状态连续失败 240 秒立即清除旧成功事实，禁止确认卸载并自动恢复', async () => {
  const w = await windowFor('installed');
  const read = w.runtime.readStatus;
  assert.ok(canRemove(w.state) && w.state.service?.target === 'reachable');
  w.actions.requestRemove();
  w.runtime.readStatus = async () => {throw new Error('SCM unavailable');};
  await w.clock.ticks(1);
  assert.ok(w.state.serviceError && !canRemove(w.state));
  await w.actions.confirm();
  await w.clock.ticks(79);
  assert.equal(w.clock.ms, 240000);
  const failed = w.state;
  assert.equal(failed.service, null);
  assert.ok(failed.serviceError && !canRemove(failed));
  w.runtime.readStatus = read;
  await w.clock.ticks(1);
  assert.ok(!w.state.serviceError && canRemove(w.state));
  assert.equal(w.state.service?.target, 'reachable');
  w.actions.dispose();
});

test('切换强信号立即取消手动检测，迟到成功不回填也不追加扫描', async () => {
  const w = await windowFor('installed');
  const pending = Promise.withResolvers<Health>();
  const jobs: string[] = [];
  w.runtime.probe = () => pending.promise;
  w.runtime.cancel = async t => {jobs.push(t.job);};
  w.runtime.scanSignals = async () => {jobs.push('scan'); throw new Error('unexpected');};
  const late = w.actions.probe();
  assert.ok(w.state.probing);
  w.actions.bySignal(true);
  assert.ok(!w.state.probing && w.draft.settings.bySignal);
  pending.resolve({online: true, scope: 'Internet', detail: 'late'});
  await late;
  assert.equal(w.state.probe, null);
  assert.deepEqual(jobs, ['probe']);
  w.actions.dispose();
});

test('断开与重连同步选择器，链路读取失败只清理实时信号', async () => {
  const w = await windowFor('installed');
  const link = w.state.link!;
  const scanned = w.draft.rows[0].scanned;
  assert.notEqual(scanned, null);
  w.runtime.probe = async () => ({online: true, scope: 'Lan', detail: 'ok'});
  await w.actions.probe();
  const probe = w.state.probe;
  w.runtime.readLink = async () => ({...link, connected: false, profileName: null, quality: null});
  await w.clock.ticks(4);
  assert.equal(w.state.adapters[0].connected, false);
  w.runtime.readLink = async () => link;
  await w.clock.ticks(4);
  assert.ok(w.state.adapters[0].connected && w.draft.rows[0].live !== null);
  w.runtime.readLink = async () => {throw new Error('link unavailable');};
  await w.clock.ticks(4);
  assert.equal(w.state.link, null);
  assert.ok(w.draft.rows.every(r => r.live === null));
  assert.equal(w.draft.rows[0].scanned, scanned);
  assert.equal(w.state.probe, probe);
  assert.equal(notice(w.state).message, 'link unavailable');
  w.runtime.readLink = async () => link;
  await w.clock.ticks(4);
  assert.equal(w.state.linkError, null);
  assert.equal(w.draft.rows[0].live, link.quality);
  w.actions.dispose();
});

test('模拟检测筛选直连地址族、保留域名并正确格式化 IPv6', async () => {
  const runtime = createMockRuntime();
  const target = (host: string) => ({host, protocol: 'Tls' as const, port: 443, sniHost: 'fixture.test', expectedStatus: 0});
  const v4 = target('192.0.2.4'), v6 = target('2001:db8::1'), host = target('example.test');
  for (const [family, targets, endpoint, actual] of [
    ['IPv6Only', [v4, v6], '[2001:db8::1]:443', 'IPv6'],
    ['IPv4Only', [v6, v4], '192.0.2.4:443', 'IPv4'],
    ['Any', [v6, v4], '[2001:db8::1]:443', 'IPv6'],
    ['IPv6Only', [v4, host], 'example.test:443', 'IPv6'],
  ] as const) {
    const result = await runtime.probe({...ticket, job: 'probe'}, {preset: 'Custom', family, targets: [...targets]});
    assert.deepEqual([result.online, result.endpoint, result.family], [true, endpoint, actual]);
  }
  runtime.dispose();
});

test('模拟运行时读取损坏的主题 JSON 直接返回默认值', async () => {
  const runtime = createMockRuntime();
  Object.defineProperty(globalThis, 'window', {configurable: true, value: {localStorage: {getItem: () => '{'}}});
  try {
    assert.deepEqual(await runtime.readUiPreferences(), {preset: 'paper', mode: 'light'});
  } finally {
    Reflect.deleteProperty(globalThis, 'window');
    runtime.dispose();
  }
});

test('12 秒链路轮询不覆盖手动检测，强信号开启后不可达也触发扫描', async () => {
  let scans = 0;
  const w = await windowFor('default', runtime => {
    const scan = runtime.scanSignals;
    runtime.scanSignals = (...args) => {scans++; return scan(...args);};
    runtime.probe = async (): Promise<Health> => ({online: false, detail: '不可达', scope: 'Lan'});
  });
  w.actions.start();
  assert.equal(w.clock.callbacks.size, 1);
  w.actions.bySignal(true);
  await w.actions.probe();
  const probe = w.state.probe;
  assert.equal(probe?.health.online, false);
  assert.equal(scans, 2);
  const quality = w.state.link?.quality;
  await w.clock.ticks(4);
  assert.notEqual(w.state.link?.quality, quality);
  assert.equal(w.state.probe, probe);
  w.actions.dispose();
});

test('10 秒扫描缓存按网卡隔离，实时信号按观测序号优先', async () => {
  const w = await windowFor('default');
  w.clock.ms = 9999;
  assert.equal((await w.runtime.scanSignals(ticket, true)).state, 'cached');
  assert.equal((await w.runtime.scanSignals({...ticket, adapterGuid: B}, true)).state, 'fresh');
  w.clock.ms = 10000;
  assert.equal((await w.runtime.scanSignals(ticket, true)).state, 'fresh');
  const link = w.state.link!;
  const fresh = reducer(w.state, {type: 'link', observation: 20, link: {...link, quality: 0}});
  const late = reducer(fresh, {type: 'scan', observation: 19, scan: {...w.state.scan!, quality: {[link.profileName!]: 100}}});
  assert.equal(currentDraft(late)?.rows[0].live, 0);
  assert.notEqual(currentDraft(late)?.rows[0].scanned, 100);
  const unknown = reducer(late, {type: 'link', observation: 21, link: {...link, quality: null}});
  assert.equal(unknown.link?.quality, 0);
  const lost = reducer(unknown, {type: 'link', observation: 22, link: {...link, connected: false, profileName: null, quality: null}});
  assert.equal(currentDraft(lost)?.rows[0].live, null);
  w.actions.dispose();
});

test('服务陈旧阈值仅在保存后采用新周期，卸载保留配置与日志', async () => {
  const w = await windowFor('installed');
  const baseline = w.state.baseline;
  w.actions.editAdvanced();
  w.actions.commitAdvanced({...w.draft.settings, roundDelay: 300});
  await w.clock.ticks(1);
  assert.equal(w.state.service?.staleAfterSeconds, 180);
  await w.actions.requestApply();
  assert.notDeepEqual(w.state.baseline, baseline);
  assert.equal(w.state.service?.staleAfterSeconds, 360);
  const prior = await w.runtime.readConfig();
  w.actions.requestRemove();
  await w.actions.confirm();
  assert.equal(w.state.service?.installed, false);
  assert.deepEqual(await w.runtime.readConfig(), prior);
  assert.match((await w.runtime.readDiagnostics({source: 'events'})).text, /已停止/);
  w.actions.dispose();
});

test('损坏重建与失败、1223 取消均解除忙碌且不丢失草稿', async () => {
  const repair = await windowFor('corrupt');
  repair.actions.toggle(repair.draft.rows[0].rowId);
  repair.actions.requestApply();
  const dialog = repair.state.dialog;
  assert.ok(dialog?.kind === 'apply' && dialog.steps[0].kind === 'repair');
  await repair.actions.confirm();
  assert.equal(repair.state.baseline.kind, 'valid');
  repair.actions.dispose();
  for (const scene of ['setup-error', 'uac-cancel'] as const) {
    const w = await windowFor(scene);
    w.actions.bySignal(true);
    await w.actions.requestApply();
    assert.ok(!w.state.busy && w.state.dirty && w.draft.settings.bySignal);
    if (scene === 'setup-error') {
      const dialog = w.state.dialog;
      assert.ok(dialog?.kind === 'failure');
      const transactionId = dialog.error.transactionId!;
      const log = await w.runtime.readDiagnostics({source: 'setup', transactionId});
      assert.ok(log.text.startsWith(transactionId) && log.text.split('\n').length >= 3);
    } else assert.match(notice(w.state).message, /取消/);
    w.actions.dispose();
  }
});
