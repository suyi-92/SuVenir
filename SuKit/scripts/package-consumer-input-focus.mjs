import assert from 'node:assert/strict';
import {expect} from '@playwright/test';

export async function checkInputFocusConsumer(page,{formFocusCapabilities,dialogContainerFocus=false}){
 const sample=page.getByTestId('package-input-focus'),tip=sample.getByRole('button',{name:'包内焦点提示入口',exact:true});
 const pointer=sample.getByRole('button',{name:'包内指针程序聚焦',exact:true});
 await pointer.click();await expect(tip).toBeFocused();await expect(page.getByRole('tooltip')).toHaveCount(0);
 await page.keyboard.press('Tab');await expect(pointer).toBeFocused();await page.keyboard.press('Shift+Tab');
 await expect(tip).toBeFocused();await expect(page.getByRole('tooltip',{name:'包内输入方式说明'})).toBeVisible();
 await page.keyboard.press('Escape');await expect(tip).toBeFocused();await expect(page.getByRole('tooltip')).toHaveCount(0);
 await tip.click();const staticDialog=page.getByRole('dialog',{name:'包内静态正文',exact:true});
 await expect(staticDialog).toBeFocused();await staticDialog.getByRole('button',{name:'关闭弹窗',exact:true}).click();
 await expect(staticDialog).toHaveCount(0);await expect(tip).toBeFocused();await page.mouse.move(1,1);await page.waitForTimeout(650);
 await expect(page.getByRole('tooltip')).toHaveCount(0);
 if(formFocusCapabilities){
  await sample.getByRole('button',{name:'恢复包内焦点样例',exact:true}).click();
  const form=sample.getByTestId('package-select-focus-form'),select=form.getByRole('combobox',{name:'包内必填可见选择',exact:true});
  const entries=()=>form.evaluate(element=>Array.from(new FormData(element)));
  await form.getByRole('button',{name:'提交包内必填选择',exact:true}).click();await expect(select).toBeFocused();
  await page.keyboard.press('ArrowDown');await expect(page.getByRole('listbox')).toBeVisible();await page.keyboard.press('Enter');
  await expect(select).toHaveText('包内 Alpha');await expect(select).toBeFocused();
  await form.getByRole('button',{name:'重置包内必填选择',exact:true}).click();
  await page.evaluate(()=>new Promise(resolve=>setTimeout(resolve,0)));
  await expect(select).toHaveText('包内 Alpha');await expect(sample.getByLabel('包内选择请求',{exact:true})).toHaveText('["alpha"]');
  assert.deepEqual(await entries(),[['choice','alpha']]);assert.equal(await form.evaluate(element=>element.checkValidity()),true);
  await sample.getByRole('button',{name:'允许包内重置',exact:true}).click();await form.getByRole('button',{name:'重置包内必填选择',exact:true}).click();
  await expect(sample.getByLabel('包内选择请求',{exact:true})).toHaveText('["alpha",""]');assert.deepEqual(await entries(),[['choice','']]);
  await sample.getByRole('button',{name:'打开包内移除菜单弹窗',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'包内菜单焦点回退',exact:true}),trigger=dialog.getByRole('button',{name:'包内待移除菜单',exact:true});
  const field=dialog.getByRole('textbox',{name:'包内菜单后续字段',exact:true});
  await expect(dialogContainerFocus?dialog:field).toBeFocused();
  if(dialogContainerFocus){await page.keyboard.press('Tab');await page.keyboard.press('Tab');await expect(field).toBeFocused();}
  await page.keyboard.press('Tab');await expect(trigger).toBeFocused();await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem',{name:'卸载包内菜单',exact:true})).toBeFocused();await page.keyboard.press('Enter');
  await expect(trigger).toHaveCount(0);await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(dialog.getByRole('button',{name:'关闭弹窗',exact:true})).toBeFocused();
  await page.keyboard.press('Tab');await expect(dialog.getByRole('textbox',{name:'包内菜单后续字段',exact:true})).toBeFocused();
  await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);
  await expect(sample.getByRole('button',{name:'打开包内移除菜单弹窗',exact:true})).toBeFocused();
 }
 return {status:0,capabilities:`pointer programmatic focus stays quiet; keyboard Tooltip and focus${formFocusCapabilities?'; visible Select validation/keyboard, canceled and accepted native reset/FormData, removed DropdownMenu fallback/continued Tab':''}`};
}
