import {expect,test,type Page} from '@playwright/test';

const nav=(page:Page,name:string)=>page.getByRole('navigation',{name:'主导航'}).getByRole('button',name==='所有项目'?{name:/^所有项目(?: \d+)?$/}:{name,exact:true});
const category=(page:Page,name:string)=>page.getByRole('navigation',{name:'组件分类'}).getByRole('button',{name,exact:true});
const example=(page:Page)=>page.getByTestId('task-log-examples');
const action=(page:Page,name:string)=>example(page).getByRole('button',{name,exact:true});
const row=(page:Page,id:string)=>example(page).locator(`[data-task-id="${id}"]`);
const out=(page:Page,name:string)=>example(page).getByLabel(name,{exact:true});
const log=(page:Page)=>example(page).getByRole('region',{name:'当前尝试日志',exact:true});
const logs=(page:Page)=>log(page).locator('[data-log-id]');
const current=(page:Page)=>out(page,'当前日志尝试');
async function enter(page:Page){await page.emulateMedia({reducedMotion:'reduce'});await page.goto('/');await nav(page,'组件实验室').click();await category(page,'状态与反馈').click();await expect(example(page)).toBeVisible();}
async function freeze(page:Page){await page.clock.install({time:new Date('2026-10-24T04:00:00Z')});await page.clock.pauseAt(new Date('2026-10-24T04:00:01Z'));}
async function controls(page:Page){const control=page.getByTestId('task-log-controls');const trigger=control.getByRole('button',{name:'模拟结果与容量边界',exact:true});if(await trigger.getAttribute('aria-expanded')==='false')await trigger.click();}
async function view(page:Page,id:string){await row(page,id).getByRole('button',{name:'查看日志',exact:true}).click();}
async function filter(page:Page,level:string){await example(page).getByRole('combobox',{name:'日志级别筛选',exact:true}).click();await page.getByRole('option',{name:level,exact:true}).click();await expect(page.getByRole('listbox')).toHaveCount(0);await expect(example(page).getByRole('combobox',{name:'日志级别筛选',exact:true})).toHaveText(level);}
async function stubClipboard(page:Page){await page.evaluate(()=>{
 (window as any).round9Copies=[];
 Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:(text:string)=>new Promise<void>((resolve,reject)=>(window as any).round9Copies.push({text,resolve,reject}))}});
});}
async function resolveCopy(page:Page,index:number,reject=false){await page.evaluate(({index,reject})=>{const request=(window as any).round9Copies[index];if(reject)request.reject(new Error('simulated clipboard denial'));else request.resolve();},{index,reject});}

test('finite tasks keep separate pending/status, double-click cancellation is accepted once, and progress ticks do not announce',async({page})=>{
 await freeze(page);await enter(page);await action(page,'开始模拟批处理').click();await expect(row(page,'prepare')).toHaveAttribute('data-task-status','queued');
 await row(page,'waiting').getByRole('button',{name:'取消',exact:true}).dblclick();await expect(row(page,'waiting')).toHaveAttribute('data-task-status','queued');await expect(row(page,'waiting').getByRole('button',{name:'取消',exact:true})).toBeDisabled();await expect(row(page,'waiting').getByRole('button',{name:'查看日志',exact:true})).toBeEnabled();await expect(row(page,'waiting')).toBeFocused();
 await page.keyboard.press('Enter');await page.clock.runFor(850);await expect(row(page,'waiting')).toHaveAttribute('data-task-status','cancelled');await view(page,'waiting');await expect(logs(page)).toHaveCount(2);
 await view(page,'prepare');const announcement=await out(page,'批处理任务状态').textContent();await page.clock.runFor(1050);await expect(row(page,'prepare').getByRole('progressbar')).toHaveAttribute('aria-valuenow','40');await expect(out(page,'批处理任务状态')).toHaveText(announcement!);
 await page.clock.runFor(3200);await expect(row(page,'prepare')).toHaveAttribute('data-task-status','succeeded');await expect(row(page,'inspect')).toHaveAttribute('data-task-status','failed');await expect(row(page,'waiting')).toHaveAttribute('data-task-status','cancelled');
 await expect(example(page).getByRole('status')).toHaveCount(1);await expect(example(page).getByRole('alert')).toHaveCount(0);await expect(example(page).getByRole('list',{name:'模拟批处理任务',exact:true})).not.toHaveAttribute('aria-busy','true');await expect(log(page)).not.toHaveAttribute('aria-live');
});

test('cancel request failure remains persistent while its valid executor continues to completion',async({page})=>{
 await freeze(page);await enter(page);await controls(page);await example(page).getByRole('checkbox',{name:'模拟取消请求失败',exact:true}).check();await action(page,'开始模拟批处理').click();await row(page,'prepare').getByRole('button',{name:'取消',exact:true}).click();await page.clock.runFor(850);
 await expect(row(page,'prepare')).toHaveAttribute('data-task-status','running');await expect(row(page,'prepare')).toContainText('模拟取消请求失败；原有效执行继续');await expect(row(page,'prepare').getByRole('button',{name:'取消',exact:true})).toBeEnabled();
 await page.clock.runFor(500);await expect(row(page,'prepare').getByRole('progressbar')).toHaveAttribute('aria-valuenow','20');await expect(row(page,'prepare')).toContainText('模拟取消请求失败');await page.clock.runFor(2500);await expect(row(page,'prepare')).toHaveAttribute('data-task-status','succeeded');await expect(row(page,'prepare')).not.toContainText('模拟取消请求失败');
});

test('retry keeps the failed attempt/error/log until acceptance; rejected retry can be independently requested again',async({page})=>{
 await freeze(page);await enter(page);await action(page,'开始模拟批处理').click();await page.clock.runFor(2600);await view(page,'inspect');await controls(page);await example(page).getByRole('checkbox',{name:'模拟重试请求失败',exact:true}).check();
 const original=await logs(page).allTextContents();await row(page,'inspect').getByRole('button',{name:'重试',exact:true}).click();await expect(current(page)).toHaveText('1');await expect(row(page,'inspect')).toHaveAttribute('data-task-status','failed');await expect(row(page,'inspect')).toContainText('模拟内容检查失败');expect(await logs(page).allTextContents()).toEqual(original);
 await page.clock.runFor(850);await expect(row(page,'inspect')).toContainText('模拟重试请求失败');await expect(row(page,'inspect').getByRole('button',{name:'重试',exact:true})).toBeEnabled();expect(await logs(page).allTextContents()).toEqual(original);
 await example(page).getByRole('checkbox',{name:'模拟重试请求失败',exact:true}).uncheck();await row(page,'inspect').getByRole('button',{name:'重试',exact:true}).click();await expect(row(page,'inspect')).toContainText('模拟重试请求失败');await expect(current(page)).toHaveText('1');await page.clock.runFor(850);
 await expect(current(page)).toHaveText('2');await expect(logs(page)).toHaveCount(1);await expect(row(page,'inspect')).not.toContainText('模拟重试请求失败');await page.clock.runFor(3800);await expect(row(page,'inspect')).toHaveAttribute('data-task-status','succeeded');
});

test('a task finishing before delayed cancellation keeps its terminal result and clears obsolete pending',async({page})=>{
 await freeze(page);await enter(page);await action(page,'开始模拟批处理').click();await page.clock.runFor(3500);await row(page,'prepare').getByRole('button',{name:'取消',exact:true}).click();await expect(row(page,'prepare')).toHaveAttribute('data-task-status','running');await page.clock.runFor(250);await expect(row(page,'prepare')).toHaveAttribute('data-task-status','succeeded');await expect(row(page,'prepare').getByRole('button',{name:'取消',exact:true})).toHaveCount(0);await expect(row(page,'prepare')).toBeFocused();await page.clock.runFor(1500);await expect(row(page,'prepare')).toHaveAttribute('data-task-status','succeeded');await expect(row(page,'prepare')).not.toContainText('已取消');
});

test('category/page unmount and reset discard old execution, logs and copy state; returning has no orphan running task',async({page})=>{
 await freeze(page);await enter(page);await stubClipboard(page);await action(page,'开始模拟批处理').click();await page.clock.runFor(1350);await action(page,'复制筛选日志').click();await category(page,'按钮').click();await resolveCopy(page,0);await page.clock.runFor(5000);await expect(page.locator('.ui-toast')).toHaveCount(0);
 await category(page,'状态与反馈').click();await expect(action(page,'开始模拟批处理')).toBeVisible();await expect(example(page).locator('[data-task-status="running"]')).toHaveCount(0);await expect(current(page)).toHaveText('0');await expect(logs(page)).toHaveCount(0);
 await action(page,'开始模拟批处理').click();await page.clock.runFor(1350);await action(page,'重置模拟批处理').click();await page.clock.runFor(6000);await expect(example(page).locator('[data-task-status="queued"]')).toHaveCount(3);await expect(current(page)).toHaveText('0');await expect(logs(page)).toHaveCount(0);
 await action(page,'开始模拟批处理').click();await nav(page,'所有项目').click();await page.clock.runFor(5000);await nav(page,'组件实验室').click();await category(page,'状态与反馈').click();await expect(action(page,'开始模拟批处理')).toBeVisible();await expect(example(page).locator('[data-task-status="running"]')).toHaveCount(0);
});

test('500-entry capacity and filtering counts are separate; pure text is inert and explicit clear retains stream pause',async({page})=>{
 await enter(page);await controls(page);await action(page,'追加 520 条合成日志').click();await expect(logs(page)).toHaveCount(500);await expect(out(page,'筛选显示日志数')).toHaveText('当前筛选显示 500 条');await expect(out(page,'筛选未显示日志数')).toHaveText('因筛选未显示 0 条');await expect(out(page,'容量丢弃日志数')).toHaveText('容量已丢弃 20 条');
 await expect(log(page).locator('script')).toHaveCount(0);expect(await page.evaluate(()=>(window as any).shouldNotRun)).toBeUndefined();await expect(logs(page).first().locator('.ui-log-message')).toContainText('<script>window.shouldNotRun=true</script>');await expect(logs(page).first().locator('.ui-log-message')).toContainText('第二行保留换行。');
 await filter(page,'warning');const count=await logs(page).count();expect(count).toBeGreaterThan(50);expect(count).toBeLessThan(100);await expect(out(page,'筛选显示日志数')).toHaveText(`当前筛选显示 ${count} 条`);await expect(out(page,'筛选未显示日志数')).toHaveText(`因筛选未显示 ${500-count} 条`);await expect(out(page,'容量丢弃日志数')).toHaveText('容量已丢弃 20 条');
 await action(page,'暂停跟随').click();await action(page,'清空当前尝试日志').click();await expect(logs(page)).toHaveCount(0);await expect(action(page,'回到最新')).toBeVisible();expect(await log(page).evaluate(node=>node.scrollTop)).toBe(0);
 await action(page,'追加 520 条合成日志').click();await expect(action(page,'回到最新')).toBeVisible();expect(await log(page).evaluate(node=>node.scrollTop)).toBe(0);await expect(out(page,'容量丢弃日志数')).toHaveText('容量已丢弃 40 条');
});

test('clipboard uses a filtered retained snapshot, waits for success, preserves reading/focus and reports failure until a fresh retry',async({page})=>{
 await enter(page);await stubClipboard(page);await controls(page);await action(page,'追加 520 条合成日志').click();await filter(page,'warning');await action(page,'暂停跟随').click();await log(page).focus();await page.keyboard.press('Home');await expect.poll(()=>log(page).evaluate(node=>node.scrollTop)).toBe(0);
 const expected=await logs(page).evaluateAll(nodes=>nodes.map(node=>`${node.querySelector('.ui-log-metadata span')!.textContent} [warning] ${node.querySelector('.ui-log-message')!.textContent}`).join('\n'));
 const previous=await log(page).evaluate(node=>node.scrollTop),announcement=await out(page,'批处理任务状态').textContent();await action(page,'复制筛选日志').click();await expect(action(page,'复制筛选日志')).toBeFocused();await expect(page.locator('.ui-toast')).toHaveCount(0);expect(await page.evaluate(()=>(window as any).round9Copies[0].text)).toBe(expected);
 await resolveCopy(page,0,true);await expect(example(page).getByRole('alert')).toContainText('复制筛选日志失败');await expect(action(page,'重试复制筛选日志')).toBeFocused();expect(await log(page).evaluate(node=>node.scrollTop)).toBe(previous);await expect(out(page,'批处理任务状态')).toHaveText(announcement!);
 await action(page,'追加 520 条合成日志').click();await action(page,'重试复制筛选日志').click();const retry=await page.evaluate(()=>(window as any).round9Copies[1].text);expect(retry).not.toBe(expected);expect(retry).not.toContain('[debug]');expect(retry).not.toContain('[info]');expect(retry).toContain('[warning]');await expect(example(page).getByRole('alert')).toContainText('复制筛选日志失败');await expect(page.locator('.ui-toast')).toHaveCount(0);
 await resolveCopy(page,1);await expect(page.locator('.ui-toast-message')).toHaveText(`已复制当前筛选日志，共 ${await logs(page).count()} 条。`);await expect(example(page).getByRole('alert')).toHaveCount(0);await expect(action(page,'复制筛选日志')).toBeFocused();await expect(out(page,'批处理任务状态')).toHaveText(announcement!);
});

for(const reject of [false,true])test(`A → B → A invalidates old clipboard ${reject?'rejection':'success'} and finally while a newer request remains pending`,async({page})=>{
 await enter(page);await stubClipboard(page);await controls(page);await action(page,'追加 520 条合成日志').click();await action(page,'复制筛选日志').click();await view(page,'inspect');await view(page,'prepare');await action(page,'复制筛选日志').click();await resolveCopy(page,0,reject);
 await expect(action(page,'复制筛选日志')).toHaveAttribute('aria-disabled','true');await expect(example(page).getByRole('alert')).toHaveCount(0);await expect(page.locator('.ui-toast')).toHaveCount(0);await resolveCopy(page,1);await expect(action(page,'复制筛选日志')).not.toHaveAttribute('aria-disabled','true');await expect(page.locator('.ui-toast-message')).toHaveText('已复制当前筛选日志，共 500 条。');
});

for(const theme of ['light','dark'])test(`batch composition remains local during real resize, narrow reflow and external Dialog focus / ${theme}`,async({page})=>{
 await freeze(page);await page.emulateMedia({reducedMotion:'reduce'});await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await page.setViewportSize({width:960,height:680});await enter(page);await controls(page);await action(page,'追加 520 条合成日志').click();
 await log(page).evaluate(node=>node.setAttribute('data-retained-log','round9'));const handle=example(page).getByRole('separator',{name:'模拟任务主栏',exact:true});await handle.scrollIntoViewIfNeeded();const box=await handle.boundingBox();expect(box).not.toBeNull();await page.mouse.move(box!.x+box!.width/2,box!.y+25);await page.mouse.down();await page.mouse.move(box!.x+box!.width/2+35,box!.y+25,{steps:5});await page.mouse.up();expect(Number(await handle.getAttribute('aria-valuenow'))).toBeGreaterThan(42);await expect(log(page)).toHaveAttribute('data-retained-log','round9');
 await example(page).getByRole('checkbox',{name:'批处理使用 360px 窄容器',exact:true}).check();await expect(log(page)).toHaveAttribute('data-retained-log','round9');expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);expect(await page.locator('.ui-main').evaluate(node=>node.scrollWidth<=node.clientWidth+1)).toBe(true);
 await action(page,'开始模拟批处理').click();await action(page,'打开批处理说明弹窗').click();const dialog=page.getByRole('dialog',{name:'批处理说明弹窗',exact:true}),draft=dialog.getByRole('textbox',{name:'批处理说明草稿',exact:true});await draft.fill('后台任务更新保留的焦点');await page.clock.runFor(5000);await expect(draft).toBeFocused();await expect(draft).toHaveValue('后台任务更新保留的焦点');await expect(dialog).toBeVisible();await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);await page.clock.runFor(50);await expect(action(page,'打开批处理说明弹窗')).toBeFocused();await expect(page.locator('html')).toHaveAttribute('data-theme',theme);
});

test('batch task/log actions never write existing project or preference archives',async({page})=>{
 const preferences=JSON.stringify({workspace:'第九轮原文保护',compact:true,showVersion:false}),records=JSON.stringify([{id:'round9-protected',name:'原始记录',description:'不写入模拟结果',kind:'桌面应用',status:'active',updated:'2026-10-24',version:'0.3.0'}]);
 await freeze(page);await page.addInitScript(({preferences,records})=>{localStorage.setItem('mono-preferences',preferences);localStorage.setItem('mono-records-v1',records);(window as any).round9Writes=[];const original=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(key==='mono-preferences'||key==='mono-records-v1')(window as any).round9Writes.push(key);return original.call(this,key,value);};},{preferences,records});
 await enter(page);await action(page,'开始模拟批处理').click();await page.clock.runFor(2600);await view(page,'inspect');await row(page,'inspect').getByRole('button',{name:'重试',exact:true}).click();await page.clock.runFor(850);await controls(page);await action(page,'追加 520 条合成日志').click();await filter(page,'warning');await action(page,'清空当前尝试日志').click();await action(page,'重置模拟批处理').click();
 expect(await page.evaluate(()=>({preferences:localStorage.getItem('mono-preferences'),records:localStorage.getItem('mono-records-v1'),writes:(window as any).round9Writes}))).toEqual({preferences,records,writes:[]});
});
