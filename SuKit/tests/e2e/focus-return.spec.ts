import {test,expect,type Locator} from '@playwright/test';
import {fileURLToPath} from 'node:url';
const fixture=(query='')=>`/@fs/${fileURLToPath(new URL('../visual-fixtures/focus-return.html',import.meta.url)).replaceAll('\\','/')}?${query}`;
const focusStyle=(target:Locator)=>target.evaluate(element=>{
 const style=getComputedStyle(element);
 return {outline:style.outlineStyle,shadow:style.boxShadow,border:style.borderColor};
});

for(const kind of ['dialog','modeless','confirm'])test(`opening and reopening the named ${kind} never focuses a descendant`,async({page})=>{
 const confirm=kind==='confirm';
 await page.addInitScript(()=>{
  const events:string[]=[];Object.assign(window,{openingFocus:events});
  document.addEventListener('focusin',event=>{
   const node=event.target;
   if(node instanceof HTMLElement&&node.closest('.ui-dialog'))events.push(node.matches('.ui-dialog')?'panel':node.tagName);
  },true);
 });
 await page.goto(fixture(kind==='modeless'?'eager&modeless':'eager'));
 const trigger=page.getByRole('button',{name:confirm?'打开确认':'直接方式',exact:true});
 const panel=page.getByRole(confirm?'alertdialog':'dialog',{name:confirm?'确认处理':'准备参数检查'});
 for(const key of ['Tab','Shift+Tab']){
  await page.evaluate(()=>(window as any).openingFocus.length=0);
  if(key==='Tab')await trigger.click();else await trigger.press('Enter');
  await expect(panel).toBeFocused();
  await panel.evaluate(async node=>{await Promise.all(node.getAnimations().map(a=>a.finished.catch(()=>{})));});
  expect(await page.evaluate(()=>(window as any).openingFocus)).toEqual(['panel']);
  await page.keyboard.press(key);
  const field=panel.getByRole('textbox',{name:'嵌套字段'});
  const target=key==='Tab'?(confirm?field:panel.getByRole('button',{name:'关闭弹窗'})):(confirm?panel.getByRole('button',{name:'确认',exact:true}):field);
  await expect(target).toBeFocused();
  if(kind==='modeless'){
   await page.keyboard.press(key==='Tab'?'Shift+Tab':'Tab');
   expect(await panel.evaluate(node=>node.contains(document.activeElement))).toBe(false);
  }
  await field.click();await page.keyboard.type('abc');await expect(field).toHaveValue('abc');
  await page.keyboard.press('Escape');await expect(panel).toHaveCount(0);await expect(trigger).toBeFocused();
 }
});

for(const theme of ['', 'no-theme'])test(`first pointer menu opens read-only panel and returns without tooltip or focus ring (${theme||'theme'})`,async({page})=>{
 await page.goto(fixture(theme));
 const trigger=page.getByRole('button',{name:'参数操作',exact:true});
 const ordinary=await focusStyle(trigger);
 await trigger.click();
 await page.getByRole('menuitem',{name:'检查准备参数',exact:true}).click();
 const panel=page.getByRole('dialog',{name:'准备参数检查',exact:true});
 await expect(panel).toBeFocused();
 await expect(panel.getByRole('button',{name:'关闭弹窗',exact:true})).not.toBeFocused();
 await panel.getByRole('button',{name:'关闭弹窗',exact:true}).click();
 await expect(panel).toHaveCount(0);
 await expect(trigger).toBeFocused();
 await expect.poll(()=>focusStyle(trigger)).toEqual(ordinary);
 await page.waitForTimeout(850);
 await expect(page.getByRole('tooltip')).toHaveCount(0);
 await page.keyboard.press('Tab');await page.keyboard.press('Shift+Tab');
 await expect(trigger).toBeFocused();
 await expect(page.getByRole('tooltip')).toHaveText('参数操作说明');
 expect((await focusStyle(trigger)).shadow).not.toBe(ordinary.shadow);
});

test('pointer return permits fresh hover and keyboard Dialog focus remains visible',async({page})=>{
 await page.goto(fixture());
 const trigger=page.getByRole('button',{name:'直接方式',exact:true});
 await trigger.hover();await expect(page.getByRole('tooltip')).toHaveText('直接方式的补充说明');
 await trigger.click();
 const panel=page.getByRole('dialog',{name:'准备参数检查',exact:true});
 await expect(panel).toBeFocused();
 await panel.getByRole('button',{name:'关闭弹窗'}).click();
 await expect(trigger).toBeFocused();
 await page.waitForTimeout(850);await expect(page.getByRole('tooltip')).toHaveCount(0);
 await page.mouse.move(0,0);await trigger.hover();
 await expect(page.getByRole('tooltip')).toHaveText('直接方式的补充说明');
 await page.keyboard.press('Enter');
 const close=panel.getByRole('button',{name:'关闭弹窗'});
 await expect(panel).toBeFocused();await page.keyboard.press('Tab');await expect(close).toBeFocused();
 expect((await focusStyle(close)).shadow).not.toBe('none');
 await page.keyboard.press('Escape');await expect(panel).toHaveCount(0);
 await expect(trigger).toBeFocused();
 await expect(page.getByRole('tooltip')).toHaveText('直接方式的补充说明');
});

test('pointer programmatic focus after another page stays quiet until deliberate keyboard navigation',async({page,context})=>{
 await page.goto(fixture());
 const trigger=page.getByRole('button',{name:'原生工具入口',exact:true});
 await trigger.hover();await expect(page.getByRole('tooltip')).toHaveText('原生工具入口说明');
 await trigger.click();await expect(page.getByRole('tooltip')).toHaveCount(0);
 const child=await context.newPage();await child.goto('about:blank');await child.bringToFront();
 await child.close();await page.bringToFront();
 await trigger.evaluate(element=>(element as HTMLElement).focus());
 await page.waitForTimeout(850);await expect(page.getByRole('tooltip')).toHaveCount(0);
 await page.keyboard.press('Tab');await page.keyboard.press('Shift+Tab');
 await expect(trigger).toBeFocused();await expect(page.getByRole('tooltip')).toHaveText('原生工具入口说明');
});

test('pointer confirmation starts at the named panel and keyboard return stays reachable',async({page})=>{
 await page.goto(fixture());
 const trigger=page.getByRole('button',{name:'打开确认',exact:true});
 await trigger.click();
 const panel=page.getByRole('alertdialog',{name:'确认处理',exact:true});
 await expect(panel).toBeFocused();
 await page.keyboard.press('Escape');await expect(panel).toHaveCount(0);
 await expect(trigger).toBeFocused();
 expect((await focusStyle(trigger)).shadow).not.toBe('none');
});

test('forced colors retain keyboard outlines for ordinary, text, segmented and Notice buttons',async({page})=>{
 await page.emulateMedia({forcedColors:'active'});
 await page.goto(fixture());
 const trigger=page.getByRole('button',{name:'直接方式',exact:true});
 await trigger.click();
 const panel=page.getByRole('dialog',{name:'准备参数检查',exact:true});
 await expect(panel).toBeFocused();
 await panel.getByRole('button',{name:'关闭弹窗'}).click();
 await expect(trigger).toBeFocused();await expect(trigger).toHaveCSS('outline-style','none');
 await page.keyboard.press('Tab');
 for(const control of [trigger,page.getByRole('button',{name:'文字动作',exact:true}),
  page.getByRole('button',{name:'常用',exact:true}),page.getByRole('button',{name:'关闭提示',exact:true})]){
  await control.focus();
  await expect(control).toHaveCSS('outline-style','solid');
  await expect(control).toHaveCSS('outline-width','2px');
  await expect(control).toHaveCSS('box-shadow','none');
  expect(await control.evaluate(element=>getComputedStyle(element).outlineColor)).not.toBe('rgba(0, 0, 0, 0)');
 }
});
