import path from 'node:path';
import {test,expect,type Page} from '@playwright/test';

const fixture=(query='')=>`/@fs/${path.resolve('tests/visual-fixtures/select-form-owner.html').replaceAll('\\','/')}?${query}`;
const settle=(page:Page)=>page.evaluate(()=>new Promise(resolve=>setTimeout(resolve,0)));
const entries=(page:Page)=>page.locator('#edge-form').evaluate(form=>[...new FormData(form as HTMLFormElement)]);
async function chooseBeta(page:Page){
 await page.getByRole('combobox',{name:'外部选择'}).click();
 await page.getByRole('option',{name:'Beta',exact:true}).click();
 await expect(page.getByLabel('选择请求')).toHaveText('["beta"]');
}

test('same-ID form replacement ignores detached resets and the new owner resets exactly once',async({page})=>{
 await page.goto(fixture());await chooseBeta(page);
 const trigger=await page.getByRole('combobox',{name:'外部选择'}).elementHandle();
 await page.getByRole('button',{name:'替换同 ID 表单'}).click();
 await expect(page.locator('#edge-form')).toHaveAttribute('data-generation','1');
 expect(await trigger!.evaluate(node=>node.isConnected)).toBe(true);
 await page.getByRole('button',{name:'重置已移除表单'}).click();await settle(page);
 await expect(page.getByLabel('选择请求')).toHaveText('["beta"]');
 await expect(page.getByRole('combobox',{name:'外部选择'})).toHaveText('Beta');
 await page.getByRole('button',{name:'重置当前表单'}).click();
 await expect(page.getByLabel('选择请求')).toHaveText('["beta","alpha"]');
 await expect(page.getByRole('combobox',{name:'外部选择'})).toHaveText('Alpha');
 expect(await entries(page)).toEqual([['choice','alpha']]);
});

test('replacing the owner during reset invalidates its pending request without changing the field value',async({page})=>{
 await page.goto(fixture('replace-on-reset'));await chooseBeta(page);
 await page.getByRole('button',{name:'重置当前表单'}).click();await settle(page);
 await expect(page.locator('#edge-form')).toHaveAttribute('data-generation','1');
 await expect(page.getByLabel('选择请求')).toHaveText('["beta"]');
 await expect(page.getByRole('combobox',{name:'外部选择'})).toHaveText('Beta');
 await page.getByRole('button',{name:'重置已移除表单'}).click();await settle(page);
 await expect(page.getByLabel('选择请求')).toHaveText('["beta"]');
 await page.getByRole('button',{name:'重置当前表单'}).click();
 await expect(page.getByLabel('选择请求')).toHaveText('["beta","alpha"]');
});

for(const phase of ['capture','bubble'])for(const cancel of [false,true])test(`a controlled update during reset ${phase} survives listener rebinding; cancel=${cancel}`,async({page})=>{
 await page.goto(fixture(`update-on-reset=${phase}${cancel?'&cancel-update':''}`));await chooseBeta(page);
 // A real reset-button click exercises React capture, native target listeners,
 // and the browser default reset in their actual propagation order.
 await page.getByRole('button',{name:'重置当前表单'}).click();await settle(page);
 await expect(page.getByLabel('选择请求')).toHaveText('["beta"]');
 await expect(page.getByLabel('当前值')).toHaveText('gamma');
 await expect(page.getByRole('combobox',{name:'外部选择'})).toHaveText('Gamma');
 expect(await entries(page)).toEqual([['choice','gamma']]);
 // Retaining the first event identity must not suppress a later valid reset.
 await page.getByRole('button',{name:'重置当前表单'}).click();
 await expect(page.getByLabel('选择请求')).toHaveText('["beta","alpha"]');
 await expect(page.getByRole('combobox',{name:'外部选择'})).toHaveText('Alpha');
 expect(await entries(page)).toEqual([['choice','alpha']]);
});

test('a form mounted after the external Select becomes its reset owner',async({page})=>{
 await page.goto(fixture('absent'));await chooseBeta(page);
 await page.getByRole('button',{name:'替换同 ID 表单'}).click();
 await page.getByRole('button',{name:'重置当前表单'}).click();
 await expect(page.getByLabel('选择请求')).toHaveText('["beta","alpha"]');
 expect(await entries(page)).toEqual([['choice','alpha']]);
});

for(const cancel of ['react','native'])test(`replacement form still honors ${cancel} reset cancellation`,async({page})=>{
 await page.goto(fixture(cancel==='react'?'cancel':''));await chooseBeta(page);
 await page.getByRole('button',{name:'替换同 ID 表单'}).click();
 if(cancel==='native')await page.locator('#edge-form').evaluate(form=>form.addEventListener('reset',event=>event.preventDefault()));
 await page.getByRole('button',{name:'重置当前表单'}).click();await settle(page);
 await expect(page.getByLabel('选择请求')).toHaveText('["beta"]');
 await expect(page.getByRole('combobox',{name:'外部选择'})).toHaveText('Beta');
 expect(await entries(page)).toEqual([['choice','beta']]);
});

test('a reset from the replacement form remains a rejectable controlled request',async({page})=>{
 await page.goto(fixture());await chooseBeta(page);
 await page.getByRole('button',{name:'替换同 ID 表单'}).click();
 await page.getByRole('button',{name:'拒绝后续请求'}).click();
 await page.getByRole('button',{name:'重置当前表单'}).click();
 await expect(page.getByLabel('选择请求')).toHaveText('["beta","alpha"]');
 await expect(page.getByRole('combobox',{name:'外部选择'})).toHaveText('Beta');
 expect(await entries(page)).toEqual([['choice','beta']]);
});

for(const cancel of [true,false])test(`a detached owner cannot bypass a nested live form reset; cancel=${cancel}`,async({page})=>{
 await page.goto(fixture());await chooseBeta(page);
 const previous=await page.locator('#edge-form').elementHandle();
 await page.getByRole('button',{name:'替换同 ID 表单'}).click();
 await previous!.evaluate((node,cancel)=>{
  const current=document.getElementById('edge-form') as HTMLFormElement;
  if(cancel)current.addEventListener('reset',event=>event.preventDefault());
  node.addEventListener('reset',()=>current.reset(),true);
  (node as HTMLFormElement).reset();
 },cancel);
 await settle(page);
 await expect(page.getByLabel('选择请求')).toHaveText(cancel?'["beta"]':'["beta","alpha"]');
 await expect(page.getByRole('combobox',{name:'外部选择'})).toHaveText(cancel?'Beta':'Alpha');
 expect(await entries(page)).toEqual([['choice',cancel?'beta':'alpha']]);
});

for(const emptyOption of [false,true])test(`empty-option changes keep the detached form reset guard aligned; initially present=${emptyOption}`,async({page})=>{
 await page.goto(fixture(emptyOption?'empty-option':''));
 await page.getByRole('button',{name:'清空受控值'}).click();
 await page.getByRole('button',{name:'替换同 ID 表单'}).click();
 await page.getByRole('button',{name:'切换空值选项'}).click();
 await expect(page.getByRole('combobox',{name:'外部选择'})).toHaveText(emptyOption?'请选择…':'空值选项');
 await page.getByRole('button',{name:'替换同 ID 表单'}).click();
 await page.getByRole('button',{name:'重置已移除表单'}).click();await settle(page);
 await expect(page.getByLabel('选择请求')).toHaveText('[]');
 await expect(page.getByLabel('当前值')).toHaveText('');
 expect(await entries(page)).toEqual([['choice','']]);
 await page.getByRole('button',{name:'重置当前表单'}).click();
 await expect(page.getByLabel('选择请求')).toHaveText('["alpha"]');
 await expect(page.getByRole('combobox',{name:'外部选择'})).toHaveText('Alpha');
});
