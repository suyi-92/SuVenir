import path from 'node:path';
import {expect,test} from '@playwright/test';
const fixture=`/@fs/${path.resolve('tests/visual-fixtures/modeless-dialog.html').replaceAll('\\','/')}`;
for(const theme of ['light','dark'])test.describe(theme,()=>{
 test.beforeEach(async({page})=>{await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await page.goto(fixture);});
 test('nonmodal tool keeps main controls usable, drafts intact and Escape local to owned focus',async({page})=>{
  const opener=page.getByRole('button',{name:'打开参数工具',exact:true});await opener.click();const tool=page.getByRole('dialog',{name:'参数工具',exact:true});
  await expect(tool).toHaveAttribute('aria-modal','false');await expect(page.locator('.ui-dialog-overlay')).toHaveCount(0);await expect(page.locator('body')).not.toHaveCSS('pointer-events','none');await expect(page.locator('body')).not.toHaveAttribute('data-scroll-locked');
  const input=tool.getByRole('textbox',{name:'线程数'});await input.fill('12');const run=page.getByRole('button',{name:'开始求解',exact:true});await run.click();
  await expect(page.getByLabel('求解次数')).toHaveText('1');await expect(tool).toBeVisible();await expect(input).toHaveValue('12');await expect(run).toBeFocused();
  await page.keyboard.press('Escape');await expect(tool).toBeVisible();await expect(run).toBeFocused();
  await input.focus();await page.keyboard.press('Escape');await expect(tool).toHaveCount(0);await expect(opener).toBeFocused();
 });
 test('nonmodal close from background never steals its new focus and reopening resets position',async({page})=>{
  await page.getByRole('button',{name:'打开参数工具',exact:true}).click();const tool=page.getByRole('dialog',{name:'参数工具',exact:true});
  await tool.evaluate(async node=>{await Promise.all(node.getAnimations().map(animation=>animation.finished.catch(()=>{})));});
  const header=tool.locator('header'),initial=(await tool.boundingBox())!,handle=(await header.boundingBox())!;
  await page.mouse.move(handle.x+70,handle.y+18);await page.mouse.down();await page.mouse.move(handle.x+180,handle.y+50,{steps:8});await page.mouse.up();
  await expect.poll(async()=>Math.abs((await tool.boundingBox())!.x-initial.x)).toBeGreaterThan(30);
  const closer=page.getByRole('button',{name:'主区关闭工具',exact:true});await closer.click();await expect(tool).toHaveCount(0);await expect(closer).toBeFocused();
  await page.getByRole('button',{name:'打开参数工具',exact:true}).click();await expect(tool).toBeVisible();await expect.poll(async()=>Math.abs((await tool.boundingBox())!.x-initial.x)).toBeLessThanOrEqual(1);
 });
 test('nonmodal Select and menu preserve layered Escape and a real modal still owns its focus',async({page})=>{
  await page.getByRole('button',{name:'打开参数工具',exact:true}).click();const tool=page.getByRole('dialog',{name:'参数工具',exact:true});
  const select=tool.getByRole('combobox',{name:'输入方式',exact:true});await select.click();await expect(page.getByRole('listbox')).toBeVisible();await page.keyboard.press('Escape');await expect(page.getByRole('listbox')).toHaveCount(0);await expect(tool).toBeVisible();
  await tool.getByRole('button',{name:'参数操作',exact:true}).click();await page.getByRole('menuitem',{name:'参数检查',exact:true}).click();const confirm=page.getByRole('dialog',{name:'参数确认',exact:true});
  await expect(confirm).toHaveAttribute('aria-modal','true');await expect(confirm.getByRole('textbox')).toBeFocused();await page.keyboard.press('Escape');await expect(confirm).toHaveCount(0);await expect(tool).toBeVisible();
  await expect(tool.getByRole('button',{name:'参数操作',exact:true})).toBeFocused();
 });
 test('modal parent keeps its boundary when a nested child requests nonmodal mode',async({page})=>{
  await page.getByRole('button',{name:'打开模态父层',exact:true}).click();const parent=page.getByRole('dialog',{name:'模态父层',exact:true});
  await parent.getByRole('button',{name:'打开嵌套工具'}).click();const child=page.getByRole('dialog',{name:'父层内工具',exact:true});await expect(child).toHaveAttribute('aria-modal','true');
  await expect(child.getByRole('textbox')).toBeFocused();await page.keyboard.press('Tab');expect(await child.evaluate(node=>node.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Escape');await expect(child).toHaveCount(0);await expect(parent).toBeVisible();await expect(parent.getByRole('button',{name:'打开嵌套工具'})).toBeFocused();
 });
});
