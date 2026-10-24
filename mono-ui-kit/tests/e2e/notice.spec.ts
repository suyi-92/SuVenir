import {test,expect,type Page} from '@playwright/test';

const records=Array.from({length:12},(_,index)=>({id:`notice-${index+1}`,name:`Notice 项目${12-index}`,description:'隔离的 Notice 体验记录',kind:index%2?'效率工具':'桌面应用',status:'active',updated:'2026-10-23',version:'0.2.0'}));
const title='Notice / 页面提示体验';
const demo=(page:Page)=>page.locator('.ui-notice').filter({has:page.getByText(title,{exact:true})});
const trigger=(page:Page)=>page.getByRole('button',{name:'体验 Notice',exact:true});
const close=(page:Page)=>demo(page).getByRole('button',{name:'关闭 Notice 体验提示',exact:true});
const nav=(page:Page,name:string)=>page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:name==='所有项目'?/^所有项目/:name,exact:true});
async function seed(page:Page,theme='light'){
 await page.addInitScript(({theme,records})=>{
  localStorage.setItem('mono-theme',theme);
  localStorage.setItem('mono-records-v1',JSON.stringify(records));
  localStorage.setItem('notice-unrelated-data','保留原有内容');
 },{theme,records});
 await page.goto('/');await nav(page,'界面模板').click();
 await expect(trigger(page)).toBeVisible();
 await page.evaluate(()=>{
  Object.assign(window,{noticeStorageWrites:[] as string[]});
  const original=Storage.prototype.setItem;
  Storage.prototype.setItem=function(key,value){(window as typeof window & {noticeStorageWrites:string[]}).noticeStorageWrites.push(key);return original.call(this,key,value);};
 });
}
async function unchangedArchive(page:Page){
 expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('mono-records-v1')!))).toEqual(records);
 expect(await page.evaluate(()=>localStorage.getItem('notice-unrelated-data'))).toBe('保留原有内容');
}

for(const theme of ['light','dark'] as const){
 for(const width of [960,1280]){
  test(`Notice experience uses shared controls, manual dismissal and an unbordered category bar / ${theme} / ${width}`,async({page})=>{
   await page.setViewportSize({width,height:width===960?680:880});await seed(page,theme);
   await trigger(page).click();await expect(demo(page)).toHaveCount(1);await expect(demo(page)).toHaveAttribute('role','status');await expect(demo(page)).toHaveAttribute('data-tone','info');
   await expect(trigger(page)).toHaveClass(/\bui-button\b/);await expect(close(page)).toHaveClass(/\bui-button\b/);await expect(close(page)).toBeInViewport({ratio:1});
   expect(await demo(page).evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
   expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
   await trigger(page).click();await expect(demo(page)).toHaveCount(1);
   await close(page).click();await expect(demo(page)).toHaveCount(0);await expect(trigger(page)).toBeFocused();
   for(const [openKey,closeKey] of [['Enter','Space'],['Space','Enter']]){
    await trigger(page).press(openKey);await expect(demo(page)).toBeVisible();
    await close(page).press(closeKey);await expect(demo(page)).toHaveCount(0);await expect(trigger(page)).toBeFocused();
   }
   await nav(page,'组件实验室').click();
   await expect(page.locator('.lab-component-index')).toHaveCSS('border-bottom-width','0px');
   const categories=page.getByRole('navigation',{name:'组件分类'});await expect(categories).toHaveClass(/\bui-tabs\b/);
   const selected=categories.getByRole('button',{name:'按钮',exact:true});await expect(selected).toHaveAttribute('aria-pressed','true');
   const underline=await selected.evaluate(el=>{const style=getComputedStyle(el,'::after');return {height:parseFloat(style.height),color:style.backgroundColor,text:getComputedStyle(el).color};});
   expect(underline.height).toBeGreaterThan(0);expect(underline.color).toBe(underline.text);expect(underline.color).not.toBe('rgba(0, 0, 0, 0)');
   await unchangedArchive(page);expect(await page.evaluate(()=>(window as typeof window & {noticeStorageWrites:string[]}).noticeStorageWrites)).toEqual([]);
  });
 }
}

test('Notice stays until manually dismissed across elapsed time, page actions and navigation without archive writes',async({page})=>{
 await page.clock.install({time:new Date('2026-10-23T12:00:00Z')});await page.clock.pauseAt(new Date('2026-10-23T12:00:01Z'));await seed(page);
 await trigger(page).click();await page.mouse.move(1,1);await page.clock.runFor(6001);await expect(demo(page)).toBeVisible();
 await page.keyboard.press('Escape');await expect(demo(page)).toBeVisible();
 await nav(page,'所有项目').click();await page.getByRole('heading',{name:'所有项目',exact:true}).click();
 await page.locator('thead').getByRole('button',{name:/^项目名称，/}).click();
 const pager=page.getByRole('navigation',{name:'项目分页',exact:true});await pager.getByRole('button',{name:'下一页',exact:true}).click();
 await page.getByRole('searchbox',{name:'搜索项目'}).fill('项目1');
 await page.getByRole('combobox',{name:'项目类型',exact:true}).click();await page.getByRole('option',{name:'桌面应用',exact:true}).click();
 await nav(page,'组件实验室').click();await nav(page,'界面模板').click();await expect(demo(page)).toBeVisible();
 await page.clock.runFor(30000);await expect(demo(page)).toBeVisible();await close(page).click();await expect(demo(page)).toHaveCount(0);await expect(trigger(page)).toBeFocused();
 await nav(page,'组件实验室').click();await nav(page,'界面模板').click();await expect(demo(page)).toHaveCount(0);
 await trigger(page).click();await expect(demo(page)).toHaveCount(1);
 await unchangedArchive(page);expect(await page.evaluate(()=>(window as typeof window & {noticeStorageWrites:string[]}).noticeStorageWrites)).toEqual([]);
});

test('Notice experience remains independent from a real failed-save notice and keeps the original archive',async({page})=>{
 await seed(page);await trigger(page).click();await nav(page,'所有项目').click();
 await page.evaluate(()=>{const original=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(key==='mono-records-v1')throw new DOMException('Injected quota failure','QuotaExceededError');return original.call(this,key,value);};});
 await page.locator('.ui-page-header').getByRole('button',{name:'新建项目',exact:true}).click();const dialog=page.getByRole('dialog',{name:'新建项目',exact:true});
 await dialog.getByRole('textbox',{name:'项目名称',exact:true}).fill('Notice 保存失败隔离记录');await dialog.getByRole('button',{name:'新建项目',exact:true}).click();await page.getByRole('button',{name:'返回所有项目',exact:true}).click();
 const warning=page.locator('.ui-notice').filter({has:page.getByText('项目变更尚未保存到此设备',{exact:true})});
 await expect(warning).toBeVisible();await expect(warning.getByRole('button',{name:'重试保存记录',exact:true})).toBeEnabled();await nav(page,'界面模板').click();await expect(demo(page)).toBeVisible();
 await close(page).click();await expect(demo(page)).toHaveCount(0);await expect(trigger(page)).toBeFocused();await nav(page,'所有项目').click();await expect(warning).toBeVisible();await nav(page,'界面模板').click();
 await trigger(page).click();await trigger(page).click();await expect(demo(page)).toHaveCount(1);await nav(page,'所有项目').click();await expect(warning).toBeVisible();
 await page.locator('thead').getByRole('button',{name:/^项目名称，/}).click();await nav(page,'组件实验室').click();await nav(page,'所有项目').click();
 await nav(page,'界面模板').click();await expect(demo(page)).toBeVisible();await nav(page,'所有项目').click();await expect(warning).toBeVisible();await unchangedArchive(page);
});

test('successful save Toast expires independently while the manually controlled Notice remains',async({page})=>{
 await page.clock.install({time:new Date('2026-10-23T12:00:00Z')});await page.clock.pauseAt(new Date('2026-10-23T12:00:01Z'));await seed(page);
 await trigger(page).click();await nav(page,'所有项目').click();
 await page.locator('.ui-page-header').getByRole('button',{name:'新建项目',exact:true}).click();const dialog=page.getByRole('dialog',{name:'新建项目',exact:true});
 const name='Notice 与 Toast 独立体验';await dialog.getByRole('textbox',{name:'项目名称',exact:true}).fill(name);await dialog.getByRole('button',{name:'新建项目',exact:true}).click();await nav(page,'界面模板').click();
 const saved=page.locator('.ui-toast').filter({hasText:'已保存到此设备的本地示例数据。'});
 await expect(saved).toBeVisible();await expect(demo(page)).toBeVisible();
 await page.mouse.move(1,1);await page.clock.runFor(6200);await expect(saved).toHaveCount(0);await expect(demo(page)).toBeVisible();
 await close(page).click();await expect(demo(page)).toHaveCount(0);await expect(trigger(page)).toBeFocused();
 await nav(page,'所有项目').click();await expect(page.getByRole('button',{name,exact:true})).toBeVisible();
 const stored=await page.evaluate(()=>JSON.parse(localStorage.getItem('mono-records-v1')!) as Array<{name:string}>);
 expect(stored).toHaveLength(records.length+1);expect(stored[0].name).toBe(name);expect(stored.slice(1)).toEqual(records);
 expect(await page.evaluate(()=>(window as typeof window & {noticeStorageWrites:string[]}).noticeStorageWrites)).toEqual(['mono-records-v1']);
 expect(await page.evaluate(()=>localStorage.getItem('notice-unrelated-data'))).toBe('保留原有内容');
});

test('component lab dismissible Notice preserves its controlled state between categories and retains static tone examples',async({page})=>{
 await page.clock.install({time:new Date('2026-10-23T12:00:00Z')});await page.clock.pauseAt(new Date('2026-10-23T12:00:01Z'));await seed(page);
 await nav(page,'组件实验室').click();const categories=page.getByRole('navigation',{name:'组件分类'});
 await categories.getByRole('button',{name:'状态与反馈',exact:true}).click();
 const lab=page.locator('#lab-feedback'),open=lab.getByRole('button',{name:'显示可关闭 Notice',exact:true});
 const sample=lab.locator('.ui-notice').filter({has:page.getByText('手动关闭示例',{exact:true})});
 const staticExamples=lab.locator('.ui-notice:not([role])');await expect(staticExamples).toHaveCount(5);
 await expect(staticExamples.locator('.ui-notice-title')).toHaveText(['普通提示','有新的说明','保存成功','还有未保存的更改','保存失败']);
 await open.click();await expect(sample).toHaveCount(1);await expect(sample).toHaveAttribute('role','status');
 await page.clock.runFor(30000);await expect(sample).toBeVisible();
 await categories.getByRole('button',{name:'按钮',exact:true}).click();await expect(sample).toHaveCount(0);
 await categories.getByRole('button',{name:'状态与反馈',exact:true}).click();await expect(sample).toBeVisible();await expect(staticExamples).toHaveCount(5);
 await sample.getByRole('button',{name:'关闭 Notice 示例',exact:true}).press('Space');await expect(sample).toHaveCount(0);await expect(open).toBeFocused();
 await open.press('Enter');await expect(sample).toHaveCount(1);await expect(staticExamples).toHaveCount(5);
 await unchangedArchive(page);expect(await page.evaluate(()=>(window as typeof window & {noticeStorageWrites:string[]}).noticeStorageWrites)).toEqual([]);
});
