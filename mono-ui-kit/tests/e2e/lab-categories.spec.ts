import {test,expect,type Page} from '@playwright/test';

const categories=[['buttons','按钮'],['fields','输入与搜索'],['selection','选择与切换'],['feedback','状态与反馈'],['overlays','提示与浮层'],['display','文字与图标'],['layout','排列与分组'],['data','数据展示']] as const;
const nav=(page:Page)=>page.getByRole('navigation',{name:'组件分类'});
const choose=(page:Page,name:string)=>nav(page).getByRole('button',{name,exact:true});
async function enter(page:Page){
 await page.goto('/');
 await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'组件实验室'}).click();
}

for(const theme of ['light','dark'] as const){
 for(const viewport of [{width:1280,height:880},{width:960,height:680}]){
  test(`categories mount one group, reset content scroll and keep shell stable / ${theme} / ${viewport.width}`,async({page})=>{
   await page.setViewportSize(viewport);await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await enter(page);
   const main=page.locator('.ui-main'),shell=page.getByRole('navigation',{name:'主导航'}),shellBox=await shell.boundingBox();
   await expect(choose(page,'按钮')).toHaveAttribute('aria-pressed','true');
   for(const [id,title] of categories){
    await choose(page,title).click();
    await expect(page.locator('.lab-section')).toHaveCount(1);
    await expect(page.locator('.lab-section')).toHaveAttribute('id',`lab-${id}`);
    await expect(nav(page).locator('[aria-pressed="true"]')).toHaveText(title);
    await expect(choose(page,title)).toHaveAttribute('data-variant','secondary');
    await expect(page.getByRole('region',{name:title,exact:true})).toBeVisible();
    await expect(choose(page,title)).toHaveAttribute('aria-controls','lab-category-content');
    await expect.poll(()=>main.evaluate(el=>el.scrollTop)).toBe(0);
    expect(await shell.boundingBox()).toEqual(shellBox);
    expect(await page.evaluate(()=>({x:scrollX,y:scrollY,overflow:document.documentElement.scrollWidth>innerWidth}))).toEqual({x:0,y:0,overflow:false});
    await main.evaluate(el=>{el.scrollTop=el.scrollHeight;});
   }
   // A long category followed immediately by a short one must not leave a pending scroll.
   await choose(page,'选择与切换').click();await main.evaluate(el=>{el.scrollTop=el.scrollHeight;});
   await choose(page,'输入与搜索').click();await choose(page,'文字与图标').click();
   await expect.poll(()=>main.evaluate(el=>el.scrollTop)).toBe(0);
   await expect(page.locator('.lab-section')).toHaveAttribute('id','lab-display');
  });
 }
}

test('category buttons work with Tab, Enter and Space; controlled values persist while temporary feedback clears',async({page})=>{
 await enter(page);await page.getByRole('textbox',{name:'文字',exact:true}).fill('保留的按钮文字');
 await page.getByTestId('preview-text').click();await expect(page.locator('.ui-notice')).toContainText('预览按钮已触发');
 await choose(page,'按钮').focus();await page.keyboard.press('Tab');await expect(choose(page,'输入与搜索')).toBeFocused();
 await page.keyboard.press('Enter');await expect(page.locator('.lab-section')).toHaveAttribute('id','lab-fields');await expect(choose(page,'输入与搜索')).toBeFocused();
 await expect(page.locator('.ui-notice')).toHaveCount(0);
 await page.getByRole('searchbox',{name:'搜索示例'}).fill('保留的搜索');
 await choose(page,'输入与搜索').focus();await page.keyboard.press('Tab');await expect(choose(page,'选择与切换')).toBeFocused();
 await page.keyboard.press('Space');await expect(choose(page,'选择与切换')).toHaveAttribute('aria-pressed','true');await expect(choose(page,'选择与切换')).toBeFocused();
 await choose(page,'按钮').click();await expect(page.getByTestId('preview-text')).toHaveText('保留的按钮文字');await expect(page.locator('.ui-notice')).toHaveCount(0);
 await choose(page,'输入与搜索').click();await expect(page.getByRole('searchbox',{name:'搜索示例'})).toHaveValue('保留的搜索');
});

test('leaving feedback cancels tasks and clears only its demo notifications, including deduplicated Toasts',async({page})=>{
 await page.clock.install({time:new Date('2026-10-23T10:00:00Z')});await page.clock.pauseAt(new Date('2026-10-23T10:00:01Z'));
 await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:()=>Promise.resolve()}}));
 await page.goto('/');await page.getByRole('button',{name:'更多操作：Desktop Studio',exact:true}).click();await page.getByRole('menuitem',{name:'复制项目名称'}).click();
 const business=page.locator('.ui-toast').filter({hasText:'已复制项目名称：Desktop Studio'});await expect(business).toBeVisible();
 await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'组件实验室'}).click();await choose(page,'状态与反馈').click();
 await page.getByRole('button',{name:'发送示例通知',exact:true}).click();await page.getByRole('button',{name:'发送长中文通知',exact:true}).click();
 for(let i=0;i<4;i++)await page.getByRole('button',{name:'发送示例通知',exact:true}).click();
 await choose(page,'按钮').click();await expect(page.locator('.ui-toast')).toHaveCount(1);await expect(business).toBeVisible();
 await choose(page,'状态与反馈').click();await page.getByRole('button',{name:'开始模拟任务',exact:true}).click();await page.clock.runFor(1500);
 await expect(page.getByRole('progressbar',{name:'模拟任务进度'})).toHaveAttribute('aria-valuenow','20');
 await choose(page,'数据展示').click();await page.clock.runFor(10000);await expect(page.locator('.ui-toast')).toHaveCount(0);
 await choose(page,'状态与反馈').click();await expect(page.getByRole('button',{name:'开始模拟任务',exact:true})).toBeVisible();await expect(page.getByRole('progressbar',{name:'模拟任务进度'})).toHaveCount(0);
 await page.getByRole('button',{name:'开始模拟任务',exact:true}).click();await page.clock.runFor(3900);await expect(page.locator('.ui-toast')).toContainText('模拟任务已完成');
 await choose(page,'文字与图标').click();await expect(page.locator('.ui-toast')).toHaveCount(0);
});

test('closing overlays then switching categories leaves no stale layer, lock or focus target',async({page})=>{
 await enter(page);await choose(page,'提示与浮层').click();const trigger=page.getByRole('button',{name:'打开弹窗',exact:true});await trigger.click();
 await expect(page.getByRole('dialog',{name:'操作弹窗'})).toBeVisible();await page.keyboard.press('Escape');await expect(trigger).toBeFocused();
 await choose(page,'选择与切换').click();const select=page.getByRole('combobox',{name:'空值类型',exact:true});await select.click();await page.keyboard.press('Escape');await expect(select).toBeFocused();
 await choose(page,'数据展示').click();await choose(page,'提示与浮层').click();
 await expect(page.getByRole('dialog')).toHaveCount(0);await expect(page.getByRole('listbox')).toHaveCount(0);
 await expect(page.locator('body')).not.toHaveCSS('pointer-events','none');await expect(choose(page,'提示与浮层')).toBeFocused();
 await trigger.click();await expect(page.getByRole('textbox',{name:'示例名称',exact:true})).toBeFocused();
});
