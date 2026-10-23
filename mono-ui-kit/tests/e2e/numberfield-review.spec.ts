import {test,expect,type Page} from '@playwright/test';
import {fileURLToPath} from 'node:url';

const fixture=(query='')=>`/@fs/${fileURLToPath(new URL('../visual-fixtures/numberfield-review.html',import.meta.url)).replaceAll('\\','/')}?${query}`;
const number=(page:Page)=>page.getByRole('spinbutton',{name:'复核数值',exact:true});
const requestSubmit=(page:Page)=>page.locator('#numberfield-review-form').evaluate(form=>(form as HTMLFormElement).requestSubmit());

for(const scenario of [
 {draft:'2.7',direction:'减少',other:'增加',key:'ArrowDown',expected:'0.9'},
 {draft:'-2.7',direction:'增加',other:'减少',key:'ArrowUp',expected:'-0.9'},
]){
 test(`out-of-range ${scenario.draft} can step inward with its actual button and the matching arrow`,async({page})=>{
  await page.goto(fixture());const field=number(page);
  await field.fill(scenario.draft);
  await expect(page.getByRole('button',{name:`${scenario.direction}复核数值`,exact:true})).toBeEnabled();
  await expect(page.getByRole('button',{name:`${scenario.other}复核数值`,exact:true})).toBeDisabled();
  await page.getByRole('button',{name:`${scenario.direction}复核数值`,exact:true}).click();
  await expect(field).toHaveValue(scenario.expected);
  await expect(page.getByLabel('复核数值请求')).toHaveText(`[${scenario.expected}]`);
  await field.fill(scenario.draft);await field.press(scenario.key);
  await expect(field).toHaveValue(scenario.expected);
  await expect(page.getByLabel('复核数值请求')).toHaveText(`[${scenario.expected}]`);
  await expect(page.getByLabel('复核提交次数')).toHaveText('0');
 });
 test(`out-of-range ${scenario.draft} inward button and keyboard requests still honor controlled rejection`,async({page})=>{
  await page.goto(fixture('reject'));const field=number(page);
  await field.fill(scenario.draft);await page.getByRole('button',{name:`${scenario.direction}复核数值`,exact:true}).click();
  await expect(field).toHaveValue('0.2');
  await field.fill(scenario.draft);await field.press(scenario.key);await expect(field).toHaveValue('0.2');
  await expect(page.getByLabel('复核数值请求')).toHaveText(`[${scenario.expected},${scenario.expected}]`);
 });
}

for(const external of [false,true])for(const draft of ['','invalid'])test(`requestSubmit uses committed required value with ${draft||'empty'} draft${external?' and external form':''}`,async({page})=>{
 await page.goto(fixture(external?'external':''));const field=number(page);await field.fill(draft);
 await expect(field).toHaveAttribute('aria-required','true');
 expect(await field.evaluate(element=>({required:(element as HTMLInputElement).required,missing:(element as HTMLInputElement).validity.valueMissing,valid:(element as HTMLInputElement).validity.valid}))).toEqual({required:false,missing:false,valid:true});
 await requestSubmit(page);
 await expect(page.getByLabel('复核提交次数')).toHaveText('1');
 await expect(page.getByLabel('复核表单结果')).toHaveText('[["amount","0.2"]]');
 await expect(page.getByLabel('复核数值请求')).toHaveText('[]');
 await expect(field).toHaveValue(draft);await expect(field).toBeFocused();
 expect(await page.locator('input[name="amount"]').count()).toBe(1);
});

for(const external of [false,true])for(const draft of ['','0.8','invalid'])test(`requestSubmit rejects committed null with ${draft||'empty'} draft${external?' and external form':''}`,async({page})=>{
 await page.goto(fixture(`empty${external?'&external':''}`));const field=number(page);await field.fill(draft);
 await requestSubmit(page);
 await expect(page.getByLabel('复核提交次数')).toHaveText('0');
 await expect(page.getByLabel('复核数值请求')).toHaveText('[]');
 await expect(field).toHaveValue(draft);await expect(field).toBeFocused();
 expect(await field.evaluate(element=>({customError:(element as HTMLInputElement).validity.customError,missing:(element as HTMLInputElement).validity.valueMissing,message:(element as HTMLInputElement).validationMessage}))).toEqual({customError:true,missing:false,message:'请输入有效数值。'});
});

for(const scenario of [
 {query:'empty&readonly',expected:'[["amount",""]]'},
 {query:'readonly&external',expected:'[["amount","0.2"]]'},
 {query:'empty&disabled',expected:'[]'},
 {query:'disabled&external',expected:'[]'},
])test(`requestSubmit preserves required exemption and form participation: ${scenario.query}`,async({page})=>{
 await page.goto(fixture(scenario.query));await requestSubmit(page);
 await expect(page.getByLabel('复核提交次数')).toHaveText('1');
 await expect(page.getByLabel('复核表单结果')).toHaveText(scenario.expected);
 await expect(page.getByLabel('复核数值请求')).toHaveText('[]');
});

test('ordinary submit click keeps the blur boundary for empty, valid and invalid drafts',async({page})=>{
 await page.goto(fixture());const field=number(page),submit=page.getByRole('button',{name:'提交复核表单',exact:true});
 await field.fill('');await submit.click();
 await expect(page.getByLabel('复核已提交值')).toHaveText('null');
 await expect(page.getByLabel('复核提交次数')).toHaveText('0');await expect(field).toBeFocused();
 await field.fill('0.6');await submit.click();
 await expect(page.getByLabel('复核表单结果')).toHaveText('[["amount","0.6"]]');
 await expect(page.getByLabel('复核提交次数')).toHaveText('1');
 await field.fill('invalid');await submit.click();
 await expect(field).toHaveValue('0.6');
 await expect(page.getByLabel('复核提交次数')).toHaveText('2');
 await expect(page.getByLabel('复核表单结果')).toHaveText('[["amount","0.6"]]');
});

for(const draft of ['0.8',''])test(`Dialog Escape cancels ${draft||'empty'} NumberField draft first, then closes and can reopen`,async({page})=>{
 await page.goto(fixture('dialog'));
 const trigger=page.getByRole('button',{name:'打开数值弹窗',exact:true});await trigger.click();
 const dialog=page.getByRole('dialog',{name:'NumberField 编辑弹窗',exact:true}),field=number(page);
 await field.fill(draft);await page.keyboard.press('Escape');
 await expect(field).toHaveValue('0.2');await expect(field).toBeFocused();
 await expect(dialog).toHaveAttribute('data-state','open');
 await expect(page.getByLabel('弹窗关闭请求')).toHaveText('0');
 await expect(page.getByLabel('复核数值请求')).toHaveText('[]');
 await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);
 await expect(page.getByLabel('弹窗关闭请求')).toHaveText('1');await expect(trigger).toBeFocused();
 await trigger.click();await field.focus();await expect(field).toHaveValue('0.2');
 await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);
 await expect(page.getByLabel('弹窗关闭请求')).toHaveText('2');
});
