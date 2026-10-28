import {test,expect,type Page} from '@playwright/test';

async function noSelection(page:Page){
 await expect(page.getByText(/^已选 \d+ 项$/)).toHaveCount(0);
 await expect(page.locator('tbody [role="checkbox"][aria-checked="true"]')).toHaveCount(0);
}

const more=(page:Page,name='Desktop Studio')=>page.getByRole('button',{name:`更多操作：${name}`,exact:true});
for(const theme of ['light','dark'] as const){
 test.describe(`real project menu / ${theme}`,()=>{
  test.beforeEach(async({page})=>{await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await page.goto('/');});
  test('direct name and menu detail preserve checking; delete invokes existing confirmation only once',async({page})=>{
   await page.getByRole('checkbox',{name:'选择 Desktop Studio',exact:true}).click();await more(page).click();await expect(page.getByRole('dialog')).toHaveCount(0);await expect(page.getByText('已选 1 项',{exact:true})).toBeVisible();
   await page.getByRole('menuitem',{name:'查看详情',exact:true}).click();const detail=page.getByRole('dialog',{name:'Desktop Studio',exact:true});await expect(detail).toBeVisible();expect(await detail.evaluate(el=>el.contains(document.activeElement))).toBe(true);
   await page.keyboard.press('Escape');await expect(more(page)).toBeFocused();await expect(page.getByRole('checkbox',{name:'选择 Desktop Studio',exact:true})).toBeChecked();
   await more(page).click();await page.getByRole('menuitem',{name:'删除项目',exact:true}).click();const confirm=page.getByRole('alertdialog',{name:'删除这个项目？'});await expect(confirm).toBeVisible();expect(await confirm.evaluate(el=>el.contains(document.activeElement))).toBe(true);
   await expect(page.getByRole('button',{name:'Desktop Studio',exact:true,includeHidden:true})).toHaveCount(1);await expect(page.locator('tbody tr')).toHaveCount(7);
   await confirm.getByRole('button',{name:'取消',exact:true}).click();await expect(more(page)).toBeFocused();await expect(page.getByRole('checkbox',{name:'选择 Desktop Studio',exact:true})).toBeChecked();
   await more(page).click();await page.getByRole('menuitem',{name:'删除项目',exact:true}).click();await page.getByRole('button',{name:'确认删除',exact:true}).click();await expect(confirm).toHaveCount(0);await expect(page.getByRole('dialog')).toHaveCount(0);await expect(page.locator('tbody tr')).toHaveCount(6);await noSelection(page);
   await page.getByRole('button',{name:'文件整理助手',exact:true}).click();await expect(page.getByRole('dialog',{name:'文件整理助手',exact:true})).toBeVisible();
  });
  test('copy reports after actual success/failure and retains persistent unsaved warning',async({page})=>{
   await page.evaluate(()=>{
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:(value:string)=>{(window as any).copiedNames=[...((window as any).copiedNames??[]),value];return new Promise<void>(resolve=>(window as any).finishCopy=resolve);}}});
   });
   await more(page).click();await page.getByRole('menuitem',{name:'复制项目名称'}).click();await expect(page.getByText('已复制项目名称：Desktop Studio',{exact:true})).toHaveCount(0);
   expect(await page.evaluate(()=>(window as any).copiedNames)).toEqual(['Desktop Studio']);await page.evaluate(()=>(window as any).finishCopy());await expect(page.locator('.ui-toast-message')).toHaveText('已复制项目名称：Desktop Studio');
   await page.evaluate(()=>{
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:()=>Promise.reject(new DOMException('Injected denied','NotAllowedError'))}});
    const original=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(key==='mono-records-v1')throw new DOMException('Injected save failure','QuotaExceededError');original.call(this,key,value);};
   });
   await more(page,'文件整理助手').click();await page.getByRole('menuitem',{name:'删除项目'}).click();await page.getByRole('button',{name:'确认删除'}).click();await expect(page.getByText('项目变更尚未保存到此设备',{exact:true})).toBeVisible();
   await more(page).click();await page.getByRole('menuitem',{name:'复制项目名称'}).click();await expect(page.getByRole('alert').filter({hasText:'复制项目名称失败'})).toContainText('复制项目名称失败，请检查剪贴板权限后重试。');await expect(page.getByRole('button',{name:'重试复制项目名称'})).toBeVisible();await expect(page.getByText('已复制项目名称：Desktop Studio',{exact:true})).toHaveCount(0);await expect(page.getByRole('button',{name:'重试保存记录'})).toBeVisible();
   await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:()=>Promise.resolve()}}));await more(page).click();await page.getByRole('menuitem',{name:'复制项目名称'}).click();await expect(page.locator('.ui-toast-message')).toHaveText('已复制项目名称：Desktop Studio');await expect(page.getByText('项目变更尚未保存到此设备',{exact:true})).toBeVisible();
  });
  test('lab menu renders long Chinese and disabled items, combines with Dialog and disables its shared trigger',async({page})=>{
   await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'组件实验室'}).click();
   await page.getByRole('navigation',{name:'组件分类'}).getByRole('button',{name:'提示与浮层',exact:true}).click();
   const trigger=page.getByRole('button',{name:'示例操作菜单',exact:true});await trigger.click();
   const menu=page.getByRole('menu');await expect(menu.getByRole('menuitem',{name:'暂不可用的操作（禁用项）'})).toHaveAttribute('aria-disabled','true');
   const long=menu.getByRole('menuitem',{name:'查看包含较长中文名称与完整补充说明的项目操作示例',exact:true});
   expect(await long.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);const bounds=(await menu.boundingBox())!,buttonBounds=(await page.getByRole('button',{name:'示例操作菜单',exact:true,includeHidden:true}).boundingBox())!;expect(Math.abs(bounds.x-buttonBounds.x)).toBeLessThanOrEqual(1);
   await long.click();await expect(page.getByText('长中文菜单项已执行。',{exact:true})).toBeVisible();await expect(trigger).toBeFocused();
   await trigger.click();await page.getByRole('menuitem',{name:'打开示例弹窗'}).click();const dialog=page.getByRole('dialog',{name:'操作弹窗',exact:true});await expect(dialog.getByRole('textbox',{name:'示例名称'})).toBeFocused();
   await dialog.getByRole('button',{name:'弹窗内操作'}).click();await page.keyboard.press('Escape');await expect(dialog).toBeVisible();await expect(dialog.getByRole('button',{name:'弹窗内操作'})).toBeFocused();
   await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);await expect(trigger).toBeFocused();
   await page.getByRole('checkbox',{name:'禁用菜单触发器'}).click();await expect(trigger).toBeDisabled();await expect(page.getByRole('button',{name:'图标操作菜单示例'})).toBeDisabled();
  });
 });
}
