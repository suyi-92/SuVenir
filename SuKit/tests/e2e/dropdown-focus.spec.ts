import {test,expect,type Page} from '@playwright/test';
import {fixture} from './behavior-helpers';

async function openKeyboardMenu(page:Page,name:string){
 const trigger=page.getByRole('button',{name,exact:true});
 await trigger.focus();await page.keyboard.press('ArrowDown');
 await expect(page.getByRole('menuitem',{name:'执行普通操作',exact:true})).toBeFocused();
 await page.keyboard.press('End');
 await expect(page.getByRole('menuitem',{name:name==='弹窗菜单'?'关闭父弹窗':'卸载菜单',exact:true})).toBeFocused();
}

for(const theme of ['light','dark'] as const){
 test(`DropdownMenu removed by keyboard restores a usable page target / ${theme}`,async({page})=>{
  await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);
  await page.goto(fixture('case=overlays'));
  await openKeyboardMenu(page,'契约菜单');
  await expect(page.getByRole('menuitem',{name:'卸载菜单',exact:true})).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button',{name:'契约菜单',exact:true})).toHaveCount(0);
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(page.getByRole('button',{name:'提示触发器',exact:true})).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button',{name:'通过 ref 聚焦提示'})).toBeFocused();
  await expect(page.locator('body')).not.toHaveCSS('pointer-events','none');
  await expect(page.locator('body')).not.toHaveAttribute('data-scroll-locked');
 });

 test(`DropdownMenu removal stays inside the surviving Dialog / ${theme}`,async({page})=>{
  await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);
  await page.goto(fixture('case=overlays'));
  const opener=page.getByRole('button',{name:'打开菜单外层弹窗'});
  await opener.click();await openKeyboardMenu(page,'弹窗菜单');
  await page.keyboard.press('ArrowUp');
  await expect(page.getByRole('menuitem',{name:'移除菜单后查看详情',exact:true})).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(page.getByRole('menuitem',{name:'卸载弹窗菜单',exact:true})).toBeFocused();
  await page.keyboard.press('Enter');
  const dialog=page.getByRole('dialog',{name:'菜单外层弹窗',exact:true});
  await expect(dialog).toBeVisible();await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(dialog.getByRole('button',{name:'弹窗菜单',exact:true})).toHaveCount(0);
  await expect(dialog.getByRole('button',{name:'关闭弹窗',exact:true})).toBeFocused();
  await page.keyboard.press('Tab');await expect(dialog.getByRole('textbox',{name:'外层字段'})).toBeFocused();
  await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);await expect(opener).toBeFocused();
 });
}

test('DropdownMenu removal and opening a Dialog preserves its initial focus',async({page})=>{
 await page.goto(fixture('case=overlays'));await openKeyboardMenu(page,'契约菜单');
 await page.keyboard.press('ArrowUp');
 await expect(page.getByRole('menuitem',{name:'移除菜单后查看详情',exact:true})).toBeFocused();
 await page.keyboard.press('Enter');
 const dialog=page.getByRole('dialog',{name:'菜单详情',exact:true});
 await expect(page.getByRole('button',{name:'契约菜单',exact:true})).toHaveCount(0);
 await expect(page.getByRole('menu')).toHaveCount(0);
 await expect(dialog.getByRole('textbox',{name:'菜单详情字段'})).toBeFocused();
 await page.keyboard.press('Tab');expect(await dialog.evaluate(el=>el.contains(document.activeElement))).toBe(true);
 await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);
 await expect(page.getByRole('button',{name:'提示触发器',exact:true})).toBeFocused();
});

test('DropdownMenu closing its parent leaves focus return to that Dialog',async({page})=>{
 await page.goto(fixture('case=overlays'));
 const opener=page.getByRole('button',{name:'打开菜单外层弹窗'});await opener.click();
 await openKeyboardMenu(page,'弹窗菜单');
 await expect(page.getByRole('menuitem',{name:'关闭父弹窗',exact:true})).toBeFocused();
 await page.keyboard.press('Enter');await expect(page.getByRole('dialog')).toHaveCount(0);
 await expect(page.getByRole('menu')).toHaveCount(0);await expect(opener).toBeFocused();
 await page.keyboard.press('Tab');await expect(page.getByRole('button',{name:'背景操作',exact:true})).toBeFocused();
});
