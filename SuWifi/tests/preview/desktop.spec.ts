import {fileURLToPath} from 'node:url';
import {test, expect} from '../e2e/support';
import {windowRegressions} from '../e2e/window';
import {adapters, fixtureProfiles} from '../../src/runtime/fixtures/scenarios';

test.beforeEach(async ({page, baseURL}) => {
  await page.route(baseURL + '/desktop/**', route => {
    const name = new URL(route.request().url()).pathname.slice('/desktop/'.length);
    if (!/^(index\.html|assets\/[\w-]+\.(js|css))$/.test(name)) return route.abort();
    return route.fulfill({path: fileURLToPath(new URL('../../dist/desktop/' + name, import.meta.url))});
  });
});

windowRegressions('/desktop/index.html');

test('桌面构建缺少宿主时只显示启动错误', async ({page}) => {
  await page.goto('/desktop/index.html?fixture=installed');
  await expect(page.getByRole('alert')).toContainText('未检测到 Tauri 宿主');
  await expect(page.locator('.service-status-pill')).toHaveCount(0);
});

test('桌面偏好 IPC 永不返回也能使用已验证的缓存挂载并操作', async ({page}) => {
  await page.addInitScript(() => {
    localStorage.setItem('suwifi-theme-v2', JSON.stringify({preset: 'silk', mode: 'dark'}));
    Object.assign(window, {isTauri: true, __TAURI_INTERNALS__: {
      async invoke(cmd: string) {
        if (cmd === 'read_ui_preferences') return new Promise(() => {});
        if (cmd === 'read_config') return {baseline: {kind: 'missing'}, settings: null};
        if (cmd === 'list_adapters') return [];
        if (cmd === 'read_status') return {installed: false, running: false};
      },
    }});
  });
  await page.goto('/desktop/index.html', {waitUntil: 'commit'});
  const theme = page.getByRole('button', {name: '主题'});
  await expect(theme).toBeVisible({timeout: 1500});
  await expect(page.locator('html')).toHaveAttribute('data-sukit-theme', 'silk');
  await expect(page.locator('html')).toHaveAttribute('data-sukit-mode', 'dark');
  await theme.click();
  await expect(page.getByTestId('sukit-theme-preset-silk')).toBeVisible();
});

test('桌面构建仅通过连接命令切换已保存网络，托盘同步状态与关闭偏好', async ({page}) => {
  const adapter = adapters[0];
  await page.addInitScript(({adapter, profiles}) => {
    let profileName = profiles[0].name;
    const {adapterGuid} = adapter;
    const link = () => ({adapterGuid, profileName, ssid: profileName, connected: true, quality: 80,
      state: 'connected', radio: 'on', addresses: [], gateways: []});
    Object.assign(window, {isTauri: true, __TAURI_INTERNALS__: {
      async invoke(cmd: string, args: {req: {profileName: string}}) {
        switch (cmd) {
          case 'read_ui_preferences': return {preset: 'paper', mode: 'system', closeAction: 'exit'};
          case 'sync_tray_state': return sessionStorage.setItem('tray', JSON.stringify(args.req));
          case 'read_config': return {baseline: {kind: 'missing'}, settings: null};
          case 'list_adapters': return [adapter];
          case 'list_profiles': return profiles;
          case 'read_link': return link();
          case 'read_status': return {installed: false, running: false};
          case 'scan_signals': return {adapterGuid, state: 'fresh', quality: {}};
          case 'connect_profile':
            sessionStorage.setItem('manual', JSON.stringify(args.req));
            profileName = args.req.profileName;
            return {adapterGuid, profileName, connected: true, link: link(), detail: '连接成功'};
        }
      },
    }});
  }, {adapter, profiles: fixtureProfiles('default', adapter.adapterGuid)});
  await page.goto('/desktop/index.html');
  const row = page.getByRole('listitem').filter({hasText: 'Atrium-Guest'});
  await row.getByRole('button', {name: '连接'}).click();
  expect(await page.evaluate(() => sessionStorage.getItem('manual'))).toBeNull();
  await page.getByRole('button', {name: '立即连接'}).click();
  await expect(row).toContainText('当前');
  await expect(row.getByRole('checkbox')).not.toBeChecked();
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('manual')!))).toEqual({
    profileName: 'Atrium-Guest', ssidHex: '41747269756D2D4775657374', authTag: 'OPEN/NONE', allowOpen: true,
    ticket: {job: 'connect', adapterGuid: adapter.adapterGuid, generation: expect.any(Number), seq: 1},
  });
  await expect.poll(() => page.evaluate(() => JSON.parse(sessionStorage.getItem('tray')!))).toEqual({
    closeAction: 'exit', linkSummary: 'Atrium-Guest', serviceSummary: '尚未启用',
  });
});

test('桌面构建用模拟 IPC 读取主题并处理无线缺失', async ({page}) => {
  await page.addInitScript(() => {
    Object.assign(window, {isTauri: true, __TAURI_INTERNALS__: {
      invoke: async (cmd: string, args: {req?: {job: string}}) => {
        if (cmd === 'read_ui_preferences') return {preset: 'silk', mode: 'dark'};
        if (cmd === 'sync_window_frame') return sessionStorage.setItem('frame', JSON.stringify(args.req));
        if (cmd === 'read_config') return {baseline: {kind: 'missing'}, settings: null};
        if (cmd === 'list_adapters' && args.req?.job === 'adapters') {
          throw {kind: 'wlanUnavailable', win32Code: 126, message: '系统未安装无线网络组件'};
        }
        if (cmd === 'read_status' && args.req?.job === 'status') {
          return {installed: false, running: false, automatic: false, validation: 'unknown',
            target: 'unknown', targetScope: null, stateText: '', detail: '', stale: false, staleAfterSeconds: 180, hasLog: false};
        }
        if (cmd === 'save_ui_preferences') return;
        throw new Error('未预期的请求 ' + cmd);
      },
    }});
  });
  await page.goto('/desktop/index.html');
  await expect(page.locator('.workspace-notice')).toContainText('系统未安装无线网络组件');
  await expect(page.locator('html')).toHaveAttribute('data-sukit-theme', 'silk');
  await expect(page.locator('html')).toHaveAttribute('data-sukit-mode', 'dark');
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('frame')!)))
    .toEqual({theme: 'dark', background: 0x0c0d16, foreground: 0xf2f3fa});
  await expect(page.getByRole('button', {name: '启用开机守护服务'})).toBeDisabled();
});
