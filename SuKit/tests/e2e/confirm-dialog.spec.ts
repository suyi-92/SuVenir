import {test,expect,type Page} from '@playwright/test';
import {fileURLToPath} from 'node:url';
const fixture=(query='')=>`/@fs/${fileURLToPath(new URL('../visual-fixtures/confirm-dialog.html',import.meta.url)).replaceAll('\\','/')}?${query}`;
const dialog=(page:Page)=>page.getByRole('alertdialog',{name:/处理目标/});
const open=async(page:Page)=>{await page.getByRole('button',{name:'打开确认框',exact:true}).click();await expect(dialog(page)).toBeFocused();};
const unlock=async(page:Page)=>expect.poll(()=>page.locator('body').evaluate(node=>getComputedStyle(node).pointerEvents)).not.toBe('none');

for(const intent of ['', 'delete'])test(`alertdialog ${intent||'confirm'} starts at its named panel, keeps request-only confirmation and blocks backdrop`,async({page})=>{
 await page.goto(fixture(`manual&${intent}`));await open(page);
 const panel=dialog(page);await expect(panel).toHaveAttribute('aria-modal','true');await expect(panel).toHaveAccessibleDescription('确认只提出请求，实际结果由调用方决定。');
 await expect(panel.getByRole('button',{name:'关闭弹窗'})).toHaveCount(0);
 await panel.getByRole('button',{name:'执行确认',exact:true}).click();await expect(panel).toHaveAttribute('data-state','open');await expect(page.getByLabel('确认动作次数')).toHaveText('1');await expect(page.getByLabel('确认请求次数')).toHaveText('0');
 await page.mouse.click(5,5);await expect(panel).toBeVisible();await expect(page.getByLabel('背景动作次数')).toHaveText('0');await expect(page.getByLabel('确认请求次数')).toHaveText('0');
 await page.keyboard.press('Escape');await expect(panel).toHaveCount(0);await expect(page.getByRole('button',{name:'打开确认框',exact:true})).toBeFocused();await unlock(page);
});

test('cancel and Escape honor a refused close without hiding or losing focus',async({page})=>{
 await page.goto(fixture('manual&reject'));await open(page);const cancel=dialog(page).getByRole('button',{name:'取消',exact:true});
 await cancel.click();await expect(page.getByLabel('确认请求次数')).toHaveText('1');await expect(cancel).toBeFocused();
 await page.keyboard.press('Escape');await expect(page.getByLabel('确认请求次数')).toHaveText('2');await expect(dialog(page)).toHaveAttribute('data-state','open');await expect(cancel).toBeFocused();
});

test('real rapid double click and Enter run once, busy blocks user close and keeps modal focus',async({page})=>{
 const now=new Date('2026-10-24T04:00:00Z');await page.clock.install({time:now});await page.clock.pauseAt(now);await page.goto(fixture());await open(page);
 await dialog(page).getByRole('button',{name:'执行确认',exact:true}).dblclick();
 await expect(page.getByLabel('确认动作次数')).toHaveText('1');await expect(dialog(page).getByRole('button',{name:'执行确认',exact:true})).toBeDisabled();await expect(dialog(page).getByRole('button',{name:'取消',exact:true})).toBeDisabled();await expect(dialog(page)).toBeFocused();
 await page.keyboard.press('Enter');await page.keyboard.press('Escape');await page.mouse.click(5,5);
 await expect(page.getByLabel('确认请求次数')).toHaveText('0');await expect(page.getByLabel('确认动作次数')).toHaveText('1');await expect(dialog(page)).toBeVisible();
 await page.clock.runFor(900);await expect(dialog(page).getByRole('alert')).toHaveText('目标甲处理失败，请重试。');await expect(dialog(page).getByRole('button',{name:'取消',exact:true})).toBeFocused();
});

test('opening busy and becoming idle preserves the named panel',async({page})=>{
 await page.goto(fixture('initialBusy'));await open(page);
 await expect(dialog(page)).toHaveAttribute('aria-busy','true');
 await page.evaluate(()=>window.confirmFixture.finish());await expect(dialog(page)).toBeFocused();
 await page.keyboard.press('Space');await expect(dialog(page)).toBeVisible();await expect(page.getByLabel('确认请求次数')).toHaveText('0');
});

test('error remains in a single live node through rerenders and retry belongs to the caller',async({page})=>{
 await page.clock.install();await page.goto(fixture());await open(page);await dialog(page).getByRole('button',{name:'执行确认',exact:true}).click();await page.clock.runFor(900);
 const error=dialog(page).getByRole('alert');await expect(error).toHaveCount(1);await error.evaluate(node=>node.setAttribute('data-probe','same-error'));
 await page.evaluate(()=>window.confirmFixture.rerender());await expect(dialog(page).getByRole('alert')).toHaveAttribute('data-probe','same-error');await page.clock.runFor(6000);await expect(error).toBeVisible();
 await dialog(page).getByRole('button',{name:'执行确认',exact:true}).click();await expect(error).toHaveCount(0);await expect(page.getByLabel('确认动作次数')).toHaveText('2');await page.clock.runFor(900);await expect(dialog(page).getByRole('alert')).toHaveText('目标甲处理失败，请重试。');
 await dialog(page).getByRole('button',{name:'取消',exact:true}).click();await expect(dialog(page)).toHaveCount(0);await unlock(page);
});

test('the caller can end busy with external close, target change or unmount; late work cannot overwrite a new target',async({page})=>{
 await page.clock.install();await page.goto(fixture());await open(page);await dialog(page).getByRole('button',{name:'执行确认',exact:true}).click();
 await page.evaluate(()=>window.confirmFixture.target());await expect(dialog(page)).toHaveAccessibleName('处理目标乙？');await page.clock.runFor(900);await expect(dialog(page).getByRole('alert')).toHaveCount(0);await expect(page.getByLabel('完成目标')).toBeEmpty();
 await dialog(page).getByRole('button',{name:'执行确认',exact:true}).click();await page.evaluate(()=>window.confirmFixture.close());await expect(dialog(page)).toHaveCount(0);await open(page);await page.clock.runFor(900);await expect(dialog(page).getByRole('alert')).toHaveCount(0);
 await dialog(page).getByRole('button',{name:'执行确认',exact:true}).click();await page.evaluate(()=>window.confirmFixture.unmount());await expect(dialog(page)).toHaveCount(0);await page.clock.runFor(900);await expect(page.getByLabel('完成目标')).toBeEmpty();await unlock(page);
});

for(const source of ['menu','context'])test(`${source} hands focus to alertdialog and cancel returns to its actual trigger`,async({page})=>{
 await page.goto(fixture('manual'));
 const trigger=source==='menu'?page.getByRole('button',{name:'更多确认入口',exact:true}):page.getByLabel('确认右键区域',{exact:true});
 if(source==='menu')await trigger.click();else await trigger.click({button:'right'});
 await page.getByRole('menuitem',{name:source==='menu'?'菜单请求确认':'右键请求确认',exact:true}).click();
 await expect(dialog(page)).toBeFocused();await expect(page.getByRole('menu')).toHaveCount(0);
 await dialog(page).getByRole('button',{name:'取消',exact:true}).click();await expect(dialog(page)).toHaveCount(0);await expect(trigger).toBeFocused();await unlock(page);
});

test('nested side dialog survives cancel and one Escape only closes the top modal',async({page})=>{
 await page.goto(fixture('manual'));await page.getByRole('button',{name:'打开详情侧栏',exact:true}).click();
 const parent=page.getByRole('dialog',{name:'确认父侧栏',exact:true}),trigger=parent.getByRole('button',{name:'侧栏删除入口',exact:true});await trigger.click();await expect(dialog(page)).toBeFocused();
 await page.keyboard.press('Escape');await expect(dialog(page)).toHaveCount(0);await expect(parent).toBeVisible();await expect(trigger).toBeFocused();
 await page.keyboard.press('Escape');await expect(parent).toHaveCount(0);await expect(page.getByRole('button',{name:'打开详情侧栏',exact:true})).toBeFocused();await unlock(page);
});

test('deleting the trigger and its parent returns to a surviving page control',async({page})=>{
 await page.goto(fixture('remove'));await page.getByRole('button',{name:'打开详情侧栏',exact:true}).click();await page.getByRole('button',{name:'侧栏删除入口',exact:true}).click();await dialog(page).getByRole('button',{name:'执行确认',exact:true}).click();
 await expect(dialog(page)).toHaveCount(0);await expect(page.getByRole('dialog',{name:'确认父侧栏',exact:true})).toHaveCount(0);await expect(page.getByRole('button',{name:'打开详情侧栏',exact:true})).toBeFocused();await unlock(page);
});

test('Select keeps the alertdialog pointer boundary and one subsequent native click reaches its sibling',async({page})=>{
 await page.goto(fixture('manual&controls'));await open(page);const panel=dialog(page);
 await panel.getByRole('combobox',{name:'确认内选择',exact:true}).click();await page.getByRole('option',{name:'选项乙',exact:true}).click();
 await panel.getByRole('textbox',{name:'确认内后继字段',exact:true}).click();await expect(panel.getByRole('textbox',{name:'确认内后继字段',exact:true})).toBeFocused();
 await page.mouse.click(5,5);await expect(panel).toBeVisible();await expect(page.getByLabel('背景动作次数')).toHaveText('0');await panel.getByRole('button',{name:'取消',exact:true}).click();await unlock(page);
});

test('Combobox and nonmodal Popover consume the first Escape and leave confirmation intact',async({page})=>{
 await page.goto(fixture('manual&controls'));await open(page);const panel=dialog(page),combo=panel.getByRole('combobox',{name:'确认内搜索',exact:true});
 await combo.click();await combo.fill('乙');await expect(page.getByRole('option',{name:'候选乙',exact:true})).toBeVisible();await page.keyboard.press('Escape');await expect(page.getByRole('listbox')).toHaveCount(0);await expect(panel).toBeVisible();await expect(combo).toBeFocused();
 await panel.getByRole('button',{name:'打开确认内浮层',exact:true}).click();const popover=page.getByRole('dialog',{name:'确认内浮层',exact:true});await expect(popover).toHaveAttribute('aria-modal','false');await expect(popover.getByRole('textbox',{name:'确认浮层字段',exact:true})).toBeFocused();
 await page.keyboard.press('Escape');await expect(popover).toHaveCount(0);await expect(panel).toBeVisible();await expect(panel.getByRole('button',{name:'打开确认内浮层',exact:true})).toBeFocused();await page.keyboard.press('Escape');await expect(panel).toHaveCount(0);await unlock(page);
});

test('an existing Toast moves into the alertdialog, remains operable, and preserves remaining time after close',async({page})=>{
 const now=new Date();await page.clock.install({time:now});await page.clock.pauseAt(now);await page.goto(fixture('manual'));await page.getByRole('button',{name:'发送已有通知',exact:true}).click();await expect(page.locator('.ui-toast[data-state="open"]')).toHaveCount(1);await page.clock.runFor(300);await open(page);
 await expect(dialog(page).locator('.ui-toast[data-state="open"]')).toHaveCount(1);await page.keyboard.press('F8');await expect(dialog(page).locator('.ui-toast-viewport')).toBeFocused();await page.keyboard.press('Tab');await expect(dialog(page).locator('.ui-toast[data-state="open"]')).toBeFocused();await page.keyboard.press('Escape');await expect(dialog(page).locator('.ui-toast[data-state="open"]')).toHaveCount(0);await expect(dialog(page)).toBeVisible();
 await page.clock.runFor(200);await dialog(page).getByRole('button',{name:'取消',exact:true}).click();await expect(dialog(page)).toHaveCount(0);
 await page.getByRole('button',{name:'发送已有通知',exact:true}).click();await expect(page.locator('.ui-toast[data-state="open"]')).toHaveCount(1);await page.clock.runFor(300);await open(page);await dialog(page).getByRole('button',{name:'取消',exact:true}).click();await expect(dialog(page)).toHaveCount(0);
 await page.clock.runFor(500);await expect(page.locator('.ui-toast[data-state="open"]')).toHaveCount(1);await page.clock.runFor(300);await expect(page.locator('.ui-toast[data-state="open"]')).toHaveCount(0);await unlock(page);
});

for(const theme of ['light','dark'])for(const width of [1280,960])test(`${theme} ${width} long content stays within viewport and reduced-motion is honored`,async({page})=>{
 await page.setViewportSize({width,height:680});await page.emulateMedia({reducedMotion:'reduce'});await page.addInitScript(value=>localStorage.setItem('mono-theme',value),theme);await page.goto(fixture('manual&long&delete'));await open(page);const panel=dialog(page),bounds=await panel.boundingBox();
 expect(bounds).not.toBeNull();expect(bounds!.x).toBeGreaterThanOrEqual(0);expect(bounds!.x+bounds!.width).toBeLessThanOrEqual(width);expect(bounds!.y+bounds!.height).toBeLessThanOrEqual(680);
 expect(await page.locator('html').evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);expect(await panel.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
 const duration=await panel.evaluate(node=>getComputedStyle(node).animationDuration);expect(parseFloat(duration)).toBeLessThanOrEqual(.01);await page.keyboard.press('Tab');await expect(panel.getByRole('button',{name:'取消',exact:true})).toBeFocused();await page.keyboard.press('Tab');await expect(panel.getByRole('button',{name:'执行确认',exact:true})).toBeFocused();
});

for(const theme of ['light','dark']){
 test(`${theme} confirmation drags by default, preserves its draft, recenters and stays inside the viewport`,async({page})=>{
  await page.emulateMedia({reducedMotion:'reduce'});await page.addInitScript(value=>localStorage.setItem('mono-theme',value),theme);
  await page.goto(fixture('manual&controls'));await open(page);
  const panel=dialog(page),field=panel.getByRole('textbox',{name:'确认内后继字段',exact:true});
  await expect(panel).toHaveAttribute('data-draggable','true');await field.fill('确认草稿');
  const before=(await panel.boundingBox())!;
  const drag=async(dx:number,dy:number)=>{
   const header=(await panel.locator('header').boundingBox())!,x=header.x+60,y=header.y+25;
   await page.mouse.move(x,y);await expect(panel.locator('header')).toHaveCSS('cursor','default');await page.mouse.down();await page.mouse.move(x+dx,y+dy,{steps:6});await expect(panel.locator('header')).toHaveCSS('cursor','default');await page.mouse.up();
  };
  await drag(110,60);
  await expect.poll(async()=>Math.round((await panel.boundingBox())!.x-before.x)).toBe(110);
  await expect.poll(async()=>Math.round((await panel.boundingBox())!.y-before.y)).toBe(60);
  await expect(field).toBeFocused();await expect(field).toHaveValue('确认草稿');
  await panel.getByRole('heading',{name:'处理目标甲？',exact:true}).dblclick();
  await expect.poll(async()=>Math.round((await panel.boundingBox())!.x-before.x)).toBe(0);
  await expect.poll(async()=>Math.round((await panel.boundingBox())!.y-before.y)).toBe(0);
  await drag(5000,5000);await page.setViewportSize({width:960,height:680});
  await expect.poll(async()=>{
   const box=(await panel.boundingBox())!;
   return Math.min(box.x,box.y,960-box.x-box.width,680-box.y-box.height);
  }).toBeGreaterThanOrEqual(-1);
  await expect(field).toHaveValue('确认草稿');await expect(page.getByLabel('确认动作次数')).toHaveText('0');
  await panel.getByRole('button',{name:'取消',exact:true}).click();await expect(panel).toHaveCount(0);await open(page);
  await expect.poll(async()=>{
   const box=(await panel.boundingBox())!;
   return Math.max(Math.abs(box.x-(960-box.width)/2),Math.abs(box.y-(680-box.height)/2));
  }).toBeLessThan(1);
  await expect(panel).toBeFocused();
 });

 test(`${theme} confirmation accepts an explicit false to keep its title fixed`,async({page})=>{
  await page.emulateMedia({reducedMotion:'reduce'});await page.addInitScript(value=>localStorage.setItem('mono-theme',value),theme);
  await page.goto(fixture('manual&fixed'));await open(page);const panel=dialog(page),before=(await panel.boundingBox())!;
  await expect(panel).not.toHaveAttribute('data-draggable');
  const header=(await panel.locator('header').boundingBox())!,x=header.x+60,y=header.y+25;
  await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+110,y+60,{steps:6});await page.mouse.up();
  const after=(await panel.boundingBox())!;expect(after.x).toBeCloseTo(before.x);expect(after.y).toBeCloseTo(before.y);
  await panel.getByRole('button',{name:'取消',exact:true}).click();await expect(panel).toHaveCount(0);await unlock(page);
 });
}
