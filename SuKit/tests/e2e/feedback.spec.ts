import {test,expect,type Page} from '@playwright/test';
const fixture=(query='')=>`/@fs/${process.cwd().replaceAll('\\','/')}/tests/visual-fixtures/behavior.html?case=feedback&${query}`;
async function clock(page:Page){await page.clock.install({time:new Date('2026-10-22T12:00:00Z')});await page.clock.pauseAt(new Date('2026-10-22T12:00:01Z'));}

test('Button loading preserves geometry, name, disabled and busy; standalone Spinner alone announces',async({page})=>{
 await page.goto(fixture());const names=['sm 保存原有文字占位','md 保存原有文字占位','加载图标按钮'];
 const before=await Promise.all(names.map(name=>page.getByRole('button',{name,exact:true}).boundingBox()));
 await page.getByRole('checkbox',{name:'加载按钮'}).click();
 for(let i=0;i<names.length;i++){
  const button=page.getByRole('button',{name:names[i],exact:true});await expect(button).toBeDisabled();await expect(button).toHaveAttribute('aria-busy','true');
  const after=(await button.boundingBox())!;expect(after.width).toBe(before[i]!.width);expect(after.height).toBe(before[i]!.height);
  await expect(button.getByRole('status')).toHaveCount(0);await expect(button.locator('.ui-loading')).toHaveAttribute('aria-hidden','true');
 }
 const statuses=page.getByRole('status');await expect(statuses).toHaveCount(3);expect(await statuses.allTextContents()).toEqual(['小内容加载中','内容加载中','大内容加载中']);
 for(const [index,size] of [12,16,24].entries()){
  const ring=statuses.nth(index).locator('.ui-spinner');await expect(ring).toHaveCSS('position','static');await expect(ring).toHaveCSS('width',`${size}px`);expect((await statuses.nth(index).boundingBox())!.width).toBe(size);
 }
 await page.getByRole('checkbox',{name:'加载按钮'}).click();await expect(page.getByRole('button',{name:names[0]})).toBeEnabled();await expect(page.getByRole('button',{name:names[0]})).not.toHaveAttribute('aria-busy');
});

test('controlled Progress handles finite limits, non-finite values and unknown progress without invented percentages',async({page})=>{
 for(const {value,max,now,limit,text} of [
  {value:'0',max:'100',now:'0',limit:'100',text:'0%'},{value:'50',max:'200',now:'50',limit:'200',text:'25%'},
  {value:'100',max:'100',now:'100',limit:'100',text:'100%'},{value:'-9',max:'100',now:'0',limit:'100',text:'0%'},
  {value:'999',max:'100',now:'100',limit:'100',text:'100%'},...['null','NaN','Infinity','-Infinity'].map(value=>({value,max:'100',now:null,limit:'100',text:'进度未知'})),
  ...['0','-1','NaN','Infinity'].map(max=>({value:'20',max,now:'20',limit:'100',text:'20%'})),
 ]){
  await page.goto(fixture(`value=${value}&max=${max}`));const bar=page.getByRole('progressbar',{name:'契约进度'});
  await expect(bar).toHaveAttribute('aria-valuemax',limit);await expect(bar).toHaveAttribute('aria-valuetext',text);await expect(bar).toHaveAccessibleDescription('受控进度说明，不执行任务。');
  if(now===null){await expect(bar).not.toHaveAttribute('aria-valuenow');await expect(bar).toHaveAttribute('data-state','indeterminate');}
  else await expect(bar).toHaveAttribute('aria-valuenow',now);
 }
});

test('omitted and null Progress values show a moving waiting bar without percentages and honor reduced motion',async({page})=>{
 for(const query of ['value=null','omit-value']){
  await page.emulateMedia({reducedMotion:'no-preference'});await page.goto(fixture(query));
  const bar=page.getByRole('progressbar',{name:'契约进度'}),indicator=bar.locator('.ui-progress-indicator');
  await expect(bar).toHaveAttribute('data-state','indeterminate');await expect(bar).not.toHaveAttribute('aria-valuenow');
  await expect(bar).toHaveAttribute('aria-valuetext','进度未知');await expect(indicator).toHaveCSS('animation-name','ui-progress-travel');
  const initial=await indicator.evaluate(element=>getComputedStyle(element).transform);
  await expect.poll(()=>indicator.evaluate(element=>getComputedStyle(element).transform)).not.toBe(initial);
  await page.emulateMedia({reducedMotion:'reduce'});await expect(indicator).toHaveCSS('animation-name','none');
  await expect(bar).not.toHaveAttribute('aria-valuenow');await expect(bar).toHaveAttribute('aria-valuetext','进度未知');
 }
 await page.goto(fixture('value=50&max=200'));
 const known=page.getByRole('progressbar',{name:'契约进度'});
 await expect(known).toHaveAttribute('data-state','loading');await expect(known).toHaveAttribute('aria-valuenow','50');
 await expect(known).toHaveAttribute('aria-valuetext','25%');await expect(known.locator('.ui-progress-indicator')).toHaveCSS('animation-name','none');
});

test('Toast bounds bursts, deduplicates active messages, closes by API/manual and keeps focus',async({page})=>{
 await page.goto(fixture('duration=10000'));const trigger=page.getByRole('button',{name:'重复发送',exact:true});await trigger.click();await expect(trigger).toBeFocused();
 await expect(page.locator('.ui-toast')).toHaveCount(1);await expect(page.getByRole('status')).toHaveCount(4); // three spinners plus one Radix announcement
 await expect(page.getByRole('status').filter({hasText:'测试短消息'})).toHaveAttribute('aria-live','polite');
 await page.getByRole('button',{name:'通过接口关闭'}).click();await expect(page.locator('.ui-toast')).toHaveCount(0);
 await page.getByRole('button',{name:'连续发送',exact:true}).click();await expect(page.locator('.ui-toast')).toHaveCount(3);expect(await page.locator('.ui-toast-message').allTextContents()).toEqual(['连续消息 2','连续消息 3','连续消息 4']);
 await page.getByRole('button',{name:'关闭通知：连续消息 3',exact:true}).click();await expect(page.locator('.ui-toast')).toHaveCount(2);await expect(page.getByRole('alert')).toContainText('持久错误');
});

test('Toast hover and focus pause the remaining lifetime; duplicates do not extend it',async({page})=>{
 await clock(page);await page.goto(fixture());await page.getByRole('button',{name:'发送通知',exact:true}).click();await page.clock.runFor(400);
 await page.getByRole('button',{name:'重复发送',exact:true}).click();await page.clock.runFor(601);await expect(page.locator('.ui-toast')).toHaveCount(0);
 await page.getByRole('button',{name:'发送通知',exact:true}).click();await page.clock.runFor(400);await page.locator('.ui-toast').hover();await page.clock.runFor(3000);await expect(page.locator('.ui-toast')).toHaveCount(1);
 await page.mouse.move(1,1);await page.clock.runFor(599);await expect(page.locator('.ui-toast')).toHaveCount(1);await page.clock.runFor(2);await expect(page.locator('.ui-toast')).toHaveCount(0);
 const source=page.getByRole('button',{name:'发送通知',exact:true});await source.click();await expect(page.locator('.ui-toast')).toBeVisible();
 // Let the new Radix instance install its pause listeners and two-frame announcement.
 await page.clock.runFor(34);await expect(page.getByRole('status').filter({hasText:'测试短消息'})).toHaveCount(1);
 await page.keyboard.press('F8');await expect(page.locator('.ui-toast-viewport')).toBeFocused();await page.keyboard.press('Tab');await expect(page.locator('.ui-toast')).toBeFocused();await page.clock.runFor(3000);await expect(page.locator('.ui-toast')).toHaveCount(1);
 await page.keyboard.press('Escape');await expect(page.locator('.ui-toast')).toHaveCount(0);await expect(source).toBeFocused();await page.clock.runFor(3000);await expect(page.getByRole('alert')).toContainText('持久错误');
});

test('Toast provider unmount cleans timers and a fresh provider starts independently',async({page})=>{
 await clock(page);await page.goto(fixture());await page.getByRole('button',{name:'发送通知',exact:true}).click();await page.getByRole('button',{name:'切换通知 Provider'}).click();await expect(page.locator('.ui-toast-host')).toHaveCount(0);await page.clock.runFor(3000);
 await page.getByRole('button',{name:'切换通知 Provider'}).click();await page.getByRole('button',{name:'发送通知',exact:true}).click();await page.clock.runFor(999);await expect(page.locator('.ui-toast')).toHaveCount(1);await page.clock.runFor(2);await expect(page.locator('.ui-toast')).toHaveCount(0);
});

test('Toast is keyboard accessible in an existing Dialog and Escape closes one layer only',async({page})=>{
 await page.goto(fixture('duration=10000'));await page.getByRole('button',{name:'发送通知',exact:true}).click();await page.getByRole('button',{name:'打开通知弹窗'}).click();const dialog=page.getByRole('dialog',{name:'通知共存弹窗'}),field=dialog.getByRole('textbox');
 await expect(field).toBeFocused();await expect(dialog.locator('.ui-toast')).toHaveCount(1);await expect(page.locator('.ui-toast-host')).not.toHaveAttribute('aria-hidden','true');
 await page.keyboard.press('F8');await page.keyboard.press('Tab');expect(await dialog.evaluate(el=>el.contains(document.activeElement))).toBe(true);expect(await page.locator('.ui-toast').evaluate(el=>el.contains(document.activeElement))).toBe(true);
 await page.keyboard.press('Escape');await expect(dialog).toBeVisible();await expect(page.locator('.ui-toast')).toHaveCount(0);await expect(field).toBeFocused();
 await dialog.getByRole('button',{name:'发送弹窗通知',exact:true}).click();await expect(dialog.getByRole('button',{name:'发送弹窗通知',exact:true})).toBeFocused();
 await dialog.getByRole('button',{name:'弹窗内通知菜单',exact:true}).click();await page.keyboard.press('Escape');await expect(page.getByRole('menu')).toHaveCount(0);await expect(dialog).toBeVisible();await expect(page.locator('.ui-toast')).toHaveCount(1);
 await page.keyboard.press('F8');await page.keyboard.press('Tab');await page.keyboard.press('Escape');await expect(dialog).toBeVisible();await expect(page.locator('.ui-toast')).toHaveCount(0);
 await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);await expect(page.getByRole('button',{name:'打开通知弹窗'})).toBeFocused();await expect(page.locator('body')).not.toHaveCSS('pointer-events','none');
});

test('menu actions notify once, retain their return focus and release pointer locks with Toast present',async({page})=>{
 await page.goto(fixture('duration=10000'));await page.getByRole('button',{name:'通知菜单',exact:true}).click();await page.getByRole('menuitem',{name:'从菜单发送通知',exact:true}).click();
 await expect(page.locator('.ui-toast-message')).toHaveText('测试短消息');await expect(page.getByRole('button',{name:'通知菜单',exact:true})).toBeFocused();
 await page.getByRole('button',{name:'打开通知弹窗'}).click();const dialog=page.getByRole('dialog',{name:'通知共存弹窗'});await expect(dialog.getByRole('textbox')).toBeFocused();
 await dialog.getByRole('button',{name:'弹窗内通知菜单',exact:true}).click();await page.getByRole('menuitem',{name:'菜单内发送通知',exact:true}).click();await expect(page.locator('.ui-toast-message')).toHaveText(['测试短消息','弹窗菜单通知']);await expect(dialog.getByRole('button',{name:'弹窗内通知菜单',exact:true})).toBeFocused();
 const region=dialog.getByLabel('通知右键区域',{exact:true});await region.click({button:'right'});await page.getByRole('menuitem',{name:'右键发送通知',exact:true}).click();await expect(region).toBeFocused();await expect(page.locator('.ui-toast-message')).toHaveText(['测试短消息','弹窗菜单通知','弹窗右键通知']);
 await dialog.getByRole('button',{name:'关闭弹窗',exact:true}).click();await expect(dialog).toHaveCount(0);await expect(page.getByRole('button',{name:'打开通知弹窗'})).toBeFocused();await expect(page.locator('.ui-toast-host')).toHaveCount(1);await expect(page.locator('.ui-toast')).toHaveCount(3);await expect(page.locator('body')).not.toHaveCSS('pointer-events','none');await expect(page.locator('body')).not.toHaveAttribute('data-scroll-locked');
 await page.getByRole('button',{name:'关闭通知：弹窗菜单通知',exact:true}).click();await expect(page.locator('.ui-toast')).toHaveCount(2);
});

test('existing long Toasts remain scrollable and closable after moving into a Dialog',async({page})=>{
 await page.goto(fixture('duration=10000'));
 for(let i=1;i<=3;i++){
  await page.getByRole('textbox',{name:'通知内容',exact:true}).fill(`通知 ${i}：`+'较长中文通知需要保留滚动内容和关闭入口。'.repeat(20));
  await page.getByRole('button',{name:'发送通知',exact:true}).click();
 }
 await page.getByRole('button',{name:'打开通知弹窗',exact:true}).click();const dialog=page.getByRole('dialog',{name:'通知共存弹窗',exact:true}),viewport=dialog.locator('.ui-toast-viewport');
 await expect(dialog.getByRole('textbox')).toBeFocused();expect(await viewport.evaluate(el=>el.scrollHeight>el.clientHeight)).toBe(true);
 for(const i of [3,2,1]){
  await dialog.getByRole('button',{name:new RegExp(`^关闭通知：通知 ${i}：`)}).click();
  await expect(dialog.locator('.ui-toast')).toHaveCount(i-1);await expect(dialog).toBeVisible();
 }
 await expect(dialog.getByRole('textbox')).toBeFocused();await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);
 await expect(page.getByRole('button',{name:'打开通知弹窗',exact:true})).toBeFocused();await expect(page.locator('body')).not.toHaveCSS('pointer-events','none');await expect(page.locator('body')).not.toHaveAttribute('data-scroll-locked');
});

for(const theme of ['light','dark'] as const){
 test(`feedback long Chinese at minimum viewport and reduced motion / ${theme}`,async({page})=>{
  await page.setViewportSize({width:960,height:680});await page.emulateMedia({reducedMotion:'reduce'});await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await page.goto(fixture('duration=10000'));
  await expect(page.locator('.ui-spinner').first()).toHaveCSS('animation-name','none');await expect(page.locator('.ui-progress-indicator')).toHaveCSS('animation-name','none');
  const text='长中文通知需要完整换行并保留关闭入口，同时不改变当前操作焦点或造成最小窗口的横向溢出。'.repeat(3);await page.getByRole('textbox',{name:'通知内容'}).fill(text);await page.getByRole('button',{name:'发送通知',exact:true}).click();
  await expect(page.locator('.ui-toast-message')).toHaveText(text);expect(await page.locator('.ui-toast').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  const box=(await page.locator('.ui-toast').boundingBox())!;expect(box.x).toBeGreaterThanOrEqual(0);expect(box.y).toBeGreaterThanOrEqual(0);expect(box.x+box.width).toBeLessThanOrEqual(960);expect(box.y+box.height).toBeLessThanOrEqual(680);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 });
}
