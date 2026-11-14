import path from 'node:path';
import {expect,test} from '@playwright/test';
const fixture=`/@fs/${path.resolve('tests/visual-fixtures/modeless-dialog.html').replaceAll('\\','/')}?activation`;
for(const theme of ['light','dark'])test.describe(theme,()=>{
 test.beforeEach(async({page})=>{await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await page.goto(fixture);});
 test('activation preserves DOM, draft, selection and position, and Escape follows the front surface',async({page})=>{
  const entry=page.getByRole('button',{name:'打开或激活 A'});await entry.click();
  const a=page.getByRole('dialog',{name:'工具 A',exact:true}),input=a.getByLabel('A 草稿');await input.fill('正在编辑的草稿');
  await input.evaluate(node=>{(window as any).__activationInput=node;(node as HTMLInputElement).setSelectionRange(2,5);});
  await a.evaluate(async node=>{await Promise.all(node.getAnimations().map(animation=>animation.finished.catch(()=>{})));});
  const head=await a.locator('header').boundingBox();await page.mouse.move(head!.x+90,head!.y+16);await page.mouse.down();await page.mouse.move(head!.x+210,head!.y+70,{steps:5});await page.mouse.up();
  const before=await a.boundingBox();await page.getByRole('button',{name:'打开 B',exact:true}).click();const b=page.getByRole('dialog',{name:'工具 B',exact:true});await b.getByLabel('B 草稿').fill('B 保留');
  await entry.click();await expect(a).toHaveAttribute('data-ui-dialog-front','true');await expect(input).toBeFocused();await expect(input).toHaveValue('正在编辑的草稿');
  expect(await input.evaluate(node=>node===(window as any).__activationInput)).toBe(true);expect(await a.boundingBox()).toEqual(before);
  await a.getByRole('button',{name:'A 菜单',exact:true}).click();await page.keyboard.press('Escape');await expect(a).toBeVisible();await expect(page.getByRole('menu')).toHaveCount(0);
  await page.keyboard.press('Escape');await expect(a).toHaveCount(0);await expect(b).toBeVisible();await expect(entry).toBeFocused();await expect(b.getByLabel('B 草稿')).toHaveValue('B 保留');
 });
 test('a real modal rejects activation without a queued replay, and external focus survives closing',async({page})=>{
  await page.getByRole('button',{name:'打开或激活 A'}).click();await page.getByRole('button',{name:'打开 B',exact:true}).click();
  const b=page.getByRole('dialog',{name:'工具 B',exact:true});await b.getByRole('button',{name:'打开认证模态'}).click();const modal=page.getByRole('dialog',{name:'认证模态',exact:true});
  await modal.getByRole('button',{name:'请求激活 A'}).click();await expect(page.getByLabel('激活结果')).toHaveText('false');await expect(modal.getByRole('button',{name:'请求激活 A'})).toBeFocused();
  await page.keyboard.press('Escape');await expect(modal).toHaveCount(0);await expect(b).toHaveAttribute('data-ui-dialog-front','true');
  const closer=page.getByRole('button',{name:'主区关闭 A'});await closer.click();await expect(closer).toBeFocused();await expect(page.getByRole('dialog',{name:'工具 A',exact:true})).toHaveCount(0);
 });
 test('keyboard entry also fronts its tool and Escape closes that tool',async({page})=>{
  await page.getByRole('button',{name:'打开或激活 A'}).click();const a=page.getByRole('dialog',{name:'工具 A',exact:true});
  await page.getByRole('button',{name:'打开 B',exact:true}).click();
  await a.getByLabel('A 草稿').focus();await expect(a).toHaveAttribute('data-ui-dialog-front','true');
  await page.keyboard.press('Escape');await expect(a).toHaveCount(0);await expect(page.getByRole('dialog',{name:'工具 B',exact:true})).toBeVisible();
 });
 test('outside controls receive Escape while a modeless tool remains open',async({page})=>{
  await page.getByRole('button',{name:'打开或激活 A'}).click();await page.getByLabel('主区输入').focus();await page.keyboard.press('Escape');
  await expect(page.getByLabel('主区取消次数')).toHaveText('1');await expect(page.getByRole('dialog',{name:'工具 A',exact:true})).toBeVisible();
 });
 test('Tooltip consumes its first Escape before the modeless tool closes',async({page})=>{
  await page.getByRole('button',{name:'打开 B',exact:true}).click();const b=page.getByRole('dialog',{name:'工具 B',exact:true});await page.keyboard.press('Tab');await b.getByRole('button',{name:'B 提示按钮',exact:true}).focus();await expect(page.getByRole('tooltip')).toHaveText('B 工具补充说明');
  await page.keyboard.press('Escape');await expect(page.getByRole('tooltip')).toHaveCount(0);await expect(b).toBeVisible();await page.keyboard.press('Escape');await expect(b).toHaveCount(0);
 });
 test('a refused controlled popup can explicitly reopen and is revoked by a second modal',async({page})=>{
  await page.goto(fixture+'&refuse');await page.getByRole('button',{name:'打开或激活 A'}).click();const a=page.getByRole('dialog',{name:'工具 A',exact:true});
  for(let index=0;index<2;index++){
   await a.getByRole('button',{name:'A 浮层入口'}).click();await expect(page.getByRole('dialog',{name:'A 浮层',exact:true})).toBeVisible();
   await page.evaluate(()=>(window as any).__openActivationModal());const modal=page.getByRole('dialog',{name:'认证模态',exact:true});await expect(modal.getByLabel('认证值')).toBeFocused();await expect(page.getByRole('dialog',{name:'A 浮层',exact:true})).toHaveCount(0);
   await page.keyboard.press('Escape');await expect(modal).toHaveCount(0);
  }
 });
 for(const confirm of [false,true])test(`a Popover retains its own nested ${confirm?'ConfirmDialog':'Dialog'} while unrelated modal branches are withdrawn`,async({page})=>{
  await page.goto(fixture+(confirm?'&nestedConfirm':''));await page.getByRole('button',{name:'打开或激活 A'}).click();await page.getByRole('button',{name:'A 浮层入口'}).click();const popup=page.getByRole('dialog',{name:'A 浮层',exact:true,includeHidden:true});
  await popup.evaluate(node=>(window as any).__ownedPopup=node);
  for(let cycle=0;cycle<2;cycle++){
   await popup.getByRole('button',{name:'浮层内打开确认'}).click();const child=page.getByRole(confirm?'alertdialog':'dialog',{name:'浮层所属确认',exact:true});await expect(child).toBeVisible();await expect(popup).toHaveAttribute('data-state','open');expect(await popup.evaluate(node=>node===(window as any).__ownedPopup)).toBe(true);await expect(page.getByRole('dialog',{name:'A 浮层',exact:true})).toHaveCount(0);
   await expect(popup).toHaveAttribute('data-ui-owned-modal','');
   await child.evaluate(async node=>{await Promise.all(node.getAnimations().map(animation=>animation.finished.catch(()=>{})));});
   const parentBox=(await popup.boundingBox())!,childBox=(await child.boundingBox())!;
   const x=Math.max(parentBox.x,childBox.x)+Math.min(parentBox.width,childBox.width)/4,y=Math.max(parentBox.y,childBox.y)+8;
   const head=(await child.locator('header').boundingBox())!;
   if(x>=Math.min(parentBox.x+parentBox.width,childBox.x+childBox.width)||y>=Math.min(parentBox.y+parentBox.height,childBox.y+childBox.height)){
    await page.mouse.move(head.x+90,head.y+15);await page.mouse.down();await page.mouse.move(head.x+90+(parentBox.x+parentBox.width/2-childBox.x-childBox.width/2),head.y+15+(parentBox.y+parentBox.height/2-childBox.y-childBox.height/2),{steps:5});await page.mouse.up();
   }
   const overlap=await child.evaluate((node,parent)=>{const a=node.getBoundingClientRect(),b=document.querySelector('[data-ui-owned-modal]')!.getBoundingClientRect();const left=Math.max(a.left,b.left),right=Math.min(a.right,b.right),top=Math.max(a.top,b.top),bottom=Math.min(a.bottom,b.bottom);return {overlaps:right>left&&bottom>top,hit:node.contains(document.elementFromPoint((left+right)/2,(top+bottom)/2))};},null);
   expect(overlap).toEqual({overlaps:true,hit:true});
   await child.getByRole('combobox',{name:'所属确认选择',exact:true}).click();await expect(page.getByRole('listbox')).toBeVisible();await page.getByRole('option',{name:cycle===0?'Two':'One',exact:true}).click();await expect(child.getByRole('combobox')).toContainText(cycle===0?'Two':'One');
   await child.getByRole('button',{name:confirm?'取消':'关闭弹窗',exact:true}).click();await expect(child).toHaveCount(0);await expect(popup.getByRole('button',{name:'浮层内打开确认'})).toBeFocused();await expect(popup).not.toHaveAttribute('data-ui-owned-modal');
   expect(await popup.evaluate(node=>getComputedStyle(node.parentElement!).zIndex)).toBe('60');
  }
  await page.evaluate(()=>(window as any).__openActivationModal());await expect(page.getByRole('dialog',{name:'认证模态',exact:true})).toBeVisible();await expect(popup).toHaveCount(0);
 });
 for(const kind of ['select','menu','popover'])test(`background modal withdraws the old ${kind} portal and keeps its own Select usable`,async({page})=>{
  await page.getByRole('button',{name:'打开或激活 A'}).click();const a=page.getByRole('dialog',{name:'工具 A',exact:true});
  if(kind==='select')await a.getByRole('combobox',{name:'A 选择'}).click();else await a.getByRole('button',{name:kind==='menu'?'A 菜单':'A 浮层入口',exact:true}).click();
  await page.evaluate(()=>(window as any).__openActivationModal());const modal=page.getByRole('dialog',{name:'认证模态',exact:true});
  await expect(modal.getByLabel('认证值')).toBeFocused();await expect(page.locator('.ui-select-menu[data-state="open"],[data-ui-menu-content][data-state="open"],[data-ui-popover-content][data-state="open"]')).toHaveCount(0);
  await modal.getByRole('combobox',{name:'认证选择'}).click();await expect(page.getByRole('listbox')).toBeVisible();await page.getByRole('option',{name:'Two',exact:true}).click();await expect(modal.getByRole('combobox')).toContainText('Two');
  await page.keyboard.press('Escape');await expect(modal).toHaveCount(0);await expect(a).toBeVisible();
 });
});
