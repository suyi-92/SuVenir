import {button, choose, expect, notice, open, test, type Page} from './support';
import {adapters, fixtureConfig, fixtureProfiles} from '../../src/runtime/fixtures/scenarios';

async function openLegacy(page: Page) {
  const config = fixtureConfig('installed');
  config.settings!.targets = [{protocol: 'Https', host: 'legacy.example', port: 443, expectedStatus: 204, path: '/check'}];
  const adapter = adapters[0];
  const profiles = fixtureProfiles('installed', adapter.adapterGuid);
  await page.addInitScript(({config, adapter, profiles}) => {
    Object.assign(window, {isTauri: true, __TAURI_INTERNALS__: {
      async invoke(name: string, args: {req: {source: string}}) {
        const {adapterGuid} = adapter;
        switch (name) {
          case 'read_ui_preferences': return {preset: 'paper', mode: 'light'};
          case 'read_config': return config;
          case 'list_adapters': return [adapter];
          case 'list_profiles': return profiles;
          case 'read_link': return {adapterGuid, connected: false, addresses: [], gateways: [], radio: 'on'};
          case 'scan_signals': return {adapterGuid, quality: {}, state: 'fresh', notice: ''};
          case 'read_status':
            if (sessionStorage.getItem('unavailable')) throw new Error('SCM unavailable');
            return {installed: true, running: true, automatic: true, validation: 'passed', target: 'reachable',
              targetScope: null, stateText: '联网正常', detail: '局域网 · intranet', stale: false, staleAfterSeconds: 180};
          case 'read_diagnostics': return {source: args.req.source, text: '', truncated: false};
          default: throw new Error(name);
        }
      },
    }});
  }, {config, adapter, profiles});
  await open(page);
}

test('作用域缺失时概览与诊断均保留未知作用域', async ({page}) => {
  await openLegacy(page);
  await expect(page.locator('.service-facts')).toContainText('目标可达，作用域未知');
  await expect(page.locator('.service-facts')).not.toContainText('公网目标可达');
  await button(page, '查看日志').click();
  await page.getByRole('tab', {name: '状态摘要'}).click();
  await expect(page.locator('.diagnostic-summary')).toContainText('目标可达，作用域未知');
  await expect(page.locator('.diagnostic-summary')).not.toContainText('公网');
});

test('服务读取失败后四态均告警，诊断与卸载保护随读取恢复', async ({page}) => {
  await openLegacy(page);
  const remove = button(page, '停用并卸载服务');
  await expect(page.locator('.service-fact[data-state="ok"]')).toHaveCount(4);
  await page.evaluate(() => sessionStorage.setItem('unavailable', '1'));
  await button(page, '刷新').click();
  await expect(page.locator('.service-fact[data-state="warn"] dd')).toHaveText(Array(4).fill('暂不可读'));
  await expect(remove).toBeDisabled();
  await button(page, '查看日志').click();
  await page.getByRole('tab', {name: '状态摘要'}).click();
  await expect(page.getByRole('dialog')).toContainText('服务状态暂不可读');
  await expect(page.locator('.diagnostic-summary')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.evaluate(() => sessionStorage.removeItem('unavailable'));
  await button(page, '刷新').click();
  await expect(page.locator('.service-fact[data-state="ok"]')).toHaveCount(4);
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
    .toEqual({preset: 'paper', mode: 'system'});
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
          case 'save_ui_preferences': return sessionStorage.setItem('saved-mode', args.req.mode);
          case 'read_config': return {baseline: {kind: 'missing'}, settings: null};
          case 'list_adapters': return [];
          case 'read_status': return {installed: true, running: false, validation: 'unknown', target: 'unknown'};
          case 'remove_service': throw {kind: 'setup', transactionId: 'a'.repeat(32), message: '模拟卸载失败'};
          case 'read_diagnostics': return {...args.req, text: 'b'.repeat(32) + ' 历史事务详情', truncated: false};
          default: throw new Error(name);
        }
      },
    }});
  });
  await open(page);
  await expect(page.locator('html')).toHaveAttribute('data-sukit-theme', 'botanical');
  await expect(page.locator('html')).toHaveAttribute('data-sukit-mode', 'dark');
  await button(page, '主题').click();
  await page.getByText('跟随系统', {exact: true}).click();
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('saved-mode'))).toBe('system');
  await page.keyboard.press('Escape');
  await button(page, '停用并卸载服务').click();
  await button(page, '确认').click();
  await button(page, '查看本次部署诊断').click();
  await expect(page.getByRole('dialog')).toContainText('未找到事务 ID · ' + 'a'.repeat(32));
  await expect(page.getByText(/历史事务详情/)).toHaveCount(0);
});
