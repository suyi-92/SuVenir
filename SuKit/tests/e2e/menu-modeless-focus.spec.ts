import path from 'node:path';
import {expect,test} from '@playwright/test';

const fixture=`/@fs/${path.resolve('tests/visual-fixtures/modeless-dialog.html').replaceAll('\\','/')}`;

for(const theme of ['light','dark'])for(const menu of ['dropdown','context'])for(const unmount of [false,true])for(const input of ['pointer','keyboard']){
 test(`${menu} hands ${input} focus to a nonmodal Dialog${unmount?' after menu removal':''} / ${theme}`,async({page})=>{
  await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);
  await page.goto(`${fixture}?menu=${menu}${unmount?'&unmount':''}`);
  const trigger=page.getByRole('button',{name:'工具菜单入口',exact:true});
  if(input==='pointer')await trigger.click({button:menu==='context'?'right':'left'});
  else{
   await trigger.focus();await page.keyboard.press(menu==='context'?'Shift+F10':'ArrowDown');
  }
  const item=page.getByRole('menuitem',{name:'打开菜单工具',exact:true});
  if(input==='pointer')await item.click();
  else{await expect(item).toBeFocused();await page.keyboard.press('Enter');}
  const dialog=page.getByRole('dialog',{name:'菜单工具',exact:true}),field=dialog.getByRole('textbox',{name:'工具输入'});
  await expect(dialog).toHaveAttribute('aria-modal','false');
  // Wait for the menu's exit and Radix's deferred close autofocus before typing.
  await expect(page.locator('[data-ui-menu-content]')).toHaveCount(0);
  await page.waitForTimeout(100);
  await expect(dialog).toBeFocused();await field.click();await expect(field).toBeFocused();
  await page.keyboard.type('status');await expect(field).toHaveValue('status');
  await expect(page.locator('body')).not.toHaveCSS('pointer-events','none');
  await expect(page.locator('body')).not.toHaveAttribute('data-scroll-locked');
  if(unmount)await expect(trigger).toHaveCount(0);
  await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);
  await expect(unmount?page.getByRole('button',{name:'背景操作',exact:true}):trigger).toBeFocused();
 });
}

test('ordinary menu dismissal inside the same nonmodal Dialog restores its own trigger',async({page})=>{
 await page.goto(`${fixture}?menu=dropdown`);
 await page.getByRole('button',{name:'工具菜单入口',exact:true}).click();
 await page.getByRole('menuitem',{name:'打开菜单工具',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'菜单工具',exact:true});
 await expect(page.locator('[data-ui-menu-content]')).toHaveCount(0);
 const trigger=dialog.getByRole('button',{name:'工具内操作',exact:true});
 await trigger.click();await page.keyboard.press('Escape');
 await expect(page.locator('[data-ui-menu-content]')).toHaveCount(0);
 await expect(trigger).toBeFocused();await expect(dialog).toBeVisible();
 await trigger.click();await page.getByRole('menuitem',{name:'保留工具',exact:true}).click();
 await expect(page.locator('[data-ui-menu-content]')).toHaveCount(0);
 await expect(trigger).toBeFocused();await expect(dialog).toBeVisible();
});
