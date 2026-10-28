import {test,expect,type Page,type Locator} from '@playwright/test';

const navigate=(page:Page,name:string)=>page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name,exact:true}).click();
const openMenu=(page:Page)=>page.locator('.ui-select-menu[data-state="open"]');
const dialogOf=(page:Page)=>page.locator('.ui-dialog[data-state="open"]');
async function clickCenter(page:Page,target:Locator){
 const bounds=(await target.boundingBox())!;
 await page.mouse.click(bounds.x+bounds.width/2,bounds.y+bounds.height/2);
}

test.describe('Select touch handoff',()=>{
 test.use({hasTouch:true});
 test('a single tap focuses a field or activates cancel without replaying a click',async({page})=>{
  await page.goto('/');const dialog=await createDialog(page),input=dialog.locator('#project-name'),trigger=dialog.locator('[role="combobox"]');
  await trigger.tap();const bounds=(await input.boundingBox())!;await page.touchscreen.tap(bounds.x+bounds.width/2,bounds.y+bounds.height/2);
  await expect(page.locator('.ui-select-menu')).toHaveCount(0);await expect(input).toBeFocused();
  await trigger.tap();await dialog.locator('[data-ui-action="cancel"]').tap();
  await expect(page.locator('.ui-dialog')).toHaveCount(0);await expect(page.locator('[data-ui-select-pointer-scope]')).toHaveCount(0);
 });
});
async function createDialog(page:Page){
 await page.getByRole('button',{name:'新建项目',exact:true}).click();
 const dialog=dialogOf(page);
 await expect(dialog.locator('#project-name')).toBeFocused();
 await dialog.evaluate(async el=>{await Promise.all(el.getAnimations().map(animation=>animation.finished));});
 return dialog;
}

for(const theme of ['light','dark'] as const){
 test.describe(`Select pointer handoff / ${theme}`,()=>{
  test.beforeEach(async({page})=>{
   await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);
   await page.goto('/');
  });

  test('one click focuses the intended textbox and preserves the selected value after hovering another option',async({page})=>{
   const dialog=await createDialog(page),input=dialog.locator('#project-name'),trigger=dialog.locator('[role="combobox"]');
   await input.fill('保留当前输入');await trigger.click();
   await page.getByRole('option',{name:'效率工具',exact:true}).hover();
   await clickCenter(page,input);
   await expect(openMenu(page)).toHaveCount(0);await expect(input).toBeFocused();
   await expect(page.locator('.ui-select-menu')).toHaveCount(0);
   await expect(input).toBeFocused();await expect(input).toHaveValue('保留当前输入');await expect(trigger).toHaveText('桌面应用');
   await page.keyboard.type('继续');await expect(input).toHaveValue(/继续/);
  });

  test('one click on cancel or close executes the original button action exactly once',async({page})=>{
   for(const selector of ['[data-ui-action="cancel"]','[aria-label="关闭弹窗"]']){
    const dialog=await createDialog(page),button=dialog.locator(selector);
    await button.evaluate(el=>{el.addEventListener('click',event=>{
     const root=document.documentElement;root.dataset.handoffClicks=String(Number(root.dataset.handoffClicks??0)+1);root.dataset.handoffTrusted=String(event.isTrusted);
    });});
    await dialog.locator('[role="combobox"]').click();await clickCenter(page,button);
    await expect(dialogOf(page)).toHaveCount(0);await expect(page.locator('.ui-dialog')).toHaveCount(0);
    await expect(page.locator('html')).toHaveAttribute('data-handoff-trusted','true');
   }
   await expect(page.locator('html')).toHaveAttribute('data-handoff-clicks','2');
   await expect(page.locator('[data-ui-select-pointer-scope]')).toHaveCount(0);
  });

  test('one click submits the current form for validation and then creates only one record',async({page})=>{
   const dialog=await createDialog(page),trigger=dialog.locator('[role="combobox"]'),input=dialog.locator('#project-name'),submit=dialog.locator('[data-ui-action="create"]');
   await trigger.click();await clickCenter(page,submit);
   await expect(openMenu(page)).toHaveCount(0);await expect(input).toHaveAttribute('aria-invalid','true');await expect(input).toBeFocused();
   await expect(page.locator('.ui-select-menu')).toHaveCount(0);await expect(input).toBeFocused();
   const name=`单击创建-${theme}`;await input.fill(name);await trigger.click();await clickCenter(page,submit);
   await expect(dialogOf(page)).toHaveCount(0);
   await page.getByRole('button',{name:'返回所有项目',exact:true}).click();
   await expect(page.getByRole('row').filter({hasText:name})).toHaveCount(1);
   expect(await page.evaluate(name=>JSON.parse(localStorage.getItem('mono-records-v1')!).filter((row:{name:string})=>row.name===name).length,name)).toBe(1);
  });

  test('one click switches Selects; disabled controls stay disabled and scope cleanup preserves later clicks',async({page})=>{
   await navigate(page,'组件实验室');
   await page.getByRole('navigation',{name:'组件分类'}).getByRole('button',{name:'选择与切换',exact:true}).click();
   const first=page.getByRole('combobox',{name:'空值类型',exact:true,includeHidden:true}),next=page.getByRole('combobox',{name:'默认类型',exact:true,includeHidden:true});
   await first.scrollIntoViewIfNeeded();await first.click();await clickCenter(page,next);
   await expect(openMenu(page)).toHaveCount(1);await expect(next).toHaveAttribute('aria-expanded','true');await expect(first).toHaveAttribute('aria-expanded','false');
   await expect(page.getByRole('option',{name:'主要操作',exact:true})).toBeFocused();
   await page.keyboard.press('Escape');await expect(page.locator('.ui-select-menu')).toHaveCount(0);await expect(next).toBeFocused();
   await expect(page.locator('[data-ui-select-pointer-scope]')).toHaveCount(0);
   const disabled=page.getByRole('combobox',{name:'禁用类型',exact:true,includeHidden:true});await first.click();await clickCenter(page,disabled);
   await expect(page.locator('.ui-select-menu')).toHaveCount(0);await expect(disabled).toBeDisabled();await expect(disabled).not.toBeFocused();
   await expect(disabled).toHaveAttribute('aria-expanded','false');await expect(first).toHaveText('全部类型');
  });

  test('page controls receive the same first click for search and navigation',async({page})=>{
   const trigger=page.getByRole('combobox',{name:'项目类型',exact:true}),search=page.getByRole('searchbox',{includeHidden:true});
   await trigger.click();await clickCenter(page,search);await expect(search).toBeFocused();
   await expect(page.locator('.ui-select-menu')).toHaveCount(0);await expect(search).toBeFocused();
   await trigger.click();await clickCenter(page,page.locator('.ui-nav').getByRole('button',{name:'设置',exact:true,includeHidden:true}));
   await expect(page.getByRole('heading',{name:'设置',exact:true})).toBeVisible();
   await expect(page.locator('[data-ui-select-pointer-scope]')).toHaveCount(0);
  });

  test('blank space, Escape and backdrop dismiss only the intended layer without clicking the background',async({page})=>{
   const dialog=await createDialog(page),trigger=dialog.locator('[role="combobox"]');
   await page.locator('.ui-sidebar button').evaluateAll(buttons=>buttons.forEach(button=>button.addEventListener('click',()=>{document.documentElement.dataset.backgroundClicked='true';})));
   await trigger.click();await clickCenter(page,dialog.locator('.ui-dialog-header h2'));
   await expect(page.locator('.ui-select-menu')).toHaveCount(0);await expect(trigger).not.toBeFocused();await expect(dialog).toBeVisible();
   await trigger.click();await page.keyboard.press('Escape');await expect(page.locator('.ui-select-menu')).toHaveCount(0);await expect(trigger).toBeFocused();
   await trigger.click();await page.mouse.click(20,160);
   await expect(page.locator('.ui-select-menu')).toHaveCount(0);await expect(dialog).toBeVisible();
   await expect(trigger).not.toBeFocused();await expect(page.locator('html')).not.toHaveAttribute('data-background-clicked','true');
   await page.mouse.click(20,160);await expect(page.locator('.ui-dialog')).toHaveCount(0);
   await expect(page.locator('html')).not.toHaveAttribute('data-background-clicked','true');
   await expect(page.locator('[data-ui-select-pointer-scope]')).toHaveCount(0);
  });
 });
}
