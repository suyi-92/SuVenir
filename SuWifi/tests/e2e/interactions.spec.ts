import {box, button, choose, expect, notice, open, test} from './support';

test('空白名单可手动检测，勾选后启用并卸载保留配置与日志', async ({page}) => {
  await open(page);
  await expect(button(page, '启用开机守护服务')).toBeDisabled();
  await expect(button(page, '停用并卸载服务')).toHaveAttribute('title', '尚未注册开机守护服务');
  await expect(button(page, '停用并卸载服务')).toHaveAttribute('data-danger', 'true');
  await expect(page.locator('.policy-summary')).toContainText('China · 3 个端点 · 公网目标');
  await expect(page.locator('.row-order b')).toHaveCount(0);
  await expect(notice(page)).toHaveCount(0);
  await button(page, '检测网络').click();
  await expect(page.locator('.probe-result')).toContainText('公网目标可达');
  await expect(button(page, '检测网络')).toBeFocused();
  await box(page, 'Office-5G-Lab').click();
  await expect(page.locator('.operation-bar')).toContainText('自动切网可能改变本机地址');
  await expect(page.locator('.row-order b')).toHaveText('01');
  await button(page, '启用开机守护服务').click();
  await expect(button(page, '保存并重启守护服务')).toBeEnabled();
  await expect(button(page, '保存并重启守护服务')).toBeFocused();
  await button(page, '停用并卸载服务').click();
  await expect(button(page, '停用并卸载')).toHaveAttribute('data-variant', 'danger');
  await button(page, '停用并卸载').click();
  await expect(button(page, '启用开机守护服务')).toBeEnabled();
  await expect(button(page, '启用开机守护服务')).toBeFocused();
  await expect(box(page, 'Office-5G-Lab')).toBeChecked();
  await button(page, '查看日志').click();
  await page.getByRole('tab', {name: '当前事件'}).click();
  await expect(page.getByRole('dialog')).toContainText('已保留配置与日志');
});

test('列表初始只设 Tab 入口，键盘进入后才激活行焦点与行内调序', async ({page}) => {
  await open(page);
  for (const adapter of [/AX210/, /AC1300/]) {
    if (adapter.source === 'AC1300') await choose(page, '无线网卡', adapter);
    const first = page.locator('.profile-row').first();
    await expect(first).toHaveAttribute('tabindex', '0');
    await expect(page.locator('.profile-row[tabindex="0"]')).toHaveCount(1);
    await expect(page.locator('.profile-row[data-active="true"]')).toHaveCount(0);
    await page.getByRole('switch').focus();
    await page.keyboard.press('Tab');
    await expect(first).toBeFocused();
    await expect(first).toHaveAttribute('data-active', 'true');
    await expect(first.locator('.row-step').nth(2)).toBeEnabled();
  }
});

test('勾选与连接均不选中调序目标，切换提示与远程风险提示分隔', async ({page}) => {
  await open(page);
  const selected = page.locator('.profile-row[data-active=true]');
  const checkbox = box(page, 'Office-5G-Lab');
  await checkbox.click();
  await expect(checkbox).toBeFocused();
  await expect(checkbox).toBeChecked();
  await expect(selected).toHaveCount(0);
  const connect = button(page, '连接 Atrium-Guest');
  await connect.click();
  await expect(page.getByRole('alertdialog')).toBeVisible();
  await expect(selected).toHaveCount(0);
  await button(page, '取消').click();
  await expect(connect).toBeFocused();
  await expect(selected).toHaveCount(0);
  await button(page, '连接 Studio-Lab').click();
  await expect(notice(page)).toContainText('已切换至 Studio-Lab · 自动切换 Wi-Fi');
  const studio = page.getByRole('listitem').filter({hasText: 'Studio-Lab'});
  await expect(studio).toBeFocused();
  await expect(selected).toHaveCount(0);
  await expect(studio).toHaveCSS('box-shadow', 'none');
  await page.keyboard.press('Space');
  await expect(box(page, 'Studio-Lab')).toBeChecked();
  await studio.locator('.auth-copy').click();
  await expect(selected).toContainText('Studio-Lab');
});

test('连接按钮独立于白名单，开放网络确认后才切换，连接完成回焦原行', async ({page}) => {
  await page.setViewportSize({width: 920, height: 640});
  await open(page);
  const row = (name: string) => page.getByRole('listitem').filter({hasText: name});
  const connect = (name: string) => row(name).getByRole('button', {name: '连接 ' + name, exact: true});
  await expect(connect('Office-5G-Lab')).toHaveCount(0);
  await expect(connect('Restricted-Lab')).toHaveCount(0);
  await expect(connect('Design-Lab')).toBeEnabled();
  await row('Studio-Lab').focus();
  await page.keyboard.press('Tab');
  await expect(connect('Studio-Lab')).toBeFocused();
  await page.keyboard.press('Space');
  await expect(row('Studio-Lab')).toContainText('连接中');
  await expect(connect('Studio-Lab')).toBeFocused();
  await expect(connect('Workshop-Lab')).toBeDisabled();
  await expect(row('Studio-Lab')).toContainText('当前');
  await expect(row('Studio-Lab')).toBeFocused();
  await expect(notice(page)).toContainText('已切换至 Studio-Lab');
  await expect(box(page, 'Studio-Lab')).not.toBeChecked();
  await connect('Atrium-Guest').click();
  const confirmation = page.getByRole('alertdialog', {name: '连接到开放网络'});
  await expect(confirmation).toContainText('Atrium-Guest');
  await expect(confirmation).toContainText('旁听');
  await expect(page.locator('.profile-row').filter({hasText: 'Studio-Lab'})).toHaveAttribute('data-active', 'true');
  await button(page, '取消').click();
  await expect(connect('Atrium-Guest')).toBeFocused();
  await expect(row('Studio-Lab')).toContainText('当前');
  await connect('Atrium-Guest').click();
  await button(page, '立即连接').click();
  await expect(row('Atrium-Guest')).toContainText('当前');
  await expect(row('Atrium-Guest')).toBeFocused();
  await expect(row('Atrium-Guest')).toHaveAttribute('data-active', 'false');
  await expect(row('Studio-Lab')).toHaveAttribute('data-active', 'true');
  await button(page, '刷新').click();
  await expect(row('Atrium-Guest')).toContainText('当前');
  await expect(page.locator('.selected-count')).toContainText('已守护 0');
  await expect(page.locator('.change-label')).toHaveCount(0);
});

test('清空勾选后从工作区底部键盘确认卸载，回退聚焦刷新并自动滚回可见区', async ({page}) => {
  await page.setViewportSize({width: 920, height: 640});
  await open(page, 'installed');
  for (const name of ['Office-5G-Lab', 'Studio-Lab', 'Campus-Corp-Auto']) await box(page, name).click();
  await expect(button(page, '保存并重启守护服务')).toBeDisabled();
  await button(page, '检测网络').click();
  await button(page, '详情').focus();
  await page.keyboard.press('Enter');
  expect(await page.locator('.workspace').evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  await button(page, '停用并卸载服务').focus();
  await page.keyboard.press('Enter');
  await button(page, '停用并卸载').press('Enter');
  await expect(button(page, '启用开机守护服务')).toBeDisabled();
  await expect(button(page, '停用并卸载服务')).toBeDisabled();
  const refresh = button(page, '刷新');
  await expect(refresh).toBeFocused();
  await expect(refresh).toBeInViewport({ratio: 1});
  const visible = await refresh.evaluate(el => {
    const box = el.getBoundingClientRect();
    const view = document.querySelector('.workspace')!.getBoundingClientRect();
    return box.top >= view.top && box.bottom <= view.bottom;
  });
  expect(visible).toBe(true);
});

test('跨卡保留参数、勾选、焦点与排序，主动取消勾选后刷新不恢复', async ({page}) => {
  await open(page, 'installed');
  await button(page, '高级参数').click();
  await expect(page.getByRole('dialog')).toBeFocused();
  await expect(page.locator('.advanced-body input:focus')).toHaveCount(0);
  await expect(page.locator('.advanced-body .scope-summary')).toContainText('任一站点通过 TLS 验证');
  await expect(page.locator('.advanced-footer [role=status]')).toHaveCount(0);
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('检测间隔（秒）')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('连续失败（次）')).toBeFocused();
  await page.getByLabel('检测间隔（秒）').fill('25');
  await button(page, '确定').click();
  await expect(button(page, '高级参数')).toBeFocused();
  await box(page, 'Studio-Lab').click();
  await page.getByRole('listitem').filter({hasText: 'Studio-Lab'}).locator('.name-copy').click();
  await button(page, '置顶 Studio-Lab').click();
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

test('保存另一网卡后保留草稿，卸载也保留当前未保存的 4 项与排序', async ({page}) => {
  await open(page, 'installed');
  const picker = page.getByRole('combobox', {name: '无线网卡'});
  await expect(picker).toContainText('WLAN · Intel(R) Wi-Fi 6E AX210 160MHz');
  await choose(page, '无线网卡', /AC1300/);
  await expect(picker).toContainText('WLAN 2 · USB Wireless AC1300 Adapter');
  await expect(page.locator('.adapter-warning')).toContainText(/AX210.*AC1300/);
  await box(page, 'Fixture-B').click();
  await choose(page, '无线网卡', /AX210/);
  await button(page, '保存并重启守护服务').click();
  await expect(notice(page)).toContainText('守护配置已保存');
  await choose(page, '无线网卡', /AC1300/);
  await expect(box(page, 'Fixture-B')).toBeChecked();
  await expect(page.locator('.selected-count')).toContainText('1 / 可选 3');
  await choose(page, '无线网卡', /AX210/);
  await box(page, 'Workshop-Lab').click();
  await page.getByRole('listitem').filter({hasText: 'Workshop-Lab'}).locator('.name-copy').click();
  await button(page, '置顶 Workshop-Lab').click();
  await button(page, '停用并卸载服务').click();
  await button(page, '停用并卸载').click();
  await expect(button(page, '启用开机守护服务')).toBeEnabled();
  await expect(page.locator('.selected-count')).toContainText('4 / 可选 7 · 共 10');
  await expect(page.locator('.profile-row').first()).toContainText('Workshop-Lab');
  await expect(box(page, 'Workshop-Lab')).toBeChecked();
  await choose(page, '无线网卡', /AC1300/);
  await expect(box(page, 'Fixture-B')).toBeChecked();
});

test('勾选、调序焦点和锁定提示互相独立，同卡刷新把缓存标在信号列', async ({page}) => {
  await open(page, 'installed');
  const rows = page.getByRole('listitem');
  await expect(page.locator('.change-label')).toHaveText('无未保存更改');
  await rows.nth(3).locator('.name-copy').click();
  await expect(rows.nth(3)).toHaveAttribute('data-active', 'true');
  await expect(rows.nth(3)).toHaveAttribute('data-checked', 'false');
  await expect(rows.first()).toHaveAttribute('data-checked', 'true');
  await expect(rows.first()).toHaveAttribute('data-active', 'false');
  await expect(rows.nth(3)).toHaveCSS('box-shadow', /inset/);
  await expect(button(page, '置顶 Workshop-Lab')).toHaveAttribute('title', /Workshop-Lab/);
  await rows.nth(3).locator('.row-controls').click({position: {x: 64, y: 3}});
  for (const part of ['.auth-copy', '.signal']) {
    await rows.nth(3).locator(part).dblclick();
    await expect(box(page, 'Workshop-Lab')).not.toBeChecked();
  }
  await box(page, 'Workshop-Lab').click();
  await expect(box(page, 'Workshop-Lab')).toBeChecked();
  await expect(page.locator('.change-label')).toHaveText('未保存更改');
  await rows.nth(3).locator('.name-copy').dblclick();
  await expect(box(page, 'Workshop-Lab')).not.toBeChecked();
  await expect(page.locator('.change-label')).toHaveText('无未保存更改');
  await rows.last().locator('.signal').click();
  await expect(notice(page)).toContainText('Restricted-Lab · 无连接权限');
  await page.keyboard.press('Home');
  await expect(notice(page)).toHaveCount(0);
  await button(page, '刷新').click();
  await expect(page.locator('.profile-columns [data-col-id="signal"][data-cached="true"]')).toHaveCount(1);
});

test('键盘与行内调序均将目标行保持或滚回可见区域', async ({page}) => {
  await open(page, 'capacity');
  const list = page.locator('.profile-scroll');
  await page.getByRole('listitem').first().focus();
  await list.evaluate(el => {el.scrollTop = el.scrollHeight;});
  await expect(box(page, 'Fixture-001')).not.toBeInViewport();
  await page.keyboard.press('Alt+ArrowDown');
  await expect(box(page, 'Fixture-001')).toBeInViewport({ratio: 1});
  await expect(page.getByRole('listitem').nth(1)).toBeFocused();
  await expect(page.getByRole('listitem').nth(1)).toContainText('Fixture-001');
  await button(page, '置顶 Fixture-001').click();
  await expect(page.getByRole('listitem').first()).toContainText('Fixture-001');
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
  await expect(rows.last().locator('.row-step')).toHaveCount(0);
  await key('ArrowUp');
  await key('Home');
  await expect(rows.first()).toBeFocused();
});

test('翻页遇到零行高或当前行节点缺失时按 44 像素移动', async ({page}) => {
  await open(page, 'capacity');
  const list = page.locator('.profile-scroll');
  const rows = list.getByRole('listitem');
  const count = await rows.count();
  const step = await list.evaluate(el =>
    Math.max(1, Math.floor((el.clientHeight - el.querySelector('.profile-columns')!.getBoundingClientRect().height) / 44)));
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
  await button(page, '上移 Office-5G-Lab').click();
  await expect(rows.nth(1)).toContainText('Office-5G-Lab');
  await button(page, '下移 Office-5G-Lab').click();
  await expect(rows.nth(2)).toContainText('Office-5G-Lab');
  await button(page, '置顶 Office-5G-Lab').click();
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
      await button(page, '确认移除').click();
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
  await expect(notice(page)).toContainText('Fixture-Former');
  await expect(page.locator('.operation-bar')).not.toContainText('当前无未保存更改');
  await button(page, '清除缺失占位').click();
  await expect(notice(page)).toContainText('已释放 1 个缺失配置占位（保存后生效）');
  await button(page, '撤销').click();
  await expect(notice(page)).toContainText('Fixture-Former');
  await expect(page.locator('.reserved')).toContainText('保留 1 个名额');
  await notice(page).getByRole('button', {name: '清除缺失占位'}).click();
  await expect(page.locator('.reserved')).toHaveCount(0);
  await box(page, 'Fixture-129').click();
  await expect(box(page, 'Fixture-129')).toBeChecked();
  await button(page, '保存并重启守护服务').click();
  await expect(page.getByRole('alertdialog')).toContainText('Fixture-Former');
  await expect(button(page, '确认移除')).toHaveAttribute('data-variant', 'primary');
  await button(page, '确认移除').click();
  await expect(notice(page)).toContainText('守护配置已保存');
  await expect(box(page, 'Fixture-129')).toBeChecked();
  await expect(button(page, '撤销')).toHaveCount(0);
  await open(page, 'transient');
  await expect(notice(page)).toContainText('暂不可读');
  await expect(button(page, '清除缺失占位')).toHaveCount(0);
});

test('外部冲突确认后重新加载，离线恢复与无线环境降级', async ({page}) => {
  await open(page, 'conflict');
  await button(page, '高级参数').click();
  await page.getByLabel('检测间隔（秒）').fill(' 8 ');
  await button(page, '确定').click();
  await expect(page.locator('.change-label')).toHaveText('无未保存更改');
  await button(page, '刷新').click();
  await expect(page.locator('.policy-summary')).toContainText('30 秒');
  await expect(button(page, '保存并重启守护服务')).toBeEnabled();
  await open(page, 'conflict');
  await box(page, 'Studio-Lab').click();
  await button(page, '刷新').click();
  await expect(button(page, '保存并重启守护服务')).toBeDisabled();
  await expect(button(page, '停用并卸载服务')).toBeDisabled();
  await button(page, '重新加载').click();
  await expect(button(page, '放弃草稿并重载')).toHaveAttribute('data-variant', 'danger');
  await button(page, '取消').click();
  await expect(box(page, 'Studio-Lab')).not.toBeChecked();
  await button(page, '重新加载').click();
  await button(page, '放弃草稿并重载').click();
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
  await expect(page.locator('.diagnostic-text')).not.toContainText(/[a-f0-9]{32}/);
  await expect(page.locator('.diagnostic-text')).toContainText('原服务已重新启动');
  await button(page, '查看本次部署诊断').click();
  await expect(page.getByRole('tab', {name: '部署诊断'})).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.diagnostic-text mark')).toHaveText(/^[a-f0-9]{32}$/);
  await expect(page.getByRole('dialog')).toContainText('原服务已重新启动');
  await button(page, '查看全部部署日志').click();
  await expect(page.locator('.diagnostic-text mark')).toHaveCount(0);
  await expect(page.locator('.diagnostic-text')).toContainText(/[a-f0-9]{32}/);
  await button(page, '仅看本次事务').click();
  await expect(page.locator('.diagnostic-text mark')).toHaveCount(1);
  await page.getByRole('tab', {name: '当前事件'}).click();
  await expect(page.locator('.diagnostic-text')).toContainText('服务启动');
  await page.getByRole('tab', {name: '部署诊断'}).click();
  await button(page, '仅看本次事务').click();
  await expect(page.locator('.diagnostic-text mark')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(button(page, '保存并重启守护服务')).toBeFocused();
  await open(page, 'uac-cancel');
  await box(page, 'Studio-Lab').click();
  await button(page, '保存并重启守护服务').click();
  await expect(notice(page)).toContainText('已取消授权');
  await expect(box(page, 'Studio-Lab')).not.toBeChecked();
  await expect(button(page, '保存并重启守护服务')).toBeEnabled();
});

test('运行、校验和探测独立展示，切卡与开放风险分步确认', async ({page}) => {
  await open(page, 'degraded');
  await expect(notice(page)).toContainText(/服务账户配置待复核.*当前探测目标不可达/);
  await expect(page.locator('.service-status-pill')).toHaveAttribute('data-state', 'bad');
  await expect(page.locator('.overview-status')).toContainText(/开机自启.*待复核.*公网目标不可达/);
  await page.getByRole('combobox').click();
  await page.getByRole('option', {name: /AC1300/}).click();
  await box(page, 'Annex-Guest').click();
  await button(page, '保存并重启守护服务').click();
  await expect(page.getByRole('alertdialog')).toContainText('切换守护网卡');
  await expect(page.getByRole('alertdialog')).toContainText(/原守护网卡：.*AX210.*切换至目标网卡：.*AC1300/);
  await expect(page.getByRole('alertdialog')).toContainText('第 1 / 2 步');
  await expect(button(page, '切换守护网卡')).toHaveAttribute('data-variant', 'primary');
  const overlay = await page.locator('.sk-dialog-overlay').elementHandle();
  await button(page, '切换守护网卡').click();
  await expect(page.getByRole('alertdialog')).toContainText('开放网络风险确认');
  expect(await overlay!.evaluate(el => el.isConnected)).toBe(true);
  await expect(page.locator('.sk-dialog-overlay')).toHaveCount(1);
  await expect(page.getByRole('alertdialog')).toContainText('第 2 / 2 步');
  await expect(button(page, '允许开放网络')).toHaveAttribute('data-variant', 'danger');
  await button(page, '允许开放网络').click();
  await expect(page.locator('.adapter-warning')).toHaveCount(0);
  await expect(box(page, 'Annex-Guest')).toBeChecked();
  await open(page, 'stale');
  await expect(notice(page)).toContainText('守护服务状态长时间未更新');
  await expect(page.locator('.service-status-pill')).toHaveAttribute('data-state', 'warn');
  await expect(page.locator('.overview-status')).toContainText('校验通过（历史）');
  await expect(page.locator('.overview-status')).toContainText('上次记录：当前连接稳定');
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
  await expect(button(page, '重建配置')).toHaveAttribute('data-variant', 'danger');
  await button(page, '重建配置').click();
  await expect(notice(page)).toContainText('配置已保存');
  await open(page, 'identity');
  await expect(box(page, 'Studio-Lab')).not.toBeChecked();
  await expect(notice(page)).toContainText('已暂停自动连接');
  await box(page, 'Studio-Lab').click();
  await expect(notice(page)).toContainText('已重新勾选身份变更配置');
  await box(page, 'Atrium-Guest').click();
  for (const action of ['取消', '允许开放网络']) {
    await button(page, '保存并重启守护服务').click();
    await expect(page.getByRole('alertdialog')).toContainText('确认身份变更');
    await expect(page.getByRole('alertdialog')).toContainText('Studio-Lab · 当前 WPA2 (WPA2PSK/TKIP)，原记录 WPA2PSK/AES');
    await expect(page.getByRole('alertdialog')).toContainText(/SSID（十六进制）· 当前 .+，原记录 414243/);
    await expect(button(page, '确认身份更新')).toHaveAttribute('data-variant', 'primary');
    await expect(button(page, '取消')).toBeFocused();
    await button(page, '确认身份更新').click();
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
  await expect(button(page, '保存并重启守护服务')).toBeFocused();
  await button(page, '停用并卸载服务').click();
  await button(page, '停用并卸载').click();
  await expect(button(page, '启用开机守护服务')).toBeFocused();
  await expect(box(page, 'Workshop-Lab')).toBeChecked();
  await button(page, '查看日志').click();
  await page.getByRole('tab', {name: '当前事件'}).click();
  await expect(page.locator('.diagnostic-text')).toContainText('已载入新代次');
  await expect(page.locator('.diagnostic-text')).toContainText('已停止');
});

test('日志默认状态摘要无排版按钮或重复空提示，空事件使用内嵌引导', async ({page}) => {
  await page.setViewportSize({width: 920, height: 640});
  await open(page);
  await button(page, '查看日志').click();
  const drawer = page.getByRole('dialog');
  await expect(drawer).toHaveCSS('background-color', 'rgb(250, 247, 240)');
  await expect(drawer.locator('.diagnostic-meta')).toHaveText('服务运行概况');
  await expect(drawer).not.toContainText('运行状态快照');
  await expect(drawer.getByRole('tab', {name: '状态摘要'})).toHaveAttribute('aria-selected', 'true');
  await expect(drawer.locator('.diagnostic-summary')).toContainText('未注册');
  await expect(drawer).not.toContainText('暂无记录');
  await expect(drawer.locator('pre, [data-tone=warning]')).toHaveCount(0);
  await expect(drawer.locator('.diagnostic-privacy')).toBeInViewport({ratio: 1});
  const tools = drawer.getByRole('button', {name: /宽屏|自动换行|跳至最新/});
  await expect(tools).toHaveCount(0);
  await drawer.getByRole('tab', {name: '当前事件'}).click();
  await expect(drawer.locator('.diagnostic-empty')).toContainText('当前事件 · 暂无记录');
  await expect(drawer.locator('.diagnostic-empty svg')).toBeVisible();
  expect(await drawer.locator('.diagnostic-empty').evaluate(el =>
    el.parentElement!.getBoundingClientRect().bottom - el.getBoundingClientRect().bottom)).toBeLessThan(1);
  await expect(tools).toHaveCount(0);
  await expect(button(page, '刷新诊断')).toBeEnabled();
});

test('只读诊断四标签展示纯文本、状态年龄、陈旧阈值和刷新结果', async ({page}) => {
  await open(page, 'degraded');
  await button(page, '查看日志').click();
  const drawer = page.getByRole('dialog', {name: '运行状态与日志'});
  await expect(drawer).toContainText('分享前请脱敏配置名、SSID、指纹与端点');
  await expect(drawer.getByRole('tab')).toHaveCount(4);
  await expect(drawer.locator('.diagnostic-meta')).toContainText('最近上报 · ');
  await expect(drawer.locator('.diagnostic-summary')).toContainText('目标暂不可达，等待下一轮重试');
  await drawer.getByRole('tab', {name: '当前事件'}).click();
  await expect(drawer.locator('pre')).toContainText('服务启动');
  await drawer.getByRole('tab', {name: '历史事件'}).click();
  await expect(drawer.locator('pre')).toContainText('<Fixture-A> & Fixture-B');
  await expect(drawer.locator('pre *')).toHaveCount(0);
  await drawer.getByRole('tab', {name: '部署诊断'}).click();
  await expect(drawer.locator('.diagnostic-empty')).toContainText('部署诊断 · 暂无记录');
  await expect(drawer.locator('.diagnostic-empty')).toContainText('部署或卸载出现告警与错误时，可在这里查阅诊断详情。');
  await expect(drawer.locator('pre')).toHaveCount(0);
  await drawer.getByRole('tab', {name: '状态摘要'}).click();
  await button(page, '刷新诊断').click();
  for (const label of ['待复核', '公网不可达', '状态年龄', '超过 180 秒']) await expect(drawer).toContainText(label);
  await page.keyboard.press('Escape');
  await expect(button(page, '查看日志')).toBeFocused();
});

test('在场与无信号分层、表头排序与一键按信号重排、行内快捷调序及添加附近未保存网络', async ({page}) => {
  await open(page, 'installed');

  // 1. 信号在场行与无信号不在范围行视觉与状态标记显著区分（无重复冗长药丸）：
  const firstRow = page.locator('.profile-row').first();
  await expect(firstRow).toHaveAttribute('data-in-range', 'true');
  const lockedNoSignal = page.locator('.profile-row[data-locked="true"]').first();
  await expect(lockedNoSignal).toHaveAttribute('data-in-range', 'false');
  await expect(lockedNoSignal.locator('.signal')).toHaveText('—');

  // 2. 点击表头切换“名称 / 信号 / 守护”浏览排序：不污染草稿，且工具栏与各列标题文字零几何位移：
  const captureHeaderAndToolbarGeometry = () => page.evaluate(() => {
    const pick = (sel: string) => [...document.querySelectorAll<HTMLElement>(sel)].map(el => {
      const r = el.getBoundingClientRect();
      return [Math.round(r.x * 100) / 100, Math.round(r.y * 100) / 100, Math.round(r.width * 100) / 100, Math.round(r.height * 100) / 100];
    });
    return {
      toolbar: pick('.profile-toolbar, .reset-columns-btn, .toolbar-actions [role="switch"]'),
      cells: pick('.profile-columns .col-cell'),
      labels: pick('.profile-columns .col-label-text'),
      signalDot: pick('.profile-columns .signal-cache-dot'),
    };
  });
  const baseGeo = await captureHeaderAndToolbarGeometry();
  await page.locator('.profile-columns .col-cell[data-col-id="name"]').click();
  await expect(page.locator('.profile-columns .col-cell[data-col-id="name"]')).toHaveAttribute('data-active', 'true');
  await expect(page.locator('.change-label')).toHaveText('无未保存更改');
  expect(await captureHeaderAndToolbarGeometry()).toEqual(baseGeo);

  await page.locator('.profile-columns .col-cell[data-col-id="signal"]').click();
  await expect(page.locator('.profile-columns .col-cell[data-col-id="signal"]')).toHaveAttribute('data-active', 'true');
  expect(await captureHeaderAndToolbarGeometry()).toEqual(baseGeo);

  await page.locator('.profile-columns .col-cell[data-col-id="guard"]').click();
  await expect(page.locator('.profile-columns .col-cell[data-col-id="guard"]')).toHaveAttribute('data-active', 'true');
  expect(await captureHeaderAndToolbarGeometry()).toEqual(baseGeo);

  // 3. 行内快捷上移/下移/置顶按钮直接调序，且所有行信号柱与操作槽严格垂直对齐：
  const alignment = await page.evaluate(() => {
    const barsX = [...document.querySelectorAll<HTMLElement>('.profile-row .signal-bars, .nearby-row .signal-bars')]
      .map(el => Math.round(el.getBoundingClientRect().x));
    const moveRightX = [...document.querySelectorAll<HTMLElement>('.profile-row[data-locked="false"] .row-quick-move')]
      .map(el => Math.round(el.getBoundingClientRect().right));
    return {
      uniqueBarsX: new Set(barsX).size,
      uniqueMoveRightX: new Set(moveRightX).size,
    };
  });
  expect(alignment.uniqueBarsX).toBe(1);
  expect(alignment.uniqueMoveRightX).toBe(1);

  await expect(page.locator('.sort-by-signal-btn')).toHaveCount(0);
  await button(page, '下移 Office-5G-Lab').click();
  await expect(page.locator('.profile-row').nth(1)).toContainText('Office-5G-Lab');
  await expect(page.locator('.change-label')).toHaveText('未保存更改');
  await button(page, '上移 Office-5G-Lab').click();
  await expect(page.locator('.profile-row').first()).toContainText('Office-5G-Lab');

  // 4. 附近其他网络独立分区：与上方已保存列表严格区分（不含任何已保存网络），支持仅保存与保存并连接：
  const nearby = page.locator('.nearby-section');
  await expect(nearby).toBeVisible();
  await expect(nearby.locator('.nearby-count-badge')).toHaveText('4');
  await expect(nearby).not.toContainText('Office-5G-Lab');
  await expect(nearby).toContainText('Corp-8021X-EAP');
  await expect(nearby).toContainText('需系统配网');

  await button(page, '添加 Nearby-5G-Pro').click();
  const addDialog = page.getByRole('dialog', {name: '添加附近无线网络'});
  await expect(addDialog).toBeVisible();
  const passInput = addDialog.locator('input[name="wifiPassphrase"]');
  await passInput.fill('short');
  await button(page, '仅保存到列表').click();
  await expect(addDialog).toContainText('8–63 位');

  await passInput.fill('Passphrase2026!');
  await button(page, '仅保存到列表').click();
  await expect(addDialog).toHaveCount(0);
  await expect(notice(page)).toContainText('已将「Nearby-5G-Pro」加入已保存的 Wi-Fi');
  await expect(box(page, 'Nearby-5G-Pro')).toBeChecked();
  await expect(nearby.locator('.nearby-count-badge')).toHaveText('3');
  await expect(nearby).not.toContainText('Nearby-5G-Pro');

  // 5. 添加附近开放网络：展示旁听风险警告并支持确认后立即连接：
  await button(page, '添加 Campus-Open-Guest').click();
  const openDialog = page.getByRole('dialog', {name: '添加附近无线网络'});
  await expect(openDialog).toContainText('没有无线加密');
  await button(page, '确认风险并连接').click();
  await expect(openDialog).toHaveCount(0);
  await expect(page.locator('.profile-row').filter({hasText: 'Campus-Open-Guest'})).toContainText('已连接');
  await expect(nearby.locator('.nearby-count-badge')).toHaveText('2');
});

test('表头支持拖拽换列与左右缩放列宽并持久化，右侧手动检测零位移，同 SSID 加密变更可原地更新密码', async ({page}) => {
  await page.setViewportSize({width: 1280, height: 820});
  await open(page, 'mismatch');

  // 1. SuKit 滚轮契约与右侧三模块点击检测零位移：
  const scrollCheck = await page.evaluate(() => ({
    workspaceSk: document.querySelector('.workspace')?.classList.contains('sk-scroll'),
    listSk: document.querySelector('.profile-scroll')?.classList.contains('sk-scroll'),
    detailsOverflow: getComputedStyle(document.querySelector('.details')!).overflowY,
    obsOverflow: getComputedStyle(document.querySelector('.observations')!).overflowY,
  }));
  expect(scrollCheck).toEqual({
    workspaceSk: true,
    listSk: true,
    detailsOverflow: 'visible',
    obsOverflow: 'visible',
  });

  const cardRects = () => page.locator('.observations .observation').evaluateAll(cards =>
    cards.map(c => {
      const r = c.getBoundingClientRect();
      return [Math.round(r.top), Math.round(r.height)];
    }),
  );
  const beforeProbe = await cardRects();
  await button(page, '检测网络').click();
  await expect(page.locator('.probe-result')).toContainText('公网目标可达');
  const afterProbe = await cardRects();
  expect(afterProbe).toEqual(beforeProbe);

  // 2. 同 SSID 加密变更（原开放配置 Atrium-Guest 现场变为 97% WPA2）：不误报无信号，支持原地更新密码：
  const atriumRow = page.locator('.profile-row').filter({hasText: 'Atrium-Guest'});
  await expect(atriumRow).toHaveAttribute('data-mismatch', 'true');
  await expect(atriumRow).toContainText('加密已变更');
  await expect(atriumRow).toContainText('97%');
  await expect(page.locator('.nearby-section')).not.toContainText('Atrium-Guest');
  await button(page, '更新密码 Atrium-Guest').click();
  const updateDialog = page.getByRole('dialog', {name: '更新无线网络配置'});
  await expect(updateDialog).toBeVisible();
  await updateDialog.locator('input[name="wifiPassphrase"]').fill('UpdatedWpa2Pass!');
  await button(page, '仅更新配置').click();
  await expect(updateDialog).toHaveCount(0);
  await expect(notice(page)).toContainText('已更新「Atrium-Guest」的无线配置');
  await expect(atriumRow).not.toHaveAttribute('data-mismatch', 'true');
  await expect(atriumRow.locator('.auth-copy')).toHaveText('WPA2');

  // 3. 列宽左右拖拽调整与列标题拖动换位（上下行实时联动并跨刷新持久化）：
  const guardResizer = page.locator('.col-cell[data-col-id="guard"] .col-resizer');
  const guardBoxBefore = (await page.locator('.col-cell[data-col-id="guard"]').boundingBox())!;
  const resizerBox = (await guardResizer.boundingBox())!;
  await page.mouse.move(resizerBox.x + resizerBox.width / 2, resizerBox.y + resizerBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(resizerBox.x + resizerBox.width / 2 + 36, resizerBox.y + resizerBox.height / 2, {steps: 5});
  await page.mouse.up();
  const guardBoxAfter = (await page.locator('.col-cell[data-col-id="guard"]').boundingBox())!;
  expect(Math.round(guardBoxAfter.width)).toBe(Math.round(guardBoxBefore.width + 36));

  // Drag 'signal' column header in front of 'auth' column header:
  const signalHeader = page.locator('.col-cell[data-col-id="signal"]');
  const authHeader = page.locator('.col-cell[data-col-id="auth"]');
  const sigBox = (await signalHeader.boundingBox())!;
  const authBox = (await authHeader.boundingBox())!;
  await page.mouse.move(sigBox.x + sigBox.width / 2, sigBox.y + sigBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(authBox.x + 6, authBox.y + authBox.height / 2, {steps: 6});
  await page.mouse.up();

  const getOrder = () => page.locator('.profile-columns .col-cell').evaluateAll(els => els.map(el => el.getAttribute('data-col-id')));
  expect(await getOrder()).toEqual(['guard', 'name', 'signal', 'auth', 'actions']);

  // Reload persists both custom order and custom width, and '重置列' restores default:
  await page.reload();
  await expect(page.locator('.service-status-pill')).toBeVisible();
  expect(await getOrder()).toEqual(['guard', 'name', 'signal', 'auth', 'actions']);
  expect(Math.round((await page.locator('.col-cell[data-col-id="guard"]').boundingBox())!.width)).toBe(Math.round(guardBoxBefore.width + 36));
  await button(page, '重置列').click();
  expect(await getOrder()).toEqual(['guard', 'name', 'auth', 'signal', 'actions']);
  expect(Math.round((await page.locator('.col-cell[data-col-id="guard"]').boundingBox())!.width)).toBe(Math.round(guardBoxBefore.width));

  // 4. 信号列排序箭头与右侧列宽拖拽分隔线保持充足间距，网卡下拉框展开时具有明确激活边框、箭头翻转与二次点击收起：
  await page.locator('.col-cell[data-col-id="signal"]').click();
  const headerGap = await page.evaluate(() => {
    const cell = document.querySelector<HTMLElement>('.col-cell[data-col-id="signal"]')!;
    const label = cell.querySelector<HTMLElement>('.col-label')!;
    const resizer = cell.querySelector<HTMLElement>('.col-resizer')!;
    const dividerCenterX = resizer.getBoundingClientRect().left + resizer.getBoundingClientRect().width / 2;
    return dividerCenterX - label.getBoundingClientRect().right;
  });
  expect(headerGap).toBeGreaterThanOrEqual(8);

  const adapterTrigger = page.locator('.adapter-picker .sk-select-trigger');
  const closedChev = await adapterTrigger.locator('.sk-select-chevron').evaluate(el => getComputedStyle(el).transform);
  expect(closedChev).toBe('none');
  await adapterTrigger.click();
  await expect(adapterTrigger).toHaveAttribute('data-state', 'open');
  const openVisual = await adapterTrigger.evaluate(el => ({
    boxShadow: getComputedStyle(el).boxShadow,
    chevTransform: getComputedStyle(el.querySelector('.sk-select-chevron')!).transform,
  }));
  expect(openVisual.boxShadow).not.toBe('none');
  expect(openVisual.chevTransform).not.toBe('none');
  await adapterTrigger.click();
  await expect(adapterTrigger).toHaveAttribute('data-state', 'closed');

  // 5. 原生桌面右键体验：非编辑区屏蔽浏览器默认右键菜单，已保存行、附近网络行与表头弹出 SuKit 业务右键菜单且零布局位移：
  const blankPrevented = await page.locator('.overview').evaluate(el => {
    const evt = new MouseEvent('contextmenu', {bubbles: true, cancelable: true, button: 2});
    el.dispatchEvent(evt);
    return evt.defaultPrevented;
  });
  expect(blankPrevented).toBe(true);

  const studioRow = page.locator('.profile-row').filter({hasText: 'Studio-Lab'});
  await expect(box(page, 'Studio-Lab')).toBeChecked();
  await studioRow.click({button: 'right'});
  const ctxMenu = page.locator('[data-sk-primitive="context-menu"]');
  await expect(ctxMenu).toBeVisible();
  await expect(ctxMenu).toContainText('连接此网络');
  await expect(ctxMenu).toContainText('移出守护白名单');
  await expect(ctxMenu).toContainText('置顶守护优先级');
  await expect(ctxMenu).toContainText('复制网络名称');
  await expect(ctxMenu).toContainText('忘记此网络…');
  await ctxMenu.getByRole('menuitem', {name: '移出守护白名单'}).click();
  await expect(ctxMenu).toHaveCount(0);
  await expect(box(page, 'Studio-Lab')).not.toBeChecked();

  // 右键「忘记此网络…」打开危险确认框，确认后从已保存列表移除并转入附近网络，且工具栏/表头/侧栏几何零位移：
  const readAnchorRects = () => page.evaluate(() => {
    const snap = (sel: string) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {x: Math.round(r.x * 100) / 100, y: Math.round(r.y * 100) / 100, w: Math.round(r.width * 100) / 100};
    };
    return {
      toolbarHeading: snap('.profiles .list-heading'),
      resetColsBtn: snap('.profiles .reset-columns-btn'),
      signalHeader: snap('.profile-columns [data-col-id="signal"] .col-label-text'),
      linkCard: snap('.observations > *:nth-child(1)'),
      probeCard: snap('.observations > *:nth-child(2)'),
    };
  });
  const beforeForgetRects = await readAnchorRects();
  const archiveRow = page.locator('.profile-row').filter({hasText: 'Archive-2.4G'});
  await expect(archiveRow).toBeVisible();
  await archiveRow.click({button: 'right'});
  await expect(ctxMenu).toBeVisible();
  const forgetItem = ctxMenu.getByRole('menuitem', {name: '忘记此网络…'});
  await expect(forgetItem).toHaveAttribute('data-tone', 'danger');
  await forgetItem.click();
  const forgetDialog = page.getByRole('alertdialog', {name: '忘记此无线网络？'});
  await expect(forgetDialog).toBeVisible();
  await forgetDialog.getByRole('button', {name: '忘记此网络'}).click();
  await expect(forgetDialog).toHaveCount(0);
  await expect(page.locator('.profile-row').filter({hasText: 'Archive-2.4G'})).toHaveCount(0);
  await expect(page.locator('.nearby-row').filter({hasText: 'Archive-2.4G'})).toBeVisible();
  const afterForgetRects = await readAnchorRects();
  expect(afterForgetRects).toEqual(beforeForgetRects);

  // 浮层通知不挤压 .workspace 高度，支持点击 × 立即关闭，且保存成功提示自动消退不常驻：
  await expect(notice(page)).toContainText('已从系统忘记「Archive-2.4G」');
  const workspaceHWithToast = await page.locator('.workspace').evaluate(el => el.getBoundingClientRect().height);
  await notice(page).getByRole('button', {name: '关闭提示'}).click();
  await expect(notice(page)).toHaveCount(0);
  const workspaceHWithoutToast = await page.locator('.workspace').evaluate(el => el.getBoundingClientRect().height);
  expect(workspaceHWithoutToast).toBe(workspaceHWithToast);

  await button(page, '保存并重启守护服务').click();
  await expect(notice(page)).toContainText('守护配置已保存，服务已启动。');
  expect(await page.locator('.workspace').evaluate(el => el.getBoundingClientRect().height)).toBe(workspaceHWithoutToast);
  await expect(notice(page)).toHaveCount(0, {timeout: 5500});

  const nearbyRow = page.locator('.nearby-row').filter({hasText: 'Nearby-5G-Pro'});
  await nearbyRow.click({button: 'right'});
  await expect(ctxMenu).toBeVisible();
  await ctxMenu.getByRole('menuitem', {name: '添加并配置此网络…'}).click();
  const addFromCtx = page.getByRole('dialog', {name: '添加附近无线网络'});
  await expect(addFromCtx).toBeVisible();
  // Inside password input, native editing contextmenu remains allowed:
  const inputAllowed = await addFromCtx.locator('input[name="wifiPassphrase"]').evaluate(el => {
    const evt = new MouseEvent('contextmenu', {bubbles: true, cancelable: true, button: 2});
    el.dispatchEvent(evt);
    return !evt.defaultPrevented;
  });
  expect(inputAllowed).toBe(true);
  await button(page, '取消').click();
  await expect(addFromCtx).toHaveCount(0);
});

