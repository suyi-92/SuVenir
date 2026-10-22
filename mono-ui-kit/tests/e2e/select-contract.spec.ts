import {test,expect,type Page} from '@playwright/test';
import {fixture} from './behavior-helpers';

const entries=(page:Page)=>page.locator('form').evaluate(form=>[...new FormData(form as HTMLFormElement)]);
const valid=(page:Page)=>page.locator('form').evaluate(form=>(form as HTMLFormElement).checkValidity());
async function choose(page:Page,name:string){await page.getByRole('combobox',{name:'表单选择'}).click();await page.getByRole('option',{name,exact:true}).click();}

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
test('Select autoFocus works on a page and as the initial focus after a Dialog opens and reopens',async({page})=>{
 await page.goto(fixture('case=form&auto'));await expect(page.getByRole('combobox',{name:'表单选择'})).toBeFocused();
 for(let cycle=0;cycle<2;cycle++){
  await page.getByRole('button',{name:'打开初始聚焦弹窗'}).click();await expect(page.getByRole('combobox',{name:'初始选择'})).toBeFocused();
  await page.keyboard.press('Escape');await expect(page.locator('.ui-dialog')).toHaveCount(0);await expect(page.getByRole('button',{name:'打开初始聚焦弹窗'})).toBeFocused();
 }
});
