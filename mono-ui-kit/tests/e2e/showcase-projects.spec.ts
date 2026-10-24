import {test,expect,type Page} from '@playwright/test';

async function enter(page:Page){await page.goto('/');await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'界面模板',exact:true}).click();await expect(page.getByRole('region',{name:'项目工作台场景',exact:true})).toBeVisible();}
const scene=(page:Page)=>page.getByRole('region',{name:'项目工作台场景',exact:true});
const more=(page:Page,name:string)=>scene(page).getByRole('button',{name:`更多操作：${name}`,exact:true});

for(const theme of ['light','dark'] as const){
 test(`showcase workbench filters, sorts, checks, changes columns and opens real overlays / ${theme}`,async({page})=>{
  await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await enter(page);const workbench=scene(page);
  await expect(workbench.locator('tbody tr')).toHaveCount(5);await expect(workbench.getByText('第 1 / 6 页',{exact:true})).toBeVisible();
  const checkbox=workbench.getByRole('checkbox',{name:'选择 设计资源工作台',exact:true});await checkbox.check();await expect(workbench.getByRole('checkbox',{name:'全选当前可选行'})).toHaveAttribute('aria-checked','mixed');
  await workbench.getByRole('button',{name:'设计资源工作台',exact:true}).click();await expect(checkbox).toBeChecked();await expect(workbench.getByRole('heading',{name:'设计资源工作台',exact:true})).toBeVisible();
  await workbench.getByRole('button',{name:'下一页',exact:true}).click();await expect(workbench.getByText('已选 0 项',{exact:true})).toBeVisible();await expect(workbench.getByText('第 2 / 6 页',{exact:true})).toBeVisible();
  await workbench.getByRole('button',{name:'项目名称，升序排序',exact:true}).click();await expect(workbench.getByText('第 1 / 6 页',{exact:true})).toBeVisible();await expect(workbench.locator('th[aria-sort="ascending"]')).toHaveCount(1);
  await workbench.getByRole('button',{name:'项目名称，降序排序',exact:true}).click();await expect(workbench.locator('th[aria-sort="descending"]')).toHaveCount(1);await workbench.getByRole('button',{name:'项目名称，清除排序',exact:true}).click();await expect(workbench.locator('th[aria-sort]')).toHaveCount(0);
  await workbench.getByRole('button',{name:'显示列',exact:true}).click();const popover=page.getByRole('dialog',{name:'演示显示列',exact:true});await popover.getByRole('checkbox',{name:'状态',exact:true}).uncheck();await expect(popover).toBeVisible();await page.keyboard.press('Escape');await expect(workbench.getByRole('columnheader',{name:'状态',exact:true})).toHaveCount(0);
  await workbench.getByRole('searchbox',{name:'搜索演示项目',exact:true}).fill('没有这条记录');await expect(workbench.getByText('没有匹配的演示项目',{exact:true})).toBeVisible();await expect(workbench.getByText('暂无数据',{exact:true})).toBeVisible();await workbench.getByRole('button',{name:'清空筛选',exact:true}).click();await expect(workbench.locator('tbody tr')).toHaveCount(5);
  await more(page,'设计资源工作台').focus();await page.keyboard.press('Enter');await page.getByRole('menuitem',{name:'查看详情',exact:true}).click();await expect(workbench.getByRole('heading',{name:'设计资源工作台',exact:true})).toBeVisible();
  await workbench.getByRole('button',{name:'居中查看',exact:true}).click();let detail=page.getByRole('dialog',{name:'设计资源工作台',exact:true});await expect(detail).toHaveAttribute('data-placement','center');await page.keyboard.press('Escape');await expect(workbench.getByRole('button',{name:'居中查看',exact:true})).toBeFocused();
  await workbench.getByRole('button',{name:'侧层查看',exact:true}).click();detail=page.getByRole('dialog',{name:'设计资源工作台',exact:true});await expect(detail).toHaveAttribute('data-placement','side');await detail.getByRole('button',{name:'关闭',exact:true}).click();
  const name=workbench.getByRole('button',{name:'设计资源工作台',exact:true});await name.focus();await page.keyboard.press('Shift+F10');await expect(page.getByRole('menu')).toBeVisible();await page.getByRole('menuitem',{name:'删除项目',exact:true}).click();const confirmation=page.getByRole('alertdialog',{name:'删除这条演示项目？',exact:true});await expect(confirmation.getByRole('button',{name:'取消',exact:true})).toBeFocused();await confirmation.getByRole('button',{name:'取消',exact:true}).click();await expect(workbench.locator('tbody tr')).toHaveCount(5);
 });
}

test('showcase create/delete failures retain current values; busy, retry and reset stay in scene memory',async({page})=>{
 await page.addInitScript(()=>{localStorage.setItem('mono-records-v1','[]');localStorage.setItem('mono-preferences','{"workspace":"保留的工作区","compact":false,"showVersion":true}');});await enter(page);const workbench=scene(page);
 await workbench.getByRole('button',{name:'演示设置',exact:true}).click();await workbench.getByRole('checkbox',{name:'下一次创建或删除模拟失败',exact:true}).check();
 await workbench.getByRole('button',{name:'新建演示项目',exact:true}).click();const create=page.getByRole('dialog',{name:'新建演示项目',exact:true});await create.getByRole('button',{name:'创建演示项目',exact:true}).click();await expect(create.getByRole('textbox',{name:'演示项目名称',exact:true})).toBeFocused();await expect(create.getByText('请输入项目名称。',{exact:true})).toBeVisible();
 await create.getByRole('textbox',{name:'演示项目名称',exact:true}).fill('可重试的演示项目');await create.getByRole('button',{name:'创建演示项目',exact:true}).click();await expect(create.getByRole('button',{name:'取消',exact:true})).toBeDisabled();await expect(create.getByText('演示创建失败。字段已保留，请修改当前值后重试。',{exact:true})).toBeVisible();await expect(create.getByRole('textbox',{name:'演示项目名称',exact:true})).toHaveValue('可重试的演示项目');
 await create.getByRole('textbox',{name:'演示项目名称',exact:true}).fill('当前值重试的项目');await create.getByRole('button',{name:'创建演示项目',exact:true}).click();await expect(create).toHaveCount(0);await expect(workbench.getByRole('button',{name:'当前值重试的项目',exact:true})).toBeVisible();await expect(workbench.getByText('29 个内存样例',{exact:true})).toBeVisible();
 await workbench.getByRole('checkbox',{name:'下一次创建或删除模拟失败',exact:true}).check();await more(page,'当前值重试的项目').click();await page.getByRole('menuitem',{name:'删除项目',exact:true}).click();const confirmation=page.getByRole('alertdialog',{name:'删除这条演示项目？',exact:true});await confirmation.getByRole('button',{name:'确认删除演示项目',exact:true}).click();await expect(confirmation.getByRole('button',{name:'取消',exact:true})).toBeDisabled();await expect(confirmation.getByText('演示删除失败。记录仍保留，请再次确认重试。',{exact:true})).toBeVisible();await confirmation.getByRole('button',{name:'重试删除演示项目',exact:true}).click();await expect(confirmation).toHaveCount(0);await expect(workbench.getByText('28 个内存样例',{exact:true})).toBeVisible();
 expect(await page.evaluate(()=>({records:localStorage.getItem('mono-records-v1'),preferences:localStorage.getItem('mono-preferences')}))).toEqual({records:'[]',preferences:'{"workspace":"保留的工作区","compact":false,"showVersion":true}'});
 await page.getByRole('button',{name:'重置此场景',exact:true}).click();await expect(workbench.getByRole('heading',{name:'设计资源工作台',exact:true})).toBeVisible();await expect(workbench.getByText('仅本次演示内存状态',{exact:true})).toHaveCount(0);
});

test('a late project clipboard result cannot notify a new scene instance',async({page})=>{
 await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:()=>new Promise<void>(resolve=>{(window as any).finishShowcaseProjectCopy=resolve;})}}));await enter(page);
 await more(page,'设计资源工作台').click();await page.getByRole('menuitem',{name:'复制项目名称',exact:true}).click();await page.getByRole('button',{name:'重置此场景',exact:true}).click();await page.evaluate(()=>(window as any).finishShowcaseProjectCopy());await expect(page.locator('.ui-toast-message')).toHaveCount(0);await expect(scene(page).getByText('复制演示项目名称失败',{exact:true})).toHaveCount(0);
});

test('closing and reopening inline details preserve the table DOM, checking and keyboard focus',async({page})=>{
 await enter(page);const workbench=scene(page),name=workbench.getByRole('button',{name:'设计资源工作台',exact:true});
 const originalName=await name.elementHandle(),originalTable=await workbench.getByRole('table',{name:'项目列表',exact:true}).elementHandle();
 await workbench.getByRole('checkbox',{name:'选择 设计资源工作台',exact:true}).check();
 await workbench.getByRole('button',{name:'关闭详情',exact:true}).focus();await page.keyboard.press('Enter');
 await expect(name).toBeFocused();expect(await originalName!.evaluate(element=>element.isConnected)).toBe(true);expect(await originalTable!.evaluate(element=>element.isConnected)).toBe(true);
 await expect(workbench.getByRole('checkbox',{name:'选择 设计资源工作台',exact:true})).toBeChecked();await expect(workbench.getByText('未选择演示项目',{exact:true})).toBeVisible();
 await page.keyboard.press('Enter');await expect(workbench.getByRole('heading',{name:'设计资源工作台',exact:true})).toBeVisible();await expect(name).toBeFocused();expect(await originalName!.evaluate(element=>element.isConnected)).toBe(true);
 await workbench.getByRole('button',{name:'下一页',exact:true}).click();await workbench.getByRole('button',{name:'关闭详情',exact:true}).click();await expect(workbench.getByRole('searchbox',{name:'搜索演示项目',exact:true})).toBeFocused();
});
