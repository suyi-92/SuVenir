import {test,expect} from '@playwright/test';
test.beforeEach(async({page})=>{await page.goto('/');});
test('search, filtering and same-layout dark theme',async({page})=>{
 await expect(page.locator('tbody tr')).toHaveCount(7);
 await page.getByRole('searchbox',{name:'搜索项目'}).fill('文件');await expect(page.locator('tbody tr')).toHaveCount(1);
 await page.getByRole('button',{name:'切换深色模式'}).click();await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
});
test('create validation and persistent sample record',async({page})=>{
 await page.getByRole('button',{name:'新建项目',exact:true}).click();const dialog=page.getByRole('dialog');
 await dialog.getByRole('button',{name:'新建项目',exact:true}).click();await expect(dialog.getByText('请输入项目名称。')).toBeVisible();
 await dialog.getByLabel('项目名称',{exact:true}).fill('测试项目');await dialog.getByRole('button',{name:'新建项目',exact:true}).click();await page.getByRole('button',{name:'返回所有项目',exact:true}).click();await expect(page.locator('tbody tr')).toHaveCount(8);
 await page.reload();await expect(page.getByRole('button',{name:'测试项目',exact:true})).toBeVisible();
});
test('Escape closes modal and focus stays in the dialog',async({page})=>{
 const trigger=page.getByRole('button',{name:'新建项目',exact:true});await trigger.click();
 await expect(page.getByRole('dialog').getByLabel('项目名称',{exact:true})).toBeFocused();
 for(let i=0;i<12;i++){await page.keyboard.press('Tab');expect(await page.getByRole('dialog').evaluate(dialog=>dialog.contains(document.activeElement))).toBe(true);}
 await page.keyboard.press('Escape');await expect(page.getByRole('dialog')).not.toBeVisible();await expect(trigger).toBeFocused();
 await trigger.click();await expect(page.getByRole('dialog').getByLabel('项目名称',{exact:true})).toBeFocused();
 await page.keyboard.press('Escape');await expect(trigger).toBeFocused();
});
test('authored buttons and primitive selection triggers have explicit shared ownership',async({page})=>{
 // Semantic selection triggers come from Radix inside shared controls; authored actions use Button.
 expect(await page.locator('button').evaluateAll(buttons=>buttons.every(button=>button.matches('.ui-button, .ui-select[data-ui-primitive="select-trigger"][role="combobox"], .ui-checkbox[data-ui-primitive="checkbox"][role="checkbox"]')))).toBe(true);
 // Project type and page size both use the shared SelectField primitive.
 await expect(page.locator('button[role="combobox"][data-ui-primitive="select-trigger"]')).toHaveCount(2);
 await expect(page.getByRole('combobox',{name:'项目类型',exact:true})).toHaveAttribute('data-ui-primitive','select-trigger');
 await expect(page.getByRole('navigation',{name:'项目分页',exact:true}).getByRole('combobox',{name:'每页数量',exact:true})).toHaveAttribute('data-ui-primitive','select-trigger');
});
test('settings persist and affect other screens',async({page})=>{
 await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'设置',exact:true}).click();
 await page.getByLabel('工作区名称').fill('我的工作区');await page.getByRole('switch',{name:'紧凑列表'}).check();await page.getByRole('button',{name:'保存更改',exact:true}).first().click();
 await page.reload();await expect(page.getByText('我的工作区',{exact:true})).toBeVisible();await expect(page.locator('[data-list-density]')).toHaveAttribute('data-list-density','compact');
});
test('no document overflow at the desktop minimum width',async({page})=>{
 await page.setViewportSize({width:960,height:720});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
test('long workspace names stay inside the sidebar in both themes',async({page})=>{
 await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'设置',exact:true}).click();
 await page.getByLabel('工作区名称').fill('W'.repeat(30));await page.getByRole('button',{name:'保存更改',exact:true}).first().click();
 for(const theme of ['light','dark']){
  if(theme==='dark')await page.getByRole('button',{name:'切换深色模式'}).click();
  expect(await page.locator('.ui-workspace').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
 }
});
test('long project names and descriptions stay inside the detail panel',async({page})=>{
 const name='W'.repeat(40),description='W'.repeat(200);
 await page.getByRole('button',{name:'新建项目',exact:true}).click();const dialog=page.getByRole('dialog');
 await dialog.getByLabel('项目名称',{exact:true}).fill(name);await dialog.getByLabel('描述（可选）').fill(description);
 await dialog.getByRole('button',{name:'新建项目',exact:true}).click();await page.getByRole('button',{name:'返回所有项目',exact:true}).click();await page.getByRole('button',{name,exact:true}).click();
 for(const theme of ['light','dark']){
  if(theme==='dark'){await page.evaluate(()=>localStorage.setItem('mono-theme','dark'));await page.reload();await page.getByRole('button',{name,exact:true}).click();}
  expect(await page.locator('.ui-dialog[data-placement=side]').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 }
});
