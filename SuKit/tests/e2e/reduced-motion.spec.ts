import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const fixture = `/@fs/${path.resolve('tests/visual-fixtures/reduced-motion.html').replaceAll('\\', '/')}`;
test.use({ contextOptions: { reducedMotion: 'no-preference' } });
async function open(page: Page) {
  await page.goto(fixture);
  await expect(page.getByTestId('局部')).toBeVisible();
}

test('public local reduced motion covers self, descendants and pseudo elements while siblings retain motion', async ({ page }) => {
  await open(page);
  expect(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(false);
  const values = await page.evaluate(() => {
    const read = (selector: string, pseudo?: string) => {
      const style = getComputedStyle(document.querySelector(selector)!, pseudo);
      return { transition: style.transitionProperty, duration: style.animationDuration, scroll: style.scrollBehavior };
    };
    return { self: read('[data-testid="局部"]'), selfBefore: read('[data-testid="局部"]', '::before'), selfAfter: read('[data-testid="局部"]', '::after'),
      child: read('[data-testid="局部-descendant"]'), childBefore: read('[data-testid="局部-descendant"]', '::before'), childAfter: read('[data-testid="局部-descendant"]', '::after'),
      outside: read('[data-testid="兄弟"]') };
  });
  for (const [name, value] of Object.entries(values)) {
    if (name === 'outside') continue;
    expect(value.transition).toBe('none');
    expect(parseFloat(value.duration)).toBeLessThanOrEqual(.000001);
  }
  expect(values.self.scroll).toBe('auto');
  expect(values.child.scroll).toBe('auto');
  expect(values.outside.transition).toBe('opacity');
  expect(parseFloat(values.outside.duration)).toBe(2);
  expect(values.outside.scroll).toBe('smooth');
  const scoped = page.getByTestId('局部');
  for (const selector of ['.ui-spinner', '.ui-progress-indicator', '.ui-skeleton', '.ui-toast']) {
    await expect(scoped.locator(selector)).toHaveCSS('animation-name', 'none');
  }
  await expect(page.getByTestId('兄弟').locator('.ui-spinner')).not.toHaveCSS('animation-name', 'none');
  await expect(page.getByTestId('兄弟').locator('.ui-skeleton')).not.toHaveCSS('animation-name', 'none');
  const selfAnimations = await page.getByTestId('兄弟').evaluate(element => ['.ui-spinner', '.ui-progress-indicator', '.ui-skeleton', '.ui-toast'].map(selector => {
    const probe = element.querySelector(selector)!.cloneNode(true) as HTMLElement;
    probe.classList.add('ui-reduced-motion');
    element.append(probe);
    const name = getComputedStyle(probe).animationName;
    probe.remove();
    return name;
  }));
  expect(selfAnimations).toEqual(['none', 'none', 'none', 'none']);
});

test('removing the local class restores defaults and system reduced motion still governs every region', async ({ page }) => {
  await open(page);
  const scoped = page.getByTestId('局部');
  await page.getByRole('button', { name: '切换局部减少动态效果', exact: true }).click();
  await expect(scoped).not.toHaveClass(/ui-reduced-motion/);
  await expect(scoped.getByRole('button', { name: '局部动作', exact: true })).not.toHaveCSS('transition-property', 'none');
  await expect(scoped.locator('.ui-spinner')).not.toHaveCSS('animation-name', 'none');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const region of [scoped, page.getByTestId('兄弟')]) {
    await expect(region.getByRole('button', { name: region === scoped ? '局部动作' : '兄弟动作', exact: true })).toHaveCSS('transition-property', 'none');
    await expect(region.locator('.ui-spinner')).toHaveCSS('animation-name', 'none');
  }
});

test('local motion overrides the live Theme color transition without removing the sibling transition', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-11-17T02:00:00Z') });
  await page.clock.pauseAt(new Date('2026-11-17T02:00:01Z'));
  await open(page);
  const scoped = page.getByTestId('局部').getByRole('button', { name: '局部动作', exact: true });
  const sibling = page.getByTestId('兄弟').getByRole('button', { name: '兄弟动作', exact: true });
  const normal = await sibling.evaluate(element => getComputedStyle(element).transitionDuration);
  await page.getByRole('button', { name: '切换深色模式', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme-changing', 'true');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(scoped).toHaveCSS('transition-property', 'none');
  expect(await sibling.evaluate(element => getComputedStyle(element).transitionDuration)).toContain('0.2s');
  await page.clock.runFor(221);
  await expect(page.locator('html')).not.toHaveAttribute('data-theme-changing');
  await expect(sibling).toHaveCSS('transition-duration', normal);
});

test('local motion preserves input, keyboard activation and disabled operation guards', async ({ page }) => {
  await open(page);
  const scoped = page.getByTestId('局部');
  const checkbox = scoped.getByRole('checkbox', { name: '局部选择', exact: true });
  await checkbox.focus(); await checkbox.press('Space'); await expect(checkbox).toBeChecked();
  await scoped.getByRole('textbox', { name: '局部草稿', exact: true }).fill('完整草稿 中文尾字');
  const action = scoped.getByRole('button', { name: '局部动作', exact: true });
  await action.focus(); await action.press('Enter');
  await expect(scoped.getByLabel('局部动作次数')).toHaveText('1');
  await scoped.getByRole('button', { name: '局部切换禁用', exact: true }).click();
  await expect(checkbox).toBeDisabled(); await expect(action).toBeDisabled();
  const box = (await action.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(scoped.getByLabel('局部动作次数')).toHaveText('1');
  await expect(scoped.getByRole('textbox', { name: '局部草稿', exact: true })).toHaveValue('完整草稿 中文尾字');
});

for (const theme of ['light', 'dark']) test(`actual UI Lab ${theme} list and create dialog compose the public motion scope`, async ({ page }) => {
  await page.addInitScript(theme => localStorage.setItem('mono-theme', theme), theme);
  await page.goto('/');
  const create = page.getByRole('button', { name: '新建项目', exact: true });
  await expect(create).toBeVisible();
  await page.evaluate(() => document.documentElement.classList.add('ui-reduced-motion'));
  await expect(create).toHaveCSS('transition-property', 'none');
  await create.click();
  const dialog = page.getByRole('dialog', { name: '新建项目', exact: true });
  await expect(dialog).toBeVisible();
  const field = dialog.getByRole('textbox').first();
  await field.fill('真实Lab组合 中文草稿');
  await expect(field).toHaveValue('真实Lab组合 中文草稿');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(create).toBeFocused();
});
