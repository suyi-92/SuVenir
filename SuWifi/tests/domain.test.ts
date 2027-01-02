import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import type {ConfigBaseline, ProfileAvailability, ProfileInfo, ProbeTarget, Settings} from '../src/runtime/contracts.ts';
import {profileKey} from '../src/state/model.ts';
import {
  cloneForAdapter, cloneSettings, defaultSettings, remainingSlots, timingBounds, validateSettings,
} from '../src/domain/settings.ts';
import {
  acceptsStatus, activeTargets, changeProtocol, domainName, effectiveScope, hasInternet,
  isPrivateLiteral, presetTargets, usableDestination, validateProbe, validateTarget,
} from '../src/domain/probePolicy.ts';
import {
  allowed, authorized, canConnect, canSelect, identityChanged, isEnterprise, lockReason, profileAvailability, visibleProfile,
} from '../src/domain/profiles.ts';
import {
  checkBaseline, checkCapacity, commandLength, confirmationQueue, preflight, submissionXml,
} from '../src/domain/deployment.ts';
import {
  accountLabel, orderLogNewestFirst, serviceLabel, serviceStatus, staleThreshold, StatusAge, targetLabel,
} from '../src/domain/status.ts';

const v: {
  defaults: Settings; settings: Settings; timing: typeof timingBounds;
  submission: string; bytes: number; executable: string; length: number;
  http: [string, number, number, boolean][];
  domains: [string, string | null][];
  addresses: [string, boolean, boolean][];
  metadata: [number, ProfileAvailability][];
  enterprise: [string, string, string, boolean][];
  slots: [number, number, number][];
  stale: [number, number, boolean][];
  age: [boolean, string, number, number, number, number][];
} = JSON.parse(readFileSync(new URL('./fixtures/domain-vectors.json', import.meta.url), 'utf8'));

const baseline = {kind: 'missing'} as const;
const tls: ProbeTarget = {protocol: 'Tls', host: 'example.test', port: 443, expectedStatus: 0};
const https = changeProtocol(tls, 'Https');
const tcp = changeProtocol(tls, 'Tcp');
const adapter = v.settings.adapter;
function settings(count = 1): Settings {
  return {...defaultSettings(adapter), profiles: Array.from({length: count}, (_, i) => ({name: 'Fixture-' + i, allowOpen: false}))};
}
function profile(overrides: Partial<ProfileInfo> = {}): ProfileInfo {
  const p: ProfileInfo = {
    name: 'Fixture-0', auth: 'WPA2PSK', ssid: 'Fixture', ssidHex: '4142', authTag: 'WPA2PSK/AES',
    hasKey: true, userOnly: false, canConnect: true, open: false, machineAuth: false, userAuth: false,
    metadataError: 0, availability: 'available', ...overrides,
  };
  return {...p, availability: profileAvailability(p)};
}

test('N01–03 默认、零预选、深拷贝和跨卡清空', () => {
  assert.deepEqual(defaultSettings(), v.defaults);
  assert.equal(validateSettings(settings(0))?.field, 'profiles');
  const copy = cloneSettings(v.settings);
  copy.profiles[0].name = 'Edited';
  assert.notEqual(copy.profiles[0].name, v.settings.profiles[0].name);
  const next = cloneForAdapter(v.settings, 'other');
  assert.deepEqual(next, {...v.settings, adapter: 'other', profiles: []});
  next.targets[0].port++;
  assert.equal(v.settings.targets[0].port, 443);
  assert.equal(authorized(next, profile()), false);
  assert.notEqual(profileKey('a:b', 'c'), profileKey('a', 'b:c'));
  assert.notEqual(profileKey('a', 'B'), profileKey('a', 'b'));
});

test('四项周期整数和上下界', () => {
  assert.deepEqual(timingBounds, v.timing);
  for (const field of Object.keys(v.timing) as (keyof typeof timingBounds)[]) {
    const [low, high] = v.timing[field];
    for (const n of [low, high]) assert.equal(validateSettings({...settings(), [field]: n}), null);
    for (const n of [low - 1, high + 1, low + 0.5, NaN]) {
      assert.equal(validateSettings({...settings(), [field]: n})?.field, field);
    }
  }
});

test('N04–05 白名单容量含缺失名额', () => {
  assert.equal(validateSettings(settings(128)), null);
  assert.equal(validateSettings(settings(129))?.kind, 'profileLimit');
  for (const [checked, reserved, left] of v.slots) {
    assert.equal(remainingSlots(checked, reserved), left);
    assert.equal(canSelect(profile(), checked, reserved), left > 0);
  }
});

test('GUID、名称、重复和指纹的 UTF-16 边界', () => {
  const s = settings();
  for (const invalid of ['bad', '00000000-0000-0000-0000-000000000000']) {
    assert.equal(validateSettings({...s, adapter: invalid})?.field, 'adapter');
  }
  const candidate = s.profiles[0];
  candidate.name = '😀'.repeat(127) + 'x';
  candidate.ssidHex = 'AB'.repeat(32);
  candidate.authTag = 'a'.repeat(96);
  assert.equal(validateSettings(s), null);
  for (const invalid of [{name: candidate.name + 'x'}, {name: 'X\t'}, {name: ''}, {ssidHex: 'xx'},
    {ssidHex: 'F'}, {ssidHex: '11'.repeat(33)}, {authTag: 'x'.repeat(97)}, {authTag: 'A\nB'}]) {
    assert.equal(validateSettings({...s, profiles: [{...candidate, ...invalid}]})?.field, 'profiles');
  }
  assert.ok(validateSettings({...s, profiles: [candidate, candidate]}));
  assert.equal(validateSettings({...s, profiles: [candidate, {...candidate, name: candidate.name.toUpperCase()}]}), null);
});

test('N06–08 元数据错误分离与锁定提示', () => {
  for (const [metadataError, expected] of v.metadata) {
    const p = profile({metadataError});
    assert.equal(p.availability, expected);
    assert.equal(allowed(p), !metadataError);
    assert.equal(canConnect(p), !metadataError);
    assert.equal(visibleProfile(p), expected !== 'missing');
  }
  assert.equal(lockReason(profile({metadataError: 5})), '无连接权限');
  assert.equal(lockReason(profile({userOnly: true})), '仅当前用户');
  assert.equal(lockReason(profile({userOnly: true, canConnect: false})), '无连接权限');
  for (const p of [profile({userOnly: true}), profile({auth: 'WPA2', userAuth: true})]) {
    assert.ok(canConnect(p) && !allowed(p));
    assert.ok(!canConnect({...p, canConnect: false}));
    assert.ok(!canConnect({...p, availability: 'missing'}));
    assert.ok(!canConnect({...p, availability: 'unreadable'}));
  }
  assert.equal(lockReason(profile({metadataError: 170})), '暂不可读');
  assert.ok(!allowed(profile({hasKey: false})));
  assert.ok(!visibleProfile(profile({hasKey: false})));
  assert.ok(allowed(profile({auth: 'OWE', hasKey: false})));
  assert.ok(allowed(profile({auth: 'WPA3SAE'})));
});

test('N09–10 旧名称、身份变化和开放授权互相独立', () => {
  const s = settings();
  assert.ok(authorized(s, profile()));
  Object.assign(s.profiles[0], {ssidHex: ' 4142 ', authTag: ' wpa2psk/aes '});
  assert.ok(authorized(s, profile()));
  for (const p of [profile({ssidHex: 'AA'}), profile({authTag: 'WPA3SAE/AES'})]) {
    assert.ok(identityChanged(s, p));
    assert.ok(!authorized(s, p));
  }
  assert.ok(!identityChanged(s, profile({metadataError: 5, ssidHex: ''})));
  const open = profile({open: true, auth: 'OPEN', authTag: 'OPEN/NONE', hasKey: false});
  assert.ok(!authorized(settings(), open));
  s.profiles[0].authTag = open.authTag;
  assert.ok(!authorized(s, open));
  s.profiles[0].allowOpen = true;
  assert.ok(authorized(s, open));
});

test('N11–12 企业认证仅接受已证实的机器凭据', () => {
  for (const [mode, , tag, eligible] of v.enterprise) {
    const p = profile({auth: 'WPA2', authTag: 'WPA2/AES/' + tag, machineAuth: tag.startsWith('MACHINE'),
      userAuth: mode === 'user', hasKey: false});
    assert.ok(isEnterprise(p));
    assert.equal(allowed(p), eligible);
    if (!eligible) assert.match(lockReason(p)!, /企业/);
  }
});

test('China 和 Global 的 TLS 站点与 SNI', () => {
  assert.deepEqual(presetTargets('China').map(t => t.host), ['www.baidu.com', 'www.microsoft.com', 'www.qq.com']);
  const global = presetTargets('Global');
  assert.deepEqual(global.map(t => t.host), ['www.microsoft.com', 'www.cloudflare.com', 'www.apple.com', '1.1.1.1']);
  assert.equal(global[3].sniHost, 'cloudflare-dns.com');
  for (const t of global) assert.equal(validateTarget(t, 'Global'), null);
});

test('IDNA、STD3、单播和 DNS 结果过滤', () => {
  for (const [host, expected] of v.domains) assert.equal(domainName(host), expected, host);
  assert.equal(domainName('a'.repeat(64) + '.test'), null);
  for (const [host, direct, resolved] of v.addresses) {
    assert.equal(usableDestination('Tls', host, false), direct, host);
    assert.equal(usableDestination('Tls', host), resolved);
    assert.ok(!usableDestination('Tcp', host));
    if (direct) {
      assert.equal(validateTarget({...tls, host}, 'Custom')?.field, 'sniHost');
      assert.equal(validateTarget({...https, host, sniHost: 'a.test'}, 'Custom'), null);
    }
  }
  assert.equal(validateTarget({...tls, sniHost: '192.0.2.1'}, 'Custom')?.field, 'sniHost');
  assert.equal(validateTarget({...tls, host: 'a'.repeat(257)}, 'Custom')?.field, 'host');
  assert.equal(validateTarget({...tls, sniHost: 'a'.repeat(257)}, 'Custom')?.field, 'sniHost');
});

test('私有地址、自动作用域和协议切换', () => {
  for (const host of [[10, 0], [172, 16], [172, 31], [192, 168]].map(prefix => [...prefix, 0, 0].join('.'))
    .concat(['fc', 'fd'].map(prefix => prefix + '00::'))) {
    assert.ok(isPrivateLiteral(host));
    assert.equal(effectiveScope({...tls, host}), 'Lan');
    assert.equal(effectiveScope({...tls, host, explicitScope: 'Internet'}), 'Internet');
    assert.ok(usableDestination('Tcp', host));
    assert.equal(validateTarget({...tcp, host}, 'Custom'), null);
  }
  assert.equal(effectiveScope(tls), 'Internet');
  assert.equal(effectiveScope(tcp), 'Lan');
  assert.equal(validateTarget(tcp, 'Custom'), null);
  assert.ok(validateTarget(tcp, 'China'));
  assert.ok(validateTarget({...tcp, explicitScope: 'Internet'}, 'Custom'));
  assert.ok(validateTarget({...tcp, host: '192.0.2.1'}, 'Custom'));
  const t: ProbeTarget = {...https, sniHost: 'sni.test', expectedStatus: 302, explicitScope: 'Internet'};
  assert.deepEqual(changeProtocol(t, 'Tcp'), tcp);
  assert.deepEqual(changeProtocol(t, 'Tls'), {...tls, sniHost: 'sni.test', explicitScope: 'Internet'});
  assert.equal(t.expectedStatus, 302);
});

test('N13–14 生效分组和直连地址族', () => {
  const s = cloneSettings(v.settings);
  assert.ok(hasInternet(s));
  assert.deepEqual(activeTargets(s), s.targets.slice(0, 2));
  s.family = 'IPv6Only';
  assert.equal(validateProbe(s), null);
  s.targets.shift();
  assert.equal(validateProbe(s)?.field, 'family');
  s.targets.shift();
  assert.ok(!hasInternet(s));
  assert.deepEqual(activeTargets(s), s.targets);
  assert.equal(validateProbe(s), null);
  assert.equal(validateProbe({...s, targets: []})?.field, 'targets');
  assert.equal(validateProbe({...s, targets: Array(8).fill(tls)}), null);
  assert.ok(validateProbe({...s, targets: Array(9).fill(tls)}));
});

test('作用域未知的成功记录不得推断成公网目标可达', () => {
  const s = serviceStatus({installed: true, running: true, automatic: true, hasLog: true}, null,
    '2026-01-01 00:00:00  联网正常  局域网 · intranet · Https · IPv4', 0);
  assert.equal(s.targetScope, null);
  assert.equal(targetLabel(s), '目标可达，作用域未知');
  assert.equal(targetLabel(s, true), '目标可达，作用域未知');
  assert.equal(targetLabel({...s, targetScope: 'Lan'}), '局域网目标可达');
  assert.equal(targetLabel({...s, targetScope: 'Internet'}), '公网目标可达');
});

test('N15–17 HTTPS 状态精确匹配', () => {
  for (const [path, expectedStatus, status, result] of v.http) {
    assert.equal(acceptsStatus({...https, path, expectedStatus}, status), result);
  }
  for (const expectedStatus of [200, 399]) assert.equal(validateTarget({...https, expectedStatus}, 'Custom'), null);
  for (const expectedStatus of [199, 400, 201.5]) assert.ok(validateTarget({...https, expectedStatus}, 'Custom'));
  assert.ok(validateTarget({...tls, expectedStatus: 200}, 'Custom'));
});

test('端口、路径和未编辑的历史超长路径', () => {
  for (const port of [1, 65535]) assert.equal(validateTarget({...tls, port}, 'Custom'), null);
  for (const port of [0, 65536, 1.1]) assert.equal(validateTarget({...tls, port}, 'Custom')?.field, 'port');
  const path = '/' + 'a'.repeat(255);
  assert.equal(validateTarget({...https, path}, 'Custom'), null);
  for (const bad of ['', 'noslash', '/x y', '/未编码', '/\n', path + 'a']) assert.ok(validateTarget({...https, path: bad}, 'Custom'));
  const old = {...https, path: path + 'a'};
  const s = {...v.settings, targets: [tls, {...old, port: 80}]};
  assert.equal(validateProbe(s)?.targetIndex, 1);
  assert.equal(validateProbe(s, [old]), null);
  assert.ok(validateProbe(s, [{...old, path: old.path + 'b'}]));
});

test('四态基线、旧版空代次和冲突保护', () => {
  const states: ConfigBaseline[] = [baseline, {kind: 'valid', generation: ''}, {kind: 'valid', generation: '1'},
    {kind: 'corrupt'}, {kind: 'unreadable', reason: 'busy'}];
  for (const a of states) for (const b of states) {
    assert.equal(checkBaseline(a, b) === null, a === b && a.kind !== 'unreadable');
  }
  assert.match(submissionXml({settings: settings(), baseline: states[1]}), /generation=""/);
  assert.match(submissionXml({settings: settings(), baseline: states[3]}), /repair="true"/);
});

test('确认队列按固定顺序冻结名称', () => {
  const saved = settings();
  saved.adapter = '00000000-0000-0000-0000-000000000002';
  saved.profiles[0].allowOpen = true;
  const context = {saved, profiles: [profile({auth: 'OPEN', authTag: 'OPEN/NONE', open: true})], reservedMissing: ['C']};
  const steps = confirmationQueue({settings: settings(), baseline: {kind: 'corrupt'}}, context, new Set(['Fixture-0']));
  context.reservedMissing.length = 0;
  assert.deepEqual(steps.map(s => s.kind), ['switchAdapter', 'repair', 'identityChanged', 'openRisk', 'removeMissing']);
  assert.deepEqual(steps[2], {kind: 'identityChanged', changes: [
    {name: 'Fixture-0', auth: '开放网络', authTag: 'OPEN/NONE', previousAuth: undefined},
  ]});
  assert.deepEqual(steps[4], {kind: 'removeMissing', names: ['C']});
  saved.adapter = adapter;
  assert.deepEqual(confirmationQueue({settings: settings(), baseline}, context), []);
  saved.profiles[0].ssidHex = 'FF';
  assert.deepEqual(confirmationQueue({settings: settings(), baseline}, context).map(s => s.kind), ['identityChanged', 'openRisk']);
});

test('提交前保护草稿和已部署的暂不可读项', () => {
  const context = {saved: settings(2), profiles: [profile()], reservedMissing: [], executable: v.executable,
    readFailed: false, externalChange: false};
  const request = {settings: settings(), baseline};
  assert.equal(preflight(request, context), null);
  assert.ok(preflight({...request, settings: settings(0)}, context));
  assert.equal(preflight(request, {...context, externalChange: true})?.kind, 'conflict');
  assert.equal(preflight(request, {...context, readFailed: true})?.kind, 'unreadable');
  for (const i of [0, 1]) {
    const profiles = [profile(), profile({name: 'Fixture-' + i, metadataError: 170})];
    assert.equal(preflight(request, {...context, profiles})?.kind, 'profileUnreadable');
  }
  assert.equal(preflight(request, {...context, profiles: [profile({open: true, auth: 'OPEN'})]})?.kind, 'openRisk');
});

test('共享 XML、UTF-8 字节、UTF-16 和 Base64 长度', () => {
  const xml = submissionXml({settings: v.settings, baseline});
  assert.equal(xml, v.submission);
  assert.equal(Buffer.byteLength(xml), v.bytes);
  assert.equal(commandLength(v.executable, xml), v.length);
  assert.equal(v.length, v.executable.length + 54 + Buffer.from(xml).toString('base64').length);
  const exe = v.executable + 'x'.repeat(30000 - v.length);
  assert.equal(checkCapacity(exe, {settings: v.settings, baseline}), null);
  assert.equal(checkCapacity(exe + 'x', {settings: v.settings, baseline})?.kind, 'targetsTooLong');
});

test('N35 中文候选超限与端点超限分开', () => {
  const s = settings(100);
  s.profiles.forEach(p => {p.name += '测'.repeat(100);});
  assert.equal(checkCapacity(v.executable, {settings: s, baseline})?.kind, 'profilesTooLong');
  const t = {...https, path: '/' + '&'.repeat(255)};
  s.profiles.length = 50;
  assert.equal(checkCapacity(v.executable, {settings: {...s, preset: 'Custom', targets: Array(8).fill(t)}, baseline})?.kind,
    'targetsTooLong');
});

const scm = {running: true, installed: true, automatic: true, hasLog: true};
const stamp = '2026-01-01 00:00:00  ';
const online = stamp + '联网正常  目标通过';
test('N46–48 陈旧阈值严格大于，使用已部署参数', () => {
  for (const [roundDelay, age, stale] of v.stale) {
    const deployed = {...settings(), roundDelay};
    const draft = cloneSettings(deployed);
    draft.roundDelay = 5;
    const result = serviceStatus(scm, deployed, online, age);
    assert.equal(result.stale, stale);
    assert.equal(result.target, stale ? 'unknown' : 'reachable');
    assert.equal(result.staleAfterSeconds, roundDelay === 300 ? 360 : 180);
    assert.equal(staleThreshold(draft), 180);
  }
});

test('首次使用 UTC 年龄，后续依赖单调时钟并在停止或空状态后复位', () => {
  const tracker = new StatusAge();
  for (const [running, text, stamp, utc, elapsed, expected] of v.age) {
    assert.equal(tracker.observe(running, text, stamp, utc, elapsed), expected);
  }
});

test('四层服务事实分离，旧日志只匹配状态列', () => {
  const stopped = {...scm, running: false};
  assert.equal(serviceLabel(serviceStatus({...stopped, installed: false}, null, '', 0)), '尚未启用');
  assert.equal(serviceLabel(serviceStatus(stopped, null, online, 0)), '已注册但未运行');
  assert.equal(serviceStatus(stopped, null, online, 0).target, 'unknown');
  assert.equal(serviceLabel(serviceStatus(scm, null, '', 0)), '等待首次状态上报');
  const events = stamp + '服务启动  Fixture\n' + stamp + '复查网络  配置检查通过  Fixture';
  assert.equal(serviceStatus(scm, null, online, 0, events).validation, 'pending');
  assert.equal(serviceStatus(scm, null, online, 0, events + '\n' + stamp + '启动检查  x').validation, 'review');
  const recovering = serviceStatus(scm, settings(), stamp + '等待重试  x\n服务账户配置检查通过', 0);
  assert.equal(recovering.validation, 'passed');
  assert.equal(accountLabel(recovering), '校验通过');
  assert.equal(accountLabel({...recovering, stale: true}), '校验通过（历史）');
  assert.equal(recovering.target, 'recovering');
  assert.equal(serviceStatus(scm, settings(), stamp + '未通过检测  x', 0).target, 'unreachable');
  assert.equal(serviceStatus(scm, {...v.settings, targets: [tcp]}, online, 0).targetScope, 'Lan');
});

test('表格列顺序与列宽校验钳制、模板生成与默认态检测', async () => {
  const {
    buildGridTemplateColumns,
    clampColumnWidth,
    defaultColumnLayout,
    isDefaultColumnLayout,
    normalizeColumnLayout,
  } = await import('../src/domain/tableColumns.ts');
  const def = defaultColumnLayout();
  assert.equal(isDefaultColumnLayout(def), true);
  assert.equal(buildGridTemplateColumns(def), '80px minmax(150px, 1fr) 120px 88px 148px');
  assert.equal(clampColumnWidth('guard', 10), 68);
  assert.equal(clampColumnWidth('guard', 999), 168);

  // Invalid / partial orders fall back to full 5-column permutation safely:
  const damaged = normalizeColumnLayout({order: ['signal', 'signal', 'unknown'], widths: {guard: 96, signal: 'bad'}});
  assert.deepEqual(damaged.order, ['guard', 'name', 'auth', 'signal', 'actions']);
  assert.deepEqual(damaged.widths, {guard: 96});
  assert.equal(isDefaultColumnLayout(damaged), false);

  // Reordered columns with explicit name width keep rightmost column flexible until rightmost is also locked:
  const reordered = normalizeColumnLayout({
    order: ['guard', 'signal', 'name', 'auth', 'actions'],
    widths: {name: 310, signal: 104},
  });
  assert.deepEqual(reordered.order, ['guard', 'signal', 'name', 'auth', 'actions']);
  assert.equal(buildGridTemplateColumns(reordered), '80px 104px 310px 120px minmax(148px, 1fr)');
  const lockedLast = normalizeColumnLayout({
    order: ['guard', 'signal', 'name', 'auth', 'actions'],
    widths: {name: 310, signal: 104, actions: 160},
  });
  assert.equal(buildGridTemplateColumns(lockedLast), '80px 104px 310px 120px 160px');

  // LinkSummary primary address ranking prefers routable IPv4 > routable IPv6 > APIPA/fe80::/10 link-local:
  const {pickPrimaryAddress} = await import('../src/domain/status.ts');
  assert.deepEqual(
    pickPrimaryAddress(['fe80::1%27', '169.254.10.5', '240c:c983:5:3c0::1013']),
    {primary: '240c:c983:5:3c0::1013', extra: ['fe80::1%27', '169.254.10.5']},
  );
  assert.deepEqual(
    pickPrimaryAddress(['fe80::1%27', '240c:c983:5:3c0::1013', '192.168.1.106']),
    {primary: '192.168.1.106', extra: ['fe80::1%27', '240c:c983:5:3c0::1013']},
  );
  assert.deepEqual(
    pickPrimaryAddress(['febf::2', '169.254.1.2']),
    {primary: '169.254.1.2', extra: ['febf::2']},
  );

  // Desktop context menu guard blocks browser default contextmenu everywhere except enabled editable text controls:
  const {shouldAllowNativeEditingContextMenu, installDesktopContextMenuGuard} = await import('../src/runtime/contextMenuGuard.ts');
  assert.equal(shouldAllowNativeEditingContextMenu(null), false);
  assert.equal(shouldAllowNativeEditingContextMenu({closest: () => null}), false);
  assert.equal(shouldAllowNativeEditingContextMenu({closest: () => ({disabled: false})}), true);
  assert.equal(shouldAllowNativeEditingContextMenu({closest: () => ({disabled: true})}), false);

  const listeners = new Map<string, (e: unknown) => void>();
  const fakeDoc = {
    addEventListener: (type: string, fn: (e: unknown) => void) => listeners.set(type, fn),
    removeEventListener: (type: string) => listeners.delete(type),
  } as unknown as Document;
  const disposeGuard = installDesktopContextMenuGuard(fakeDoc, () => true);
  let prevented = false;
  listeners.get('contextmenu')!({
    defaultPrevented: false,
    target: {closest: () => null},
    preventDefault: () => { prevented = true; },
  });
  assert.equal(prevented, true);
  prevented = false;
  listeners.get('contextmenu')!({
    defaultPrevented: false,
    target: {closest: () => ({disabled: false})},
    preventDefault: () => { prevented = true; },
  });
  assert.equal(prevented, false);
  let keyPrevented = false;
  listeners.get('keydown')!({
    key: 'p',
    ctrlKey: true,
    metaKey: false,
    altKey: false,
    preventDefault: () => { keyPrevented = true; },
  });
  assert.equal(keyPrevented, true);
  disposeGuard();
});

test('诊断日志按从新到旧倒序展示，并保持多行部署事务块内部顺序', () => {
  assert.equal(orderLogNewestFirst('', 'events'), '');
  assert.equal(orderLogNewestFirst('\r\n\n', 'events'), '');

  const eventsRaw = [
    '2026-12-31 17:15:55  服务启动  最早记录',
    '2026-12-31 17:16:25  联网正常  中间记录',
    '2026-12-31 19:10:08  联网正常  最新记录',
  ].join('\r\n') + '\r\n';
  assert.equal(
    orderLogNewestFirst(eventsRaw, 'events'),
    [
      '2026-12-31 19:10:08  联网正常  最新记录',
      '2026-12-31 17:16:25  联网正常  中间记录',
      '2026-12-31 17:15:55  服务启动  最早记录',
    ].join('\n'),
  );
  assert.equal(
    orderLogNewestFirst(eventsRaw, 'previousEvents'),
    orderLogNewestFirst(eventsRaw, 'events'),
  );

  const tx1 = 'a'.repeat(32);
  const tx2 = 'b'.repeat(32);
  const setupRaw = [
    '截断残留行 1',
    '截断残留行 2',
    `${tx1} 2026-12-31 17:00:00  部署开始  旧事务首行`,
    '  步骤 1：写入配置',
    '  步骤 2：启动服务',
    `${tx2} 2026-12-31 18:00:00  部署完成  新事务首行`,
    '  步骤 1：校验服务状态',
  ].join('\r\n') + '\r\n';
  assert.equal(
    orderLogNewestFirst(setupRaw, 'setup'),
    [
      `${tx2} 2026-12-31 18:00:00  部署完成  新事务首行`,
      '  步骤 1：校验服务状态',
      `${tx1} 2026-12-31 17:00:00  部署开始  旧事务首行`,
      '  步骤 1：写入配置',
      '  步骤 2：启动服务',
      '截断残留行 1',
      '截断残留行 2',
    ].join('\n'),
  );
});
