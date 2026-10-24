import path from 'node:path';
import {expect,test,type Locator,type Page} from '@playwright/test';

const transparent='rgba(0, 0, 0, 0)';
const fixture=(name:string,query='')=>`/@fs/${path.resolve(`tests/visual-fixtures/${name}.html`).replaceAll('\\','/')}?${query}`;
async function enterSettings(page:Page){
 await page.goto('/');
 await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'界面模板',exact:true}).click();
 await page.getByRole('navigation',{name:'组件展厅页面'}).getByRole('button',{name:'参数与设置',exact:true}).click();
}
async function transparentFeedback(page:Page,trigger:Locator){
 await expect(trigger).toHaveCSS('background-color',transparent);
  await trigger.scrollIntoViewIfNeeded();
 const before=await trigger.boundingBox();
 await trigger.hover();await expect(trigger).toHaveCSS('background-color',transparent);
 await page.mouse.down();await expect(trigger).toHaveCSS('background-color',transparent);
 await page.mouse.move(1,1);await page.mouse.up();
 expect(await trigger.boundingBox()).toEqual(before);
}

for(const theme of ['light','dark'] as const){
 test(`shared content Tabs show a text indicator without a filled hover block / ${theme}`,async({page})=>{
  await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);
  await page.goto(fixture('tabs'));
  const selected=page.getByRole('tab',{name:'参数',exact:true}),preview=page.getByRole('tab',{name:'预览',exact:true});
  await transparentFeedback(page,selected);await transparentFeedback(page,preview);
  await expect(selected).toHaveAttribute('aria-selected','true');await expect(preview).toHaveAttribute('aria-selected','false');
  const indicator=await selected.evaluate(element=>{const style=getComputedStyle(element,'::after');return {color:style.backgroundColor,height:style.height};});
  expect(indicator.color).not.toBe(transparent);expect(indicator.height).toBe('2px');
  await expect(page.getByRole('tab',{name:'禁用入口',exact:true})).toHaveCSS('background-color',transparent);
  await selected.focus();await page.keyboard.press('ArrowRight');await expect(preview).toBeFocused();
  await expect(preview).toHaveCSS('outline-style','solid');await expect(preview).toHaveCSS('outline-width','2px');
  await expect(selected).toHaveAttribute('aria-selected','true');await page.keyboard.press('Enter');await expect(preview).toHaveAttribute('aria-selected','true');
  await enterSettings(page);
  const basic=page.getByRole('tab',{name:'基础参数',exact:true}),output=page.getByRole('tab',{name:'输出选项',exact:true});
  await transparentFeedback(page,basic);await transparentFeedback(page,output);
  await output.click();await expect(page.getByRole('textbox',{name:'输出前缀',exact:true})).toBeVisible();
  await expect(output).toHaveAttribute('aria-selected','true');
 });

 test(`Collapsible and Accordion retain a full hit target without a filled hover row / ${theme}`,async({page})=>{
  await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);
  await page.goto(fixture('folding','closed'));
  const trigger=page.getByRole('button',{name:'高级选项',exact:true}),accordion=page.getByRole('button',{name:'第一组参数提交规则',exact:true});
  for(const button of [trigger,accordion]){
   await transparentFeedback(page,button);
   expect((await button.boundingBox())!.width).toBeGreaterThan(300);
   await button.focus();await page.keyboard.press('Tab');await page.keyboard.press('Shift+Tab');await expect(button).toBeFocused();
   await expect(button).toHaveCSS('outline-style','solid');await expect(button).toHaveCSS('outline-width','2px');
  }
  await expect(page.getByRole('button',{name:'第三组禁用说明',exact:true})).toHaveCSS('background-color',transparent);
  await expect(trigger).toHaveAttribute('aria-expanded','false');
  await trigger.click({position:{x:(await trigger.boundingBox())!.width-18,y:18}});
  await expect(trigger).toHaveAttribute('aria-expanded','true');await expect(page.getByRole('spinbutton',{name:'高级份数',exact:true})).toBeVisible();
  await enterSettings(page);
  const explanation=page.getByRole('button',{name:'本页用到的组件',exact:true});
  await transparentFeedback(page,explanation);await explanation.click();await expect(explanation).toHaveAttribute('aria-expanded','true');
  await expect(page.getByRole('group',{name:'本页用到的组件',exact:true})).toContainText('Tabs');
 });
}
