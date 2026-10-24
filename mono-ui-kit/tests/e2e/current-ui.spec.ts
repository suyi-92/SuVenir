import {test,expect} from '@playwright/test';
for(const theme of ['light','dark'] as const){
 test.describe(`current UI / ${theme}`,()=>{
  test.beforeEach(async({page})=>{await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await page.goto('/');});
  test('drawer preserves list columns and remains visible at the desktop minimum',async({page})=>{
   for(const width of [1280,960]){
    await page.setViewportSize({width,height:680});
    const columns=await page.locator('thead th').count();
    const trigger=page.getByRole('button',{name:'Desktop Studio',exact:true});await trigger.click();
    const drawer=page.locator('.ui-dialog[data-placement=side]');await expect(drawer).toBeVisible();
    expect(await page.locator('thead th').count()).toBe(columns);
    await expect(page.locator('tbody tr[data-selected]')).toHaveCount(1);
    const bounds=await drawer.boundingBox();expect(bounds!.y).toBeGreaterThanOrEqual(0);expect(bounds!.y+bounds!.height).toBeLessThanOrEqual(681);
    const badge=await drawer.locator('.ui-badge').boundingBox();expect(badge!.width).toBeLessThan(bounds!.width/2);
    await page.keyboard.press('Escape');await expect(drawer).not.toBeVisible();await expect(trigger).toBeFocused();
   }
  });
  test('nested deletion cancellation returns to the existing detail',async({page})=>{
   await page.getByRole('button',{name:'Desktop Studio',exact:true}).click();
   const drawer=page.locator('.ui-dialog[data-placement=side]');await drawer.getByRole('button',{name:'删除项目'}).click();
   const confirmation=page.getByRole('alertdialog',{name:'删除这个项目？'});await expect(confirmation).toBeVisible();
   await confirmation.getByRole('button',{name:'取消',exact:true}).click();await expect(confirmation).not.toBeVisible();await expect(drawer).toBeVisible();await expect(drawer.getByRole('button',{name:'删除项目'})).toBeFocused();
  });
  test('single save action and explicit dirty state',async({page})=>{
   await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'设置',exact:true}).click();
   const save=page.getByRole('button',{name:'保存更改',exact:true});await expect(save).toHaveCount(1);await expect(save).toBeDisabled();
   await page.getByLabel('工作区名称',{exact:true}).fill('测试工作区');await expect(save).toBeEnabled();await save.click();await expect(save).toBeDisabled();
  });
  test('drawer returns focus to a scrolled row and keeps its actions reachable',async({page})=>{
   await page.setViewportSize({width:960,height:680});
   const trigger=page.locator('tbody .ui-item-copy button').last();await trigger.click();
   const drawer=page.locator('.ui-dialog[data-placement=side]');
   await expect(drawer).toBeVisible();await expect(drawer.getByRole('button',{name:'删除项目',exact:true})).toBeInViewport();
   await expect(drawer.getByRole('button',{name:'关闭',exact:true})).toBeInViewport();
   for(let i=0;i<8;i++){await page.keyboard.press('Tab');expect(await drawer.evaluate(el=>el.contains(document.activeElement))).toBe(true);}
   await page.keyboard.press('Escape');await expect(trigger).toBeFocused();await expect(trigger).toBeInViewport();
   expect(await page.locator('.ui-main').evaluate(el=>el.scrollHeight>el.clientHeight)).toBe(true);
   expect(await page.evaluate(()=>document.documentElement.scrollHeight<=innerHeight)).toBe(true);
  });
  test('nested confirmation traps focus, ignores overlay and closes before the detail on Escape',async({page})=>{
   const trigger=page.getByRole('button',{name:'Desktop Studio',exact:true});await trigger.click();
   const drawer=page.locator('.ui-dialog[data-placement=side]'),remove=drawer.getByRole('button',{name:'删除项目',exact:true});
   await remove.click();const confirmation=page.getByRole('alertdialog',{name:'删除这个项目？',exact:true});
   await expect(confirmation).toBeVisible();
   for(let i=0;i<9;i++){expect(await confirmation.evaluate(el=>el.contains(document.activeElement))).toBe(true);await page.keyboard.press('Tab');}
   await page.keyboard.press('Escape');await expect(confirmation).not.toBeVisible();await expect(drawer).toBeVisible();await expect(remove).toBeFocused();
   await remove.click();await expect(confirmation).toBeVisible();await page.mouse.click(8,8);
   await expect(confirmation).toBeVisible();await expect(drawer).toBeVisible();expect(await confirmation.evaluate(el=>el.contains(document.activeElement))).toBe(true);
   await page.keyboard.press('Escape');await expect(confirmation).not.toBeVisible();await expect(remove).toBeFocused();
   await page.keyboard.press('Escape');await expect(drawer).not.toBeVisible();await expect(trigger).toBeFocused();
  });
  test('confirmed deletion closes both layers, restores usable focus and persists',async({page})=>{
   await page.getByRole('button',{name:'新建项目',exact:true}).click();const create=page.getByRole('dialog');
   const name='删除焦点回归';await create.getByLabel('项目名称',{exact:true}).fill(name);await create.getByRole('button',{name:'新建项目',exact:true}).click();await page.getByRole('button',{name:'返回所有项目',exact:true}).click();
   await page.getByRole('button',{name,exact:true}).click();await page.getByRole('dialog').getByRole('button',{name:'删除项目',exact:true}).click();
   await page.getByRole('alertdialog',{name:'删除这个项目？',exact:true}).getByRole('button',{name:'确认删除',exact:true}).click();
   await expect(page.getByRole('alertdialog')).toHaveCount(0);await expect(page.getByRole('dialog')).toHaveCount(0);await expect(page.getByRole('button',{name,exact:true})).toHaveCount(0);
   await expect(page.getByRole('button',{name:'新建项目',exact:true})).toBeFocused();
   await expect(page.locator('.ui-toast-message')).toHaveText('已保存到此设备的本地示例数据。');await page.reload();await expect(page.locator('tbody tr')).toHaveCount(7);
   await expect(page.getByRole('button',{name,exact:true})).toHaveCount(0);
  });
  test('settings validation focuses the error and theme preview preserves the draft',async({page})=>{
   await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'设置',exact:true}).click();
   const field=page.getByLabel('工作区名称',{exact:true}),save=page.getByRole('button',{name:'保存更改',exact:true});
   await field.fill(' ');await save.click();await expect(field).toBeFocused();await expect(field).toHaveAttribute('aria-invalid','true');await expect(page.getByRole('alert')).toHaveText('请输入工作区名称。');
   await field.fill('主题切换保留草稿');await expect(page.getByRole('alert')).toHaveCount(0);
   await page.getByRole('group',{name:'界面主题'}).getByRole('button',{name:theme==='light'?'黑夜':'明亮',exact:true}).click();
   await expect(page.locator('html')).toHaveAttribute('data-theme',theme==='light'?'dark':'light');await expect(field).toHaveValue('主题切换保留草稿');await expect(save).toBeEnabled();
   await save.click();await expect(save).toBeDisabled();await page.reload();await expect(page.locator('.ui-workspace')).toContainText('主题切换保留草稿');
  });
  test('failed local settings save remains retryable and a successful retry persists',async({page})=>{
   await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'设置',exact:true}).click();
   await page.evaluate(()=>{sessionStorage.setItem('test-fail-preferences','1');const original=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(this===localStorage&&key==='mono-preferences'&&sessionStorage.getItem('test-fail-preferences'))throw new DOMException('Storage quota exceeded','QuotaExceededError');return original.call(this,key,value);};});
   const save=page.getByRole('button',{name:'保存更改',exact:true});await page.getByLabel('工作区名称',{exact:true}).fill('保存失败后重试');await save.click();
   await expect(page.getByRole('alert')).toHaveText('设置已应用，但本地保存失败。');await expect(save).toBeEnabled();await expect(page.locator('.ui-workspace')).toContainText('保存失败后重试');
   await page.evaluate(()=>sessionStorage.removeItem('test-fail-preferences'));await save.click();
   await expect(page.getByRole('alert')).toHaveCount(0);await expect(page.getByRole('status')).toHaveText('设置已保存，所有页面已应用。');await expect(save).toBeDisabled();
   await page.reload();await expect(page.locator('.ui-workspace')).toContainText('保存失败后重试');
  });
  test('search clear uses shared button and restores focus',async({page})=>{
   const input=page.getByRole('searchbox',{name:'搜索项目'});await input.fill('文件');await expect(page.locator('tbody tr')).toHaveCount(1);
   await page.getByRole('button',{name:'清除搜索'}).click();await expect(input).toBeFocused();await expect(page.locator('tbody tr')).toHaveCount(7);
  });
  test('long content stays in its own column',async({page})=>{
   await page.getByRole('button',{name:'新建项目',exact:true}).click();const form=page.getByRole('dialog');
   await form.getByLabel('项目名称',{exact:true}).fill('W'.repeat(40));await form.getByLabel('描述（可选）').fill('W'.repeat(200));await form.getByRole('button',{name:'新建项目',exact:true}).click();await page.getByRole('button',{name:'返回所有项目',exact:true}).click();
   for(const width of [1280,960]){await page.setViewportSize({width,height:680});expect(await page.locator('.ui-table-scroll').evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);}
  });
 });
}
