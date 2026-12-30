import {box, button, choose, expect, notice, test, type Page} from './support';
import {adapters, fixtureConfig, fixtureProfiles} from '../../src/runtime/fixtures/scenarios';
import type {CloseAction, Settings, Ticket} from '../../src/runtime/contracts';

export const hold = (page: Page, command: string) => page.evaluate(cmd => sessionStorage.setItem('hold', cmd), command);
export const resume = (page: Page) => page.evaluate(() => {
  sessionStorage.removeItem('hold');
  window.dispatchEvent(new Event('resumeFixture'));
});
const stored = (page: Page, key: string) => page.evaluate(k => sessionStorage.getItem(k), key);
const row = (page: Page, name: string) => page.getByRole('listitem').filter({hasText: name});
async function pauseClock(page: Page) {
  await page.clock.install({time: new Date('2026-01-01T00:00:00Z')});
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
}

export async function openCloseFixture(page: Page, closeAction: CloseAction = 'exit', path = '/', config = fixtureConfig('installed')) {
  const rows = adapters.map(a => fixtureProfiles('installed', a.adapterGuid));
  Object.assign(rows[0].find(p => p.open)!, {ssid: 'A', ssidHex: '41'});
  await page.addInitScript(({adapters, rows, config, closeAction}) => {
    const handlers = new Map<number, (event: unknown) => void>();
    const eventListeners = new Map<number, {event: string; domListener: EventListener}>();
    const connected = new Map<string, {profileName: string; ssid: string; ssidHex?: string}>();
    let nextCallbackId = 1;
    let nextEventId = 1;
    let latest: {revision: number; payload: string} | undefined;
    let committed = 0;
    let maximized = false;
    function removeRegisteredEventListener(eventId: number) {
      const entry = eventListeners.get(eventId);
      if (!entry) return;
      eventListeners.delete(eventId);
      window.removeEventListener(entry.event, entry.domListener);
    }
    function isWindowMaximized() {
      const external = sessionStorage.getItem('externalMaximized');
      return external ? external === 'yes' : maximized;
    }
    function flushPreferences() {
      if (!latest || latest.revision <= committed) return;
      sessionStorage.setItem('prefs', latest.payload);
      committed = latest.revision;
    }
    function currentProfiles(adapterGuid: string) {
      const idx = adapters.findIndex(a => a.adapterGuid === adapterGuid);
      if (idx < 0) return [];
      return rows[idx]
        .filter(p => p.name !== sessionStorage.getItem('missingProfile'))
        .map(p => p.name === 'Atrium-Guest' && sessionStorage.getItem('replaced') ? {...p, ssid: 'B', ssidHex: '42'} : p);
    }
    function link(adapterGuid: string) {
      const current = connected.get(adapterGuid);
      const profileName = current?.profileName ?? null;
      return {
        adapterGuid,
        profileName,
        ssid: current?.ssid ?? null,
        ...(current?.ssidHex ? {ssidHex: current.ssidHex} : {}),
        connected: !!profileName,
        addresses: [],
        gateways: [],
        radio: 'on',
      };
    }
    Object.assign(window, {
      isTauri: true,
      ...(sessionStorage.getItem('fastLifecycleTimeout') === 'yes' && {__SUWIFI_LIFECYCLE_TIMEOUT_MS__: 60}),
      __TAURI_EVENT_PLUGIN_INTERNALS__: {
        unregisterListener(_event: string, eventId: number) {
          removeRegisteredEventListener(eventId);
        },
      },
      __TAURI_INTERNALS__: {
      metadata: {currentWindow: {label: 'main'}},
      transformCallback(fn: (event: unknown) => void) {
        const id = nextCallbackId++;
        handlers.set(id, fn);
        return id;
      },
      unregisterCallback(id: number) {
        handlers.delete(id);
      },
      async invoke(cmd: string, args: {event: string; handler: number; req: {
        adapterGuid: string; ticket: Ticket; profileName: string; ssidHex: string; source: string; revision?: number; settings: Settings;
      }}) {
        if (cmd === 'save_ui_preferences') {
          const {revision = (latest?.revision ?? 0) + 1, ...prefs} = args.req;
          if (!latest || revision > latest.revision) latest = {revision, payload: JSON.stringify(prefs)};
          sessionStorage.setItem('submittedPrefs', JSON.stringify(args.req));
        }
        if (sessionStorage.getItem('hold') === cmd || cmd === 'validate_apply') {
          const key = cmd === 'validate_apply' ? 'validating' : cmd;
          sessionStorage.setItem(key, 'yes');
          await new Promise(resolve => window.addEventListener('resumeFixture', resolve, {once: true}));
          sessionStorage.removeItem(key);
        }
        switch (cmd) {
          case 'plugin:event|listen': {
            const eventId = nextEventId++;
            const callbackId = args.handler;
            const domListener: EventListener = e => handlers.get(callbackId)?.({
              event: args.event, id: eventId, payload: (e as CustomEvent).detail,
            });
            eventListeners.set(eventId, {event: args.event, domListener});
            window.addEventListener(args.event, domListener);
            if (args.event === 'tauri://close-requested' && sessionStorage.getItem('hangCloseListen') === 'yes') {
              return new Promise(() => {});
            }
            return eventId;
          }
          case 'plugin:event|unlisten':
            removeRegisteredEventListener((args as unknown as {eventId: number}).eventId);
            return;
          case 'plugin:window|is_maximized':
            return isWindowMaximized();
          case 'plugin:window|minimize':
            return sessionStorage.setItem('minimized', 'yes');
          case 'plugin:window|toggle_maximize':
            maximized = !isWindowMaximized();
            sessionStorage.removeItem('externalMaximized');
            sessionStorage.setItem('maximized', maximized ? 'yes' : 'no');
            window.dispatchEvent(new CustomEvent('tauri://resize', {detail: {width: 1920, height: 1080}}));
            return;
          case 'plugin:window|start_dragging':
            return sessionStorage.setItem('dragged', 'yes');
          case 'plugin:window|destroy':
            throw {kind: 'forbidden', message: '已移除 core:window:allow-destroy 权限'};
          case 'read_lifecycle_state': {
            const failLeft = Number(sessionStorage.getItem('failLifecycleCount') ?? '0');
            if (failLeft > 0) {
              if (failLeft > 1) sessionStorage.setItem('failLifecycleCount', String(failLeft - 1));
              else sessionStorage.removeItem('failLifecycleCount');
              throw {kind: 'ipc', message: '模拟生命周期读取瞬断'};
            }
            if (sessionStorage.getItem('malformedLifecycleOnce') === 'yes') {
              sessionStorage.removeItem('malformedLifecycleOnce');
              return {deploying: 'malformed'};
            }
            if (sessionStorage.getItem('holdIdleLifecycleOnce') === 'yes') {
              sessionStorage.removeItem('holdIdleLifecycleOnce');
              await new Promise(resolve => window.addEventListener('releaseIdleLifecycleOnce', resolve, {once: true}));
              return {deploying: false};
            }
            if (sessionStorage.getItem('hangNextLifecycleOnce') === 'yes') {
              sessionStorage.removeItem('hangNextLifecycleOnce');
              return new Promise(() => {});
            }
            return {deploying: sessionStorage.getItem('nativeDeployBusy') === 'yes'};
          }
          case 'close_window': {
            sessionStorage.setItem('closeAttempts', String(Number(sessionStorage.getItem('closeAttempts') ?? '0') + 1));
            const expiredLeft = Number(sessionStorage.getItem('holdExpiredBusyCount') ?? '0');
            if (expiredLeft > 0) {
              sessionStorage.setItem('holdExpiredBusyCount', String(expiredLeft - 1));
              await new Promise(resolve => window.addEventListener('releaseExpiredBusy', resolve, {once: true}));
              throw {kind: 'busy', message: '持续过期忙碌异常'};
            }
            if (sessionStorage.getItem('holdCloseBusyOnce') === 'yes') {
              sessionStorage.removeItem('holdCloseBusyOnce');
              await new Promise(resolve => window.addEventListener('releaseCloseBusy', resolve, {once: true}));
              throw {kind: 'busy', message: '正在完成当前部署操作，请稍候再关闭窗口。'};
            }
            if (sessionStorage.getItem('nativeDeployBusy') === 'yes') {
              throw {kind: 'busy', message: '正在完成当前部署操作，请稍候再关闭窗口。'};
            }
            if (sessionStorage.getItem('destroyError')) throw {kind: 'window', message: '模拟窗口关闭失败'};
            flushPreferences();
            return sessionStorage.setItem('destroyed', 'yes');
          }
          case 'plugin:window|show': return sessionStorage.removeItem('hidden');
          case 'plugin:window|set_focus': return sessionStorage.setItem('restored', 'yes');
          case 'read_ui_preferences': return {preset: 'paper', mode: 'system', closeAction};
          case 'save_ui_preferences': return flushPreferences();
          case 'sync_window_frame': {
            const attempts = JSON.parse(sessionStorage.getItem('frameAttempts') ?? '[]');
            attempts.push(args.req);
            sessionStorage.setItem('frameAttempts', JSON.stringify(attempts));
            const targetHoldAttempt = Number(sessionStorage.getItem('holdFailFrameAttempt') ?? '0');
            if (sessionStorage.getItem('holdFailFrame') === 'yes' || (targetHoldAttempt > 0 && attempts.length === targetHoldAttempt)) {
              sessionStorage.removeItem('holdFailFrame');
              sessionStorage.removeItem('holdFailFrameAttempt');
              sessionStorage.setItem('holdingFailFrame', 'yes');
              await new Promise(resolve => window.addEventListener('releaseFailFrame', resolve, {once: true}));
              sessionStorage.removeItem('holdingFailFrame');
              throw {kind: 'window', message: '模拟标题栏同步阻塞失败'};
            }
            const delay = Number(sessionStorage.getItem('failFrameDelay') ?? '0');
            const failLeft = Number(sessionStorage.getItem('failFrameCount') ?? (sessionStorage.getItem('failNextFrame') ? '1' : '0'));
            if (failLeft > 0) {
              sessionStorage.removeItem('failNextFrame');
              sessionStorage.removeItem('failFrameDelay');
              if (failLeft > 1) sessionStorage.setItem('failFrameCount', String(failLeft - 1));
              else sessionStorage.removeItem('failFrameCount');
              if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
              throw {kind: 'window', message: '模拟标题栏同步失败'};
            }
            const history = JSON.parse(sessionStorage.getItem('frameHistory') ?? '[]');
            history.push(args.req);
            sessionStorage.setItem('frameHistory', JSON.stringify(history));
            return sessionStorage.setItem('frame', JSON.stringify(args.req));
          }
          case 'sync_tray_state': return sessionStorage.setItem('tray', JSON.stringify(args.req));
          case 'hide_to_tray':
            if (sessionStorage.getItem('trayError')) throw {kind: 'tray', message: '系统托盘暂不可用'};
            return sessionStorage.setItem('hidden', 'yes');
          case 'read_config': return config;
          case 'list_adapters': return adapters;
          case 'list_profiles': return currentProfiles(args.req.adapterGuid);
          case 'read_link':
            sessionStorage.setItem(cmd, 'yes');
            if (sessionStorage.getItem('linkError')) throw {kind: 'ipc', message: '模拟链路读取失败'};
            return {...link(args.req.adapterGuid), ...JSON.parse(sessionStorage.getItem('link') ?? '{}')};
          case 'connect_profile': {
            sessionStorage.setItem('manual', JSON.stringify(args.req));
            if (sessionStorage.getItem('radioOff')) {
              throw {kind: 'nativeError', win32Code: 0x80342002, message: '无线射频已关闭'};
            }
            if (args.req.profileName === 'Atrium-Guest' && sessionStorage.getItem('replaced') && args.req.ssidHex !== '42') {
              throw {kind: 'identityChanged', message: '同名配置的网络身份已变更，请刷新后重新核对。'};
            }
            const {profileName, ticket} = args.req;
            const adapterGuid = ticket.adapterGuid!;
            if (sessionStorage.getItem('associating') === 'previous') {
              return {adapterGuid, profileName, connected: false, link: link(adapterGuid), detail: '系统正在完成无线关联…'};
            }
            const matched = currentProfiles(adapterGuid).find(p => p.name === profileName);
            connected.set(adapterGuid, {
              profileName,
              ssid: matched?.ssid ?? profileName,
              ssidHex: matched?.ssidHex ?? args.req.ssidHex,
            });
            if (sessionStorage.getItem('associating')) {
              return {adapterGuid, profileName, connected: false, detail: '系统正在完成无线关联…',
                link: {...link(adapterGuid), state: 'transitioning', connected: false, profileName: null, ssid: null}};
            }
            return {adapterGuid, profileName, connected: true, link: link(adapterGuid), detail: '连接成功'};
          }
          case 'cancel_job': return sessionStorage.setItem('cancelled', JSON.stringify(args.req));
          case 'scan_signals': {
            const scan = JSON.parse(sessionStorage.getItem('scan') ?? '{"state":"fresh","quality":{}}');
            sessionStorage.setItem('lastScan', scan.state);
            return {adapterGuid: args.req.ticket.adapterGuid, ...scan};
          }
          case 'read_status':
            sessionStorage.setItem(cmd, 'yes');
            return {
              installed: true, running: true, automatic: true, validation: 'passed', target: 'reachable',
              targetScope: 'Internet', detail: '每 15 秒检查一次',
              stale: !!sessionStorage.getItem('stale'), staleAfterSeconds: 180,
              ...JSON.parse(sessionStorage.getItem('status') ?? '{}'),
              get stateText() {
                if (sessionStorage.getItem('failRender') === 'yes') {
                  throw new Error('模拟渲染异常');
                }
                const override = JSON.parse(sessionStorage.getItem('status') ?? '{}').stateText;
                return override ?? '联网正常';
              },
            };
          case 'read_diagnostics': return {source: args.req.source, text: '模拟事件记录', truncated: false};
          case 'validate_apply': {
            const mode = sessionStorage.getItem('validateOutcome');
            if (mode === 'cancel') throw {kind: 'cancelled', win32Code: 1223, message: '取消授权'};
            if (mode === 'fail') throw {kind: 'setup', transactionId: 'a'.repeat(32), message: '模拟校验失败'};
            return args.req;
          }
          case 'apply_settings':
            config.settings = args.req.settings;
            return {baseline: config.baseline, warnings: [], transactionId: 'a'.repeat(32)};
        }
      },
    }});
  }, {adapters, closeAction, rows, config});
  const close = () => page.evaluate(() => window.dispatchEvent(new Event('tauri://close-requested')));
  const exit = () => page.evaluate(() => window.dispatchEvent(new Event('suwifi://exit')));
  const destroyed = () => stored(page, 'destroyed');
  await page.goto(path);
  await expect(button(page, '保存并重启守护服务')).toBeEnabled();
  return {close, exit, destroyed};
}

export function windowRegressions(path: string) {
  const start = (page: Page, action: CloseAction = 'exit') => openCloseFixture(page, action, path);

  test('旧版开放配置取消勾选后被替换，手动连接和重新部署分别要求确认', async ({page}) => {
    const config = fixtureConfig('installed');
    const name = 'Atrium-Guest';
    config.settings!.profiles.push({name, allowOpen: true});
    await openCloseFixture(page, 'exit', path, config);
    const guest = box(page, name);
    await expect(guest).toBeChecked();
    await guest.click();
    await page.evaluate(() => sessionStorage.setItem('replaced', 'yes'));
    await button(page, '刷新').click();
    await expect(notice(page)).toContainText('同名配置的身份已变更');
    await button(page, '连接 ' + name).click();
    await expect(page.getByRole('alertdialog')).toContainText('「Atrium-Guest」（SSID：B）');
    expect(await stored(page, 'manual')).toBeNull();
    await button(page, '立即连接').click();
    await expect(row(page, name)).toContainText('当前');
    expect(JSON.parse((await stored(page, 'manual'))!)).toMatchObject({ssidHex: '42', allowOpen: true});
    await guest.click();
    await button(page, '保存并重启守护服务').click();
    await expect(page.getByRole('alertdialog')).toContainText('确认身份变更');
    await button(page, '确认身份更新').click();
    await expect(page.getByRole('alertdialog')).toContainText('开放网络风险确认');
  });

  test('已保存但未授权的开放项勾选后显示本卡未保存更改，直接关闭需确认', async ({page}) => {
    const config = fixtureConfig('installed');
    config.settings!.profiles.push({name: 'Atrium-Guest', ssidHex: '41', authTag: 'OPEN/NONE', allowOpen: false});
    const {close, destroyed} = await openCloseFixture(page, 'exit', path, config);
    const guest = box(page, 'Atrium-Guest');
    await expect(guest).not.toBeChecked();
    await guest.click();
    await expect(page.locator('.change-label')).toHaveText('未保存更改');
    await close();
    await expect(page.getByRole('alertdialog')).toContainText('放弃未保存的更改');
    expect(await destroyed()).toBeNull();
  });

  test('开放确认展示名称与 SSID，按原指纹提交，同名替换拒绝后再次确认', async ({page}) => {
    await start(page);
    const guest = row(page, 'Atrium-Guest');
    const connect = guest.locator('.profile-connect');
    await connect.click();
    const prompt = page.getByRole('alertdialog', {name: '连接到开放网络'});
    await expect(prompt).toContainText('「Atrium-Guest」（SSID：A）');
    expect(await stored(page, 'manual')).toBeNull();
    await page.evaluate(() => sessionStorage.setItem('replaced', 'yes'));
    await button(page, '立即连接').click();
    await expect(notice(page)).toContainText('网络身份已变更，请刷新后重新核对');
    expect(JSON.parse((await stored(page, 'manual'))!)).toEqual({
      ticket: {job: 'connect', adapterGuid: adapters[0].adapterGuid, generation: expect.any(Number), seq: 1},
      profileName: 'Atrium-Guest', ssidHex: '41', authTag: 'OPEN/NONE', allowOpen: true,
    });
    await expect(guest).not.toContainText('当前');
    await connect.click();
    await expect(prompt).toBeVisible();
    await page.evaluate(() => sessionStorage.removeItem('replaced'));
    await button(page, '立即连接').click();
    await expect(guest).toContainText('当前');
    await expect(guest).toBeFocused();
    await expect(guest).toHaveAttribute('data-active', 'false');
    await expect(guest).toHaveCSS('box-shadow', 'none');
  });

  for (const trayFirst of [false, true]) {
    test('部署中' + (trayFirst ? '先托盘退出再点关闭' : '先点关闭再托盘退出') + '，显式确认与取消均阻止自动销毁', async ({page}) => {
      const {close, exit, destroyed} = await start(page);
      for (const cancelEarly of [true, false]) {
        await button(page, '保存并重启守护服务').click();
        await expect.poll(() => stored(page, 'validating')).toBe('yes');
        await (trayFirst ? exit : close)();
        await (trayFirst ? close : exit)();
        const prompt = page.getByRole('alertdialog');
        await expect(prompt).toBeFocused();
        await expect(button(page, '退出界面')).toBeDisabled();
        if (cancelEarly) {
          await page.keyboard.press('Escape');
          await expect(prompt).toHaveCount(0);
        }
        await resume(page);
        await expect(notice(page)).toContainText('守护配置已保存');
        expect(await destroyed()).toBeNull();
        if (!cancelEarly) {
          await expect(prompt).toContainText('退出 SuWifi 界面？');
          await expect(prompt).not.toContainText('丢弃');
          await expect(button(page, '留在窗口')).toBeFocused();
          await page.keyboard.press(trayFirst ? 'Escape' : 'Enter');
        }
        await expect(prompt).toHaveCount(0);
        expect(await destroyed()).toBeNull();
      }
    });
  }

  test('部署中先按直接退出点关闭、再切为最小化到托盘隐藏，完成后不销毁且后续托盘退出可唤回确认框', async ({page}) => {
    for (const viaTheme of [false, true]) for (const dirty of [false, true]) {
      const {close, exit, destroyed} = await start(page);
      await page.evaluate(() => sessionStorage.clear());
      if (dirty) {
        await choose(page, '无线网卡', /AC1300/);
        await box(page, 'Fixture-B').click();
        await choose(page, '无线网卡', /AX210/);
      }
      await button(page, '保存并重启守护服务').click();
      await expect.poll(() => stored(page, 'validating')).toBe('yes');
      await close();
      if (viaTheme) {
        await button(page, '主题').click();
        await page.getByText('最小化到托盘', {exact: true}).click();
        await page.keyboard.press('Escape');
      } else {
        await page.evaluate(() => window.dispatchEvent(new CustomEvent('suwifi://close-action', {detail: 'tray'})));
      }
      await close();
      await expect.poll(() => stored(page, 'hidden')).toBe('yes');
      await resume(page);
      await expect(notice(page)).toContainText('守护配置已保存');
      expect(await destroyed()).toBeNull();
      await expect(page.getByRole('alertdialog')).toHaveCount(0);
      await exit();
      if (dirty) {
        await expect.poll(() => stored(page, 'restored')).toBe('yes');
        expect(await stored(page, 'hidden')).toBeNull();
        await expect(page.getByRole('alertdialog')).toContainText('放弃未保存的更改？');
        await expect(button(page, '继续编辑')).toBeFocused();
        await page.keyboard.press('Escape');
        expect(await destroyed()).toBeNull();
      } else {
        await expect.poll(destroyed).toBe('yes');
      }
    }
  });

  test('部署后配置已刷新但服务状态仍在核实时，退出确认保持等待', async ({page}) => {
    const {exit, destroyed} = await start(page);
    await button(page, '保存并重启守护服务').click();
    await expect.poll(() => stored(page, 'validating')).toBe('yes');
    await page.evaluate(() => {
      sessionStorage.setItem('hold', 'read_status');
      sessionStorage.removeItem('read_link');
      sessionStorage.removeItem('read_status');
      window.dispatchEvent(new Event('resumeFixture'));
    });
    await expect.poll(() => stored(page, 'read_link')).toBe('yes');
    expect(await stored(page, 'read_status')).toBe('yes');
    await expect(page.getByRole('combobox', {name: '无线网卡'})).toBeDisabled();
    await expect(button(page, '刷新')).toBeDisabled();
    await exit();
    await expect(page.getByRole('alertdialog')).toContainText('请稍候再退出');
    await expect(button(page, '退出界面')).toBeDisabled();
    await expect(button(page, '留在窗口')).toBeDisabled();
    expect(await destroyed()).toBeNull();
    await resume(page);
    await expect(button(page, '退出界面')).toBeEnabled();
    await button(page, '退出界面').click();
    await expect.poll(destroyed).toBe('yes');
  });

  test('干净窗口点击关闭失败时显示告警并允许重试', async ({page}) => {
    const {close, destroyed} = await start(page);
    await page.evaluate(() => sessionStorage.setItem('destroyError', 'yes'));
    await close();
    await expect(notice(page)).toContainText('模拟窗口关闭失败');
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    expect(await destroyed()).toBeNull();
    await page.evaluate(() => sessionStorage.removeItem('destroyError'));
    await close();
    await expect.poll(destroyed).toBe('yes');
  });

  for (const deferred of [false, true]) {
    test((deferred ? '部署后延迟退出' : '确认放弃草稿退出') + '失败后可以继续编辑和重试', async ({page}) => {
      const {close, exit, destroyed} = await start(page);
      const profile = box(page, 'Workshop-Lab');
      await page.evaluate(() => sessionStorage.setItem('destroyError', 'yes'));
      if (deferred) {
        await button(page, '保存并重启守护服务').click();
        await expect.poll(() => stored(page, 'validating')).toBe('yes');
        await close();
        await resume(page);
      } else {
        await profile.click();
        await exit();
        await button(page, '放弃并关闭').click();
      }
      await expect(notice(page)).toContainText('模拟窗口关闭失败');
      await expect(page.getByRole('alertdialog')).toHaveCount(0);
      expect(await destroyed()).toBeNull();
      await expect(profile).toBeChecked({checked: !deferred});
      await profile.click();
      await expect(profile).toBeChecked({checked: deferred});
      await page.evaluate(() => sessionStorage.removeItem('destroyError'));
      await exit();
      if (deferred) await button(page, '放弃并关闭').click();
      await expect.poll(destroyed).toBe('yes');
    });
  }

  test('等待部署后仍有其他网卡草稿时回焦继续编辑', async ({page}) => {
    const {exit, destroyed} = await start(page);
    await choose(page, '无线网卡', /AC1300/);
    await box(page, 'Fixture-B').click();
    await choose(page, '无线网卡', /AX210/);
    await button(page, '保存并重启守护服务').click();
    await expect.poll(() => stored(page, 'validating')).toBe('yes');
    await exit();
    await expect(button(page, '继续编辑')).toBeDisabled();
    await resume(page);
    await expect(page.getByRole('alertdialog')).toContainText('放弃未保存的更改？');
    await expect(button(page, '继续编辑')).toBeFocused();
    await page.keyboard.press('Enter');
    await choose(page, '无线网卡', /AC1300/);
    await expect(box(page, 'Fixture-B')).toBeChecked();
    expect(await destroyed()).toBeNull();
  });

  test('直接退出与托盘退出取消后只关闭顶层并回到输入框或日志按钮', async ({page}) => {
    const {close, exit, destroyed} = await start(page);
    for (const advanced of [true, false]) {
      if (!advanced) await box(page, 'Workshop-Lab').click();
      await button(page, advanced ? '高级参数' : '查看日志').click();
      const control = advanced ? page.locator('input[name=interval]') : button(page, '自动换行');
      if (advanced) await control.fill('23');
      else {
        await page.getByRole('tab', {name: '当前事件'}).click();
        await control.click();
      }
      for (const request of [close, exit]) for (const key of ['Enter', 'Escape']) {
        await control.focus();
        await request();
        await expect(button(page, '继续编辑')).toBeFocused();
        await page.keyboard.press(key);
        const scenario = [advanced ? '高级参数' : '日志', request === close ? '直接退出' : '托盘退出', key].join(' / ');
        await expect(page.getByRole('alertdialog'), scenario).toHaveCount(0);
        await expect(control, scenario).toBeFocused();
        if (advanced) await expect(control).toHaveValue('23');
        else await expect(control).toHaveAttribute('aria-pressed', 'false');
      }
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
    }
    expect(await destroyed()).toBeNull();
  });

  test('配置刷新在托盘中完成，唤回后补齐非当前网络的信号', async ({page}) => {
    const {close} = await start(page, 'tray');
    await hold(page, 'list_profiles');
    await button(page, '刷新').click();
    await expect.poll(() => stored(page, 'list_profiles')).toBe('yes');
    await close();
    await expect.poll(async () => JSON.parse((await stored(page, 'tray'))!).linkSummary).toContain('上次');
    await page.evaluate(() => {
      sessionStorage.removeItem('lastScan');
      sessionStorage.setItem('scan', JSON.stringify({state: 'fresh', quality: {'Studio-Lab': 68}}));
    });
    await resume(page);
    await expect(button(page, '刷新')).toBeEnabled();
    expect(await stored(page, 'lastScan')).toBeNull();
    const signal = row(page, 'Studio-Lab').locator('.signal');
    await expect(signal).toHaveText('—');
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(signal).toHaveText('68%');
  });

  test('隐藏收起干净的弹窗，仅保留未确认的高级参数，唤回时更新托盘快照', async ({page}) => {
    const {close, exit, destroyed} = await start(page, 'tray');
    const link = async () => JSON.parse((await stored(page, 'tray'))!).linkSummary;
    await button(page, '连接 Studio-Lab').click();
    await expect.poll(link).toBe('Studio-Lab');
    for (const name of ['查看日志', '高级参数', '连接 Atrium-Guest']) {
      await button(page, name).click();
      const dialog = page.locator('[role=dialog], [role=alertdialog]');
      await expect(dialog).toBeVisible();
      await close();
      await expect(dialog).toHaveCount(0);
      await expect.poll(link).toBe('上次 · Studio-Lab');
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await expect.poll(link).toBe('Studio-Lab');
    }
    await button(page, '高级参数').click();
    const input = page.locator('input[name=interval]');
    await input.fill('31');
    await close();
    await expect.poll(link).toBe('上次 · Studio-Lab');
    await expect(input).toHaveValue('31');
    await exit();
    await expect.poll(link).toBe('Studio-Lab');
    await expect(page.getByRole('alertdialog')).toContainText('高级参数更改');
    await button(page, '继续编辑').click();
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('31');
    expect(await destroyed()).toBeNull();
  });

  test('托盘隐藏失败的告警在主界面或未提交的高级参数中可见', async ({page}) => {
    const {close} = await start(page, 'tray');
    await page.evaluate(() => sessionStorage.setItem('trayError', 'yes'));
    await button(page, '查看日志').click();
    await close();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(notice(page)).toContainText('系统托盘暂不可用');
    await button(page, '高级参数').click();
    const field = page.locator('input[name=interval]');
    await field.fill('22');
    await close();
    await expect(page.getByRole('dialog')).toContainText('系统托盘暂不可用');
    await expect(field).toHaveValue('22');
    expect(await stored(page, 'hidden')).toBeNull();
    expect(JSON.parse((await stored(page, 'tray'))!).linkSummary).not.toContain('上次');
  });

  test('退出等待最后一份主题偏好写入', async ({page}) => {
    const {exit, destroyed} = await start(page);
    await hold(page, 'save_ui_preferences');
    await button(page, '主题').click();
    await page.getByTestId('sukit-theme-preset-silk').click();
    await expect.poll(() => stored(page, 'save_ui_preferences')).toBe('yes');
    await page.getByTestId('sukit-theme-preset-glass').click();
    await page.getByText('深色', {exact: true}).click();
    const latest = {preset: 'glass', mode: 'dark', closeAction: 'exit'};
    expect(JSON.parse((await stored(page, 'submittedPrefs'))!).preset).toBe('silk');
    await exit();
    expect(JSON.parse((await stored(page, 'submittedPrefs'))!).preset).toBe('silk');
    expect(await destroyed()).toBeNull();
    await resume(page);
    await expect.poll(destroyed).toBe('yes');
    expect(JSON.parse((await stored(page, 'prefs'))!)).toEqual(latest);
  });

  test('退出到 500 毫秒期限才补发最新偏好，旧写入最后完成也不回退', async ({page}) => {
    await pauseClock(page);
    const {exit, destroyed} = await start(page);
    const change = (detail: CloseAction) => page.evaluate(detail =>
      window.dispatchEvent(new CustomEvent('suwifi://close-action', {detail})), detail);
    await hold(page, 'save_ui_preferences');
    await change('tray');
    await expect.poll(() => stored(page, 'save_ui_preferences')).toBe('yes');
    await change('exit');
    await expect.poll(async () => JSON.parse((await stored(page, 'tray'))!).closeAction).toBe('exit');
    await page.evaluate(() => sessionStorage.removeItem('hold'));
    await exit();
    await page.clock.runFor(499);
    const first = JSON.parse((await stored(page, 'submittedPrefs'))!);
    expect(first).toMatchObject({closeAction: 'tray', revision: expect.any(Number)});
    expect(await destroyed()).toBeNull();
    await page.clock.runFor(1);
    await expect.poll(destroyed).toBe('yes');
    expect(JSON.parse((await stored(page, 'submittedPrefs'))!).revision).toBeGreaterThan(first.revision);
    expect(JSON.parse((await stored(page, 'prefs'))!).closeAction).toBe('exit');
    await resume(page);
    await expect.poll(() => stored(page, 'save_ui_preferences')).toBeNull();
    expect(JSON.parse((await stored(page, 'prefs'))!).closeAction).toBe('exit');
  });

  test('偏好补发也阻塞时再等待 200 毫秒，销毁前落盘最后接受的版本', async ({page}) => {
    await pauseClock(page);
    const {exit, destroyed} = await start(page);
    await hold(page, 'save_ui_preferences');
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('suwifi://close-action', {detail: 'tray'})));
    await expect.poll(() => stored(page, 'save_ui_preferences')).toBe('yes');
    const first = JSON.parse((await stored(page, 'submittedPrefs'))!);
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('suwifi://close-action', {detail: 'exit'})));
    await expect.poll(async () => JSON.parse((await stored(page, 'tray'))!).closeAction).toBe('exit');
    await exit();
    await page.clock.runFor(500);
    const last = JSON.parse((await stored(page, 'submittedPrefs'))!);
    expect(last.revision).toBeGreaterThan(first.revision);
    expect(last.closeAction).toBe('exit');
    await page.clock.runFor(199);
    expect(await destroyed()).toBeNull();
    expect(await stored(page, 'prefs')).toBeNull();
    await page.clock.runFor(1);
    await expect.poll(destroyed).toBe('yes');
    const prefs = {preset: 'paper', mode: 'system', closeAction: 'exit'};
    expect(JSON.parse((await stored(page, 'prefs'))!)).toEqual(prefs);
    await resume(page);
    await expect.poll(() => stored(page, 'save_ui_preferences')).toBeNull();
    expect(JSON.parse((await stored(page, 'prefs'))!)).toEqual(prefs);
  });

  test('等待写入时编辑高级参数触发确认，确认后在写入完成前仍可撤回退出', async ({page}) => {
    await page.emulateMedia({reducedMotion: 'reduce'});
    await pauseClock(page);
    const {exit, destroyed} = await start(page);
    await hold(page, 'save_ui_preferences');
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('suwifi://close-action', {detail: 'tray'})));
    await expect.poll(() => stored(page, 'save_ui_preferences')).toBe('yes');
    await button(page, '高级参数').click();
    const field = page.locator('input[name=interval]');
    await field.focus();
    await exit();
    await field.fill('31');
    await expect(page.getByRole('alertdialog')).toContainText('放弃未保存的更改');
    await button(page, '放弃并关闭').click();
    await page.keyboard.press('Escape');
    await resume(page);
    await page.clock.runFor(550);
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(field).toBeFocused();
    await expect(field).toHaveValue('31');
    expect(await destroyed()).toBeNull();
    await page.evaluate(() => sessionStorage.setItem('destroyError', 'yes'));
    await exit();
    await button(page, '放弃并关闭').click();
    await expect(page.getByRole('dialog')).toContainText('模拟窗口关闭失败');
    await expect(field).toHaveValue('31');
    await page.evaluate(() => sessionStorage.removeItem('destroyError'));
    await exit();
    await button(page, '放弃并关闭').click();
    await expect.poll(destroyed).toBe('yes');
  });

  test('高级参数从页脚正向遍历不跳过检测间隔，首次 Tab 与反向循环正常', async ({page}) => {
    await start(page);
    const dialog = page.getByRole('dialog');
    const interval = page.locator('input[name=interval]');
    const ok = button(page, '确定');
    const close = button(page, '关闭弹窗');
    await button(page, '高级参数').click();
    await expect(dialog).toBeFocused();
    expect(await interval.evaluate(el => (el as HTMLInputElement).tabIndex)).toBe(0);
    await button(page, '恢复默认').click();
    for (const target of [button(page, '取消'), ok, close, interval, page.locator('input[name=failures]')]) {
      await page.keyboard.press('Tab');
      await expect(target).toBeFocused();
    }
    await button(page, '取消').click();
    await button(page, '高级参数').click();
    await expect(dialog).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(interval).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(close).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(ok).toBeFocused();
  });

  test('连接时报射频关闭立即清空信号，保存其他网卡后仍须等待新扫描', async ({page}) => {
    await pauseClock(page);
    await start(page);
    const signal = row(page, 'Studio-Lab').locator('.signal');
    const connect = button(page, '连接 Studio-Lab');
    await page.evaluate(() => {
      sessionStorage.setItem('scan', JSON.stringify({state: 'fresh', quality: {'Studio-Lab': 81}}));
      sessionStorage.setItem('radioOff', 'yes');
    });
    await button(page, '刷新').click();
    await expect(signal).toHaveText('81%');
    await connect.click();
    await expect(notice(page)).toContainText('无线射频已关闭');
    await expect(connect).toBeDisabled();
    await expect(signal).toHaveText('—');
    await expect(signal).toHaveAttribute('title', '无线射频已关闭');
    await choose(page, '无线网卡', /AC1300/);
    await box(page, 'Fixture-B').click();
    await button(page, '保存并重启守护服务').click();
    await button(page, '切换守护网卡').click();
    await expect.poll(() => stored(page, 'validating')).toBe('yes');
    await resume(page);
    await expect(notice(page)).toContainText('守护配置已保存');
    await page.evaluate(() => {
      sessionStorage.removeItem('radioOff');
      sessionStorage.setItem('scan', JSON.stringify({state: 'cached', quality: {'Studio-Lab': 81}}));
    });
    await choose(page, '无线网卡', /AX210/);
    await expect.poll(() => stored(page, 'lastScan')).toBe('cached');
    await expect(connect).toBeEnabled();
    await expect(signal).toHaveText('—');
    await page.evaluate(() => sessionStorage.setItem('scan', JSON.stringify({state: 'fresh', quality: {'Studio-Lab': 43}})));
    await page.clock.runFor(10000);
    await expect(signal).toHaveText('43%');
  });

  test('射频恢复与断开后同名换 SSID 均拒绝旧缓存，配置重现后按新扫描恢复', async ({page}) => {
    await pauseClock(page);
    await start(page);
    const name = 'Office-5G-Lab';
    const signal = row(page, name).locator('.signal');
    const other = row(page, 'Studio-Lab').locator('.signal');
    const scan = (state: string, quality: number) => page.evaluate(value =>
      sessionStorage.setItem('scan', JSON.stringify(value)), {state, quality: {[name]: quality, 'Studio-Lab': 33}});
    const report = (value: object) => page.evaluate(value => {
      sessionStorage.setItem('link', JSON.stringify(value));
      document.dispatchEvent(new Event('visibilitychange'));
    }, value);
    await scan('fresh', 83);
    await button(page, '刷新').click();
    await expect(signal).toHaveText('83%');
    await report({radio: 'off'});
    await expect(signal).toHaveAttribute('title', '无线射频已关闭');
    await scan('cached', 83);
    await report({radio: 'on'});
    await expect.poll(() => stored(page, 'lastScan')).toBe('cached');
    await expect(signal).toHaveAttribute('title', '暂未扫描到信号');
    await expect(other).toHaveText('—');
    await scan('fresh', 46);
    await page.clock.runFor(9999);
    await expect(signal).toHaveText('—');
    await page.clock.runFor(1);
    await expect(signal).toHaveText('46%');
    await report({connected: true, profileName: name, ssid: name, quality: 71});
    await expect(signal).toHaveText('71%');
    await report({state: 'disconnected'});
    await expect(signal).toHaveText('46%');
    const renamed = {connected: true, profileName: name, ssid: 'New-SSID'};
    await report({...renamed, quality: 98});
    await expect(signal).toHaveText('—');
    await expect(row(page, name)).not.toContainText('当前');
    await expect(button(page, '连接 ' + name)).toBeVisible();
    await report({state: 'disconnected'});
    await page.evaluate(name => sessionStorage.setItem('missingProfile', name), name);
    await button(page, '刷新').click();
    await expect(signal).toHaveCount(0);
    await page.evaluate(() => sessionStorage.removeItem('missingProfile'));
    await scan('unconfirmedCache', 46);
    await button(page, '刷新').click();
    await expect.poll(() => stored(page, 'lastScan')).toBe('unconfirmedCache');
    await expect(signal).toHaveText('—');
    await expect(other).toHaveText('33%');
    await scan('fresh', 57);
    await page.clock.runFor(10000);
    await expect(signal).toHaveText('57%');
  });

  test('链路读取失败取代切换成功提示，仍关联旧配置的回包直接告警', async ({page}) => {
    await start(page);
    await button(page, '连接 Studio-Lab').click();
    await expect(notice(page)).toContainText('已切换至 Studio-Lab');
    await page.evaluate(() => {
      sessionStorage.setItem('linkError', 'yes');
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(notice(page)).toContainText('模拟链路读取失败');
    await page.evaluate(() => {
      sessionStorage.removeItem('linkError');
      sessionStorage.setItem('associating', 'previous');
    });
    await button(page, '连接 Workshop-Lab').click();
    await expect(notice(page)).toContainText('未能确认切换至 Workshop-Lab');
    await expect(row(page, 'Studio-Lab')).toContainText('当前');
  });

  test('定时轮询确认延迟关联时只接回仍在连接按钮上的焦点', async ({page}) => {
    await page.clock.install();
    await start(page);
    await page.evaluate(() => sessionStorage.setItem('associating', 'yes'));
    const advanced = button(page, '高级参数');
    for (const name of ['Workshop-Lab', 'Studio-Lab']) {
      const target = row(page, name);
      const connect = target.locator('.profile-connect');
      await connect.click();
      await expect(notice(page)).toContainText('正在完成无线关联');
      await expect(connect).toBeFocused();
      await expect(target).toHaveAttribute('data-active', 'false');
      const moved = name === 'Studio-Lab';
      if (moved) await advanced.focus();
      await page.clock.runFor(12050);
      await expect(target).toContainText('当前');
      await expect(notice(page)).not.toContainText('正在完成无线关联');
      await expect(connect).toHaveCount(0);
      await expect(moved ? advanced : target).toBeFocused();
      await expect(target).toHaveAttribute('data-active', 'false');
      await expect(page.locator('.sort-target')).toHaveText('点击行或拖动手柄调整顺序');
    }
  });

  test('托盘隐藏取消连接票据，迟到成功不写界面，恢复可见立即读取状态和链路', async ({page}) => {
    const {close} = await start(page, 'tray');
    const target = row(page, 'Workshop-Lab');
    await box(page, 'Workshop-Lab').click();
    await hold(page, 'connect_profile');
    await target.locator('.profile-connect').click();
    await expect.poll(() => stored(page, 'connect_profile')).toBe('yes');
    await close();
    await expect.poll(() => stored(page, 'hidden')).toBe('yes');
    await expect(target.locator('.profile-connect')).toBeEnabled();
    await resume(page);
    await expect.poll(() => stored(page, 'manual')).not.toBeNull();
    const request = JSON.parse((await stored(page, 'manual'))!);
    expect(JSON.parse((await stored(page, 'cancelled'))!)).toEqual(request.ticket);
    await expect(target).not.toContainText('当前');
    await expect(notice(page)).not.toContainText('已切换');
    await expect(box(page, 'Workshop-Lab')).toBeChecked();
    expect(await page.evaluate(() => {
      sessionStorage.removeItem('read_status');
      sessionStorage.removeItem('read_link');
      document.dispatchEvent(new Event('visibilitychange'));
      return [sessionStorage.getItem('read_status'), sessionStorage.getItem('read_link')];
    })).toEqual(['yes', 'yes']);
    await expect(target).toContainText('当前');
    await expect(box(page, 'Workshop-Lab')).toBeChecked();
  });

  test('强制颜色下自动换行有可辨认的勾选标识，切换不影响单行工具栏', async ({page}) => {
    await page.setViewportSize({width: 800, height: 600});
    await page.emulateMedia({forcedColors: 'active'});
    await start(page);
    await button(page, '查看日志').click();
    await page.getByRole('tab', {name: '当前事件'}).click();
    const toggle = button(page, '自动换行');
    const icon = toggle.locator('svg');
    const toolbar = page.locator('.diagnostic-tools:visible');
    const geometry = () => toolbar.evaluate(el => ({
      tops: [...el.querySelectorAll('button')].map(b => b.offsetTop),
      widths: [...el.querySelectorAll('button')].map(b => b.offsetWidth),
      overflow: el.scrollWidth - el.clientWidth,
    }));
    await toggle.focus();
    await expect(icon).toBeVisible();
    await expect(toggle).toHaveCSS('outline-width', '2px');
    const before = await geometry();
    expect(new Set(before.tops).size).toBe(1);
    expect(before.overflow).toBe(0);
    const on = await toggle.screenshot();
    await toggle.press('Space');
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await expect(icon).toBeHidden();
    await expect(page.locator('.diagnostic-text')).toHaveCSS('white-space', 'pre');
    expect(await geometry()).toEqual(before);
    expect((await toggle.screenshot()).equals(on)).toBe(false);
  });

  test('状态摘要分开显示状态原文和详情，陈旧上报与账户校验均标历史', async ({page}) => {
    await start(page);
    await page.evaluate(() => sessionStorage.setItem('status', JSON.stringify({
      stateText: '无线射频已关闭，等待开启', target: 'unreachable',
    })));
    await button(page, '查看日志').click();
    const value = (key: string) => page.locator('.diagnostic-summary dt').filter({hasText: key}).locator('+ dd');
    await expect(value('当前状态')).toHaveText('无线射频已关闭，等待开启');
    await expect(value('上报详情')).toHaveText('每 15 秒检查一次');
    await expect(value('本次启动账户')).toHaveText('校验通过');
    await page.evaluate(() => sessionStorage.setItem('stale', 'yes'));
    await button(page, '刷新诊断').click();
    await expect(value('当前状态')).toHaveText('无线射频已关闭，等待开启（历史）');
    await expect(value('本次启动账户')).toHaveText('校验通过（历史）');
    await expect(page.locator('.service-facts')).toContainText('校验通过（历史）');
    await page.evaluate(() => sessionStorage.setItem('status', JSON.stringify({
      running: false, stale: false, reportedAt: '2026-01-01 09:30:00', stateText: '联网正常',
    })));
    await button(page, '刷新诊断').click();
    await expect(value('上次上报状态')).toHaveText('联网正常（历史）');
    await expect(value('当前状态')).toHaveCount(0);
    await expect(page.locator('.diagnostic-meta')).toHaveText('最近上报 · 2026-01-01 09:30:00');
  });

  test('仅限手动的两类配置提示后台限制，无权限配置不提供连接', async ({page}) => {
    await start(page);
    for (const [name, reason] of [['Design-Lab', '仅当前用户'], ['Campus-User', '企业 / 需用户登录']]) {
      const target = row(page, name);
      await target.locator('strong').click();
      await expect(notice(page)).toContainText(reason);
      await expect(notice(page)).toContainText('无法用于后台开机守护');
      await expect(notice(page)).toContainText('手动切换');
      await expect(target.getByRole('checkbox')).toHaveCount(0);
      await target.locator('.profile-connect').click();
      await expect(target.locator('.profile-name')).toContainText('当前');
      await expect(page.locator('.change-label')).toHaveText('无未保存更改');
    }
    const restricted = row(page, 'Restricted-Lab');
    await restricted.click();
    await expect(notice(page)).toContainText('无连接权限');
    await expect(restricted.locator('.profile-connect')).toHaveCount(0);
  });

  test('键盘手动刷新结束恢复刷新按钮，主动移焦后不抢焦点', async ({page}) => {
    await start(page);
    const refresh = button(page, '刷新');
    const logs = button(page, '查看日志');
    for (const moved of [false, true]) {
      await hold(page, 'list_profiles');
      await refresh.press('Enter');
      await expect.poll(() => stored(page, 'list_profiles')).toBe('yes');
      await expect(refresh).toBeDisabled();
      if (moved) await logs.focus();
      await resume(page);
      await expect(refresh).toBeEnabled();
      await expect(moved ? logs : refresh).toBeFocused();
    }
  });

  test('一体化自绘标题栏支持拖拽、最小化、最大化还原与关闭保护，全弹窗共用同一渐暗遮罩且零跨进程遮罩 IPC', async ({page}) => {
    await page.emulateMedia({reducedMotion: 'no-preference'});
    const {destroyed} = await start(page);
    const titlebar = page.locator('.suwifi-titlebar');
    await expect(titlebar).toBeVisible();
    await expect(titlebar.locator('.suwifi-window-title')).toHaveText('SuWifi');

    const frame = () => page.evaluate(() => JSON.parse(sessionStorage.getItem('frame')!));
    const paper = {theme: null, background: 0xece6db, foreground: 0x1c1917};
    await expect.poll(frame).toEqual(paper);

    // Seamless unified top chrome & Fitts's-law top-right close target.
    const chromeMetrics = await page.evaluate(() => {
      const tb = document.querySelector<HTMLElement>('.suwifi-titlebar')!;
      const hd = document.querySelector<HTMLElement>('.app-header')!;
      const closeBtn = tb.querySelector<HTMLElement>('button[aria-label="关闭窗口"]')!;
      const tbRect = tb.getBoundingClientRect();
      const hdRect = hd.getBoundingClientRect();
      const closeRect = closeBtn.getBoundingClientRect();
      const tbStyle = getComputedStyle(tb);
      const hdStyle = getComputedStyle(hd);
      return {
        top: tbRect.top,
        left: tbRect.left,
        rightGap: Math.abs(innerWidth - tbRect.right),
        closeRightGap: Math.abs(innerWidth - closeRect.right),
        closeTopGap: Math.abs(closeRect.top),
        height: tbRect.height,
        seamGap: Math.abs(hdRect.top - tbRect.bottom),
        tbBorderBottom: tbStyle.borderBottomWidth,
        sameBg: tbStyle.backgroundColor === hdStyle.backgroundColor,
      };
    });
    expect(chromeMetrics).toEqual({
      top: 0,
      left: 0,
      rightGap: 0,
      closeRightGap: 0,
      closeTopGap: 0,
      height: 32,
      seamGap: 0,
      tbBorderBottom: '0px',
      sameBg: true,
    });

    // Managed drag, minimize, maximize/restore, double-click toggle, and external Aero Snap resize sync.
    await button(page, '最小化').click();
    expect(await stored(page, 'minimized')).toBe('yes');
    expect(await stored(page, 'dragged')).toBeNull();

    const tbBox = (await titlebar.boundingBox())!;
    await page.mouse.move(tbBox.x + tbBox.width / 2, tbBox.y + tbBox.height / 2);
    await page.mouse.down();
    await page.mouse.up();
    expect(await stored(page, 'dragged')).toBe('yes');

    await button(page, '最大化').click();
    expect(await stored(page, 'maximized')).toBe('yes');
    await expect(button(page, '还原窗口')).toBeVisible();

    await titlebar.dblclick({position: {x: tbBox.width / 2, y: tbBox.height / 2}});
    expect(await stored(page, 'maximized')).toBe('no');
    await expect(button(page, '最大化')).toBeVisible();

    await page.evaluate(() => {
      sessionStorage.setItem('externalMaximized', 'yes');
      window.dispatchEvent(new CustomEvent('tauri://resize', {detail: {width: 1920, height: 1080}}));
    });
    await expect(button(page, '还原窗口')).toBeVisible();
    await button(page, '还原窗口').click();
    await expect(button(page, '最大化')).toBeVisible();

    // Every modal & stacked confirmation covers the entire window (including .suwifi-titlebar at y=0..32)
    // under ONE shared .sk-dialog-overlay with sk-fade-in animation and ZERO sync_window_frame IPC churn.
    await box(page, 'Workshop-Lab').click();
    await page.evaluate(() => sessionStorage.setItem('frameAttempts', '[]'));

    const assertFullWindowScrim = async (expectedOverlays: number) => {
      const scrimCheck = await page.evaluate(() => {
        const overlays = Array.from(document.querySelectorAll<HTMLElement>('.sk-dialog-overlay:not([data-state="closed"])'));
        const topOverlay = overlays.at(-1)!;
        const rect = topOverlay.getBoundingClientRect();
        const st = getComputedStyle(topOverlay);
        const hitsTitlebarScrim = [16, Math.round(innerWidth / 2), innerWidth - 16].every(x => {
          const hit = document.elementFromPoint(x, 16);
          return Boolean(hit && (hit.classList.contains('sk-dialog-overlay') || hit.closest('.sk-dialog-content')));
        });
        const tbBg = getComputedStyle(document.querySelector('.suwifi-titlebar')!).backgroundColor;
        const hdBg = getComputedStyle(document.querySelector('.app-header')!).backgroundColor;
        return {
          count: overlays.length,
          coversFullViewport: rect.top === 0 && rect.left === 0 && rect.width === innerWidth && rect.height === innerHeight,
          animationName: st.animationName,
          hitsTitlebarScrim,
          identicalUnderlyingChrome: tbBg === hdBg,
        };
      });
      expect(scrimCheck).toEqual({
        count: expectedOverlays,
        coversFullViewport: true,
        animationName: 'sk-fade-in',
        hitsTitlebarScrim: true,
        identicalUnderlyingChrome: true,
      });
    };

    await button(page, '高级参数').click();
    await expect(page.getByRole('dialog', {name: '高级参数'})).toBeVisible();
    await assertFullWindowScrim(1);

    // F-01: clicking the dimmed titlebar / minimize / close coordinates while AdvancedDialog is dirty
    // must NOT discard unsaved AdvancedDialog edits or trigger underlying window actions.
    await page.evaluate(() => {
      sessionStorage.removeItem('minimized');
      sessionStorage.removeItem('dragged');
    });
    const intervalInput = page.locator('input[name=interval]');
    await intervalInput.fill('29');
    const vw = await page.evaluate(() => innerWidth);
    for (const x of [Math.round(vw / 2), vw - 110, vw - 22]) {
      await page.mouse.click(x, 16);
      await expect(page.getByRole('dialog', {name: '高级参数'})).toBeVisible();
      await expect(intervalInput).toHaveValue('29');
    }
    expect(await stored(page, 'minimized')).toBeNull();
    expect(await stored(page, 'dragged')).toBeNull();
    expect(await destroyed()).toBeNull();

    await page.evaluate(() => window.dispatchEvent(new Event('tauri://close-requested')));
    await expect(page.getByRole('alertdialog')).toContainText('放弃未保存的更改？');
    await assertFullWindowScrim(2);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await button(page, '取消').click();
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // When AdvancedDialog is clean (not dirty), outside pointer click on backdrop still dismisses cleanly.
    await button(page, '高级参数').click();
    await expect(page.getByRole('dialog', {name: '高级参数'})).toBeVisible();
    await page.mouse.click(24, 16);
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await button(page, '查看日志').click();
    await expect(page.getByRole('dialog', {name: '运行状态与日志'})).toBeVisible();
    await assertFullWindowScrim(1);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await row(page, 'Atrium-Guest').locator('.profile-connect').click();
    await expect(page.getByRole('alertdialog', {name: '连接到开放网络'})).toBeVisible();
    await assertFullWindowScrim(1);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('alertdialog')).toHaveCount(0);

    // Remove confirmation and deployment failure modals also share the single full-window scrim with zero frame IPC.
    await button(page, '停用并卸载服务').click();
    await expect(page.getByRole('alertdialog')).toContainText('停用并卸载');
    await assertFullWindowScrim(1);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('alertdialog')).toHaveCount(0);

    await page.evaluate(() => sessionStorage.setItem('validateOutcome', 'fail'));
    await button(page, '保存并重启守护服务').click();
    await expect.poll(() => stored(page, 'validating')).toBe('yes');
    await resume(page);
    await expect(page.getByRole('dialog', {name: '未能完成设置'})).toBeVisible();
    await assertFullWindowScrim(1);
    // Round-9 F-03: delayed suwifi://native-deploying(false) arriving after failure dialog is shown must NOT dismiss it!
    await page.evaluate(async () => {
      window.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
      await new Promise(resolve => setTimeout(resolve, 35));
    });
    await expect(page.getByRole('dialog', {name: '未能完成设置'})).toBeVisible();
    await page.evaluate(() => sessionStorage.removeItem('validateOutcome'));
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // Titlebar close button (×) directly triggers draft protection (exit mode) and tray hide (tray mode).
    const closeBtn = button(page, '关闭窗口');
    await closeBtn.click();
    await expect(page.getByRole('alertdialog')).toContainText('放弃未保存的更改？');
    await assertFullWindowScrim(1);
    expect(await destroyed()).toBeNull();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(closeBtn).toBeFocused();

    // Zero sync_window_frame IPC calls across all modal open/close cycles!
    expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('frameAttempts')!))).toEqual([]);

    await page.evaluate(() => window.dispatchEvent(new CustomEvent('suwifi://close-action', {detail: 'tray'})));
    await closeBtn.click();
    await expect.poll(() => stored(page, 'hidden')).toBe('yes');
    expect(await destroyed()).toBeNull();

    // Base window theme sync: glass rim highlight placement, mid-flight coalescing, bounded 1-retry, and focus recovery.
    await button(page, '主题').click();
    await page.getByTestId('sukit-theme-preset-glass').click();
    await page.getByText('浅色', {exact: true}).click();
    await page.keyboard.press('Escape');
    const glass = {theme: 'light', background: 0xf1f6fd, foreground: 0x0f172a};
    await expect.poll(frame).toEqual(glass);
    const glassShadows = await page.evaluate(() => ({
      titlebar: getComputedStyle(document.querySelector('.suwifi-titlebar')!).boxShadow,
      header: getComputedStyle(document.querySelector('.app-header')!).boxShadow,
    }));
    expect(glassShadows.titlebar).not.toBe('none');
    expect(glassShadows.header).toBe('none');

    // Mid-flight theme coalescing while sync_window_frame is held.
    await page.evaluate(() => sessionStorage.setItem('frameHistory', '[]'));
    await hold(page, 'sync_window_frame');
    await button(page, '主题').click();
    await page.getByTestId('sukit-theme-preset-silk').click();
    await expect.poll(() => stored(page, 'sync_window_frame')).toBe('yes');
    await page.getByTestId('sukit-theme-preset-botanical').click();
    await page.getByTestId('sukit-theme-preset-paper').click();
    await page.getByText('深色', {exact: true}).click();
    await page.keyboard.press('Escape');
    await resume(page);
    const paperDark = {theme: 'dark', background: 0x121110, foreground: 0xf3efe8};
    await expect.poll(frame).toEqual(paperDark);
    expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('frameHistory')!).map((f: {background: number}) => f.background)))
      .toEqual([0xeaeef6, 0x121110]);

    // Bounded 1-retry cap on persistent IPC failure, followed by clean recovery on window focus.
    await page.evaluate(() => {
      sessionStorage.setItem('frameAttempts', '[]');
      sessionStorage.setItem('failFrameCount', '5');
    });
    await button(page, '主题').click();
    await page.getByText('浅色', {exact: true}).click();
    await page.keyboard.press('Escape');
    await page.waitForTimeout(220);
    expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('frameAttempts')!).map((f: {background: number}) => f.background)))
      .toEqual([0xece6db, 0xece6db]);
    expect(await frame()).toEqual(paperDark);

    await page.evaluate(() => {
      sessionStorage.removeItem('failFrameCount');
      window.dispatchEvent(new Event('focus'));
    });
    await expect.poll(frame).toEqual({theme: 'light', background: 0xece6db, foreground: 0x1c1917});
  });

  test('启动异常与渲染错误边界均保留无边框自绘标题栏窗口控件与重载能力', async ({page}) => {
    await page.addInitScript(() => {
      if (sessionStorage.getItem('failRender') === 'yes') {
        console.error = () => {};
      }
      if (!sessionStorage.getItem('bootAttempted')) {
        sessionStorage.setItem('bootAttempted', 'yes');
        sessionStorage.setItem('failBootOnce', 'yes');
      }
      let tauriFlag = true;
      Object.defineProperty(window, 'isTauri', {
        configurable: true,
        get() {
          if (sessionStorage.getItem('failBootOnce') === 'yes') {
            sessionStorage.removeItem('failBootOnce');
            throw new Error('模拟运行时启动失败');
          }
          return tauriFlag;
        },
        set(value: boolean) {
          tauriFlag = value;
        },
      });
    });
    await openCloseFixture(page, 'exit', path).catch(() => {});
    await expect(page.getByRole('alert')).toContainText('SuWifi 启动失败');
    await expect(page.getByRole('alert')).toContainText('模拟运行时启动失败');
    await expect(page.locator('.suwifi-titlebar')).toBeVisible();
    await button(page, '最小化').click();
    expect(await stored(page, 'minimized')).toBe('yes');
    await button(page, '最大化').click();
    await expect(button(page, '还原窗口')).toBeVisible();
    await button(page, '关闭窗口').click();
    expect(await stored(page, 'destroyed')).toBe('yes');

    await page.evaluate(() => sessionStorage.removeItem('destroyed'));
    await button(page, '重新加载窗口').click();
    await expect(button(page, '保存并重启守护服务')).toBeEnabled();

    // F-05A: trigger React StartupBoundary while deployment is actively validating;
    // error page disables reload and defers close/tray-exit until deployment completes.
    await button(page, '保存并重启守护服务').click();
    await expect.poll(() => stored(page, 'validating')).toBe('yes');
    await page.evaluate(() => {
      console.error = () => {};
      sessionStorage.setItem('failRender', 'yes');
      window.dispatchEvent(new CustomEvent('suwifi://close-action', {detail: 'tray'}));
    });
    await expect(page.getByRole('alert')).toContainText('SuWifi 界面加载失败');
    await expect(page.locator('.suwifi-titlebar')).toBeVisible();
    await expect(button(page, '重新加载窗口')).toBeDisabled();
    await button(page, '关闭窗口').click();
    await expect(page.getByRole('alert')).toContainText('完成后将自动关闭窗口');
    expect(await stored(page, 'destroyed')).toBeNull();
    await resume(page);
    await expect.poll(() => stored(page, 'destroyed')).toBe('yes');

    // R3-01 & R3-03: after a cross-reload render crash while native Rust deployment is still in flight,
    // close_window returns {kind: 'busy'}, engaging deferred auto-close until suwifi://native-deploying(false) arrives.
    await page.evaluate(() => {
      sessionStorage.removeItem('destroyed');
      sessionStorage.setItem('nativeDeployBusy', 'yes');
      sessionStorage.setItem('failRender', 'yes');
    });
    await page.reload();
    await expect(page.getByRole('alert')).toContainText('SuWifi 界面加载失败');
    await button(page, '关闭窗口').click();
    await expect(page.getByRole('alert')).toContainText('完成后将自动关闭窗口');
    await expect(button(page, '重新加载窗口')).toBeDisabled();
    expect(await stored(page, 'destroyed')).toBeNull();
    await page.evaluate(() => {
      sessionStorage.removeItem('nativeDeployBusy');
      (window as unknown as {__SUWIFI_NATIVE_DEPLOYING__?: boolean}).__SUWIFI_NATIVE_DEPLOYING__ = false;
      window.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
    });
    await expect.poll(() => stored(page, 'destroyed')).toBe('yes');

    // R4-02 & R4-07: StartupErrorView displays non-busy close errors, and a late busy reply arriving AFTER
    // suwifi://native-deploying(false) does NOT re-lock the recovery page, automatically retrying close_window.
    await page.evaluate(() => {
      sessionStorage.removeItem('destroyed');
      sessionStorage.setItem('failRender', 'yes');
      sessionStorage.setItem('destroyError', 'yes');
    });
    await page.reload();
    await expect(page.getByRole('alert')).toContainText('SuWifi 界面加载失败');
    await button(page, '关闭窗口').click();
    await expect(page.getByRole('alert')).toContainText('模拟窗口关闭失败');
    await expect(button(page, '重新加载窗口')).toBeEnabled();
    await page.evaluate(() => {
      sessionStorage.removeItem('destroyError');
      sessionStorage.setItem('holdCloseBusyOnce', 'yes');
    });
    await button(page, '关闭窗口').click();
    await page.evaluate(() => {
      window.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: true}));
      window.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
      window.dispatchEvent(new Event('releaseCloseBusy'));
    });
    await expect.poll(() => stored(page, 'destroyed')).toBe('yes');

    // F-03, F-04 & Round-9 F-01 (StartupErrorView): reload with missed page-load flag, rejected #1 read, and malformed #2 read
    // still retries automatically to lock reload, and recovers after a hung read when suwifi://native-deploying(false) is lost!
    await page.evaluate(() => {
      sessionStorage.removeItem('destroyed');
      sessionStorage.setItem('failRender', 'yes');
      sessionStorage.setItem('nativeDeployBusy', 'yes');
      sessionStorage.setItem('failLifecycleCount', '1');
      sessionStorage.setItem('malformedLifecycleOnce', 'yes');
      sessionStorage.setItem('fastLifecycleTimeout', 'yes');
    });
    await page.reload();
    await expect(page.getByRole('alert')).toContainText('SuWifi 界面加载失败');
    await expect(button(page, '重新加载窗口')).toBeDisabled();
    await button(page, '关闭窗口').click();
    await expect(page.getByRole('alert')).toContainText('完成后将自动关闭窗口');
    await page.evaluate(() => {
      sessionStorage.setItem('hangNextLifecycleOnce', 'yes');
      sessionStorage.removeItem('nativeDeployBusy');
    });
    await expect.poll(() => stored(page, 'destroyed')).toBe('yes');
    await page.evaluate(() => sessionStorage.removeItem('fastLifecycleTimeout'));

    await page.evaluate(() => {
      sessionStorage.removeItem('destroyed');
      sessionStorage.setItem('failRender', 'yes');
      sessionStorage.setItem('holdExpiredBusyCount', '5');
      sessionStorage.setItem('closeAttempts', '0');
    });
    await page.reload();
    await expect(page.getByRole('alert')).toContainText('SuWifi 界面加载失败');
    await button(page, '关闭窗口').click();
    for (let i = 0; i < 3; i++) {
      await page.evaluate(() => {
        window.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: true}));
        window.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
        window.dispatchEvent(new Event('releaseExpiredBusy'));
      });
      await page.waitForTimeout(15);
    }
    await expect(page.getByRole('alert')).toContainText('持续过期忙碌异常');
    expect(await stored(page, 'closeAttempts')).toBe('3');
    await page.evaluate(() => sessionStorage.removeItem('holdExpiredBusyCount'));
  });

  test('动态启动模块或共享宿主模块链接失败时静态兜底外壳仍提供无边框标题栏、部署保护与重载恢复', async ({page}) => {
    let blockSecondaryChunks = true;
    await page.route('**/*', route => {
      const url = route.request().url();
      const isSecondary = /\/src\/(boot\.tsx|runtime\/host\.ts)\b/.test(url)
        || /\/assets\/(boot|host)-[\w-]+\.js$/.test(url);
      if (blockSecondaryChunks && isSecondary) {
        return route.fulfill({
          status: 200,
          contentType: 'application/javascript',
          body: 'throw new Error("模拟启动模块损坏");',
        });
      }
      return route.fallback();
    });
    await openCloseFixture(page, 'exit', path).catch(() => {});
    await expect(page.getByRole('alert')).toContainText('SuWifi 启动失败');
    await expect(page.getByRole('alert')).toContainText('模拟启动模块损坏');
    await expect(page.locator('.suwifi-titlebar')).toBeVisible();
    await button(page, '最小化').click();
    expect(await stored(page, 'minimized')).toBe('yes');
    await button(page, '最大化').click();
    await expect(button(page, '还原窗口')).toBeVisible();

    // R4-07: when deployment starts and ends without a close request, original startup error detail is restored;
    // non-busy close failure is also surfaced clearly.
    await page.evaluate(() => {
      sessionStorage.setItem('nativeDeployBusy', 'yes');
      window.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: true}));
    });
    await expect(page.getByRole('alert')).toContainText('正在完成当前部署操作，请稍候…');
    await expect(button(page, '重新加载窗口')).toBeDisabled();
    await page.evaluate(() => {
      sessionStorage.removeItem('nativeDeployBusy');
      window.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
    });
    await expect(page.getByRole('alert')).toContainText('模拟启动模块损坏');
    await expect(button(page, '重新加载窗口')).toBeEnabled();

    await page.evaluate(() => sessionStorage.setItem('destroyError', 'yes'));
    await button(page, '关闭窗口').click();
    await expect(page.getByRole('alert')).toContainText('模拟窗口关闭失败');

    // R-08: while listen('tauri://close-requested') is still pending, cross-macrotask delivery of
    // __SUWIFI_FALLBACK_CLOSE__(101) followed by payload=null tauri://close-requested invokes close_window ONCE.
    await page.evaluate(() => {
      sessionStorage.setItem('hangCloseListen', 'yes');
      sessionStorage.setItem('destroyError', 'yes');
      sessionStorage.setItem('closeAttempts', '0');
    });
    await page.reload();
    await expect(page.getByRole('alert')).toContainText('SuWifi 启动失败');
    await page.evaluate(async () => {
      sessionStorage.setItem('closeAttempts', '0');
      (window as unknown as {__SUWIFI_FALLBACK_CLOSE__?: (opId?: number) => void}).__SUWIFI_FALLBACK_CLOSE__?.(101);
      await new Promise(resolve => setTimeout(resolve, 20));
      window.dispatchEvent(new CustomEvent('tauri://close-requested', {detail: null}));
      await new Promise(resolve => setTimeout(resolve, 10));
    });
    expect(await stored(page, 'closeAttempts')).toBe('1');
    await page.evaluate(async () => {
      window.dispatchEvent(new CustomEvent('tauri://close-requested', {detail: null}));
      await new Promise(resolve => setTimeout(resolve, 10));
    });
    expect(await stored(page, 'closeAttempts')).toBe('2');
    await page.evaluate(() => {
      sessionStorage.removeItem('hangCloseListen');
      sessionStorage.removeItem('destroyError');
    });

    // R3-01, R3-02, F-03, F-04, Round-9 F-01 & Round-10 F-07: static fallback shell ignores non-boolean malformed
    // suwifi://native-deploying detail, retries past initial rejection + malformed snapshot to discover active
    // deployment on reload, and recovers after a hung read when suwifi://native-deploying(false) is lost!
    await page.evaluate(() => {
      sessionStorage.setItem('nativeDeployBusy', 'yes');
      sessionStorage.setItem('failLifecycleCount', '1');
      sessionStorage.setItem('malformedLifecycleOnce', 'yes');
      sessionStorage.setItem('fastLifecycleTimeout', 'yes');
    });
    await page.reload();
    await page.evaluate(() => {
      window.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: 'malformed'}));
    });
    await expect(page.getByRole('alert')).toContainText('SuWifi 启动失败');
    await expect(button(page, '重新加载窗口')).toBeDisabled();
    await button(page, '关闭窗口').click();
    await expect(page.getByRole('alert')).toContainText('完成后将自动关闭窗口');
    expect(await stored(page, 'destroyed')).toBeNull();
    await page.evaluate(() => {
      sessionStorage.setItem('hangNextLifecycleOnce', 'yes');
      sessionStorage.removeItem('nativeDeployBusy');
    });
    await expect.poll(() => stored(page, 'destroyed')).toBe('yes');
    await page.evaluate(() => sessionStorage.removeItem('fastLifecycleTimeout'));

    // F-05 (static shell): repeated idle transitions during pending expired-busy replies cap at 3 attempts and surface error.
    await page.evaluate(() => {
      sessionStorage.removeItem('destroyed');
      sessionStorage.setItem('holdExpiredBusyCount', '5');
      sessionStorage.setItem('closeAttempts', '0');
    });
    await button(page, '关闭窗口').click();
    for (let i = 0; i < 3; i++) {
      await page.evaluate(() => {
        window.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: true}));
        window.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
        window.dispatchEvent(new Event('releaseExpiredBusy'));
      });
      await page.waitForTimeout(15);
    }
    await expect(page.getByRole('alert')).toContainText('持续过期忙碌异常');
    expect(await stored(page, 'closeAttempts')).toBe('3');
    await page.evaluate(() => sessionStorage.removeItem('holdExpiredBusyCount'));

    // R4-02: late busy reply arriving AFTER suwifi://native-deploying(false) on static shell retries close instead of locking.
    await page.evaluate(() => {
      sessionStorage.removeItem('destroyed');
      sessionStorage.setItem('holdCloseBusyOnce', 'yes');
    });
    await button(page, '关闭窗口').click();
    await page.evaluate(() => {
      window.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: true}));
      window.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
      window.dispatchEvent(new Event('releaseCloseBusy'));
    });
    await expect.poll(() => stored(page, 'destroyed')).toBe('yes');

    // Round-11 F-03 (static shell): an in-flight read_lifecycle_state query started BEFORE a busy close rejection
    // must NOT unlock the newer busy state when its stale {deploying: false} response arrives later.
    await page.evaluate(() => {
      sessionStorage.removeItem('destroyed');
      sessionStorage.setItem('holdIdleLifecycleOnce', 'yes');
    });
    await page.reload();
    await expect(page.getByRole('alert')).toContainText('SuWifi 启动失败');
    await page.evaluate(() => sessionStorage.setItem('nativeDeployBusy', 'yes'));
    await button(page, '关闭窗口').click();
    await expect(page.getByRole('alert')).toContainText('完成后将自动关闭窗口');
    await expect(button(page, '重新加载窗口')).toBeDisabled();
    await page.evaluate(() => window.dispatchEvent(new Event('releaseIdleLifecycleOnce')));
    await page.waitForTimeout(40);
    await expect(button(page, '重新加载窗口')).toBeDisabled();
    expect(await stored(page, 'destroyed')).toBeNull();
    await page.evaluate(() => sessionStorage.removeItem('nativeDeployBusy'));
    await expect.poll(() => stored(page, 'destroyed')).toBe('yes');

    blockSecondaryChunks = false;
    await page.evaluate(() => sessionStorage.removeItem('destroyed'));
    await button(page, '重新加载窗口').click();
    await expect(button(page, '保存并重启守护服务')).toBeEnabled();

    // F-11, F-02 & F-08 (healthy app DOM): unlistening resize never leaks into close IDs; AdvancedDialog locks during
    // pending close_window, and unlocksunchanged valid draft submission after transient native deployment completes.
    await page.evaluate(async () => {
      const internals = (window as unknown as {
        __TAURI_INTERNALS__: {
          transformCallback: (fn: (e: unknown) => void) => number;
          unregisterCallback: (id: number) => void;
          invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
        };
      }).__TAURI_INTERNALS__;
      let spurious = 0;
      const cb1 = internals.transformCallback(() => { spurious += 10; });
      const ev1 = await internals.invoke('plugin:event|listen', {
        event: 'tauri://resize',
        target: {kind: 'Window', label: 'main'},
        handler: cb1,
      });
      await internals.invoke('plugin:event|unlisten', {event: 'tauri://resize', eventId: ev1});
      internals.unregisterCallback(cb1);
      const cb2 = internals.transformCallback(() => { spurious += 1; });
      const ev2 = await internals.invoke('plugin:event|listen', {
        event: 'suwifi://custom-probe',
        target: {kind: 'Window', label: 'main'},
        handler: cb2,
      });
      window.dispatchEvent(new CustomEvent('tauri://resize', {detail: {}}));
      await internals.invoke('plugin:event|unlisten', {event: 'suwifi://custom-probe', eventId: ev2});
      internals.unregisterCallback(cb2);
      sessionStorage.setItem('spuriousEvents', String(spurious));
    });
    expect(await stored(page, 'spuriousEvents')).toBe('0');

    await button(page, '高级参数').click();
    await hold(page, 'close_window');
    await page.evaluate(() => sessionStorage.setItem('destroyError', 'yes'));
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('tauri://close-requested', {detail: null})));
    const intervalInput = page.getByRole('textbox', {name: '检测间隔（秒）'});
    await expect(intervalInput).toBeDisabled();
    await expect(button(page, '确定')).toBeDisabled();
    await resume(page);
    await expect(intervalInput).toBeEnabled();
    await page.evaluate(() => sessionStorage.removeItem('destroyError'));

    await intervalInput.fill('19');
    // Also verify an already-open portaled Select listbox inside AdvancedDialog auto-closes when deployment locking begins:
    await page.getByRole('combobox', {name: '探测模式'}).click();
    await expect(page.getByRole('listbox')).toBeVisible();
    await page.evaluate(() => {
      sessionStorage.setItem('nativeDeployBusy', 'yes');
      window.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: true}));
    });
    await expect(page.getByRole('listbox')).toHaveCount(0);
    await expect(button(page, '确定')).toBeDisabled();
    await page.evaluate(() => {
      sessionStorage.removeItem('nativeDeployBusy');
      window.dispatchEvent(new CustomEvent('suwifi://native-deploying', {detail: false}));
    });
    await expect(button(page, '确定')).toBeEnabled();
    await button(page, '确定').click();
    await expect(page.locator('.advanced-dialog')).toHaveCount(0);
    await expect(page.locator('.policy-summary')).toContainText('19 秒');
  });
}
