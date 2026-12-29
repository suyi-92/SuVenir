import {box, button, choose, expect, open, test, type Page} from './support';

async function contrast(page: Page) {
  return page.evaluate(() => {
    const channels = (value: string) => value.match(/[\d.]+/g)!.map(Number);
    const blend = (fg: number[], bg: number[]) =>
      bg.map((v, i) => v + (fg[i] - v) * (fg[3] ?? 1));
    function background(el: Element): number[] {
      const rgba = channels(getComputedStyle(el).backgroundColor);
      if (rgba.length === 3) return rgba;
      return blend(rgba, background(el.parentElement!));
    }
    function luminance(rgb: number[]) {
      return rgb.reduce((sum, channel, i) => {
        const value = channel / 255;
        const linear = value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
        return sum + linear * [0.2126, 0.7152, 0.0722][i];
      }, 0);
    }
    function minimum(selector: string, border = false) {
      const elements = Array.from(document.querySelectorAll(selector));
      if (!elements.length) throw new Error(selector);
      return Math.min(...elements.map(el => {
        const style = getComputedStyle(el);
        const bg = background(border ? el.parentElement! : el);
        if (border && parseFloat(style.borderLeftWidth) === 0) return 0;
        const foreground = channels(border ? style.borderLeftColor : style.color);
        const a = luminance(blend(foreground, bg));
        const b = luminance(bg);
        return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      }));
    }
    return {number: minimum('.row-order b'), checkbox: minimum('[role=checkbox][aria-checked=false]', true),
      handle: minimum('.row-grip svg')};
  });
}

test('五种主题与三种亮度切换不改变工作区几何尺寸', async ({page}) => {
  await open(page, 'installed');
  const root = page.locator('html');
  await expect(root).toHaveAttribute('data-sukit-theme', 'paper');
  await expect(root).toHaveAttribute('data-sukit-mode', 'light');
  const geometry = () => page.locator('.app-header,.overview,.adapter-picker,.profiles,.profile-row,.observation,.operation-bar,.suwifi button,.row-order b,.row-grip,.workspace-notice').evaluateAll(
    items => items.map(item => {
      const {x, y, width, height} = item.getBoundingClientRect();
      return [x, y, width, height];
    }));
  const initial = await geometry();
  await button(page, '主题').click();
  for (const preset of ['paper', 'pure', 'silk', 'botanical', 'glass']) {
    await page.getByTestId('sukit-theme-preset-' + preset).click();
    await expect(root).toHaveAttribute('data-sukit-theme', preset);
    for (const label of ['深色', '浅色', '跟随系统']) {
      await page.getByText(label, {exact: true}).click();
      await expect(root).toHaveAttribute('data-sukit-mode', label === '深色' ? 'dark' : 'light');
      expect(await geometry(), preset + label).toEqual(initial);
      const ratios = await contrast(page);
      expect(ratios.number, preset + label + ' 序号').toBeGreaterThanOrEqual(4.5);
      expect(ratios.checkbox, preset + label + ' 复选框').toBeGreaterThanOrEqual(3);
      expect(ratios.handle, preset + label + ' 手柄').toBeGreaterThanOrEqual(3);
    }
  }
  await page.reload();
  await expect(box(page, 'Office-5G-Lab')).toBeVisible();
  await expect(root).toHaveAttribute('data-sukit-theme', 'glass');
  await page.emulateMedia({colorScheme: 'dark'});
  await expect(root).toHaveAttribute('data-sukit-mode', 'dark');
  expect(await geometry()).toEqual(initial);
});

for (const scale of [1.5, 2]) {
  test.describe('DPI ' + scale, () => {
    test.use({deviceScaleFactor: scale});
    test('主界面与弹窗关键控件不重叠、无水平溢出', async ({page}) => {
      await open(page, 'installed');
      expect(await page.evaluate(() => devicePixelRatio)).toBe(scale);
      for (const [width, height] of [[1680, 1120], [1366, 768], [920, 640], [800, 600]]) {
        await page.setViewportSize({width, height});
        await expect(page.locator('.operation-bar')).toBeInViewport({ratio: 1});
        await button(page, '高级参数').click();
        await choose(page, '探测模式', /Custom/);
        await page.getByRole('textbox', {name: '主机 / IP'}).fill('a'.repeat(256));
        const issues = await page.evaluate(() => {
          const failures: string[] = [];
          for (const selector of ['html', '.workspace', '.profile-scroll', '.advanced-body', '.target-editor',
            '.advanced-footer', '.app-header', '.operation-bar', '.profile-toolbar', '[role=dialog]']) {
            const el = document.querySelector(selector)!;
            if (el.scrollWidth > el.clientWidth + 1) failures.push(selector);
          }
          for (const selector of ['.header-tools', '.operation-bar', '.adapter-picker', '.list-tools', '.dialog-actions',
            '.advanced-fields', '.policy-fields', '.endpoint-bar', '.target-fields']) {
            const group = document.querySelector(selector)!;
            const controls = [...group.children].map(el => el.getBoundingClientRect());
            for (const [i, a] of controls.entries()) {
              if (a.left < 0 || a.right > innerWidth || controls.slice(i + 1).some(b =>
                Math.min(a.right, b.right) > Math.max(a.left, b.left) &&
                Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top))) failures.push(selector);
            }
          }
          return failures;
        });
        expect(issues, width + '×' + height).toEqual([]);
        await expect(button(page, '取消')).toBeInViewport({ratio: 1});
        await button(page, '取消').click();
      }
    });
  });
}

test('高级参数、日志和主题连续开关 20 轮后键盘焦点回落', async ({page}) => {
  test.setTimeout(90000);
  await open(page, 'installed');
  for (let i = 0; i < 20; i++) {
    for (const name of ['高级参数', '查看日志', '主题']) {
      const trigger = button(page, name);
      await trigger.press('Enter');
      const overlay = name === '主题' ? page.locator('.theme-menu') : page.getByRole('dialog');
      await expect(overlay).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(overlay).toHaveCount(0);
      await expect(trigger).toBeFocused();
    }
  }
});

test('宽屏侧栏、中屏双列与小窗口堆叠均能完整滚动', async ({page}) => {
  await open(page, 'installed');
  for (const [width, height] of [[1680, 1120], [1366, 768], [1200, 800], [1100, 720], [1024, 720], [920, 640], [800, 600]]) {
    await page.setViewportSize({width, height});
    const layout = await page.evaluate(() => {
      const rect = (s: string) => document.querySelector(s)!.getBoundingClientRect();
      const workspace = document.querySelector('.workspace')!;
      workspace.scrollTop = workspace.scrollHeight;
      return {
        overflow: Math.max(document.documentElement.scrollWidth - innerWidth, workspace.scrollWidth - workspace.clientWidth),
        visible: rect('.policy-summary').bottom <= rect('.workspace-notice').top + 1 && rect('.operation-bar').bottom <= innerHeight,
        side: rect('.observations').width,
        double: rect('.observation').top === rect('.observation:nth-child(2)').top,
      };
    });
    expect(layout.overflow, String(width)).toBe(0);
    expect(layout.visible, String(width)).toBe(true);
    if (width >= 1200) {
      expect(layout.side).toBeGreaterThanOrEqual(340);
      expect(layout.side).toBeLessThanOrEqual(380);
    } else expect(layout.double).toBe(width >= 1024);
  }
});
