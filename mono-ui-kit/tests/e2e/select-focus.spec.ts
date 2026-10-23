import {expect,test,type Locator,type Page} from '@playwright/test';

async function pointerChoice(page:Page,trigger:Locator,option:string){
 await trigger.click();await page.getByRole('option',{name:option,exact:true}).click();
 await expect(page.locator('.ui-select-menu')).toHaveCount(0);await expect(trigger).toBeFocused();
 await page.mouse.move(0,0);
}
async function keyboardRing(trigger:Locator,restingShadow:string){
 await expect(trigger).toBeFocused();
 await expect.poll(()=>trigger.evaluate(el=>el.matches(':focus-visible'))).toBe(true);
 await expect(trigger).not.toHaveCSS('box-shadow',restingShadow);
}
for(const theme of ['light','dark'] as const){
 test(`page-size pointer choices clear the halo, while mixed input and Tab retain keyboard focus / ${theme}`,async({page})=>{
  await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);
  await page.goto('/');const trigger=page.getByRole('navigation',{name:'项目分页',exact:true}).getByRole('combobox');
  const resting=await trigger.evaluate(el=>getComputedStyle(el).boxShadow);
  await pointerChoice(page,trigger,'20 条 / 页');await expect(trigger).toHaveText('20 条 / 页');
  await expect(trigger).toHaveCSS('box-shadow',resting);await expect(trigger).toHaveCSS('outline-style','none');
  // Keyboard use immediately after a pointer choice restores its visible focus.
  await page.keyboard.press('Space');await expect(page.getByRole('option',{name:'20 条 / 页',exact:true})).toBeFocused();
  await page.keyboard.press('Home');await expect(page.getByRole('option',{name:'5 条 / 页',exact:true})).toBeFocused();await page.keyboard.press('Enter');
  await expect(page.locator('.ui-select-menu')).toHaveCount(0);await expect(trigger).toHaveText('5 条 / 页');await keyboardRing(trigger,resting);
  // A keyboard-opened menu can still be completed by pointer without a sticky ring.
  await page.keyboard.press('Space');await page.getByRole('option',{name:'10 条 / 页',exact:true}).click();
  await expect(page.locator('.ui-select-menu')).toHaveCount(0);await expect(trigger).toBeFocused();await page.mouse.move(0,0);await expect(trigger).toHaveCSS('box-shadow',resting);
  await page.keyboard.press('Tab');await expect(trigger).not.toBeFocused();await page.keyboard.press('Shift+Tab');await keyboardRing(trigger,resting);
  await trigger.click();await page.keyboard.press('Escape');await expect(page.locator('.ui-select-menu')).toHaveCount(0);await keyboardRing(trigger,resting);
 });
 test(`Dialog and error Selects keep their focus return and error border without pointer halos / ${theme}`,async({page})=>{
  await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);
  await page.goto('/');const opener=page.getByRole('button',{name:'新建项目',exact:true});await opener.click();
  const dialog=page.getByRole('dialog'),trigger=dialog.getByRole('combobox',{name:'项目类型',exact:true});
  const resting=await trigger.evaluate(el=>getComputedStyle(el).boxShadow);
  await pointerChoice(page,trigger,'效率工具');await expect(trigger).toHaveCSS('box-shadow',resting);await expect(dialog).toBeVisible();
  await page.keyboard.press('Tab');await expect(dialog.getByRole('textbox',{name:'描述（可选）',exact:true})).toBeFocused();
  await page.keyboard.press('Shift+Tab');await keyboardRing(trigger,resting);
  await page.keyboard.press('Escape');await expect(page.getByRole('dialog')).toHaveCount(0);await expect(opener).toBeFocused();
  await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'组件实验室',exact:true}).click();
  await page.getByRole('navigation',{name:'组件分类'}).getByRole('button',{name:'选择与切换',exact:true}).click();
  const invalid=page.getByRole('combobox',{name:'错误类型',exact:true}),border=await invalid.evaluate(el=>getComputedStyle(el).borderColor);
  const errorResting=await invalid.evaluate(el=>getComputedStyle(el).boxShadow);
  await pointerChoice(page,invalid,'桌面应用');await expect(invalid).toHaveAttribute('aria-invalid','true');await expect(invalid).toHaveCSS('border-color',border);await expect(invalid).toHaveCSS('box-shadow',errorResting);
  await page.keyboard.press('Tab');await page.keyboard.press('Shift+Tab');await keyboardRing(invalid,errorResting);await expect(invalid).toHaveCSS('border-color',border);
 });
}
test('forced colors preserve a visible keyboard outline without leaving one after pointer selection',async({page})=>{
 await page.emulateMedia({forcedColors:'active'});await page.goto('/');
 const trigger=page.getByRole('navigation',{name:'项目分页',exact:true}).getByRole('combobox');
 await pointerChoice(page,trigger,'5 条 / 页');await expect(trigger).toHaveCSS('outline-style','none');
 await page.keyboard.press('Tab');await page.keyboard.press('Shift+Tab');await expect(trigger).toBeFocused();await expect(trigger).toHaveCSS('outline-style','solid');await expect(trigger).toHaveCSS('outline-width','2px');
 await trigger.click();await page.keyboard.press('Escape');await expect(page.locator('.ui-select-menu')).toHaveCount(0);await expect(trigger).toHaveCSS('outline-style','solid');
 await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'组件实验室',exact:true}).click();
 await page.getByRole('navigation',{name:'组件分类'}).getByRole('button',{name:'选择与切换',exact:true}).click();
 const invalid=page.getByRole('combobox',{name:'错误类型',exact:true});await pointerChoice(page,invalid,'桌面应用');await expect(invalid).toHaveCSS('outline-style','none');
 await page.keyboard.press('Tab');await page.keyboard.press('Shift+Tab');await expect(invalid).toBeFocused();await expect(invalid).toHaveCSS('outline-style','solid');await expect(invalid).toHaveCSS('box-shadow','none');
});
