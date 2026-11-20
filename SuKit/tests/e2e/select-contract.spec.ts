import {test,expect,type Page} from '@playwright/test';
import {fixture} from './behavior-helpers';

const entries=(page:Page)=>page.locator('form').evaluate(form=>[...new FormData(form as HTMLFormElement)]);
const valid=(page:Page)=>page.locator('form').evaluate(form=>(form as HTMLFormElement).checkValidity());
async function choose(page:Page,name:string){await page.getByRole('combobox',{name:'表单选择'}).click();await page.getByRole('option',{name,exact:true}).click();}

test('Select retains its default auto-scroll buttons and supports usable wheel and keyboard scrolling without them',async({page})=>{
 await page.goto(fixture('case=form&long-list&value=alpha'));
 const trigger=page.getByRole('combobox',{name:'表单选择'});
 await trigger.click();await expect(page.locator('.ui-select-scroll[aria-label="向下滚动"]')).toBeVisible();
 await page.goto(fixture('case=form&long-list&value=alpha&hide-scroll-buttons'));
 await trigger.click();await expect(page.getByRole('listbox')).toBeVisible();
 const viewport=page.locator('.ui-select-viewport');await viewport.hover();await page.mouse.wheel(0,240);
 await expect.poll(()=>viewport.evaluate(node=>node.scrollTop)).toBeGreaterThan(0);
 await expect(page.locator('.ui-select-scroll')).toHaveCount(0);
 await page.keyboard.press('End');await expect(page.getByRole('option',{name:'主机 32',exact:true})).toBeFocused();
 await page.keyboard.press('Enter');await expect(trigger).toHaveText('主机 32');await expect(trigger).toBeFocused();
 expect(await entries(page)).toEqual([['choice','host-32']]);
});

for(const required of [false,true]){
 test(`Select placeholder has raw empty submission and native required=${required} validation`,async({page})=>{
  await page.goto(fixture(`case=form${required?'&required':''}`));const trigger=page.getByRole('combobox',{name:'表单选择'});
  await expect(trigger).toHaveText('请选择…');expect(await entries(page)).toEqual([['choice','']]);expect(await valid(page)).toBe(!required);
  await page.getByRole('button',{name:'提交表单'}).click();await expect(page.getByLabel('提交结果')).toHaveText(required?'':'[["choice",""]]');
  await choose(page,'Alpha');await expect(trigger).toHaveText('Alpha');expect(await valid(page)).toBe(true);expect(await entries(page)).toEqual([['choice','alpha']]);
  await page.getByRole('button',{name:'提交表单'}).click();await expect(page.getByLabel('提交结果')).toHaveText('[["choice","alpha"]]');
 });
 test(`a real empty option is an existing selection, including required=${required}`,async({page})=>{
  await page.goto(fixture(`case=form&empty${required?'&required':''}`));const trigger=page.getByRole('combobox',{name:'表单选择'});
  await expect(trigger).toHaveText('全部选项');expect(await valid(page)).toBe(true);expect(await entries(page)).toEqual([['choice','']]);
  await choose(page,'Beta');await choose(page,'全部选项');await expect(trigger).toHaveText('全部选项');await expect(page.getByLabel('受控值')).toHaveText('""');
  expect(await valid(page)).toBe(true);await page.getByRole('button',{name:'提交表单'}).click();await expect(page.getByLabel('提交结果')).toHaveText('[["choice",""]]');
 });
}
test('external form association submits once without encoded values; disabled fields and unnamed fields are excluded',async({page})=>{
 for(const query of ['external&value=beta','external&disabled&required','unnamed&value=alpha','unnamed&required']){
  await page.goto(fixture(`case=form&${query}`));
  expect(await entries(page)).toEqual(query==='external&value=beta'?[['choice','beta']]:[]);
  expect(await valid(page)).toBe(query!=='unnamed&required');
  if(query.includes('disabled'))await expect(page.getByRole('combobox',{name:'表单选择'})).toBeDisabled();
 }
});
test('disabled options cannot be chosen by pointer or keyboard',async({page})=>{
 await page.goto(fixture('case=form&value=beta'));const trigger=page.getByRole('combobox',{name:'表单选择'});
 await trigger.click();const locked=page.getByRole('option',{name:'Locked',exact:true});await expect(locked).toHaveAttribute('aria-disabled','true');
 await locked.click({force:true});await expect(page.getByLabel('受控值')).toHaveText('"beta"');await expect(page.getByRole('listbox')).toBeVisible();
 await page.keyboard.press('End');await expect(page.getByRole('option',{name:'Beta',exact:true})).toBeFocused();await page.keyboard.press('Enter');
 await expect(trigger).toHaveText('Beta');expect(await entries(page)).toEqual([['choice','beta']]);
});
test('form.reset requests the mount value and keeps displayed, controlled and submitted values aligned',async({page})=>{
 for(const query of ['','&value=beta','&external&value=beta','&empty']){
  await page.goto(fixture(`case=form${query}`));await choose(page,'Alpha');await page.locator('form').evaluate(form=>(form as HTMLFormElement).reset());
  const value=query.includes('value=beta')?'beta':'';
  await expect(page.getByLabel('受控值')).toHaveText(JSON.stringify(value));expect(await entries(page)).toEqual([['choice',value]]);
  await expect(page.getByRole('combobox',{name:'表单选择'})).toHaveText(value==='beta'?'Beta':query==='&empty'?'全部选项':'请选择…');
 }
});
test('a parent may reject a reset request and remains the source of truth',async({page})=>{
 await page.goto(fixture('case=form&value=beta&ignore'));await choose(page,'Alpha');
 await expect(page.getByLabel('受控值')).toHaveText('"alpha"');await page.getByRole('button',{name:'锁定受控值'}).click();await page.locator('form').evaluate(form=>(form as HTMLFormElement).reset());
 await expect(page.getByRole('combobox',{name:'表单选择'})).toHaveText('Alpha');expect(await entries(page)).toEqual([['choice','alpha']]);
});
test('Select autoFocus works on a page and yields to a Dialog panel when it opens and reopens',async({page})=>{
 await page.goto(fixture('case=form&auto'));await expect(page.getByRole('combobox',{name:'表单选择'})).toBeFocused();
 for(let cycle=0;cycle<2;cycle++){
  await page.getByRole('button',{name:'打开初始聚焦弹窗'}).click();await expect(page.getByRole('dialog')).toBeFocused();
  await page.keyboard.press('Escape');await expect(page.locator('.ui-dialog')).toHaveCount(0);await expect(page.getByRole('button',{name:'打开初始聚焦弹窗'})).toBeFocused();
 }
});

for(const query of ['','&external','&unnamed']){
 test(`required validation focuses the visible Select and keyboard opens its menu${query}`,async({page})=>{
  await page.goto(fixture(`case=form&required${query}`));const trigger=page.getByRole('combobox',{name:'表单选择'});
  const submit=page.getByRole('button',{name:'提交表单'});await submit.focus();
  expect(await valid(page)).toBe(false);await expect(submit).toBeFocused();
  await page.locator('form').evaluate(form=>(form as HTMLFormElement).requestSubmit());
  await expect(trigger).toBeFocused();await expect(page.getByLabel('受控值')).toHaveText('""');
  await page.keyboard.press('ArrowDown');await expect(page.getByRole('listbox')).toBeVisible();
  await expect(page.getByLabel('受控值')).toHaveText('""');
  await page.keyboard.press('Enter');await expect(trigger).toHaveText('Alpha');await expect(trigger).toBeFocused();
 });
}

test('native validation keeps the first invalid field order around Select',async({page})=>{
 for(const query of ['invalid-before&invalid-after','invalid-after']){
  await page.goto(fixture(`case=form&required&${query}`));await page.getByRole('button',{name:'提交表单'}).click();
  if(query.includes('invalid-before'))await expect(page.getByRole('textbox',{name:'前置必填字段'})).toBeFocused();
  else await expect(page.getByRole('combobox',{name:'表单选择'})).toBeFocused();
 }
});

for(const external of [false,true]){
 for(const cancel of ['react','native']){
  test(`canceled ${cancel} reset preserves Select value, requests and FormData; external=${external}`,async({page})=>{
   await page.goto(fixture(`case=form&required${external?'&external':''}${cancel==='react'?'&cancel-reset':''}`));await choose(page,'Alpha');
   if(cancel==='native')await page.locator('form').evaluate(form=>form.addEventListener('reset',event=>event.preventDefault()));
   await page.getByRole('button',{name:'重置表单'}).click();
   await page.evaluate(()=>new Promise(resolve=>setTimeout(resolve,0)));
   await expect(page.getByRole('combobox',{name:'表单选择'})).toHaveText('Alpha');
   await expect(page.getByLabel('受控值')).toHaveText('"alpha"');await expect(page.getByLabel('选择请求')).toHaveText('["alpha"]');
   expect(await entries(page)).toEqual([['choice','alpha']]);expect(await valid(page)).toBe(true);
  });
 }
}

test('rejected reset preserves required validity as well as displayed and submitted value',async({page})=>{
 await page.goto(fixture('case=form&required&ignore'));await choose(page,'Alpha');await page.getByRole('button',{name:'锁定受控值'}).click();
 await page.getByRole('button',{name:'重置表单'}).click();await expect(page.getByLabel('选择请求')).toHaveText('["alpha",""]');
 await expect(page.getByRole('combobox',{name:'表单选择'})).toHaveText('Alpha');expect(await entries(page)).toEqual([['choice','alpha']]);expect(await valid(page)).toBe(true);
});

for(const change of ['unmount-reset','replace-reset']){
 test(`reset cannot send a stale request after ${change}`,async({page})=>{
  await page.goto(fixture(`case=form&${change}`));await choose(page,'Alpha');await page.getByRole('button',{name:'重置表单'}).click();
  await page.evaluate(()=>new Promise(resolve=>setTimeout(resolve,0)));
  await expect(page.getByLabel('选择请求')).toHaveText('["alpha"]');
  if(change==='unmount-reset')await expect(page.getByRole('combobox',{name:'表单选择'})).toHaveCount(0);
  else{await expect(page.getByRole('combobox',{name:'表单选择'})).toHaveText('Beta');expect(await entries(page)).toEqual([['choice','beta']]);}
 });
}
