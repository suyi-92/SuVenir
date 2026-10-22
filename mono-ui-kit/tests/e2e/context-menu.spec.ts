import {test,expect,type Page} from '@playwright/test';
import {fixture,clickCenter} from './behavior-helpers';

const region=(page:Page)=>page.getByTestId('context-region');
const menu=(page:Page)=>page.getByRole('menu');
async function rightClick(page:Page,inside=false){await page.getByTestId(inside?'inner-region':'context-region').click({button:'right',position:{x:12,y:12}});await expect(menu(page)).toBeVisible();}
async function released(page:Page){
 await expect(page.locator('.ui-context-menu')).toHaveCount(0);await expect(page.locator('body')).not.toHaveCSS('pointer-events','none');
 await expect(page.locator('body')).not.toHaveAttribute('data-scroll-locked');await expect(page.locator('[data-ui-select-pointer-scope]')).toHaveCount(0);
}
for(const key of ['Shift+F10','ContextMenu']){
 test(`native ${key} opens at the focused region; keyboard skips disabled and executes once`,async({page})=>{
  await page.goto(fixture('case=context'));await page.getByRole('button',{name:'通过 ref 聚焦右键区域'}).click();await expect(region(page)).toBeFocused();
  await page.keyboard.press(key);await expect(menu(page)).toHaveAccessibleName('契约右键菜单');
  await page.keyboard.press('Home');await expect(menu(page).getByRole('menuitem',{name:'执行右键动作'})).toBeFocused();
  await page.keyboard.press('ArrowDown');await expect(menu(page).getByRole('menuitem',{name:'复制',exact:true})).toBeFocused();
  await expect(menu(page).getByRole('menuitem',{name:'禁用的右键动作'})).toHaveAttribute('aria-disabled','true');
  await expect(menu(page).locator('[data-ui-action="copy"] svg')).toHaveCount(1);await expect(menu(page).locator('[data-ui-action="delete"]')).toHaveAttribute('data-danger');
  await expect(menu(page).getByRole('separator')).toHaveCount(1);await expect(menu(page).locator('button')).toHaveCount(0);
  await page.keyboard.press('Space');await expect(page.getByLabel('右键动作次数')).toHaveText('1');await expect(region(page)).toBeFocused();await released(page);
  await expect(page.getByLabel('右键区域点击次数')).toHaveText('0');await expect(page.getByLabel('右键开关次数')).toHaveText('2');
 });
}
test('right pointer, disabled item, native click and Escape are independent',async({page})=>{
 await page.goto(fixture('case=context'));await rightClick(page);await expect(page.getByLabel('右键区域点击次数')).toHaveText('0');
 await clickCenter(page,menu(page).getByRole('menuitem',{name:'禁用的右键动作'}));await expect(menu(page)).toBeVisible();await expect(page.getByLabel('右键动作次数')).toHaveText('0');
 await menu(page).getByRole('menuitem',{name:'执行右键动作'}).click();await expect(page.getByLabel('右键动作次数')).toHaveText('1');await expect(region(page)).toBeFocused();
 await rightClick(page);await page.keyboard.press('End');await expect(menu(page).getByRole('menuitem',{name:'卸载右键区域',exact:true})).toBeFocused();await page.keyboard.press('Escape');await expect(region(page)).toBeFocused();await released(page);
 await region(page).click({position:{x:12,y:12}});await expect(page.getByLabel('右键区域点击次数')).toHaveText('1');await expect(menu(page)).toHaveCount(0);
});
test('right menu → Dialog enters focus; cancel returns to the actual region',async({page})=>{
 await page.goto(fixture('case=context'));await page.getByRole('textbox',{name:'区域外原生输入'}).focus();await rightClick(page);
 await menu(page).getByRole('menuitem',{name:'打开右键详情'}).click();const dialog=page.getByRole('dialog',{name:'右键详情',exact:true});
 await expect(dialog.getByRole('textbox')).toBeFocused();await expect(page.locator('.ui-context-menu')).toHaveCount(0);await expect(dialog.getByRole('textbox')).toBeFocused();
 await page.keyboard.press('Tab');expect(await dialog.evaluate(el=>el.contains(document.activeElement))).toBe(true);
 await page.keyboard.press('Escape');await expect(region(page)).toBeFocused();await released(page);
 await rightClick(page);await menu(page).getByRole('menuitem',{name:'删除',exact:true}).click();await expect(page.getByRole('dialog',{name:'右键删除确认'})).toBeVisible();
 await page.getByRole('button',{name:'取消',exact:true}).click();await expect(region(page)).toBeFocused();await expect(page.getByLabel('右键动作次数')).toHaveText('0');await released(page);
});
test('Dialog menu and nested Dialog close layer by layer and keep backdrop protection',async({page})=>{
 await page.goto(fixture('case=context'));const opener=page.getByRole('button',{name:'打开右键外层弹窗'});await opener.click();const parent=page.getByRole('dialog',{name:'右键外层弹窗',exact:true});
 await rightClick(page,true);await page.keyboard.press('Escape');await expect(parent).toBeVisible();await expect(page.getByTestId('inner-region')).toBeFocused();
 await rightClick(page,true);await menu(page).getByRole('menuitem',{name:'打开右键详情'}).click();const child=page.getByRole('dialog',{name:'右键详情',exact:true});await expect(child.getByRole('textbox')).toBeFocused();
 await page.keyboard.press('Escape');await expect(child).toHaveCount(0);await expect(page.getByTestId('inner-region')).toBeFocused();await expect(parent).toBeVisible();
 await rightClick(page,true);await clickCenter(page,page.getByRole('button',{name:'右键背景操作',includeHidden:true}));await expect(menu(page)).toHaveCount(0);await expect(parent).toBeVisible();await expect(page.getByLabel('右键背景次数')).toHaveText('0');
 await page.keyboard.press('Escape');await expect(parent).toHaveCount(0);await expect(opener).toBeFocused();await released(page);
});
test('removed trigger gets usable fallback; active menu and parent unmount release pointer locks',async({page})=>{
 await page.goto(fixture('case=context'));await rightClick(page);await menu(page).getByRole('menuitem',{name:'打开右键详情'}).click();await page.getByRole('button',{name:'移除右键返回目标'}).click();
 await page.keyboard.press('Escape');await expect(region(page)).toHaveCount(0);await expect(page.getByRole('button',{name:'打开右键外层弹窗'})).toBeFocused();await released(page);
 await page.reload();await rightClick(page);await menu(page).getByRole('menuitem',{name:'卸载右键区域',exact:true}).click();await expect(region(page)).toHaveCount(0);await released(page);await expect(page.getByRole('button',{name:'打开右键外层弹窗'})).toBeFocused();
 await page.getByRole('button',{name:'打开右键外层弹窗'}).click();await rightClick(page,true);await menu(page).getByRole('menuitem',{name:'关闭右键父弹窗'}).click();await expect(page.getByRole('dialog')).toHaveCount(0);await released(page);
 await page.getByRole('button',{name:'右键背景操作'}).click();await expect(page.getByLabel('右键背景次数')).toHaveText('1');
});
test('removed inner trigger falls back inside surviving parent Dialog',async({page})=>{
 await page.goto(fixture('case=context'));await page.getByRole('button',{name:'打开右键外层弹窗'}).click();await rightClick(page,true);await menu(page).getByRole('menuitem',{name:'打开右键详情'}).click();
 await page.getByRole('button',{name:'移除右键返回目标'}).click();await page.keyboard.press('Escape');const parent=page.getByRole('dialog',{name:'右键外层弹窗',exact:true});
 await expect(page.getByTestId('inner-region')).toHaveCount(0);expect(await parent.evaluate(el=>el.contains(document.activeElement))).toBe(true);
 await page.keyboard.press('Escape');await released(page);
});
test('editing and outside areas retain uncancelled native contextmenu; disabled region stays closed',async({page})=>{
 await page.goto(fixture('case=context'));
 await page.evaluate(()=>{document.addEventListener('contextmenu',event=>{queueMicrotask(()=>{(window as any).contextPrevented=event.defaultPrevented;});},true);});
 for(const name of ['区域原生输入','区域外原生输入']){
  await page.getByRole('textbox',{name,exact:true}).click({button:'right'});await expect(menu(page)).toHaveCount(0);expect(await page.evaluate(()=>(window as any).contextPrevented)).toBe(false);await page.keyboard.press('Escape');
 }
 await page.goto(fixture('case=context&disabled'));await region(page).click({button:'right',position:{x:12,y:12}});await page.keyboard.press('Escape');await expect(menu(page)).toHaveCount(0);await region(page).focus();await page.keyboard.press('Shift+F10');await expect(menu(page)).toHaveCount(0);
});
for(const theme of ['light','dark'] as const){
 test(`long Chinese and corner collisions at minimum viewport / ${theme}`,async({page})=>{
  await page.setViewportSize({width:960,height:680});await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await page.goto(fixture('case=context'));
  await page.addStyleTag({content:'[data-testid="context-region"]{position:fixed;inset:0;z-index:1;}'});
  for(const [x,y] of [[2,2],[956,2],[956,676],[2,676]]){
   await page.mouse.click(x,y,{button:'right'});await expect(menu(page)).toBeVisible();const box=(await menu(page).boundingBox())!;
   expect(box.x).toBeGreaterThanOrEqual(0);expect(box.y).toBeGreaterThanOrEqual(0);expect(box.x+box.width).toBeLessThanOrEqual(960);expect(box.y+box.height).toBeLessThanOrEqual(680);
   expect(await menu(page).evaluate(el=>el.scrollWidth<=el.clientWidth&&getComputedStyle(el).borderTopStyle==='solid')).toBe(true);
   expect(await menu(page).getByRole('menuitem',{name:/完整查看/}).evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
   await page.keyboard.press('Escape');await released(page);
  }
 });
}
