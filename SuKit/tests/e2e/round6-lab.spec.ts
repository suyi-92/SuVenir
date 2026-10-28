import {expect,test,type Page} from '@playwright/test';

const nav=(page:Page,name:string)=>page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:name==='所有项目'?/^所有项目/:name,exact:name!=='所有项目'});
const category=(page:Page,name:string)=>page.getByRole('navigation',{name:'组件分类'}).getByRole('button',{name,exact:true});
const tabs=(page:Page)=>page.getByTestId('tabs-examples');
const tab=(page:Page,name:string)=>tabs(page).getByRole('tab',{name,exact:true});
const copies=(page:Page)=>tabs(page).getByRole('spinbutton',{name:'标签页份数',exact:true});
const configuration=(page:Page)=>tabs(page).getByRole('combobox',{name:'标签页配置',exact:true});
const confirmation=(page:Page)=>page.getByRole('alertdialog');
async function enter(page:Page,name='排列与分组'){await page.goto('/');await nav(page,'组件实验室').click();await category(page,name).click();}
async function freeze(page:Page){await page.clock.install({time:new Date('2026-10-23T12:00:00Z')});await page.clock.pauseAt(new Date('2026-10-23T12:00:01Z'));}
async function select(page:Page,label:string,name:string){await page.getByRole('combobox',{name:label,exact:true}).click();await page.getByRole('option',{name,exact:true}).click();}

test('Tabs Lab uses manual activation, controlled rejection and real current-panel FormData/required',async({page})=>{
 await enter(page);await tab(page,'参数').focus();await page.keyboard.press('ArrowRight');await expect(tab(page,'预览')).toBeFocused();await expect(tab(page,'参数')).toHaveAttribute('aria-selected','true');
 await page.keyboard.press('ArrowRight');await expect(tab(page,'说明')).toBeFocused();await page.keyboard.press('ArrowRight');await expect(tab(page,'参数')).toBeFocused();
 await tabs(page).getByRole('checkbox',{name:'拒绝内容标签页切换请求'}).click();await tab(page,'预览').click();await expect(tab(page,'预览')).toBeFocused();await expect(tab(page,'参数')).toHaveAttribute('aria-selected','true');await expect(copies(page)).toBeVisible();
 await expect(page.getByLabel('内容标签页最近请求',{exact:true})).toHaveText('已拒绝：preview');
 await tabs(page).getByRole('checkbox').click();await copies(page).fill('7');await tab(page,'预览').click();await expect(tab(page,'预览')).toBeFocused();await expect(copies(page)).toHaveCount(0);await expect(tabs(page).getByRole('tabpanel')).toContainText('份数：7');
 await tabs(page).getByRole('button',{name:'通过 requestSubmit 提交标签页'}).click();await expect(page.getByLabel('标签页 FormData',{exact:true})).toHaveText('[]');
 await tab(page,'参数').click();await expect(copies(page)).toHaveValue('7');await tabs(page).getByRole('button',{name:'清除标签页配置选择'}).click();
 await tabs(page).getByRole('button',{name:'通过 requestSubmit 提交标签页'}).click();await expect(configuration(page)).toBeFocused();await expect(page.getByLabel('标签页表单提交次数',{exact:true})).toHaveText('1');
 await configuration(page).click();await page.getByRole('option',{name:'简洁配置',exact:true}).click();await tabs(page).getByRole('button',{name:'提交当前标签页面板'}).click();
 await expect(page.getByLabel('标签页 FormData',{exact:true})).toHaveText('[["title","内容标签页示例"],["copies","7"],["configuration","compact"]]');
 await tab(page,'说明').click();await expect(tabs(page).getByRole('tabpanel')).toHaveAttribute('tabindex','0');
});

test('Tabs program switching discards uncommitted NumberField draft and cleans Combobox Portal/query, category timers',async({page})=>{
 await freeze(page);await enter(page);await tabs(page).getByRole('button',{name:'1 秒后程序切换到预览'}).click();await copies(page).fill('12');await page.clock.runFor(1100);
 await expect(copies(page)).toHaveCount(0);await expect(tab(page,'预览')).toBeFocused();await expect(page.getByLabel('标签页已接受值',{exact:true})).toContainText('"copies":3');
 await tab(page,'参数').click();await expect(copies(page)).toHaveValue('3');
 await tabs(page).getByRole('button',{name:'1 秒后程序切换到预览'}).click();await configuration(page).fill('完整');await expect(page.getByRole('listbox')).toBeVisible();await page.clock.runFor(1100);
 await expect(page.getByRole('listbox')).toHaveCount(0);await expect(tab(page,'预览')).toBeFocused();await tab(page,'参数').click();await expect(configuration(page)).toHaveValue('简洁配置');
 await tabs(page).getByRole('button',{name:'1 秒后程序切换到预览'}).click();await category(page,'按钮').click();await page.clock.runFor(2000);await category(page,'排列与分组').click();await expect(tab(page,'参数')).toHaveAttribute('aria-selected','true');
 await expect(page.locator('body')).not.toHaveCSS('pointer-events','none');
});

test('Confirm Lab synchronously claims rapid confirmation, keeps failure visible and closes only after successful retry',async({page})=>{
 await freeze(page);await enter(page,'提示与浮层');await page.getByRole('button',{name:'打开删除确认示例'}).click();const dialog=confirmation(page),confirm=dialog.getByRole('button',{name:'确认模拟删除',exact:true}),cancel=dialog.getByRole('button',{name:'取消',exact:true});
 await expect(cancel).toBeFocused();await confirm.dblclick();await page.keyboard.press('Enter');await expect(confirm).toBeDisabled();await expect(cancel).toBeDisabled();await expect(dialog.getByRole('status')).toHaveText('处理中…');
 await page.keyboard.press('Escape');await page.mouse.click(8,8);await expect(dialog).toBeVisible();await expect(page.getByLabel('确认组合执行次数',{exact:true})).toHaveText('1');
 expect(await dialog.evaluate(el=>el.contains(document.activeElement))).toBe(true);await page.clock.runFor(1300);await expect(dialog.getByRole('alert')).toHaveText('模拟失败：未执行任何真实操作。请重试或取消。');
 await page.clock.runFor(20000);await expect(dialog.getByRole('alert')).toBeVisible();await expect(confirm).toBeEnabled();await expect(cancel).toBeEnabled();
 await confirm.click();await expect(dialog.getByRole('alert')).toHaveCount(0);await page.clock.runFor(1300);await expect(dialog).toHaveCount(0);await page.clock.runFor(50);await expect(page.getByLabel('确认组合执行次数',{exact:true})).toHaveText('2');
 await expect(page.getByLabel('确认组合结果',{exact:true})).toContainText('模拟完成：模拟项目 A');await expect(page.getByRole('button',{name:'打开删除确认示例'})).toBeFocused();
});

test('Confirm Lab respects rejected closure, overlay protection and shortcut suppression',async({page})=>{
 await enter(page,'提示与浮层');await page.getByRole('checkbox',{name:'拒绝下一次模拟确认框关闭请求'}).click();await page.getByRole('button',{name:'打开普通确认示例'}).click();
 const dialog=confirmation(page);await expect(dialog.getByRole('button',{name:'取消',exact:true})).toBeFocused();await page.keyboard.press('Control+k');await expect(dialog).toBeVisible();await expect(page.getByRole('heading',{name:'组件实验室',exact:true,includeHidden:true})).toBeVisible();
 await page.mouse.click(8,8);await expect(dialog).toBeVisible();await dialog.getByRole('button',{name:'取消',exact:true}).click();await expect(dialog).toBeVisible();await expect(page.getByLabel('确认组合关闭请求',{exact:true})).toHaveText('已拒绝：关闭');
 await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);await expect(page.getByRole('button',{name:'打开普通确认示例'})).toBeFocused();await expect(page.locator('body')).not.toHaveCSS('pointer-events','none');
});

for(const external of ['0.3 秒后外部关闭','0.3 秒后改为目标 B']){
 test(`Confirm Lab ignores old result after ${external}`,async({page})=>{
  await freeze(page);await enter(page,'提示与浮层');await select(page,'异步期间外部操作',external);await page.getByRole('button',{name:'打开删除确认示例'}).click();await confirmation(page).getByRole('button',{name:'确认模拟删除',exact:true}).click();await page.clock.runFor(350);
  if(external.includes('目标 B')){await expect(confirmation(page)).toContainText('另一份模拟目标 B');await expect(confirmation(page).getByRole('button',{name:'取消',exact:true})).toBeFocused();}
  else await expect(confirmation(page)).toHaveCount(0);
  await page.clock.runFor(2000);await expect(page.getByLabel('确认组合执行次数',{exact:true})).toHaveText('1');await expect(page.getByLabel('确认组合结果',{exact:true})).toContainText('旧结果将被忽略');await expect(confirmation(page).getByRole('alert')).toHaveCount(0);
  if(external.includes('目标 B')){await expect(confirmation(page)).toBeVisible();await confirmation(page).getByRole('button',{name:'取消',exact:true}).click();}
  await expect(page.locator('body')).not.toHaveCSS('pointer-events','none');
 });
}

test('new Lab combinations preserve genuine record and preference archives; unmount invalidates pending confirmations',async({page})=>{
 await freeze(page);const preferences=JSON.stringify({workspace:'第六轮真实存档保护',compact:true,showVersion:false});const records=JSON.stringify([{id:'round6-protected',name:'保留的实际示例',description:'保持非空原文',kind:'桌面应用',status:'active',updated:'2026-10-23',version:'0.2.0'}]);
 await page.addInitScript(({preferences,records})=>{localStorage.setItem('mono-preferences',preferences);localStorage.setItem('mono-records-v1',records);(window as any).round6Writes=[];const original=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(key==='mono-preferences'||key==='mono-records-v1')(window as any).round6Writes.push(key);return original.call(this,key,value);};},{preferences,records});
 await enter(page);expect(await page.evaluate(()=>localStorage.getItem('mono-preferences'))).toBe(preferences);expect(preferences.length).toBeGreaterThan(0);
 await tabs(page).getByRole('textbox',{name:'标签页标题'}).fill('分类后保留的内容值');await copies(page).fill('8');await tab(page,'预览').click();await category(page,'提示与浮层').click();await page.getByRole('button',{name:'打开普通确认示例'}).click();await confirmation(page).getByRole('button',{name:'应用模拟方案',exact:true}).click();
 // A parent may navigate programmatically while busy; the Lab owns cleanup.
 await page.getByRole('navigation',{name:'组件分类',includeHidden:true}).getByRole('button',{name:'按钮',exact:true,includeHidden:true}).evaluate((element:HTMLButtonElement)=>element.click());await page.clock.runFor(3000);await category(page,'提示与浮层').click();
 await expect(confirmation(page)).toHaveCount(0);await expect(page.getByLabel('确认组合执行次数',{exact:true})).toHaveText('0');await expect(page.getByLabel('确认组合结果',{exact:true})).toHaveText('尚未执行模拟动作。');
 await category(page,'排列与分组').click();await expect(tab(page,'预览')).toHaveAttribute('aria-selected','true');await expect(tabs(page).getByRole('tabpanel')).toContainText('分类后保留的内容值');await tab(page,'参数').click();await expect(copies(page)).toHaveValue('8');
 expect(await page.evaluate(()=>({preferences:localStorage.getItem('mono-preferences'),records:localStorage.getItem('mono-records-v1'),writes:(window as any).round6Writes}))).toEqual({preferences,records,writes:[]});
 await nav(page,'所有项目').click();await nav(page,'组件实验室').click();await category(page,'排列与分组').click();await expect(copies(page)).toHaveValue('3');
});

for(const theme of ['light','dark'] as const){for(const width of [1280,960]){
 test(`round6 new combinations and representative pages fit / ${theme} / ${width}`,async({page})=>{
  await page.setViewportSize({width,height:width===960?680:880});await page.emulateMedia({reducedMotion:'reduce'});await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await page.goto('/');
  const check=async(name:string)=>{expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);expect(await page.locator('.ui-main').evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);if(process.env.MONO_ROUND06_VISUAL)await page.screenshot({path:`${process.env.MONO_ROUND06_VISUAL}/${theme}-${width}-${name}.png`});};
  await check('projects');await page.getByRole('button',{name:'Desktop Studio',exact:true}).click();await expect(page.getByRole('dialog',{name:'Desktop Studio',exact:true})).toBeVisible();await check('details');await page.keyboard.press('Escape');
  await nav(page,'设置').click();await check('settings');await nav(page,'所有项目').click();await page.getByRole('button',{name:'新建项目',exact:true}).click();await expect(page.getByRole('dialog',{name:'新建项目',exact:true})).toBeVisible();await check('create');await page.keyboard.press('Escape');
  await nav(page,'组件实验室').click();await category(page,'排列与分组').click();await tabs(page).getByRole('textbox',{name:'标签页标题'}).fill('用于核对较窄窗口的较长中文标题与ContinuousEnglishWordsWithoutAnyBreaksAndWithMoreText');await tab(page,'预览').click();await check('tabs');await tab(page,'说明').click();await check('instructions');
  await category(page,'提示与浮层').click();await page.getByRole('button',{name:'打开删除确认示例'}).click();await expect(confirmation(page).getByRole('button',{name:'取消',exact:true})).toBeFocused();await check('confirm');expect(await confirmation(page).evaluate(el=>parseFloat(getComputedStyle(el).animationDuration))).toBeLessThan(.01);await page.keyboard.press('Escape');await expect(page.locator('body')).not.toHaveCSS('pointer-events','none');
 });
}}
