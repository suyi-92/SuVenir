import {box, button, choose, expect, notice, open, test} from './support';

test('空白名单可手动检测，勾选后启用并卸载保留配置与日志', async ({page}) => {
  await open(page);
  await expect(button(page, '启用开机守护服务')).toBeDisabled();
  await expect(page.locator('.row-order b')).toHaveCount(0);
  await button(page, '检测网络').click();
  await expect(page.locator('.probe-result')).toContainText('公网目标可达');
  await box(page, 'Office-5G-Lab').click();
  await expect(page.locator('.row-order b')).toHaveText('01');
  await button(page, '启用开机守护服务').click();
  await expect(button(page, '保存并重启守护服务')).toBeEnabled();
  await button(page, '停用并卸载服务').click();
  await button(page, '确认').click();
  await expect(button(page, '启用开机守护服务')).toBeEnabled();
  await expect(box(page, 'Office-5G-Lab')).toBeChecked();
  await button(page, '查看日志').click();
  await expect(page.getByRole('dialog')).toContainText('已保留配置与日志');
});

test('跨卡保留参数、勾选、焦点与排序，主动取消勾选后刷新不恢复', async ({page}) => {
  await open(page, 'installed');
  await button(page, '高级参数').click();
  await expect(page.getByLabel('检测间隔（秒）')).toBeFocused();
  await page.getByLabel('检测间隔（秒）').fill('25');
  await button(page, '确定').click();
  await expect(button(page, '高级参数')).toBeFocused();
  await box(page, 'Studio-Lab').click();
  await button(page, '置顶').click();
  const picker = page.getByRole('combobox', {name: '无线网卡'});
  await picker.click();
  await page.getByRole('option', {name: /AC1300/}).click();
  await expect(page.locator('.adapter-warning')).toContainText('当前编辑');
  await expect(box(page, 'Fixture-B')).not.toBeChecked();
  await expect(page.locator('.policy-summary')).toContainText('8 秒');
  await picker.click();
  await page.getByRole('option', {name: /AX210/}).click();
  await button(page, '刷新').click();
  await expect(page.locator('.profile-row').first()).toHaveAttribute('data-active', 'true');
  await expect(page.locator('.profile-row').first()).toContainText('Studio-Lab');
  await expect(box(page, 'Studio-Lab')).not.toBeChecked();
  await expect(page.locator('.policy-summary')).toContainText('25 秒');
});

test('空格单次切换，键盘调序、翻页与锁定行播报', async ({page}) => {
  await open(page);
  const rows = page.getByRole('listitem');
  const key = (name: string) => page.keyboard.press(name);
  await box(page, 'Office-5G-Lab').focus();
  await key('Space');
  await expect(box(page, 'Office-5G-Lab')).toBeChecked();
  await key('ArrowDown');
  await key('Alt+ArrowDown');
  await expect(rows.nth(2)).toBeFocused();
  await key('Alt+ArrowUp');
  await key('Alt+Home');
  await expect(rows.first()).toContainText('Studio-Lab');
  await expect(rows.first()).toBeFocused();
  await key('PageDown');
  await expect(rows.first()).not.toBeFocused();
  await key('PageUp');
  await expect(rows.first()).toBeFocused();
  await key('End');
  await expect(rows.last()).toBeFocused();
  await expect(rows.last()).toBeInViewport({ratio: 0.99});
  await key('Space');
  await expect(notice(page)).toContainText('Restricted-Lab');
  await expect(button(page, '上移')).toBeDisabled();
  await key('ArrowUp');
  await key('Home');
  await expect(rows.first()).toBeFocused();
});

test('翻页遇到零行高或当前行节点缺失时按 44 像素移动', async ({page}) => {
  await open(page, 'capacity');
  const list = page.locator('.profile-scroll');
  const rows = list.getByRole('listitem');
  const count = await rows.count();
  const step = await list.evaluate(el => Math.max(1, Math.floor(el.clientHeight / 44)));
  await rows.first().focus();
  await rows.first().evaluate(el => Object.defineProperty(el, 'offsetHeight', {value: 0}));
  await page.keyboard.press('PageDown');
  await expect(rows.nth(step)).toBeFocused();
  await page.keyboard.press('End');
  await expect(rows.last()).toBeFocused();
  await rows.last().evaluate(el => el.removeAttribute('data-row-id'));
  await page.keyboard.press('PageUp');
  await expect(rows.nth(count - 1 - step)).toBeFocused();
});

test('指针拖动按真实行矩形插入，拖动中键盘不能改变焦点', async ({page}) => {
  await page.setViewportSize({width: 1680, height: 1120});
  await open(page);
  const rows = page.getByRole('listitem');
  const handle = rows.first().locator('.row-grip');
  await handle.hover();
  const rect = (await rows.nth(2).boundingBox())!;
  await page.mouse.down();
  await page.mouse.move(rect.x + 20, rect.y + rect.height * 0.8, {steps: 6});
  await expect(rows.first()).toHaveAttribute('data-dragging', 'true');
  await page.keyboard.press('End');
  await expect(rows.first()).toBeFocused();
  await page.mouse.up();
  await expect(rows.nth(2)).toContainText('Office-5G-Lab');
  await expect(rows.nth(2)).toBeFocused();
  await button(page, '上移').click();
  await expect(rows.nth(1)).toContainText('Office-5G-Lab');
  await button(page, '下移').click();
  await expect(rows.nth(2)).toContainText('Office-5G-Lab');
  await button(page, '置顶').click();
  await expect(rows.first()).toContainText('Office-5G-Lab');
  await handle.hover();
  const bottom = (await rows.last().boundingBox())!;
  await page.mouse.down();
  await page.mouse.move(rect.x + 20, bottom.y + 5, {steps: 5});
  await page.mouse.up();
  await expect(rows.nth(6)).toContainText('Office-5G-Lab');
  await expect(rows.nth(7)).toHaveAttribute('data-locked', 'true');
});

test('长列表边缘滚动，取消拖动和跨页置顶后保持焦点可见', async ({page}) => {
  await open(page, 'capacity');
  const list = page.locator('.profile-scroll');
  const rows = list.getByRole('listitem');
  const rect = (await list.boundingBox())!;
  await rows.first().locator('.row-grip').hover();
  await page.mouse.down();
  await page.mouse.move(rect.x + 24, rect.y + rect.height - 5);
  await expect.poll(() => list.evaluate(el => el.scrollTop)).toBeGreaterThan(60);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(rows.first()).toContainText('Fixture-001');
  await page.keyboard.press('End');
  await expect(rows.last()).toBeInViewport({ratio: 0.99});
  await page.keyboard.press('Alt+Home');
  await expect(rows.first()).toContainText('Fixture-130');
  await expect(rows.first()).toBeFocused();
  await expect(rows.first()).toBeInViewport({ratio: 0.99});
});

test('128 项容量包含缺失保留名额，定位限制只提示一次', async ({page}) => {
  for (const scene of ['capacity', 'missing']) {
    await open(page, scene);
    if (scene === 'missing') await expect(page.locator('.reserved')).toContainText('保留 1 个名额');
    else await expect(page.locator('.row-order b').last()).toHaveText('128');
    const extra = box(page, 'Fixture-129');
    await extra.click();
    await expect(extra).not.toBeChecked();
    await expect(notice(page)).toContainText('最多勾选 128');
    if (scene === 'missing') {
      await button(page, '保存并重启守护服务').click();
      await expect(page.getByRole('alertdialog')).toContainText('Fixture-Former');
      await button(page, '确认').click();
      await expect(page.locator('.reserved')).toHaveCount(0);
      await extra.click();
      await expect(extra).toBeChecked();
    }
  }
  await open(page, 'denied');
  await expect(page.getByText(/定位/)).toHaveCount(1);
  await expect(notice(page)).toContainText('定位权限受限');
});

test('底部操作显式清除缺失占位，暂不可读时不提供操作', async ({page}) => {
  await open(page, 'missing');
  await notice(page).getByRole('button', {name: '清除缺失占位'}).click();
  await expect(page.locator('.reserved')).toHaveCount(0);
  await box(page, 'Fixture-129').click();
  await expect(box(page, 'Fixture-129')).toBeChecked();
  await button(page, '保存并重启守护服务').click();
  await expect(notice(page)).toContainText('守护配置已保存');
  await open(page, 'transient');
  await expect(notice(page)).toContainText('暂不可读');
  await expect(button(page, '清除缺失占位')).toHaveCount(0);
});

test('外部冲突确认后重新加载，离线恢复与无线环境降级', async ({page}) => {
  await open(page, 'conflict');
  await button(page, '刷新').click();
  await expect(page.locator('.policy-summary')).toContainText('30 秒');
  await expect(button(page, '保存并重启守护服务')).toBeEnabled();
  await open(page, 'conflict');
  await box(page, 'Studio-Lab').click();
  await button(page, '刷新').click();
  await expect(button(page, '保存并重启守护服务')).toBeDisabled();
  await expect(button(page, '停用并卸载服务')).toBeDisabled();
  await button(page, '重新加载').click();
  await button(page, '取消').click();
  await expect(box(page, 'Studio-Lab')).not.toBeChecked();
  await button(page, '重新加载').click();
  await button(page, '确认').click();
  await expect(page.locator('.policy-summary')).toContainText('30 秒');
  await expect(box(page, 'Studio-Lab')).toBeChecked();
  await open(page, 'offline');
  await expect(button(page, '检测网络')).toBeDisabled();
  await button(page, '刷新').click();
  await expect(button(page, '检测网络')).toBeEnabled();
  for (const [scene, message] of [['no-wlan', '缺少无线组件'], ['wlan-stopped', 'WlanSvc'], ['no-adapter', '未发现无线网卡']]) {
    await open(page, scene);
    await expect(notice(page)).toContainText(message);
    await expect(button(page, '检测网络')).toBeDisabled();
  }
});

test('开放风险可取消，部署失败按事务查看诊断，取消授权保留草稿', async ({page}) => {
  await open(page, 'open');
  await box(page, 'Lounge-Open').click();
  await button(page, '启用开机守护服务').click();
  await expect(page.getByRole('alertdialog')).toContainText('Lounge-Open');
  await button(page, '取消').click();
  await expect(box(page, 'Lounge-Open')).toBeChecked();
  await expect(button(page, '启用开机守护服务')).toBeFocused();
  await open(page, 'setup-error');
  await button(page, '保存并重启守护服务').click();
  await expect(page.getByRole('dialog')).toContainText('事务 ID');
  await expect(page.locator('.diagnostic-text')).toContainText('原服务已重新启动');
  await button(page, '查看本次部署诊断').click();
  await expect(page.getByRole('tab', {name: '部署诊断'})).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.diagnostic-text mark')).toHaveText(/^[a-f0-9]{32}$/);
  await expect(page.getByRole('dialog')).toContainText('原服务已重新启动');
  await open(page, 'uac-cancel');
  await box(page, 'Studio-Lab').click();
  await button(page, '保存并重启守护服务').click();
  await expect(notice(page)).toContainText('已取消授权');
  await expect(box(page, 'Studio-Lab')).not.toBeChecked();
  await expect(button(page, '保存并重启守护服务')).toBeEnabled();
});

test('运行、校验和探测独立展示，切卡与开放风险分步确认', async ({page}) => {
  await open(page, 'degraded');
  await expect(page.locator('.service-fact dd')).toHaveText(['已注册', '运行中 · 开机自启', '待复核', '公网目标不可达']);
  await page.getByRole('combobox').click();
  await page.getByRole('option', {name: /AC1300/}).click();
  await box(page, 'Annex-Guest').click();
  await button(page, '保存并重启守护服务').click();
  await expect(page.getByRole('alertdialog')).toContainText('切换守护网卡');
  await button(page, '确认').click();
  await expect(page.getByRole('alertdialog')).toContainText('开放网络风险确认');
  await button(page, '确认').click();
  await expect(page.locator('.adapter-warning')).toHaveCount(0);
  await expect(box(page, 'Annex-Guest')).toBeChecked();
  await open(page, 'stale');
  await expect(page.locator('.service-detail')).toContainText('状态长时间未更新');
  await open(page, 'transient');
  await expect(button(page, '保存并重启守护服务')).toBeDisabled();
  await open(page, 'unreadable');
  await box(page, 'Office-5G-Lab').click();
  await expect(button(page, '保存并重启守护服务')).toBeDisabled();
  await expect(button(page, '停用并卸载服务')).toBeDisabled();
});

test('损坏重建、身份变更和开放风险连续确认，取消后需要重新确认', async ({page}) => {
  await open(page, 'corrupt');
  await box(page, 'Office-5G-Lab').click();
  await button(page, '保存并重启守护服务').click();
  await expect(page.getByRole('alertdialog')).toContainText('重建配置文件');
  await button(page, '确认').click();
  await expect(notice(page)).toContainText('配置已保存');
  await open(page, 'identity');
  await expect(box(page, 'Studio-Lab')).not.toBeChecked();
  await box(page, 'Studio-Lab').click();
  await box(page, 'Atrium-Guest').click();
  for (const action of ['取消', '确认']) {
    await button(page, '保存并重启守护服务').click();
    await expect(page.getByRole('alertdialog')).toContainText('确认身份变更');
    await expect(button(page, '取消')).toBeFocused();
    await button(page, '确认').click();
    await expect(page.getByRole('alertdialog')).toContainText('Atrium-Guest');
    await expect(button(page, '取消')).toBeFocused();
    await button(page, action).click();
    await expect(box(page, 'Atrium-Guest')).toBeChecked();
  }
  await expect(notice(page)).toContainText('配置已保存');
});

test('race 快速切卡后过期异常不覆盖新网卡与新检测结果', async ({page}) => {
  await page.clock.install();
  await open(page, 'race');
  await choose(page, '无线网卡', /AC1300/);
  await choose(page, '无线网卡', /AX210/);
  await expect(box(page, 'Office-5G-Lab')).toBeVisible();
  await button(page, '检测网络').click();
  await choose(page, '无线网卡', /AC1300/);
  await button(page, '检测网络').click();
  await page.clock.runFor(1100);
  await expect(box(page, 'Fixture-B')).toBeVisible();
  await expect(page.locator('.probe-result')).toContainText('目标不可达');
  await expect(page.getByText(/过期/)).toHaveCount(0);
  await expect(button(page, '检测网络')).toBeEnabled();
});

test('安装态保存重启、卸载后仍可读取配置与事件', async ({page}) => {
  await open(page, 'installed');
  await box(page, 'Workshop-Lab').click();
  await button(page, '保存并重启守护服务').click();
  await expect(notice(page)).toContainText('配置已保存');
  await button(page, '停用并卸载服务').click();
  await button(page, '确认').click();
  await expect(box(page, 'Workshop-Lab')).toBeChecked();
  await button(page, '查看日志').click();
  await expect(page.locator('.diagnostic-text')).toContainText('已载入新代次');
  await expect(page.locator('.diagnostic-text')).toContainText('已停止');
});

test('只读诊断四标签展示纯文本、状态年龄、陈旧阈值和刷新结果', async ({page}) => {
  await open(page, 'degraded');
  await button(page, '查看日志').click();
  const drawer = page.getByRole('dialog', {name: '运行状态与日志'});
  await expect(drawer).toContainText('分享前请脱敏配置名、SSID、指纹与端点');
  await expect(drawer.getByRole('tab')).toHaveCount(4);
  await expect(drawer.locator('pre')).toContainText('服务启动');
  await drawer.getByRole('tab', {name: '历史事件'}).click();
  await expect(drawer.locator('pre')).toContainText('<Fixture-A> & Fixture-B');
  await expect(drawer.locator('pre *')).toHaveCount(0);
  await drawer.getByRole('tab', {name: '部署诊断'}).click();
  await expect(drawer.locator('pre')).toHaveText('暂无记录');
  await drawer.getByRole('tab', {name: '状态摘要'}).click();
  await button(page, '刷新诊断').click();
  for (const label of ['待复核', '公网不可达', '状态年龄', '超过 180 秒']) await expect(drawer).toContainText(label);
  await page.keyboard.press('Escape');
  await expect(button(page, '查看日志')).toBeFocused();
});

