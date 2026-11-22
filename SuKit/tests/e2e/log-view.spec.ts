import path from 'node:path';
import {expect,test,type Page} from '@playwright/test';

// Expose the native scrollbar hidden by Playwright headless defaults so its
// pointer path is tested along with wheel/keyboard reading in the same fixture.
test.use({launchOptions:{ignoreDefaultArgs:['--hide-scrollbars']}});

const fixture=(query='')=>`/@fs/${path.resolve('tests/visual-fixtures/log-view.html').replaceAll('\\','/')}?${query}`;
const region=(page:Page)=>page.getByRole('region',{name:'契约日志',exact:true});
const button=(page:Page,name:string)=>page.getByRole('button',{name,exact:true});
const requests=(page:Page)=>page.getByLabel('跟随请求',{exact:true});
const follow=(page:Page)=>page.getByLabel('父级跟随',{exact:true});
const retained=(page:Page,name:string)=>page.getByRole('button',{name,exact:true,includeHidden:true}).evaluate(element=>(element as HTMLButtonElement).click());
const top=(page:Page)=>region(page).evaluate(element=>element.scrollTop);
const distance=(page:Page)=>region(page).evaluate(element=>element.scrollHeight-element.clientHeight-element.scrollTop);
async function anchor(page:Page){
 return region(page).evaluate(element=>{
  const bounds=element.getBoundingClientRect(),top=bounds.top+element.clientTop;
  const rows=Array.from(element.querySelectorAll<HTMLElement>('[data-log-id]'));
  const row=rows.find(row=>{const box=row.getBoundingClientRect();return box.bottom>top&&box.top<top+element.clientHeight;});
  return row?{id:row.dataset.logId!,offset:row.getBoundingClientRect().top-top}:null;
 });
}
async function wheel(page:Page,delta:number){
 await region(page).hover();const before=await top(page);await page.mouse.wheel(0,delta);
 await expect.poll(()=>top(page)).not.toBe(before);
 await settled(page);
}
async function settled(page:Page){
 // Native scrollbar page clicks/wheel may animate. Capture a reading baseline
 // after three unchanged rendering frames, without disabling real scrolling.
 await region(page).evaluate(element=>new Promise<void>(resolve=>{
  let previous=element.scrollTop,stable=0;
  const frame=()=>{const next=element.scrollTop;stable=next===previous?stable+1:0;previous=next;if(stable>=3)resolve();else requestAnimationFrame(frame);};
  requestAnimationFrame(frame);
 }));
}
async function expectBottom(page:Page){await expect.poll(()=>distance(page)).toBeLessThanOrEqual(4);}
async function expectAnchor(page:Page,before:{id:string;offset:number}){
 await expect.poll(async()=>(await anchor(page))?.id).toBe(before.id);
 expect(Math.abs((await anchor(page))!.offset-before.offset)).toBeLessThanOrEqual(1.5);
}

test('named focusable plain-text region preserves order, immutable caller data and one non-live reading summary',async({page})=>{
 await page.goto(fixture('paused'));await expect(region(page)).toHaveAttribute('tabindex','0');
 await expect(region(page)).not.toHaveAttribute('aria-live');await expect(page.getByRole('log')).toHaveCount(0);await expect(region(page).locator('..').getByRole('alert')).toHaveCount(0);await expect(region(page).locator('..').getByRole('status')).toHaveCount(0);
 const input=await page.getByLabel('原始输入',{exact:true}).textContent();
 await expect(region(page).locator('[data-log-id]').first()).toHaveAttribute('data-log-id','line-0');
 await expect(region(page).locator('[data-log-id]').nth(1)).toContainText('T0001');await expect(region(page).locator('[data-log-id]').nth(1)).toContainText('信息');
 await retained(page,'同内容新数组');await retained(page,'普通重渲染 0');await expect(page.getByLabel('原始输入',{exact:true})).toHaveText(input!);await expect(requests(page)).toHaveText('[]');
});

test('HTML, quotes, backslashes, terminal escapes and line breaks stay literal text',async({page})=>{
 await page.goto(fixture());await button(page,'纯文本日志').click();
 await expect(region(page)).toContainText('<script>window.logExecuted=true</script>');await expect(region(page)).toContainText('<img src=x onerror="window.logExecuted=true">');
 await expect(region(page)).toContainText('原始时间字符串');await expect(region(page)).toContainText("'引号'");await expect(region(page)).toContainText('第二行');
 expect(await region(page).locator('script,img,a').count()).toBe(0);expect(await page.evaluate(()=>Object.hasOwn(window,'logExecuted'))).toBe(false);
 expect(await region(page).locator('.ui-log-message').evaluate(element=>getComputedStyle(element).whiteSpace)).toBe('pre-wrap');
 await expect(requests(page)).toHaveText('[]');
});

test('initial true follows after measuring; initial false stays at top, neither moves focus or requests changes',async({page})=>{
 await page.goto(fixture());await expectBottom(page);await expect(button(page,'暂停跟随')).toBeVisible();await expect(requests(page)).toHaveText('[]');
 await expect(region(page)).not.toBeFocused();await page.goto(fixture('paused'));await expect.poll(()=>top(page)).toBe(0);await expect(button(page,'回到最新')).toBeVisible();await expect(requests(page)).toHaveText('[]');
});

test('actual append follows from old bottom even when the new scrollHeight is much larger',async({page})=>{
 await page.goto(fixture());await expectBottom(page);const oldTop=await top(page);
 await retained(page,'追加二十条');await expect(region(page).locator('[data-log-id]')).toHaveCount(100);await expectBottom(page);expect(await top(page)).toBeGreaterThan(oldTop);
 await retained(page,'普通重渲染 0');await retained(page,'同内容新数组');await expectBottom(page);await expect(requests(page)).toHaveText('[]');
});

test('4px old-bottom tolerance follows at the edge while a farther programmatic position is preserved without user callbacks',async({page})=>{
 await page.goto(fixture());await expectBottom(page);
 await region(page).evaluate(element=>{element.scrollTop=element.scrollHeight-element.clientHeight-4;});
 await retained(page,'追加二十条');await expectBottom(page);await expect(requests(page)).toHaveText('[]');
 await region(page).evaluate(element=>{element.scrollTop=element.scrollHeight-element.clientHeight-5;});const before=(await anchor(page))!;
 await retained(page,'追加二十条');await expectAnchor(page,before);expect(await distance(page)).toBeGreaterThan(5);await expect(requests(page)).toHaveText('[]');
});

test('real wheel reading protects history after rejected pause, same true rerenders and appends; same-value resume works',async({page})=>{
 await page.goto(fixture('reject'));await expectBottom(page);await wheel(page,-680);await expect(requests(page)).toHaveText('[false]');await expect(follow(page)).toHaveText('true');
 await expect(page.getByText('已暂停跟随 · 日志仍在接收',{exact:true})).toBeVisible();const before=(await anchor(page))!;
 await retained(page,'追加二十条');await retained(page,'普通重渲染 0');await retained(page,'同内容新数组');await expectAnchor(page,before);await expect(requests(page)).toHaveText('[false]');
 await region(page).focus();await page.keyboard.press('End');await expectBottom(page);await expect(button(page,'回到最新')).toBeVisible();await expect(requests(page)).toHaveText('[false]');
 await wheel(page,-400);const resume=button(page,'回到最新');await resume.evaluate(element=>{(window as unknown as {resumeNode:Element}).resumeNode=element;});await resume.click();await expectBottom(page);
 await expect(button(page,'暂停跟随')).toBeFocused();expect(await button(page,'暂停跟随').evaluate(element=>element===(window as unknown as {resumeNode:Element}).resumeNode)).toBe(true);
 await expect(requests(page)).toHaveText('[false]');await retained(page,'追加一条');await expectBottom(page);
});

test('real keyboard reading requests one pause; manual End keeps accepted pause and local scrolling contains the page',async({page})=>{
 await page.goto(fixture());await region(page).focus();const outer=await page.evaluate(()=>scrollY);await page.keyboard.press('PageUp');
 await expect(requests(page)).toHaveText('[false]');await expect(follow(page)).toHaveText('false');await expect(region(page)).toBeFocused();expect(await page.evaluate(()=>scrollY)).toBe(outer);
 await page.keyboard.press('End');await expectBottom(page);await expect(button(page,'回到最新')).toBeVisible();await retained(page,'追加二十条');expect(await distance(page)).toBeGreaterThan(4);await expect(requests(page)).toHaveText('[false]');
});

test('rejected pause button request does not create a reading hold and independent clicks can request again',async({page})=>{
 await page.goto(fixture('reject'));await expectBottom(page);await button(page,'暂停跟随').click();await expect(requests(page)).toHaveText('[false]');
 await expect(button(page,'暂停跟随')).toBeFocused();await retained(page,'追加二十条');await expectBottom(page);await button(page,'暂停跟随').click();await expect(requests(page)).toHaveText('[false,false]');
});

test('false rejects restore requests without jumping; explicit false-to-true acceptance resumes and keeps button identity',async({page})=>{
 await page.goto(fixture('paused&reject'));await wheel(page,800);const before=(await anchor(page))!;
 await button(page,'回到最新').click();await expect(requests(page)).toHaveText('[true]');await expect(follow(page)).toHaveText('false');await expectAnchor(page,before);
 await retained(page,'追加二十条');await expectAnchor(page,before);await button(page,'回到最新').click();await expect(requests(page)).toHaveText('[true,true]');await expectAnchor(page,before);
 await retained(page,'外部恢复');await expectBottom(page);await expect(button(page,'暂停跟随')).toBeFocused();await expect(requests(page)).toHaveText('[true,true]');
});

test('delayed acceptance restores only after follow actually becomes true',async({page})=>{
 const now=new Date('2026-10-24T05:00:00Z');await page.clock.install({time:now});await page.clock.pauseAt(now);
 await page.goto(fixture('paused&delay'));await expect.poll(()=>top(page)).toBe(0);await button(page,'回到最新').click();
 await expect(follow(page)).toHaveText('false');await expect.poll(()=>top(page)).toBe(0);await retained(page,'追加二十条');await expect.poll(()=>top(page)).toBe(0);
 await page.clock.runFor(160);await expect(follow(page)).toHaveText('true');await expectBottom(page);await expect(button(page,'暂停跟随')).toBeFocused();
});

test('paused ID anchor survives head trimming and ordinary replacement without scrollTop drift',async({page})=>{
 await page.goto(fixture('paused'));await wheel(page,2100);const before=(await anchor(page))!;expect(Number(before.id.slice(5))).toBeGreaterThan(10);
 const oldTop=await top(page);await retained(page,'裁剪前十条');await expect(region(page).locator('[data-log-id]')).toHaveCount(70);await expectAnchor(page,before);expect(await top(page)).toBeLessThan(oldTop);
 await retained(page,'同内容新数组');await retained(page,'普通重渲染 0');await expectAnchor(page,before);await expect(requests(page)).toHaveText('[]');
});

test('filtered-away anchor chooses the next surviving old ID; no successor chooses previous, no overlap starts at top',async({page})=>{
 await page.goto(fixture('paused'));await wheel(page,1800);const before=(await anchor(page))!,n=Number(before.id.slice(5));
 await retained(page,'过滤偶数位置');const expected=`line-${n%2===0?n:n+1}`;
 if(n%2===0)await expectAnchor(page,before);else{await expect.poll(async()=>(await anchor(page))?.id).toBe(expected);expect(Math.abs((await anchor(page))!.offset)).toBeLessThanOrEqual(1.5);}
 await retained(page,'只留旧序列前三条');await expect(region(page).locator('[data-log-id]')).toHaveCount(3);await expect.poll(()=>top(page)).toBe(0);await expect(region(page).locator('[data-log-id]').last()).toHaveAttribute('data-log-id','line-4');
 await retained(page,'替换无交集');await expect.poll(()=>top(page)).toBe(0);await expect(region(page).locator('[data-log-id]').first()).toHaveAttribute('data-log-id','line-1000');await expect(requests(page)).toHaveText('[]');
});

test('missing anchor with no successor retains the nearest surviving predecessor within the legal viewport range',async({page})=>{
 await page.goto(fixture('paused'));await wheel(page,3000);const before=(await anchor(page))!;expect(Number(before.id.slice(5))).toBeGreaterThan(18);
 await retained(page,'只留旧序列前十八条');await expect(region(page).locator('[data-log-id]')).toHaveCount(18);await expectBottom(page);expect(await top(page)).toBeGreaterThan(0);
 expect(await region(page).locator('[data-log-id="line-17"]').evaluate(element=>{const region=element.closest('.ui-log-region')!,r=element.getBoundingClientRect(),v=region.getBoundingClientRect();return r.bottom>v.top+region.clientTop&&r.top<v.top+region.clientTop+region.clientHeight;})).toBe(true);await expect(requests(page)).toHaveText('[]');
});

test('native scrollbar reading protects history after rejected pause and leaves a single request',async({page})=>{
 await page.goto(fixture('reject'));await expectBottom(page);const box=await region(page).boundingBox();expect(box).not.toBeNull();const before=await top(page);
 await page.mouse.click(box!.x+box!.width-8,box!.y+70);await expect.poll(()=>top(page)).toBeLessThan(before);
 await settled(page);
 await expect(requests(page)).toHaveText('[false]');await expect(button(page,'回到最新')).toBeVisible();const reading=(await anchor(page))!;
 await retained(page,'追加二十条');await expectAnchor(page,reading);await expect(requests(page)).toHaveText('[false]');
});

test('composing and modified reading keys do not become component navigation or follow requests',async({page})=>{
 await page.goto(fixture());await expectBottom(page);await region(page).focus();const before=await top(page);
 const prevented=await region(page).evaluate(element=>{
  const composing=new KeyboardEvent('keydown',{key:'PageUp',bubbles:true,cancelable:true,isComposing:true});element.dispatchEvent(composing);
  const legacy=new KeyboardEvent('keydown',{key:'ArrowUp',keyCode:229,bubbles:true,cancelable:true});element.dispatchEvent(legacy);
  const modified=new KeyboardEvent('keydown',{key:'Home',ctrlKey:true,bubbles:true,cancelable:true});element.dispatchEvent(modified);
  return [composing.defaultPrevented,legacy.defaultPrevented,modified.defaultPrevented];
 });
 expect(prevented).toEqual([false,false,false]);expect(await top(page)).toBe(before);await expect(requests(page)).toHaveText('[]');
});

test('same-stream clear goes to zero yet preserves rejected read hold when logs arrive again',async({page})=>{
 await page.goto(fixture('reject'));await expectBottom(page);await wheel(page,-600);await expect(requests(page)).toHaveText('[false]');
 await retained(page,'清空日志');await expect(region(page)).toContainText('尚无合成日志');await expect.poll(()=>top(page)).toBe(0);await retained(page,'追加二十条');
 await expect(region(page).locator('[data-log-id]')).toHaveCount(20);await expect.poll(()=>top(page)).toBe(0);await expect(button(page,'回到最新')).toBeVisible();await expect(requests(page)).toHaveText('[false]');
});

test('stream change resets only viewport state by current follow, reuses IDs and keeps focus/button nodes',async({page})=>{
 await page.goto(fixture('reject'));await wheel(page,-600);await expect(requests(page)).toHaveText('[false]');await button(page,'回到最新').focus();
 const node=await region(page).evaluate(element=>{(window as unknown as {logRegion:Element}).logRegion=element;return true;});expect(node).toBe(true);
 await retained(page,'切换日志流');await expect(page.getByLabel('当前日志流',{exact:true})).toHaveText('beta');await expectBottom(page);await expect(button(page,'暂停跟随')).toBeFocused();
 expect(await region(page).evaluate(element=>element===(window as unknown as {logRegion:Element}).logRegion)).toBe(true);await expect(requests(page)).toHaveText('[false]');
 await retained(page,'外部暂停');await retained(page,'切换日志流');await expect.poll(()=>top(page)).toBe(0);await expect(button(page,'回到最新')).toBeFocused();await expect(requests(page)).toHaveText('[false]');
});

test('queued user-frame work cannot restore a previous stream or an unmounted viewport',async({page})=>{
 await page.goto(fixture('paused'));await region(page).focus();await page.keyboard.press('PageDown');await retained(page,'切换日志流');
 await expect(page.getByLabel('当前日志流',{exact:true})).toHaveText('beta');await expect.poll(()=>top(page)).toBe(0);await retained(page,'切换挂载');await expect(region(page)).toHaveCount(0);
 await retained(page,'切换日志流');await retained(page,'切换挂载');await expect.poll(()=>top(page)).toBe(0);await expect(requests(page)).toHaveText('[]');
});

test('width reflow preserves ID and offset as far as row height permits without changing follow or external focus',async({page})=>{
 await page.goto(fixture('paused'));await wheel(page,1900);const before=(await anchor(page))!;await page.getByLabel('日志外字段',{exact:true}).focus();
 await retained(page,'切换宽度');await expectAnchor(page,before);await expect(page.getByLabel('日志外字段',{exact:true})).toBeFocused();await expect(requests(page)).toHaveText('[]');
 await wheel(page,650);const narrowAnchor=(await anchor(page))!;await retained(page,'切换宽度');
 const visible=await region(page).evaluate((element,id)=>{const row=Array.from(element.querySelectorAll<HTMLElement>('[data-log-id]')).find(row=>row.dataset.logId===id)!;const r=row.getBoundingClientRect(),v=element.getBoundingClientRect();return r.bottom>v.top+element.clientTop&&r.top<v.top+element.clientTop+element.clientHeight;},narrowAnchor.id);
 expect(visible).toBe(true);await expect(requests(page)).toHaveText('[]');
});

test('real divider drag preserves paused anchor and local viewport identity',async({page})=>{
 await page.goto(fixture('paused&split'));await wheel(page,2100);const before=(await anchor(page))!;
 await region(page).evaluate(element=>{(window as unknown as {logRegion:Element}).logRegion=element;});
 const separator=page.getByRole('separator'),box=await separator.boundingBox();expect(box).not.toBeNull();
 await page.mouse.move(box!.x+box!.width/2,box!.y+Math.min(100,box!.height/2));await page.mouse.down();await page.mouse.move(box!.x+150,box!.y+Math.min(100,box!.height/2),{steps:8});await page.mouse.up();
 await expectAnchor(page,before);expect(await region(page).evaluate(element=>element===(window as unknown as {logRegion:Element}).logRegion)).toBe(true);await expect(requests(page)).toHaveText('[]');
});

test('caller bounds 500 entries; LogView adds no hidden trimming and counts only given entries and discarded count',async({page})=>{
 await page.goto(fixture());await retained(page,'追加并限量');await expect(region(page).locator('[data-log-id]')).toHaveCount(500);await expect(page.getByText('显示 500 条 · 容量已丢弃 120 条',{exact:true})).toBeVisible();
 await expect(region(page).locator('[data-log-id]').first()).toHaveAttribute('data-log-id','line-120');await expect(region(page).locator('[data-log-id]').last()).toHaveAttribute('data-log-id','line-619');await expectBottom(page);
 await retained(page,'过滤偶数位置');await expect(region(page).locator('[data-log-id]')).toHaveCount(250);await expect(page.getByText('显示 250 条 · 容量已丢弃 120 条',{exact:true})).toBeVisible();await expect(requests(page)).toHaveText('[]');
});

test('invalid IDs show recoverable text without rows, callbacks, duplicate keys or repeated diagnostics',async({page})=>{
 const warnings:string[]=[];page.on('console',message=>{if(message.type()==='warning'&&message.text().includes('LogView'))warnings.push(message.text());});
 await page.goto(fixture());await retained(page,'重复日志 ID');await expect(region(page)).toContainText('日志数据无效');await expect(region(page).locator('[data-log-id]')).toHaveCount(0);
 await retained(page,'普通重渲染 0');await retained(page,'空日志 ID');expect(warnings).toHaveLength(1);await expect(requests(page)).toHaveText('[]');
 await retained(page,'恢复日志');await expect(region(page).locator('[data-log-id]')).toHaveCount(80);await retained(page,'空日志 ID');expect(warnings).toHaveLength(2);await expect(requests(page)).toHaveText('[]');
});

test('external Dialog focus and outer page scroll survive automatic append, resize and filtering',async({page})=>{
 await page.goto(fixture());await button(page,'打开外围弹窗').click();const dialog=page.getByRole('dialog');await expect(dialog).toBeFocused();await page.getByLabel('外围弹窗字段',{exact:true}).focus();await expect(page.getByLabel('外围弹窗字段',{exact:true})).toBeFocused();const outer=await page.evaluate(()=>scrollY);
 await retained(page,'追加二十条');await retained(page,'切换宽度');await retained(page,'过滤偶数位置');await expect(page.getByLabel('外围弹窗字段',{exact:true})).toBeFocused();expect(await page.evaluate(()=>scrollY)).toBe(outer);
 await page.keyboard.press('Escape');await expect(page.getByRole('dialog')).toHaveCount(0);await expect(button(page,'打开外围弹窗')).toBeFocused();
});

for(const theme of ['light','dark'])test(`long messages fit a narrow ${theme} viewport with keyboard focus and surrounding Dialog Escape`,async({page})=>{
 await page.goto(fixture('paused&narrow&dialog'));await page.evaluate(value=>document.documentElement.dataset.theme=value,theme);
 await button(page,'打开日志弹窗').click();await expect(page.getByRole('dialog',{name:'日志组合弹窗'})).toBeVisible();await region(page).focus();
 await expect(region(page)).toBeFocused();expect(await region(page).evaluate(element=>element.scrollWidth<=element.clientWidth+1)).toBe(true);
 await page.keyboard.press('PageDown');await expect.poll(()=>top(page)).toBeGreaterThan(0);await page.keyboard.press('Escape');await expect(page.getByRole('dialog')).toHaveCount(0);await expect(button(page,'打开日志弹窗')).toBeFocused();
});

test('icon follow control and caller actions share a named, keyboard usable toolbar without duplicating the text control',async({page})=>{
 await page.goto(fixture('icons&actions&compact'));await expectBottom(page);
 const pause=button(page,'暂停跟随'),exportAction=button(page,'导出契约日志');
 await expect(pause).toHaveAttribute('data-icon-only','true');await expect(pause).toHaveText('');
 await expect(exportAction).toHaveAttribute('data-icon-only','true');
 await expect(page.locator('.ui-log-actions').getByRole('button')).toHaveCount(2);
 await pause.evaluate(element=>{(window as unknown as {followNode:Element}).followNode=element;});
 await exportAction.focus();await expect(page.getByRole('tooltip')).toContainText('请求导出当前日志');
 await page.keyboard.press('Escape');await expect(page.getByRole('tooltip')).toHaveCount(0);await expect(exportAction).toBeFocused();
 await page.keyboard.press('Enter');await expect(page.getByLabel('日志动作请求',{exact:true})).toHaveText('1');await expect(requests(page)).toHaveText('[]');
 await pause.focus();await page.keyboard.press('Space');await expect(follow(page)).toHaveText('false');
 const latest=button(page,'回到最新');await expect(latest).toBeFocused();await expect(latest).toHaveText('');
 expect(await latest.evaluate(element=>element===(window as unknown as {followNode:Element}).followNode)).toBe(true);
 await retained(page,'追加二十条');expect(await distance(page)).toBeGreaterThan(4);
 await page.keyboard.press('Enter');await expectBottom(page);await expect(pause).toBeFocused();await expect(requests(page)).toHaveText('[false,true]');
});

test('icon follow preserves rejected requests, internal reading hold and same-value explicit resume',async({page})=>{
 await page.goto(fixture('icons&actions&reject'));await expectBottom(page);
 await button(page,'暂停跟随').click();await expect(requests(page)).toHaveText('[false]');await expect(button(page,'暂停跟随')).toBeFocused();
 await retained(page,'追加二十条');await expectBottom(page);await wheel(page,-500);await expect(requests(page)).toHaveText('[false,false]');
 const reading=(await anchor(page))!;await retained(page,'追加二十条');await expectAnchor(page,reading);
 await button(page,'导出契约日志').click();await expect(page.getByLabel('日志动作请求',{exact:true})).toHaveText('1');await expectAnchor(page,reading);
 await button(page,'回到最新').click();await expectBottom(page);await expect(button(page,'暂停跟随')).toBeFocused();await expect(requests(page)).toHaveText('[false,false]');
 await wheel(page,-400);await button(page,'回到最新').focus();await retained(page,'切换日志流');await expectBottom(page);await expect(button(page,'暂停跟随')).toBeFocused();
 await expect(requests(page)).toHaveText('[false,false,false]');
});

test('icon recovery waits for controlled acceptance while caller actions leave the paused anchor unchanged',async({page})=>{
 await page.goto(fixture('icons&actions&paused&reject'));await wheel(page,800);const reading=(await anchor(page))!;
 await button(page,'回到最新').click();await expect(requests(page)).toHaveText('[true]');await expect(follow(page)).toHaveText('false');await expectAnchor(page,reading);
 await retained(page,'追加二十条');await expectAnchor(page,reading);await retained(page,'外部恢复');await expectBottom(page);await expect(button(page,'暂停跟随')).toBeFocused();
});

for(const theme of ['light','dark'])test(`icon toolbar actions wrap locally and retain accessible names in a narrow ${theme} log`,async({page})=>{
 await page.goto(fixture('icons&actions&compact&narrow'));await page.evaluate(value=>document.documentElement.dataset.theme=value,theme);
 const actions=page.locator('.ui-log-actions'),buttons=actions.getByRole('button');
 await expect(buttons).toHaveCount(2);await expect(button(page,'暂停跟随')).toHaveAttribute('aria-label','暂停跟随');
 expect(await actions.evaluate(element=>element.scrollWidth<=element.clientWidth+1)).toBe(true);
 expect(await region(page).evaluate(element=>element.scrollWidth<=element.clientWidth+1)).toBe(true);
 const actionBox=await button(page,'导出契约日志').boundingBox(),followBox=await button(page,'暂停跟随').boundingBox();
 expect(actionBox!.width).toBe(30);expect(followBox!.width).toBe(30);expect(Math.abs(actionBox!.y-followBox!.y)).toBeLessThan(.1);
 await button(page,'暂停跟随').hover();await expect(page.getByRole('tooltip')).toHaveText('暂停跟随');
 await page.screenshot({path:test.info().outputPath(`icon-toolbar-${theme}.png`)});
});


test('public viewportHeight follows valid caller sizing without changing paused anchors or focus',async({page})=>{
 await page.goto(fixture('paused&compact&height=410'));
 await expect.poll(()=>region(page).evaluate(element=>element.getBoundingClientRect().height)).toBe(410);
 await wheel(page,900);const reading=(await anchor(page))!;
 const outside=page.getByLabel('日志外字段',{exact:true});await outside.fill('保留外部焦点');
 await retained(page,'增高日志视口');
 await expect.poll(()=>region(page).evaluate(element=>element.getBoundingClientRect().height)).toBe(520);
 await expectAnchor(page,reading);await expect(outside).toBeFocused();
 await retained(page,'缩短日志视口');
 await expect.poll(()=>region(page).evaluate(element=>element.getBoundingClientRect().height)).toBe(240);
 await expectAnchor(page,reading);await expect(outside).toBeFocused();await expect(requests(page)).toHaveText('[]');
});

for(const value of ['', '0','-20','Infinity','NaN'])test(`viewportHeight ${JSON.stringify(value)} retains safe default sizing`,async({page})=>{
 await page.goto(fixture(value===''?'':`height=${value}`));
 await expect.poll(()=>region(page).evaluate(element=>element.getBoundingClientRect().height)).toBe(320);
 await expectBottom(page);await expect(requests(page)).toHaveText('[]');
});

test('wide centered Dialog supports title dragging and stays bounded when the viewport narrows',async({page})=>{
 await page.goto(fixture('dialog&wide'));await button(page,'打开日志弹窗').click();
 const dialog=page.getByRole('dialog',{name:'日志组合弹窗',exact:true});await expect(dialog).toBeVisible();
 await dialog.evaluate(async element=>{await Promise.all(element.getAnimations().map(animation=>animation.finished.catch(()=>{})));});
 const before=(await dialog.boundingBox())!;expect(before.width).toBe(800);
 const header=(await dialog.locator('header').first().boundingBox())!,x=header.x+70,y=header.y+25;
 await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+60,y+30,{steps:6});await page.mouse.up();
 await expect.poll(async()=>(await dialog.boundingBox())!.x).toBeCloseTo(before.x+60,0);
 await page.setViewportSize({width:620,height:700});
 await expect.poll(async()=>{const box=(await dialog.boundingBox())!;return Math.min(box.x,box.y,620-box.x-box.width,700-box.y-box.height);}).toBeGreaterThanOrEqual(-1);
 expect((await dialog.boundingBox())!.width).toBe(580);
 await expect(dialog.getByRole('button',{name:'关闭弹窗',exact:true})).toBeInViewport();
 await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);await expect(button(page,'打开日志弹窗')).toBeFocused();
});

for(const theme of ['light','dark'])for(const density of ['standard','compact'])test(`level rows have text, semantic surfaces and left markers / ${density} / ${theme}`,async({page})=>{
 await page.goto(fixture(density==='compact'?'paused&compact':'paused'));await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
 const labels=region(page).locator('.ui-log-level');
 for(const label of ['调试','信息','进度','警告','错误'])await expect(labels.filter({hasText:label}).first()).toBeVisible();
 const tones=await region(page).locator('.ui-log-entry').evaluateAll(rows=>rows.slice(0,5).map(row=>{
  const style=getComputedStyle(row),label=getComputedStyle(row.querySelector('.ui-log-level')!);
  return {background:style.backgroundColor,marker:style.borderLeftColor,width:style.borderLeftWidth,labelBorder:label.borderTopWidth,label:label.color};
 }));
 expect(new Set(tones.map(tone=>tone.background)).size).toBe(5);
 for(const tone of tones){expect(tone.background).not.toBe('rgba(0, 0, 0, 0)');expect(tone.width).toBe('3px');expect(tone.labelBorder).toBe('1px');}
 expect(await region(page).evaluate(element=>element.scrollWidth<=element.clientWidth+1)).toBe(true);
 await page.screenshot({path:test.info().outputPath(`level-rows-${density}-${theme}.png`)});
});

test('forced colors keeps textual levels and visible row boundaries',async({page})=>{
 await page.emulateMedia({forcedColors:'active'});await page.goto(fixture('paused&compact'));
 for(const level of ['debug','info','progress','warning','error']){
  const row=region(page).locator(`[data-level=${level}]`).first();
  expect(await row.evaluate(element=>getComputedStyle(element).borderLeftWidth)).toBe('3px');
  await expect(row.locator('.ui-log-level')).not.toHaveText('');
 }
});
