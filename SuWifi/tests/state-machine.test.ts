/// <reference lib="es2024.promise" />
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setImmediate as flush} from 'node:timers/promises';
import type {Health, LinkSnapshot, Ticket, SuWifiRuntime, UiPreferences} from '../src/runtime/contracts.ts';
import {createMockRuntime} from '../src/runtime/mock.ts';
import {normalizeTheme} from '../src/runtime/preferences.ts';
import {adapters, scenarios, type Scenario} from '../src/runtime/fixtures/scenarios.ts';
import type {Clock} from '../src/runtime/scheduler.ts';
import {createController} from '../src/state/controller.ts';
import {initialState, reducer} from '../src/state/reducer.ts';
import {canClearMissing, canDeploy, canRemove, currentDraft, draftDirty, formatAdapterName, linkLabel, linkMatchesProfile, notice, ready, selectedSettings} from '../src/state/selectors.ts';
import {RequestCoordinator} from '../src/state/requestCoordinator.ts';

const [A, B] = adapters.map(a => a.adapterGuid);
const ticket: Ticket = {job: 'scan', adapterGuid: A, generation: 1, seq: 1};

class TestClock implements Clock {
  ms = 0;
  callbacks = new Set<() => void>();
  timers = new Map<() => void, number>();
  now = () => this.ms;
  every(ms: number, tick: () => void) {
    assert.equal(ms, 3000);
    this.callbacks.add(tick);
    return () => this.callbacks.delete(tick);
  }
  after(ms: number, run: () => void) {
    this.timers.set(run, this.ms + ms);
    return () => this.timers.delete(run);
  }
  async ticks(n: number) {
    for (let i = 0; i < n; ++i) {
      this.ms += 3000;
      for (const [run, due] of this.timers) {
        if (due > this.ms) continue;
        this.timers.delete(run);
        run();
      }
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

function legacyProfile(rt: SuWifiRuntime, name: string, allowOpen = false) {
  const read = rt.readConfig;
  rt.readConfig = async t => {
    const snapshot = await read(t);
    if (snapshot.settings?.adapter === A) snapshot.settings.profiles = [{name, ssidHex: '', authTag: '', allowOpen}];
    return snapshot;
  };
}

test('新网卡不预选调序行，刷新和切回时保留用户主动聚焦的行', async () => {
  const w = await windowFor('default');
  assert.equal(w.draft.activeRow, null);
  const second = w.draft.rows[1].rowId;
  w.actions.toggle(second);
  assert.equal(w.draft.activeRow, null);
  w.actions.focus(second);
  w.actions.toggle(w.draft.rows[0].rowId);
  assert.equal(w.draft.activeRow, second);
  await w.actions.selectAdapter(B);
  assert.equal(w.draft.activeRow, null);
  await w.actions.selectAdapter(A);
  await w.actions.refresh();
  assert.equal(w.draft.activeRow, second);
  w.actions.dispose();
});

test('手动连接按当前用户权限切换，开放授权仅限会话，白名单和脏标志保持不变', async () => {
  const w = await windowFor('installed');
  const {connectProfile} = w.runtime;
  const saved = structuredClone(w.state.saved);
  const checked = () => w.draft.rows.filter(r => r.checked).map(r => r.rowId);
  const original = checked();
  const row = (name: string) => w.draft.rows.find(r => r.profile.name === name)!.rowId;
  const t = {...ticket, job: 'connect'} as const;
  for (const name of ['Missing', 'Restricted-Lab', 'Atrium-Guest']) {
    const profile = w.draft.rows.find(r => r.profile.name === name)?.profile;
    await assert.rejects(connectProfile({ticket: t, profileName: name, allowOpen: false,
      ssidHex: profile?.ssidHex ?? '', authTag: profile?.authTag ?? ''}),
    {kind: name === 'Atrium-Guest' ? 'openRisk' : 'invalidProfile'});
  }
  const connecting = w.actions.connectProfile(row('Studio-Lab'));
  assert.equal(w.state.connecting, row('Studio-Lab'));
  await connecting;
  assert.equal(w.state.link?.profileName, 'Studio-Lab');
  assert.equal(notice(w.state).message, '已切换至 Studio-Lab');
  assert.deepEqual(checked(), original);
  assert.ok(!w.state.dirty && !w.state.connecting);
  const guest = row('Atrium-Guest');
  w.actions.connectProfile(guest);
  assert.equal(w.state.dialog?.kind, 'connect');
  w.actions.closeDialog();
  assert.equal(w.state.link?.profileName, 'Studio-Lab');
  w.actions.connectProfile(guest);
  await w.actions.confirm();
  assert.equal(w.state.link?.profileName, 'Atrium-Guest');
  for (const name of ['Design-Lab', 'Campus-User']) {
    w.actions.toggle(row(name));
    assert.match(notice(w.state).message, /无法用于后台开机守护.*手动切换/);
    await w.actions.connectProfile(row(name));
    assert.equal(w.state.link?.profileName, name);
  }
  await w.actions.connectProfile(guest);
  await w.clock.ticks(4);
  assert.equal(w.state.link?.profileName, 'Atrium-Guest');
  assert.equal(w.state.dialog, null);
  assert.deepEqual(checked(), original);
  assert.deepEqual(w.state.saved, saved);
  assert.ok(!w.state.dirty);
  w.actions.dispose();
});

test('手动连接严格比对 SSID 和认证标记，仅忽略 ASCII 大小写', async () => {
  const w = await windowFor('installed');
  const {name, ssidHex, authTag} = w.draft.rows.find(r => r.profile.open)!.profile;
  const req = {ticket: {...ticket, job: 'connect'} as const, profileName: name, ssidHex, authTag, allowOpen: true};
  for (const change of [{ssidHex: '42'}, {authTag: 'OPEN/NONE/TRANSITION'}, {authTag: ' ' + authTag}]) {
    await assert.rejects(w.runtime.connectProfile({...req, ...change}), {kind: 'identityChanged'});
    assert.notEqual((await w.runtime.readLink({...ticket, job: 'link'})).profileName, name);
  }
  assert.ok((await w.runtime.connectProfile({...req, ssidHex: ssidHex.toLowerCase(), authTag: authTag.toLowerCase()})).connected);
  w.actions.dispose();
});

test('开放确认冻结网卡与身份，原生拒绝同名替换后旧身份需重新确认', async () => {
  const w = await windowFor('installed');
  const {rowId, profile} = w.draft.rows.find(r => r.profile.open)!;
  const current = {...profile};
  Object.assign(profile, {ssid: 'A', ssidHex: '41', authTag: 'OPEN/NONE/TRANSITION'});
  const observed = {...profile};
  w.actions.connectProfile(rowId);
  const consent = w.state.dialog;
  assert.ok(consent?.kind === 'connect');
  assert.equal(consent.adapterGuid, A);
  assert.equal(consent.ssid, 'A');
  Object.assign(profile, current);
  const connect = w.runtime.connectProfile;
  w.runtime.connectProfile = req => {
    assert.deepEqual([req.ticket.adapterGuid, req.profileName, req.ssidHex, req.authTag, req.allowOpen],
      [A, observed.name, '41', observed.authTag, true]);
    return connect(req);
  };
  await w.actions.confirm(consent);
  assert.match(notice(w.state).message, /网络身份已变更.*刷新后重新核对/);
  assert.equal(w.state.connecting, null);
  Object.assign(profile, observed);
  w.actions.connectProfile(rowId);
  assert.equal(w.state.dialog?.kind, 'connect');
  assert.notEqual(w.state.link?.profileName, observed.name);
  w.actions.dispose();
});

test('同卡已保存的开放授权可用于手动连接，不改变刚取消勾选的草稿', async () => {
  const w = await windowFor('default');
  const guest = w.draft.rows.find(r => r.profile.name === 'Atrium-Guest')!.rowId;
  w.actions.toggle(guest);
  await w.actions.requestApply();
  await w.actions.confirm();
  assert.ok(w.state.saved?.profiles[0].allowOpen);
  w.actions.toggle(guest);
  await w.actions.connectProfile(guest);
  assert.equal(w.state.dialog, null);
  assert.equal(w.state.link?.profileName, 'Atrium-Guest');
  assert.ok(w.state.dirty && !w.draft.rows.some(r => r.checked));
  w.actions.dispose();
});

test('仅名称的开放授权只匹配首次身份，替换后逐个指纹确认手动连接', async () => {
  const name = 'Atrium-Guest';
  const w = await windowFor('installed', rt => legacyProfile(rt, name, true));
  const row = () => w.draft.rows.find(r => r.profile.name === name)!;
  const connect = () => w.actions.connectProfile(row().rowId);
  const calls: string[] = [];
  w.runtime.connectProfile = async req => {
    calls.push(req.ssidHex);
    return {adapterGuid: A, profileName: name, connected: false, detail: '未连接', link: w.state.link!};
  };
  const original = row().profile.ssidHex;
  await connect();
  assert.deepEqual(calls, [original]);
  const list = w.runtime.listProfiles;
  for (const [ssid, ssidHex] of [['A', '41'], ['B', '42']]) {
    w.runtime.listProfiles = async t => (await list(t)).map(p => p.name === name ? {...p, ssid, ssidHex} : p);
    await w.actions.refresh();
    assert.ok(row().identityChanged && !row().checked);
    const count = calls.length;
    await connect();
    assert.equal(calls.length, count);
    const prompt = w.state.dialog;
    assert.ok(prompt?.kind === 'connect' && prompt.ssidHex === ssidHex);
    await w.actions.confirm(prompt);
    await connect();
    assert.deepEqual(calls.slice(count), [ssidHex, ssidHex]);
  }
  assert.equal(w.state.pendingOpen.size, 0);
  w.actions.dispose();
});

test('手动连接切卡、刷新、隐藏和销毁时取消等待，迟到结果不覆盖链路与草稿', async () => {
  for (const action of ['switch', 'refresh', 'hide', 'dispose']) {
    const w = await windowFor('installed');
    const cancelled: Ticket[] = [];
    const wait = Promise.withResolvers<void>();
    w.runtime.cancel = async t => {cancelled.push(t);};
    const link = w.state.link!;
    w.runtime.connectProfile = async ({ticket, profileName}) => {
      await wait.promise;
      return {adapterGuid: ticket.adapterGuid!, profileName, connected: true, detail: '迟到', link: {...link, profileName}};
    };
    const row = w.draft.rows[3].rowId;
    w.actions.toggle(row);
    const done = w.actions.connectProfile(row);
    if (action === 'switch') await w.actions.selectAdapter(B);
    else if (action === 'refresh') await w.actions.refresh();
    else if (action === 'hide') {
      w.runtime.hideToTray = async () => {};
      assert.ok(w.actions.preventClose());
      assert.equal(w.state.connecting, null);
      assert.equal(cancelled.filter(t => t.job === 'connect').length, 1);
    } else w.actions.dispose();
    wait.resolve();
    await done;
    assert.ok(cancelled.some(t => t.job === 'connect' && t.adapterGuid === A));
    assert.ok(w.state.dirty && w.state.drafts.get(A)!.rows[3].checked);
    assert.notEqual(w.state.link?.profileName, 'Workshop-Lab');
    assert.equal(w.state.hint?.connection, undefined);
    if (action !== 'dispose') assert.equal(w.state.connecting, null);
    w.actions.dispose();
  }
});

test('连接过渡与拒绝分别提示，射频关闭不再提交请求', async () => {
  const w = await windowFor('default');
  let calls = 0;
  w.runtime.connectProfile = async ({profileName}) => {
    if (++calls > 1) throw new Error('访问被拒绝');
    return {adapterGuid: A, profileName, connected: false, detail: '系统正在完成无线关联…',
      link: {...w.state.link!, connected: false, state: 'transitioning'}};
  };
  const row = w.draft.rows[1].rowId;
  await w.actions.connectProfile(row);
  assert.match(notice(w.state).message, /正在完成无线关联/);
  assert.equal(w.state.link?.state, 'transitioning');
  await w.actions.connectProfile(row);
  assert.match(notice(w.state).message, /访问被拒绝/);
  w.runtime.readLink = async () => ({...w.state.link!, radio: 'off'});
  await w.clock.ticks(4);
  await w.actions.connectProfile(row);
  assert.equal(calls, 2);
  w.actions.dispose();
});

test('连接拒绝返回射频关闭错误时立即清空信号，恢复后主动扫描', async () => {
  for (const error of [{kind: 'nativeError', win32Code: 0x80342002}, {kind: 'radioOff'}]) {
    const w = await windowFor('installed');
    const scan = w.state.scan!;
    const row = w.draft.rows[1].rowId;
    let calls = 0;
    w.runtime.connectProfile = async () => {
      calls++;
      throw {...error, message: '无线射频已关闭'};
    };
    await w.actions.connectProfile(row);
    assert.equal(w.state.link?.radio, 'off');
    assert.equal(w.state.link?.connected, false);
    assert.equal(w.state.scan, null);
    assert.ok(w.draft.rows.every(r => r.live === null && r.scanned === null));
    assert.ok(w.state.scanInvalidatedByAdapter[A]);
    assert.equal(notice(w.state).tone, 'warning');
    await w.actions.connectProfile(row);
    assert.equal(calls, 1);
    w.runtime.scanSignals = async () => scan;
    await w.clock.ticks(4);
    assert.equal(w.state.link?.radio, 'on');
    assert.equal(w.draft.rows[1].scanned, scan.quality['Studio-Lab']);
    assert.equal(w.state.scanInvalidatedByAdapter[A], undefined);
    w.actions.dispose();
  }
});

test('连接回包已关闭射频、断开或关联其他配置时直接告警，链路读取失败保留告警', async () => {
  for (const change of [{radio: 'off'}, {state: 'disconnected', connected: false}, {}] as const) {
    const w = await windowFor('installed');
    const link = {...w.state.link!, ...change};
    w.runtime.connectProfile = async ({profileName}) => ({
      adapterGuid: A, profileName, connected: false, detail: '系统正在完成无线关联…', link,
    });
    await w.actions.connectProfile(w.draft.rows[1].rowId);
    const warning = w.state.hint;
    assert.equal(warning?.tone, 'warning');
    assert.equal(warning.connection, 'Studio-Lab');
    assert.match(notice(w.state).message, /未能确认切换至 Studio-Lab/);
    w.runtime.readLink = async () => {throw new Error('读取失败');};
    await w.clock.ticks(4);
    assert.equal(w.state.hint, warning);
    w.actions.dispose();
  }
});

test('关联提示仅在仍等待切换时保留，不遮挡读盘、冲突、网卡或服务故障', async () => {
  const w = await windowFor('installed');
  const link = w.state.link!;
  const hint = {tone: 'info', connection: 'Studio-Lab', message: '等待切换'} as const;
  const pending = {...w.state, hint};
  const observed = (change: Partial<LinkSnapshot>) =>
    reducer(pending, {type: 'link', link: {...link, ...change}, observation: 5});
  for (const state of ['transitioning', 'unknown', undefined] as const) {
    assert.equal(observed({state, connected: false}).hint, hint);
  }
  assert.equal(observed({state: 'transitioning', connected: false, radio: 'off'}).hint, null);
  assert.equal(observed({state: 'disconnected', connected: false}).hint, null);
  assert.equal(observed({profileName: 'Studio-Lab'}).hint, null);
  assert.equal(observed({profileName: 'Office-5G-Lab'}).hint, null);
  assert.equal(reducer(pending, {type: 'linkFailed', message: '读取失败'}).hint, null);
  const switched = reducer({...pending, hint: {...hint, tone: 'positive'}}, {type: 'linkFailed', message: '读取失败'});
  assert.equal(switched.hint, null);
  assert.equal(notice(switched).message, '读取失败');
  const warning = {...hint, tone: 'warning' as const};
  assert.equal(reducer({...pending, hint: warning}, {type: 'linkFailed', message: '读取失败'}).hint, warning);
  assert.equal(reducer({...pending, hint: warning}, {type: 'link', link: {...link, profileName: hint.connection}, observation: 6}).hint, null);
  assert.match(notice({...pending, readFailed: true}).message, /无法读取/);
  assert.match(notice({...pending, externalChange: true}).message, /磁盘配置已更新/);
  assert.equal(notice({...pending, adapterError: '网卡异常'}).message, '网卡异常');
  assert.match(notice({...pending, serviceError: true}).message, /服务状态暂不可读/);
  w.actions.dispose();
});

test('高级参数的本地修改单独保护退出，隐藏后保留，关闭、提交和更换弹窗清除标记', async () => {
  const w = await windowFor('installed', rt => {rt.hideToTray = async () => {};});
  w.actions.editAdvanced();
  w.actions.setDialogDirty(true);
  assert.ok(!w.state.dirty && w.actions.protectClose);
  assert.ok(w.actions.preventClose());
  await flush();
  assert.ok(w.state.inTray && w.state.dialogDirty && w.state.dialog?.kind === 'advanced');
  assert.ok(w.actions.preventClose(true));
  assert.equal(w.state.closeIntent, 'confirm');
  w.actions.cancelClose();
  assert.ok(w.state.dialogDirty);
  w.actions.closeDialog();
  assert.ok(!w.state.dialogDirty && !w.actions.protectClose);
  w.actions.editAdvanced();
  w.actions.setDialogDirty(true);
  await w.actions.diagnostics();
  assert.equal(w.state.dialogDirty, false);
  w.actions.preventClose();
  assert.equal(w.state.dialog, null);
  w.actions.editAdvanced();
  w.actions.setDialogDirty(true);
  w.actions.commitAdvanced({...w.draft.settings, interval: 25});
  assert.ok(!w.state.dialogDirty && w.state.dirty && w.actions.protectClose);
  w.actions.dispose();
});

test('托盘隐藏保留草稿，退出保护与关闭偏好相互独立', async () => {
  assert.deepEqual(normalizeTheme({preset: 'pure', mode: 'light'}), {preset: 'pure', mode: 'light', closeAction: 'tray'});
  let hides = 0, restores = 0, destroyed = 0;
  const w = await windowFor('installed', rt => {
    rt.hideToTray = async () => {hides++;};
    rt.restoreWindow = async () => {restores++;};
    rt.destroyWindow = async () => {destroyed++;};
  });
  const close = w.actions.preventClose;
  const row = w.draft.rows[3].rowId;
  w.actions.toggle(row);
  assert.ok(close() && w.state.dirty && w.draft.rows[3].checked);
  assert.deepEqual([hides, w.state.closeIntent, destroyed], [1, 'idle', 0]);
  assert.ok(close(true));
  assert.deepEqual([restores, w.state.closeIntent, destroyed], [1, 'confirm', 0]);
  w.actions.cancelClose();
  w.actions.setCloseAction('exit');
  assert.ok(close());
  assert.deepEqual([hides, w.state.closeIntent, destroyed], [1, 'confirm', 0]);
  w.actions.cancelClose();
  w.actions.toggle(row);
  assert.equal(w.actions.protectClose, false);
  assert.ok(close());
  w.actions.setCloseAction('tray');
  assert.ok(close(true));
  await flush();
  assert.equal(destroyed, 1);
  assert.equal(w.clock.callbacks.size, 0);
});

test('干净窗口直接关闭由控制器接管，失败后仍可正常重试', async () => {
  let attempts = 0;
  const w = await windowFor('installed', rt => {
    rt.destroyWindow = async () => {
      if (++attempts === 1) throw new Error('模拟窗口关闭失败');
    };
  });
  w.actions.setCloseAction('exit');
  assert.ok(!w.actions.protectClose && w.actions.preventClose());
  await flush();
  assert.equal(w.state.closeIntent, 'idle');
  assert.equal(notice(w.state).message, '模拟窗口关闭失败');
  assert.equal(w.clock.callbacks.size, 1);
  assert.ok(!w.actions.protectClose && w.actions.preventClose());
  await flush();
  assert.equal(attempts, 2);
  assert.equal(w.clock.callbacks.size, 0);
});

test('全部 21 个场景通过同一控制器初始化与刷新', async () => {
  assert.equal(new Set(scenarios).size, 21);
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

test('保存 A 只重置目标网卡，保留 B 的选择、排序、待确认和主动取消', async () => {
  const w = await windowFor('installed');
  await w.actions.selectAdapter(B);
  const [first, second, open] = w.draft.rows;
  w.actions.toggle(first.rowId);
  w.actions.toggle(second.rowId);
  w.actions.toggle(second.rowId);
  w.actions.toggle(open.rowId);
  w.actions.move(open.rowId, 0);
  await w.actions.selectAdapter(A);
  w.actions.toggle(w.draft.rows[1].rowId);
  w.actions.bySignal(true);
  await w.actions.requestApply();
  assert.ok(w.state.saved?.bySignal && !w.draft.edited && w.state.dirty);
  assert.deepEqual([...w.state.explicitlyUnchecked], [second.rowId]);
  assert.deepEqual([...w.state.pendingOpen], [open.rowId]);
  await w.actions.selectAdapter(B);
  assert.ok(w.draft.edited && !w.draft.settings.bySignal);
  assert.deepEqual(selectedSettings(w.draft).profiles.map(p => p.name), ['Annex-Guest', 'Fixture-B']);
  w.actions.dispose();
});

test('切走已授权的网卡再切回，保留编辑中的开放项并重新确认授权', async () => {
  const w = await windowFor('installed');
  const open = w.draft.rows.find(r => r.profile.open)!;
  w.actions.toggle(open.rowId);
  w.actions.requestApply();
  await w.actions.confirm();
  w.actions.bySignal(true);
  await w.actions.selectAdapter(B);
  w.actions.toggle(w.draft.rows[0].rowId);
  w.actions.requestApply();
  await w.actions.confirm();
  await w.actions.selectAdapter(A);
  const row = w.draft.rows.find(r => r.rowId === open.rowId);
  assert.ok(row?.checked && row.pendingOpen);
  w.actions.requestApply();
  const dialog = w.state.dialog;
  assert.ok(dialog?.kind === 'apply');
  assert.deepEqual(dialog.steps.map(step => step.kind), ['switchAdapter', 'openRisk']);
  assert.ok(!dialog.request.settings.profiles.find(p => p.name === row.profile.name)?.allowOpen);
  w.actions.dispose();
});

test('未编辑的 B 继承 A 新策略，卸载保留两卡选择和排序', async () => {
  const w = await windowFor('installed');
  await w.actions.selectAdapter(B);
  w.actions.editAdvanced();
  w.actions.commitAdvanced(w.draft.settings);
  assert.ok(!w.draft.edited);
  await w.actions.selectAdapter(A);
  w.actions.editAdvanced();
  w.actions.commitAdvanced({...w.draft.settings, interval: 22});
  await w.actions.requestApply();
  w.actions.toggle(w.draft.rows[3].rowId);
  w.actions.move(w.draft.rows[3].rowId, 0);
  const saved = w.state.saved;
  const draft = selectedSettings(w.draft);
  await w.actions.selectAdapter(B);
  assert.equal(w.draft.settings.interval, 22);
  w.actions.toggle(w.draft.rows[0].rowId);
  w.actions.requestRemove();
  await w.actions.confirm();
  assert.equal(w.state.selectedAdapter, B);
  assert.ok(!w.state.service?.installed && w.draft.rows[0].checked);
  assert.deepEqual(w.state.saved, saved);
  await w.actions.selectAdapter(A);
  assert.deepEqual(selectedSettings(w.draft), draft);
  assert.equal(draft.profiles.length, 4);
  w.actions.dispose();
});

test('卸载期间外部代次变化不替换本地草稿的基线，重载需确认', async () => {
  const w = await windowFor('installed');
  const original = w.state.baseline;
  w.actions.toggle(w.draft.rows[3].rowId);
  const next = await w.runtime.readConfig();
  next.baseline = {kind: 'valid', generation: 'b'.repeat(32)};
  next.settings!.interval = 41;
  w.actions.requestRemove();
  w.runtime.readConfig = async () => next;
  await w.actions.confirm();
  assert.equal(w.state.baseline, original);
  assert.equal(w.state.saved?.interval, 8);
  assert.ok(w.draft.rows[3].checked && w.state.externalChange && w.state.dirty);
  assert.ok(!canDeploy(w.state) && !canRemove(w.state) && !w.state.service?.installed);
  await w.actions.refresh();
  assert.equal(w.state.dialog?.kind, 'reload');
  await w.actions.confirm();
  assert.deepEqual(w.state.baseline, next.baseline);
  assert.equal(w.draft.settings.interval, 41);
  assert.ok(!w.state.dirty && !w.state.externalChange);
  w.actions.dispose();
});

test('保存成功先提交本次代次，首次配置回读失败后重试不丢失跨卡草稿', async () => {
  const w = await windowFor('installed');
  await w.actions.selectAdapter(B);
  w.actions.toggle(w.draft.rows[0].rowId);
  const other = w.draft;
  await w.actions.selectAdapter(A);
  w.actions.bySignal(true);
  const read = w.runtime.readConfig;
  w.runtime.readConfig = async () => {throw new Error('暂不可读');};
  await w.actions.requestApply();
  const actual = await read();
  assert.ok(w.state.readFailed && !canDeploy(w.state));
  assert.deepEqual(w.state.baseline, actual.baseline);
  assert.deepEqual(w.state.saved, actual.settings);
  assert.ok(!w.draft.edited && w.draft.settings.bySignal);
  w.runtime.readConfig = read;
  await w.actions.refresh();
  assert.ok(!w.state.externalChange && !w.state.readFailed && canDeploy(w.state));
  assert.equal(w.state.drafts.get(B), other);
  await w.actions.selectAdapter(B);
  assert.ok(w.draft.rows[0].checked && w.state.dirty);
  w.actions.dispose();
});

test('保存回执不可读时按提交快照核对新代次，保留跨卡草稿并阻止外部改写', async () => {
  for (const recovery of ['immediate', 'retry', 'replaced']) {
    const w = await windowFor('installed');
    await w.actions.selectAdapter(B);
    w.actions.toggle(w.draft.rows.find(r => r.profile.name === 'Fixture-B')!.rowId);
    const other = w.draft;
    await w.actions.selectAdapter(A);
    w.actions.toggle(w.draft.rows.find(r => r.profile.name === 'Workshop-Lab')!.rowId);
    const {apply, readConfig} = w.runtime;
    w.runtime.apply = async req => ({...await apply(req), baseline: {kind: 'unreadable', reason: '快照失败'}});
    if (recovery !== 'immediate') w.runtime.readConfig = async () => {throw new Error('暂不可读');};
    await w.actions.requestApply();
    const disk = await readConfig();
    assert.equal(disk.baseline.kind, 'valid');
    if (recovery !== 'immediate') {
      assert.ok(w.state.readFailed && !canDeploy(w.state));
      assert.deepEqual(w.state.unverifiedApplied, disk.settings);
      if (recovery === 'replaced') disk.settings!.profiles[1].authTag = 'WPA2PSK/TKIP';
      w.runtime.readConfig = async () => disk;
      await w.actions.refresh();
    }
    assert.equal(w.state.drafts.get(B), other);
    assert.equal(w.state.readFailed, false);
    if (recovery === 'replaced') {
      assert.ok(w.state.externalChange && !canDeploy(w.state));
      assert.equal(w.state.baseline.kind, 'unreadable');
      assert.notDeepEqual(w.state.saved, disk.settings);
      await w.actions.refresh();
      await w.actions.confirm();
      assert.deepEqual(w.state.saved, disk.settings);
    } else {
      assert.ok(!w.state.externalChange && canDeploy(w.state));
      assert.deepEqual(w.state.baseline, disk.baseline);
      assert.deepEqual(w.state.saved, disk.settings);
      await w.actions.selectAdapter(B);
      assert.ok(w.draft.rows[0].checked && w.state.dirty);
    }
    assert.equal(w.state.unverifiedApplied, null);
    w.actions.dispose();
  }
});

test('保存回执代次相同但回读内容被替换也阻止覆盖', async () => {
  const w = await windowFor('installed');
  const read = w.runtime.readConfig;
  w.runtime.readConfig = async () => {
    const snapshot = await read();
    snapshot.settings!.interval = 45;
    return snapshot;
  };
  await w.actions.requestApply();
  assert.ok(w.state.externalChange && !canDeploy(w.state));
  assert.equal(w.state.saved?.interval, 8);
  w.actions.dispose();
});

test('其他网卡调序、勾选与参数均复原后继承新策略，有净更改或明确调序则保留', async () => {
  for (const edit of ['revert', 'toggleRevert', 'policy', 'order']) {
    const w = await windowFor('installed');
    await w.actions.selectAdapter(B);
    const first = w.draft.rows[0].rowId;
    if (edit === 'toggleRevert') {
      w.actions.toggle(first);
      assert.ok(w.draft.edited && w.state.dirty);
      w.actions.toggle(first);
    }
    w.actions.move(first, 1);
    assert.ok(w.draft.edited);
    if (edit !== 'order') w.actions.move(first, 0);
    for (const interval of [22, edit === 'policy' ? 19 : 8]) {
      w.actions.editAdvanced();
      w.actions.commitAdvanced({...w.draft.settings, interval});
    }
    const dirty = edit === 'policy' || edit === 'order';
    assert.equal(w.draft.edited, dirty);
    assert.equal(w.state.dirty, edit === 'policy');
    await w.actions.selectAdapter(A);
    w.actions.editAdvanced();
    w.actions.commitAdvanced({...w.draft.settings, interval: 21});
    await w.actions.requestApply();
    assert.equal(w.state.dirty, dirty);
    assert.equal(w.actions.protectClose, dirty);
    await w.actions.selectAdapter(B);
    assert.equal(w.draft.settings.interval, edit === 'policy' ? 19 : edit === 'order' ? 8 : 21);
    if (edit === 'order') assert.equal(w.draft.rows[0].profile.name, 'USB-Lab-5G');
    assert.equal(w.draft.edited, dirty);
    assert.equal(w.state.dirty, dirty);
    w.actions.dispose();
  }
});

test('网卡型号只拼接一次，离线补位继承原型号', async () => {
  const a = adapters[0];
  assert.equal(formatAdapterName(a), 'WLAN · Intel(R) Wi-Fi 6E AX210 160MHz');
  assert.equal(formatAdapterName({...a, description: ''}), 'WLAN');
  assert.equal(formatAdapterName({...a, name: a.description}), a.description);
  assert.equal(formatAdapterName({...a, name: formatAdapterName(a)}), formatAdapterName(a));
  const w = await windowFor('installed');
  w.runtime.listAdapters = async () => [adapters[1]];
  await w.actions.refresh();
  assert.equal(w.state.adapters.find(item => item.offline)?.description, a.description);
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

test('已保存但未授权的开放候选重新勾选后需要保存并保护退出', async () => {
  const w = await windowFor('installed', rt => legacyProfile(rt, 'Atrium-Guest'));
  const row = w.draft.rows.find(r => r.profile.open)!;
  assert.ok(row.pendingOpen && !row.checked && !w.state.dirty);
  const initial = structuredClone(w.draft.settings.profiles);
  w.actions.toggle(row.rowId);
  await w.actions.refresh();
  assert.deepEqual(w.draft.settings.profiles, initial);
  assert.ok(w.state.pendingOpen.has(row.rowId));
  assert.ok(draftDirty(w.draft, w.state.saved, w.state.pendingOpen));
  assert.ok(w.draft.edited && w.state.dirty && w.actions.protectClose);
  assert.ok(w.actions.preventClose(true));
  assert.equal(w.state.closeIntent, 'confirm');
  w.actions.cancelClose();
  await w.actions.requestApply();
  const flow = w.state.dialog;
  assert.ok(flow?.kind === 'apply' && flow.steps[0].kind === 'openRisk');
  assert.equal(flow.request.settings.profiles[0].allowOpen, false);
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

test('高级参数、强信号、勾选与排序改回基线后无冲突，跨卡仍独立判定', async () => {
  const w = await windowFor('conflict');
  const original = w.draft.settings;
  const [a, b] = w.draft.rows;
  for (const interval of [20, original.interval]) {
    w.actions.editAdvanced();
    w.actions.commitAdvanced({...original, interval});
    assert.equal(w.state.dirty, interval === 20);
  }
  w.actions.bySignal(true);
  w.actions.bySignal(false);
  w.actions.toggle(a.rowId);
  w.actions.toggle(a.rowId);
  assert.equal(w.state.dirty, false);
  w.actions.move(b.rowId, 0);
  assert.equal(w.state.dirty, true);
  await w.actions.selectAdapter(B);
  w.actions.bySignal(true);
  w.actions.bySignal(false);
  assert.equal(w.state.dirty, true);
  await w.actions.selectAdapter(A);
  w.actions.move(b.rowId, 1);
  assert.equal(w.state.dirty, false);
  await w.actions.refresh();
  assert.equal(w.state.externalChange, false);
  assert.equal(w.draft.settings.interval, 30);
  w.actions.dispose();
});

test('同卡刷新时保留行且只读，失败后能继续刷新', async () => {
  const w = await windowFor('conflict');
  const rows = w.draft.rows;
  const hold = Promise.withResolvers<never>();
  const read = w.runtime.listProfiles;
  w.runtime.listProfiles = () => hold.promise;
  const refreshing = w.actions.refresh();
  await flush();
  assert.equal(w.state.displayedAdapter, A);
  assert.ok(w.state.refreshing && !ready(w.state));
  assert.equal(w.draft.settings.interval, 30);
  w.actions.toggle(rows[0].rowId);
  assert.equal(w.draft.rows, rows);
  hold.reject(new Error('无法读取'));
  await refreshing;
  assert.ok(!w.state.refreshing && !canDeploy(w.state));
  w.runtime.listProfiles = read;
  await w.actions.refresh();
  await flush();
  assert.ok(canDeploy(w.state));
  w.actions.dispose();
});

test('空配置、全锁定、陈旧、待复核与不可达分别指导，缓存不覆盖主提示', async () => {
  const w = await windowFor('installed');
  const service = w.state.service!;
  const summary = (changes: Partial<typeof service>) => notice({...w.state, service: {...service, ...changes}}).message;
  assert.match(summary({stale: true, validation: 'review', target: 'unreachable'}), /长时间未更新.*待复核.*目标不可达/);
  assert.match(summary({validation: 'review', target: 'unreachable'}), /服务账户配置待复核.*目标不可达/);
  assert.match(summary({target: 'unreachable'}), /当前探测目标不可达/);
  const locked = w.draft.rows.filter(r => r.profile.userOnly).map(r => r.profile);
  for (const [profiles, hint] of [[[], /没有已保存/], [locked, /均不符合/]] as const) {
    const empty = await windowFor('default', rt => {rt.listProfiles = async () => [...profiles];});
    await empty.actions.refresh();
    await flush();
    assert.equal(empty.state.scan?.state, 'cached');
    assert.match(notice(empty.state).message, hint);
    empty.actions.dispose();
  }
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

test('仅名称配置取消勾选后仍保留首次指纹，替换需确认，恢复原身份后解除变更', async () => {
  const name = 'Studio-Lab';
  for (const change of [{ssid: 'abc', ssidHex: '616263'}, {authTag: 'WPA2PSK/TKIP'}]) {
    const w = await windowFor('installed', rt => legacyProfile(rt, name));
    const row = () => w.draft.rows.find(r => r.profile.name === name)!;
    const {rowId, profile} = row();
    const {listProfiles} = w.runtime;
    w.actions.toggle(rowId);
    assert.equal(w.draft.settings.profiles.length, 0);
    assert.equal(w.draft.baselineProfiles[0].ssidHex, profile.ssidHex);
    w.runtime.listProfiles = async t => (await listProfiles(t)).map(p => p.name === name ? {...p, ...change} : p);
    await w.actions.refresh();
    assert.ok(!row().checked && row().identityChanged);
    w.actions.toggle(rowId);
    await w.actions.refresh();
    assert.ok(row().checked && row().identityChanged && w.draft.changedIdentities.has(name));
    assert.ok(w.draft.edited && w.state.dirty && w.actions.protectClose);
    await w.actions.requestApply();
    const flow = w.state.dialog;
    assert.ok(flow?.kind === 'apply' && flow.steps[0].kind === 'identityChanged');
    w.actions.closeDialog();
    if (change.ssid) w.actions.toggle(rowId);
    w.runtime.listProfiles = listProfiles;
    await w.actions.refresh();
    assert.ok(!row().checked);
    w.actions.toggle(rowId);
    assert.ok(!row().identityChanged && !w.state.dirty);
    await w.actions.refresh();
    assert.ok(row().checked && !row().identityChanged && !w.draft.changedIdentities.has(name));
    assert.ok(!w.draft.edited && !w.state.dirty && !w.actions.protectClose);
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
  assert.equal(w.draft.clearedMissing.length, 128);
  assert.equal(w.state.saved?.profiles.length, 128);
  assert.deepEqual(selectedSettings(w.draft).profiles, []);
  await w.actions.refresh();
  assert.deepEqual(w.draft.reservedMissing, []);
  w.actions.toggle(row.rowId);
  assert.ok(canDeploy(w.state));
  w.actions.restoreMissing();
  assert.match(notice(w.state).message, /超过 128/);
  await w.actions.requestApply();
  const flow = w.state.dialog;
  assert.ok(flow?.kind === 'apply' && flow.steps[0].kind === 'removeMissing');
  assert.equal(flow.steps[0].names.length, 128);
  await w.actions.confirm();
  assert.deepEqual(w.state.saved?.profiles.map(p => p.name), [row.profile.name]);
  assert.deepEqual(w.draft.clearedMissing, []);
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

test('撤销清除缺失占位和部署后重建草稿均保留仍存在的隐藏配置', async () => {
  const hidden = 'Studio-Lab', missing = 'Campus-Corp-Auto';
  const w = await windowFor('installed', rt => {
    const list = rt.listProfiles;
    rt.listProfiles = async t => (await list(t)).filter(p => p.name !== missing)
      .map(p => p.name === hidden ? {...p, hasKey: false, availability: 'locked'} : p);
  });
  assert.ok(!w.draft.rows.some(r => r.profile.name === hidden));
  assert.deepEqual(w.draft.reservedMissing, [hidden, missing]);
  assert.deepEqual(w.draft.confirmedMissing, [missing]);
  w.actions.clearMissing();
  assert.deepEqual(w.draft.reservedMissing, [hidden]);
  w.actions.restoreMissing();
  assert.deepEqual(w.draft.confirmedMissing, [missing]);
  assert.ok(!w.state.dirty);
  const applied = reducer(w.state, {type: 'applied', settings: w.draft.settings, baseline: w.state.baseline});
  assert.deepEqual(currentDraft(applied)!.confirmedMissing, [missing]);
  w.actions.clearMissing();
  assert.deepEqual(w.draft.clearedMissing, [missing]);
  assert.deepEqual(w.draft.reservedMissing, [hidden]);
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
  assert.equal(w.state.busyKind, 'apply');
  assert.equal(notice(w.state).message, '正在更新守护服务…');
  assert.equal(submits, 1);
  block.resolve();
  await pending;
  assert.equal(w.state.dialog, null);
  assert.equal(w.state.saved?.profiles[0].allowOpen, true);
  assert.equal(w.state.busyKind, null);
  w.actions.requestRemove();
  const remove = w.actions.confirm();
  assert.equal(w.state.busyKind, 'remove');
  assert.equal(notice(w.state).message, '正在停用并卸载守护服务…');
  await remove;
  assert.equal(w.state.busyKind, null);
  w.actions.dispose();
});

test('诊断切页时忽略迟到结果，偏好写入按选择顺序串行完成', async () => {
  const w = await windowFor('installed');
  await w.actions.diagnostics();
  const summary = w.state.dialog;
  assert.ok(summary?.kind === 'diagnostics' && summary.request.source === 'status' && !summary.refreshing);
  const read = Promise.withResolvers<void>();
  const save = Promise.withResolvers<void>();
  const writes: string[] = [];
  const requests: string[] = [];
  w.runtime.readDiagnostics = async request => {
    requests.push(request.transactionId ?? request.source);
    if (request.source === 'events') await read.promise;
    return {...request, text: request.source, truncated: false};
  };
  const late = w.actions.diagnostics({source: 'events'});
  await w.actions.diagnostics({source: 'events'});
  await w.actions.diagnostics({source: 'setup', transactionId: 'tx'});
  await w.actions.diagnostics({source: 'setup', transactionId: 'tx'});
  await w.actions.diagnostics({source: 'setup'});
  await w.actions.diagnostics({source: 'setup'}, true);
  assert.deepEqual(requests, ['events', 'tx', 'setup', 'setup']);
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

test('快速更换偏好只排队最后一份，直接退出和托盘退出都等待写完', async () => {
  for (const force of [false, true]) {
    const writes: UiPreferences[] = [];
    const first = Promise.withResolvers<void>();
    const last = Promise.withResolvers<void>();
    let destroyed = 0;
    const w = await windowFor('installed', rt => {
      rt.destroyWindow = async () => {destroyed++;};
      rt.saveUiPreferences = async prefs => {
        writes.push(prefs);
        await (writes.length === 1 ? first : last).promise;
      };
    });
    w.actions.setCloseAction('exit');
    const latest = {preset: 'glass', mode: 'system', closeAction: 'exit'} as const;
    w.actions.saveTheme({preset: 'paper', mode: 'light'});
    w.actions.saveTheme({preset: 'silk', mode: 'dark'});
    assert.equal(writes.length, 1);
    assert.ok(w.actions.preventClose(force));
    w.actions.saveTheme(latest);
    await flush();
    assert.deepEqual(writes, [{preset: 'paper', mode: 'light'}]);
    assert.equal(destroyed, 0);
    first.resolve();
    await flush();
    assert.deepEqual(writes, [{preset: 'paper', mode: 'light'}, latest]);
    assert.equal(destroyed, 0);
    last.resolve();
    await flush();
    assert.equal(destroyed, 1);
    assert.equal(w.clock.timers.size, 0);
  }
});

test('偏好写入阻塞满 500 毫秒才并发提交最新值，旧写入迟到不会覆盖它', async () => {
  let destroyed = false;
  const first = Promise.withResolvers<void>();
  const writes: string[] = [];
  const w = await windowFor('installed', rt => {
    const save = rt.saveUiPreferences;
    rt.destroyWindow = async () => {
      assert.deepEqual(writes, ['dark', 'system']);
      destroyed = true;
    };
    rt.saveUiPreferences = async (prefs, sequence) => {
      writes.push(prefs.mode);
      if (writes.length === 1) await first.promise;
      await save(prefs, sequence);
    };
  });
  w.actions.saveTheme({preset: 'paper', mode: 'dark'});
  w.actions.saveTheme({preset: 'paper', mode: 'system'});
  const exit = w.actions.destroyWindow();
  assert.deepEqual(writes, ['dark']);
  assert.deepEqual([...w.clock.timers.values()], [500]);
  assert.equal(destroyed, false);
  await w.clock.ticks(1);
  await exit;
  assert.equal(destroyed, true);
  assert.equal(w.clock.callbacks.size, 0);
  first.resolve();
  await flush();
  assert.deepEqual(writes, ['dark', 'system']);
  assert.equal((await w.runtime.readUiPreferences())?.mode, 'system');
});

test('退出时给最新偏好追加最多 200 毫秒等待，期间仍可撤回退出', async () => {
  for (const result of ['saved', 'timeout', 'cancel']) {
    const first = Promise.withResolvers<void>();
    const last = Promise.withResolvers<void>();
    const revisions: number[] = [];
    let destroyed = 0;
    const w = await windowFor('installed', rt => {
      rt.destroyWindow = async () => {destroyed++;};
      rt.saveUiPreferences = (_, seq) => {
        revisions.push(seq!);
        return revisions.length === 1 ? first.promise : last.promise;
      };
    });
    w.actions.saveTheme({preset: 'paper', mode: 'dark'});
    w.actions.saveTheme({preset: 'glass', mode: 'light'});
    const exit = w.actions.destroyWindow();
    await w.clock.ticks(1);
    assert.equal(revisions.length, 2);
    assert.ok(revisions[1] > revisions[0]);
    assert.equal(destroyed, 0);
    assert.deepEqual([...w.clock.timers.values()], [w.clock.now() + 200]);
    if (result === 'cancel') w.actions.cancelClose();
    if (result === 'timeout') await w.clock.ticks(1);
    if (result === 'saved') last.resolve();
    await exit;
    last.resolve();
    first.resolve();
    await flush();
    assert.equal(destroyed, result === 'cancel' ? 0 : 1);
    assert.equal(w.clock.timers.size, 0);
    w.actions.dispose();
  }
});

test('退出写入期间新增草稿、高级编辑或部署都中断退出并转为确认', async () => {
  for (const change of ['draft', 'advanced', 'deploy']) {
    const save = Promise.withResolvers<void>();
    const validate = Promise.withResolvers<void>();
    let destroyed = 0;
    const w = await windowFor('installed', rt => {
      rt.destroyWindow = async () => {destroyed++;};
      rt.saveUiPreferences = () => save.promise;
      const check = rt.validateApply;
      rt.validateApply = async request => {await validate.promise; return check(request);};
    });
    w.actions.saveTheme({preset: 'paper', mode: 'dark'});
    assert.ok(w.actions.preventClose(true));
    if (change === 'advanced') {
      w.actions.editAdvanced();
      w.actions.setDialogDirty(true);
    }
    if (change === 'draft') w.actions.toggle(w.draft.rows[3].rowId);
    const deploy = change === 'deploy' && w.actions.requestApply();
    assert.equal(w.state.closeIntent, 'confirm', change);
    validate.resolve();
    await deploy;
    save.resolve();
    await flush();
    assert.equal(destroyed, 0);
    assert.equal(w.state.closeIntent, 'confirm');
    w.actions.cancelClose();
    assert.equal(w.state.closeIntent, 'idle');
    w.actions.dispose();
  }
});

test('等待偏好时取消或隐藏撤回退出，重试只销毁一次', async () => {
  for (const [hide, dirty] of [[false, true], [true, false], [true, true]]) {
    const save = Promise.withResolvers<void>();
    let destroyed = 0;
    const w = await windowFor('installed', rt => {
      rt.hideToTray = async () => {};
      rt.destroyWindow = async () => {destroyed++;};
      rt.saveUiPreferences = () => save.promise;
    });
    w.actions.saveTheme({preset: 'pure', mode: 'dark'});
    if (dirty) {
      w.actions.toggle(w.draft.rows[3].rowId);
      w.actions.preventClose(true);
      assert.equal(w.state.closeIntent, 'confirm');
    }
    const first = w.actions.destroyWindow(dirty);
    assert.equal(w.actions.destroyWindow(dirty), first);
    if (hide) w.actions.preventClose();
    else w.actions.cancelClose();
    await first;
    assert.equal(w.state.inTray, hide);
    assert.equal(w.state.closeIntent, 'idle');
    assert.equal(w.clock.timers.size, 0);
    save.resolve();
    await flush();
    assert.equal(destroyed, 0);
    if (dirty) w.actions.preventClose(true);
    await Promise.all([w.actions.destroyWindow(dirty), w.actions.destroyWindow(dirty)]);
    assert.equal(destroyed, 1);
  }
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

test('3 秒轮询合并挂起请求，超时取消并退避，迟到结果不覆盖恢复状态', async () => {
  const w = await windowFor('installed');
  const block = Promise.withResolvers<void>();
  const calls: string[] = [];
  const {readStatus, readLink} = w.runtime;
  w.runtime.readStatus = async t => {
    calls.push(t.job);
    if (calls.length === 1) {
      await block.promise;
      return {...await readStatus(t), installed: false};
    }
    return readStatus(t);
  };
  const cancelled: string[] = [];
  w.runtime.cancel = async t => {cancelled.push(t.job);};
  w.runtime.readLink = t => {calls.push(t.job); return readLink(t);};
  await w.clock.ticks(5);
  assert.deepEqual(calls, ['status', 'link']);
  assert.deepEqual(cancelled, ['status']);
  assert.ok(w.state.serviceError);
  await w.clock.ticks(1);
  assert.ok(w.state.service?.installed);
  block.resolve();
  await flush();
  assert.ok(w.state.service?.installed);
  await w.clock.ticks(2);
  assert.deepEqual(calls, ['status', 'link', 'status', 'status', 'status', 'link']);
  w.actions.dispose();
  await w.clock.ticks(5);
  assert.equal(calls.length, 6);
  assert.equal(w.clock.timers.size, 0);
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

test('配置、网卡、白名单与扫描分别挂起时按票据超时，保留列表并允许重试及轮询', async () => {
  for (const method of ['readConfig', 'listAdapters', 'listProfiles', 'scanSignals'] as const) {
    const w = await windowFor('installed');
    const cancelled: string[] = [];
    const hold = Promise.withResolvers<never>();
    const original = w.runtime[method];
    const status = w.runtime.readStatus;
    let polls = 0;
    w.runtime.cancel = async t => {cancelled.push(t.job);};
    w.runtime.readStatus = t => {polls++; return status(t);};
    w.runtime[method] = () => hold.promise;
    const pending = w.actions.refresh();
    await flush();
    await w.clock.ticks(2);
    assert.equal(w.state.refreshing, method !== 'scanSignals');
    await w.clock.ticks(1);
    await pending;
    assert.ok(!w.state.refreshing);
    assert.equal(w.state.displayedAdapter, A);
    assert.equal(w.draft.rows.length, 10);
    assert.equal(notice(w.state).tone, 'warning');
    assert.match(notice(w.state).message, /刷新/);
    const jobs = {readConfig: 'config', listAdapters: 'adapters', listProfiles: 'profiles', scanSignals: 'scan'};
    assert.deepEqual(cancelled, [jobs[method]]);
    const atTimeout = polls;
    await w.clock.ticks(1);
    assert.ok(polls > atTimeout);
    Object.assign(w.runtime, {[method]: original});
    await w.actions.selectAdapter(B);
    assert.equal(w.state.displayedAdapter, B);
    await w.actions.refresh();
    await w.actions.selectAdapter(A);
    hold.reject(new Error('迟到的错误'));
    await flush();
    assert.ok(ready(w.state) && canDeploy(w.state));
    assert.doesNotMatch(notice(w.state).message, /迟到|超时/);
    w.actions.dispose();
    assert.equal(w.clock.timers.size, 0);
  }
});

test('提权校验、应用与卸载不受只读请求的 9 秒超时影响', async () => {
  for (const method of ['validateApply', 'apply', 'remove'] as const) {
    const w = await windowFor('installed');
    const hold = Promise.withResolvers<never>();
    w.runtime[method] = () => hold.promise;
    if (method === 'remove') w.actions.requestRemove();
    const pending = method === 'remove' ? w.actions.confirm() : w.actions.requestApply();
    await w.clock.ticks(12);
    assert.ok(w.state.busy);
    hold.reject({win32Code: 1223});
    await pending;
    assert.ok(!w.state.busy);
    w.actions.dispose();
  }
});

test('托盘隐藏期间即使 WebView 仍报告可见也暂停轮询，唤醒只刷新一次', async () => {
  const page = Object.assign(new EventTarget(), {visibilityState: 'visible', defaultView: new EventTarget()});
  Object.defineProperty(globalThis, 'document', {value: page, configurable: true});
  try {
    const w = await windowFor('installed', rt => {rt.hideToTray = async () => {};});
    const calls: string[] = [];
    const {readStatus, readLink} = w.runtime;
    w.runtime.readStatus = t => {calls.push(t.job); return readStatus(t);};
    w.runtime.readLink = t => {calls.push(t.job); return readLink(t);};
    w.actions.preventClose();
    assert.equal(w.state.closeIntent, 'idle');
    await flush();
    assert.equal(w.state.inTray, true);
    await w.clock.ticks(8);
    assert.equal(calls.length, 0);
    page.defaultView.dispatchEvent(new Event('focus'));
    await flush();
    assert.equal(w.state.inTray, false);
    page.defaultView.dispatchEvent(new Event('focus'));
    assert.deepEqual(calls, ['status', 'link']);
    w.actions.dispose();
  } finally {
    Reflect.deleteProperty(globalThis, 'document');
  }
});

test('初载、手动刷新或部署回读的配置在托盘中返回时，唤醒仅补发本代普通扫描一次', async t => {
  const page = Object.assign(new EventTarget(), {visibilityState: 'visible', defaultView: new EventTarget()});
  Object.assign(globalThis, {document: page, HTMLElement: class {}});
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'document');
    Reflect.deleteProperty(globalThis, 'HTMLElement');
  });
  for (const phase of ['initial', 'manual', 'apply']) {
    const gate = Promise.withResolvers<void>();
    const scans: Ticket[] = [];
    let delay = phase === 'initial';
    let waiting = false;
    const w = await windowFor('installed', rt => {
      rt.hideToTray = async () => {};
      const {listProfiles, scanSignals} = rt;
      rt.listProfiles = async ticket => {
        if (delay) {
          waiting = true;
          await gate.promise;
        }
        return listProfiles(ticket);
      };
      rt.scanSignals = (ticket, fresh) => {
        scans.push(ticket);
        return scanSignals(ticket, fresh);
      };
    });
    delay = true;
    scans.length = 0;
    const read = phase === 'manual' ? w.actions.refresh() : phase === 'apply' ? w.actions.requestApply() : undefined;
    await flush();
    assert.ok(waiting, phase);
    w.actions.preventClose();
    await flush();
    assert.ok(w.state.inTray);
    gate.resolve();
    await read;
    await flush();
    assert.ok(ready(w.state) && !w.draft.scanInvalidated && w.draft.rows.every(r => !r.scanStale));
    assert.equal(w.draft.rows[1].scanned, null);
    await w.clock.ticks(4);
    assert.equal(scans.length, 0);
    page.defaultView.dispatchEvent(new Event('focus'));
    page.dispatchEvent(new Event('visibilitychange'));
    await flush();
    assert.equal(scans.length, 1, phase);
    assert.equal(scans[0].generation, w.state.listGeneration);
    assert.equal(scans[0].adapterGuid, A);
    assert.ok(w.draft.rows[1].scanned !== null);
    w.actions.preventClose();
    await flush();
    page.defaultView.dispatchEvent(new Event('focus'));
    await w.clock.ticks(4);
    assert.equal(scans.length, 1, phase);
    w.actions.dispose();
  }
});

test('隐藏时暂停，回到前台立即合并读取，释放后清除订阅', async () => {
  const page = Object.assign(new EventTarget(), {visibilityState: 'hidden'});
  Object.defineProperty(globalThis, 'document', {value: page, configurable: true});
  try {
    const w = await windowFor('installed');
    const calls: string[] = [];
    const {readStatus, readLink} = w.runtime;
    w.runtime.readStatus = t => {calls.push(t.job); return readStatus(t);};
    w.runtime.readLink = t => {calls.push(t.job); return readLink(t);};
    await w.clock.ticks(8);
    assert.equal(calls.length, 0);
    page.visibilityState = 'visible';
    const resume = () => page.dispatchEvent(new Event('visibilitychange'));
    resume();
    resume();
    await flush();
    assert.deepEqual(calls, ['status', 'link']);
    w.actions.dispose();
    resume();
    assert.equal(calls.length, 2);
  } finally {
    Reflect.deleteProperty(globalThis, 'document');
  }
});

test('扫描冷却单次补扫，切卡、刷新、关闭都取消旧定时器', async () => {
  const scans: string[] = [];
  const w = await windowFor('installed', rt => {
    rt.scanSignals = async t => {
      scans.push(t.adapterGuid!);
      return {adapterGuid: t.adapterGuid!, state: 'cooldown', quality: {}, notice: ''};
    };
  });
  await w.clock.ticks(3);
  assert.deepEqual(scans, [A]);
  await w.actions.selectAdapter(B);
  await w.clock.ticks(2);
  await w.actions.refresh();
  await w.clock.ticks(3);
  assert.deepEqual(scans, [A, B, B]);
  await w.clock.ticks(6);
  assert.deepEqual(scans, [A, B, B, B]);
  await w.actions.refresh();
  await flush();
  assert.equal(w.clock.timers.size, 1);
  w.actions.dispose();
  assert.equal(w.clock.timers.size, 0);
  await w.clock.ticks(5);
  assert.equal(scans.length, 5);
});

test('冷却中取消授权或部署失败，按剩余时间或立即恢复一次补扫', async () => {
  for (const cancelled of [true, false]) {
    let scans = 0;
    const w = await windowFor('installed', rt => {
      rt.scanSignals = async t => ({adapterGuid: t.adapterGuid!, state: ++scans === 1 ? 'cooldown' : 'fresh',
        quality: {}, notice: ''});
    });
    const hold = Promise.withResolvers<never>();
    await w.clock.ticks(2);
    w.runtime.remove = () => hold.promise;
    w.actions.requestRemove();
    const pending = w.actions.confirm();
    if (!cancelled) await w.clock.ticks(3);
    hold.reject({message: '模拟部署失败', win32Code: cancelled ? 1223 : 5});
    await pending;
    if (cancelled) {
      await w.clock.ticks(1);
      assert.equal(scans, 1);
      await w.clock.ticks(1);
    }
    await flush();
    assert.equal(w.state.scan?.state, 'fresh');
    await w.clock.ticks(12);
    assert.equal(scans, 2);
    w.actions.dispose();
  }
});

test('首次核实期间阻止部署，服务读取失败允许应用且手动刷新绕过退避', async () => {
  const wait = Promise.withResolvers<void>();
  let reads = 0;
  const w = await windowFor('installed', rt => {
    const read = rt.readStatus;
    rt.readStatus = async t => {
      if (++reads === 1) await wait.promise;
      return read(t);
    };
  });
  assert.ok(ready(w.state) && !canDeploy(w.state));
  w.actions.requestApply();
  assert.ok(!w.state.busy);
  wait.reject(new Error('status'));
  await flush();
  assert.ok(canDeploy(w.state) && !canRemove(w.state));
  assert.match(notice(w.state).message, /按实际注册状态安装或重启/);
  await w.actions.refresh();
  await flush();
  assert.ok(canRemove(w.state));
  assert.equal(reads, 2);
  w.actions.dispose();
});

test('部署完成后等待状态回读，失败时只提示已执行且状态待核实', async () => {
  for (const apply of [true, false]) {
    const w = await windowFor('installed');
    const wait = Promise.withResolvers<never>();
    w.runtime.readStatus = () => wait.promise;
    if (!apply) w.actions.requestRemove();
    const done = apply ? w.actions.requestApply() : w.actions.confirm();
    await flush();
    assert.ok(!w.state.busy && !w.state.refreshing && ready(w.state));
    assert.ok(w.state.deploying && w.actions.protectClose);
    const generation = w.state.listGeneration;
    await w.actions.selectAdapter(B);
    await w.actions.refresh();
    assert.equal(w.state.listGeneration, generation);
    assert.equal(w.state.selectedAdapter, A);
    assert.ok(w.state.deploying && w.actions.protectClose);
    assert.equal(w.state.hint, null);
    assert.ok(w.actions.preventClose(true));
    assert.equal(w.state.closeIntent, 'confirm');
    wait.reject(new Error('unavailable'));
    await done;
    assert.ok(!w.state.deploying && !w.actions.protectClose);
    assert.ok(w.state.serviceError && !w.state.service);
    assert.deepEqual(notice(w.state), {tone: 'warning', message: apply
      ? '守护配置已写入，但当前服务运行状态暂不可核实，请刷新或查看日志。'
      : '卸载指令已执行，但当前服务状态暂不可核实，请刷新确认。'});
    w.actions.dispose();
  }
});

test('服务回读与部署结论相反时给出警告，后续状态反转也撤销成功提示', async () => {
  for (const apply of [true, false]) for (const immediate of [true, false]) {
    const w = await windowFor('installed');
    const opposite = {...w.state.service!, installed: true, running: !apply};
    if (immediate) w.runtime.readStatus = async () => opposite;
    if (apply) await w.actions.requestApply();
    else {
      w.actions.requestRemove();
      await w.actions.confirm();
    }
    if (immediate) {
      assert.equal(notice(w.state).tone, 'warning');
      assert.match(notice(w.state).message, apply ? /当前未运行/ : /仍处于注册状态/);
    } else {
      assert.equal(notice(w.state).tone, 'positive');
      w.runtime.readStatus = async () => opposite;
      await w.clock.ticks(1);
      assert.equal(w.state.hint, null);
    }
    w.actions.dispose();
  }
});

test('轮询或刷新核实启动及注销后撤销过渡告警，保留事务自身的警告', async () => {
  for (const apply of [true, false]) for (const persistent of [true, false]) {
    const w = await windowFor('installed');
    const {readStatus, apply: save, remove} = w.runtime;
    const opposite = {...w.state.service!, installed: true, running: !apply};
    w.runtime.readStatus = async () => opposite;
    const warnings = persistent ? ['日志归档失败'] : [];
    w.runtime.apply = async req => ({...await save(req), warnings});
    w.runtime.remove = async req => ({...await remove(req), warnings});
    if (apply) await w.actions.requestApply();
    else {
      w.actions.requestRemove();
      await w.actions.confirm();
    }
    const stale = apply ? /当前未运行/ : /仍处于注册状态/;
    await w.clock.ticks(1);
    assert.match(notice(w.state).message, stale);
    w.runtime.readStatus = readStatus;
    if (persistent) await w.actions.refresh();
    else await w.clock.ticks(1);
    assert.doesNotMatch(notice(w.state).message, stale);
    await w.clock.ticks(1);
    if (persistent) assert.deepEqual(notice(w.state), {tone: 'warning', message: warnings[0]});
    else assert.equal(w.state.hint, null);
    w.actions.dispose();
  }
});

test('首次配置或列表回读失败优先展示读取错误，手动刷新恢复后仍保留部署事务警告', async () => {
  for (const apply of [true, false]) for (const failure of ['config', 'profiles'] as const) {
    const w = await windowFor('installed');
    const {readConfig, listProfiles, apply: save, remove} = w.runtime;
    w.runtime.apply = async req => ({...await save(req), warnings: ['备份未清理']});
    w.runtime.remove = async req => ({...await remove(req), warnings: ['备份未清理']});
    if (failure === 'config') w.runtime.readConfig = async () => ({baseline: {kind: 'unreadable', reason: '暂不可读'}, settings: null});
    else w.runtime.listProfiles = async () => {throw new Error('列表读取失败');};
    if (apply) await w.actions.requestApply();
    else {
      w.actions.requestRemove();
      await w.actions.confirm();
    }
    assert.match(notice(w.state).message, failure === 'config' ? /配置暂时无法读取/ : /列表读取失败/);
    w.runtime.readConfig = readConfig;
    w.runtime.listProfiles = listProfiles;
    await w.actions.refresh();
    assert.deepEqual(notice(w.state), {tone: 'warning', message: '备份未清理'});
    await w.clock.ticks(1);
    assert.deepEqual(notice(w.state), {tone: 'warning', message: '备份未清理'});
    w.actions.dispose();
  }
});

test('确认退出或部署后延迟退出失败时保留草稿和轮询，可继续编辑并重新退出', async () => {
  for (const deferred of [false, true]) {
    const w = await windowFor('installed');
    const rowId = w.draft.rows[3].rowId;
    let attempts = 0;
    w.runtime.destroyWindow = async () => {
      if (++attempts === 1) throw new Error('模拟窗口关闭失败');
    };
    if (deferred) {
      const done = w.actions.requestApply();
      assert.ok(w.actions.preventClose());
      assert.equal(w.state.closeIntent, 'deferred');
      await done;
    } else {
      w.actions.toggle(rowId);
      assert.ok(w.actions.preventClose());
      assert.equal(w.state.closeIntent, 'confirm');
      await w.actions.destroyWindow(true);
    }
    assert.equal(w.state.closeIntent, 'idle');
    assert.deepEqual(notice(w.state), {tone: 'warning', message: '模拟窗口关闭失败'});
    assert.equal(w.state.dirty, !deferred);
    assert.equal(w.draft.rows[3].checked, !deferred);
    assert.equal(w.clock.callbacks.size, 1);
    w.actions.toggle(rowId);
    assert.equal(w.draft.rows[3].checked, deferred);
    if (w.state.dirty) w.actions.preventClose();
    await w.actions.destroyWindow(w.state.dirty);
    assert.equal(attempts, 2);
    assert.equal(w.clock.callbacks.size, 0);
  }
});

test('忙碌时合并关闭请求，事务结束按草稿和失败弹窗决定关闭、确认或保留窗口', async () => {
  for (const outcome of ['success', 'cancel', 'failure', 'dirtyFailure']) {
    const w = await windowFor('installed');
    const gate = Promise.withResolvers<void>();
    let destroyed = 0;
    w.runtime.destroyWindow = async () => {destroyed++;};
    const validate = w.runtime.validateApply;
    w.runtime.validateApply = async req => {
      await gate.promise;
      if (outcome === 'success') return validate(req);
      if (outcome === 'cancel') throw {message: '拒绝授权', win32Code: 1223};
      throw new Error('校验失败');
    };
    if (outcome !== 'failure') w.actions.toggle(w.draft.rows[3].rowId);
    const done = w.actions.requestApply();
    assert.ok(w.state.busy && w.actions.protectClose);
    for (let i = 0; i < 2; ++i) assert.ok(w.actions.preventClose());
    assert.equal(w.state.closeIntent, 'deferred');
    assert.equal(destroyed, 0);
    gate.resolve();
    await done;
    assert.equal(destroyed, outcome === 'success' ? 1 : 0);
    assert.equal(w.state.closeIntent, outcome === 'cancel' || outcome === 'dirtyFailure' ? 'confirm' : 'idle');
    assert.equal(w.state.dialog?.kind === 'failure', outcome === 'failure' || outcome === 'dirtyFailure');
    if (destroyed) assert.equal(w.clock.callbacks.size, 0);
    w.actions.dispose();
  }
});

test('部署中改用托盘隐藏立即清除旧延迟退出意图，完成后不销毁也不静默弹框，后续显式退出正常唤回窗口', async () => {
  for (const dirty of [false, true]) {
    const w = await windowFor('installed');
    const gate = Promise.withResolvers<void>();
    let destroyed = 0, hidden = 0, restored = 0;
    w.runtime.destroyWindow = async () => {destroyed++;};
    w.runtime.hideToTray = async () => {hidden++;};
    w.runtime.restoreWindow = async () => {restored++;};
    if (dirty) {
      await w.actions.selectAdapter(B);
      w.actions.toggle(w.draft.rows[0].rowId);
      await w.actions.selectAdapter(A);
    }
    w.actions.setCloseAction('exit');
    const validate = w.runtime.validateApply;
    w.runtime.validateApply = async req => {await gate.promise; return validate(req);};
    const done = w.actions.requestApply();
    assert.ok(w.actions.preventClose());
    assert.equal(w.state.closeIntent, 'deferred');
    w.actions.setCloseAction('tray');
    assert.ok(w.actions.preventClose());
    assert.equal(w.state.closeIntent, 'idle');
    assert.equal(hidden, 1);
    gate.resolve();
    await done;
    assert.equal(destroyed, 0);
    assert.equal(w.state.closeIntent, 'idle');
    assert.ok(w.actions.preventClose(true));
    if (dirty) {
      assert.equal(restored, 1);
      assert.equal(w.state.closeIntent, 'confirm');
      assert.ok(w.actions.preventClose(true));
      assert.equal(restored, 2);
      assert.equal(destroyed, 0);
    } else {
      assert.equal(destroyed, 1);
    }
    w.actions.dispose();
  }
});

test('部署中两种退出顺序只保留显式确认，取消或仍待确认均不会自动销毁', async () => {
  for (const trayFirst of [false, true]) for (const cancel of [false, true]) {
    const w = await windowFor('installed');
    const gate = Promise.withResolvers<void>();
    let destroyed = 0;
    w.runtime.destroyWindow = async () => {destroyed++;};
    w.runtime.hideToTray = async () => assert.fail('直接退出不应隐藏');
    w.actions.setCloseAction('exit');
    const validate = w.runtime.validateApply;
    w.runtime.validateApply = async req => {await gate.promise; return validate(req);};
    const done = w.actions.requestApply();
    assert.ok(w.actions.preventClose(trayFirst));
    assert.ok(w.actions.preventClose(!trayFirst));
    assert.equal(w.state.closeIntent, 'confirm');
    if (cancel) w.actions.cancelClose();
    gate.resolve();
    await done;
    assert.equal(w.state.closeIntent, cancel ? 'idle' : 'confirm');
    assert.ok(!w.state.dirty && !w.state.busy && !w.state.refreshing);
    assert.equal(destroyed, 0);
    w.actions.dispose();
  }
});

test('状态连续失败 240 秒立即清除旧成功事实，禁止确认卸载并自动恢复', async () => {
  const w = await windowFor('installed');
  const read = w.runtime.readStatus;
  assert.ok(canRemove(w.state) && w.state.service?.target === 'reachable');
  w.actions.requestRemove();
  let failures = 0;
  w.runtime.readStatus = async () => {failures++; throw new Error('SCM unavailable');};
  await w.clock.ticks(1);
  assert.ok(w.state.serviceError && !canRemove(w.state));
  await w.actions.confirm();
  await w.clock.ticks(79);
  assert.equal(w.clock.ms, 240000);
  const failed = w.state;
  assert.equal(failed.service, null);
  assert.ok(failed.serviceError && !canRemove(failed));
  assert.ok(failures > 4 && failures < 15);
  w.runtime.readStatus = read;
  await w.clock.ticks(10);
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

test('切换中、未知和失败不会把枚举的连接态改成断开', async () => {
  const w = await windowFor('installed');
  const link = w.state.link!;
  for (const state of ['transitioning', 'unknown'] as const) {
    w.runtime.readLink = async () => ({...link, state, connected: false, profileName: null});
    await w.clock.ticks(4);
    assert.ok(w.state.adapters[0].connected);
    assert.equal(w.state.link?.quality, null);
    assert.equal(linkLabel(w.state.link, w.state.linkError), state === 'transitioning' ? '切换中' : '状态未知');
  }
  w.runtime.readLink = async () => {throw new Error('failed');};
  await w.clock.ticks(4);
  assert.ok(w.state.adapters[0].connected);
  assert.equal(linkLabel(w.state.link, w.state.linkError), '状态未知');
  w.actions.dispose();
});

test('检测结果绑定检测时的配置名与 SSID，过渡和未知态保留，切网、断开或关闭射频失效', async () => {
  const w = await windowFor('installed');
  const original = w.state.link!;
  w.runtime.probe = async () => ({online: true, scope: 'Internet', detail: 'ok'});
  await w.actions.probe();
  const probe = w.state.probe;
  assert.ok(probe);
  const observed = (state: typeof w.state, change: Partial<LinkSnapshot>) =>
    reducer(state, {type: 'link', link: {...original, ...change}, observation: 5});
  for (const state of ['transitioning', 'unknown'] as const) {
    const pending = observed(w.state, {state, connected: false, profileName: null, ssid: null});
    assert.equal(pending.probe, probe);
    assert.equal(observed(pending, {quality: 12}).probe, probe);
    assert.equal(observed(pending, {profileName: 'Other'}).probe, null);
    assert.equal(observed(pending, {ssid: 'Other'}).probe, null);
    assert.equal(observed(pending, {radio: 'off'}).probe, null);
    assert.equal(observed(pending, {state: undefined, connected: false}).probe, null);
  }
  const late = Promise.withResolvers<Health>();
  w.runtime.probe = () => late.promise;
  const done = w.actions.probe();
  w.runtime.readLink = async () => ({...original, ssid: 'Changed'});
  await w.clock.ticks(4);
  late.resolve(probe.health);
  await done;
  assert.equal(w.state.probe, null);
  assert.equal(w.state.probing, false);

  // Round-9 F-05: consecutive stable samples with colliding lossy display string U+FFFD but distinct raw ssidHex
  // ('80' -> '81') must invalidate probe and mark row signal cache stale!
  const firstRawState = observed(w.state, {ssid: '\uFFFD', ssidHex: '80', quality: 84});
  const withProbeOnRaw80 = {...firstRawState, probe};
  assert.equal(observed(withProbeOnRaw80, {ssid: '\uFFFD', ssidHex: '80', quality: 82}).probe, probe);
  const switchedToRaw81 = observed(withProbeOnRaw80, {ssid: '\uFFFD', ssidHex: '81', quality: 82});
  assert.equal(switchedToRaw81.probe, null);
  const targetRow = switchedToRaw81.drafts.get(original.adapterGuid)!.rows.find(r => r.profile.name === original.profileName)!;
  assert.equal(targetRow.scanStale, true);
  assert.equal(targetRow.live, null);

  // Round-10 F-08: raw byte 0xFF ('FF') vs literal ASCII SSID 'raw:FF' ('7261773A4646' or UTF-8 fallback)
  // must NEVER collide in canonicalSsidKey in either direction.
  const rawFfState = {...observed(w.state, {ssid: '\uFFFD', ssidHex: 'FF', quality: 80}), probe};
  const switchedToAsciiRawFf = observed(rawFfState, {ssid: 'raw:FF', ssidHex: '7261773A4646', quality: 79});
  assert.equal(switchedToAsciiRawFf.probe, null);
  assert.equal(
    switchedToAsciiRawFf.drafts.get(original.adapterGuid)!.rows.find(r => r.profile.name === original.profileName)!.scanStale,
    true,
  );
  const asciiFallbackState = {...observed(w.state, {ssid: 'raw:FF', ssidHex: undefined, quality: 78}), probe};
  const switchedBackToRawFf = observed(asciiFallbackState, {ssid: '\uFFFD', ssidHex: 'FF', quality: 77});
  assert.equal(switchedBackToRawFf.probe, null);
  assert.equal(
    switchedBackToRawFf.drafts.get(original.adapterGuid)!.rows.find(r => r.profile.name === original.profileName)!.scanStale,
    true,
  );
  w.actions.dispose();
});

test('同名配置观测到不同已知 SSID 时不误标当前网络，连接回包 SSID 不一致直接告警', async () => {
  const {linkMatchesProfile} = await import('../src/state/selectors.ts');
  const w = await windowFor('installed');
  const original = w.state.link!;
  const draft = w.state.drafts.get(original.adapterGuid)!;
  const activeRow = draft.rows.find(r => r.profile.name === original.profileName)!;
  assert.equal(linkMatchesProfile(w.state.link, activeRow.profile), true);

  // Simulate passive link reporting same profileName with a different known SSID ('Rogue-AP' / '526F6775652D4150'):
  w.runtime.readLink = async () => ({
    ...original,
    connected: true,
    profileName: activeRow.profile.name,
    ssid: 'Rogue-AP',
    ssidHex: '526F6775652D4150',
    quality: 93,
  });
  await w.clock.ticks(4);
  assert.equal(linkMatchesProfile(w.state.link, activeRow.profile), false);
  assert.equal(w.state.drafts.get(original.adapterGuid)!.rows.find(r => r.rowId === activeRow.rowId)!.live, null);

  // Attempting to connect to activeRow must NOT short-circuit, and if connectProfile returns connected=true
  // while link still carries the mismatched SSID, controller emits a warning instead of positive confirmation.
  let connectCalls = 0;
  w.runtime.connectProfile = async () => {
    connectCalls += 1;
    return {
      adapterGuid: original.adapterGuid,
      profileName: activeRow.profile.name,
      connected: true,
      detail: '已切换至 ' + activeRow.profile.name,
      link: {
        ...original,
        connected: true,
        profileName: activeRow.profile.name,
        ssid: 'Rogue-AP',
        ssidHex: '526F6775652D4150',
      },
    };
  };
  await w.actions.connectProfile(activeRow.rowId);
  assert.equal(connectCalls, 1);
  assert.equal(w.state.hint?.tone, 'warning');
  assert.match(w.state.hint?.message ?? '', /未能确认切换至/);
  w.actions.dispose();
});

test('链路失效立即取消检测，回到原网络或变为未知也不接纳迟到的结果和错误', async () => {
  for (const change of [null, {radio: 'off'}, {connected: false, state: 'disconnected'},
    {profileName: 'Other'}, {ssid: 'Other'}] as const) {
    for (const reject of [false, true]) {
      const w = await windowFor('installed');
      const link = w.state.link!;
      const cancelled: string[] = [];
      w.runtime.cancel = async t => {cancelled.push(t.job);};
      const late = Promise.withResolvers<Health>();
      w.runtime.probe = () => late.promise;
      const generation = w.state.probeGeneration;
      const done = w.actions.probe();
      w.runtime.readLink = async () => ({...link, connected: false, state: 'transitioning', profileName: null, ssid: null});
      await w.clock.ticks(4);
      assert.ok(w.state.probing);
      assert.equal(w.state.probeGeneration, generation);
      w.runtime.readLink = async () => {
        if (!change) throw new Error('lost');
        return {...link, ...change};
      };
      await w.clock.ticks(4);
      assert.deepEqual(cancelled, ['probe']);
      assert.ok(w.state.probeGeneration > generation);
      assert.equal(w.state.probing, false);
      w.runtime.readLink = async () => reject ? {...link, state: 'unknown', connected: false} : link;
      await w.clock.ticks(4);
      if (reject) late.reject(new Error('过期错误'));
      else late.resolve({online: true, scope: 'Internet', detail: '过期结果'});
      await done;
      assert.equal(w.state.probe, null);
      assert.equal(w.state.probeError, null);
      w.actions.dispose();
    }
  }
});

test('切换网卡和链路读取失败都清理已有检测错误', async () => {
  const w = await windowFor('installed');
  w.runtime.probe = async () => {throw new Error('检测失败');};
  await w.actions.probe();
  assert.equal(w.state.probeError, '检测失败');
  const generation = w.state.probeGeneration;
  await w.actions.selectAdapter(B);
  assert.ok(w.state.probeGeneration > generation);
  assert.equal(w.state.probeError, null);
  await flush();
  await w.actions.probe();
  assert.equal(w.state.probeError, '检测失败');
  w.runtime.readLink = async () => {throw new Error('link unavailable');};
  await w.clock.ticks(4);
  assert.equal(w.state.probeError, null);
  w.actions.dispose();
});

test('断开与重连同步选择器，链路读取失败清理实时信号及检测结果', async () => {
  const w = await windowFor('installed');
  const link = w.state.link!;
  const scanned = w.draft.rows[0].scanned;
  assert.notEqual(scanned, null);
  w.runtime.probe = async () => ({online: true, scope: 'Lan', detail: 'ok'});
  await w.actions.probe();
  assert.ok(w.state.probe);
  w.runtime.readLink = async () => ({...link, state: 'disconnected', connected: false, profileName: null, quality: null});
  await w.clock.ticks(4);
  assert.equal(w.state.adapters[0].connected, false);
  assert.equal(w.state.probe, null);
  w.runtime.readLink = async () => link;
  await w.clock.ticks(4);
  assert.ok(w.state.adapters[0].connected && w.draft.rows[0].live !== null);
  await w.actions.probe();
  assert.ok(w.state.probe);
  w.runtime.readLink = async () => {throw new Error('link unavailable');};
  await w.clock.ticks(4);
  assert.equal(w.state.link, null);
  assert.ok(w.draft.rows.every(r => r.live === null));
  assert.equal(w.draft.rows[0].scanned, scanned);
  assert.equal(w.state.probe, null);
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
    assert.deepEqual(await runtime.readUiPreferences(), {preset: 'paper', mode: 'system', closeAction: 'tray'});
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
  assert.equal(unknown.link?.quality, null);
  assert.equal(currentDraft(unknown)?.rows[0].live, null);
  assert.equal(currentDraft(unknown)?.rows[0].liveAt, 20);
  const changed = reducer(late, {type: 'link', observation: 21, link: {...link, ssid: 'different'}});
  assert.equal(changed.link?.quality, null);
  assert.equal(currentDraft(changed)?.rows[0].live, null);
  assert.equal(currentDraft(changed)?.rows[0].scanned, null);
  const delayed = reducer(changed, {type: 'scan', observation: 20, scan: w.state.scan!});
  assert.equal(currentDraft(delayed)?.rows[0].scanned, null);
  const lost = reducer(unknown, {type: 'link', observation: 22, link: {...link, connected: false, profileName: null, quality: null}});
  assert.equal(currentDraft(lost)?.rows[0].live, null);
  w.actions.dispose();
});

test('射频恢复后仅新扫描可恢复信号，关闭前或关闭中的扫描均无效', async () => {
  const w = await windowFor('installed');
  const scan = w.state.scan!;
  const link = w.state.link!;
  assert.ok(w.draft.rows.some(r => r.scanned !== null));
  const off = reducer(w.state, {type: 'link', observation: 10, link: {...link, radio: 'off'}});
  assert.equal(off.scan, null);
  assert.ok(currentDraft(off)!.rows.every(r => r.scanned === null && r.live === null));
  assert.equal(reducer(off, {type: 'scan', observation: 11, scan}), off);
  const on = reducer(off, {type: 'link', observation: 12, link: {...link, connected: false, state: 'disconnected'}});
  const delayed = reducer(on, {type: 'scan', observation: 9, scan});
  assert.ok(currentDraft(delayed)!.rows.every(r => r.scanned === null && r.live === null));
  const refreshed = reducer(delayed, {type: 'profiles', profiles: w.draft.rows.map(r => r.profile)});
  assert.equal(currentDraft(refreshed)!.scanInvalidated, true);
  for (const state of ['cached', 'unconfirmedCache', 'cooldown'] as const) {
    const cached = reducer(refreshed, {type: 'scan', observation: 13, scan: {...scan, state}});
    assert.ok(currentDraft(cached)!.rows.every(r => r.scanned === null));
    assert.ok(currentDraft(cached)!.scanInvalidated);
  }
  const fresh = reducer(refreshed, {type: 'scan', observation: 14, scan});
  assert.equal(currentDraft(fresh)!.scanInvalidated, false);
  assert.ok(currentDraft(fresh)!.rows.some(r => r.scanned !== null));
  w.actions.dispose();
});

test('保存另一网卡后重建原网卡草稿仍拒绝射频关闭前的缓存', async () => {
  const w = await windowFor('installed');
  const scan = w.state.scan!;
  const off = reducer(w.state, {type: 'link', observation: 10, link: {...w.state.link!, radio: 'off'}});
  const applied = reducer(off, {type: 'applied', baseline: w.state.baseline,
    settings: {...w.draft.settings, adapter: B, profiles: []}});
  assert.ok(!applied.drafts.has(A));
  assert.deepEqual(applied.scanInvalidatedByAdapter, {[A]: true});
  const selected = reducer(applied, {type: 'select', generation: applied.listGeneration + 1, guid: A});
  const loaded = reducer(selected, {type: 'profiles', profiles: w.draft.rows.map(r => r.profile)});
  const cached = reducer(loaded, {type: 'scan', observation: 11, scan: {...scan, state: 'cached'}});
  assert.ok(currentDraft(cached)!.scanInvalidated);
  assert.ok(currentDraft(cached)!.rows.every(r => r.scanned === null));
  const fresh = reducer(cached, {type: 'scan', observation: 12, scan});
  assert.deepEqual(fresh.scanInvalidatedByAdapter, {});
  assert.ok(currentDraft(fresh)!.rows.some(r => r.scanned !== null));
  w.actions.dispose();
});

test('同名换 SSID 后配置短暂消失，其他行的新信号不能解除该行失效标记', async () => {
  const w = await windowFor('installed');
  const profiles = w.draft.rows.map(r => r.profile);
  const name = profiles[0].name;
  const key = A + '\0' + name;
  const scan = w.state.scan!;
  const changed = reducer(w.state, {type: 'link', observation: 10, link: {...w.state.link!, ssid: 'Renamed'}});
  const missing = reducer(changed, {type: 'profiles', profiles: profiles.slice(1)});
  const other = reducer(missing, {type: 'scan', observation: 11, scan: {...scan, quality: {'Studio-Lab': 73}}});
  assert.deepEqual(other.staleSignalSsids[key], {ssid: 'Renamed', stale: true});
  const back = reducer(other, {type: 'profiles', profiles});
  const cached = reducer(back, {type: 'scan', observation: 12, scan: {...scan, state: 'unconfirmedCache'}});
  const [first, second] = currentDraft(cached)!.rows;
  assert.equal(first.signalSsid, 'Renamed');
  assert.ok(first.scanStale && first.scanned === null);
  assert.equal(second.scanned, scan.quality[second.profile.name]);
  const fresh = reducer(cached, {type: 'scan', observation: 13, scan});
  assert.ok(!Object.hasOwn(fresh.staleSignalSsids, key));
  assert.equal(currentDraft(fresh)!.rows[0].scanned, scan.quality[name]);
  w.actions.dispose();
});

test('射频恢复主动扫描，连续命中缓存或冷却时每隔十秒重试直到拿到新结果', async () => {
  const w = await windowFor('installed');
  const link = w.state.link!;
  const scan = w.state.scan!;
  const states = ['cached', 'unconfirmedCache', 'cooldown', 'fresh'] as const;
  let scans = 0;
  w.runtime.scanSignals = async () => ({...scan, state: states[scans++]});
  w.runtime.readLink = async () => ({...link, radio: 'off'});
  await w.clock.ticks(4);
  assert.ok(w.draft.scanInvalidated);
  w.runtime.readLink = async () => link;
  await w.clock.ticks(4);
  for (let i = 1; i < states.length; i++) {
    assert.equal(scans, i);
    assert.equal(w.draft.rows[1].scanned, null);
    assert.deepEqual([...w.clock.timers.values()], [w.clock.now() + 10000]);
    await w.clock.ticks(3);
    assert.equal(scans, i);
    await w.clock.ticks(1);
  }
  assert.equal(scans, states.length);
  assert.equal(w.draft.scanInvalidated, false);
  assert.equal(w.draft.rows[1].scanned, scan.quality['Studio-Lab']);
  assert.equal(w.clock.timers.size, 0);
  w.actions.dispose();
});

test('断开、读失败或关联其他配置后同名换 SSID 仅作废该行，刷新不能恢复旧缓存', async () => {
  for (const gap of ['disconnected', 'failed', 'other']) {
    const w = await windowFor('installed');
    const link = w.state.link!;
    const scan = w.state.scan!;
    const row = () => w.draft.rows[0];
    assert.equal(row().signalSsid, link.ssid);
    w.runtime.readLink = async () => {
      if (gap === 'failed') throw new Error('读取失败');
      if (gap === 'other') return {...link, profileName: 'Studio-Lab', ssid: 'Studio-Lab'};
      return {...link, connected: false, state: 'disconnected', profileName: null, ssid: null};
    };
    await w.clock.ticks(4);
    assert.equal(row().live, null);
    assert.notEqual(row().scanned, null);
    const renamed = {...link, ssid: 'New-SSID', quality: 93};
    w.runtime.readLink = async () => renamed;
    await w.clock.ticks(4);
    assert.equal(row().signalSsid, renamed.ssid);
    assert.equal(row().live, null);
    assert.equal(row().scanned, null);
    assert.ok(row().scanStale);
    w.runtime.readLink = async () => ({...renamed, quality: null});
    w.runtime.scanSignals = async () => ({...scan, state: 'cached'});
    await w.actions.refresh();
    await flush();
    assert.equal(row().signalSsid, renamed.ssid);
    assert.ok(row().scanStale);
    assert.equal(row().scanned, null);
    assert.notEqual(w.draft.rows[1].scanned, null);
    assert.deepEqual([...w.clock.timers.values()], [w.clock.now() + 10000]);
    w.runtime.scanSignals = async () => ({...scan, quality: {'Office-5G-Lab': 47}});
    await w.clock.ticks(4);
    assert.equal(row().scanned, 47);
    assert.equal(row().signalSsid, renamed.ssid);
    assert.equal(row().scanStale, false);
    assert.equal(w.clock.timers.size, 0);
    w.actions.dispose();
  }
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
      assert.equal(log.text, transactionId + ' ' + dialog.error.message);
      assert.ok(!dialog.error.message.includes(transactionId) && log.text.split('\n').length >= 3);
      assert.match(dialog.error.message, /^2026-01-01T09:30:00\.000Z  服务启动失败/);
    } else assert.match(notice(w.state).message, /取消/);
    w.actions.dispose();
  }
});

test('部署后配置回读失败时仍等待在途诊断触发的服务状态核实完成才解除部署保护', async () => {
  const w = await windowFor('installed');
  const holdConfig = Promise.withResolvers<never>();
  const holdStatus = Promise.withResolvers<typeof w.state.service & object>();
  const originalStatus = w.runtime.readStatus;
  let afterApply = false;
  const origApply = w.runtime.apply;
  w.runtime.apply = async req => {
    const res = await origApply(req);
    afterApply = true;
    return res;
  };
  w.runtime.readConfig = t => afterApply ? holdConfig.promise : Promise.resolve({baseline: w.state.baseline, settings: w.state.saved});
  w.runtime.readStatus = t => afterApply ? holdStatus.promise : originalStatus(t);
  const deploying = w.actions.requestApply();
  await flush();
  assert.equal(w.state.deploying, true);
  assert.equal(w.state.busy, false);
  const diag = w.actions.diagnostics({source: 'status'});
  await flush();
  w.actions.closeDialog();
  holdConfig.reject(new Error('配置回读失败'));
  await flush();
  assert.equal(w.state.deploying, true);
  assert.equal(w.actions.protectClose, true);
  await w.actions.selectAdapter(B);
  assert.equal(w.state.selectedAdapter, A);
  holdStatus.resolve(await originalStatus({job: 'status', adapterGuid: A, generation: 1, seq: 1}));
  await Promise.all([deploying, diag]);
  assert.equal(w.state.deploying, false);
  w.actions.dispose();
});

test('元数据暂不可读时隐藏信号，恢复原身份接受缓存，身份变化才安排补扫', async () => {
  for (const replaced of [false, true]) {
    const w = await windowFor('installed');
    const {listProfiles} = w.runtime;
    const scan = w.state.scan!;
    const name = 'Studio-Lab';
    const row = () => w.draft.rows.find(r => r.profile.name === name)!;
    w.runtime.scanSignals = async () => ({...scan, state: 'cached'});
    w.runtime.listProfiles = async t => (await listProfiles(t)).map(p =>
      p.name === name || p.name === 'Office-5G-Lab'
        ? {...p, metadataError: 170, availability: 'unreadable', ssid: '', ssidHex: '', authTag: ''} : p);
    await w.actions.refresh();
    await flush();
    const unavailable = w.draft.rows.filter(r => r.profile.availability === 'unreadable');
    assert.equal(unavailable.length, 2);
    assert.ok(unavailable.every(r => !r.scanStale && r.live === null && r.scanned === null));
    assert.deepEqual(w.state.staleSignalSsids, {});
    assert.equal(w.clock.timers.size, 0);
    w.runtime.listProfiles = async t => (await listProfiles(t)).map(p =>
      replaced && p.name === name ? {...p, ssid: 'New', ssidHex: '4E6577'} : p);
    await w.actions.refresh();
    await flush();
    assert.equal(row().scanStale, replaced);
    assert.equal(row().scanned, replaced ? null : scan.quality[name]);
    assert.deepEqual([...w.clock.timers.values()], replaced ? [w.clock.now() + 10000] : []);
    if (!replaced) {
      await w.clock.ticks(8);
      assert.equal(w.clock.timers.size, 0);
      assert.deepEqual(w.state.staleSignalSsids, {});
    }
    w.actions.dispose();
  }
});

test('配置短暂消失后以新 SSID 重建时拒绝旧缓存信号并触发十秒补扫', async () => {
  const w = await windowFor('installed');
  const scan = w.state.scan!;
  const originalProfiles = await w.runtime.listProfiles({job: 'profiles', adapterGuid: A, generation: 1, seq: 1});
  assert.equal(w.draft.rows[1].scanned, scan.quality['Studio-Lab']);
  w.runtime.listProfiles = async () => originalProfiles.filter(p => p.name !== 'Studio-Lab');
  w.runtime.scanSignals = async () => ({...scan, state: 'cached'});
  await w.actions.refresh();
  assert.equal(w.draft.rows.some(r => r.profile.name === 'Studio-Lab'), false);
  w.runtime.listProfiles = async () => originalProfiles.map(p =>
    p.name === 'Studio-Lab' ? {...p, ssid: 'New', ssidHex: '4E6577'} : p);
  await w.actions.refresh();
  await flush();
  const recreated = w.draft.rows.find(r => r.profile.name === 'Studio-Lab')!;
  assert.equal(recreated.identityChanged, true);
  assert.equal(recreated.scanStale, true);
  assert.equal(recreated.scanned, null);
  assert.deepEqual([...w.clock.timers.values()], [w.clock.now() + 10000]);
  w.runtime.scanSignals = async () => ({...scan, state: 'fresh', quality: {...scan.quality, 'Studio-Lab': 52}});
  await w.clock.ticks(4);
  assert.equal(w.draft.rows.find(r => r.profile.name === 'Studio-Lab')!.scanned, 52);
  w.actions.dispose();
});

test('可见性过滤隐藏的无线配置在移除并以新 SSID 重建后同样拒绝旧缓存信号并触发补扫', async () => {
  const originalProfiles = await createMockRuntime('installed').listProfiles({job: 'profiles', adapterGuid: A, generation: 1, seq: 1});
  const base = originalProfiles.find(p => p.name === 'Studio-Lab')!;
  const w = await windowFor('installed', rt => {
    const origScan = rt.scanSignals;
    rt.listProfiles = async () => originalProfiles.map(p =>
      p.name === 'Studio-Lab' ? {...p, hasKey: false, availability: 'locked' as const} : p);
    rt.scanSignals = async (t, fresh) => ({...(await origScan(t, fresh)), state: 'fresh', quality: {'Office-5G-Lab': 88, 'Studio-Lab': 74}});
  });
  assert.equal(w.draft.rows.some(r => r.profile.name === 'Studio-Lab'), false);
  const cachedScan = {...w.state.scan!, state: 'cached' as const, quality: {'Office-5G-Lab': 88, 'Studio-Lab': 74}};
  w.runtime.listProfiles = async () => originalProfiles.filter(p => p.name !== 'Studio-Lab');
  w.runtime.scanSignals = async () => cachedScan;
  await w.actions.refresh();
  w.runtime.listProfiles = async () => originalProfiles.map(p =>
    p.name === 'Studio-Lab' ? {...base, ssid: 'New', ssidHex: '4E6577'} : p);
  await w.actions.refresh();
  await flush();
  const recreated = w.draft.rows.find(r => r.profile.name === 'Studio-Lab')!;
  assert.equal(recreated.scanStale, true);
  assert.equal(recreated.scanned, null);
  assert.deepEqual([...w.clock.timers.values()], [w.clock.now() + 10000]);
  w.actions.dispose();
});

test('显式重选身份变更的旧版仅名称配置会标记脏状态，保护直接退出与跨网卡部署草稿', async () => {
  let destroyed = 0, applied = 0;
  const w = await windowFor('installed', rt => {
    legacyProfile(rt, 'Office-5G-Lab');
    const apply = rt.apply;
    rt.apply = req => {applied++; return apply(req);};
    rt.destroyWindow = async () => {destroyed++;};
  });
  assert.equal(w.state.dirty, false);
  assert.equal(w.actions.protectClose, false);
  const list = w.runtime.listProfiles;
  w.runtime.listProfiles = async t => (await list(t)).map(p => t.adapterGuid === A && p.name === 'Office-5G-Lab'
    ? {...p, ssid: 'abc', ssidHex: '616263'} : p);
  await w.actions.refresh();
  await flush();
  const row = () => w.draft.rows.find(r => r.profile.name === 'Office-5G-Lab')!;
  assert.equal(row().checked, false);
  assert.equal(row().identityChanged, true);
  w.actions.toggle(row().rowId);
  assert.equal(row().checked, true);
  assert.equal(row().identityChanged, true);
  assert.equal(w.draft.edited, true);
  assert.equal(w.state.dirty, true);
  assert.equal(w.actions.protectClose, true);
  w.actions.setCloseAction('exit');
  assert.ok(w.actions.preventClose());
  assert.equal(w.state.closeIntent, 'confirm');
  assert.equal(destroyed, 0);
  w.actions.cancelClose();
  await w.actions.selectAdapter(B);
  w.actions.toggle(w.draft.rows[0].rowId);
  await w.actions.requestApply();
  const flow = w.state.dialog;
  assert.ok(flow?.kind === 'apply' && flow.steps[0].kind === 'switchAdapter');
  await w.actions.confirm();
  assert.equal(applied, 1);
  assert.equal(w.state.saved?.adapter, B);
  assert.equal(w.state.externalChange, false);
  await w.actions.selectAdapter(A);
  await flush();
  assert.equal(row().checked, true);
  assert.equal(row().identityChanged, true);
  assert.ok(w.draft.edited && w.draft.changedIdentities.has(row().profile.name));
  assert.equal(w.state.dirty, true);
  assert.equal(w.actions.protectClose, true);
  w.actions.dispose();
});

test('托盘隐藏期间挂起陈旧信号补扫定时器并阻止在途扫描重新排程，唤醒后仅补扫一次', async () => {
  const page = Object.assign(new EventTarget(), {visibilityState: 'visible', defaultView: new EventTarget()});
  Object.defineProperty(globalThis, 'document', {value: page, configurable: true});
  try {
    const w = await windowFor('installed', rt => {rt.hideToTray = async () => {};});
    const scan = w.state.scan!;
    const originalProfiles = await w.runtime.listProfiles({job: 'profiles', adapterGuid: A, generation: 1, seq: 1});
    let scans = 0;
    let pendingScan: PromiseWithResolvers<typeof scan> | null = null;
    w.runtime.listProfiles = async () => originalProfiles.map(p =>
      p.name === 'Studio-Lab' ? {...p, ssid: 'Renamed', ssidHex: '52656E616D6564'} : p);
    w.runtime.scanSignals = async () => {
      scans++;
      if (pendingScan) return pendingScan.promise;
      return {...scan, state: 'unconfirmedCache'};
    };
    await w.actions.refresh();
    await flush();
    assert.equal(scans, 1);
    assert.equal(w.clock.timers.size, 1);
    w.actions.preventClose();
    await flush();
    assert.equal(w.state.inTray, true);
    assert.equal(w.clock.timers.size, 0);
    await w.clock.ticks(20);
    assert.equal(scans, 1);
    assert.equal(w.clock.timers.size, 0);
    page.defaultView.dispatchEvent(new Event('focus'));
    await flush();
    assert.equal(w.state.inTray, false);
    assert.equal(scans, 2);
    assert.equal(w.clock.timers.size, 1);
    pendingScan = Promise.withResolvers<typeof scan>();
    await w.clock.ticks(4);
    assert.equal(scans, 3);
    w.actions.preventClose();
    await flush();
    assert.equal(w.state.inTray, true);
    pendingScan.resolve({...scan, state: 'unconfirmedCache'});
    pendingScan = null;
    await flush();
    assert.equal(w.clock.timers.size, 0);
    await w.clock.ticks(20);
    assert.equal(scans, 3);
    w.runtime.scanSignals = async () => {
      scans++;
      return {...scan, state: 'fresh', quality: {...scan.quality, 'Studio-Lab': 63}};
    };
    page.defaultView.dispatchEvent(new Event('focus'));
    await flush();
    assert.equal(scans, 4);
    assert.equal(w.draft.rows.find(r => r.profile.name === 'Studio-Lab')!.scanned, 63);
    assert.equal(w.clock.timers.size, 0);
    w.actions.dispose();
  } finally {
    Reflect.deleteProperty(globalThis, 'document');
  }
});

test('退出宽限期内再次切换主题或关闭偏好仍立即以更高版本号提交至原生层', async () => {
  const submitted: Array<[string, number | undefined]> = [];
  let destroyed = false;
  const w = await windowFor('installed', rt => {
    rt.destroyWindow = async () => {destroyed = true;};
    rt.saveUiPreferences = (prefs, seq) => {
      submitted.push([prefs.closeAction ?? 'tray', seq]);
      return new Promise(() => {});
    };
  });
  const step = async (ms: number) => {
    w.clock.ms += ms;
    for (const [run, due] of [...w.clock.timers]) {
      if (due <= w.clock.ms) {
        w.clock.timers.delete(run);
        run();
      }
    }
    await flush();
  };
  w.actions.setCloseAction('exit');
  w.actions.saveTheme({preset: 'paper', mode: 'light', closeAction: 'tray'});
  w.actions.saveTheme({preset: 'paper', mode: 'light', closeAction: 'exit'});
  const closing = w.actions.destroyWindow();
  await step(500);
  assert.equal(submitted.length, 2);
  assert.equal(submitted[1][0], 'exit');
  await step(100);
  w.actions.saveTheme({preset: 'paper', mode: 'light', closeAction: 'tray'});
  await flush();
  assert.equal(submitted.length, 3);
  assert.equal(submitted[2][0], 'tray');
  assert.ok((submitted[2][1] ?? 0) > (submitted[1][1] ?? 0));
  await step(150);
  await closing;
  assert.equal(destroyed, true);
});

test('仅保存认证标记或仅保存 SSID 的部分指纹配置补齐首次身份，替换后保护连接、退出与部署确认', async () => {
  for (const uncheckFirst of [false, true]) {
    let destroyed = 0, applied = 0, connects = 0;
    const w = await windowFor('installed', rt => {
      const read = rt.readConfig;
      rt.readConfig = async t => {
        const snap = await read(t);
        if (snap.settings?.adapter === A) {
          snap.settings.profiles = [
            {name: 'Atrium-Guest', ssidHex: '', authTag: 'OPEN/NONE', allowOpen: true},
            {name: 'Studio-Lab', ssidHex: '53747564696F2D4C6162', authTag: '', allowOpen: false},
          ];
        }
        return snap;
      };
      const apply = rt.apply;
      rt.apply = req => {applied++; return apply(req);};
      rt.destroyWindow = async () => {destroyed++;};
      const origConnect = rt.connectProfile;
      rt.connectProfile = req => {connects++; return origConnect(req);};
    });
    const guest = () => w.draft.rows.find(r => r.profile.name === 'Atrium-Guest')!;
    const studio = () => w.draft.rows.find(r => r.profile.name === 'Studio-Lab')!;
    assert.ok(guest().checked && studio().checked && !w.state.dirty);
    if (uncheckFirst) {
      w.actions.toggle(guest().rowId);
      w.actions.toggle(studio().rowId);
    }
    const list = w.runtime.listProfiles;
    w.runtime.listProfiles = async t => (await list(t)).map(p => {
      if (t.adapterGuid !== A) return p;
      if (p.name === 'Atrium-Guest') return {...p, ssid: 'NewGuest', ssidHex: '4E6577'};
      if (p.name === 'Studio-Lab') return {...p, authTag: 'WPA2PSK/TKIP'};
      return p;
    });
    await w.actions.refresh();
    await flush();
    assert.ok(guest().identityChanged && !guest().checked);
    assert.ok(studio().identityChanged && !studio().checked);
    const dialog = () => w.state.dialog;
    await w.actions.connectProfile(guest().rowId);
    assert.equal(connects, 0);
    assert.equal(dialog()?.kind, 'connect');
    w.actions.closeDialog();
    w.actions.toggle(guest().rowId);
    w.actions.toggle(studio().rowId);
    assert.ok(w.draft.edited && w.state.dirty && w.actions.protectClose);
    w.actions.setCloseAction('exit');
    assert.ok(w.actions.preventClose());
    assert.equal(w.state.closeIntent, 'confirm');
    assert.equal(destroyed, 0);
    w.actions.cancelClose();
    await w.actions.requestApply();
    const flow = dialog();
    assert.ok(flow?.kind === 'apply');
    assert.deepEqual(flow.steps.map(s => s.kind), ['identityChanged', 'openRisk']);
    const idStep = flow.steps[0];
    assert.ok(idStep.kind === 'identityChanged');
    assert.deepEqual(idStep.changes, [
      {
        name: 'Atrium-Guest',
        auth: '开放网络',
        authTag: 'OPEN/NONE',
        previousAuth: 'OPEN/NONE',
        ssidHex: '4E6577',
        previousSsidHex: '41747269756D2D4775657374',
      },
      {
        name: 'Studio-Lab',
        auth: 'WPA2',
        authTag: 'WPA2PSK/TKIP',
        previousAuth: 'WPA2PSK/AES',
      },
    ]);
    assert.equal(applied, 0);
    w.actions.dispose();
  }
});

test('配置显示名称与实际链路 SSID 不同时，冷启动与暂不可读恢复在两种返回顺序及 10 秒缓存期内均不误标信号过期', async () => {
  for (const linkFirst of [false, true]) {
    let coldGate: {scan: PromiseWithResolvers<void>; link: PromiseWithResolvers<void>} | null = {
      scan: Promise.withResolvers<void>(), link: Promise.withResolvers<void>(),
    };
    const clock = new TestClock();
    const runtime = createMockRuntime('installed', clock);
    const origList = runtime.listProfiles;
    const origLink = runtime.readLink;
    const origScan = runtime.scanSignals;
    let unreadable = false;
    runtime.listProfiles = async t => (await origList(t)).map(p => {
      if (p.name !== 'Office-5G-Lab') return p;
      return unreadable
        ? {...p, metadataError: 170, availability: 'unreadable' as const, ssid: '', ssidHex: '', authTag: ''}
        : {...p, ssid: 'Office-5G-Lab', ssidHex: '4142'};
    });
    runtime.readLink = async t => {
      if (coldGate) await coldGate.link.promise;
      return {...(await origLink(t)), profileName: 'Office-5G-Lab', ssid: 'AB', connected: true, quality: 86};
    };
    runtime.scanSignals = async (t, fresh) => {
      if (coldGate) await coldGate.scan.promise;
      const res = await origScan(t, fresh);
      return {...res, quality: {...res.quality, 'Office-5G-Lab': 82, 'Studio-Lab': 64}};
    };
    let state = initialState();
    const actions = createController(runtime, value => {state = value;}, clock);
    const starting = actions.start();
    await flush();
    if (linkFirst) {
      coldGate.link.resolve();
      await flush();
      coldGate.scan.resolve();
    } else {
      coldGate.scan.resolve();
      await flush();
      coldGate.link.resolve();
    }
    coldGate = null;
    await starting;
    await flush();
    const office = () => currentDraft(state)!.rows.find(r => r.profile.name === 'Office-5G-Lab')!;
    const studio = () => currentDraft(state)!.rows.find(r => r.profile.name === 'Studio-Lab')!;
    assert.equal(office().signalSsid, 'AB');
    assert.equal(office().live, 86);
    if (!linkFirst) assert.equal(office().scanned, 82);
    assert.equal(office().scanStale, false);
    assert.deepEqual(state.staleSignalSsids, {});
    assert.equal(clock.timers.size, 0);

    clock.ms = 3000;
    unreadable = true;
    await actions.refresh();
    await flush();
    assert.equal(office().scanStale, false);
    assert.deepEqual(state.staleSignalSsids, {});

    clock.ms = 6000;
    unreadable = false;
    coldGate = {scan: Promise.withResolvers<void>(), link: Promise.withResolvers<void>()};
    const recovering = actions.refresh();
    await flush();
    if (linkFirst) {
      coldGate.link.resolve();
      await flush();
      coldGate.scan.resolve();
    } else {
      coldGate.scan.resolve();
      await flush();
      coldGate.link.resolve();
    }
    coldGate = null;
    await recovering;
    await flush();
    assert.equal(state.scan?.state, 'cached');
    assert.equal(office().signalSsid, 'AB');
    assert.equal(office().live, 86);
    if (!linkFirst) assert.equal(office().scanned, 82);
    assert.equal(studio().scanned, 64);
    assert.equal(office().scanStale, false);
    assert.deepEqual(state.staleSignalSsids, {});
    assert.equal(clock.timers.size, 0);
    actions.dispose();
  }
});

test('同名配置真实换网后，同卡刷新在扫描与链路两种返回顺序下均由新扫描解除过期且不被旧链路覆盖', async () => {
  for (const linkFirst of [false, true]) {
    const w = await windowFor('installed', rt => {
      const list = rt.listProfiles;
      const readLink = rt.readLink;
      const scan = rt.scanSignals;
      rt.listProfiles = async t => (await list(t)).map(p =>
        p.name === 'Office-5G-Lab' ? {...p, ssid: 'AB', ssidHex: '4142'} : p);
      rt.readLink = async t => ({...(await readLink(t)), profileName: 'Office-5G-Lab', ssid: 'AB', connected: true, quality: 86});
      rt.scanSignals = async (t, fresh) => ({...(await scan(t, fresh)), state: 'fresh', quality: {'Office-5G-Lab': 80, 'Studio-Lab': 61}});
    });
    const office = () => w.draft.rows.find(r => r.profile.name === 'Office-5G-Lab')!;
    assert.equal(office().signalSsid, 'AB');
    assert.equal(office().live, 86);
    assert.equal(office().scanStale, false);

    const baseList = w.runtime.listProfiles;
    const baseLink = w.runtime.readLink;
    const baseScan = w.runtime.scanSignals;
    const holdScan = Promise.withResolvers<void>();
    const holdLink = Promise.withResolvers<void>();
    w.runtime.listProfiles = async t => (await baseList(t)).map(p =>
      p.name === 'Office-5G-Lab' ? {...p, ssid: 'CD', ssidHex: '4344'} : p);
    w.runtime.readLink = async t => {
      await holdLink.promise;
      return {...(await baseLink(t)), profileName: 'Office-5G-Lab', ssid: 'CD', connected: true, quality: 86};
    };
    w.runtime.scanSignals = async (t, fresh) => {
      await holdScan.promise;
      return {...(await baseScan(t, fresh)), state: 'fresh', quality: {'Office-5G-Lab': 82, 'Studio-Lab': 65}};
    };
    const refreshing = w.actions.refresh();
    await flush();
    if (linkFirst) {
      holdLink.resolve();
      await flush();
      holdScan.resolve();
    } else {
      holdScan.resolve();
      await flush();
      holdLink.resolve();
    }
    await refreshing;
    await flush();
    assert.equal(office().signalSsid, 'CD');
    assert.equal(office().live, 86);
    if (!linkFirst) assert.equal(office().scanned, 82);
    assert.equal(office().scanStale, false);
    assert.deepEqual(w.state.staleSignalSsids, {});
    assert.equal(w.clock.timers.size, 0);

    w.runtime.readLink = async t => ({...(await baseLink(t)), profileName: 'Office-5G-Lab', ssid: 'CD', connected: true, quality: 86});
    w.runtime.scanSignals = async (t, fresh) => ({...(await baseScan(t, fresh)), state: 'cached', quality: {'Office-5G-Lab': 82, 'Studio-Lab': 65}});
    await w.actions.refresh();
    await flush();
    assert.equal(office().signalSsid, 'CD');
    assert.equal(office().live, 86);
    assert.equal(office().scanStale, false);
    assert.deepEqual(w.state.staleSignalSsids, {});
    assert.equal(w.clock.timers.size, 0);
    w.actions.dispose();
  }
});

test('前导 UTF-8 BOM 的十六进制 SSID 与仅改变 XML 表示形式的配置在双返回顺序下均不误判信号失效', async () => {
  for (const [ssidHex, linkSsid] of [['EFBBBF4142', '\uFEFFAB'], ['EFBBBF', '\uFEFF']] as const) {
    for (const linkFirst of [false, true]) {
      let gate: {scan: PromiseWithResolvers<void>; link: PromiseWithResolvers<void>} | null = {
        scan: Promise.withResolvers<void>(), link: Promise.withResolvers<void>(),
      };
      const clock = new TestClock();
      const runtime = createMockRuntime('installed', clock);
      const origRead = runtime.readConfig;
      const origList = runtime.listProfiles;
      const origLink = runtime.readLink;
      const origScan = runtime.scanSignals;
      let mode: 'hexOnly' | 'unreadable' | 'withName' = 'hexOnly';
      runtime.readConfig = async t => {
        const snap = await origRead(t);
        if (snap.settings) snap.settings.profiles[0].ssidHex = ssidHex;
        return snap;
      };
      runtime.listProfiles = async t => (await origList(t)).map(p => {
        if (p.name !== 'Office-5G-Lab') return p;
        if (mode === 'unreadable') return {...p, metadataError: 170, availability: 'unreadable' as const, ssid: '', ssidHex: '', authTag: ''};
        return {...p, ssid: mode === 'withName' ? linkSsid : 'Office-5G-Lab', ssidHex};
      });
      runtime.readLink = async t => {
        if (gate) await gate.link.promise;
        return {...(await origLink(t)), profileName: 'Office-5G-Lab', ssid: linkSsid, connected: true, quality: 86};
      };
      runtime.scanSignals = async (t, fresh) => {
        if (gate) await gate.scan.promise;
        const res = await origScan(t, fresh);
        return {...res, quality: {...res.quality, 'Office-5G-Lab': 81, 'Studio-Lab': 64}};
      };
      let state = initialState();
      const actions = createController(runtime, value => {state = value;}, clock);
      const starting = actions.start();
      await flush();
      if (linkFirst) {
        gate.link.resolve();
        await flush();
        gate.scan.resolve();
      } else {
        gate.scan.resolve();
        await flush();
        gate.link.resolve();
      }
      gate = null;
      await starting;
      await flush();
      const office = () => currentDraft(state)!.rows.find(r => r.profile.name === 'Office-5G-Lab')!;
      assert.equal(office().signalSsid, linkSsid);
      assert.equal(office().live, 86);
      assert.equal(office().scanStale, false);
      assert.equal(clock.timers.size, 0);

      clock.ms = 3000;
      mode = 'unreadable';
      await actions.refresh();
      await flush();
      assert.equal(office().scanStale, false);

      clock.ms = 6000;
      mode = 'withName';
      gate = {scan: Promise.withResolvers<void>(), link: Promise.withResolvers<void>()};
      const r1 = actions.refresh();
      await flush();
      if (linkFirst) {
        gate.link.resolve();
        await flush();
        gate.scan.resolve();
      } else {
        gate.scan.resolve();
        await flush();
        gate.link.resolve();
      }
      gate = null;
      await r1;
      await flush();
      assert.equal(state.scan?.state, 'cached');
      assert.equal(office().identityChanged, false);
      assert.equal(office().scanStale, false);
      assert.equal(office().live, 86);
      assert.deepEqual(state.staleSignalSsids, {});
      assert.equal(clock.timers.size, 0);

      clock.ms = 7000;
      mode = 'hexOnly';
      runtime.readLink = async t => ({...(await origLink(t)), connected: false, state: 'disconnected', profileName: null, ssid: null, quality: null});
      await actions.refresh();
      await flush();
      assert.equal(office().identityChanged, false);
      assert.equal(office().scanStale, false);
      assert.equal(office().scanned, 81);
      assert.equal(clock.timers.size, 0);
      actions.dispose();
    }
  }
});

test('应用回执基线暂不可读且回读检测到外部配置冲突时，延迟退出自动取消以保留未核实设置与冲突提示', async () => {
  // Round-16 F-01
  const w = await windowFor('installed');
  let destroyed = 0;
  w.runtime.destroyWindow = async () => { destroyed += 1; };
  w.actions.setCloseAction('exit');
  w.actions.bySignal(true);

  const applyHold = Promise.withResolvers<void>();
  const origApply = w.runtime.apply;
  const origReadConfig = w.runtime.readConfig;
  w.runtime.apply = async req => {
    await applyHold.promise;
    const res = await origApply(req);
    return {...res, baseline: {kind: 'unreadable', reason: '回执暂不可读'}};
  };
  w.runtime.readConfig = async t => {
    const snap = await origReadConfig(t);
    if (snap.settings) snap.settings.bySignal = false;
    snap.baseline = {kind: 'valid', generation: '99'};
    return snap;
  };

  const pendingApply = w.actions.requestApply();
  await flush();
  w.actions.preventClose(false);
  assert.equal(w.state.closeIntent, 'deferred');

  applyHold.resolve();
  await pendingApply;
  await flush();

  assert.equal(w.state.externalChange, true);
  assert.equal(w.state.unverifiedApplied?.bySignal, true);
  assert.equal(w.state.closeIntent, 'idle');
  assert.equal(destroyed, 0, 'deferred exit must not destroy window when unverifiedApplied conflicts with disk');
  w.actions.dispose();
});

test('初始链路首次观测建立连接身份时不取消已发起的手动检测，真实切网或断联仍立即取消', async () => {
  // Round-16 F-03
  const linkHold = Promise.withResolvers<void>();
  const probeHold = Promise.withResolvers<Health>();
  const cancelled: string[] = [];
  const clock = new TestClock();
  const runtime = createMockRuntime('installed', clock);
  const origLink = runtime.readLink;
  let holdInitialLink = true;
  runtime.readLink = async t => {
    if (holdInitialLink) {
      holdInitialLink = false;
      await linkHold.promise;
    }
    return origLink(t);
  };
  runtime.probe = () => probeHold.promise;
  runtime.cancel = async t => { cancelled.push(t.job); };

  let state = initialState('exit');
  const actions = createController(runtime, next => { state = next; }, clock, 'exit');
  await actions.start();
  await flush();
  assert.equal(ready(state), true);
  assert.equal(state.lastNetwork, null);

  const probeTask = actions.probe();
  await flush();
  assert.equal(state.probing, true);

  // Release first connected link sample ('Office-5G-Lab'): must NOT cancel the active probe!
  linkHold.resolve();
  await flush();
  assert.equal(cancelled.includes('probe'), false);
  assert.equal(state.probing, true);

  probeHold.resolve({online: true, scope: 'Internet', detail: '首次检测成功'});
  await probeTask;
  assert.equal(state.probe?.health.detail, '首次检测成功');
  actions.dispose();
});

test('射频恢复冷却重试扫描已在途时取消部署，立即补发被中断的恢复扫描直至刷新信号', async () => {
  // Round-16 F-04
  const w = await windowFor('installed');
  const baseLink = w.state.link!;
  const baseScan = w.state.scan!;
  let scanCount = 0;
  let holdRetryScan: PromiseWithResolvers<void> | null = null;
  w.runtime.scanSignals = async t => {
    scanCount += 1;
    if (scanCount === 1) {
      return {...baseScan, adapterGuid: t.adapterGuid!, state: 'cooldown', quality: {}};
    }
    if (scanCount === 2 && holdRetryScan) {
      await holdRetryScan.promise;
    }
    return {...baseScan, adapterGuid: t.adapterGuid!, state: 'fresh'};
  };

  w.runtime.readLink = async () => ({...baseLink, radio: 'off', connected: false, profileName: null, ssid: null});
  await w.clock.ticks(4);
  assert.equal(w.draft.scanInvalidated, true);

  // Restore radio -> scan #1 returns 'cooldown' and arms 10s timer:
  w.runtime.readLink = async () => baseLink;
  await w.clock.ticks(4);
  assert.equal(scanCount, 1);

  // Hold scan #2 once the 10s cooldown timer fires (cooldown is now cleared and scan #2 is in flight):
  holdRetryScan = Promise.withResolvers<void>();
  await w.clock.ticks(4);
  assert.equal(scanCount, 2);

  // Start remove (cancelling in-flight scan #2) and reject with Win32 1223 UAC cancellation:
  w.runtime.remove = async () => {
    throw {kind: 'cancelled', win32Code: 1223, message: '用户取消提权'};
  };
  holdRetryScan = null;
  w.actions.requestRemove();
  await w.actions.confirm();
  await flush();

  assert.equal(scanCount, 3, 'interrupted recovery scan must automatically restart on deployment cancellation');
  assert.equal(w.draft.scanInvalidated, false);
  assert.notEqual(w.draft.rows[1].scanned, null);
  w.actions.dispose();
});

test('已观测断网后的离线探测结果在同网卡刷新期间重连时自动失效', async () => {
  // Round-17 F-01
  const w = await windowFor('installed');
  const baseLink = w.state.link!;
  w.runtime.readLink = async () => ({
    ...baseLink,
    state: 'disconnected',
    connected: false,
    profileName: null,
    ssid: null,
    ssidHex: undefined,
    quality: null,
  });
  await w.clock.ticks(4);
  assert.equal(w.state.link?.connected, false);
  assert.equal(w.state.lastNetwork, null);

  w.runtime.probe = async () => ({online: false, scope: 'Internet', detail: '断网探测结果'});
  await w.actions.probe();
  assert.equal(w.state.probe?.health.detail, '断网探测结果');
  const genBefore = w.state.probeGeneration;

  // Reconnect during same-adapter refresh: initialEstablishment must be false because adapter link was already observed.
  w.runtime.readLink = async () => baseLink;
  await w.actions.refresh();
  await flush();
  await w.clock.ticks(4);

  assert.equal(w.state.link?.connected, true);
  assert.equal(w.state.probe, null, 'offline probe result must be cleared upon reconnecting across same-adapter refresh');
  assert.ok(w.state.probeGeneration > genBefore);
  w.actions.dispose();
});

test('目标配置具有已知非空 SSID 时，缺少实测 SSID 的连接回包不视为已确认且允许重试连接', async () => {
  // Round-17 F-02
  const w = await windowFor('installed');
  const baseLink = w.state.link!;
  const studioRow = w.draft.rows.find(r => r.profile.name === 'Studio-Lab')!;
  let connectCalls = 0;
  w.runtime.connectProfile = async () => {
    connectCalls += 1;
    return {
      adapterGuid: A,
      profileName: 'Studio-Lab',
      connected: true,
      detail: '已切换至 Studio-Lab',
      link: {
        ...baseLink,
        profileName: 'Studio-Lab',
        ssid: null,
        ssidHex: undefined,
        connected: true,
      },
    };
  };

  await w.actions.connectProfile(studioRow.rowId);
  assert.equal(connectCalls, 1);
  assert.notEqual(w.state.hint?.tone, 'positive');
  assert.equal(w.state.hint?.tone, 'info');
  assert.equal(linkMatchesProfile(w.state.link, studioRow.profile), false);

  await w.actions.connectProfile(studioRow.rowId);
  assert.equal(connectCalls, 2, 'missing observed SSID must not suppress retry connection request');
  w.actions.dispose();
});

test('扫描冷却在射频关闭期间到期且随后穿插一次链路读取失败，射频恢复后仍自动恢复信号扫描', async () => {
  // Round-17 F-04
  const w = await windowFor('installed');
  const baseLink = w.state.link!;
  const baseScan = w.state.scan!;
  let scanCalls = 0;
  w.runtime.scanSignals = async t => {
    scanCalls += 1;
    if (scanCalls === 1) {
      return {...baseScan, adapterGuid: t.adapterGuid!, state: 'cooldown', quality: {}};
    }
    return {...baseScan, adapterGuid: t.adapterGuid!, state: 'fresh'};
  };

  // Refresh triggers scan #1 -> returns 'cooldown' and arms 10s cooldown timer (due at t + 10s):
  await w.actions.refresh();
  await flush();
  assert.equal(scanCalls, 1);

  // Radio turns off immediately at t + 0s (before the 10s cooldown expires):
  w.runtime.connectProfile = async () => {
    throw {kind: 'radioOff', message: '无线射频已关闭'};
  };
  await w.actions.connectProfile(w.draft.rows[1].rowId);
  assert.equal(w.state.link?.radio, 'off');
  assert.equal(w.draft.scanInvalidated, true);

  // Advance 12s past the 10s cooldown expiry while the scheduled read_link poll fails (clearing state.link to null):
  w.runtime.readLink = async () => { throw new Error('链路暂不可读'); };
  await w.clock.ticks(4);
  assert.equal(w.state.link, null);
  assert.equal(scanCalls, 1);

  // Next scheduled read_link poll after backoff reports radio on -> must recover and run exactly one fresh scan!
  w.runtime.readLink = async () => baseLink;
  await w.clock.ticks(4);
  await flush();

  assert.equal(scanCalls, 2);
  assert.equal(w.draft.scanInvalidated, false);
  assert.equal(w.draft.rows[1].scanned, baseScan.quality['Studio-Lab']);
  w.actions.dispose();
});

test('普通冷却重试扫描在途被部署中断且取消提权时，保留一次节流冷却后重试直至拿到信号', async () => {
  // Round-17 F-05
  const w = await windowFor('installed');
  const baseScan = w.state.scan!;
  let lastNativeScanAt = w.clock.now();
  let scanCalls = 0;
  let holdOrdinaryRetry: PromiseWithResolvers<void> | null = null;

  w.runtime.scanSignals = async t => {
    scanCalls += 1;
    const now = w.clock.now();
    if (now - lastNativeScanAt < 10000) {
      return {...baseScan, adapterGuid: t.adapterGuid!, state: 'cooldown', quality: {}};
    }
    lastNativeScanAt = now;
    if (holdOrdinaryRetry) {
      await holdOrdinaryRetry.promise;
    }
    return {...baseScan, adapterGuid: t.adapterGuid!, state: 'fresh'};
  };

  // Refresh within 10s throttle window -> scan #1 returns 'cooldown' and schedules ordinary retry scan(false) at +10s:
  await w.actions.refresh();
  await flush();
  assert.equal(scanCalls, 1);

  // Clear existing scanned values via another refresh? Wait: scan #1 returned cooldown on fresh generation so rows[1].scanned is already null!
  assert.equal(w.draft.rows[1].scanned, null);

  // Advance 12s so ordinary retry scan(false) starts and stamps lastNativeScanAt = now, held in-flight:
  holdOrdinaryRetry = Promise.withResolvers<void>();
  await w.clock.ticks(4);
  assert.equal(scanCalls, 2);

  // Interrupt in-flight ordinary retry via remove, then cancel UAC (1223):
  w.runtime.remove = async () => {
    throw {kind: 'cancelled', win32Code: 1223, message: '用户取消授权'};
  };
  holdOrdinaryRetry = null;
  w.actions.requestRemove();
  await w.actions.confirm();
  await flush();

  // Replacement scan #3 ran immediately inside the 10s throttle stamped by cancelled scan #2 and received 'cooldown':
  assert.equal(scanCalls, 3);
  assert.equal(w.draft.rows[1].scanned, null);
  assert.equal(w.clock.timers.size, 1, 'must schedule one bounded retry after cancelled scan hit native throttle');

  // Advance 12s past throttle -> scan #4 delivers 'fresh' signals and leaves zero timers:
  await w.clock.ticks(4);
  await flush();
  assert.equal(scanCalls, 4);
  assert.equal(w.draft.rows[1].scanned, baseScan.quality['Studio-Lab']);
  assert.equal(w.clock.timers.size, 0);
  w.actions.dispose();
});

test('配置刷新自动切换至新网卡时重置链路已观测状态，新网卡首条已连接链路回包不取消在途手动检测', async () => {
  // Round-18 F-01
  const w = await windowFor('installed');
  assert.equal(w.state.selectedAdapter, A);
  assert.equal(w.state.linkObserved, true);

  const origReadConfig = w.runtime.readConfig;
  const origReadLink = w.runtime.readLink;
  const holdFirstLinkB = Promise.withResolvers<void>();
  const holdProbeB = Promise.withResolvers<Health>();
  const cancelledJobs: string[] = [];
  w.runtime.cancel = async t => { cancelledJobs.push(t.job); };

  w.runtime.readConfig = async t => {
    const snap = await origReadConfig(t);
    snap.baseline = {kind: 'valid', generation: '88'};
    if (snap.settings) {
      snap.settings.adapter = B;
      snap.settings.profiles = [];
    }
    return snap;
  };
  w.runtime.readLink = async t => {
    const base = await origReadLink(t);
    if (t.adapterGuid === B) {
      await holdFirstLinkB.promise;
      return {...base, adapterGuid: B, state: 'connected', connected: true, profileName: 'Backup-Lab', ssid: 'Backup-Lab', quality: 83};
    }
    return base;
  };
  w.runtime.probe = () => holdProbeB.promise;

  // Refresh loads generation '88' and automatically switches selectedAdapter from A -> B:
  await w.actions.refresh();
  await flush();
  assert.equal(w.state.selectedAdapter, B);
  assert.equal(ready(w.state), true);
  assert.equal(w.state.linkObserved, false);

  // Start manual probe on B BEFORE B's first readLink sample resolves:
  const pendingProbe = w.actions.probe();
  await flush();
  assert.equal(w.state.probing, true);

  // Resolve B's first connected readLink sample -> must establish lastNetwork without cancelling the probe!
  holdFirstLinkB.resolve();
  await flush();
  assert.equal(cancelledJobs.includes('probe'), false);
  assert.equal(w.state.probing, true);

  holdProbeB.resolve({online: true, scope: 'Internet', detail: '自动切卡首测成功'});
  await pendingProbe;
  assert.equal(w.state.probe?.health.detail, '自动切卡首测成功');
  w.actions.dispose();
});

test('初始元数据暂不可读的配置在缓存期内恢复可读并更换 SSID 时，拒绝旧缓存信号并触发一次冷却补扫', async () => {
  // Round-18 F-02
  const clock = new TestClock();
  const runtime = createMockRuntime('installed', clock);
  const origList = runtime.listProfiles;
  const origLink = runtime.readLink;
  const origScan = runtime.scanSignals;

  let studioReadable = false;
  let linkConnectedToOldStudio = true;
  let scanPhase: 'initial-fresh' | 'cached-old' | 'fresh-new' = 'initial-fresh';

  runtime.listProfiles = async t => (await origList(t)).map(p => {
    if (p.name !== 'Studio-Lab') return p;
    return studioReadable
      ? {...p, ssid: 'New', ssidHex: '4E6577'}
      : {...p, metadataError: 170, availability: 'unreadable' as const, ssid: '', ssidHex: '', authTag: ''};
  });
  runtime.readLink = async t => {
    const base = await origLink(t);
    return linkConnectedToOldStudio
      ? {...base, profileName: 'Studio-Lab', ssid: 'Studio-Lab', ssidHex: '53747564696F2D4C6162', connected: true, quality: 79}
      : {...base, state: 'disconnected', connected: false, profileName: null, ssid: null, ssidHex: undefined, quality: null};
  };
  runtime.scanSignals = async (t, fresh) => {
    const base = await origScan(t, fresh);
    if (scanPhase === 'initial-fresh') {
      return {...base, state: 'fresh', quality: {...base.quality, 'Studio-Lab': 74}};
    }
    if (scanPhase === 'cached-old') {
      return {...base, state: 'cached', quality: {...base.quality, 'Studio-Lab': 74}};
    }
    return {...base, state: 'fresh', quality: {...base.quality, 'Studio-Lab': 62}};
  };

  let state = initialState();
  const actions = createController(runtime, next => { state = next; }, clock);
  await actions.start();
  await flush();

  // At 1000ms within 10s cache window, Studio-Lab becomes readable with replacement SSID 'New' and link disconnects:
  clock.ms = 1000;
  studioReadable = true;
  linkConnectedToOldStudio = false;
  scanPhase = 'cached-old';
  await actions.refresh();
  await flush();

  const studio = () => currentDraft(state)!.rows.find(r => r.profile.name === 'Studio-Lab')!;
  assert.equal(studio().identityChanged, true);
  assert.equal(studio().scanStale, true);
  assert.equal(studio().scanned, null, 'must not transfer unverified cached 74% signal to replacement SSID');
  assert.equal(clock.timers.size, 1, 'must schedule one bounded recovery scan after 10s cache window');

  scanPhase = 'fresh-new';
  await clock.ticks(4);
  await flush();
  assert.equal(studio().scanStale, false);
  assert.equal(studio().scanned, 62);
  assert.equal(clock.timers.size, 0);
  actions.dispose();
});

test('部署成功但配置回读暂不可读时，保留待触发的冷却补扫定时器与在途扫描恢复能力', async () => {
  // Round-18 F-03: cover both (a) pending cooldown timer before deployment and (b) in-flight scan interrupted by deployment
  for (const mode of ['pending-cooldown', 'in-flight'] as const) {
    const clock = new TestClock();
    const runtime = createMockRuntime('installed', clock);
    const origScan = runtime.scanSignals;
    let scanCalls = 0;
    let holdScan: PromiseWithResolvers<void> | null = null;
    runtime.scanSignals = async (t, fresh) => {
      scanCalls += 1;
      const base = await origScan(t, fresh);
      if (mode === 'pending-cooldown' && scanCalls === 1) {
        return {...base, state: 'cooldown', quality: {}};
      }
      if (mode === 'in-flight') {
        if (scanCalls === 1 && holdScan) await holdScan.promise;
        if (scanCalls === 2) return {...base, state: 'cooldown', quality: {}};
      }
      return {...base, state: 'fresh', quality: {...base.quality, 'Studio-Lab': 77}};
    };

    if (mode === 'in-flight') holdScan = Promise.withResolvers<void>();
    let state = initialState();
    const actions = createController(runtime, next => { state = next; }, clock);
    await actions.start();
    await flush();
    assert.equal(scanCalls, 1);

    // Advance 3s, make post-deployment readConfig return unreadable, and succeed removal:
    await clock.ticks(1);
    runtime.readConfig = async () => ({baseline: {kind: 'unreadable', reason: '瞬态锁冲突'}, settings: null});
    holdScan = null;
    actions.requestRemove();
    await actions.confirm();
    await flush();

    assert.equal(state.readFailed, true);
    assert.equal(ready(state), true);
    assert.equal(clock.timers.size, 1, `mode=${mode}: cooldown recovery timer must survive unreadable post-deploy readback`);

    await clock.ticks(4);
    await flush();
    const studio = currentDraft(state)!.rows.find(r => r.profile.name === 'Studio-Lab')!;
    assert.equal(studio.scanned, 77, `mode=${mode}: fresh signal must be recovered once cooldown expires`);
    assert.equal(clock.timers.size, 0);
    actions.dispose();
  }
});

test('切卡后首条不确定链路样本（unknown / transitioning）不置位已观测标记，随后首条已连接样本保留在途手动检测', async () => {
  // Round-19 F-01
  for (const prelimState of ['unknown', 'transitioning'] as const) {
    const w = await windowFor('installed');
    const origReadConfig = w.runtime.readConfig;
    const origReadLink = w.runtime.readLink;
    let linkCallsB = 0;
    const holdConnectedB = Promise.withResolvers<void>();
    const holdProbeB = Promise.withResolvers<Health>();
    const cancelledJobs: string[] = [];
    w.runtime.cancel = async t => { cancelledJobs.push(t.job); };

    w.runtime.readConfig = async t => {
      const snap = await origReadConfig(t);
      snap.baseline = {kind: 'valid', generation: '90'};
      if (snap.settings) {
        snap.settings.adapter = B;
        snap.settings.profiles = [];
      }
      return snap;
    };
    w.runtime.readLink = async t => {
      const base = await origReadLink(t);
      if (t.adapterGuid !== B) return base;
      linkCallsB += 1;
      if (linkCallsB === 1) {
        return {...base, adapterGuid: B, state: prelimState, connected: false, profileName: null, ssid: null, quality: null};
      }
      await holdConnectedB.promise;
      return {...base, adapterGuid: B, state: 'connected', connected: true, profileName: 'Backup-Lab', ssid: 'Backup-Lab', quality: 84};
    };
    w.runtime.probe = () => holdProbeB.promise;

    await w.actions.refresh();
    await flush();
    assert.equal(w.state.selectedAdapter, B);
    assert.equal(linkCallsB, 1);
    assert.equal(w.state.linkObserved, false, `prelimState=${prelimState} must not mark linkObserved=true`);

    // Start manual probe while next scheduled readLink(B) is pending:
    const probeTask = w.actions.probe();
    await flush();
    assert.equal(w.state.probing, true);

    await w.clock.ticks(4);
    assert.equal(linkCallsB, 2);
    holdConnectedB.resolve();
    await flush();

    assert.equal(cancelledJobs.includes('probe'), false, `prelimState=${prelimState}: first definitive connected sample must not cancel probe`);
    assert.equal(w.state.linkObserved, true);
    holdProbeB.resolve({online: true, scope: 'Internet', detail: `通过-${prelimState}`});
    await probeTask;
    assert.equal(w.state.probe?.health.detail, `通过-${prelimState}`);
    w.actions.dispose();
  }
});

test('已验证配置在元数据暂不可读期间发生 SSID 偏离再切回原 SSID，恢复可读时仍拒绝串网缓存并触发补扫', async () => {
  // Round-19 F-02
  const clock = new TestClock();
  const runtime = createMockRuntime('installed', clock);
  const origList = runtime.listProfiles;
  const origLink = runtime.readLink;
  const origScan = runtime.scanSignals;

  let studioUnreadable = false;
  let linkMode: 'studio' | 'other' | 'disconnected' = 'studio';
  let scanMode: 'initial' | 'other-fresh' | 'other-cached' | 'restored-fresh' = 'initial';

  runtime.listProfiles = async t => (await origList(t)).map(p => {
    if (p.name !== 'Studio-Lab' || !studioUnreadable) return p;
    return {...p, metadataError: 170, availability: 'unreadable' as const, ssid: '', ssidHex: '', authTag: ''};
  });
  runtime.readLink = async t => {
    const base = await origLink(t);
    if (linkMode === 'studio') {
      return {...base, profileName: 'Studio-Lab', ssid: 'Studio-Lab', ssidHex: '53747564696F2D4C6162', connected: true, quality: 78};
    }
    if (linkMode === 'other') {
      return {...base, profileName: 'Studio-Lab', ssid: 'Other', ssidHex: '4F74686572', connected: true, quality: 17};
    }
    return {...base, state: 'disconnected', connected: false, profileName: null, ssid: null, ssidHex: undefined, quality: null};
  };
  runtime.scanSignals = async (t, fresh) => {
    const base = await origScan(t, fresh);
    if (scanMode === 'initial') return {...base, state: 'fresh', quality: {...base.quality, 'Studio-Lab': 76}};
    if (scanMode === 'other-fresh') return {...base, state: 'fresh', quality: {...base.quality, 'Studio-Lab': 17}};
    if (scanMode === 'other-cached') return {...base, state: 'cached', quality: {...base.quality, 'Studio-Lab': 17}};
    return {...base, state: 'fresh', quality: {...base.quality, 'Studio-Lab': 75}};
  };

  let state = initialState();
  const actions = createController(runtime, next => { state = next; }, clock);
  await actions.start();
  await flush();
  const studio = () => currentDraft(state)!.rows.find(r => r.profile.name === 'Studio-Lab')!;
  assert.equal(studio().scanned, 76);

  // At 12s: Studio-Lab becomes unreadable, link diverges to 'Other', and a fresh scan caches 17%:
  clock.ms = 12000;
  studioUnreadable = true;
  linkMode = 'other';
  scanMode = 'other-fresh';
  await actions.refresh();
  await flush();

  // At 15s: while still unreadable, link returns to 'Studio-Lab':
  linkMode = 'studio';
  await clock.ticks(4);

  // At 18s (within 10s scan cache): metadata becomes readable while disconnected -> must reject cached 17%!
  studioUnreadable = false;
  linkMode = 'disconnected';
  scanMode = 'other-cached';
  await actions.refresh();
  await flush();

  assert.equal(studio().scanStale, true);
  assert.equal(studio().scanned, null, 'must reject cached 17% measured during unreadable SSID divergence');
  assert.equal(clock.timers.size, 1);

  scanMode = 'restored-fresh';
  await clock.ticks(4);
  await flush();
  assert.equal(studio().scanStale, false);
  assert.equal(studio().scanned, 75);
  assert.equal(clock.timers.size, 0);
  actions.dispose();
});

test('部署后仅配置回读超时（9000ms）而网卡在线时，保持只读超时告警的同时继续完成冷却与中断扫描恢复', async () => {
  // Round-19 F-03
  for (const mode of ['pending-cooldown', 'in-flight'] as const) {
    const clock = new TestClock();
    const runtime = createMockRuntime('installed', clock);
    const origScan = runtime.scanSignals;
    let scanCalls = 0;
    let holdInitial: PromiseWithResolvers<void> | null = mode === 'in-flight' ? Promise.withResolvers<void>() : null;
    runtime.scanSignals = async (t, fresh) => {
      scanCalls += 1;
      const base = await origScan(t, fresh);
      if (mode === 'pending-cooldown' && scanCalls === 1) {
        return {...base, state: 'cooldown', quality: {}};
      }
      if (mode === 'in-flight') {
        if (scanCalls === 1 && holdInitial) await holdInitial.promise;
        if (scanCalls === 2) return {...base, state: 'cooldown', quality: {}};
      }
      return {...base, state: 'fresh', quality: {...base.quality, 'Studio-Lab': 74}};
    };

    let state = initialState();
    const actions = createController(runtime, next => { state = next; }, clock);
    await actions.start();
    await flush();
    assert.equal(scanCalls, 1);

    // Hang readConfig so post-deployment refresh times out at 9000ms while listAdapters succeeds:
    runtime.readConfig = () => new Promise(() => {});
    holdInitial = null;
    actions.requestRemove();
    const removing = actions.confirm();
    await flush();
    await clock.ticks(4); // +12s > 9000ms timedRead deadline
    await removing;
    await flush();

    assert.equal(state.readFailed, true);
    assert.equal(state.adapterError, null);
    assert.match(notice(state).message, /读取超时/);
    assert.equal(ready(state), false, 'editing and manual actions remain disabled on config timeout');

    // Advance clock to let recovered scan / cooldown retry complete:
    await clock.ticks(4);
    await flush();
    const studio = currentDraft(state)!.rows.find(r => r.profile.name === 'Studio-Lab')!;
    assert.equal(studio.scanned, 74, `mode=${mode}: pending scan recovery must complete despite readConfig timeout`);
    assert.equal(clock.timers.size, 0);
    actions.dispose();
  }
});

test('部署后配置回读不可读时仍同步最新网卡枚举结果，已移除网卡立即标离线并清空探测与信号', async () => {
  // Round-19 F-04
  const w = await windowFor('installed');
  w.runtime.probe = async () => ({online: true, scope: 'Internet', detail: '移除前在线'});
  await w.actions.probe();
  assert.ok(w.state.probe);
  assert.equal(ready(w.state), true);

  const origAdapters = w.runtime.listAdapters;
  w.runtime.listAdapters = async t => (await origAdapters(t)).filter(a => a.adapterGuid === B);
  w.runtime.readConfig = async () => ({baseline: {kind: 'unreadable', reason: '配置锁冲突'}, settings: null});

  let probeSubmissions = 0;
  w.runtime.probe = async () => {
    probeSubmissions += 1;
    return {online: true, scope: 'Internet', detail: '不应被提交'};
  };

  w.actions.requestRemove();
  await w.actions.confirm();
  await flush();

  const adapterA = w.state.adapters.find(a => a.adapterGuid === A);
  assert.equal(adapterA?.offline, true);
  assert.equal(adapterA?.connected, false);
  assert.equal(w.state.displayedAdapter, null);
  assert.equal(w.state.probe, null);
  assert.equal(w.state.scan, null);
  assert.equal(ready(w.state), false);

  await w.actions.probe();
  assert.equal(probeSubmissions, 0, 'offline adapter A must not accept new probe submissions');
  w.actions.dispose();
});

test('切往新网卡且配置列表尚在途时完成卸载并遭遇配置回读不可读，自动补发新网卡配置列表读取', async () => {
  // Round-19 F-05
  const w = await windowFor('installed');
  const origProfiles = w.runtime.listProfiles;
  let holdFirstProfilesB = true;
  w.runtime.listProfiles = t => {
    if (t.adapterGuid === B && holdFirstProfilesB) {
      holdFirstProfilesB = false;
      return new Promise(() => {});
    }
    return origProfiles(t);
  };

  void w.actions.selectAdapter(B);
  await flush();
  assert.equal(w.state.selectedAdapter, B);
  assert.equal(w.state.displayedAdapter, null);
  assert.equal(canRemove(w.state), true);

  w.runtime.readConfig = async () => ({baseline: {kind: 'unreadable', reason: '卸载后回读失败'}, settings: null});
  w.actions.requestRemove();
  await w.actions.confirm();
  await flush();

  assert.equal(w.state.readFailed, true);
  assert.equal(w.state.selectedAdapter, B);
  assert.equal(w.state.displayedAdapter, B, 'interrupted listProfiles(B) must automatically restart after unreadable post-deploy readback');
  assert.ok((w.state.drafts.get(B)?.rows.length ?? 0) > 0);
  assert.equal(canDeploy(w.state), false);
  assert.equal(canRemove(w.state), false);
  w.actions.dispose();
});

test('配置读取超时期间跨卡切换（A -> B -> A）持续保留只读保护与超时告警，禁止修改草稿、探测与提交连接', async () => {
  // Round-20 F-01
  const w = await windowFor('installed');
  let configReads = 0;
  w.runtime.readConfig = () => {
    configReads += 1;
    return new Promise(() => {});
  };
  let connectSubmissions = 0;
  w.runtime.connectProfile = async () => {
    connectSubmissions += 1;
    throw new Error('should not submit');
  };
  let probeSubmissions = 0;
  w.runtime.probe = async () => {
    probeSubmissions += 1;
    return {online: true, scope: 'Internet', detail: 'should not submit'};
  };

  const refreshing = w.actions.refresh();
  await flush();
  await w.clock.ticks(4); // 12s > 9s timeout
  await refreshing;
  await flush();

  assert.equal(configReads, 1);
  assert.equal(w.state.readFailed, true);
  assert.equal(ready(w.state), false);
  assert.match(notice(w.state).message, /读取超时/);

  // Switch A -> B -> A without rereading configuration:
  await w.actions.selectAdapter(B);
  await flush();
  assert.equal(w.state.displayedAdapter, B);
  assert.equal(ready(w.state), false, 'switching to B must keep config-timeout read-only state');
  assert.match(notice(w.state).message, /读取超时/);

  await w.actions.selectAdapter(A);
  await flush();
  assert.equal(w.state.displayedAdapter, A);
  assert.equal(configReads, 1);
  assert.equal(ready(w.state), false, 'switching back to A must keep config-timeout read-only state');
  assert.match(notice(w.state).message, /读取超时/);

  const studio = w.draft.rows.find(r => r.profile.name === 'Studio-Lab')!;
  w.actions.toggle(studio.rowId);
  assert.equal(w.state.dirty, false, 'toggle must be blocked while readTimeout is active');
  await w.actions.probe();
  assert.equal(probeSubmissions, 0);
  await w.actions.connectProfile(studio.rowId);
  assert.equal(connectSubmissions, 0);
  w.actions.dispose();
});

test('实时链路下按其他 SSID 确认的新扫描信号在断开并重读原配置元数据时立即作废并触发补扫', async () => {
  // Round-20 F-02
  const w = await windowFor('installed');
  w.actions.bySignal(true);
  const baseLink = w.state.link!;
  const origScan = w.runtime.scanSignals;

  let scanPhase: 'other-fresh' | 'other-cached' | 'studio-fresh' = 'other-fresh';
  w.runtime.scanSignals = async (t, fresh) => {
    const base = await origScan(t, fresh);
    if (scanPhase === 'other-fresh') return {...base, state: 'fresh', quality: {...base.quality, 'Studio-Lab': 75}};
    if (scanPhase === 'other-cached') return {...base, state: 'cached', quality: {...base.quality, 'Studio-Lab': 75}};
    return {...base, state: 'fresh', quality: {...base.quality, 'Studio-Lab': 63}};
  };

  // At 12s: readLink reports Studio-Lab connected with SSID 'Other', then bySignal probe triggers fresh scan recording 75% under 'Other':
  w.runtime.readLink = async () => ({
    ...baseLink,
    profileName: 'Studio-Lab',
    ssid: 'Other',
    ssidHex: '4F74686572',
    connected: true,
    quality: 75,
  });
  await w.clock.ticks(4);
  w.runtime.probe = async () => ({online: true, scope: 'Internet', detail: 'ok'});
  await w.actions.probe();
  await flush();

  const studio = () => w.draft.rows.find(r => r.profile.name === 'Studio-Lab')!;
  assert.equal(studio().signalSsid, 'Other');
  assert.equal(studio().scanned, 75);
  assert.equal(studio().scanStale, false);

  // At 15s (within 10s cache window): disconnected refresh returns readable Studio-Lab with its original SSID:
  w.runtime.readLink = async () => ({
    ...baseLink,
    state: 'disconnected',
    connected: false,
    profileName: null,
    ssid: null,
    ssidHex: undefined,
    quality: null,
  });
  scanPhase = 'other-cached';
  await w.actions.refresh();
  await flush();

  assert.equal(studio().signalSsid, 'Studio-Lab');
  assert.equal(studio().scanStale, true);
  assert.equal(studio().scanned, null, 'must not attribute 75% measured under Other to Studio-Lab');
  assert.equal(w.clock.timers.size, 1);

  scanPhase = 'studio-fresh';
  await w.clock.ticks(4);
  await flush();
  assert.equal(studio().scanStale, false);
  assert.equal(studio().scanned, 63);
  assert.equal(w.clock.timers.size, 0);
  w.actions.dispose();
});

test('首条链路读取拒绝或超时后发起的新手动检测，在随后首次成功观测到已连接链路时不被取消', async () => {
  // Round-20 F-03
  for (const mode of ['reject', 'timeout'] as const) {
    const clock = new TestClock();
    const runtime = createMockRuntime('installed', clock);
    const origLink = runtime.readLink;
    const cancelledJobs: string[] = [];
    runtime.cancel = async t => { cancelledJobs.push(t.job); };

    let linkCalls = 0;
    const holdConnected = Promise.withResolvers<void>();
    const holdProbe = Promise.withResolvers<Health>();
    runtime.readLink = async t => {
      linkCalls += 1;
      if (linkCalls === 1) {
        if (mode === 'reject') throw new Error('首次链路暂不可读');
        return new Promise(() => {});
      }
      await holdConnected.promise;
      return origLink(t);
    };
    runtime.probe = () => holdProbe.promise;

    let state = initialState();
    const actions = createController(runtime, next => { state = next; }, clock);
    await actions.start();
    await flush();
    if (mode === 'timeout') {
      await clock.ticks(4); // +12s > 9s readLink timeout
      await flush();
    }
    assert.ok(state.linkError);
    assert.equal(state.linkObserved, false);

    // Start a new manual probe after the initial link-read failure:
    const probeTask = actions.probe();
    await flush();
    assert.equal(state.probing, true);

    // Advance past link backoff so first connected readLink sample arrives:
    await clock.ticks(4);
    assert.equal(linkCalls, 2);
    const probeCancelsBefore = cancelledJobs.filter(j => j === 'probe').length;
    holdConnected.resolve();
    await flush();

    assert.equal(cancelledJobs.filter(j => j === 'probe').length, probeCancelsBefore, `mode=${mode}: first connected observation must not cancel newer probe`);
    assert.equal(state.linkObserved, true);
    holdProbe.resolve({online: true, scope: 'Internet', detail: `首连通过-${mode}`});
    await probeTask;
    assert.equal(state.probe?.health.detail, `首连通过-${mode}`);
    actions.dispose();
  }
});

test('继承部署对账连续配置超时失败后，仍保留并恢复被中断的初始在途扫描或托盘延迟扫描', async () => {
  // Round-20 F-04
  for (const inTray of [false, true]) {
    const prevWin = (globalThis as Record<string, unknown>).window;
    const prevDoc = (globalThis as Record<string, unknown>).document;
    const mockWin = Object.assign(new EventTarget(), {__SUWIFI_NATIVE_DEPLOYING__: false, location: {search: ''}});
    const mockDoc = Object.assign(new EventTarget(), {visibilityState: 'visible', defaultView: mockWin});
    Object.assign(globalThis, {window: mockWin, document: mockDoc});
    try {
      const clock = new TestClock();
      const runtime = createMockRuntime('installed', clock);
      runtime.hideToTray = async () => {
        mockDoc.visibilityState = 'hidden';
        mockDoc.dispatchEvent(new Event('visibilitychange'));
      };
      runtime.restoreWindow = async () => {
        mockDoc.visibilityState = 'visible';
        mockWin.dispatchEvent(new Event('focus'));
        mockDoc.dispatchEvent(new Event('visibilitychange'));
      };
      const origList = runtime.listProfiles;
      const origScan = runtime.scanSignals;
      let scanSubmissions = 0;
      const holdInitialProfiles = inTray ? Promise.withResolvers<void>() : null;
      let holdFirstScan: PromiseWithResolvers<void> | null = inTray ? null : Promise.withResolvers<void>();
      runtime.listProfiles = async t => {
        if (holdInitialProfiles) await holdInitialProfiles.promise;
        return origList(t);
      };
      runtime.scanSignals = async (t, fresh) => {
        scanSubmissions += 1;
        if (scanSubmissions === 1 && holdFirstScan) await holdFirstScan.promise;
        const base = await origScan(t, fresh);
        return {...base, state: 'fresh', quality: {...base.quality, 'Studio-Lab': 79}};
      };

      let state = initialState('tray');
      const actions = createController(runtime, next => { state = next; }, clock, 'tray');
      const starting = actions.start();
      await flush();
      if (inTray) {
        actions.preventClose(false);
        await flush();
        assert.equal(state.inTray, true);
        holdInitialProfiles!.resolve();
        await starting;
        await flush();
        assert.equal(scanSubmissions, 0, 'initial scan while in tray must be deferred to trayScan');
      } else {
        await starting;
        await flush();
        assert.equal(scanSubmissions, 1);
      }

      // Inherited deployment starts and finishes while readConfig hangs on every reconciliation retry:
      runtime.readConfig = () => new Promise(() => {});
      holdFirstScan = null;
      mockWin.__SUWIFI_NATIVE_DEPLOYING__ = true;
      mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: true}));
      mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
      mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
      await flush();

      // Advance 45s across initial reconciliation + 2 bounded retries (each timing out readConfig at 9s):
      await clock.ticks(15);
      await flush();
      assert.equal(state.reconciling, false);
      assert.equal(state.inheritedDeploying, false);

      if (inTray) {
        await runtime.restoreWindow();
        await flush();
      }

      const studio = currentDraft(state)!.rows.find(r => r.profile.name === 'Studio-Lab')!;
      assert.equal(studio.scanned, 79, `inTray=${inTray}: interrupted initial scan must recover after failed inherited reconciliation`);
      actions.dispose();
    } finally {
      if (prevWin === undefined) Reflect.deleteProperty(globalThis, 'window');
      else Object.assign(globalThis, {window: prevWin});
      if (prevDoc === undefined) Reflect.deleteProperty(globalThis, 'document');
      else Object.assign(globalThis, {document: prevDoc});
    }
  }
});

test('初始扫描已完成时保存成功但随后配置回读超时，同一在线网卡保持既有实时与扫描信号观测值', async () => {
  // Round-20 F-05
  const w = await windowFor('installed');
  const officeBefore = w.draft.rows.find(r => r.profile.name === 'Office-5G-Lab')!;
  const studioBefore = w.draft.rows.find(r => r.profile.name === 'Studio-Lab')!;
  assert.equal(officeBefore.live, 86);
  assert.equal(studioBefore.scanned, 74);

  w.actions.bySignal(true);
  w.runtime.readConfig = () => new Promise(() => {});
  const applying = w.actions.requestApply();
  await flush();
  await w.clock.ticks(3); // +9s exact readConfig timeout before 12s scheduled link poll
  await applying;
  await flush();

  assert.equal(w.state.readFailed, true);
  assert.equal(ready(w.state), false);
  const officeAtTimeout = w.draft.rows.find(r => r.profile.name === 'Office-5G-Lab')!;
  const studioAtTimeout = w.draft.rows.find(r => r.profile.name === 'Studio-Lab')!;
  assert.equal(officeAtTimeout.live, 86, 'valid live signal on unchanged online adapter must be preserved across apply readback timeout');
  assert.equal(studioAtTimeout.scanned, 74, 'valid scanned signal on unchanged online adapter must be preserved across apply readback timeout');

  // At +12s, passive link polling continues updating live quality while preserving scanned quality:
  await w.clock.ticks(1);
  await flush();
  const officeAfterPoll = w.draft.rows.find(r => r.profile.name === 'Office-5G-Lab')!;
  assert.equal(officeAfterPoll.live, w.state.link?.quality);
  assert.notEqual(officeAfterPoll.live, null);
  assert.equal(w.draft.rows.find(r => r.profile.name === 'Studio-Lab')!.scanned, 74);
  w.actions.dispose();
});

test('继承部署对账耗尽重试进入配置读取超时态后，保留的脏高级参数弹窗禁止提交修改但仍允许取消并重试刷新', async () => {
  // Round-21 F-01
  const prevWin = (globalThis as Record<string, unknown>).window;
  const mockWin = Object.assign(new EventTarget(), {__SUWIFI_NATIVE_DEPLOYING__: false, location: {search: ''}});
  Object.assign(globalThis, {window: mockWin});
  try {
    const clock = new TestClock();
    const runtime = createMockRuntime('installed', clock);
    const origReadConfig = runtime.readConfig;
    let state = initialState();
    const actions = createController(runtime, next => { state = next; }, clock);
    await actions.start();
    await flush();

    actions.editAdvanced();
    actions.setDialogDirty(true);
    assert.equal(state.dialog?.kind, 'advanced');
    assert.equal(state.dialogDirty, true);

    runtime.readConfig = () => new Promise(() => {});
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = true;
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: true}));
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
    await flush();

    // Exhaust all 3 reconciliation attempts (0..45s):
    await clock.ticks(15);
    await flush();
    assert.ok(state.readTimeout);
    assert.equal(ready(state), false);
    assert.equal(state.dialog?.kind, 'advanced');
    assert.equal(state.dialogDirty, true);

    const candidate = {...(state.dialog as Extract<typeof state.dialog, {kind: 'advanced'}>).settings, interval: 42};
    const err = actions.commitAdvanced(candidate);
    assert.equal(err?.kind, 'timeout', 'commitAdvanced must reject while readTimeout is active');
    assert.equal(currentDraft(state)!.settings.interval, 8, 'draft policy must remain unchanged during readTimeout');
    assert.equal(state.dialog?.kind, 'advanced');

    // Cancellation and subsequent configuration refresh recovery remain available:
    actions.closeDialog();
    assert.equal(state.dialog, null);
    runtime.readConfig = origReadConfig;
    await actions.refresh();
    await flush();
    assert.equal(state.readTimeout, null);
    assert.equal(ready(state), true);
    actions.dispose();
  } finally {
    if (prevWin === undefined) Reflect.deleteProperty(globalThis, 'window');
    else Object.assign(globalThis, {window: prevWin});
  }
});

test('配置读取超时期间仍允许托盘恢复与周期被动链路读取，及时反映断网并清除陈旧在线探测结果', async () => {
  // Round-21 F-02
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const mockWin = Object.assign(new EventTarget(), {__SUWIFI_NATIVE_DEPLOYING__: false, location: {search: ''}});
  const mockDoc = Object.assign(new EventTarget(), {visibilityState: 'visible', defaultView: mockWin});
  Object.assign(globalThis, {window: mockWin, document: mockDoc});
  try {
    const clock = new TestClock();
    const runtime = createMockRuntime('installed', clock);
    runtime.hideToTray = async () => {
      mockDoc.visibilityState = 'hidden';
      mockDoc.dispatchEvent(new Event('visibilitychange'));
    };
    runtime.restoreWindow = async () => {
      mockDoc.visibilityState = 'visible';
      mockWin.dispatchEvent(new Event('focus'));
      mockDoc.dispatchEvent(new Event('visibilitychange'));
    };

    let state = initialState('tray');
    const actions = createController(runtime, next => { state = next; }, clock, 'tray');
    await actions.start();
    await flush();

    runtime.probe = async () => ({online: true, scope: 'Internet', detail: '此前在线'});
    await actions.probe();
    assert.ok(state.probe);
    assert.equal(state.link?.connected, true);

    // Trigger readConfig timeout while adapter disconnects in background:
    const origAdapters = runtime.listAdapters;
    const origLink = runtime.readLink;
    runtime.readConfig = () => new Promise(() => {});
    runtime.listAdapters = async t => (await origAdapters(t)).map(a => a.adapterGuid === A ? {...a, connected: false} : a);
    let linkPollsAfterTimeout = 0;
    runtime.readLink = async t => {
      linkPollsAfterTimeout += 1;
      const base = await origLink(t);
      return {...base, state: 'disconnected', connected: false, profileName: null, ssid: null, quality: null};
    };

    const refreshing = actions.refresh();
    await flush();
    await clock.ticks(4);
    await refreshing;
    await flush();
    assert.ok(state.readTimeout);
    assert.equal(ready(state), false);

    // Hide to tray and restore -> must immediately read link and clear stale connected link & online probe!
    linkPollsAfterTimeout = 0;
    actions.preventClose(false);
    await flush();
    assert.equal(state.inTray, true);
    await runtime.restoreWindow();
    await flush();

    assert.ok(linkPollsAfterTimeout >= 1, 'tray restoration must poll readLink even during readTimeout');
    assert.equal(state.link?.connected, false);
    assert.equal(state.probe, null, 'stale online probe must be invalidated when passive link poll observes disconnection');
    assert.equal(currentDraft(state)!.rows[0].live, null);
    actions.dispose();
  } finally {
    if (prevWin === undefined) Reflect.deleteProperty(globalThis, 'window');
    else Object.assign(globalThis, {window: prevWin});
    if (prevDoc === undefined) Reflect.deleteProperty(globalThis, 'document');
    else Object.assign(globalThis, {document: prevDoc});
  }
});

test('未连接网卡重复收到相同离线链路样本时不清除已完成离线探测也不取消跨轮询在途离线探测', async () => {
  // Round-21 F-03
  const w = await windowFor('installed');
  const cancelledJobs: string[] = [];
  w.runtime.cancel = async t => { cancelledJobs.push(t.job); };

  // Switch to disconnected adapter B:
  await w.actions.selectAdapter(B);
  await flush();
  assert.equal(w.state.link?.connected, false);

  // 1. Completed offline manual probe must survive unchanged disconnected link polls:
  w.runtime.probe = async () => ({online: false, scope: 'Internet', detail: '离线诊断结果'});
  await w.actions.probe();
  assert.equal(w.state.probe?.health.detail, '离线诊断结果');
  const genAfterFirstProbe = w.state.probeGeneration;

  await w.clock.ticks(4);
  await flush();
  assert.equal(w.state.probe?.health.detail, '离线诊断结果', 'unchanged disconnected link poll must retain completed offline probe');
  assert.equal(w.state.probeGeneration, genAfterFirstProbe);

  // 2. In-flight offline manual probe overlapping a scheduled disconnected link poll must NOT be cancelled:
  const holdInFlightProbe = Promise.withResolvers<Health>();
  w.runtime.probe = () => holdInFlightProbe.promise;
  const inFlight = w.actions.probe();
  await flush();
  assert.equal(w.state.probing, true);

  const probeCancelsBefore = cancelledJobs.filter(j => j === 'probe').length;
  await w.clock.ticks(4); // triggers scheduled readLink(B) returning identical disconnected snapshot
  await flush();
  assert.equal(cancelledJobs.filter(j => j === 'probe').length, probeCancelsBefore, 'identical disconnected poll must not cancel in-flight probe');
  assert.equal(w.state.probing, true);

  holdInFlightProbe.resolve({online: false, scope: 'Internet', detail: '跨轮询离线检测完成'});
  await inFlight;
  assert.equal(w.state.probe?.health.detail, '跨轮询离线检测完成');
  w.actions.dispose();
});

test('配置读取超时后后续对账重试遭遇配置不可读与网卡枚举超时，仍持续保持配置超时只读锁直至成功摄入配置', async () => {
  // Round-22 F-01
  const prevWin = (globalThis as Record<string, unknown>).window;
  const mockWin = Object.assign(new EventTarget(), {__SUWIFI_NATIVE_DEPLOYING__: false, location: {search: ''}});
  Object.assign(globalThis, {window: mockWin});
  try {
    const clock = new TestClock();
    const runtime = createMockRuntime('installed', clock);
    const origReadConfig = runtime.readConfig;
    const origListAdapters = runtime.listAdapters;

    let state = initialState();
    const actions = createController(runtime, next => { state = next; }, clock);
    await actions.start();
    await flush();

    actions.editAdvanced();
    actions.setDialogDirty(true);

    let configAttempt = 0;
    let adapterAttempt = 0;
    runtime.readConfig = async t => {
      configAttempt += 1;
      if (configAttempt === 1) return new Promise(() => {}); // 1st attempt times out
      throw new Error('配置暂不可读'); // 2nd & 3rd attempts reject immediately
    };
    runtime.listAdapters = async t => {
      adapterAttempt += 1;
      if (adapterAttempt === 1) return origListAdapters(t);
      return new Promise(() => {}); // 2nd & 3rd attempts time out listing adapters
    };
    let connectCalls = 0;
    runtime.connectProfile = async () => {
      connectCalls += 1;
      throw new Error('should not submit');
    };
    let probeCalls = 0;
    runtime.probe = async () => {
      probeCalls += 1;
      return {online: true, scope: 'Internet', detail: 'should not submit'};
    };

    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = true;
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: true}));
    mockWin.__SUWIFI_NATIVE_DEPLOYING__ = false;
    mockWin.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
    await flush();

    // Advance 45s across all 3 failed reconciliation attempts:
    await clock.ticks(15);
    await flush();

    assert.ok(state.readTimeout, 'readTimeout lock must survive subsequent non-timeout failed retries');
    assert.equal(state.readFailed, true);
    assert.equal(ready(state), false);

    const candidate = {...(state.dialog as Extract<typeof state.dialog, {kind: 'advanced'}>).settings, interval: 42};
    assert.equal(actions.commitAdvanced(candidate)?.kind, 'timeout');
    assert.equal(currentDraft(state)!.settings.interval, 8);

    // Cross-adapter switching A -> B -> A must NOT release the read-only lock:
    await actions.selectAdapter(B);
    await flush();
    await actions.selectAdapter(A);
    await flush();
    assert.equal(ready(state), false);

    const studio = currentDraft(state)!.rows.find(r => r.profile.name === 'Studio-Lab')!;
    actions.toggle(studio.rowId);
    assert.equal(state.dirty, false);
    await actions.probe();
    assert.equal(probeCalls, 0);
    await actions.connectProfile(studio.rowId);
    assert.equal(connectCalls, 0);

    // Once configuration becomes readable again, refresh clears readTimeout and restores normal operation:
    actions.closeDialog();
    runtime.readConfig = origReadConfig;
    runtime.listAdapters = origListAdapters;
    await actions.refresh();
    await flush();
    assert.equal(state.readTimeout, null);
    assert.equal(ready(state), true);
    actions.dispose();
  } finally {
    if (prevWin === undefined) Reflect.deleteProperty(globalThis, 'window');
    else Object.assign(globalThis, {window: prevWin});
  }
});

test('网卡在线但配置列表读取超时后，保持列表只读的同时仍允许托盘恢复与周期被动链路读取更新断网状态', async () => {
  // Round-22 F-02
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const mockWin = Object.assign(new EventTarget(), {__SUWIFI_NATIVE_DEPLOYING__: false, location: {search: ''}});
  const mockDoc = Object.assign(new EventTarget(), {visibilityState: 'visible', defaultView: mockWin});
  Object.assign(globalThis, {window: mockWin, document: mockDoc});
  try {
    const clock = new TestClock();
    const runtime = createMockRuntime('installed', clock);
    runtime.hideToTray = async () => {
      mockDoc.visibilityState = 'hidden';
      mockDoc.dispatchEvent(new Event('visibilitychange'));
    };
    runtime.restoreWindow = async () => {
      mockDoc.visibilityState = 'visible';
      mockWin.dispatchEvent(new Event('focus'));
      mockDoc.dispatchEvent(new Event('visibilitychange'));
    };

    let state = initialState('tray');
    const actions = createController(runtime, next => { state = next; }, clock, 'tray');
    await actions.start();
    await flush();

    runtime.probe = async () => ({online: true, scope: 'Internet', detail: '此前在线'});
    await actions.probe();
    assert.equal(state.probe?.health.online, true);

    // Refresh enumerates A as present (offline=false, connected=false), while listProfiles times out:
    const origAdapters = runtime.listAdapters;
    const origLink = runtime.readLink;
    runtime.listAdapters = async t => (await origAdapters(t)).map(a => a.adapterGuid === A ? {...a, connected: false} : a);
    runtime.listProfiles = () => new Promise(() => {});
    let linkCalls = 0;
    runtime.readLink = async t => {
      linkCalls += 1;
      const base = await origLink(t);
      return {...base, state: 'disconnected', connected: false, profileName: null, ssid: null, quality: null};
    };

    const refreshing = actions.refresh();
    await flush();
    await clock.ticks(4); // 12s > 9s listProfiles timeout
    await refreshing;
    await flush();

    assert.ok(state.adapterError);
    assert.equal(ready(state), false, 'profile list remains read-only after listProfiles timeout');

    // Hide and restore from tray + advance scheduled polling:
    const callsBeforeTray = linkCalls;
    actions.preventClose(false);
    await flush();
    await runtime.restoreWindow();
    await flush();
    await clock.ticks(4);
    await flush();

    assert.ok(linkCalls > callsBeforeTray, 'passive readLink must run on tray restoration and scheduled polling after listProfiles timeout');
    assert.equal(state.link?.connected, false);
    assert.equal(state.probe, null, 'obsolete online probe must be cleared when passive readLink observes disconnection');
    assert.equal(currentDraft(state)!.rows[0].live, null);
    actions.dispose();
  } finally {
    if (prevWin === undefined) Reflect.deleteProperty(globalThis, 'window');
    else Object.assign(globalThis, {window: prevWin});
    if (prevDoc === undefined) Reflect.deleteProperty(globalThis, 'document');
    else Object.assign(globalThis, {document: prevDoc});
  }
});

test('两次离线轮询之间短暂连网产生的在线探测成功结果在随后的离线或关闭射频样本到达时立即清除', async () => {
  // Round-22 F-03
  const w = await windowFor('installed');
  await w.actions.selectAdapter(B);
  await flush();
  assert.equal(w.state.link?.connected, false);
  assert.equal(w.state.lastLinkMode, 'disconnected');

  // Adapter briefly connects between 12s polls and a manual probe succeeds with online=true:
  w.runtime.probe = async () => ({online: true, scope: 'Internet', detail: '瞬态连网成功'});
  await w.actions.probe();
  assert.equal(w.state.probe?.health.online, true);

  // Next scheduled poll observes authoritative disconnected state again -> must clear the contradicted online=true probe!
  await w.clock.ticks(4);
  await flush();
  assert.equal(w.state.probe, null, 'repeated disconnected observation must clear contradicted positive online probe');
  w.actions.dispose();
});

test('切入未连接网卡后延迟到达的首条离线链路快照既不清除已完成的离线探测也不取消在途离线探测', async () => {
  // Round-22 F-04
  for (const mode of ['completed', 'in-flight'] as const) {
    const w = await windowFor('installed');
    const origLink = w.runtime.readLink;
    const cancelledJobs: string[] = [];
    w.runtime.cancel = async t => { cancelledJobs.push(t.job); };

    const holdFirstLinkB = Promise.withResolvers<void>();
    w.runtime.readLink = async t => {
      if (t.adapterGuid === B) await holdFirstLinkB.promise;
      return origLink(t);
    };

    await w.actions.selectAdapter(B);
    await flush();
    assert.equal(ready(w.state), true);
    assert.equal(w.state.linkObserved, false);

    if (mode === 'completed') {
      w.runtime.probe = async () => ({online: false, scope: 'Internet', detail: '首帧前已完成离线探测'});
      await w.actions.probe();
      assert.equal(w.state.probe?.health.detail, '首帧前已完成离线探测');

      holdFirstLinkB.resolve();
      await flush();
      assert.equal(w.state.linkObserved, true);
      assert.equal(w.state.lastLinkMode, 'disconnected');
      assert.equal(w.state.probe?.health.detail, '首帧前已完成离线探测', 'delayed first disconnected sample must not erase newer offline probe');
    } else {
      const holdProbe = Promise.withResolvers<Health>();
      w.runtime.probe = () => holdProbe.promise;
      const pendingProbe = w.actions.probe();
      await flush();
      assert.equal(w.state.probing, true);

      const probeCancelsBefore = cancelledJobs.filter(j => j === 'probe').length;
      holdFirstLinkB.resolve();
      await flush();
      assert.equal(cancelledJobs.filter(j => j === 'probe').length, probeCancelsBefore, 'delayed first disconnected sample must not cancel newer offline probe');
      assert.equal(w.state.probing, true);

      holdProbe.resolve({online: false, scope: 'Internet', detail: '首帧后完成在途离线探测'});
      await pendingProbe;
      assert.equal(w.state.probe?.health.detail, '首帧后完成在途离线探测');
    }
    w.actions.dispose();
  }
});

test('配置列表读取超时进入只读态后，完成卸载并遭遇配置回读不可读时仍保留配置列表超时只读保护', async () => {
  // Round-23 F-01
  const w = await windowFor('installed');
  let profileAttempts = 0;
  const origProfiles = w.runtime.listProfiles;
  w.runtime.listProfiles = t => {
    profileAttempts += 1;
    if (profileAttempts === 1) return new Promise(() => {});
    return origProfiles(t);
  };
  let connectRequests = 0;
  w.runtime.connectProfile = async () => {
    connectRequests += 1;
    throw new Error('should not submit');
  };

  // Trigger listProfiles timeout on A -> retained rows become read-only:
  const refreshing = w.actions.refresh();
  await flush();
  await w.clock.ticks(4);
  await refreshing;
  await flush();
  assert.equal(profileAttempts, 1);
  assert.ok(w.state.adapterError);
  assert.equal(ready(w.state), false);
  assert.equal(canRemove(w.state), true);

  // Succeed removal while post-uninstall readConfig returns unreadable and listAdapters succeeds:
  w.runtime.readConfig = async () => ({baseline: {kind: 'unreadable', reason: '卸载后配置暂不可读'}, settings: null});
  w.actions.requestRemove();
  await w.actions.confirm();
  await flush();
  await w.clock.ticks(6);
  await flush();

  assert.equal(profileAttempts, 1, 'no new profile read occurred');
  assert.ok(w.state.adapterError, 'unresolved profile-list timeout error must be preserved');
  assert.equal(ready(w.state), false, 'timed-out profile snapshot must stay read-only');

  const studio = w.draft.rows.find(r => r.profile.name === 'Studio-Lab')!;
  w.actions.toggle(studio.rowId);
  assert.equal(w.state.dirty, false);
  await w.actions.connectProfile(studio.rowId);
  assert.equal(connectRequests, 0);
  w.actions.dispose();
});

test('存在上一次在线探测正结果时，延迟到达的首条离线或射频关闭快照仅清除旧正结果而不取消更新的在途重测', async () => {
  // Round-23 F-02
  for (const firstOfflineMode of ['disconnected', 'radioOff'] as const) {
    const w = await windowFor('installed');
    const origLink = w.runtime.readLink;
    const cancelledJobs: string[] = [];
    w.runtime.cancel = async t => { cancelledJobs.push(t.job); };

    const holdFirstLinkB = Promise.withResolvers<void>();
    w.runtime.readLink = async t => {
      const base = await origLink(t);
      if (t.adapterGuid !== B) return base;
      await holdFirstLinkB.promise;
      return firstOfflineMode === 'radioOff'
        ? {...base, adapterGuid: B, radio: 'off', connected: false, profileName: null, ssid: null, quality: null}
        : {...base, adapterGuid: B, state: 'disconnected', connected: false, profileName: null, ssid: null, quality: null};
    };

    await w.actions.selectAdapter(B);
    await flush();
    assert.equal(w.state.linkObserved, false);

    // Complete first probe with positive online=true while first readLink(B) is still pending:
    w.runtime.probe = async () => ({online: true, scope: 'Internet', detail: '旧在线结果'});
    await w.actions.probe();
    assert.equal(w.state.probe?.health.online, true);

    // Start second (newer) re-probe before releasing delayed first offline readLink(B):
    const holdSecondProbe = Promise.withResolvers<Health>();
    w.runtime.probe = () => holdSecondProbe.promise;
    const secondProbe = w.actions.probe();
    await flush();
    assert.equal(w.state.probing, true);

    const probeCancelsBefore = cancelledJobs.filter(j => j === 'probe').length;
    holdFirstLinkB.resolve();
    await flush();

    assert.equal(cancelledJobs.filter(j => j === 'probe').length, probeCancelsBefore, `mode=${firstOfflineMode}: newer in-flight re-probe must not be cancelled`);
    const currentProbe = () => w.state.probe;
    assert.equal(currentProbe(), null, `mode=${firstOfflineMode}: retained contradicted positive result must be cleared`);
    assert.equal(w.state.probing, true);

    holdSecondProbe.resolve({online: false, scope: 'Internet', detail: `重测离线-${firstOfflineMode}`});
    await secondProbe;
    assert.equal(currentProbe()?.health.detail, `重测离线-${firstOfflineMode}`);
    w.actions.dispose();
  }
});

test('已加载空白配置列表的在线网卡在刷新遭遇配置列表超时后，仍保持立即、周期与托盘恢复被动链路刷新', async () => {
  // Round-23 F-03
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const mockWin = Object.assign(new EventTarget(), {__SUWIFI_NATIVE_DEPLOYING__: false, location: {search: ''}});
  const mockDoc = Object.assign(new EventTarget(), {visibilityState: 'visible', defaultView: mockWin});
  Object.assign(globalThis, {window: mockWin, document: mockDoc});
  try {
    const clock = new TestClock();
    const runtime = createMockRuntime('installed', clock);
    runtime.hideToTray = async () => {
      mockDoc.visibilityState = 'hidden';
      mockDoc.dispatchEvent(new Event('visibilitychange'));
    };
    runtime.restoreWindow = async () => {
      mockDoc.visibilityState = 'visible';
      mockWin.dispatchEvent(new Event('focus'));
      mockDoc.dispatchEvent(new Event('visibilitychange'));
    };

    const origAdapters = runtime.listAdapters;
    const origLink = runtime.readLink;
    let hangProfilesB = false;
    runtime.listProfiles = async t => {
      if (t.adapterGuid === B) {
        if (hangProfilesB) return new Promise(() => {});
        return [];
      }
      return [];
    };

    let state = initialState('tray');
    const actions = createController(runtime, next => { state = next; }, clock, 'tray');
    await actions.start();
    await flush();

    // Select disconnected adapter B with an empty profile list and complete an offline probe:
    await actions.selectAdapter(B);
    await flush();
    assert.equal(state.displayedAdapter, B);
    assert.equal(currentDraft(state)!.rows.length, 0);
    assert.equal(ready(state), true);

    runtime.probe = async () => ({online: false, scope: 'Internet', detail: '空列表离线探测'});
    await actions.probe();
    assert.equal(state.probe?.health.detail, '空列表离线探测');

    // Refresh: B is now connected, while listProfiles(B) hangs and times out at 9s:
    hangProfilesB = true;
    runtime.listAdapters = async t => (await origAdapters(t)).map(a => a.adapterGuid === B ? {...a, connected: true} : a);
    let linkCallsB = 0;
    runtime.readLink = async t => {
      const base = await origLink(t);
      if (t.adapterGuid !== B) return base;
      linkCallsB += 1;
      return {...base, adapterGuid: B, state: 'connected', connected: true, profileName: 'Adhoc-Net', ssid: 'Adhoc-Net', quality: 81};
    };

    const refreshing = actions.refresh();
    await flush();
    await clock.ticks(4); // > 9s listProfiles timeout -> triggers immediate post-error poll('link')
    await refreshing;
    await flush();

    assert.equal(state.displayedAdapter, B, 'empty previously loaded adapter must retain displayedAdapter identity');
    assert.equal(ready(state), false, 'editing and manual actions remain locked by adapterError');
    assert.ok(linkCallsB >= 1, 'immediate passive link read must run after empty-list profile timeout');
    assert.equal(state.link?.connected, true);
    assert.equal(state.probe, null, 'obsolete offline probe must be invalidated upon passive reconnection observation');

    // Verify tray restoration and periodic polling also run readLink(B):
    const callsBeforeTray = linkCallsB;
    actions.preventClose(false);
    await flush();
    await runtime.restoreWindow();
    await flush();
    assert.ok(linkCallsB > callsBeforeTray, 'tray restoration must poll readLink on empty-list adapter');

    const callsBeforePeriodic = linkCallsB;
    await clock.ticks(4);
    await flush();
    assert.ok(linkCallsB > callsBeforePeriodic, 'periodic polling must poll readLink on empty-list adapter');
    actions.dispose();
  } finally {
    if (prevWin === undefined) Reflect.deleteProperty(globalThis, 'window');
    else Object.assign(globalThis, {window: prevWin});
    if (prevDoc === undefined) Reflect.deleteProperty(globalThis, 'document');
    else Object.assign(globalThis, {document: prevDoc});
  }
});

test('一键按信号重排守护顺序，添加附近新网络支持仅保存与保存并连接并保护半输入密码关窗', async () => {
  const w = await windowFor('installed');
  const firstBefore = currentDraft(w.state)!.rows[0].rowId;
  w.actions.move(firstBefore, 2);
  assert.equal(currentDraft(w.state)!.rows[2].rowId, firstBefore);

  // F-04: even when current connected profile has a weaker live signal (12%) than other rows (74%, 68%),
  // sortOrderBySignal ranks strictly by real signal strength rather than boosting current by +1000:
  const origLink = w.runtime.readLink;
  w.runtime.readLink = async t => ({...(await origLink(t)), quality: 12});
  await w.actions.refresh();
  await flush();
  w.actions.sortOrderBySignal();
  assert.notEqual(currentDraft(w.state)!.rows[0].profile.name, 'Office-5G-Lab');
  assert.ok((currentDraft(w.state)!.rows[0].scanned ?? 0) > 12);

  // F-07: failed submitAddWifi must NOT clear dialogDirty / protectClose:
  const nearbyList = w.state.scan?.nearby ?? [];
  const target = nearbyList.find(n => n.ssid === 'Nearby-5G-Pro')!;
  assert.ok(target);
  w.actions.openAddWifi(target);
  assert.equal(w.state.dialog?.kind, 'addWifi');
  w.actions.setDialogDirty(true);
  assert.equal(w.actions.protectClose, true);

  await w.actions.submitAddWifi({passphrase: '123', allowOpen: false, connectNow: false, whitelist: true});
  assert.equal(w.state.dialog?.kind, 'addWifi');
  assert.equal(w.state.dialogDirty, true, 'failed addWifi submit must preserve dialogDirty');
  assert.equal(w.actions.protectClose, true, 'failed addWifi submit must preserve close protection');
  assert.match(w.state.dialog?.kind === 'addWifi' ? (w.state.dialog.error ?? '') : '', /8–63/);

  // F-03: hiding to tray while addProfile is in flight must NOT discard the saved profile or guardian whitelist selection:
  w.runtime.hideToTray = async () => {};
  const submitPromise = w.actions.submitAddWifi({
    passphrase: 'StrongPassword2026',
    allowOpen: false,
    connectNow: false,
    whitelist: true,
  });
  w.actions.preventClose(false);
  await w.clock.ticks(1);
  await submitPromise;
  await flush();

  assert.equal(w.state.dialog, null);
  assert.equal(w.state.dialogDirty, false);
  const addedRow = currentDraft(w.state)!.rows.find(r => r.profile.name === 'Nearby-5G-Pro');
  assert.ok(addedRow, 'saved profile must commit into draft even if window hid to tray');
  assert.equal(addedRow.checked, true);
  assert.equal(addedRow.scanned, target.quality);
  assert.equal(w.state.scan?.nearby?.some(n => n.ssid === 'Nearby-5G-Pro'), false);
  w.actions.dispose();
});

test('首轮扫描返回 unconfirmedCache 时不阻断后续 suwifi://wlan-updated，且无 HTMLElement 环境安全打开覆盖重配弹窗', async t => {
  const page = Object.assign(new EventTarget(), {visibilityState: 'visible', defaultView: new EventTarget(), activeElement: {}});
  Object.assign(globalThis, {document: page});
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'document');
  });
  let first = true;
  const scanCalls: Array<{fresh: boolean; passive?: boolean}> = [];
  const w = await windowFor('mismatch', rt => {
    const {scanSignals} = rt;
    rt.scanSignals = async (ticket, fresh, passive) => {
      scanCalls.push({fresh, passive});
      if (first) {
        first = false;
        return {adapterGuid: ticket.adapterGuid!, state: 'unconfirmedCache', quality: {}, nearby: [], notice: ''};
      }
      return scanSignals(ticket, fresh, passive);
    };
  });
  assert.equal(currentDraft(w.state)!.hasScanned, false);
  page.defaultView.dispatchEvent(new Event('suwifi://wlan-updated'));
  await flush();
  assert.equal(scanCalls.length, 2);
  assert.equal(scanCalls[1].fresh, true, 'unconfirmed initial scan must upgrade wlan-updated to a fresh scan');
  assert.equal(currentDraft(w.state)!.hasScanned, true);

  // Overwrite mismatch profile in headless environment without global HTMLElement:
  const mismatchAp = w.state.scan?.nearby?.find(n => n.ssid === 'Atrium-Guest')!;
  assert.ok(mismatchAp);
  w.actions.openAddWifi(mismatchAp, 'Atrium-Guest');
  assert.equal(w.state.dialog?.kind, 'addWifi');
  assert.equal(w.state.dialog?.overwriteProfileName, 'Atrium-Guest');
  await w.actions.submitAddWifi({passphrase: 'UpdatedWpa2Pass!', allowOpen: false, connectNow: false, whitelist: true});
  const atrium = currentDraft(w.state)!.rows.find(r => r.profile.name === 'Atrium-Guest')!;
  assert.equal(atrium.profile.open, false);
  assert.equal(atrium.profile.authTag, 'WPA2PSK/AES');
  assert.equal(atrium.checked, true);
  w.actions.dispose();
});
