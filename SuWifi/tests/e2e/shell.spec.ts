import {button, choose, expect, notice, open, test, type Page} from './support';
import {adapters, fixtureConfig, fixtureProfiles} from '../../src/runtime/fixtures/scenarios';
import {hold, openCloseFixture, resume, windowRegressions} from './window';

async function openLegacy(page: Page, capacity = false) {
  const config = fixtureConfig('installed');
  config.settings!.targets = [{protocol: 'Https', host: 'legacy.example', port: 443, expectedStatus: 204, path: '/check'}];
  const adapter = adapters[0];
  const profiles = fixtureProfiles(capacity ? 'capacity' : 'installed', adapter.adapterGuid);
  await page.addInitScript(({config, adapter, profiles}) => {
    Object.assign(window, {isTauri: true, __TAURI_INTERNALS__: {
      async invoke(name: string, args: {req: {source: string}}) {
        const {adapterGuid} = adapter;
        if (sessionStorage.getItem('hold') === name) {
          await new Promise(resolve => window.addEventListener('resumeFixture', resolve, {once: true}));
        }
        switch (name) {
          case 'read_ui_preferences': return {preset: 'paper', mode: 'system'};
          case 'sync_window_frame': return;
          case 'read_config': return config;
          case 'list_adapters': return sessionStorage.getItem('offline') ? [] : [adapter];
          case 'list_profiles': return profiles;
          case 'read_link': return {adapterGuid, connected: false, addresses: [], gateways: [], radio: 'on',
            ...JSON.parse(sessionStorage.getItem('link') ?? '{}')};
          case 'scan_signals': return {adapterGuid, quality: JSON.parse(sessionStorage.getItem('scan') ?? '{}'), state: 'fresh', notice: ''};
          case 'read_status':
            if (sessionStorage.getItem('pending')) return new Promise(() => {});
            if (sessionStorage.getItem('unavailable')) throw new Error('SCM unavailable');
            if (sessionStorage.getItem('removedStatus') === 'pending') {
              sessionStorage.setItem('removedStatus', 'done');
              return {installed: true, running: false, automatic: false, validation: 'unknown', target: 'unknown',
                targetScope: null, stateText: '', detail: '', stale: false, staleAfterSeconds: 180};
            }
            if (sessionStorage.getItem('removedStatus') === 'done') {
              return {installed: false, running: false, automatic: false, validation: 'unknown', target: 'unknown',
                targetScope: null, stateText: '', detail: '', stale: false, staleAfterSeconds: 180};
            }
            return {installed: true, running: true, automatic: true, validation: 'passed', target: 'reachable',
              targetScope: null, stateText: '联网正常', detail: '局域网 · intranet', stale: false, staleAfterSeconds: 180};
          case 'read_diagnostics': return {source: args.req.source, text: sessionStorage.getItem('events') ?? '', truncated: false};
          case 'probe_target': return JSON.parse(sessionStorage.getItem('probe')!);
          case 'validate_apply': return args.req;
          case 'cancel_job': return sessionStorage.setItem('cancelled', JSON.stringify(args.req));
          case 'remove_service':
            if (sessionStorage.getItem('delayedRemove')) {
              sessionStorage.setItem('removedStatus', 'pending');
              return {baseline: config.baseline, warnings: [], transactionId: 'a'.repeat(32)};
            }
            throw {kind: 'setup', transactionId: 'a'.repeat(32), message: '模拟部署失败'};
          case 'apply_settings':
            throw {kind: 'setup', transactionId: 'a'.repeat(32), message: '模拟部署失败'};
          default: throw new Error(name);
        }
      },
    }});
  }, {config, adapter, profiles});
  await open(page);
}

windowRegressions('/');

test('高级参数内单独修改端点也保护离开，改回原值或取消后解除', async ({page}) => {
  await open(page, 'stale');
  const protectedClose = () => page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', {cancelable: true})));
  await button(page, '高级参数').click();
  const host = page.locator('input[name=host]');
  const original = await host.inputValue();
  expect(await protectedClose()).toBe(false);
  await host.fill('changed.example');
  expect(await protectedClose()).toBe(true);
  await host.fill(original);
  expect(await protectedClose()).toBe(false);
  await button(page, '新增').click();
  expect(await protectedClose()).toBe(true);
  await button(page, '取消').click();
  expect(await protectedClose()).toBe(false);
});

test('浏览器仅在任一网卡有净修改时保护离开，勾选后撤销仍继承新保存策略', async ({page}) => {
  await open(page, 'installed');
  const protectedClose = () => page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', {cancelable: true})));
  expect(await protectedClose()).toBe(false);
  await choose(page, '无线网卡', /AC1300/);
  const other = page.getByRole('checkbox', {name: 'Fixture-B'});
  await other.click();
  await choose(page, '无线网卡', /AX210/);
  expect(await protectedClose()).toBe(true);
  await choose(page, '无线网卡', /AC1300/);
  await other.click();
  expect(await protectedClose()).toBe(false);
  await choose(page, '无线网卡', /AX210/);
  await button(page, '高级参数').click();
  expect(await protectedClose()).toBe(false);
  await page.getByLabel('检测间隔（秒）').fill('');
  expect(await protectedClose()).toBe(true);
  await page.getByLabel('检测间隔（秒）').fill('8');
  expect(await protectedClose()).toBe(false);
  await choose(page, '必需地址族', /IPv6Only/);
  expect(await protectedClose()).toBe(true);
  await button(page, '恢复默认').click();
  expect(await protectedClose()).toBe(false);
  await page.getByLabel('检测间隔（秒）').fill('21');
  await button(page, '确定').click();
  await button(page, '保存并重启守护服务').click();
  await expect(notice(page)).toContainText('守护配置已保存');
  await expect(page.locator('.change-label')).toHaveText('无未保存更改');
  expect(await protectedClose()).toBe(false);
  await choose(page, '无线网卡', /AC1300/);
  await expect(page.locator('.policy-summary')).toContainText('21 秒');
  await expect(page.locator('.change-label')).toHaveCount(0);
  expect(await protectedClose()).toBe(false);
});

test('桌面关闭方式双向同步，托盘隐藏不丢草稿，彻底退出与直接退出均保护草稿', async ({page}) => {
  const {close, destroyed} = await openCloseFixture(page, 'tray');
  const savedAction = () => page.evaluate(() => JSON.parse(sessionStorage.getItem('prefs') ?? '{}').closeAction);
  const trigger = (action?: string) => page.evaluate(value => {
    window.dispatchEvent(new CustomEvent(value ? 'suwifi://close-action' : 'suwifi://exit', {detail: value}));
  }, action);
  const box = page.getByRole('checkbox', {name: 'Workshop-Lab'});
  await box.click();
  await expect(page.locator('.operation-bar')).toContainText('关闭窗口将最小化至托盘');
  await close();
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('hidden'))).toBe('yes');
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await trigger();
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('restored'))).toBe('yes');
  await expect(page.getByRole('alertdialog')).toContainText('放弃未保存的更改？');
  await button(page, '继续编辑').click();
  await expect(box).toBeChecked();
  await button(page, '主题').click();
  const tray = page.getByRole('radio', {name: '最小化到托盘'});
  const exit = page.getByRole('radio', {name: '直接退出'});
  await expect(tray).toBeChecked();
  await exit.click();
  await expect.poll(savedAction).toBe('exit');
  await expect.poll(() => page.evaluate(() => JSON.parse(sessionStorage.getItem('tray')!).closeAction)).toBe('exit');
  await trigger('tray');
  await expect(tray).toBeChecked();
  await expect.poll(savedAction).toBe('tray');
  await tray.press('ArrowRight');
  await expect(exit).toBeChecked();
  await page.keyboard.press('Escape');
  await expect(page.locator('.operation-bar')).toContainText('关闭窗口不影响后台服务');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('suwifi-theme-v2')!).closeAction)).toBe('exit');
  await close();
  await expect(page.getByRole('alertdialog')).toContainText('放弃未保存的更改？');
  expect(await destroyed()).toBeNull();
  await button(page, '放弃并关闭').click();
  await expect.poll(destroyed).toBe('yes');
});

test('部署忙碌期间可隐藏，托盘彻底退出先恢复窗口，结束后等待明确确认', async ({page}) => {
  const {close, destroyed} = await openCloseFixture(page, 'tray');
  await button(page, '保存并重启守护服务').click();
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('validating'))).toBe('yes');
  await close();
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('hidden'))).toBe('yes');
  await page.evaluate(() => window.dispatchEvent(new Event('suwifi://exit')));
  await expect(page.getByRole('alertdialog')).toContainText('正在完成当前部署操作');
  await expect(page.getByRole('alertdialog')).toBeFocused();
  await expect(button(page, '退出界面')).toBeDisabled();
  await resume(page);
  await expect(page.getByRole('alertdialog', {name: '退出 SuWifi 界面？'})).toContainText('不影响后台守护服务');
  await expect(button(page, '留在窗口')).toBeFocused();
  await expect(button(page, '退出界面')).toBeEnabled();
  expect(await destroyed()).toBeNull();
  await button(page, '退出界面').click();
  await expect.poll(destroyed).toBe('yes');
});

test('校验保存期间收到桌面关闭请求，完成后仍保护另一网卡未提交的草稿并恢复键盘焦点', async ({page}) => {
  const {close, destroyed} = await openCloseFixture(page);
  await choose(page, '无线网卡', /AC1300/);
  const other = page.getByRole('checkbox', {name: 'Fixture-B'});
  await other.click();
  await choose(page, '无线网卡', /AX210/);
  const save = button(page, '保存并重启守护服务');
  for (const [outcome, key] of [['ok', 'Enter'], ['ok', 'Escape'], ['cancel', 'Escape'], ['fail', 'Enter'], ['fail', 'Escape']] as const) {
    await page.evaluate(mode => sessionStorage.setItem('validateOutcome', mode), outcome);
    await save.focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem('validating'))).toBe('yes');
    await close();
    await close();
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    expect(await destroyed()).toBeNull();
    await resume(page);
    await expect(page.getByRole('alertdialog')).toContainText('放弃未保存的更改？');
    await expect(button(page, '继续编辑')).toBeFocused();
    await page.keyboard.press(key);
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await page.waitForTimeout(500);
    if (outcome === 'fail') {
      await expect(page.getByRole('dialog', {name: '未能完成设置'})).toBeVisible();
      await expect(button(page, '关闭')).toBeFocused();
      await page.keyboard.press('Escape');
      await page.waitForTimeout(100);
    }
    await expect(save).toBeFocused();
  }
  const advanced = button(page, '高级参数');
  await advanced.focus();
  await close();
  await expect(page.getByRole('alertdialog')).toContainText('放弃未保存的更改？');
  await expect(button(page, '继续编辑')).toBeFocused();
  await close();
  await page.waitForTimeout(100);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
  await expect(advanced).toBeFocused();
  await choose(page, '无线网卡', /AC1300/);
  await expect(other).toBeChecked();
  expect(await destroyed()).toBeNull();
});

test('桌面关闭请求先保护跨卡草稿，继续编辑仍能刷新，明确放弃后销毁', async ({page}) => {
  const {close, destroyed} = await openCloseFixture(page);
  await close();
  await expect.poll(destroyed).toBe('yes');
  await page.evaluate(() => sessionStorage.clear());
  await page.reload();
  await expect(button(page, '保存并重启守护服务')).toBeEnabled();
  await choose(page, '无线网卡', /AC1300/);
  await page.getByRole('checkbox', {name: 'Fixture-B'}).click();
  await choose(page, '无线网卡', /AX210/);
  await close();
  await expect(page.getByRole('alertdialog')).toContainText('放弃未保存的更改？');
  expect(await destroyed()).toBeNull();
  await button(page, '继续编辑').click();
  await button(page, '刷新').click();
  await choose(page, '无线网卡', /AC1300/);
  await expect(page.getByRole('checkbox', {name: 'Fixture-B'})).toBeChecked();
  await close();
  await expect(button(page, '放弃并关闭')).toHaveAttribute('data-variant', 'danger');
  await button(page, '放弃并关闭').click();
  await expect.poll(destroyed).toBe('yes');
});

test('同卡慢刷新保留白名单节点和滚动位置，期间只读', async ({page}) => {
  await page.setViewportSize({width: 1280, height: 800});
  await openLegacy(page, true);
  const list = page.locator('.profile-scroll');
  const row = list.locator('.profile-row').first();
  await row.evaluate(el => el.setAttribute('data-original', 'true'));
  await list.evaluate(el => {el.scrollTop = 640;});
  const controlSize = () => row.locator('.row-controls').evaluate(el => [el.clientWidth, el.clientHeight]);
  const initialSize = await controlSize();
  await hold(page, 'list_profiles');
  await button(page, '刷新').click();
  await expect(row.getByRole('checkbox')).toBeDisabled();
  await expect(row).toHaveAttribute('data-original', 'true');
  expect(await controlSize()).toEqual(initialSize);
  expect(await list.evaluate(el => el.scrollTop)).toBe(640);
  await resume(page);
  await expect(row.getByRole('checkbox')).toBeEnabled();
  await expect(row).toHaveAttribute('data-original', 'true');
  expect(await list.evaluate(el => el.scrollTop)).toBe(640);
});

test('网卡读取超时退出刷新，保留只读列表且可重试，迟到响应失效', async ({page}) => {
  await page.clock.install();
  await openLegacy(page);
  const row = page.locator('.profile-row').first();
  await expect(row.getByRole('checkbox')).toBeEnabled();
  for (const [command, job] of [['read_config', 'config'], ['list_adapters', 'adapters'], ['list_profiles', 'profiles']]) {
    await hold(page, command);
    await button(page, '刷新').click();
    await expect(row.getByRole('checkbox')).toBeDisabled();
    await page.clock.fastForward(9500);
    await expect(notice(page)).toContainText('读取超时，请刷新重试');
    expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('cancelled')!).job)).toBe(job);
    await expect(row.getByRole('checkbox')).toBeDisabled();
    await expect(page.getByRole('combobox', {name: '无线网卡'})).toBeEnabled();
    await page.evaluate(() => sessionStorage.removeItem('hold'));
    await button(page, '刷新').click();
    await expect(row.getByRole('checkbox')).toBeEnabled();
    await resume(page);
    await expect(button(page, '保存并重启守护服务')).toBeEnabled();
  }
});

test('异步部署仅对应按钮忙碌，失败诊断链关闭后原按钮回焦', async ({page}) => {
  await openLegacy(page);
  const buttons = page.locator('.operation-bar button');
  for (const remove of [true, false]) {
    const trigger = buttons.nth(remove ? 0 : 1);
    const other = buttons.nth(remove ? 1 : 0);
    await hold(page, remove ? 'remove_service' : 'apply_settings');
    await trigger.click();
    if (remove) await button(page, '停用并卸载').click();
    await expect(trigger).toHaveAttribute('aria-busy', 'true');
    await expect(other).toBeDisabled();
    await expect(other).not.toHaveAttribute('aria-busy', 'true');
    await expect(notice(page)).toContainText(remove ? '正在停用并卸载守护服务…' : '正在更新守护服务…');
    await resume(page);
    await button(page, '查看本次部署诊断').click();
    await expect(button(page, '查看全部部署日志')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
  }
});

test('延迟注销过渡期间及轮询确认注销后，底部卸载始终保持刷新按钮聚焦与可见', async ({page}) => {
  await page.setViewportSize({width: 920, height: 640});
  await openLegacy(page);
  await page.evaluate(() => {
    sessionStorage.setItem('delayedRemove', '1');
    sessionStorage.setItem('probe', JSON.stringify({online: true, scope: 'Internet', detail: '目标可达'}));
  });
  for (const name of ['Office-5G-Lab', 'Studio-Lab', 'Campus-Corp-Auto']) {
    await page.getByRole('checkbox', {name, exact: true}).click();
  }
  await button(page, '检测网络').click();
  await button(page, '详情').focus();
  await page.keyboard.press('Enter');
  expect(await page.locator('.workspace').evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  await button(page, '停用并卸载服务').focus();
  await page.keyboard.press('Enter');
  await button(page, '停用并卸载').press('Enter');
  await expect(notice(page)).toContainText('服务仍处于注册状态');
  const refresh = button(page, '刷新');
  await expect(refresh).toBeFocused();
  await expect(refresh).toBeInViewport({ratio: 1});
  await expect(button(page, '停用并卸载服务')).toBeDisabled({timeout: 5000});
  await expect(refresh).toBeFocused();
  await expect(refresh).toBeInViewport({ratio: 1});
});

test('重测期间弱化旧结果，完成后保留用户主动移走的焦点', async ({page}) => {
  await openLegacy(page);
  await page.evaluate(() => sessionStorage.setItem('probe', JSON.stringify({online: true, scope: 'Internet',
    protocol: 'Https', family: 'IPv6', endpoint: '[2001:db8::1]:443', detail: '目标响应符合预期'})));
  const result = page.locator('.probe-result');
  await button(page, '检测网络').click();
  await expect(result.locator('strong')).toHaveText('公网目标可达');
  await hold(page, 'probe_target');
  const width = (await button(page, '检测网络').boundingBox())!.width;
  expect(width).toBeGreaterThanOrEqual(96);
  await button(page, '检测网络').click();
  await expect(result.locator('strong')).toHaveText('正在重新验证目标…');
  await expect(button(page, '检测中')).toBeFocused();
  expect((await button(page, '检测中').boundingBox())!.width).toBe(width);
  await expect(button(page, '检测中')).toHaveAttribute('aria-busy', 'true');
  await expect(button(page, '检测中')).toHaveAttribute('aria-disabled', 'true');
  await expect(result).toContainText(/上次检测（.*）：公网目标可达/);
  await page.evaluate(() => sessionStorage.setItem('probe', JSON.stringify({online: false, scope: 'Lan', detail: '探测超时'})));
  await button(page, '查看日志').focus();
  await resume(page);
  await expect(result).toContainText('探测超时');
  await expect(result.locator('span')).toHaveCount(1);
  await expect(button(page, '查看日志')).toBeFocused();
});

test('长日志宽屏、自动换行、同源刷新保留阅读位置与跳至最新', async ({page}) => {
  await page.setViewportSize({width: 1680, height: 1120});
  await openLegacy(page);
  await page.evaluate(() => sessionStorage.setItem(
    'events',
    '2026-12-31 17:15:55  服务启动  最早记录\n' + ('Fixture '.repeat(64) + '\n').repeat(120),
  ));
  await button(page, '查看日志').click();
  await page.getByRole('tab', {name: '当前事件'}).click();
  const drawer = page.getByRole('dialog');
  const pre = drawer.locator('pre');
  await expect(pre).toBeVisible();
  expect(await pre.evaluate(el => el.textContent!.endsWith('2026-12-31 17:15:55  服务启动  最早记录'))).toBe(true);
  await expect(button(page, '自动换行')).toHaveAttribute('data-variant', 'secondary');
  await expect(button(page, '自动换行')).toHaveAttribute('aria-pressed', 'true');
  expect((await drawer.boundingBox())!.width).toBeCloseTo(680, 0);
  expect((await pre.boundingBox())!.height).toBeGreaterThan(600);
  await expect(drawer).toHaveCSS('transition-property', 'width');
  await expect(drawer).not.toHaveCSS('transition-duration', '0s');
  await button(page, '宽屏').click();
  await expect(drawer).toHaveCSS('width', '920px');
  await button(page, '自动换行').click();
  expect(await pre.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
  await button(page, '自动换行').click();
  const offsetBeforeRefresh = await pre.evaluate(el => {
    el.scrollTop = 2300;
    el.setAttribute('data-reading', 'true');
    return el.scrollHeight - el.scrollTop;
  });
  await hold(page, 'read_diagnostics');
  await button(page, '刷新诊断').click();
  await expect(button(page, '刷新诊断')).toHaveAttribute('aria-busy', 'true');
  await expect(pre).toHaveAttribute('data-reading', 'true');
  await page.evaluate(() => sessionStorage.setItem('events', sessionStorage.getItem('events') + '最新记录\n'));
  await resume(page);
  await expect(pre).toContainText('最新记录');
  expect(await pre.evaluate(el => el.textContent!.startsWith('最新记录\n'))).toBe(true);
  await expect(pre).toHaveAttribute('data-reading', 'true');
  expect(await pre.evaluate(el => el.scrollTop)).toBeGreaterThan(2300);
  expect(await pre.evaluate(el => el.scrollHeight - el.scrollTop)).toBe(offsetBeforeRefresh);
  await button(page, '跳至最新').click();
  expect(await pre.evaluate(el => el.scrollTop)).toBe(0);
  await button(page, '收窄').click();
  await expect(drawer).toHaveCSS('width', '680px');
  await page.emulateMedia({reducedMotion: 'reduce'});
  await expect(drawer).not.toHaveCSS('transition-property', 'width');
  await page.setViewportSize({width: 920, height: 640});
  await expect(drawer).toHaveCSS('width', '460px');
  expect(await drawer.locator('.diagnostic-tools').evaluate(el => {
    const controls = [...el.querySelectorAll('button')];
    return controls.length === 4 && new Set(controls.map(c => c.getBoundingClientRect().top)).size === 1
      && el.scrollWidth <= el.clientWidth;
  })).toBe(true);
});

test('当前关联区分离线、未知和三级信号，长网络详情不挤出检测按钮', async ({page}) => {
  await page.setViewportSize({width: 1280, height: 800});
  await openLegacy(page);
  const signal = page.locator('.network-name b');
  for (const [connected, quality, token] of [
    [false, 90, 'fg-muted'], [true, null, 'fg-muted'], [true, 0, 'danger'], [true, 29, 'danger'],
    [true, 30, 'warning'], [true, 59, 'warning'], [true, 60, 'positive'],
  ] as const) {
    await page.evaluate(link => sessionStorage.setItem('link', JSON.stringify(link)), {
      connected, quality, profileName: 'Long-WiFi-'.repeat(20), ssid: 'Lab'.repeat(32),
      addresses: Array(10).fill('2001:db8:1111:2222:3333:4444:5555:6666'), gateways: Array(5).fill('192.0.2.1'),
    });
    await button(page, '刷新').click();
    await expect(signal).toHaveText(connected && quality != null ? quality + '%' : '—');
    const color = await signal.evaluate((el, key) => {
      const style = getComputedStyle(el);
      const value = style.getPropertyValue('--sk-' + key).trim();
      const hex = style.color.match(/\d+/g)!.map(n => Number(n).toString(16).padStart(2, '0')).join('');
      return '#' + hex === value;
    }, token);
    expect(color, token).toBe(true);
    await expect(button(page, '检测网络')).toBeInViewport({ratio: 1});
  }
});

test('行内信号按质量着色，关闭射频或网卡离线时隐藏扫描和实时信号', async ({page}) => {
  await openLegacy(page);
  const signals = page.locator('.profile-row .signal');
  await expect(signals.first()).toHaveAttribute('title', '暂未扫描到信号');
  await page.evaluate(() => {
    sessionStorage.setItem('scan', JSON.stringify({'Office-5G-Lab': 75, 'Studio-Lab': 30, 'Workshop-Lab': 29}));
    sessionStorage.setItem('link', JSON.stringify({profileName: 'Office-5G-Lab', ssid: 'Office-5G-Lab', connected: true, quality: 60}));
  });
  await button(page, '刷新').click();
  for (const [index, tone] of [[0, 'positive'], [1, 'warning'], [3, 'danger']] as const) {
    const bars = signals.nth(index).locator('.signal-bars');
    await expect(bars).toHaveAttribute('data-tone', tone);
    const lit = bars.locator('i[data-lit=true]').first();
    expect(await lit.evaluate((el, tone) => {
      const style = getComputedStyle(el);
      const rgb = style.backgroundColor.match(/\d+/g)!.map(n => Number(n).toString(16).padStart(2, '0')).join('');
      return '#' + rgb === style.getPropertyValue('--sk-' + tone).trim();
    }, tone)).toBe(true);
  }
  const report = (link: object) => page.evaluate(value => {
    sessionStorage.setItem('link', JSON.stringify(value));
    document.dispatchEvent(new Event('visibilitychange'));
  }, link);
  await report({profileName: 'Office-5G-Lab', ssid: 'New', connected: true, quality: 80});
  await expect(signals.first()).toHaveText('—');
  await expect(signals.nth(1)).toHaveText('30%');
  await report({radio: 'off'});
  await expect(signals.first()).toHaveAttribute('title', '无线射频已关闭');
  await expect(signals.nth(1)).toHaveText('—');
  await expect(page.locator('.signal-bars')).toHaveCount(0);
  await hold(page, 'scan_signals');
  await report({profileName: 'Office-5G-Lab', ssid: 'New', connected: true, quality: 60});
  await expect(signals.first()).toHaveText('60%');
  await expect(signals.nth(1)).toHaveAttribute('title', '暂未扫描到信号');
  await expect(signals.nth(3)).toHaveText('—');
  await resume(page);
  await expect(signals.nth(1)).toHaveText('30%');
  await expect(signals.nth(3)).toHaveText('29%');
  await page.evaluate(() => sessionStorage.setItem('probe', JSON.stringify({online: true, scope: 'Internet'})));
  await button(page, '检测网络').click();
  await expect(page.locator('.probe-result')).toContainText('公网目标可达');
  await page.evaluate(() => sessionStorage.setItem('offline', 'yes'));
  await button(page, '刷新').click();
  await expect(signals.nth(1)).toHaveAttribute('title', '网卡已离线');
  await expect(page.locator('.signal-bars')).toHaveCount(0);
  await expect(page.locator('.probe-result')).toContainText('尚未检测');
});

test('切换网络与断开后不再显示上次的绿色手动检测结果', async ({page}) => {
  await openLegacy(page);
  const report = (name: string | null) => page.evaluate(profileName => {
    sessionStorage.setItem('probe', JSON.stringify({online: true, scope: 'Internet'}));
    sessionStorage.setItem('link', JSON.stringify({connected: !!profileName, profileName, ssid: profileName}));
    document.dispatchEvent(new Event('visibilitychange'));
  }, name);
  await report('Office-5G-Lab');
  await expect(page.locator('.network-name strong')).toHaveText('Office-5G-Lab');
  await hold(page, 'probe_target');
  await button(page, '检测网络').click();
  await expect(button(page, '检测中')).toBeVisible();
  await report('Studio-Lab');
  await expect(page.locator('.probe-result')).toContainText('尚未检测');
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('cancelled')!).job)).toBe('probe');
  await report('Office-5G-Lab');
  await expect(page.locator('.network-name strong')).toHaveText('Office-5G-Lab');
  await resume(page);
  await expect(button(page, '检测网络')).toBeEnabled();
  await expect(page.locator('.probe-result')).toContainText('尚未检测');
  for (const next of ['Studio-Lab', null]) {
    await button(page, '检测网络').click();
    await expect(page.locator('.probe-result')).toContainText('公网目标可达');
    await report(next);
    await expect(page.locator('.network-name strong')).toHaveText(next ?? '—');
    await expect(page.locator('.probe-result')).toContainText('尚未检测');
  }
});

test('同名连接缺少本次质量或 SSID 改变时清除旧的关联与行内信号', async ({page}) => {
  await openLegacy(page);
  const profileName = 'Office-5G-Lab';
  for (const [ssid, quality, expected] of [[profileName, 86, '86%'], [profileName, null, '—'],
    [profileName, 86, '86%'], ['second', 86, '—']] as const) {
    await page.evaluate(link => sessionStorage.setItem('link', JSON.stringify(link)), {
      connected: true, profileName, ssid, quality,
    });
    await button(page, '刷新').click();
    await expect(page.locator('.network-name b')).toHaveText(expected);
    await expect(page.locator('.profile-row .signal').first()).toHaveText(expected);
  }
});

test('首读期间禁止部署，切换中和未知态同步显示在选择器与当前关联', async ({page}) => {
  await page.addInitScript(() => sessionStorage.setItem('pending', '1'));
  await openLegacy(page);
  await expect(page.locator('.selected-count')).toContainText('3 / 可选 7 · 共 10');
  await expect(button(page, '正在核实服务状态…')).toBeDisabled();
  await page.evaluate(() => sessionStorage.removeItem('pending'));
  for (const [state, label] of [['transitioning', '切换中'], ['unknown', '状态未知'], ['disconnected', '未连接']]) {
    await page.evaluate(state => sessionStorage.setItem('link', JSON.stringify({state})), state);
    await button(page, '刷新').click();
    await expect(page.getByRole('combobox', {name: '无线网卡'})).toContainText(label);
    await expect(page.locator('.observation').first()).toContainText(label);
  }
  await expect(button(page, '保存并重启守护服务')).toBeEnabled();
});

test('作用域缺失时概览与诊断均保留未知作用域', async ({page}) => {
  await openLegacy(page);
  await expect(page.locator('.overview-status')).toContainText('目标可达，作用域未知');
  await expect(page.locator('.overview-status')).not.toContainText('公网目标可达');
  await button(page, '查看日志').click();
  await page.getByRole('tab', {name: '状态摘要'}).click();
  await expect(page.locator('.diagnostic-summary')).toContainText('目标可达，作用域未知');
  await expect(page.locator('.diagnostic-summary')).not.toContainText('公网');
});

test('服务读取失败后顶栏告警，诊断与卸载保护随读取恢复', async ({page}) => {
  await openLegacy(page);
  await expect(page.locator('.operation-bar')).toContainText('当前无未保存更改 · 点击将重新应用并重启服务');
  const remove = button(page, '停用并卸载服务');
  await expect(page.locator('.service-status-pill[data-state="ok"]')).toContainText('守护运行中');
  await page.evaluate(() => sessionStorage.setItem('unavailable', '1'));
  await button(page, '刷新').click();
  await expect(page.locator('.service-status-pill[data-state="warn"]')).toContainText('服务暂不可读');
  await expect(button(page, '应用守护配置')).toBeEnabled();
  await expect(notice(page)).toContainText('应用将按实际注册状态安装或重启服务');
  await page.locator('.profile-row[data-locked=true]').first().click();
  await expect(page.locator('.operation-bar')).toContainText('服务状态未知 · 点击应用将安装或重启服务');
  await expect(remove).toBeDisabled();
  await button(page, '查看日志').click();
  await page.getByRole('tab', {name: '状态摘要'}).click();
  await expect(page.getByRole('dialog')).toContainText('服务状态暂不可读');
  await expect(page.locator('.diagnostic-summary')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.evaluate(() => sessionStorage.removeItem('unavailable'));
  await button(page, '刷新').click();
  await expect(page.locator('.service-status-pill[data-state="ok"]')).toContainText('守护运行中');
  await expect(remove).toBeEnabled();
});

test('高级参数直接确定保留预设下的历史端点，切换预设或恢复默认才清除', async ({page}) => {
  for (const edit of ['none', 'switch', 'reset']) {
    await openLegacy(page);
    await button(page, '高级参数').click();
    if (edit === 'switch') await choose(page, '探测模式', /Global/);
    if (edit === 'reset') await button(page, '恢复默认').click();
    await button(page, '确定').click();
    await button(page, '高级参数').click();
    await choose(page, '探测模式', /Custom/);
    await expect(page.getByRole('textbox', {name: '主机 / IP'})).toHaveValue(edit === 'none' ? 'legacy.example' : '');
    if (edit === 'none') await expect(page.getByRole('textbox', {name: 'HTTPS 路径'})).toHaveValue('/check');
  }
});

test('无偏好时首次跟随深色系统，系统切换后仍持久化 system', async ({page}) => {
  await page.emulateMedia({colorScheme: 'dark'});
  await open(page);
  await expect(page.locator('html')).toHaveAttribute('data-sukit-mode', 'dark');
  await page.emulateMedia({colorScheme: 'light'});
  await expect(page.locator('html')).toHaveAttribute('data-sukit-mode', 'light');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('suwifi-theme-v2')!)))
    .toEqual({preset: 'paper', mode: 'system', closeAction: 'tray'});
});

test('原生读取异常保留有效缓存，缺少窗口命令时仍可启动', async ({page}) => {
  await page.addInitScript(() => {
    localStorage.setItem('suwifi-theme-v2', JSON.stringify({preset: 'glass', mode: 'dark'}));
    Object.assign(window, {isTauri: true, __TAURI_INTERNALS__: {
      async invoke(name: string) {
        if (name === 'read_config') return {baseline: {kind: 'missing'}, settings: null};
        if (name === 'list_adapters') return [];
        throw new Error(name);
      },
    }});
  });
  await open(page);
  await expect(page.locator('html')).toHaveAttribute('data-sukit-theme', 'glass');
  await expect(page.locator('html')).toHaveAttribute('data-sukit-mode', 'dark');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('suwifi-theme-v2')!)))
    .toEqual({preset: 'glass', mode: 'dark'});
});

test('未落盘及损坏 XML 不回写缓存，迟到偏好只在未手动切换时应用', async ({page}) => {
  await page.addInitScript(() => {
    localStorage.setItem('suwifi-theme-v2', JSON.stringify({preset: 'silk', mode: 'dark'}));
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (key === 'suwifi-theme-v2') write.call(sessionStorage, 'write', value);
      write.call(this, key, value);
    };
    Object.assign(window, {isTauri: true, __TAURI_INTERNALS__: {
      async invoke(cmd: string) {
        if (cmd === 'read_ui_preferences') {
          const mode = location.search;
          if (mode === '?absent') return null;
          if (mode === '?corrupt') throw {kind: 'invalidPreferences', message: '损坏'};
          await new Promise(resolve => window.addEventListener('resumeFixture', resolve, {once: true}));
          return {preset: 'glass', mode: 'light'};
        }
        if (cmd === 'read_config') return {baseline: {kind: 'missing'}, settings: null};
        if (cmd === 'list_adapters') return [];
        if (cmd === 'read_status') return {installed: false, running: false};
      },
    }});
  });
  const root = page.locator('html');
  for (const scenario of ['absent', 'corrupt', 'late', 'edited']) {
    await page.goto('/?' + scenario);
    await expect(button(page, '主题')).toBeVisible();
    await expect(root).toHaveAttribute('data-sukit-theme', 'silk');
    await expect(root).toHaveAttribute('data-sukit-mode', 'dark');
    expect(await page.evaluate(() => sessionStorage.getItem('write'))).toBeNull();
    if (scenario === 'edited') {
      await button(page, '主题').click();
      await page.getByTestId('sukit-theme-preset-pure').click();
      await page.keyboard.press('Escape');
    }
    await resume(page);
    if (scenario === 'late') {
      await expect(root).toHaveAttribute('data-sukit-theme', 'glass');
      await expect(root).toHaveAttribute('data-sukit-mode', 'light');
    }
    if (scenario === 'edited') {
      await expect(root).toHaveAttribute('data-sukit-theme', 'pure');
      await expect(root).toHaveAttribute('data-sukit-mode', 'dark');
    }
    await page.evaluate(() => sessionStorage.clear());
  }
});

test('损坏的浏览器偏好整体回退，跟随系统独立持久化', async ({page}) => {
  await open(page);
  for (const value of ['{', '{"preset":"glass","mode":"invalid"}']) {
    await page.evaluate(text => localStorage.setItem('suwifi-theme-v2', text), value);
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-sukit-theme', 'paper');
    await expect(page.locator('html')).toHaveAttribute('data-sukit-mode', 'light');
  }
  await button(page, '主题').click();
  await page.getByText('跟随系统', {exact: true}).click();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('suwifi-theme-v2')!)))
    .toEqual({preset: 'paper', mode: 'system', closeAction: 'tray'});
});

test('偏好写入失败仍可切换主题和编辑配置', async ({page}) => {
  await page.addInitScript(() => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (key === 'suwifi-theme-v2') throw new DOMException('存储被禁用');
      write.call(this, key, value);
    };
  });
  await open(page);
  await button(page, '主题').click();
  await page.getByTestId('sukit-theme-preset-silk').click();
  await page.keyboard.press('Escape');
  await expect(page.locator('html')).toHaveAttribute('data-sukit-theme', 'silk');
  await expect(notice(page)).toContainText('主题偏好写入失败');
  await button(page, '高级参数').click();
  await expect(page.getByRole('dialog')).toBeVisible();
});

test('合成桌面宿主以 XML 偏好为准，事务未命中不展示历史错误', async ({page}) => {
  await page.addInitScript(() => {
    localStorage.setItem('suwifi-theme-v2', JSON.stringify({preset: 'paper', mode: 'light'}));
    Object.assign(window, {isTauri: true, __TAURI_INTERNALS__: {
      async invoke(name: string, args: {req: {mode: string; source: string; transactionId: string}}) {
        switch (name) {
          case 'read_ui_preferences': return {preset: 'botanical', mode: 'dark'};
          case 'sync_window_frame': return sessionStorage.setItem('frame', JSON.stringify(args.req));
          case 'save_ui_preferences': return sessionStorage.setItem('saved-mode', args.req.mode);
          case 'read_config': return {baseline: {kind: 'missing'}, settings: null};
          case 'list_adapters': return [];
          case 'read_status': return {installed: true, running: false, validation: 'unknown', target: 'unknown'};
          case 'remove_service': throw {kind: 'setup', transactionId: 'a'.repeat(32), message: '模拟卸载失败'};
          case 'read_diagnostics': {
            const calls = JSON.parse(sessionStorage.getItem('diagnosticCalls') ?? '[]');
            sessionStorage.setItem('diagnosticCalls', JSON.stringify([...calls, args.req]));
            return {...args.req, text: 'b'.repeat(32) + ' 历史事务详情', truncated: false};
          }
          default: throw new Error(name);
        }
      },
    }});
  });
  await open(page);
  await expect(page.locator('html')).toHaveAttribute('data-sukit-theme', 'botanical');
  await expect(page.locator('html')).toHaveAttribute('data-sukit-mode', 'dark');
  const frame = () => page.evaluate(() => JSON.parse(sessionStorage.getItem('frame')!));
  await expect.poll(frame).toEqual({theme: 'dark', background: 0x0e120f, foreground: 0xeff1ec});
  await page.emulateMedia({forcedColors: 'active'});
  await expect.poll(frame).toEqual({theme: 'dark', background: null, foreground: null});
  await page.emulateMedia({forcedColors: 'none'});
  await button(page, '主题').click();
  await page.getByText('跟随系统', {exact: true}).click();
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('saved-mode'))).toBe('system');
  await expect.poll(frame).toEqual({theme: null, background: 0xe9e4d8, foreground: 0x1f241f});
  await page.keyboard.press('Escape');
  await button(page, '停用并卸载服务').click();
  await button(page, '停用并卸载').click();
  await button(page, '查看本次部署诊断').click();
  await expect(page.getByRole('dialog')).toContainText('未找到事务 ID · ' + 'a'.repeat(32));
  await expect(page.getByText(/历史事务详情/)).toHaveCount(0);
  await button(page, '查看全部部署日志').click();
  await expect(page.getByRole('dialog')).toContainText('历史事务详情');
  await button(page, '仅看本次事务').click();
  await page.getByRole('tab', {name: '当前事件'}).click();
  await button(page, '刷新诊断').click();
  await page.getByRole('tab', {name: '状态摘要'}).click();
  const filtered = {source: 'setup', transactionId: 'a'.repeat(32)};
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('diagnosticCalls')!))).toEqual([
    filtered, {source: 'setup'}, filtered, {source: 'events'}, {source: 'events'},
  ]);
});
