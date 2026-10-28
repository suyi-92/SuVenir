import {test,expect,type Page} from '@playwright/test';
import {clickCenter,fixture} from './behavior-helpers';

const entries=(page:Page)=>page.locator('form').evaluate(form=>[...new FormData(form as HTMLFormElement)]);
const valid=(page:Page)=>page.locator('form').evaluate(form=>(form as HTMLFormElement).checkValidity());
const checkbox=(page:Page)=>page.getByRole('checkbox',{name:'测试复选框',exact:true});

test('Checkbox label toggles exactly once; Space, mixed state and hidden accessible label work',async({page})=>{
 await page.goto(fixture('case=selection&mixed&error'));
 const control=checkbox(page);
 await expect(control).toHaveAttribute('aria-checked','mixed');await expect(control).toHaveAccessibleDescription('选择说明 选择错误');
 await page.locator('label[for="checkbox-contract"]').click();await expect(control).toBeChecked();await expect(page.getByLabel('选择变化次数')).toHaveText('1');
 await control.focus();await page.keyboard.press('Space');await expect(control).not.toBeChecked();await expect(page.getByLabel('选择变化次数')).toHaveText('2');
 await page.getByRole('button',{name:'锁定选择'}).click();await control.click();await expect(control).not.toBeChecked();expect(await entries(page)).toEqual([]);
 await page.goto(fixture('case=selection&hide'));await expect(checkbox(page)).toHaveAccessibleName('测试复选框');
});

for(const initial of ['', '&checked','&mixed']){
 test(`Checkbox disabled preserves its controlled state ${initial||'unchecked'}`,async({page})=>{
  await page.goto(fixture(`case=selection&disabled&required${initial}`));const control=checkbox(page);
  await expect(control).toBeDisabled();await clickCenter(page,page.locator('label[for="checkbox-contract"]'));await control.click({force:true});
  await expect(page.getByLabel('选择变化次数')).toHaveText('0');await expect(control).toHaveAttribute('aria-checked',initial==='&mixed'?'mixed':String(initial==='&checked'));
  expect(await entries(page)).toEqual([]);expect(await valid(page)).toBe(true);
 });
}

for(const external of [false,true]){
 test(`Checkbox form submission, required and mixed semantics; external=${external}`,async({page})=>{
  await page.goto(fixture(`case=selection&required&mixed${external?'&external':''}`));
  expect(await valid(page)).toBe(false);expect(await entries(page)).toEqual([]);
  await page.getByRole('button',{name:'提交选择'}).click();await expect(page.getByLabel('选择提交结果')).toBeEmpty();
  await checkbox(page).click();expect(await valid(page)).toBe(true);expect(await entries(page)).toEqual([['choice','yes']]);
  await page.getByRole('button',{name:'提交选择'}).click();await expect(page.getByLabel('选择提交结果')).toHaveText('[["choice","yes"]]');
  await checkbox(page).click();expect(await entries(page)).toEqual([]);
 });
 test(`RadioGroup form submits exactly one raw value; required and external=${external}`,async({page})=>{
  await page.goto(fixture(`case=selection&radio&required${external?'&external':''}`));
  expect(await valid(page)).toBe(false);expect(await entries(page)).toEqual([]);
  await page.getByRole('radio',{name:'选项乙',exact:true}).click();expect(await valid(page)).toBe(true);expect(await entries(page)).toEqual([['choice','beta']]);
  await page.getByRole('button',{name:'提交选择'}).click();await expect(page.getByLabel('选择提交结果')).toHaveText('[["choice","beta"]]');
 });
}

test('RadioGroup labels and descriptions are separately associated; arrow keys skip disabled items and Space selects',async({page})=>{
 await page.goto(fixture('case=selection&radio&value=alpha&error'));
 const group=page.getByRole('radiogroup',{name:'测试单选组',exact:true}),alpha=page.getByRole('radio',{name:'选项甲',exact:true}),beta=page.getByRole('radio',{name:'选项乙',exact:true});
 await expect(group).toHaveAccessibleDescription('选择说明 选择错误');await expect(group).toHaveAttribute('aria-invalid','true');
 await expect(alpha).toHaveAccessibleDescription('甲的说明');await expect(beta).toHaveAccessibleDescription('乙的说明');
 await expect(page.locator('label[for="radio-contract"]')).toHaveCount(0);
 await page.locator('label[for="radio-contract-option-2"]').click();await expect(beta).toBeChecked();await expect(alpha).not.toBeChecked();await expect(page.getByLabel('选择变化次数')).toHaveText('1');
 // A fast keyup must still select after Radix's asynchronous roving focus.
 await beta.focus();await page.keyboard.press('ArrowUp');await expect(alpha).toBeFocused();await expect(alpha).toBeChecked();await expect(page.getByLabel('选择变化次数')).toHaveText('2');
 await page.keyboard.press('ArrowDown');await expect(beta).toBeFocused();await expect(beta).toBeChecked();await expect(page.getByLabel('选择变化次数')).toHaveText('3');
 // Held keys and wraparound use the same path and produce one change each.
 await page.keyboard.down('ArrowDown');await expect(alpha).toBeFocused();await expect(alpha).toBeChecked();await page.keyboard.up('ArrowDown');await expect(page.getByLabel('选择变化次数')).toHaveText('4');
 await page.keyboard.press('ArrowUp');await expect(beta).toBeChecked();
 await clickCenter(page,page.locator('label[for="radio-contract-option-1"]'));await page.getByRole('radio',{name:'禁用选项'}).click({force:true});await expect(beta).toBeChecked();
 await alpha.focus();await page.keyboard.press('Space');await expect(alpha).toBeChecked();
 await page.getByRole('button',{name:'锁定选择'}).click();await beta.click();await expect(alpha).toBeChecked();expect(await entries(page)).toEqual([['choice','alpha']]);
});

test('RadioGroup disabled group and individually disabled selection never submit',async({page})=>{
 for(const query of ['&disabled&value=alpha','&value=locked']){
  await page.goto(fixture(`case=selection&radio&required${query}`));
  if(query.includes('disabled')){
   for(const radio of await page.getByRole('radio').all())await expect(radio).toBeDisabled();
   await clickCenter(page,page.locator('label[for="radio-contract-option-2"]'));await expect(page.getByLabel('选择变化次数')).toHaveText('0');expect(await valid(page)).toBe(true);
  }else expect(await valid(page)).toBe(false);
  expect(await entries(page)).toEqual([]);
 }
});

test('Checkbox defaults to native on; RadioGroup submits a real empty value and rejects a missing required option',async({page})=>{
 await page.goto(fixture('case=selection&checked&default-value'));expect(await entries(page)).toEqual([['choice','on']]);
 await page.goto(fixture('case=selection&radio&empty-radio&required'));expect(await valid(page)).toBe(true);expect(await entries(page)).toEqual([['choice','']]);await expect(page.getByRole('radio',{name:'空值选项'})).toBeChecked();
 await page.goto(fixture('case=selection&radio&value=missing&required'));expect(await valid(page)).toBe(false);expect(await entries(page)).toEqual([]);
});

for(const radio of [false,true]){
 test(`unnamed selection validates without submitting; radio=${radio}`,async({page})=>{
  await page.goto(fixture(`case=selection&unnamed&external&required${radio?'&radio':''}`));expect(await valid(page)).toBe(false);
  await (radio?page.getByRole('radio',{name:'选项乙'}):checkbox(page)).click();expect(await valid(page)).toBe(true);expect(await entries(page)).toEqual([]);
 });
}

test('DataTable checks only eligible supplied rows, preserves outside keys, and keeps details independent',async({page})=>{
 await page.goto(fixture('case=table-checking'));const all=page.getByRole('checkbox',{name:'全选当前可选行'});
 await page.getByRole('checkbox',{name:'勾选甲',exact:true}).click();await expect(all).toHaveAttribute('aria-checked','mixed');await expect(page.getByLabel('详情 key')).toHaveText('b');
 await expect(page.locator('tbody tr').nth(1)).toHaveAttribute('aria-current','true');
 await all.click();await expect(all).toBeChecked();await expect(page.getByLabel('勾选集合')).toHaveText('["hidden","a","b"]');await expect(page.getByRole('checkbox',{name:'勾选禁用行'})).toBeDisabled();
 await page.getByRole('button',{name:'甲',exact:true}).click();await expect(page.getByLabel('详情 key')).toHaveText('a');await expect(all).toBeChecked();
 await all.click();await expect(page.getByLabel('勾选集合')).toHaveText('["hidden"]');
 await page.getByRole('button',{name:'锁定勾选集合'}).click();await all.click();await expect(all).not.toBeChecked();
});
