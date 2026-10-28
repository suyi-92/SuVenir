import {test,expect,type Page} from '@playwright/test';

const row=(page:Page,name='Desktop Studio')=>page.locator('tbody tr').filter({has:page.getByRole('button',{name,exact:true,includeHidden:true})});
async function open(page:Page,name='Desktop Studio'){
 await row(page,name).locator('td').nth(2).click({button:'right'});await expect(page.getByRole('menu',{name:`项目操作：${name}`,exact:true})).toBeVisible();
}
for(const theme of ['light','dark'] as const){
 test.describe(`project context / ${theme}`,()=>{
  test.beforeEach(async({page})=>{await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await page.goto('/');});
  test('right row and both menus share single-row actions, preserve checking and legal table DOM',async({page})=>{
   await page.getByRole('checkbox',{name:'选择 文件整理助手',exact:true}).click();await open(page);
   await expect(page.getByRole('dialog')).toHaveCount(0);await expect(page.getByText('已选 1 项',{exact:true})).toBeVisible();await expect(row(page).getByRole('checkbox',{includeHidden:true})).not.toBeChecked();
   const contextItems=await page.getByRole('menuitem').allTextContents();await page.keyboard.press('Escape');await expect(row(page)).toBeFocused();
   await page.getByRole('button',{name:'更多操作：Desktop Studio',exact:true}).click();expect(await page.getByRole('menuitem').allTextContents()).toEqual(contextItems);await page.keyboard.press('Escape');
   await open(page);await page.getByRole('menuitem',{name:'查看详情',exact:true}).click();const detail=page.getByRole('dialog',{name:'Desktop Studio',exact:true});await expect(detail).toBeVisible();
   await expect(page.locator('.ui-context-menu')).toHaveCount(0);expect(await detail.evaluate(el=>el.contains(document.activeElement))).toBe(true);
   await page.keyboard.press('Escape');await expect(row(page)).toBeFocused();await expect(page.getByRole('checkbox',{name:'选择 文件整理助手',exact:true})).toBeChecked();
   await row(page).getByRole('button',{name:'Desktop Studio',exact:true}).click();await expect(detail).toBeVisible();await page.keyboard.press('Escape');
   expect(await page.locator('tbody').evaluate(el=>[...el.children].every(row=>row.tagName==='TR'&&[...row.children].every(cell=>cell.tagName==='TD')))).toBe(true);
   await expect(page.locator('table')).toHaveCount(1);await expect(page.locator('tbody tr')).toHaveCount(7);
  });
  test('keyboard menus from row or name, cancel delete and delete only the target with fallback focus',async({page})=>{
   await page.getByRole('checkbox',{name:'选择 Desktop Studio',exact:true}).click();await page.getByRole('checkbox',{name:'选择 文件整理助手',exact:true}).click();
   await row(page).getByRole('button',{name:'Desktop Studio',exact:true}).focus();await page.keyboard.press('Shift+F10');await expect(page.getByRole('menu')).toBeVisible();
   await page.getByRole('menuitem',{name:'删除项目',exact:true}).click();const confirm=page.getByRole('alertdialog',{name:'删除这个项目？'});await expect(confirm).toBeVisible();expect(await confirm.evaluate(el=>el.contains(document.activeElement))).toBe(true);
   await confirm.getByRole('button',{name:'取消',exact:true}).click();await expect(row(page)).toBeFocused();await expect(page.getByText('已选 2 项',{exact:true})).toBeVisible();await expect(page.locator('tbody tr')).toHaveCount(7);
   await page.keyboard.press('ContextMenu');
   const keyboardMenu=page.getByRole('menu',{name:'项目操作：Desktop Studio',exact:true});await expect(keyboardMenu).toBeVisible();
   await expect(keyboardMenu.getByRole('menuitem',{name:'查看详情',exact:true})).toBeFocused();
   // Radix applies roving End focus in a deferred task; activate its actual target.
   await page.keyboard.press('End');await expect(keyboardMenu.getByRole('menuitem',{name:'删除项目',exact:true})).toBeFocused();
   await page.keyboard.press('Enter');await expect(confirm).toBeVisible();
   await confirm.getByRole('button',{name:'确认删除',exact:true}).click();await expect(confirm).toHaveCount(0);await expect(row(page)).toHaveCount(0);await expect(page.locator('tbody tr')).toHaveCount(6);
   await expect(page.getByText('已选 1 项',{exact:true})).toBeVisible();await expect(page.getByRole('checkbox',{name:'选择 文件整理助手',exact:true})).toBeChecked();
   await expect(page.getByRole('button',{name:'新建项目',exact:true})).toBeFocused();await expect(page.locator('body')).not.toHaveCSS('pointer-events','none');await expect(page.locator('body')).not.toHaveAttribute('data-scroll-locked');
   await page.getByRole('button',{name:'文件整理助手',exact:true}).click();await expect(page.getByRole('dialog',{name:'文件整理助手',exact:true})).toBeVisible();
  });
  test('copy is once, awaits actual write and reports failure without changing checks',async({page})=>{
   await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:(name:string)=>{(window as any).names=[...((window as any).names??[]),name];return new Promise<void>(resolve=>(window as any).finish=resolve);}}}));
   await page.getByRole('checkbox',{name:'选择 文件整理助手',exact:true}).click();await open(page);await page.getByRole('menuitem',{name:'复制项目名称'}).click();
   expect(await page.evaluate(()=>(window as any).names)).toEqual(['Desktop Studio']);await expect(page.getByText('已复制项目名称：Desktop Studio',{exact:true})).toHaveCount(0);await expect(row(page)).toBeFocused();
   await page.evaluate(()=>(window as any).finish());await expect(page.locator('.ui-toast-message')).toHaveText('已复制项目名称：Desktop Studio');
   await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:()=>Promise.reject(new DOMException('Injected denied','NotAllowedError'))}}));
   await open(page);await page.getByRole('menuitem',{name:'复制项目名称'}).click();await expect(page.getByRole('alert').filter({hasText:'复制项目名称失败'})).toContainText('复制项目名称失败，请检查剪贴板权限后重试。');await expect(page.getByRole('button',{name:'重试复制项目名称'})).toBeVisible();await expect(page.getByText('已选 1 项',{exact:true})).toBeVisible();
  });
  test('lab states and Dialog context → nested details preserve focus and layer dismissal',async({page})=>{
   await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'组件实验室'}).click();
   await page.getByRole('navigation',{name:'组件分类'}).getByRole('button',{name:'提示与浮层',exact:true}).click();const trigger=page.getByLabel('右键操作示例区域',{exact:true});
   await trigger.click({button:'right',position:{x:15,y:15}});await expect(page.getByRole('menu',{name:'实验室右键操作'})).toBeVisible();await expect(page.getByRole('menuitem',{name:'暂不可用的操作（禁用项）'})).toHaveAttribute('aria-disabled','true');
   await page.getByRole('menuitem',{name:'打开示例弹窗'}).click();const parent=page.getByRole('dialog',{name:'操作弹窗',exact:true});await expect(parent.getByRole('textbox',{name:'示例名称'})).toBeFocused();
   const inner=page.getByLabel('弹窗内右键区域',{exact:true});await inner.focus();await page.keyboard.press('Shift+F10');await page.getByRole('menuitem',{name:'打开内层详情'}).click();const child=page.getByRole('dialog',{name:'右键菜单详情',exact:true});await expect(child.getByRole('textbox')).toBeFocused();
   await page.keyboard.press('Escape');await expect(inner).toBeFocused();await expect(parent).toBeVisible();await page.keyboard.press('ContextMenu');await page.keyboard.press('Escape');await expect(parent).toBeVisible();await expect(inner).toBeFocused();
   await page.keyboard.press('Escape');await expect(parent).toHaveCount(0);await expect(trigger).toBeFocused();
   await page.getByRole('checkbox',{name:'禁用右键区域'}).click();await trigger.click({button:'right',position:{x:15,y:15}});await page.keyboard.press('Escape');await expect(page.getByRole('menu')).toHaveCount(0);
  });
 });
}
