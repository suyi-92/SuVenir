import {expect, test, type Page} from '@playwright/test';

const problems = new WeakMap<Page, string[]>();
test.beforeEach(async ({page, baseURL}) => {
  const errors: string[] = [];
  problems.set(page, errors);
  page.on('pageerror', e => errors.push(e.message));
  page.on('dialog', dialog => {
    if (dialog.type() !== 'beforeunload') errors.push(dialog.message());
    return dialog.accept();
  });
  page.on('console', msg => {if (msg.type() === 'error') errors.push(msg.text());});
  await page.route('**/*', route => {
    if (new URL(route.request().url()).origin === baseURL) return route.continue();
    errors.push('页面请求了外部资源');
    return route.abort();
  });
});
test.afterEach(({page}) => {expect(problems.get(page)).toEqual([]);});

async function open(page: Page, scene = 'default') {
  await page.goto(scene === 'default' ? '/' : '/?fixture=' + scene);
  await expect(page.getByRole('heading', {name: 'WLAN 守护'})).toBeVisible();
  await expect(page.locator('.service-status-pill')).toHaveCount(1);
}
const button = (page: Page, name: string) => page.getByRole('button', {name, exact: true});
const box = (page: Page, name: string) => page.getByRole('checkbox', {name, exact: true});
const notice = (page: Page) => page.locator('.workspace-notice');

async function choose(page: Page, name: string, option: RegExp) {
  await page.getByRole('combobox', {name, exact: true}).click();
  await page.getByRole('option', {name: option}).click();
}

export {test, expect, button, box, notice, open, choose, type Page};
