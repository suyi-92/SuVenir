import {test,expect,type Page} from '@playwright/test';
import {fixture,clickCenter} from './behavior-helpers';

const menu=(page:Page)=>page.getByRole('menu');
async function released(page:Page){
 await expect(page.locator('.ui-dropdown-menu,.ui-tooltip')).toHaveCount(0);
 await expect(page.locator('body')).not.toHaveCSS('pointer-events','none');
 await expect(page.locator('body')).not.toHaveAttribute('data-scroll-locked');
}
for(const reducedMotion of ['no-preference','reduce'] as const)test(`action menus share an entrance and release immediately on Escape / ${reducedMotion}`,async({page})=>{
 await page.emulateMedia({reducedMotion});
 for(const kind of ['overlays','context']){
  await page.goto(fixture(`case=${kind}`));
  const trigger=kind==='overlays'?page.getByRole('button',{name:'契约菜单',exact:true}):page.getByTestId('context-region');
  await trigger.click({button:kind==='overlays'?'left':'right',position:{x:12,y:12}});
  await expect(menu(page)).toHaveCSS('animation-name',reducedMotion==='reduce'?'none':'ui-overlay-in');
  if(reducedMotion==='no-preference')await expect(menu(page)).toHaveCSS('animation-duration','0.18s');
  await page.keyboard.press('Escape');
  await expect(menu(page)).toHaveCount(0);await expect(trigger).toBeFocused();
  await expect(page.locator('body')).not.toHaveCSS('pointer-events','none');
 }
});

test('Tooltip hover delay, independent accessible name, ref/events, focus, Escape and one native click',async({page})=>{
 await page.goto(fixture('case=overlays&slow'));
 const trigger=page.getByRole('button',{name:'提示触发器',exact:true});
 await trigger.hover();await expect(page.getByRole('tooltip')).toHaveCount(0);await page.waitForTimeout(200);await expect(page.getByRole('tooltip')).toHaveCount(0);
 await expect(page.getByRole('tooltip')).toHaveText('补充说明，按钮名称独立保留');await expect(trigger).toHaveAccessibleName('提示触发器');
 await expect(trigger).toHaveAccessibleDescription('补充说明，按钮名称独立保留');
 await expect(page.locator('button button')).toHaveCount(0);expect(await page.locator('.ui-tooltip').evaluate(el=>document.getElementById('root')!.contains(el))).toBe(false);
 await page.keyboard.press('Escape');await expect(page.getByRole('tooltip')).toHaveCount(0);
 await trigger.click();await expect(page.getByLabel('提示点击次数')).toHaveText('1');await expect(page.getByLabel('指针事件次数')).toHaveText('1');await expect(trigger).toBeFocused();
 await page.getByRole('button',{name:'通过 ref 聚焦提示'}).click();await expect(trigger).toBeFocused();await expect(page.getByRole('tooltip')).toHaveCount(0);
 // Pointer-driven programmatic focus stays quiet; a real keyboard visit shows help.
 await page.keyboard.press('Tab');await expect(page.getByRole('button',{name:'通过 ref 聚焦提示'})).toBeFocused();
 await page.keyboard.press('Shift+Tab');await expect(trigger).toBeFocused();await expect(page.getByRole('tooltip')).toBeVisible();
 await page.keyboard.press('Space');await expect(page.getByLabel('提示点击次数')).toHaveText('2');await expect(page.getByLabel('按键事件次数')).toHaveText('2');
 await page.getByRole('button',{name:'背景操作'}).focus();await expect(page.getByRole('tooltip')).toHaveCount(0);
});

test('DropdownMenu keyboard navigation skips disabled, uses semantic actions, invokes once and returns focus',async({page})=>{
 await page.goto(fixture('case=overlays'));
 const trigger=page.getByRole('button',{name:'契约菜单',exact:true});await page.getByRole('button',{name:'通过 ref 聚焦菜单'}).click();await expect(trigger).toBeFocused();
 await page.keyboard.press('ArrowDown');await expect(menu(page).getByRole('menuitem',{name:'执行普通操作',exact:true})).toBeFocused();
 await page.keyboard.press('ArrowDown');await expect(menu(page).getByRole('menuitem',{name:'复制',exact:true})).toBeFocused();
 await expect(menu(page).getByRole('menuitem',{name:'禁用操作'})).toHaveAttribute('aria-disabled','true');await expect(menu(page).locator('button')).toHaveCount(0);
 await expect(menu(page).locator('[data-ui-action="copy"] svg')).toHaveCount(1);await expect(menu(page).locator('[data-ui-action="delete"]')).toHaveAttribute('data-danger');
 await expect(menu(page).getByRole('separator')).toHaveCount(1);
 await page.keyboard.press('Space');await expect(page.getByLabel('菜单动作次数')).toHaveText('1');await expect(menu(page)).toHaveCount(0);await expect(trigger).toBeFocused();
 await page.keyboard.press('Enter');await page.keyboard.press('End');await expect(menu(page).getByRole('menuitem',{name:'卸载菜单'})).toBeFocused();
 await page.keyboard.press('Home');await expect(menu(page).getByRole('menuitem',{name:'执行普通操作'})).toBeFocused();await page.keyboard.press('Escape');await expect(trigger).toBeFocused();
 await trigger.click();await menu(page).getByRole('menuitem',{name:'执行普通操作'}).click();await expect(page.getByLabel('菜单动作次数')).toHaveText('2');await released(page);
});

test('menu action opens Dialog without closing autofocus stealing panel focus',async({page})=>{
 await page.goto(fixture('case=overlays'));
 const trigger=page.getByRole('button',{name:'契约菜单',exact:true});await trigger.click();await menu(page).getByRole('menuitem',{name:'打开菜单详情'}).click();
 const dialog=page.getByRole('dialog',{name:'菜单详情',exact:true});await expect(dialog).toBeVisible();
 await expect(dialog).toBeFocused();await page.waitForTimeout(250);await expect(dialog).toBeFocused();
 await page.keyboard.press('Tab');expect(await dialog.evaluate(el=>el.contains(document.activeElement))).toBe(true);
 await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);await expect(trigger).toBeFocused();await released(page);
});

test('Dialog contains a menu; Escape dismisses current layer and backdrop never activates background',async({page})=>{
 await page.goto(fixture('case=overlays'));const opener=page.getByRole('button',{name:'打开菜单外层弹窗'});await opener.click();
 const parent=page.getByRole('dialog',{name:'菜单外层弹窗',exact:true}),trigger=parent.getByRole('button',{name:'弹窗菜单'});
 await expect(parent).toBeFocused();await parent.getByRole('textbox',{name:'外层字段'}).focus();await page.keyboard.press('Tab');await expect(trigger).toBeFocused();await expect(page.getByRole('tooltip')).toHaveText('菜单补充说明');await page.keyboard.press('Escape');await expect(page.getByRole('tooltip')).toHaveCount(0);await expect(parent).toBeVisible();await expect(trigger).toBeFocused();
 await trigger.click();await page.keyboard.press('Escape');await expect(menu(page)).toHaveCount(0);await expect(parent).toBeVisible();await expect(trigger).toBeFocused();
 await trigger.click();await menu(page).getByRole('menuitem',{name:'打开菜单详情'}).click();const child=page.getByRole('dialog',{name:'菜单详情',exact:true});await expect(child).toBeFocused();
 await page.keyboard.press('Escape');await expect(child).toHaveCount(0);await expect(parent).toBeVisible();await expect(trigger).toBeFocused();
 await trigger.click();await clickCenter(page,page.getByRole('button',{name:'背景操作',includeHidden:true}));await expect(page.getByLabel('背景操作次数')).toHaveText('0');await expect(menu(page)).toHaveCount(0);await expect(parent).toBeVisible();
 await page.keyboard.press('Escape');await expect(parent).toHaveCount(0);await expect(opener).toBeFocused();await released(page);
 await page.getByRole('button',{name:'背景操作'}).click();await expect(page.getByLabel('背景操作次数')).toHaveText('1');
});

test('Tooltip shared with menu disappears while menu is open and stays closed on focus return',async({page})=>{
 await page.goto(fixture('case=overlays'));const trigger=page.getByRole('button',{name:'契约菜单',exact:true});
 await trigger.hover();await expect(page.getByRole('tooltip')).toHaveText('菜单补充说明');await trigger.click();await expect(menu(page)).toBeVisible();await expect(page.getByRole('tooltip')).toHaveCount(0);
 await page.keyboard.press('Escape');await expect(trigger).toBeFocused();await expect(page.getByRole('tooltip')).toHaveCount(0);await page.waitForTimeout(600);await expect(page.getByRole('tooltip')).toHaveCount(0);
 await page.mouse.move(5,5,{steps:6});await trigger.hover();await expect(page.getByRole('tooltip')).toHaveText('菜单补充说明');await page.mouse.move(5,5,{steps:6});await released(page);
});

test('disabled triggers/items cannot execute; unmounting active menu releases locks and pointer area',async({page})=>{
 await page.goto(fixture('case=overlays&disabled'));await expect(page.getByRole('button',{name:'提示触发器'})).toBeDisabled();await expect(page.getByRole('button',{name:'契约菜单'})).toBeDisabled();
 await page.getByRole('button',{name:'提示触发器'}).hover();await page.waitForTimeout(600);await expect(page.getByRole('tooltip')).toHaveCount(0);
 await page.goto(fixture('case=overlays'));const trigger=page.getByRole('button',{name:'契约菜单',exact:true});await trigger.click();
 await clickCenter(page,menu(page).getByRole('menuitem',{name:'禁用操作'}));await expect(menu(page)).toBeVisible();await expect(page.getByLabel('菜单动作次数')).toHaveText('0');
 await menu(page).getByRole('menuitem',{name:'卸载菜单'}).click();await expect(trigger).toHaveCount(0);await released(page);await page.getByRole('button',{name:'背景操作'}).click();await expect(page.getByLabel('背景操作次数')).toHaveText('1');
 await page.getByRole('button',{name:'打开菜单外层弹窗'}).click();await page.getByRole('button',{name:'弹窗菜单'}).click();await menu(page).getByRole('menuitem',{name:'关闭父弹窗'}).click();await expect(page.getByRole('dialog')).toHaveCount(0);await released(page);
});

for(const theme of ['light','dark'] as const){
 test(`overlays avoid viewport edges, wrap long text and keep shared surface / ${theme}`,async({page})=>{
  await page.setViewportSize({width:960,height:680});await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await page.goto(fixture('case=overlays&edge'));
  await page.addStyleTag({content:'.ui-button[aria-label="契约菜单"]{position:fixed;right:3px;bottom:3px;} .ui-button[aria-label="提示触发器"]{position:fixed;left:3px;top:3px;}'});
  const tooltip=page.getByRole('button',{name:'提示触发器'});await tooltip.focus();await expect(page.getByRole('tooltip')).toBeVisible();
  for(const selector of ['.ui-tooltip']){const bounds=(await page.locator(selector).boundingBox())!;expect(bounds.x).toBeGreaterThanOrEqual(0);expect(bounds.y).toBeGreaterThanOrEqual(0);expect(bounds.x+bounds.width).toBeLessThanOrEqual(960);}
  await page.keyboard.press('Escape');await page.getByRole('button',{name:'契约菜单',exact:true}).click();await expect(menu(page)).toBeVisible();
  const bounds=(await menu(page).boundingBox())!;expect(bounds.x).toBeGreaterThanOrEqual(0);expect(bounds.y).toBeGreaterThanOrEqual(0);expect(bounds.x+bounds.width).toBeLessThanOrEqual(960);expect(bounds.y+bounds.height).toBeLessThanOrEqual(680);
  expect(await menu(page).evaluate(el=>el.scrollWidth<=el.clientWidth&&getComputedStyle(el).fontSize===getComputedStyle(el).getPropertyValue('--ui-control-font').trim())).toBe(true);
  await page.keyboard.press('Escape');await released(page);
 });
}
