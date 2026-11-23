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

test('pointer clicks on Button, Tabs and Checkbox never show residual focus rings on modifiers, text input or window blur/refocus, then restore on Tab',async({page,context})=>{
 await page.goto(fixture());
 const button=page.getByRole('button',{name:'原生工具入口',exact:true});
 const tab=page.getByRole('tab',{name:'高级参数',exact:true});
 const checkbox=page.getByRole('checkbox',{name:'保持后台刷新',exact:true});
 const input=page.getByRole('textbox',{name:'输入探针',exact:true});

 const buttonOrdinary=await focusStyle(button);
 await button.click();
 await expect(button).toBeFocused();
 await expect(button).toHaveCSS('outline-style','none');
 expect(await focusStyle(button)).toEqual(buttonOrdinary);
 await page.keyboard.press('Control');
 await page.keyboard.press('Alt');
 await page.keyboard.press('Shift');
 await page.keyboard.press('Control+c');
 expect(await focusStyle(button)).toEqual(buttonOrdinary);
 const otherPage=await context.newPage();
 await otherPage.goto('about:blank');
 await otherPage.bringToFront();
 await page.evaluate(()=>{
  document.activeElement?.dispatchEvent(new FocusEvent('blur',{bubbles:false}));
  window.dispatchEvent(new Event('blur'));
 });
 await otherPage.close();
 await page.bringToFront();
 await page.evaluate(()=>{
  window.dispatchEvent(new Event('focus'));
  document.activeElement?.dispatchEvent(new FocusEvent('focus',{bubbles:false}));
 });
 await expect(button).toBeFocused();
 expect(await focusStyle(button)).toEqual(buttonOrdinary);

 await tab.click();
 await expect(tab).toBeFocused();
 await expect(tab).toHaveCSS('outline-style','none');
 await page.keyboard.press('Control');
 await page.keyboard.press('Alt');
 await page.evaluate(()=>{
  document.activeElement?.dispatchEvent(new FocusEvent('blur',{bubbles:false}));
  window.dispatchEvent(new Event('blur'));
  window.dispatchEvent(new Event('focus'));
  document.activeElement?.dispatchEvent(new FocusEvent('focus',{bubbles:false}));
 });
 await expect(tab).toHaveCSS('outline-style','none');

 await checkbox.click();
 await expect(checkbox).toBeChecked();
 await expect(checkbox).toBeFocused();
 await expect(checkbox).toHaveCSS('outline-style','none');
 await expect(checkbox).toHaveCSS('box-shadow','none');
 await page.keyboard.press('Control');
 await page.keyboard.press('Alt');
 await page.evaluate(()=>{
  document.activeElement?.dispatchEvent(new FocusEvent('blur',{bubbles:false}));
  window.dispatchEvent(new Event('blur'));
  window.dispatchEvent(new Event('focus'));
  document.activeElement?.dispatchEvent(new FocusEvent('focus',{bubbles:false}));
 });
 await expect(checkbox).toHaveCSS('outline-style','none');
 await expect(checkbox).toHaveCSS('box-shadow','none');

 await input.click();
 await page.keyboard.type('hello world');
 await page.keyboard.press('ArrowLeft');
 await page.keyboard.press('Escape');
 await expect(page.locator('html')).toHaveAttribute('data-ui-input-modality','pointer');

 await checkbox.click();
 await expect(checkbox).toHaveCSS('box-shadow','none');
 await page.keyboard.press('Shift+Tab');
 await expect(page.getByRole('tabpanel',{name:'高级参数',exact:true})).toBeFocused();
 await page.keyboard.press('Shift+Tab');
 await expect(tab).toBeFocused();
 await expect(tab).toHaveCSS('outline-style','solid');
 await page.keyboard.press('Tab');
 await page.keyboard.press('Tab');
 await expect(checkbox).toBeFocused();
 expect((await focusStyle(checkbox)).shadow).not.toBe('none');
});

test('SelectField programmatic focus in pointer modality and pointer interactions on TreeView, LogView and ResizablePanels suppress residual rings until keyboard navigation',async({page})=>{
 await page.goto(fixture());
 const select=page.getByRole('combobox',{name:'运行模式',exact:true});
 const selectResting=await focusStyle(select);
 await page.getByRole('button',{name:'跳转选择框',exact:true}).click();
 await expect(select).toBeFocused();
 await expect(select).toHaveAttribute('data-pointer-focus');
 expect(await focusStyle(select)).toEqual(selectResting);
 await page.keyboard.press('Control');
 await page.evaluate(()=>{
  document.activeElement?.dispatchEvent(new FocusEvent('blur',{bubbles:false}));
  window.dispatchEvent(new Event('blur'));
  window.dispatchEvent(new Event('focus'));
  document.activeElement?.dispatchEvent(new FocusEvent('focus',{bubbles:false}));
 });
 expect(await focusStyle(select)).toEqual(selectResting);

 const tree=page.getByRole('tree',{name:'焦点树',exact:true});
 const nodeA=tree.getByRole('treeitem',{name:'子节点 A',exact:true});
 const rowA=nodeA.locator('.ui-tree-row').first();
 await rowA.click();
 await expect(nodeA).toBeFocused();
 await expect(rowA).toHaveCSS('outline-style','none');
 await page.keyboard.press('Control');
 await page.evaluate(()=>{
  document.activeElement?.dispatchEvent(new FocusEvent('blur',{bubbles:false}));
  window.dispatchEvent(new Event('blur'));
  window.dispatchEvent(new Event('focus'));
  document.activeElement?.dispatchEvent(new FocusEvent('focus',{bubbles:false}));
 });
 await expect(rowA).toHaveCSS('outline-style','none');
 await page.keyboard.press('ArrowDown');
 const nodeB=tree.getByRole('treeitem',{name:'子节点 B',exact:true});
 await expect(nodeB).toBeFocused();
 await expect(nodeB.locator('.ui-tree-row').first()).toHaveCSS('outline-style','solid');

 const logRegion=page.getByRole('region',{name:'焦点日志',exact:true});
 await logRegion.click({position:{x:20,y:20}});
 await expect(logRegion).toBeFocused();
 await expect(logRegion).toHaveCSS('outline-style','none');
 await page.keyboard.press('Control');
 await page.evaluate(()=>{
  document.activeElement?.dispatchEvent(new FocusEvent('blur',{bubbles:false}));
  window.dispatchEvent(new Event('blur'));
  window.dispatchEvent(new Event('focus'));
  document.activeElement?.dispatchEvent(new FocusEvent('focus',{bubbles:false}));
 });
 await expect(logRegion).toHaveCSS('outline-style','none');
 await page.keyboard.press('ArrowDown');
 await expect(logRegion).toHaveCSS('outline-style','solid');

 const separator=page.getByRole('separator',{name:'焦点分栏主区',exact:true});
 const sepBox=(await separator.boundingBox())!;
 await page.mouse.move(sepBox.x+sepBox.width/2,sepBox.y+24);
 await page.mouse.down();
 await page.mouse.move(sepBox.x+sepBox.width/2+16,sepBox.y+24);
 await page.mouse.up();
 await expect(separator).toBeFocused();
 expect(await separator.evaluate(el=>getComputedStyle(el,'::before').outlineStyle)).toBe('none');
 await page.keyboard.press('Control');
 expect(await separator.evaluate(el=>getComputedStyle(el,'::before').outlineStyle)).toBe('none');
 await page.keyboard.press('ArrowLeft');
 expect(await separator.evaluate(el=>getComputedStyle(el,'::before').outlineStyle)).toBe('solid');
});
