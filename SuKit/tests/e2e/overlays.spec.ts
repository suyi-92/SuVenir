import {test,expect} from '@playwright/test';

for(const theme of ['light','dark'] as const) {
 test.describe(`${theme} shared overlays`,()=>{
  test.beforeEach(async({page})=>{
   await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);
   await page.goto('/');
  });
  test('page filter supports pointer selection, keyboard selection and trigger focus return',async({page})=>{
   const trigger=page.getByRole('combobox',{name:'项目类型',exact:true});
   const triggerBox=(await trigger.boundingBox())!;
   await trigger.click();
   const menu=page.getByRole('listbox');await expect(menu).toBeVisible();
   // Measure final layout, after the real entrance scale finishes.
   await menu.evaluate(async element=>{
    await Promise.all(element.getAnimations().map(animation=>animation.finished));
   });
   const menuBox=(await menu.boundingBox())!;
   expect(Math.abs(menuBox.width-triggerBox.width)).toBeLessThanOrEqual(1);
   expect(menuBox.y).toBeGreaterThanOrEqual(triggerBox.y+triggerBox.height);
   const option=page.getByRole('option',{name:'效率工具',exact:true});
   await option.hover();await expect(option).toHaveAttribute('data-highlighted','');
   await option.click();await expect(menu).not.toBeVisible();await expect(trigger).toBeFocused();
   await expect(page.locator('tbody tr')).toHaveCount(2);
   await page.keyboard.press('Space');await expect(menu).toBeVisible();
   await expect(page.getByRole('option',{name:'效率工具',exact:true})).toBeFocused();
   await page.keyboard.press('Home');await expect(page.getByRole('option',{name:'所有类型',exact:true})).toBeFocused();await page.keyboard.press('Enter');
   await expect(trigger).toHaveText('所有类型');await expect(page.locator('tbody tr')).toHaveCount(7);
  });
  test('field descriptions, placeholders, empty options, disabled items and long labels are preserved',async({page})=>{
   await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'组件实验室',exact:true}).click();
   await page.getByRole('navigation',{name:'组件分类'}).getByRole('button',{name:'选择与切换',exact:true}).click();
   const trigger=page.getByRole('combobox',{name:'默认类型',exact:true});await trigger.click();
   const disabled=page.getByRole('option',{name:'危险操作',exact:true});await expect(disabled).toHaveAttribute('aria-disabled','true');
   await page.keyboard.press('End');await expect(page.getByRole('option',{name:'轻量操作',exact:true})).toBeFocused();
   await disabled.click({force:true});await expect(page.getByRole('listbox')).toBeVisible();
   await page.keyboard.press('Escape');await expect(trigger).toBeFocused();await expect(trigger).toHaveText('主要操作');
   const invalid=page.getByRole('combobox',{name:'错误类型',exact:true});
   await expect(invalid).toHaveText('请选择项目类型');await expect(invalid).toHaveAttribute('aria-invalid','true');
   await expect(invalid).toHaveAccessibleDescription('选择一项以继续。 请选择类型。');
   const restingShadow=await invalid.evaluate(el=>getComputedStyle(el).boxShadow);
   await invalid.focus();await expect(invalid).toBeFocused();
   // The current design uses a tighter halo; verify visible feedback and error semantics.
   await expect(invalid).not.toHaveCSS('box-shadow',restingShadow);
   await expect(invalid).not.toHaveCSS('box-shadow','none');
   const danger=await invalid.evaluate(el=>{const probe=document.createElement('span');probe.style.color='var(--ui-danger)';el.parentElement!.append(probe);const color=getComputedStyle(probe).color;probe.remove();return color;});
   await expect(invalid).toHaveCSS('border-color',danger);
   await expect(page.getByRole('combobox',{name:'禁用类型',exact:true})).toBeDisabled();
   const empty=page.getByRole('combobox',{name:'空值类型',exact:true});await expect(empty).toHaveText('全部类型');await empty.click();
   const longOption=page.getByRole('option',{name:'用于验证菜单边界与换行策略的超长项目类型名称及说明文字',exact:true});
   expect(await longOption.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
   await longOption.click();expect(await empty.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
   await empty.click();await page.getByRole('option',{name:'全部类型',exact:true}).click();await expect(empty).toHaveText('全部类型');
  });
  test('nested Escape and outside clicks dismiss one layer at a time and restore focus',async({page})=>{
   const open=page.getByRole('button',{name:'新建项目',exact:true});await open.click();
   const dialog=page.getByRole('dialog'),trigger=dialog.getByRole('combobox',{name:'项目类型',exact:true});
   await expect(dialog.getByRole('textbox',{name:'项目名称',exact:true})).toBeFocused();
   await trigger.click();await expect(page.getByRole('listbox')).toBeVisible();
   await page.keyboard.press('Escape');await expect(page.getByRole('listbox')).not.toBeVisible();await expect(dialog).toBeVisible();await expect(trigger).toBeFocused();
   await page.keyboard.press('Escape');await expect(dialog).not.toBeVisible();await expect(open).toBeFocused();
   await open.click();await trigger.click();await page.getByRole('option',{name:'效率工具',exact:true}).click();
   await expect(trigger).toHaveText('效率工具');await expect(trigger).toBeFocused();
   const headingBox=(await dialog.getByRole('heading',{name:'新建项目',exact:true}).boundingBox())!;
   await trigger.click();await page.mouse.click(headingBox.x+10,headingBox.y+10);
   await expect(page.getByRole('listbox')).not.toBeVisible();await expect(dialog).toBeVisible();
   await trigger.click();await page.mouse.click(8,8);await expect(page.getByRole('listbox')).not.toBeVisible();await expect(dialog).toBeVisible();
   await page.mouse.click(8,8);await expect(dialog).not.toBeVisible();await expect(open).toBeFocused();
  });
  test('minimum window keeps long dialog actions visible and scrollable menus inside the viewport',async({page})=>{
   await page.setViewportSize({width:960,height:680});
   await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'组件实验室',exact:true}).click();
   await page.getByRole('navigation',{name:'组件分类'}).getByRole('button',{name:'提示与浮层',exact:true}).click();
   const open=page.getByRole('button',{name:'打开长表单',exact:true});await open.click();
   const dialog=page.getByRole('dialog'),body=dialog.locator('.ui-dialog-body'),header=dialog.locator('.ui-dialog-header'),footer=dialog.locator('.ui-dialog-footer');
   await expect(dialog.getByRole('textbox',{name:'自动聚焦名称',exact:true})).toBeFocused();
   // Measure the resting layout after the shared opening motion, not a transformed frame.
   await dialog.evaluate(async el=>{await Promise.all(el.getAnimations().map(animation=>animation.finished));});
   const headerBefore=await header.boundingBox(),footerBefore=await footer.boundingBox();
   expect(await body.evaluate(el=>el.scrollHeight>el.clientHeight)).toBe(true);
   await body.evaluate(el=>{el.scrollTop=el.scrollHeight;});
   expect(await header.boundingBox()).toEqual(headerBefore);expect(await footer.boundingBox()).toEqual(footerBefore);
   expect(footerBefore!.y+footerBefore!.height).toBeLessThanOrEqual(680);
   const trigger=dialog.getByRole('combobox',{name:'底部类型',exact:true});await trigger.click();
   const menu=page.getByRole('listbox');await expect(menu).toBeVisible();
   const box=(await menu.boundingBox())!;
   expect(box.x).toBeGreaterThanOrEqual(0);expect(box.y).toBeGreaterThanOrEqual(0);
   expect(box.x+box.width).toBeLessThanOrEqual(960);expect(box.y+box.height).toBeLessThanOrEqual(680);
   await page.keyboard.press('End');const last=page.getByRole('option',{name:'项目类型 32',exact:true});await expect(last).toBeFocused();
   expect(await last.evaluate(el=>{const r=el.getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight;})).toBe(true);
   await page.keyboard.press('Enter');await expect(trigger).toHaveText('项目类型 32');await expect(trigger).toBeFocused();
   for(let i=0;i<26;i++){await page.keyboard.press('Tab');expect(await dialog.evaluate(el=>el.contains(document.activeElement))).toBe(true);}
   await page.keyboard.press('Escape');await expect(open).toBeFocused();
   expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  });
 });
}
