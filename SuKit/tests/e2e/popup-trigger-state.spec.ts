import path from 'node:path';
import {expect,test,type Locator} from '@playwright/test';
const fixture=(query='')=>`/@fs/${path.resolve('tests/visual-fixtures/popup-trigger-state.html').replaceAll('\\','/')}?${query}`;
const color=(target:Locator,property:string)=>target.evaluate((node,property)=>getComputedStyle(node).getPropertyValue(property),property);
const token=(target:Locator,name:string)=>target.evaluate((node,name)=>{
 const probe=node.ownerDocument.createElement('span');probe.style.backgroundColor=getComputedStyle(node).getPropertyValue(name);node.ownerDocument.body.append(probe);
 const result=getComputedStyle(probe).backgroundColor;probe.remove();return result;
},name);
for(const theme of ['light','dark'])test.describe(theme,()=>{
 test.beforeEach(async({page})=>{await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);});
 for(const kind of ['menu','popover','select','combobox'])test(`${kind} keeps its accepted expanded trigger selected and restores on close / ${theme}`,async({page})=>{
  await page.goto(fixture());
  const target=kind==='menu'?page.getByRole('button',{name:'参数操作',exact:true,includeHidden:true}):kind==='popover'?page.getByRole('button',{name:'筛选日志',exact:true,includeHidden:true}):page.getByRole('combobox',{name:kind==='select'?'求解方式':'工程',exact:true,includeHidden:true});
  const before=await color(target,'background-color');
  await target.click();await expect(target).toHaveAttribute('aria-expanded','true');
  const panel=kind==='menu'?page.getByRole('menu'):kind==='popover'?page.getByRole('dialog',{name:'显示设置'}):page.getByRole('listbox');
  await expect(panel).toBeVisible();await panel.hover();await expect(target).toHaveCSS('background-color',await token(target,'--ui-selected'));
  if(kind==='combobox')await expect(page.getByRole('button',{name:'收起工程候选'})).toHaveCSS('background-color',await token(target,'--ui-selected'));
  if(kind==='menu'||kind==='popover')await expect(target).toHaveCSS('border-color',await token(target,'--ui-border-strong'));
  if(kind==='menu')await page.screenshot({path:path.resolve(`.local/popup-trigger-20261102/output/menu-${theme}.png`)});
  await page.keyboard.press('Escape');await expect(target).toHaveAttribute('aria-expanded','false');await page.mouse.move(0,0);await expect(target).toHaveCSS('background-color',before);
  await expect(page.getByLabel('操作次数')).toHaveText('0');
 });
 test(`rejected Popover close stays selected while its background remains usable / ${theme}`,async({page})=>{
  await page.goto(fixture('reject'));const trigger=page.getByRole('button',{name:'筛选日志',exact:true,includeHidden:true});await trigger.click();
  await page.getByRole('button',{name:'工作区操作',exact:true}).click();await expect(page.getByLabel('操作次数')).toHaveText('1');
  await expect(trigger).toHaveAttribute('aria-expanded','true');await expect(trigger).toHaveCSS('background-color',await token(trigger,'--ui-selected'));
  await page.getByRole('checkbox',{name:'拒绝关闭'}).uncheck();await page.getByRole('button',{name:'关闭显示设置'}).click();await expect(trigger).toHaveAttribute('aria-expanded','false');
 });
 test(`expanded Select and Combobox preserve error borders / ${theme}`,async({page})=>{
  await page.goto(fixture('error'));
  for(const name of ['求解方式','工程']){
   const target=page.getByRole('combobox',{name,exact:true,includeHidden:true}),before=await color(target,'border-color');await target.click();
   await expect(target).toHaveAttribute('aria-expanded','true');await expect(target).toHaveCSS('border-color',before);await expect(target).toHaveCSS('background-color',await token(target,'--ui-selected'));
   await page.keyboard.press('Escape');
  }
 });
 test(`expanded primary menu retains its primary semantic colors / ${theme}`,async({page})=>{
  await page.goto(fixture());const trigger=page.getByRole('button',{name:'主要操作',exact:true,includeHidden:true}),foreground=await color(trigger,'color');await trigger.click();
  await expect(trigger).toHaveCSS('color',foreground);await expect(trigger).toHaveCSS('background-color',await token(trigger,'--ui-primary-pressed'));
  await page.keyboard.press('Escape');
 });
 test(`disabled triggers keep disabled appearance and do not open / ${theme}`,async({page})=>{
  await page.goto(fixture('disabled'));
  for(const name of ['参数操作','主要操作','筛选日志'])await expect(page.getByRole('button',{name,exact:true,includeHidden:true})).toBeDisabled();
  for(const name of ['求解方式','工程'])await expect(page.getByRole('combobox',{name,exact:true,includeHidden:true})).toBeDisabled();
  await expect(page.getByRole('dialog')).toHaveCount(0);await expect(page.getByRole('menu')).toHaveCount(0);await expect(page.getByRole('listbox')).toHaveCount(0);
 });
});

for(const theme of ['light','dark'])test.describe(`dismiss focus / ${theme}`,()=>{
 test.beforeEach(async({page})=>{await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);});
 test('outside pointer dismissal restores the ghost trigger without a false keyboard border',async({page})=>{
  await page.goto(fixture());const trigger=page.getByRole('button',{name:'参数操作',exact:true,includeHidden:true});
  const original=await trigger.boundingBox(),border=await color(trigger,'border-color'),background=await color(trigger,'background-color');
  await trigger.click();await expect(trigger).toHaveAttribute('aria-expanded','true');
  await page.mouse.click(12,600);await expect(trigger).toHaveAttribute('aria-expanded','false');await page.mouse.move(0,0);
  await expect(trigger).toBeFocused();await expect(trigger).toHaveCSS('border-color',border);await expect(trigger).toHaveCSS('outline-style','none');await expect(trigger).toHaveCSS('background-color',background);
  expect(await trigger.boundingBox()).toEqual(original);
  await page.screenshot({path:path.resolve(`.local/menu-dismiss-20261102/closed-${theme}.png`)});
  await page.keyboard.press('Enter');await expect(page.getByRole('menu')).toBeVisible();await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();await expect(trigger).not.toHaveAttribute('data-pointer-focus','true');
  await expect(trigger).toHaveCSS('border-color',await token(trigger,'--ui-field-focus-border'));
  await expect(page.getByLabel('操作次数')).toHaveText('0');
 });
 test('pointer selection restores normal appearance while keyboard selection keeps its focus indication',async({page})=>{
  await page.goto(fixture());const trigger=page.getByRole('button',{name:'参数操作',exact:true,includeHidden:true}),border=await color(trigger,'border-color');
  await trigger.click();await page.getByRole('menuitem',{name:'执行参数操作',exact:true}).click();
  await expect(trigger).toHaveAttribute('aria-expanded','false');await page.mouse.move(0,0);await expect(trigger).toHaveCSS('border-color',border);
  await expect(page.getByLabel('操作次数')).toHaveText('1');
  await trigger.focus();await page.keyboard.press('ArrowDown');await page.keyboard.press('Enter');
  await expect(trigger).toHaveAttribute('aria-expanded','false');await expect(trigger).toBeFocused();
  await expect(trigger).toHaveCSS('border-color',await token(trigger,'--ui-field-focus-border'));
  await expect(page.getByLabel('操作次数')).toHaveText('2');
 });
 test('inline checkbox descriptions use available width and retain label, description and error semantics',async({page})=>{
  await page.goto(fixture('checkbox&error'));const checkbox=page.getByRole('checkbox',{name:'暂停修改求解设置',exact:true});
  const description=page.getByText('准备完成后等待确认，再继续执行。',{exact:true});
  const label=page.locator('label').filter({hasText:'暂停修改求解设置'});
  const labelBox=await label.boundingBox(),helpBox=await description.boundingBox();
  expect(Math.abs(helpBox!.y-labelBox!.y)).toBeLessThanOrEqual(6);expect(helpBox!.x).toBeGreaterThan(labelBox!.x+labelBox!.width);
  await expect(checkbox).toHaveAttribute('aria-describedby',new RegExp((await description.getAttribute('id'))!));await expect(checkbox).toHaveAttribute('aria-invalid','true');
  await label.click();await expect(checkbox).toBeChecked();await expect(page.getByLabel('操作次数')).toHaveText('1');await expect(page.getByRole('alert')).toHaveText('请选择后重试');
  const standard=page.getByText('默认仍显示在下一行。',{exact:true}),standardLabel=page.locator('label').filter({hasText:'默认说明布局'});
  expect((await standard.boundingBox())!.y).toBeGreaterThan((await standardLabel.boundingBox())!.y);
  await page.screenshot({path:path.resolve(`.local/menu-dismiss-20261102/inline-${theme}.png`)});
  await page.goto(fixture('checkbox&narrow&disabled'));await expect(page.getByRole('checkbox',{name:'暂停修改求解设置',exact:true})).toBeDisabled();
  const wrapped=page.getByText('准备完成后等待确认，再继续执行。',{exact:true});
  expect((await wrapped.boundingBox())!.y).toBeGreaterThan((await page.locator('label').filter({hasText:'暂停修改求解设置'}).boundingBox())!.y);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 });
});
