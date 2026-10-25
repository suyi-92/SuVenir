import path from 'node:path';
import {expect,test,type Locator,type Page} from '@playwright/test';

const fixture=(query='')=>`/@fs/${path.resolve('tests/visual-fixtures/popover.html').replaceAll('\\','/')}?${query}`;
const panel=(page:Page)=>page.getByRole('dialog',{name:'契约浮层',exact:true});
const trigger=(page:Page)=>page.getByRole('button',{name:'打开契约浮层',exact:true});
const parent=(page:Page)=>page.getByRole('dialog',{name:'父级弹窗',exact:true});
async function clickAt(page:Page,locator:Locator){const box=await locator.boundingBox();expect(box).not.toBeNull();await page.mouse.click(box!.x+box!.width/2,box!.y+box!.height/2);}
async function clickActualTarget(page:Page,locator:Locator){
 await locator.scrollIntoViewIfNeeded();
 const box=await locator.boundingBox();expect(box).not.toBeNull();
 const point={x:box!.x+box!.width/2,y:box!.y+box!.height/2};
 expect(await locator.evaluate((target,point)=>{const hit=document.elementFromPoint(point.x,point.y);return hit===target||!!hit&&target.contains(hit);},point)).toBe(true);
 await page.mouse.click(point.x,point.y);
}
async function open(page:Page,query=''){
 await page.goto(fixture(query));if(new URLSearchParams(query).has('dialog'))await page.getByRole('button',{name:'打开父级弹窗'}).click();
 await trigger(page).click();await expect(panel(page)).toBeVisible();
}
async function released(page:Page){
 await expect(panel(page)).toHaveCount(0);await expect(page.locator('.ui-select-menu,[data-ui-menu-content]')).toHaveCount(0);
 await expect(page.locator('[data-ui-select-pointer-scope]')).toHaveCount(0);await expect(page.locator('body')).not.toHaveCSS('pointer-events','none');await expect(page.locator('body')).not.toHaveAttribute('data-scroll-locked');
}
test.beforeEach(async({page})=>{const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));(page as Page&{contractErrors:string[]}).contractErrors=errors;});
test.afterEach(async({page})=>expect((page as Page&{contractErrors:string[]}).contractErrors).toEqual([]));

test('Popover preserves its shared trigger ref/events, names its Portal, and keeps repeated checkbox edits open',async({page})=>{
 await page.goto(fixture());await page.getByRole('button',{name:'通过 ref 聚焦浮层触发器'}).click();await expect(trigger(page)).toBeFocused();
 await page.keyboard.press('Space');await expect(panel(page)).toBeVisible();await expect(trigger(page)).toHaveAttribute('aria-expanded','true');await expect(trigger(page)).toHaveAttribute('aria-haspopup','dialog');
 await expect(panel(page)).toHaveAccessibleDescription('用于验证公共字段和浮层的实际组合。');expect(await panel(page).evaluate(el=>!document.getElementById('root')!.contains(el))).toBe(true);
 await expect(panel(page).getByRole('textbox',{name:'浮层第一个字段'})).toBeFocused();await expect(page.locator('button button')).toHaveCount(0);
 await expect(page.getByLabel('浮层触发点击次数')).toHaveText('1');expect(Number(await page.getByLabel('浮层触发按键次数').textContent())).toBeGreaterThan(0);
 const checkbox=panel(page).getByRole('checkbox',{name:'连续调整选项'});await checkbox.click();await expect(checkbox).toBeChecked();await checkbox.click();await expect(checkbox).not.toBeChecked();await expect(panel(page)).toBeVisible();
 await panel(page).getByRole('button',{name:'关闭契约浮层',exact:true}).click();await released(page);await expect(trigger(page)).toBeFocused();
 await trigger(page).click();await expect(page.getByLabel('浮层触发指针次数')).toHaveText('1');await expect(page.getByLabel('浮层触发点击次数')).toHaveText('2');
 await page.keyboard.press('Escape');await released(page);await expect(trigger(page)).toBeFocused();await expect(trigger(page)).toHaveAttribute('aria-expanded','false');
});

test('explicit autofocus wins and Tab/Shift+Tab cycle within the nonmodal content',async({page})=>{
 await open(page,'autofocus');await expect(panel(page).getByRole('textbox',{name:'浮层自动聚焦字段'})).toBeFocused();
 for(const key of ['Tab','Shift+Tab'])for(let index=0;index<20;index++){
  await page.keyboard.press(key);expect(await panel(page).evaluate(el=>el.contains(document.activeElement))).toBe(true);
 }
 await page.keyboard.press('Escape');await released(page);await expect(trigger(page)).toBeFocused();
});

test('content without business focus targets focuses its panel and remains keyboard dismissible',async({page})=>{
 await open(page,'empty');await expect(panel(page)).toBeFocused();await expect(panel(page)).toContainText('只有说明文字');
 await page.keyboard.press('Escape');await released(page);await expect(trigger(page)).toBeFocused();
});

for(const initial of ['hiddenAutofocus','invisibleAutofocus','invisibleFirst','inertAutofocus','disabledAutofocus'])test(`initial focus skips ${initial} and reaches the next usable public field`,async({page})=>{
 await open(page,`focus=${initial}`);await expect(panel(page).getByRole('textbox',{name:'浮层第一个字段'})).toBeFocused();
 await page.keyboard.press('Escape');await released(page);await expect(trigger(page)).toBeFocused();
});

test('a later visible autofocus remains preferred after an unusable autofocus candidate',async({page})=>{
 await open(page,'focus=hiddenAutofocus&autofocus');await expect(panel(page).getByRole('textbox',{name:'浮层自动聚焦字段'})).toBeFocused();
 await page.keyboard.press('Escape');await released(page);await expect(trigger(page)).toBeFocused();
});

test('outside clicks preserve the actual target focus and action while clicking the trigger closes normally',async({page})=>{
 await open(page);const outside=page.getByRole('textbox',{name:'页面外部字段'});await outside.click();await expect(panel(page)).toHaveCount(0);await expect(outside).toBeFocused();
 await outside.fill('外部输入仍可编辑');await trigger(page).click();await page.getByRole('button',{name:'页面背景动作',exact:true}).click();
 await released(page);await expect(page.getByLabel('页面背景动作次数')).toHaveText('1');await expect(page.getByRole('button',{name:'页面背景动作',exact:true})).toBeFocused();
 await trigger(page).click();await trigger(page).click();await released(page);await expect(trigger(page)).toBeFocused();
});

for(const disabled of ['disabled','loading'])test(`${disabled} trigger stays disabled and cannot request opening`,async({page})=>{
 await page.goto(fixture(disabled));await expect(trigger(page)).toBeDisabled();await clickAt(page,trigger(page));await expect(panel(page)).toHaveCount(0);await expect(page.getByLabel('浮层开关请求')).toHaveText('[]');
 if(disabled==='loading')await expect(trigger(page)).toHaveAttribute('aria-busy','true');
});

test('the trigger original preventDefault handler remains authoritative',async({page})=>{
 await page.goto(fixture('prevented'));await trigger(page).click();await expect(page.getByLabel('浮层触发点击次数')).toHaveText('1');await expect(page.getByLabel('浮层开关请求')).toHaveText('[]');await expect(panel(page)).toHaveCount(0);
});

test('controlled refusal of open and close stays truthful; direct external updates do not emit requests',async({page})=>{
 await page.goto(fixture('rejectOpen'));await trigger(page).click();await expect(page.getByLabel('浮层开关请求')).toHaveText('[true]');await expect(panel(page)).toHaveCount(0);await expect(trigger(page)).toHaveAttribute('aria-expanded','false');
 await page.getByRole('button',{name:'接受浮层请求'}).click();await trigger(page).click();await panel(page).getByRole('checkbox',{name:'拒绝关闭浮层'}).click();
 await panel(page).getByRole('button',{name:'关闭契约浮层',exact:true}).click();await page.keyboard.press('Escape');
 await expect(panel(page)).toHaveAttribute('data-state','open');await expect(trigger(page)).toHaveAttribute('aria-expanded','true');await expect(page.getByLabel('浮层开关请求')).toHaveText('[true,true,false,false]');
 // Direct consumer state changes, without an outside pointer dismissal first.
 await page.getByRole('button',{name:'外部关闭浮层'}).evaluate(el=>(el as HTMLButtonElement).click());await released(page);
 await page.getByRole('button',{name:'外部打开浮层'}).evaluate(el=>(el as HTMLButtonElement).click());await expect(panel(page)).toBeVisible();await expect(page.getByLabel('浮层开关请求')).toHaveText('[true,true,false,false]');
 await panel(page).getByRole('checkbox',{name:'拒绝关闭浮层'}).click();await page.keyboard.press('Escape');await released(page);
});

for(const operation of ['禁用浮层触发器','移除浮层触发器'])test(`${operation} leaves a usable focus fallback and can recover its trigger`,async({page})=>{
 await open(page);await panel(page).getByRole('button',{name:operation,exact:true}).click();
 if(operation==='禁用浮层触发器')await expect(trigger(page)).toBeDisabled();else await expect(trigger(page)).toHaveCount(0);
 await panel(page).getByRole('button',{name:'关闭契约浮层',exact:true}).click();await released(page);
 expect(await page.evaluate(()=>{const active=document.activeElement;return !!active?.isConnected&&!(active instanceof HTMLButtonElement&&active.disabled)&&!active.closest('[data-state="closed"]');})).toBe(true);
 await page.getByRole('textbox',{name:'页面外部字段'}).click();await expect(page.getByRole('textbox',{name:'页面外部字段'})).toBeFocused();
 await page.getByRole('button',{name:'恢复浮层触发器'}).click();await trigger(page).click();await expect(panel(page)).toBeVisible();await page.keyboard.press('Escape');await released(page);
});

test('conditional unmount and re-open release Portal, focus guards and pointer/scroll locks',async({page})=>{
 await open(page);await panel(page).getByRole('button',{name:'卸载浮层',exact:true}).click();await released(page);await expect(trigger(page)).toHaveCount(0);
 await page.getByRole('button',{name:'页面背景动作',exact:true}).click();await expect(page.getByLabel('页面背景动作次数')).toHaveText('1');
 await page.getByRole('button',{name:'重新挂载浮层'}).click();await trigger(page).click();await expect(panel(page)).toBeVisible();
 await panel(page).getByRole('combobox',{name:'浮层选择'}).click();await expect(page.getByRole('listbox')).toBeVisible();
 await page.getByRole('button',{name:'外部卸载浮层',includeHidden:true}).evaluate(el=>(el as HTMLButtonElement).click());await released(page);
 await page.getByRole('button',{name:'重新挂载浮层'}).click();await trigger(page).click();await page.keyboard.press('Escape');await released(page);
 await page.getByRole('button',{name:'页面背景动作',exact:true}).click();await expect(page.getByLabel('页面背景动作次数')).toHaveText('2');
});

test('closing Popover to open a new Dialog preserves the new field focus',async({page})=>{
 await open(page);await panel(page).getByRole('button',{name:'打开新详情弹窗'}).click();const details=page.getByRole('dialog',{name:'新详情弹窗',exact:true});
 await expect(panel(page)).toHaveCount(0);await expect(details.getByRole('textbox',{name:'详情焦点字段'})).toBeFocused();await page.waitForTimeout(220);await expect(details.getByRole('textbox',{name:'详情焦点字段'})).toBeFocused();
 await page.keyboard.press('Tab');expect(await details.evaluate(el=>el.contains(document.activeElement))).toBe(true);
 await page.keyboard.press('Escape');await expect(details).toHaveCount(0);await released(page);
});

for(const child of ['Select','Menu'])test(`Dialog → Popover → ${child} closes one layer per Escape and preserves selection actions`,async({page})=>{
 await open(page,'dialog');const control=child==='Select'?panel(page).getByRole('combobox',{name:'浮层选择'}):panel(page).getByRole('button',{name:'浮层操作菜单'});
 await control.click();const inner=page.getByRole(child==='Select'?'listbox':'menu');await expect(inner).toBeVisible();await page.keyboard.press('Escape');await expect(inner).toHaveCount(0);await expect(panel(page)).toBeVisible();await expect(parent(page)).toBeVisible();await expect(control).toBeFocused();
 await control.click();
 if(child==='Select'){await page.getByRole('option',{name:'Beta',exact:true}).click();await expect(page.getByLabel('浮层选择值')).toHaveText('beta');}
 else{await page.getByRole('menuitem',{name:'执行浮层菜单操作',exact:true}).click();await expect(page.getByLabel('浮层菜单动作次数')).toHaveText('1');}
 await expect(inner).toHaveCount(0);await expect(panel(page)).toBeVisible();await page.keyboard.press('Escape');await expect(panel(page)).toHaveCount(0);await expect(parent(page)).toBeVisible();await expect(trigger(page)).toBeFocused();
 await page.keyboard.press('Escape');await expect(parent(page)).toHaveCount(0);await released(page);await expect(page.getByRole('button',{name:'打开父级弹窗'})).toBeFocused();
});

for(const child of ['Select','Menu'])test(`one backdrop press dismisses only the top ${child}/Popover layer and never reaches background actions`,async({page})=>{
 await open(page,'dialog');const control=child==='Select'?panel(page).getByRole('combobox',{name:'浮层选择'}):panel(page).getByRole('button',{name:'浮层操作菜单'});await control.click();
 const background=page.getByRole('button',{name:'页面背景动作',exact:true,includeHidden:true}),inner=page.getByRole(child==='Select'?'listbox':'menu');
 await expect(inner).toBeVisible();await clickAt(page,background);await expect(inner).toHaveCount(0);await expect(panel(page)).toBeVisible();await expect(parent(page)).toBeVisible();await expect(page.getByLabel('页面背景动作次数')).toHaveText('0');
 await clickAt(page,background);await expect(panel(page)).toHaveCount(0);await expect(parent(page)).toBeVisible();await expect(page.getByLabel('页面背景动作次数')).toHaveText('0');
 await clickAt(page,background);await expect(parent(page)).toHaveCount(0);await released(page);await expect(page.getByLabel('页面背景动作次数')).toHaveText('0');
 await background.click();await expect(page.getByLabel('页面背景动作次数')).toHaveText('1');
});

test('a page Popover remains dismissible by the first click after its nested Menu closes',async({page})=>{
 await open(page);await panel(page).getByRole('button',{name:'浮层操作菜单'}).click();const menu=page.getByRole('menu');await expect(menu).toBeVisible();
 const outside=page.getByRole('textbox',{name:'页面外部字段',includeHidden:true});await clickAt(page,outside);await expect(menu).toHaveCount(0);await expect(panel(page)).toBeVisible();
 await outside.click();await expect(panel(page)).toHaveCount(0);await expect(outside).toBeFocused();await released(page);
});

test('ContextMenu in a nested Popover restores its real trigger and preserves subsequent outside dismissal',async({page})=>{
 await open(page,'dialog');const region=panel(page).getByRole('button',{name:'浮层右键区域'}),menu=page.getByRole('menu',{name:'浮层右键菜单'});
 await region.click({button:'right'});await expect(menu).toBeVisible();await page.keyboard.press('Escape');await expect(menu).toHaveCount(0);await expect(region).toBeFocused();await expect(panel(page)).toBeVisible();await expect(parent(page)).toBeVisible();
 await region.click({button:'right'});await expect(menu).toBeVisible();const background=page.getByRole('button',{name:'页面背景动作',exact:true,includeHidden:true});
 await clickAt(page,background);await expect(menu).toHaveCount(0);await expect(panel(page)).toBeVisible();await expect(parent(page)).toBeVisible();
 await clickAt(page,background);await expect(panel(page)).toHaveCount(0);await expect(parent(page)).toBeVisible();await expect(page.getByLabel('页面背景动作次数')).toHaveText('0');
 await page.keyboard.press('Escape');await expect(parent(page)).toHaveCount(0);await released(page);
});

for(const context of ['page','dialog'])test(`Select in Popover preserves a single real click and focus on its ${context} field`,async({page})=>{
 await open(page,context==='dialog'?'dialog':'');await panel(page).getByRole('combobox',{name:'浮层选择'}).click();await expect(page.getByRole('listbox')).toBeVisible();
 const outside=page.getByRole('textbox',{name:context==='dialog'?'父级字段':'页面外部字段',includeHidden:true});await clickAt(page,outside);
 await expect(page.getByRole('listbox')).toHaveCount(0);await expect(outside).toBeFocused();await outside.fill('一次点击后继续输入');await expect(outside).toHaveValue('一次点击后继续输入');
 if(context==='dialog'){await expect(parent(page)).toBeVisible();await expect(page.getByLabel('页面背景动作次数')).toHaveText('0');}
 // The child now releases its locks as soon as an ancestor accepts closure.
 // Its disappearance can precede the Popover's visual exit: only an open panel
 // is actionable, and either accepted outside-close path must finish unmounting.
 if(await panel(page).and(page.locator('[data-state="open"]')).count())await panel(page).getByRole('button',{name:'关闭契约浮层',exact:true}).click();
 await expect(panel(page)).toHaveCount(0);
 if(context==='dialog'){await page.keyboard.press('Escape');await expect(parent(page)).toHaveCount(0);}await released(page);
});

for(const context of ['page','dialog'])for(const target of ['input','button'])test(`Select in ${context} Popover allows one native click on a sibling ${target}`,async({page})=>{
 await open(page,context==='dialog'?'dialog':'');
 await panel(page).getByRole('combobox',{name:'浮层选择'}).click();await expect(page.getByRole('listbox')).toBeVisible();
 // Select temporarily aria-hides lower layers, without hiding their real pixels.
 const surface=page.locator('[data-ui-popover-content][data-state="open"]');
 await expect(surface).toHaveAttribute('data-ui-select-pointer-scope','');
 const sibling=target==='input'?surface.getByRole('textbox',{name:'浮层第一个字段',includeHidden:true}):surface.getByRole('button',{name:'浮层同级动作',exact:true,includeHidden:true});
 await clickActualTarget(page,sibling);
 await expect(page.getByRole('listbox')).toHaveCount(0);await expect(sibling).toBeFocused();await expect(panel(page)).toHaveAttribute('data-state','open');
 await expect(page.getByLabel('浮层开关请求')).toHaveText('[true]');
 if(target==='input'){await sibling.fill('原生一次点击后输入');await expect(sibling).toHaveValue('原生一次点击后输入');}
 else await expect(page.getByLabel('浮层同级动作次数')).toHaveText('1');
 if(context==='dialog'){await expect(parent(page)).toHaveAttribute('data-state','open');await expect(page.getByLabel('页面背景动作次数')).toHaveText('0');}
 await page.keyboard.press('Escape');await expect(panel(page)).toHaveCount(0);
 if(context==='dialog'){await page.keyboard.press('Escape');await expect(parent(page)).toHaveCount(0);}await released(page);
});

test('rejected outside pointer close does not suppress a later independent focus exit or duplicate requests',async({page})=>{
 await open(page,'rejectClose');const outside=page.getByRole('textbox',{name:'页面外部字段'}),requests=page.getByLabel('浮层开关请求');
 await outside.click();await expect(outside).toBeFocused();await expect(panel(page)).toHaveAttribute('data-state','open');await expect(requests).toHaveText('[true,false]');
 await panel(page).getByRole('textbox',{name:'浮层第一个字段'}).focus();await panel(page).getByRole('checkbox',{name:'拒绝关闭浮层'}).click();
 await outside.focus();await expect(panel(page)).toHaveCount(0);await expect(outside).toBeFocused();await expect(requests).toHaveText('[true,false,false]');await released(page);
});

test('a nested controlled Menu can reject its deferred outside close without changing visibility',async({page})=>{
 await open(page,'controlledMenu&rejectMenu');await panel(page).getByRole('button',{name:'浮层操作菜单'}).click();const menu=page.getByRole('menu');await expect(menu).toBeVisible();
 await clickAt(page,page.getByRole('textbox',{name:'页面外部字段',includeHidden:true}));await expect(page.getByLabel('子菜单开关请求')).toHaveText('[true,false]');await expect(menu).toBeVisible();await expect(page.locator('.ui-popover[data-state="open"]')).toBeVisible();
 await page.getByRole('button',{name:'外部关闭子菜单',includeHidden:true}).evaluate(el=>(el as HTMLButtonElement).click());await expect(menu).toHaveCount(0);
 await panel(page).getByRole('button',{name:'浮层操作菜单'}).click();await expect(menu).toBeVisible();await expect(page.getByLabel('子菜单开关请求')).toHaveText('[true,false,true]');
});

for(const update of ['外部关闭子菜单','外部卸载子菜单'])test(`a newer ${update} during the same outside pointer cancels the pending Menu request`,async({page})=>{
 await open(page,'controlledMenu');await panel(page).getByRole('button',{name:'浮层操作菜单'}).click();await expect(page.getByRole('menu')).toBeVisible();
 // Register after Radix's listeners. A consumer update later in the real
 // pointer dispatch must invalidate the close queued earlier in that dispatch.
 await page.evaluate(label=>document.addEventListener('pointerdown',()=>{
  [...document.querySelectorAll('button')].find(button=>button.textContent===label)?.click();
 },{once:true}),update);
 await clickAt(page,page.getByRole('textbox',{name:'页面外部字段',includeHidden:true}));await expect(page.getByRole('menu')).toHaveCount(0);
 await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));await expect(page.getByLabel('子菜单开关请求')).toHaveText('[true]');
 await page.getByRole('button',{name:'恢复子菜单',includeHidden:true}).evaluate(el=>(el as HTMLButtonElement).click());
 if(!await panel(page).count())await trigger(page).click();await panel(page).getByRole('button',{name:'浮层操作菜单'}).click();await expect(page.getByRole('menu')).toBeVisible();await expect(page.getByLabel('子菜单开关请求')).toHaveText('[true,true]');
 await page.keyboard.press('Escape');await expect(page.getByRole('menu')).toHaveCount(0);await page.keyboard.press('Escape');await released(page);
});

test('NumberField in nested Popover cancels its draft before either enclosing layer',async({page})=>{
 await open(page,'dialog');const field=panel(page).getByRole('spinbutton',{name:'浮层精确数值'});await field.fill('0.8');await page.keyboard.press('Escape');
 await expect(field).toHaveValue('0.2');await expect(panel(page)).toHaveAttribute('data-state','open');await expect(parent(page)).toHaveAttribute('data-state','open');await page.waitForTimeout(220);await expect(panel(page)).toBeVisible();
 await page.keyboard.press('Escape');await expect(panel(page)).toHaveCount(0);await expect(parent(page)).toBeVisible();await page.keyboard.press('Escape');await expect(parent(page)).toHaveCount(0);await released(page);
});

for(const mode of ['keyboard','pointer'])test(`Slider ${mode} cancellation in nested Popover cannot commit on the old release`,async({page})=>{
 await open(page,'dialog');const control=panel(page).getByRole('slider',{name:'浮层滑块'});await control.scrollIntoViewIfNeeded();
 if(mode==='keyboard'){await control.focus();await page.keyboard.down('ArrowRight');}
 else{const box=(await control.boundingBox())!;await page.mouse.move(box.x+box.width*0.6,box.y+box.height/2);await page.mouse.down();await page.mouse.move(box.x+box.width*0.8,box.y+box.height/2,{steps:4});}
 await page.keyboard.press('Escape');await expect(panel(page)).toHaveAttribute('data-state','open');await expect(parent(page)).toHaveAttribute('data-state','open');await expect(page.getByLabel('浮层滑块完成')).toHaveText('[]');
 if(mode==='keyboard')await page.keyboard.up('ArrowRight');else await page.mouse.up();
 await page.waitForTimeout(220);await expect(panel(page)).toBeVisible();await expect(page.getByLabel('浮层滑块完成')).toHaveText('[]');
 await page.keyboard.press('Escape');await expect(panel(page)).toHaveCount(0);await expect(parent(page)).toBeVisible();await page.keyboard.press('Escape');await expect(parent(page)).toHaveCount(0);await released(page);
});

for(const theme of ['light','dark'])test(`long content remains bounded and scrollable at every narrow-window corner in ${theme}`,async({page})=>{
 await page.setViewportSize({width:960,height:680});await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);
 for(const edge of ['top-left','top-right','bottom-left','bottom-right']){
  await open(page,`long&narrow&edge=${edge}`);await expect(page.locator('html')).toHaveAttribute('data-theme',theme);
  const box=(await panel(page).boundingBox())!;expect(box.x).toBeGreaterThanOrEqual(0);expect(box.y).toBeGreaterThanOrEqual(0);expect(box.x+box.width).toBeLessThanOrEqual(960);expect(box.y+box.height).toBeLessThanOrEqual(680);
  expect(await panel(page).evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);expect(await page.locator('html').evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
  expect(await panel(page).evaluate(el=>[el,...el.querySelectorAll('*')].some(node=>node instanceof HTMLElement&&node.scrollHeight>node.clientHeight+1&&['auto','scroll'].includes(getComputedStyle(node).overflowY)))).toBe(true);
  await panel(page).getByRole('button',{name:'末尾操作',exact:true}).click();await expect(page.getByLabel('浮层末尾动作次数')).toHaveText('1');await expect(panel(page)).toBeVisible();
  await page.keyboard.press('Escape');await released(page);
 }
});

test('a trigger inside a scroll container opens a usable Portal and survives scrolling then reopening',async({page})=>{
 await page.goto(fixture('scroll&narrow'));const host=page.getByTestId('popover-scroll-host');await host.evaluate(el=>el.scrollTop=180);await trigger(page).click();await expect(panel(page)).toBeVisible();
 expect(await panel(page).evaluate(el=>!el.closest('[data-testid="popover-scroll-host"]'))).toBe(true);const box=(await panel(page).boundingBox())!;expect(box.width).toBeGreaterThan(0);
 await page.keyboard.press('Escape');await released(page);await host.evaluate(el=>el.scrollTop=250);await trigger(page).click();await expect(panel(page)).toBeVisible();await page.keyboard.press('Escape');await released(page);
});
