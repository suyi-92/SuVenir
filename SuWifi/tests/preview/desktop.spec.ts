import {fileURLToPath} from 'node:url';
import {test, expect} from '../e2e/support';

test.beforeEach(async ({page, baseURL}) => {
  await page.route(baseURL + '/desktop/**', route => {
    const name = new URL(route.request().url()).pathname.slice('/desktop/'.length);
    if (!/^(index\.html|assets\/[\w-]+\.(js|css))$/.test(name)) return route.abort();
    return route.fulfill({path: fileURLToPath(new URL('../../dist/desktop/' + name, import.meta.url))});
  });
});

test('桌面构建缺少宿主时只显示启动错误', async ({page}) => {
  await page.goto('/desktop/index.html?fixture=installed');
  await expect(page.getByRole('alert')).toContainText('未检测到 Tauri 宿主');
  await expect(page.locator('.service-fact')).toHaveCount(0);
});

test('桌面构建用模拟 IPC 读取主题并处理无线缺失', async ({page}) => {
  await page.addInitScript(() => {
    Object.assign(window, {isTauri: true, __TAURI_INTERNALS__: {
      invoke: async (cmd: string, args: {req?: {job: string}}) => {
        if (cmd === 'read_ui_preferences') return {preset: 'silk', mode: 'dark'};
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
  await expect(page.getByRole('button', {name: '启用开机守护服务'})).toBeDisabled();
});
