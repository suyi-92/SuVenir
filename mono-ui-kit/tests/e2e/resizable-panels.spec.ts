import path from 'node:path';
import {expect,test,type Page} from '@playwright/test';

const fixture=(query='')=>`/@fs/${path.resolve('tests/visual-fixtures/resizable-panels.html').replaceAll('\\','/')}?${query}`;
const separator=(page:Page)=>page.getByRole('separator',{name:'资源设置',exact:true});
const changes=(page:Page)=>page.getByLabel('尺寸请求',{exact:true});
const commits=(page:Page)=>page.getByLabel('尺寸完成',{exact:true});
async function startDrag(page:Page,delta=100){
 const handle=separator(page);await handle.scrollIntoViewIfNeeded();await expect(handle).not.toHaveAttribute('aria-disabled','true');
 const box=await handle.boundingBox();expect(box).not.toBeNull();
 const x=box!.x+box!.width/2,y=box!.y+Math.min(25,box!.height/2);
 await handle.evaluate(element=>element.addEventListener('pointerdown',event=>{(element as HTMLElement).dataset.testPointerId=String((event as PointerEvent).pointerId);},{once:true}));
 await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+delta,y,{steps:5});
 const pointerId=await handle.evaluate(element=>{const id=Number((element as HTMLElement).dataset.testPointerId);delete (element as HTMLElement).dataset.testPointerId;return id;});
 expect(Number.isFinite(pointerId)).toBe(true);expect(await handle.evaluate((element,id)=>element.hasPointerCapture(id),pointerId)).toBe(true);
 return {x,y,pointerId};
}
async function fixtureAction(page:Page,name:string){
 // Change this consumer's state without releasing the real held mouse button.
 await page.getByRole('button',{name,exact:true}).evaluate(element=>(element as HTMLButtonElement).click());
}
async function expectClean(page:Page){
 await expect(page.locator('.ui-resizable-panels[data-resizing]')).toHaveCount(0);
 expect(await page.evaluate(()=>({cursor:document.body.style.cursor,selection:document.body.style.userSelect}))).toEqual({cursor:'',selection:''});
}

test('percentage layout excludes separator, projects out-of-range size and never writes during measurement or rerender',async({page})=>{
 await page.goto(fixture('oversize'));const handle=separator(page);
 await expect(handle).toHaveAttribute('aria-valuenow','80');await expect(handle).toHaveAttribute('aria-valuemin','20');await expect(handle).toHaveAttribute('aria-valuemax','80');await expect(handle).toHaveAttribute('aria-orientation','vertical');
 const primary=page.getByRole('region',{name:'资源设置',exact:true});expect(await handle.getAttribute('aria-controls')).toBe(await primary.getAttribute('id'));
 const widths=await page.locator('.ui-resizable-panels').evaluate(element=>{const [left,bar,right]=Array.from(element.children).map(child=>child.getBoundingClientRect().width);return {left:left!,bar:bar!,right:right!,total:element.getBoundingClientRect().width};});
 expect(widths.bar).toBeGreaterThanOrEqual(24);expect(widths.left/(widths.total-widths.bar)).toBeCloseTo(.8,3);expect(widths.left+widths.bar+widths.right).toBeCloseTo(widths.total,1);
 await page.getByRole('button',{name:'普通重渲染 0'}).click();await expect(changes(page)).toHaveText('[]');await expect(commits(page)).toHaveText('[]');
 await handle.focus();await page.keyboard.press('ArrowLeft');await expect(handle).toHaveAttribute('aria-valuenow','79');await expect(changes(page)).toHaveText('[79]');await expect(commits(page)).toHaveText('[79]');
});

test('uncontrolled default is initialized only once and keyboard repeat has a single completion',async({page})=>{
 await page.goto(fixture('uncontrolled'));await page.getByRole('button',{name:'改变默认比例'}).click();const handle=separator(page);await expect(handle).toHaveAttribute('aria-valuenow','40');
 await handle.focus();await page.keyboard.down('ArrowRight');await page.keyboard.down('ArrowRight');await page.keyboard.down('ArrowRight');await expect(handle).toHaveAttribute('aria-valuenow','43');await expect(commits(page)).toHaveText('[]');
 await page.keyboard.up('ArrowRight');await expect(commits(page)).toHaveText('[43]');await page.keyboard.press('Tab');await expect(commits(page)).toHaveText('[43]');await expect(handle).not.toBeFocused();
});

test('keyboard boundaries, no change and return to start do not add completions',async({page})=>{
 await page.goto(fixture());const handle=separator(page);await handle.focus();await page.keyboard.press('Home');await expect(handle).toHaveAttribute('aria-valuenow','20');await expect(commits(page)).toHaveText('[20]');
 await page.keyboard.press('Home');await expect(changes(page)).toHaveText('[20]');await expect(commits(page)).toHaveText('[20]');
 await page.keyboard.down('ArrowRight');await page.keyboard.down('ArrowLeft');await page.keyboard.up('ArrowRight');await page.keyboard.up('ArrowLeft');await expect(handle).toHaveAttribute('aria-valuenow','20');await expect(commits(page)).toHaveText('[20]');
 await page.keyboard.press('End');await expect(handle).toHaveAttribute('aria-valuenow','80');await expect(commits(page)).toHaveText('[20,80]');
});

test('controlled rejection keeps parent size for pointer and keyboard and produces no completion',async({page})=>{
 await page.goto(fixture('reject'));await startDrag(page);await page.mouse.up();await expect(separator(page)).toHaveAttribute('aria-valuenow','40');await expect(commits(page)).toHaveText('[]');
 await separator(page).focus();await page.keyboard.press('ArrowRight');await expect(separator(page)).toHaveAttribute('aria-valuenow','40');expect(JSON.parse((await changes(page).textContent())!)).toContain(41);await expect(commits(page)).toHaveText('[]');await expectClean(page);
});

test('pointer capture completes outside the component exactly once and ignores simultaneous adjustment keys',async({page})=>{
 await page.goto(fixture());const point=await startDrag(page);const accepted=await separator(page).getAttribute('aria-valuenow');await page.keyboard.press('Home');await expect(separator(page)).toHaveAttribute('aria-valuenow',accepted!);
 await page.mouse.move(1200,point.y,{steps:5});await expect(separator(page)).toHaveAttribute('aria-valuenow','80');await expect(commits(page)).toHaveText('[]');await page.mouse.up();await expect(commits(page)).toHaveText('[80]');
 await page.getByRole('button',{name:'移出焦点',exact:true}).focus();await expect(commits(page)).toHaveText('[80]');await expectClean(page);
});

test('returning a physical drag to its starting display has no completion',async({page})=>{
 await page.goto(fixture());const point=await startDrag(page);await page.mouse.move(point.x,point.y,{steps:5});await expect(separator(page)).toHaveAttribute('aria-valuenow','40');await page.mouse.up();await expect(commits(page)).toHaveText('[]');await expectClean(page);
});

test('partial rejection completes only the last accepted display',async({page})=>{
 await page.goto(fixture('partial'));const point=await startDrag(page,70);const accepted=await separator(page).getAttribute('aria-valuenow');await page.mouse.move(1100,point.y);await expect(separator(page)).toHaveAttribute('aria-valuenow',accepted!);await page.mouse.up();await expect(commits(page)).toHaveText(`[${accepted}]`);
});

test('right button and non-primary pointers do not begin adjustment',async({page})=>{
 await page.goto(fixture());const box=await separator(page).boundingBox();expect(box).not.toBeNull();await page.mouse.move(box!.x+8,box!.y+20);await page.mouse.down({button:'right'});await page.mouse.move(box!.x+80,box!.y+20);await page.mouse.up({button:'right'});
 // A second device's non-primary contact has no physical mouse equivalent.
 await separator(page).dispatchEvent('pointerdown',{button:0,pointerId:7,isPrimary:false,clientX:box!.x+8,clientY:box!.y+20});await expect(changes(page)).toHaveText('[]');await expect(commits(page)).toHaveText('[]');await expectClean(page);
});

test('keyboard blur completes once; starting a pointer cancels the pending keyboard completion',async({page})=>{
 await page.goto(fixture());await separator(page).focus();await page.keyboard.down('ArrowRight');await page.getByRole('button',{name:'移出焦点',exact:true}).focus();await expect(commits(page)).toHaveText('[41]');await page.keyboard.up('ArrowRight');await expect(commits(page)).toHaveText('[41]');
 await separator(page).focus();await page.keyboard.down('ArrowRight');await expect(separator(page)).toHaveAttribute('aria-valuenow','42');await startDrag(page,80);await page.keyboard.up('ArrowRight');await expect(commits(page)).toHaveText('[41]');const final=await separator(page).getAttribute('aria-valuenow');await page.mouse.up();await expect(commits(page)).toHaveText(`[41,${final}]`);
});

test('completion checks current width even before ResizeObserver can deliver the change',async({page})=>{
 await page.goto(fixture());const point=await startDrag(page);
 // Inject only this external layout/end ordering in one task to cover the race
 // before an observer delivery. Ordinary pointer endings use real mouse.up.
 await page.getByLabel('双栏容器',{exact:true}).evaluate((element,pointerId)=>{element.style.width='300px';window.dispatchEvent(new PointerEvent('pointerup',{pointerId}));},point.pointerId);await page.mouse.up();await expect(commits(page)).toHaveText('[]');await expectClean(page);
});

test('cancellation preserves pre-existing document cursor and selection styles',async({page})=>{
 await page.goto(fixture());await page.evaluate(()=>{document.body.style.cursor='crosshair';document.body.style.userSelect='text';});await startDrag(page);await page.keyboard.press('Escape');await page.mouse.up();await expect(commits(page)).toHaveText('[]');
 expect(await page.evaluate(()=>({cursor:document.body.style.cursor,selection:document.body.style.userSelect}))).toEqual({cursor:'crosshair',selection:'text'});await expect(page.locator('.ui-resizable-panels[data-resizing]')).toHaveCount(0);
});

for(const reason of ['Escape','external','constraint','disabled','width','hidden','unmount','window-blur','pointercancel','lostcapture','focus'])test(`active pointer canceled by ${reason} cleans capture and never commits its tail`,async({page})=>{
 await page.goto(fixture());const point=await startDrag(page);const handle=separator(page);await expect(commits(page)).toHaveText('[]');
 if(reason==='Escape')await page.keyboard.press('Escape');
 else if(reason==='external')await fixtureAction(page,'外部比例重置');
 else if(reason==='constraint')await fixtureAction(page,'切换约束');
 else if(reason==='disabled')await fixtureAction(page,'切换禁用');
 else if(reason==='width')await fixtureAction(page,'切换窄容器');
 else if(reason==='hidden')await fixtureAction(page,'切换隐藏');
 else if(reason==='unmount')await fixtureAction(page,'切换挂载');
 else if(reason==='window-blur')await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
 else if(reason==='focus')await page.getByRole('button',{name:'移出焦点',exact:true}).focus();
 else{
  await handle.evaluate((element,{reason,pointerId})=>{if(reason==='lostcapture')element.releasePointerCapture(pointerId);else element.dispatchEvent(new PointerEvent('pointercancel',{pointerId,bubbles:true}));},{reason,pointerId:point.pointerId});
  // releasePointerCapture clears pending capture. The next real pointer event
  // processes it and delivers native lostpointercapture before pointermove.
  if(reason==='lostcapture')await page.mouse.move(point.x+101,point.y);
 }
 await expectClean(page);const requests=await changes(page).textContent();await page.mouse.move(point.x-70,point.y,{steps:4});await page.mouse.up();await expect(changes(page)).toHaveText(requests!);await expect(commits(page)).toHaveText('[]');
 if(reason==='disabled')await fixtureAction(page,'切换禁用');
 if(reason==='hidden')await fixtureAction(page,'切换隐藏');
 if(reason==='unmount')await fixtureAction(page,'切换挂载');
 if(reason!=='disabled'&&reason!=='hidden'&&reason!=='unmount')return;
 await expect(separator(page)).not.toHaveAttribute('aria-disabled','true');await separator(page).focus();await page.keyboard.press('ArrowRight');expect(JSON.parse((await commits(page).textContent())!)).toHaveLength(1);
});

test('height-only changes do not cancel a pointer operation and both content instances survive resizing',async({page})=>{
 await page.goto(fixture());const input=page.getByLabel('面板内草稿',{exact:true});await input.fill('保留的自由草稿');await page.getByRole('button',{name:'局部计数 0'}).click();
 await page.getByRole('checkbox',{name:'保留资源选择'}).check();await input.evaluate(element=>{(window as unknown as {retainedInput:Element}).retainedInput=element;});
 await page.getByRole('region',{name:'资源设置',exact:true}).evaluate(element=>element.scrollLeft=30);
 const point=await startDrag(page);await fixtureAction(page,'只改变内容高度');await expect(page.locator('.ui-resizable-panels')).toHaveAttribute('data-resizing','true');await page.mouse.move(point.x+120,point.y);await page.mouse.up();
 expect(JSON.parse((await commits(page).textContent())!)).toHaveLength(1);await expect(input).toHaveValue('保留的自由草稿');await expect(page.getByRole('button',{name:'局部计数 1'})).toBeVisible();
 expect(await input.evaluate(element=>element===(window as unknown as {retainedInput:Element}).retainedInput)).toBe(true);await expect(page.getByRole('checkbox',{name:'保留资源选择'})).toBeChecked();expect(await page.getByRole('region',{name:'资源设置',exact:true}).evaluate(element=>element.scrollLeft)).toBe(30);
});

for(const initial of ['hidden','zero'])test(`${initial} initial measurement and restoration never emits automatic size callbacks`,async({page})=>{
 await page.goto(fixture(initial));await expect(changes(page)).toHaveText('[]');await expect(commits(page)).toHaveText('[]');
 await page.getByRole('button',{name:initial==='hidden'?'切换隐藏':'切换零宽',exact:true}).click();await expect(separator(page)).not.toHaveAttribute('aria-disabled','true');await expect(separator(page)).toHaveAttribute('aria-valuenow','40');await expect(changes(page)).toHaveText('[]');await expect(commits(page)).toHaveText('[]');
 await separator(page).focus();await page.keyboard.press('ArrowRight');await expect(commits(page)).toHaveText('[41]');
});

for(const invalid of ['range','nan','infinity','mixed'])test(`invalid ${invalid} configuration has finite fallback and no adjustments`,async({page})=>{
 await page.goto(fixture(`invalid=${invalid}`));await expect(page.getByText('ResizablePanels 配置错误：',{exact:false})).toBeVisible();await expect(separator(page)).toHaveAttribute('aria-disabled','true');
 await separator(page).focus();await page.keyboard.press('End');await expect(changes(page)).toHaveText('[]');await expect(commits(page)).toHaveText('[]');
 expect(await separator(page).evaluate(element=>Number.isFinite(Number(element.getAttribute('aria-valuenow'))))).toBe(true);expect(await page.locator('.ui-resizable-panels').evaluate(element=>getComputedStyle(element).gridTemplateColumns)).not.toContain('NaN');
});

test('fixed size and disabled transitions retain focus; runtime mode switches are diagnosed',async({page})=>{
 await page.goto(fixture('fixed'));await separator(page).focus();await page.keyboard.press('End');await expect(separator(page)).toBeFocused();await expect(separator(page)).toHaveAttribute('aria-disabled','true');await expect(changes(page)).toHaveText('[]');
 await page.goto(fixture());await separator(page).focus();await fixtureAction(page,'切换禁用');await expect(separator(page)).toBeFocused();await expect(separator(page)).toHaveAttribute('aria-disabled','true');await fixtureAction(page,'切换禁用');await expect(separator(page)).toBeFocused();
 await fixtureAction(page,'切换尺寸模式');await expect(page.getByText('ResizablePanels 配置错误：',{exact:false})).toContainText('不能切换受控模式');await expect(separator(page)).toHaveAttribute('aria-disabled','true');await expect(commits(page)).toHaveText('[]');
});

test('late controlled acceptance after physical completion does not backfill a commit',async({page})=>{
 const time=new Date('2026-10-24T01:00:00Z');await page.clock.install({time});await page.clock.pauseAt(time);await page.goto(fixture('delayed'));
 await separator(page).focus();await page.keyboard.press('ArrowRight');await expect(separator(page)).toHaveAttribute('aria-valuenow','40');await expect(commits(page)).toHaveText('[]');await page.clock.runFor(150);await expect(separator(page)).toHaveAttribute('aria-valuenow','41');await expect(commits(page)).toHaveText('[]');
});

test('first Dialog Escape cancels held pointer; second closes and returns focus without stale completion',async({page})=>{
 await page.goto(fixture('dialog'));await page.getByRole('button',{name:'打开双栏弹窗'}).click();const dialog=page.getByRole('dialog',{name:'双栏取消弹窗',exact:true});const point=await startDrag(page);
 await page.keyboard.press('Escape');await expect(dialog).toHaveAttribute('data-state','open');await expect(page.getByLabel('双栏开关请求',{exact:true})).toHaveText('[]');await expectClean(page);
 await page.waitForTimeout(220);await expect(dialog).toHaveAttribute('data-state','open');const requests=await changes(page).textContent();await page.mouse.move(point.x-30,point.y);await expect(changes(page)).toHaveText(requests!);
 await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);await page.mouse.up();await expect(commits(page)).toHaveText('[]');await expect(page.getByRole('button',{name:'打开双栏弹窗'})).toBeFocused();expect(await page.evaluate(()=>document.body.style.pointerEvents)).toBe('');
});

for(const theme of ['light','dark'])for(const width of [1280,960])test(`${theme} ${width}px narrow layout keeps both panels and local overflow with reduced motion`,async({page})=>{
 await page.setViewportSize({width,height:760});await page.emulateMedia({reducedMotion:'reduce'});await page.goto(fixture('narrow'));await page.locator('[data-theme]').first().evaluate((element,theme)=>element.setAttribute('data-theme',theme),theme);
 await expect(page.getByRole('region',{name:'资源设置',exact:true})).toBeVisible();await expect(page.getByRole('region',{name:'资源预览',exact:true})).toBeVisible();expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 const panel=page.getByRole('region',{name:'资源设置',exact:true});expect(await panel.evaluate(element=>element.scrollWidth>element.clientWidth)).toBe(true);await separator(page).focus();await page.keyboard.press('ArrowRight');await expect(commits(page)).toHaveText('[41]');
});
