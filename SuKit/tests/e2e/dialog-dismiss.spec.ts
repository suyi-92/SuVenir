import path from 'node:path';
import {expect,test,type Locator,type Page} from '@playwright/test';
import {checkDialogDismissConsumer} from '../../scripts/package-consumer-dialog-dismiss.mjs';

const fixture=`/@fs/${path.resolve('tests/visual-fixtures/dialog-dismiss.html').replaceAll('\\','/')}`;
const dialog=(page:Page,generation=1)=>page.getByRole('dialog',{name:`认证提示 ${generation}`,exact:true});
async function open(page:Page,query='protected'){
 await page.goto(`${fixture}?${query}`);await page.getByRole('button',{name:'打开弹窗',exact:true}).click();await expect(dialog(page).getByLabel('凭据')).toBeFocused();
}
async function settle(panel:Locator){await panel.evaluate(async node=>{await Promise.all(node.getAnimations().map(animation=>animation.finished.catch(()=>{})));});}
async function outside(page:Page){await page.locator('.ui-dialog-overlay[data-state="open"]').click({position:{x:8,y:8}});}

for(const theme of ['light','dark'])test.describe(theme,()=>{
 test.beforeEach(async({page})=>{await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);});
 test('protected modal keeps its draft and focus after physical backdrop presses',async({page})=>{
  await open(page);const panel=dialog(page),input=panel.getByLabel('凭据');await input.fill('尚未提交的凭据');
  for(let cycle=0;cycle<2;cycle++){await outside(page);await expect(panel).toBeVisible();await expect(input).toHaveValue('尚未提交的凭据');await expect(input).toBeFocused();}
  await expect(page.getByLabel('关闭请求')).toHaveText('0');await expect(page.getByLabel('背景次数')).toHaveText('0');await expect(page.locator('body')).toHaveCSS('pointer-events','none');
 });
 for(const query of ['', 'explicit'])test(`default outside dismissal remains available (${query||'omitted'})`,async({page})=>{
  await open(page,query);await outside(page);await expect(dialog(page)).toHaveCount(0);await expect(page.getByLabel('关闭请求')).toHaveText('1');await expect(page.getByRole('button',{name:'打开弹窗',exact:true})).toBeFocused();
 });
 for(const protectedDialog of [false,true])test(`content outside path respects ${protectedDialog?'protected':'default'} dismissal`,async({page})=>{
  await open(page,protectedDialog?'protected':'');
  // A real pointer target above the backdrop exercises Radix's Content path
  // without running the Overlay handler. This target exists only for this probe.
  await page.evaluate(()=>{const target=document.createElement('div');target.dataset.outsideProbe='';target.style.cssText='position:fixed;left:0;top:0;width:20px;height:20px;z-index:99999;pointer-events:auto';document.body.append(target);});
  await page.locator('[data-outside-probe]').click();await expect(dialog(page)).toHaveCount(protectedDialog?1:0);await expect(page.getByLabel('关闭请求')).toHaveText(protectedDialog?'0':'1');
 });
 test('protected modal still closes through X, ordinary Escape, cancel and controlled state',async({page})=>{
  await open(page);
  for(const method of ['x','escape','cancel','controlled']){
   if(method==='x')await dialog(page).getByRole('button',{name:'关闭弹窗',exact:true}).click();
   else if(method==='escape')await page.keyboard.press('Escape');
   else if(method==='cancel')await dialog(page).getByRole('button',{name:'取消',exact:true}).click();
   else await page.evaluate(()=>(window as any).__setDismissDialog(false));
   await expect(dialog(page)).toHaveCount(0);await expect(page.getByRole('button',{name:'打开弹窗',exact:true})).toBeFocused();
   if(method!=='controlled'){await page.getByRole('button',{name:'打开弹窗',exact:true}).click();await expect(dialog(page).getByLabel('凭据')).toBeFocused();}
  }
  await expect(page.getByLabel('关闭请求')).toHaveText('2');
 });
 test('protected modal keeps child Popover, Select and menu as the first outside consumer',async({page})=>{
  await open(page);const panel=dialog(page);
  for(const kind of ['popover','select','menu']){
   if(kind==='select')await panel.getByRole('combobox').click();else await panel.getByRole('button',{name:kind==='popover'?'提示浮层':'提示菜单',exact:true}).click();
   await expect(page.locator(kind==='popover'?'[data-ui-popover-content][data-state="open"]':kind==='select'?'.ui-select-menu[data-state="open"]':'[data-ui-menu-content][data-state="open"]')).toBeVisible();
   if(kind==='popover'){const help=page.getByRole('dialog',{name:'认证帮助',exact:true}).getByLabel('帮助草稿');await help.click();await expect(help).toBeFocused();await help.fill('仍可编辑');}
   else if(kind==='select'){await page.getByRole('option',{name:'私钥',exact:true}).click();await expect(panel.getByRole('combobox')).toContainText('私钥');await panel.getByRole('combobox').click();}
   else {await page.getByRole('menuitem',{name:'保留凭据',exact:true}).click();await expect(page.getByRole('menu')).toHaveCount(0);await panel.getByRole('button',{name:'提示菜单',exact:true}).click();}
   await outside(page);await expect(page.locator('[data-ui-popover-content][data-state="open"],.ui-select-menu[data-state="open"],[data-ui-menu-content][data-state="open"]')).toHaveCount(0);await expect(panel).toBeVisible();
  }
  await expect(page.getByLabel('关闭请求')).toHaveText('0');await panel.getByLabel('凭据').focus();await page.keyboard.press('Escape');await expect(panel).toHaveCount(0);
 });
 test('protected modeless dialog keeps native background focus and actions usable',async({page})=>{
  await open(page,'protected&modeless');const panel=dialog(page);await panel.getByLabel('凭据').fill('工具草稿');
  const background=page.getByRole('button',{name:'背景操作',exact:true});await background.click();await expect(background).toBeFocused();await expect(page.getByLabel('背景次数')).toHaveText('1');await expect(panel).toBeVisible();
  await page.getByLabel('背景输入').fill('主区可编辑');await page.keyboard.press('Escape');await expect(panel).toBeVisible();await expect(panel.getByLabel('凭据')).toHaveValue('工具草稿');
  await expect(page.locator('.ui-dialog-overlay')).toHaveCount(0);await expect(page.locator('body')).not.toHaveCSS('pointer-events','none');
 });
 test('held old backdrop tails cannot dismiss two controlled prompt replacements',async({page})=>{
  await open(page);let generation=1;
  for(let cycle=0;cycle<2;cycle++){
   await settle(dialog(page,generation));await page.mouse.move(8,8);await page.mouse.down();
   try{
    await expect(dialog(page,generation)).toBeVisible();
    if(cycle===1){await page.evaluate(()=>(window as any).__setDismissDialog(false));await expect(page.locator('.ui-dialog-overlay')).toHaveAttribute('data-state','closed');}
    await page.evaluate(()=>(window as any).__replaceDismissDialog());generation++;
    await expect(dialog(page,generation).getByLabel('凭据')).toBeFocused();await dialog(page,generation).getByLabel('凭据').fill(`新凭据 ${generation}`);
   }finally{await page.mouse.up();}
   await expect(dialog(page,generation)).toBeVisible();await expect(dialog(page,generation).getByLabel('凭据')).toHaveValue(`新凭据 ${generation}`);await expect(page.getByLabel('关闭请求')).toHaveText('0');
  }
 });
 test('exiting default backdrop ignores a late press before a new opening',async({page})=>{
  await open(page,'');await settle(dialog(page));const old=await page.locator('.ui-dialog-overlay').elementHandle();
  await page.evaluate(()=>(window as any).__setDismissDialog(false));await expect(page.locator('.ui-dialog-overlay')).toHaveAttribute('data-state','closed');
  await old!.dispatchEvent('pointerdown',{pointerType:'mouse',isPrimary:true,button:0,bubbles:true});await expect(page.getByLabel('关闭请求')).toHaveText('0');
  await page.evaluate(()=>(window as any).__replaceDismissDialog());await expect(dialog(page,2)).toBeVisible();await page.mouse.up();await expect(dialog(page,2).getByLabel('凭据')).toBeFocused();
 });
 test('title dragging keeps focused draft and held drag tails away from the next opening',async({page})=>{
  await open(page);const panel=dialog(page),input=panel.getByLabel('凭据');await input.fill('拖动草稿');await settle(panel);
  const before=(await panel.boundingBox())!,head=(await panel.locator('header').boundingBox())!,x=head.x+80,y=head.y+18;
  await page.mouse.move(x,y);await page.mouse.down();
  try{
   await page.mouse.move(x+100,y+50,{steps:6});await expect(input).toBeFocused();await expect(input).toHaveValue('拖动草稿');
   await expect.poll(async()=>(await panel.boundingBox())!.x-before.x).toBeGreaterThan(60);
   await page.keyboard.press('Escape');await expect(panel).toHaveCount(0);await page.keyboard.press('Enter');await expect(panel).toBeVisible();await settle(panel);
   await page.mouse.move(x+220,y+120,{steps:6});await expect.poll(async()=>Math.abs((await panel.boundingBox())!.x-before.x)).toBeLessThanOrEqual(1);
  }finally{await page.mouse.up();}
  await expect(input).toBeFocused();await expect(input).toHaveValue('拖动草稿');
 });
 for(const modeless of [false,true])for(const mode of ['isComposing','229','composition'])test(`IME ${mode} Escape leaves the ${modeless?'modeless tool':'modal'} and its draft intact`,async({page})=>{
  await open(page,modeless?'protected&modeless':'protected');const panel=dialog(page),input=panel.getByLabel('凭据');await input.fill('组合中的凭据');
  if(mode==='composition')await input.dispatchEvent('compositionstart',{data:''});
  for(const key of ['Process','Dead'])await input.dispatchEvent('keydown',{key,code:'Escape',bubbles:true,cancelable:true});
  await input.dispatchEvent('keydown',{key:'Escape',code:'Escape',isComposing:mode==='isComposing',keyCode:mode==='229'?229:27,which:mode==='229'?229:27,bubbles:true,cancelable:true});
  await expect(panel).toBeVisible();await expect(input).toBeFocused();await expect(input).toHaveValue('组合中的凭据');await expect(page.getByLabel('关闭请求')).toHaveText('0');
  await input.dispatchEvent('compositionend',{data:'凭据'});await page.keyboard.press('Escape');await expect(panel).toHaveCount(0);await expect(page.getByLabel('关闭请求')).toHaveText('1');
 });
 for(const modeless of [false,true])test(`a lost compositionend cannot retain Escape after the ${modeless?'modeless tool':'modal'} editor blurs`,async({page})=>{
  await open(page,modeless?'protected&modeless':'protected');const panel=dialog(page),input=panel.getByLabel('凭据');
  await input.dispatchEvent('compositionstart',{data:''});await panel.getByRole('button',{name:'取消',exact:true}).focus();await input.focus();
  await page.keyboard.press('Escape');await expect(panel).toHaveCount(0);await expect(page.getByLabel('关闭请求')).toHaveText('1');
 });
 test('the package consumer fixture exercises the new public policy and existing close paths',async({page})=>{
  await page.goto(`${fixture}?consumer`);await checkDialogDismissConsumer(page);
 });
});
