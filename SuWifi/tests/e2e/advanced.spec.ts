import {box, button, choose, expect, open, test, type Page} from './support';

const field = (page: Page, name: string) => page.getByRole('textbox', {name, exact: true});
const radio = (page: Page, name: string) => page.getByRole('radio', {name, exact: true});
const host = (page: Page) => field(page, '主机 / IP');
const sni = (page: Page) => field(page, '证书校验域名 (SNI)');
const path = (page: Page) => field(page, 'HTTPS 路径');
const status = (page: Page) => field(page, '预期状态码');
const ok = (page: Page) => button(page, '确定');
const feedback = (page: Page) => page.locator('.advanced-footer [role=status]');

async function custom(page: Page) {
  await open(page);
  await button(page, '高级参数').click();
  await choose(page, '探测模式', /Custom/);
}

test('预设说明、子菜单 Esc 和组合输入，临时空串与步进上下界', async ({page}) => {
  await open(page);
  await button(page, '高级参数').click();
  await expect(page.locator('.preset-summary')).toContainText('3 个站点');
  await expect(page.locator('.target-editor')).toHaveCount(0);
  await choose(page, '探测模式', /Global/);
  await expect(page.locator('.preset-summary')).toContainText('1.1.1.1 (SNI cloudflare-dns.com)');
  await page.getByRole('combobox', {name: '必需地址族'}).click();
  await expect(page.getByRole('listbox')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await expect(page.getByRole('dialog')).toBeVisible();
  const input = field(page, '检测间隔（秒）');
  await input.fill('');
  await expect(input).toHaveValue('');
  await expect(ok(page)).toBeDisabled();
  await input.fill('12x');
  await expect(ok(page)).toBeDisabled();
  await input.fill('000003');
  await input.press('ArrowDown');
  await expect(input).toHaveValue('3');
  await input.fill('999999');
  await input.press('ArrowUp');
  await expect(input).toHaveValue('120');
  await input.fill('9');
  await input.dispatchEvent('keydown', {key: 'ArrowUp', isComposing: true});
  await input.dispatchEvent('keydown', {key: 'Escape', isComposing: true, keyCode: 229});
  await expect(input).toHaveValue('9');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.policy-summary')).toContainText('China');
  await expect(page.locator('.policy-summary')).toContainText('8 秒');
});

test('端点 1–8 增删与选中身份稳定，其他端点的错误有编号和字段', async ({page}) => {
  await custom(page);
  await expect(button(page, '删除')).toBeDisabled();
  await expect(field(page, '端口')).toHaveValue('443');
  await expect(radio(page, 'TLS')).toBeChecked();
  await expect(feedback(page)).toContainText('端点 1 · 主机 / IP');
  const ids = new Set<string | null>();
  const active = page.locator('.target-fields');
  for (let i = 1; i <= 8; i++) {
    if (i > 1) await button(page, '新增').click();
    ids.add(await active.getAttribute('data-endpoint-id'));
    await host(page).fill('host-' + i + '.example');
  }
  expect(ids.size).toBe(8);
  await expect(button(page, '新增')).toBeDisabled();
  const id = await active.getAttribute('data-endpoint-id');
  await choose(page, '选择端点', /端点 3 /);
  await field(page, '端口').fill('65536');
  await choose(page, '选择端点', /端点 8 /);
  await expect(feedback(page)).toContainText('端点 3 · 端口');
  await expect(ok(page)).toBeDisabled();
  await choose(page, '选择端点', /端点 3 /);
  await button(page, '删除').click();
  await expect(host(page)).toHaveValue('host-4.example');
  await choose(page, '选择端点', /端点 7 /);
  await expect(active).toHaveAttribute('data-endpoint-id', id!);
  await expect(host(page)).toHaveValue('host-8.example');
  await choose(page, '探测模式', /China/);
  await choose(page, '探测模式', /Custom/);
  await expect(host(page)).toHaveValue('host-8.example');
  await ok(page).click();
  await expect(page.locator('.policy-summary')).toContainText('7 个端点');
});

test('自动作用域、同值锁定与地址族校验，直连 IP 要求 SNI', async ({page}) => {
  await custom(page);
  await host(page).fill('fd00:db8::123');
  await expect(radio(page, '局域网')).toBeChecked();
  await expect(feedback(page)).toContainText('端点 1 · SNI');
  await sni(page).fill('probe.example');
  await choose(page, '必需地址族', /IPv4Only/);
  await expect(feedback(page)).toContainText('必需地址族');
  await expect(ok(page)).toBeDisabled();
  await choose(page, '必需地址族', /IPv6Only/);
  await expect(ok(page)).toBeEnabled();
  await expect(page.getByText('作用域 · 自动推导')).toBeVisible();
  await radio(page, '局域网').click();
  await expect(page.getByText('作用域 · 已指定')).toBeVisible();
  await host(page).fill('changed.example');
  await expect(radio(page, '局域网')).toBeChecked();
  await ok(page).click();
  await button(page, '高级参数').click();
  await expect(radio(page, '局域网')).toBeChecked();
  await expect(page.getByText('作用域 · 已指定')).toBeVisible();
});

test('HTTPS 路径与精确状态校验，TLS 和 TCP 清理无关字段', async ({page}) => {
  await custom(page);
  await host(page).fill('test.example');
  await expect(path(page)).toBeDisabled();
  await expect(status(page)).toBeDisabled();
  await radio(page, 'HTTPS').click();
  await expect(path(page)).toHaveValue('/');
  for (const value of ['missing-slash', '/space here', '/非ASCII', '']) {
    await path(page).fill(value);
    await expect(feedback(page)).toContainText('端点 1 · HTTPS 路径');
    await expect(ok(page)).toBeDisabled();
  }
  await path(page).fill('/generate_204?q=1');
  await expect(page.locator('.target-help')).toContainText('仅接受 204');
  for (const code of ['199', '400', '']) {
    await status(page).fill(code);
    await expect(feedback(page)).toContainText('端点 1 · 预期状态码');
    await expect(ok(page)).toBeDisabled();
  }
  await status(page).fill('302');
  await sni(page).fill('verify.example');
  await ok(page).click();
  await button(page, '高级参数').click();
  await expect(status(page)).toHaveValue('302');
  await radio(page, 'TLS').click();
  await expect(path(page)).toHaveValue('');
  await expect(status(page)).toHaveValue('0');
  await expect(sni(page)).toHaveValue('verify.example');
  await radio(page, 'TCP').click();
  await expect(sni(page)).toBeDisabled();
  await expect(radio(page, '局域网')).toBeChecked();
  await expect(radio(page, '公网')).toBeDisabled();
  await host(page).fill('192.0.2.9');
  await expect(feedback(page)).toContainText('纯 TCP');
  await host(page).fill('fixture.example');
  await ok(page).click();
  await button(page, '高级参数').click();
  await expect(sni(page)).toHaveValue('');
  await expect(path(page)).toHaveValue('');
  await expect(status(page)).toHaveValue('0');
});

test('仅改端口并保存重启不截断历史 HTTPS 路径', async ({page}) => {
  await open(page, 'stale');
  await button(page, '高级参数').click();
  const original = await path(page).inputValue();
  expect(original.length).toBeGreaterThan(256);
  await field(page, '端口').fill('8443');
  await ok(page).click();
  await button(page, '保存并重启守护服务').click();
  await button(page, '高级参数').click();
  await expect(field(page, '端口')).toHaveValue('8443');
  await expect(path(page)).toHaveValue(original);
  await path(page).fill('/' + 'x'.repeat(300));
  expect((await path(page).inputValue()).length).toBe(256);
});

test('恢复默认仅修改弹窗副本，确定保留白名单顺序和强信号', async ({page}) => {
  await open(page, 'installed');
  await box(page, 'Studio-Lab').click();
  await button(page, '置顶').click();
  await page.getByRole('switch').click();
  await button(page, '高级参数').click();
  await choose(page, '探测模式', /Global/);
  await choose(page, '必需地址族', /IPv6Only/);
  await field(page, '轮间等待（秒）').fill('300');
  await ok(page).click();
  for (const action of ['取消', '关闭弹窗', '确定']) {
    await button(page, '高级参数').click();
    await expect(field(page, '轮间等待（秒）')).toHaveValue('300');
    await button(page, '恢复默认').click();
    await expect(field(page, '轮间等待（秒）')).toHaveValue('15');
    await button(page, action).click();
    await expect(page.locator('.policy-summary')).toContainText(action === '确定' ? 'China' : 'Global');
  }
  await expect(page.locator('.policy-summary')).toContainText('任一地址族');
  await expect(page.getByRole('switch')).toBeChecked();
  await expect(page.getByRole('listitem').first()).toContainText('Studio-Lab');
  await expect(box(page, 'Studio-Lab')).not.toBeChecked();
  await expect(box(page, 'Office-5G-Lab')).toBeChecked();
});
