import path from 'node:path';
import {test,expect,type Locator,type Page} from '@playwright/test';

test.use({locale:'zh-CN',timezoneId:'Asia/Singapore',contextOptions:{reducedMotion:'no-preference'},launchOptions:{ignoreDefaultArgs:['--hide-scrollbars']}});
const fixture=(query='')=>`/@fs/${path.resolve('tests/visual-fixtures/shared-consistency.html').replaceAll('\\','/')}?${query}`;
type Frame={state:string|null;title:string;description:string;body:string;values:string[];footer:string};
declare global {interface Window {sharedExit:{baseline:Frame;frames:Frame[]}}}
async function record(panel:Locator){
 await panel.evaluate(async node=>{await Promise.all(node.getAnimations().map(animation=>animation.finished.catch(()=>{})));});
 await panel.evaluate(node=>{
  const sample=():Frame=>({state:node.getAttribute('data-state'),title:node.querySelector('h2')?.textContent??'',description:node.querySelector('header p')?.textContent??'',body:node.querySelector('.ui-dialog-body')?.textContent??'',values:Array.from(node.querySelectorAll<HTMLInputElement|HTMLTextAreaElement>('input,textarea'),field=>field.value),footer:node.querySelector('footer')?.textContent??''});
  const result={baseline:sample(),frames:[] as Frame[]};window.sharedExit=result;
  const observer=new MutationObserver(()=>{if(node.isConnected)result.frames.push(sample());});observer.observe(node,{attributes:true,childList:true,subtree:true,characterData:true});
  const tick=()=>{if(!node.isConnected){observer.disconnect();return;}result.frames.push(sample());requestAnimationFrame(tick);};requestAnimationFrame(tick);
 });
}
async function stableExit(page:Page,panel:Locator){
 await expect(panel).toHaveCount(0);
 const result=await page.evaluate(()=>window.sharedExit),closed=result.frames.filter(frame=>frame.state==='closed');
 expect(closed.length,'real CSS exit must contain observable closed frames').toBeGreaterThan(0);
 for(const frame of closed)expect({...frame,state:'open'}).toEqual(result.baseline);
}
async function unlocked(page:Page){await expect(page.locator('.ui-dialog-overlay')).toHaveCount(0);await expect(page.locator('body')).not.toHaveCSS('pointer-events','none');}
async function scrollBy(area:Locator,amount:number){await area.evaluate((node,amount)=>new Promise<void>(resolve=>{node.addEventListener('scroll',()=>resolve(),{once:true});node.scrollTop+=amount;}),amount);}
async function scrollAudit(page:Page){
 return page.evaluate(()=>Array.from(document.querySelectorAll<HTMLElement>('*')).filter(node=>{
  const css=getComputedStyle(node);return node.getClientRects().length>0&&((/auto|scroll/.test(css.overflowY)&&node.scrollHeight>node.clientHeight+1)||(/auto|scroll/.test(css.overflowX)&&node.scrollWidth>node.clientWidth+1));
 }).filter(node=>!node.classList.contains('ui-scroll-area')).map(node=>({tag:node.tagName,id:node.id,class:node.className,overflow:getComputedStyle(node).overflow})));
}
for(const theme of ['light','dark'] as const){
 test(`project detail and project delete keep their target through real exits / ${theme}`,async({page})=>{
  await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await page.goto('/');
  const trigger=page.getByRole('button',{name:'Desktop Studio',exact:true});
  for(const action of ['cross','footer','escape','backdrop']){
   await trigger.click();const panel=page.getByRole('dialog',{name:'Desktop Studio',exact:true});await record(panel);
   if(action==='cross')await panel.getByRole('button',{name:'关闭弹窗',exact:true}).click();
   else if(action==='footer')await panel.getByRole('button',{name:'关闭',exact:true}).click();
   else if(action==='escape')await page.keyboard.press('Escape');
   else await page.locator('.ui-dialog-overlay').click({position:{x:3,y:3}});
   await stableExit(page,panel);await expect(trigger).toBeFocused();await unlocked(page);
  }
  for(const action of ['取消','确认删除']){
   await page.getByRole('button',{name:'更多操作：Desktop Studio',exact:true}).click();await page.getByRole('menuitem',{name:'删除项目',exact:true}).click();
   const panel=page.getByRole('alertdialog',{name:'删除这个项目？',exact:true});await record(panel);await panel.getByRole('button',{name:action,exact:true}).click();await stableExit(page,panel);await unlocked(page);
  }
  await expect(trigger).toHaveCount(0);
 });
 test(`archive count and resource delete count stay intact while business selection clears / ${theme}`,async({page})=>{
  await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await page.goto('/');
  await page.getByRole('checkbox',{name:'选择 Desktop Studio',exact:true}).check();await page.getByRole('button',{name:'归档所选项目',exact:true}).click();
  const archive=page.getByRole('alertdialog',{name:'归档所选项目？',exact:true});await record(archive);await archive.getByRole('button',{name:'确认归档',exact:true}).click();await stableExit(page,archive);
  await page.locator('.ui-page-header').getByRole('button',{name:'新建项目',exact:true}).click();const create=page.getByRole('dialog',{name:'新建项目',exact:true});await create.getByLabel('项目名称',{exact:true}).fill('共享退出验证');await create.getByRole('button',{name:'新建项目',exact:true}).click();await expect(create).toHaveCount(0);
  const workspace=page.getByTestId('integrated-workspace');await workspace.getByRole('button',{name:'加入内置资源',exact:true}).click();
  await workspace.getByRole('checkbox',{name:'选择资源 项目说明.txt',exact:true}).check();
  for(const action of ['取消','删除资源']){
   await workspace.getByRole('button',{name:'删除所选资源',exact:true}).click();const panel=page.getByRole('alertdialog',{name:'删除资源',exact:true});await record(panel);await panel.getByRole('button',{name:action,exact:true}).click();await stableExit(page,panel);await unlocked(page);
  }
  await expect(workspace.getByRole('button',{name:'项目说明.txt',exact:true})).toHaveCount(0);
 });
 test(`catalog navigation preserves LogView Tab entry, reading and return / ${theme}`,async({page})=>{
  await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await page.goto('/');
  await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'组件实验室',exact:true}).click();await page.getByRole('navigation',{name:'组件分类'}).getByRole('button',{name:'状态与反馈',exact:true}).click();
  const log=page.getByRole('region',{name:'当前尝试日志',exact:true});await expect(log).toHaveAttribute('tabindex','0');
  await page.getByRole('button',{name:'查看全部组件效果',exact:true}).click();await page.getByRole('navigation',{name:'组件展厅页面'}).getByRole('button',{name:'全组件图鉴',exact:true}).click();await page.getByRole('searchbox',{name:'搜索全部组件'}).fill('LogView');await page.getByRole('button',{name:'查看 LogView 示例',exact:true}).click();
  await expect(page.locator('#lab-example-logs')).toBeFocused();await expect(log).toHaveAttribute('tabindex','0');
  await page.getByTestId('task-log-controls').getByRole('button',{name:'模拟结果与容量边界',exact:true}).click();await page.getByRole('button',{name:'追加 520 条合成日志',exact:true}).click();
  await log.focus();await page.keyboard.press('Shift+Tab');await expect(page.getByRole('button',{name:'暂停跟随',exact:true})).toBeFocused();await page.keyboard.press('Tab');await expect(log).toBeFocused();await page.keyboard.press('Home');await page.keyboard.press('PageUp');
  await expect(page.getByRole('button',{name:'回到最新',exact:true})).toBeEnabled();await expect(log).toHaveAttribute('tabindex','0');
  await page.getByRole('button',{name:'返回全组件图鉴',exact:true}).click();await expect(page.getByRole('searchbox',{name:'搜索全部组件'})).toHaveValue('LogView');
 });
 test(`field and scrolling transitions compose, long Select scrolls with the shared controller / ${theme}`,async({page})=>{
  await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await page.goto(fixture());
  for(const label of ['组合单行字段','组合多行字段','组合数值字段']){
   const field=page.getByRole(label==='组合数值字段'?'spinbutton':'textbox',{name:label,exact:true});await expect(field).toHaveCSS('transition-property',/border-color, box-shadow, background/);
   await field.focus();expect(await field.evaluate(node=>getComputedStyle(node).boxShadow)).not.toBe('none');
  }
  const area=page.getByRole('textbox',{name:'组合多行字段',exact:true});await expect(area).toHaveCSS('transition-property',/--ui-scrollbar-ink/);await area.hover();await expect(area).toHaveCSS('--ui-scrollbar-ink','rgba(0, 0, 0, 0)');const areaBox=(await area.boundingBox())!;await page.mouse.move(areaBox.x+areaBox.width-5,areaBox.y+areaBox.height*0.75);await expect(area).not.toHaveCSS('--ui-scrollbar-ink','rgba(0, 0, 0, 0)');await area.focus();await scrollBy(area,30);await expect(area).toBeFocused();await expect(area).toHaveAttribute('data-scrolling','true');await expect(area).toHaveCSS('transition-property',/border-color, box-shadow, background.*--ui-scrollbar-ink/);
  await page.getByRole('combobox',{name:'独立长列表',exact:true}).click();const viewport=page.locator('.ui-select-viewport');expect(await viewport.evaluate(node=>node.scrollHeight-node.clientHeight)).toBeGreaterThan(100);
  expect(await viewport.evaluate(node=>getComputedStyle(node,'::-webkit-scrollbar').display)).not.toBe('none');await viewport.hover();await expect(viewport).toHaveCSS('--ui-scrollbar-ink','rgba(0, 0, 0, 0)');const viewportBox=(await viewport.boundingBox())!;await page.mouse.move(viewportBox.x+viewportBox.width-5,viewportBox.y+viewportBox.height*0.75);await expect(viewport).not.toHaveCSS('--ui-scrollbar-ink','rgba(0, 0, 0, 0)');await scrollBy(viewport,70);await expect(viewport).toHaveAttribute('data-scrolling','true');
  expect(await scrollAudit(page)).toEqual([]);
  await page.keyboard.press('End');await expect(page.getByRole('option',{name:'选项 60',exact:true})).toBeFocused();await page.keyboard.press('Enter');await expect(page.getByRole('combobox',{name:'独立长列表',exact:true})).toHaveText('选项 60');
  for(const state of ['error','disabled','readonly']){
   await page.getByRole('combobox',{name:'字段共同状态',exact:true}).click();await page.getByRole('option',{name:state,exact:true}).click();
   const fields=[page.getByRole('textbox',{name:'组合单行字段',exact:true}),area,page.getByRole('spinbutton',{name:'组合数值字段',exact:true})];
   for(const field of fields){if(state==='error')await expect(field).toHaveAttribute('aria-invalid','true');else if(state==='disabled')await expect(field).toBeDisabled();else await expect(field).toHaveAttribute('readonly');}
   await expect.poll(async()=>{const colors=await Promise.all(fields.map(field=>field.evaluate(node=>JSON.stringify({border:getComputedStyle(node).borderColor,background:getComputedStyle(node).backgroundColor}))));return colors.every(color=>color===colors[0]);}).toBe(true);
  }
  await page.emulateMedia({reducedMotion:'reduce'});await expect(area).toHaveCSS('transition-property','none');await page.emulateMedia({forcedColors:'active'});await expect(area).toHaveCSS('scrollbar-color','auto');
 });
}
for(const confirm of [false,true]){
 test(`shared exit presentation updates live targets, blocks stale actions and reopens immediately / confirm=${confirm}`,async({page})=>{
  await page.goto(fixture(confirm?'confirm':''));await page.getByRole('button',{name:'打开 A',exact:true}).click();const panel=page.getByRole(confirm?'alertdialog':'dialog');
  await page.evaluate(()=>window.consistency.update('A2'));await expect(panel.getByRole('textbox',{name:'目标字段',exact:true})).toHaveValue('A2');await record(panel);
  await page.evaluate(()=>window.consistency.close());await expect(panel).toHaveAttribute('data-state','closed');
  await panel.getByRole('button',{name:'确认',exact:true}).dispatchEvent('click');await stableExit(page,panel);await expect(page.getByText('执行次数：0',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'打开 A',exact:true}).click();await record(panel);await page.evaluate(()=>{window.consistency.close();setTimeout(()=>window.consistency.open('B'),30);});
  await expect(panel).toHaveAttribute('data-state','open');await expect(panel.getByRole('textbox',{name:'目标字段',exact:true})).toHaveValue('B');await expect(panel).toHaveAccessibleName(confirm?'确认 B':'详情 B');
  await panel.getByRole('combobox',{name:'弹层长列表',exact:true}).click();await page.keyboard.press('Escape');await expect(page.getByRole('listbox')).toHaveCount(0);await expect(panel).toHaveAttribute('data-state','open');
  await panel.getByRole('button',{name:'打开内层编辑',exact:true}).click();await page.keyboard.press('Escape');await expect(page.getByRole('dialog',{name:'内层编辑',exact:true})).toHaveCount(0);await expect(panel).toHaveAttribute('data-state','open');
  await panel.getByRole('button',{name:'发出通知',exact:true}).click();await expect(panel.locator('.ui-toast')).toContainText('弹层内共享通知');
  await page.keyboard.press('F8');await page.keyboard.press('Tab');await page.keyboard.press('Escape');await expect(panel.locator('.ui-toast')).toHaveCount(0);await expect(panel).toHaveAttribute('data-state','open');
  await page.keyboard.press('Escape');await expect(panel).toHaveCount(0);await unlocked(page);
  await page.emulateMedia({reducedMotion:'reduce'});await page.getByRole('button',{name:'打开 B',exact:true}).click();await page.keyboard.press('Escape');await expect(panel).toHaveCount(0);await unlocked(page);
 });
}
test('retained Collapsible preserves drafts and FormData, default mode still unmounts and restores focus',async({page})=>{
 await page.goto(fixture());const retained=page.getByRole('button',{name:'保留子树的折叠',exact:true}),unmounted=page.getByRole('button',{name:'卸载字段的折叠',exact:true});
 await retained.focus();await page.keyboard.press('Enter');const field=page.getByRole('textbox',{name:'折叠草稿',exact:true});await field.fill('保留的未提交文字');const original=await field.elementHandle();await retained.click();
 await expect(field).toBeHidden();expect(await original!.evaluate(node=>node.isConnected)).toBe(true);expect(await page.locator('#retained-form').evaluate(node=>new FormData(node as HTMLFormElement).get('draft'))).toBe('保留的未提交文字');
 await page.keyboard.press('Space');await expect(field).toHaveValue('保留的未提交文字');
 await unmounted.click();await expect(page.getByRole('textbox',{name:'卸载草稿',exact:true})).toHaveCount(0);expect(await page.locator('#unmounted-form').evaluate(node=>new FormData(node as HTMLFormElement).has('removed'))).toBe(false);await expect(unmounted).toBeFocused();
});
test('ThemeProvider alone enables an app scroll owner with the exact 500ms idle contract',async({page})=>{
 await page.goto(fixture('bare'));const area=page.getByRole('region',{name:'仅 Provider 滚动区',exact:true});
 const now=new Date('2026-10-24T12:00:00Z');await page.clock.install({time:now});await page.clock.pauseAt(now);
 await scrollBy(area,30);await expect(area).toHaveAttribute('data-scrolling','true');await page.clock.runFor(499);await expect(area).toHaveAttribute('data-scrolling','true');await page.clock.runFor(1);await expect(area).not.toHaveAttribute('data-scrolling');
});
test('Confirm busy/error inputs stay live while open and descendants keep their own async lifecycle during exit',async({page})=>{
 await page.goto(fixture('confirm'));await page.getByRole('button',{name:'打开 A',exact:true}).click();const panel=page.getByRole('alertdialog');
 await page.evaluate(()=>{window.consistency.busy(true);window.consistency.error('请求失败，上下文保留');});await expect(panel).toHaveAttribute('aria-busy','true');await expect(panel.getByRole('alert')).toContainText('请求失败');await page.keyboard.press('Escape');await expect(panel).toHaveAttribute('data-state','open');
 await page.evaluate(()=>window.consistency.busy(false));await expect(panel.getByRole('button',{name:'取消',exact:true})).toBeEnabled();await record(panel);await panel.getByRole('button',{name:'取消',exact:true}).click();await stableExit(page,panel);
 await page.getByRole('button',{name:'打开 A',exact:true}).click();await record(panel);await page.evaluate(()=>window.consistency.close());
 await page.evaluate(()=>window.dispatchEvent(new Event('consistency-child')));await expect(panel.getByText('内部异步已更新',{exact:true})).toBeVisible();await expect(panel.getByRole('textbox',{name:'目标字段',exact:true})).toHaveValue('A');await expect(panel).toHaveCount(0);await unlocked(page);
});
for(const width of [1280,960])test(`known rendered scroll owners use the public behavior in real routes / ${width}`,async({page})=>{
 await page.setViewportSize({width,height:width===1280?880:680});await page.goto('/');
 const nav=page.getByRole('navigation',{name:'主导航'});expect(await scrollAudit(page)).toEqual([]);
 await nav.getByRole('button',{name:'设置',exact:true}).click();expect(await scrollAudit(page)).toEqual([]);
 await nav.getByRole('button',{name:'组件实验室',exact:true}).click();
 for(const name of ['输入与搜索','选择与切换','状态与反馈','提示与浮层','排列与分组','数据展示']){await page.getByRole('navigation',{name:'组件分类'}).getByRole('button',{name,exact:true}).click();expect(await scrollAudit(page)).toEqual([]);}
 await nav.getByRole('button',{name:'界面模板',exact:true}).click();
 for(const name of ['项目工作台','参数与设置','资源浏览','任务与日志','全组件图鉴']){await page.getByRole('navigation',{name:'组件展厅页面'}).getByRole('button',{name,exact:true}).click();expect(await scrollAudit(page)).toEqual([]);}
});
