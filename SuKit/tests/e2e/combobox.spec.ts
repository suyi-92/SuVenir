import path from 'node:path';
import {expect,test,type Locator,type Page} from '@playwright/test';

const fixture=(query='')=>`/@fs/${path.resolve('tests/visual-fixtures/combobox.html').replaceAll('\\','/')}?${query}`;
const field=(page:Page)=>page.getByRole('combobox',{name:'契约项目',exact:true});
const list=(page:Page)=>page.getByRole('listbox',{name:'契约项目候选',exact:true});
const output=(page:Page,label:string)=>page.locator(`output[aria-label="${label}"]`);
const requests=(page:Page)=>output(page,'项目变化请求');
const requestSubmit=(page:Page)=>page.locator('#combobox-form').evaluate(form=>(form as HTMLFormElement).requestSubmit());
const frames=(page:Page)=>page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
// Consumer updates during editing are not outside pointer interactions. Keep
// those separate from the real-hit candidate and outside-click regressions.
const consumerUpdate=(page:Page,label:string)=>page.getByRole('button',{name:label,exact:true}).evaluate(el=>(el as HTMLButtonElement).click());
async function clickActualTarget(page:Page,target:Locator){
 await target.scrollIntoViewIfNeeded();const box=await target.boundingBox();expect(box).not.toBeNull();
 const point={x:box!.x+box!.width/2,y:box!.y+box!.height/2};
 expect(await target.evaluate((element,point)=>{const hit=document.elementFromPoint(point.x,point.y);return hit===element||(hit!==null&&element.contains(hit));},point)).toBe(true);
 await page.mouse.click(point.x,point.y);
}

test('editable Combobox accepts raw text, can submit the associated form and still selects existing options',async({page})=>{
 await page.goto(fixture('custom&required&external'));
 const input=field(page);
 await expect(input).toHaveValue('alpha');
 await input.fill('  新增分组  ');
 await expect(requests(page)).toHaveText('["  新增分组  "]');
 await input.press('Escape');await expect(list(page)).toHaveCount(0);await expect(input).toHaveValue('  新增分组  ');
 await input.fill('边界');await expect(list(page).getByRole('option')).toHaveCount(1);
 await expect(input).not.toHaveAttribute('aria-activedescendant',/.+/);
 await input.press('Enter');await expect(output(page,'项目表单结果')).toHaveText('[["project","边界"]]');
 await input.click();await input.press('ArrowDown');await input.press('ArrowDown');await input.press('Enter');
 await expect(input).toHaveValue('beta');await expect(output(page,'项目提交次数')).toHaveText('1');
 await input.click();await clickActualTarget(page,list(page).getByRole('option',{name:'Atlas 中文项目',exact:true}));
 await expect(input).toHaveValue('alpha');await expect(input).toBeFocused();
 await input.fill('');await expect(requests(page)).toHaveText('["  新增分组  ","边界","beta","alpha",null]');
 await requestSubmit(page);await expect(output(page,'项目提交次数')).toHaveText('1');await expect(input).toBeFocused();
});

test('editable Combobox preserves composition, native maxlength and controlled rejection',async({page})=>{
 await page.goto(fixture('custom&length'));
 const input=field(page);await input.click();
 await input.dispatchEvent('compositionstart',{data:''});await input.fill('中文组合');
 await expect(input).toHaveValue('中文组合');await expect(requests(page)).toHaveText('[]');
 await input.press('Enter');await expect(output(page,'项目提交次数')).toHaveText('0');
 await input.dispatchEvent('compositionend',{data:'中文组合'});await expect(requests(page)).toHaveText('["中文组合"]');
 await input.press('Control+A');await input.pressSequentially('abcdefghijk');await expect(input).toHaveValue('abcdefgh');
 await consumerUpdate(page,'切换拒绝');await input.fill('请求被拒绝');await expect(input).toHaveValue('abcdefgh');
 await requestSubmit(page);await expect(output(page,'项目表单结果')).toHaveText('[["project","abcdefgh"]]');
});
async function open(page:Page,query=''){
 await page.goto(fixture(query));if(new URLSearchParams(query).has('dialog'))await page.getByRole('button',{name:'打开项目弹窗',exact:true}).click();
 await field(page).click();await expect(list(page)).toBeVisible();await expect(field(page)).toBeFocused();
}
async function activeExists(page:Page){
 const id=await field(page).getAttribute('aria-activedescendant');
 if(id)expect(await list(page).locator('[role="option"]').evaluateAll((nodes,id)=>nodes.some(node=>node.id===id),id)).toBe(true);
}

test('opening keeps the selected label, complete local order, selection semantics and public Field associations',async({page})=>{
 await open(page,'error');const input=field(page),options=list(page).getByRole('option');
 await expect(input).toHaveValue('Atlas 中文项目');await expect(input).toHaveAttribute('aria-expanded','true');await expect(input).toHaveAttribute('aria-autocomplete','list');
 await expect(input).toHaveAttribute('aria-invalid','true');await expect(input).toHaveAccessibleDescription(/项目身份与搜索文本分别管理.*输入中文或英文片段搜索.*项目需要调用方确认/);
 await expect(options).toHaveCount(18);await expect(options.first()).toHaveAccessibleName('Atlas 中文项目');await expect(options.nth(1)).toHaveText('边界验证项目');
 await expect(options.first()).toHaveAttribute('aria-selected','true');await expect(options.nth(2)).toHaveAttribute('aria-disabled','true');
 expect(await input.getAttribute('aria-controls')).toBe(await list(page).getAttribute('id'));await activeExists(page);await expect(requests(page)).toHaveText('[]');
});

test('Chinese substrings and case-insensitive Latin filtering preserve raw query and original order without committing',async({page})=>{
 await open(page);const input=field(page);await input.fill('aTlAs');await expect(input).toHaveValue('aTlAs');await expect(list(page).getByRole('option')).toHaveCount(1);
 await expect(list(page).getByRole('option')).toHaveAccessibleName('Atlas 中文项目');await expect(output(page,'项目受控值')).toHaveText('alpha');await expect(requests(page)).toHaveText('[]');
 await input.fill('本地项目');await expect(list(page).getByRole('option')).toHaveCount(12);await expect(list(page).getByRole('option').first()).toContainText('01');
 await input.fill('');await expect(list(page).getByRole('option')).toHaveCount(18);await expect(output(page,'项目受控值')).toHaveText('alpha');await expect(requests(page)).toHaveText('[]');
});

test('arrows only navigate, skip disabled candidates and keep DOM focus; Enter requests exactly one existing value',async({page})=>{
 await open(page);const input=field(page),options=list(page).getByRole('option');await input.press('ArrowDown');
 expect(await input.getAttribute('aria-activedescendant')).toBe(await options.nth(1).getAttribute('id'));await expect(requests(page)).toHaveText('[]');await expect(input).toBeFocused();
 await input.press('ArrowDown');expect(await input.getAttribute('aria-activedescendant')).toBe(await options.nth(3).getAttribute('id'));
 await input.press('ArrowUp');await input.press('Enter');await expect(list(page)).toHaveCount(0);await expect(input).toHaveValue('边界验证项目');await expect(output(page,'项目受控值')).toHaveText('beta');await expect(requests(page)).toHaveText('["beta"]');
 await expect(output(page,'项目提交次数')).toHaveText('0');await expect(input).not.toHaveAttribute('aria-activedescendant',/.+/);
 await input.click();await input.press('Enter');await expect(requests(page)).toHaveText('["beta"]');
});

test('real option pointer selection survives blur and duplicate labels retain distinct identities',async({page})=>{
 await open(page);await field(page).fill('重复名称');const options=list(page).getByRole('option');await expect(options).toHaveCount(2);
 await clickActualTarget(page,options.nth(1));await expect(field(page)).toHaveValue('重复名称');await expect(field(page)).toBeFocused();await expect(requests(page)).toHaveText('["same-b"]');
 await field(page).click();await field(page).fill('重复');await expect(list(page).getByRole('option')).toHaveCount(2);await clickActualTarget(page,list(page).getByRole('option').first());await expect(requests(page)).toHaveText('["same-b","same-a"]');
});

test('disabled pointer targets and a single match never commit without explicit confirmation; empty Enter cannot submit text',async({page})=>{
 await open(page);await clickActualTarget(page,list(page).getByRole('option',{name:'已停用项目',exact:true}));await expect(requests(page)).toHaveText('[]');
 await field(page).fill('边界验证');await expect(list(page).getByRole('option')).toHaveCount(1);await expect(requests(page)).toHaveText('[]');
 await field(page).fill('绝不匹配的查询');await expect(list(page).getByRole('option')).toHaveCount(0);await expect(list(page)).toContainText(/无|没有|未找到/);await activeExists(page);
 await field(page).press('Enter');await expect(requests(page)).toHaveText('[]');await expect(output(page,'项目受控值')).toHaveText('alpha');await expect(output(page,'项目提交次数')).toHaveText('0');
});

for(const exit of ['Escape','Tab','Shift+Tab','blur'])test(`${exit} cancels the query without changing the committed selection`,async({page})=>{
 await open(page);await field(page).fill('边界验证项目');
 if(exit==='blur')await page.getByRole('textbox',{name:'外部字段',exact:true}).focus();else await field(page).press(exit);
 await expect(list(page)).toHaveCount(0);await expect(field(page)).toHaveValue('Atlas 中文项目');await expect(requests(page)).toHaveText('[]');await expect(output(page,'项目受控值')).toHaveText('alpha');
 if(exit==='Escape')await expect(field(page)).toBeFocused();
 if(exit==='Shift+Tab')await expect(page.getByRole('textbox',{name:'前一个字段',exact:true})).toBeFocused();
 if(exit==='Tab')expect(await page.evaluate(()=>document.activeElement?.getAttribute('role'))).not.toBe('option');
});

test('text editing preserves Home, End, horizontal arrows, selection and clipboard shortcuts',async({page})=>{
 await open(page);const input=field(page);await input.fill('Atlas');await input.press('Home');expect(await input.evaluate(el=>(el as HTMLInputElement).selectionStart)).toBe(0);
 await input.press('ArrowRight');expect(await input.evaluate(el=>(el as HTMLInputElement).selectionStart)).toBe(1);await input.press('End');expect(await input.evaluate(el=>(el as HTMLInputElement).selectionStart)).toBe(5);
 await page.context().grantPermissions(['clipboard-read','clipboard-write']);await page.evaluate(()=>navigator.clipboard.writeText('边界'));await input.press('Control+A');await input.press('Control+V');await expect(input).toHaveValue('边界');await expect(requests(page)).toHaveText('[]');
});

test('only the clear action requests null, remains in the Tab order, and returns focus without submitting',async({page})=>{
 await open(page);await field(page).fill('');await expect(output(page,'项目受控值')).toHaveText('alpha');await field(page).press('Tab');
 const clear=page.getByRole('button',{name:'清除契约项目选择',exact:true});await expect(clear).toBeFocused();await clear.press('Enter');await expect(requests(page)).toHaveText('[null]');await expect(field(page)).toHaveValue('');await expect(field(page)).toBeFocused();await expect(output(page,'项目提交次数')).toHaveText('0');
 await requestSubmit(page);await expect(output(page,'项目表单结果')).toHaveText('[["project",""]]');
});

test('clear action and the following field retain the ordinary forward and reverse Tab order',async({page})=>{
 await open(page);await field(page).fill('未提交查询');const clear=page.getByRole('button',{name:'清除契约项目选择',exact:true}),after=page.getByRole('textbox',{name:'后一个字段',exact:true});
 await field(page).press('Tab');await expect(clear).toBeFocused();await expect(list(page)).toHaveCount(0);await expect(field(page)).toHaveValue('Atlas 中文项目');
 await clear.press('Tab');await expect(after).toBeFocused();await after.press('Shift+Tab');await expect(clear).toBeFocused();await clear.press('Shift+Tab');await expect(field(page)).toBeFocused();await expect(requests(page)).toHaveText('[]');
});

test('controlled selection and clear rejection restore display and FormData from props',async({page})=>{
 await open(page,'reject');await field(page).fill('边界');await field(page).press('Enter');await expect(requests(page)).toHaveText('["beta"]');await expect(field(page)).toHaveValue('Atlas 中文项目');
 await page.getByRole('button',{name:'清除契约项目选择',exact:true}).click();await expect(requests(page)).toHaveText('["beta",null]');await expect(field(page)).toHaveValue('Atlas 中文项目');
 await requestSubmit(page);await expect(output(page,'项目表单结果')).toHaveText('[["project","alpha"]]');
});

test('equivalent options rebuilding preserves query and stable active identity; reordering follows value identity',async({page})=>{
 await open(page);await field(page).fill('边界');const active=await field(page).getAttribute('aria-activedescendant');expect(active).toBeTruthy();
 await consumerUpdate(page,'重建相同候选');await expect(field(page)).toHaveValue('边界');await expect(field(page)).toHaveAttribute('aria-activedescendant',active!);await expect(list(page).getByRole('option')).toHaveCount(1);
 await consumerUpdate(page,'重排候选');await expect(field(page)).toHaveValue('边界');await expect(field(page)).toHaveAttribute('aria-activedescendant',active!);await activeExists(page);await expect(requests(page)).toHaveText('[]');
 await field(page).press('Enter');await expect(output(page,'项目受控值')).toHaveText('beta');
});

test('removing the active candidate clears stale ARIA and cannot submit an obsolete highlight',async({page})=>{
 await open(page);await field(page).fill('边界');await consumerUpdate(page,'移除 Beta 候选');await expect(list(page).getByRole('option')).toHaveCount(0);await expect(field(page)).not.toHaveAttribute('aria-activedescendant',/.+/);
 await field(page).press('Enter');await expect(requests(page)).toHaveText('[]');await expect(output(page,'项目受控值')).toHaveText('alpha');
});

test('label updates reflect the committed identity; selected-disabled remains represented and submitted but cannot be newly selected',async({page})=>{
 await page.goto(fixture());await page.getByRole('button',{name:'更新当前标签',exact:true}).click();await expect(field(page)).toHaveValue('外部更新后的项目名称');await expect(requests(page)).toHaveText('[]');
 await page.getByRole('button',{name:'禁用当前候选',exact:true}).click();await expect(field(page)).toHaveValue('外部更新后的项目名称');await requestSubmit(page);await expect(output(page,'项目表单结果')).toHaveText('[["project","alpha"]]');
 await page.goto(fixture('disabledSelected&required'));await requestSubmit(page);await expect(output(page,'项目表单结果')).toHaveText('[["project","locked"]]');await expect(output(page,'项目提交次数')).toHaveText('1');
 await field(page).click();await expect(list(page).getByRole('option',{name:'已停用项目',exact:true})).toHaveAttribute('aria-selected','true');await clickActualTarget(page,list(page).getByRole('option',{name:'已停用项目',exact:true}));await expect(requests(page)).toHaveText('[]');
});

for(const required of [false,true])test(`missing and dynamically removed selections project empty FormData with required=${required}`,async({page})=>{
 await page.goto(fixture(`missing${required?'&required':''}`));await expect(field(page)).toHaveValue('当前选项不可用');await expect(requests(page)).toHaveText('[]');await requestSubmit(page);
 await expect(output(page,'项目提交次数')).toHaveText(required?'0':'1');if(!required)await expect(output(page,'项目表单结果')).toHaveText('[["project",""]]');else await expect(field(page)).toBeFocused();
 await page.goto(fixture(required?'required':''));await page.getByRole('button',{name:'移除当前候选',exact:true}).click();await expect(field(page)).toHaveValue('当前选项不可用');await expect(output(page,'项目受控值')).toHaveText('alpha');await expect(requests(page)).toHaveText('[]');
 await page.getByRole('button',{name:'提交项目表单',exact:true}).click();await expect(output(page,'项目提交次数')).toHaveText(required?'0':'1');if(!required)await expect(output(page,'项目表单结果')).toHaveText('[["project",""]]');
});

test('invalid empty, missing and duplicate values are diagnosed and all ambiguous candidates are excluded',async({page})=>{
 await page.goto(fixture());await page.getByRole('button',{name:'注入非法候选',exact:true}).click();await field(page).click();await expect(list(page).getByRole('option')).toHaveCount(1);await expect(list(page).getByRole('option')).toHaveText('合法保留项');
 await expect(field(page)).toHaveAttribute('aria-invalid','true');await expect(field(page)).toHaveAccessibleDescription(/选项|候选|value/);await expect(requests(page)).toHaveText('[]');
 await clickActualTarget(page,list(page).getByRole('option'));await expect(output(page,'项目受控值')).toHaveText('valid');await requestSubmit(page);await expect(output(page,'项目表单结果')).toHaveText('[["project","valid"]]');
});

for(const transition of ['外部设置 Beta','切换禁用','切换挂载'])test(`a ${transition} update discards query and ignores late composition events`,async({page})=>{
 await open(page);const input=field(page);await input.dispatchEvent('compositionstart',{data:''});await input.fill('旧查询');
 // Retain the detached node as well: late events must not reach a new session.
 const node=await input.elementHandle();await page.getByRole('button',{name:transition,exact:true}).click();await expect(list(page)).toHaveCount(0);
 await node!.dispatchEvent('compositionend',{data:'边界'});await node!.dispatchEvent('keydown',{key:'Enter',code:'Enter',isComposing:false,bubbles:true});await expect(requests(page)).toHaveText('[]');
 if(transition==='外部设置 Beta')await expect(input).toHaveValue('边界验证项目');
 else if(transition==='切换禁用'){await expect(input).toBeDisabled();await expect(input).toHaveValue('Atlas 中文项目');}
 else await expect(input).toHaveCount(0);
});

test('ordinary typing and paste start a usable editing session after an externally canceled composition',async({page})=>{
 await open(page);const input=field(page);await input.dispatchEvent('compositionstart',{data:''});await input.fill('旧组合文本');await consumerUpdate(page,'外部设置 Beta');
 await input.dispatchEvent('compositionend',{data:'迟到组合文本'});await expect(input).toHaveValue('边界验证项目');await expect(list(page)).toHaveCount(0);await input.press('Control+A');await input.pressSequentially('Atlas');
 await expect(input).toHaveValue('Atlas');await expect(list(page).getByRole('option')).toHaveCount(1);await expect(requests(page)).toHaveText('[]');
 await input.dispatchEvent('compositionstart',{data:''});await input.fill('第二次组合');await consumerUpdate(page,'切换禁用');await input.dispatchEvent('compositionend',{data:'迟到文本'});await consumerUpdate(page,'切换禁用');
 await input.focus();await page.context().grantPermissions(['clipboard-read','clipboard-write']);await page.evaluate(()=>navigator.clipboard.writeText('Atlas'));await input.press('Control+A');await input.press('Control+V');
 await expect(input).toHaveValue('Atlas');await expect(list(page).getByRole('option')).toHaveCount(1);await expect(requests(page)).toHaveText('[]');await input.press('Enter');await expect(output(page,'项目受控值')).toHaveText('alpha');
});

for(const external of [false,true])for(const draft of ['','非法查询'])test(`requestSubmit reads the sole committed required value with ${draft||'empty'} query and external=${external}`,async({page})=>{
 await open(page,`required${external?'&external':''}`);await field(page).fill(draft);await requestSubmit(page);await expect(output(page,'项目提交次数')).toHaveText('1');await expect(output(page,'项目表单结果')).toHaveText('[["project","alpha"]]');await expect(requests(page)).toHaveText('[]');await expect(field(page)).toHaveValue(draft);
 expect(await page.locator('input[name="project"]').count()).toBe(1);expect(await field(page).getAttribute('name')).toBeNull();await expect(field(page)).toHaveAttribute('aria-required','true');
 expect(await field(page).evaluate(el=>(el as HTMLInputElement).required)).toBe(false);
});

for(const query of ['required&empty','required&empty&external','required&empty&unnamed'])test(`required committed null blocks requestSubmit and ordinary submit despite a matching draft: ${query}`,async({page})=>{
 await open(page,query);await field(page).fill('边界验证项目');await requestSubmit(page);await expect(output(page,'项目提交次数')).toHaveText('0');await expect(field(page)).toBeFocused();await expect(requests(page)).toHaveText('[]');
 await page.getByRole('button',{name:'提交项目表单',exact:true}).click();await expect(output(page,'项目提交次数')).toHaveText('0');await expect(field(page)).toBeFocused();await expect(requests(page)).toHaveText('[]');
 await field(page).click();await field(page).fill('边界');await field(page).press('Enter');await page.getByRole('button',{name:'提交项目表单',exact:true}).click();await expect(output(page,'项目提交次数')).toHaveText('1');await expect(output(page,'项目表单结果')).toHaveText(query.includes('unnamed')?'[]':'[["project","beta"]]');
});

for(const scenario of [
 {query:'empty',expected:'[["project",""]]'}, {query:'unnamed',expected:'[]'}, {query:'disabled&required&empty',expected:'[]'}, {query:'external',expected:'[["project","alpha"]]'},
])test(`ordinary form participation stays singular: ${scenario.query}`,async({page})=>{
 await page.goto(fixture(scenario.query));await page.getByRole('button',{name:'提交项目表单',exact:true}).click();await expect(output(page,'项目表单结果')).toHaveText(scenario.expected);await expect(output(page,'项目提交次数')).toHaveText('1');
});

for(const reject of [false,true])test(`native form reset requests the mount value once, honors rejection=${reject}, and cancels the open draft`,async({page})=>{
 await page.goto(fixture(reject?'reject&external':''));await page.getByRole('button',{name:'外部设置 Beta',exact:true}).click();await field(page).click();await expect(list(page)).toBeVisible();await field(page).fill('旧查询');
 await page.getByRole('button',{name:'重置项目表单',exact:true}).click();await expect(list(page)).toHaveCount(0);await expect(requests(page)).toHaveText('["alpha"]');await expect(field(page)).toHaveValue(reject?'边界验证项目':'Atlas 中文项目');
 await requestSubmit(page);await expect(output(page,'项目表单结果')).toHaveText(reject?'[["project","beta"]]':'[["project","alpha"]]');
});

test('a later native reset listener can cancel a real reset click without a delayed request',async({page})=>{
 await page.goto(fixture());await page.getByRole('button',{name:'外部设置 Beta',exact:true}).click();await page.locator('#combobox-form').evaluate(form=>form.addEventListener('reset',event=>event.preventDefault(),{once:true}));
 await page.getByRole('button',{name:'重置项目表单',exact:true}).click();await frames(page);await expect(requests(page)).toHaveText('[]');await expect(field(page)).toHaveValue('边界验证项目');
});

for(const update of ['外部设置 Beta','切换禁用','切换挂载'])test(`a later ${update} native reset listener invalidates the deferred reset`,async({page})=>{
 await open(page);await field(page).fill('未提交查询');await page.locator('#combobox-form').evaluate((form,label)=>form.addEventListener('reset',()=>{
  [...document.querySelectorAll('button')].find(button=>button.textContent===label)?.click();
 },{once:true}),update);
 await page.getByRole('button',{name:'重置项目表单',exact:true}).click();await frames(page);await expect(requests(page)).toHaveText('[]');
 if(update==='外部设置 Beta')await expect(field(page)).toHaveValue('边界验证项目');else if(update==='切换禁用')await expect(field(page)).toBeDisabled();else await expect(field(page)).toHaveCount(0);
});

for(const context of ['page','dialog'])test(`composition simulation reserves Enter/arrows/Escape and the 229 compatibility path in ${context}`,async({page})=>{
 await open(page,context==='dialog'?'dialog':'');const input=field(page);await input.dispatchEvent('compositionstart',{data:''});await input.fill('边界');const active=await input.getAttribute('aria-activedescendant');
 for(const key of ['ArrowDown','ArrowUp','Enter','Escape'])await input.dispatchEvent('keydown',{key,code:key,isComposing:true,bubbles:true});
 await expect(list(page)).toBeVisible();expect(await input.getAttribute('aria-activedescendant')).toBe(active);await expect(requests(page)).toHaveText('[]');await expect(output(page,'项目提交次数')).toHaveText('0');
 if(context==='dialog'){await expect(page.getByRole('dialog',{name:'项目选择弹窗',exact:true})).toHaveAttribute('data-state','open');await expect(output(page,'项目弹窗关闭请求')).toHaveText('0');}
 await input.dispatchEvent('compositionend',{data:'边界'});await input.dispatchEvent('keydown',{key:'Enter',code:'Enter',keyCode:229,which:229,isComposing:false,bubbles:true});await expect(requests(page)).toHaveText('[]');
 await input.press('Enter');await expect(requests(page)).toHaveText('["beta"]');await expect(output(page,'项目提交次数')).toHaveText('0');
});

test('Dialog Escape first cancels list and query, the next closes the parent, and reopening restores focus and selection',async({page})=>{
 await open(page,'dialog');const dialog=page.getByRole('dialog',{name:'项目选择弹窗',exact:true}),trigger=page.getByRole('button',{name:'打开项目弹窗',exact:true});
 await field(page).fill('边界');await field(page).press('Escape');await expect(list(page)).toHaveCount(0);await expect(field(page)).toHaveValue('Atlas 中文项目');await expect(dialog).toHaveAttribute('data-state','open');await expect(output(page,'项目弹窗关闭请求')).toHaveText('0');
 await page.waitForTimeout(220);await expect(dialog).toBeVisible();await field(page).press('Escape');await expect(dialog).toHaveCount(0);await expect(trigger).toBeFocused();await expect(output(page,'项目弹窗关闭请求')).toHaveText('1');
 await trigger.click();await field(page).click();await field(page).fill('边界');await field(page).press('Enter');await field(page).press('Escape');await expect(dialog).toHaveCount(0);await trigger.click();await expect(field(page)).toHaveValue('边界验证项目');
});

test('Escape on a focused clear action closes the candidate list before its parent Dialog',async({page})=>{
 await open(page,'dialog');await field(page).fill('未提交查询');const clear=page.getByRole('button',{name:'清除契约项目选择',exact:true}),dialog=page.getByRole('dialog',{name:'项目选择弹窗',exact:true});
 // This is an available focus target within the same editable component.
 await clear.focus();await expect(clear).toBeFocused();await expect(list(page)).toBeVisible();await clear.press('Escape');
 await expect(list(page)).toHaveCount(0);await expect(field(page)).toHaveValue('Atlas 中文项目');await expect(dialog).toHaveAttribute('data-state','open');await expect(output(page,'项目弹窗关闭请求')).toHaveText('0');await expect(requests(page)).toHaveText('[]');
 await page.waitForTimeout(220);await expect(dialog).toBeVisible();await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);await expect(page.getByRole('button',{name:'打开项目弹窗',exact:true})).toBeFocused();
});

test('a real backdrop click closes the candidate list first and the second closes Dialog without reaching the page action',async({page})=>{
 await open(page,'dialog');await field(page).fill('未提交查询');const dialog=page.getByRole('dialog',{name:'项目选择弹窗',exact:true}),trigger=page.getByRole('button',{name:'打开项目弹窗',exact:true});
 const background=page.getByRole('button',{name:'页面背景动作',exact:true,includeHidden:true}),box=await background.boundingBox();expect(box).not.toBeNull();
 const point={x:box!.x+box!.width/2,y:box!.y+box!.height/2};
 const hitOverlay=()=>page.evaluate(point=>document.elementFromPoint(point.x,point.y)?.classList.contains('ui-dialog-overlay')??false,point);
 expect(await hitOverlay()).toBe(true);await page.mouse.click(point.x,point.y);await expect(list(page)).toHaveCount(0);await expect(dialog).toHaveAttribute('data-state','open');
 await expect(field(page)).toHaveValue('Atlas 中文项目');await expect(output(page,'项目弹窗关闭请求')).toHaveText('0');await expect(output(page,'页面背景动作次数')).toHaveText('0');await expect(requests(page)).toHaveText('[]');
 await page.waitForTimeout(220);await expect(dialog).toBeVisible();expect(await hitOverlay()).toBe(true);await page.mouse.click(point.x,point.y);await expect(dialog).toHaveCount(0);await expect(trigger).toBeFocused();
 await expect(output(page,'项目弹窗关闭请求')).toHaveText('1');await expect(output(page,'页面背景动作次数')).toHaveText('0');await expect(page.locator('body')).not.toHaveCSS('pointer-events','none');
});

for(const context of ['page','dialog'])test(`reopening the last selected candidate scrolls its active descendant into view in ${context}`,async({page})=>{
 await page.setViewportSize({width:960,height:680});await open(page,`narrow${context==='dialog'?'&dialog':''}`);await field(page).fill('非常长的中文');await expect(list(page).getByRole('option')).toHaveCount(1);
 await clickActualTarget(page,list(page).getByRole('option'));await expect(list(page)).toHaveCount(0);await expect(output(page,'项目受控值')).toHaveText('long');await field(page).click();await expect(list(page).getByRole('option')).toHaveCount(18);
 const activeId=await field(page).getAttribute('aria-activedescendant');expect(activeId).toBe(await list(page).getByRole('option').last().getAttribute('id'));
 // No scrollIntoView call here: opening itself must make the selected row
 // visible after the Portal's real viewport has mounted.
 await expect.poll(()=>list(page).evaluate((el,id)=>{const active=[...el.querySelectorAll('[role="option"]')].find(option=>option.id===id);if(!active)return false;const outer=el.getBoundingClientRect(),inner=active.getBoundingClientRect();return inner.top>=outer.top-1&&inner.bottom<=outer.bottom+1;},activeId)).toBe(true);
 expect(await list(page).evaluate(el=>el.scrollTop)).toBeGreaterThan(0);await expect(field(page)).toBeFocused();await expect(requests(page)).toHaveText('["long"]');
});

for(const context of ['page','dialog'])for(const target of ['input','button'])test(`one native outside ${target} click retains action and focus in ${context}`,async({page})=>{
 await open(page,context==='dialog'?'dialog':'');await field(page).fill('未提交查询');const outside=target==='input'?page.getByRole('textbox',{name:'外部字段',exact:true}):page.getByRole('button',{name:'外部原生动作',exact:true});
 await clickActualTarget(page,outside);await expect(list(page)).toHaveCount(0);await expect(outside).toBeFocused();await expect(field(page)).toHaveValue('Atlas 中文项目');await expect(requests(page)).toHaveText('[]');
 if(target==='button')await expect(output(page,'外部动作次数')).toHaveText('1');else{await outside.fill('一次原生点击');await expect(outside).toHaveValue('一次原生点击');}
 if(context==='dialog')await expect(page.getByRole('dialog',{name:'项目选择弹窗',exact:true})).toHaveAttribute('data-state','open');
});

for(const theme of ['light','dark'])for(const width of [960,1280])test(`long Chinese candidates stay within ${width}px ${theme}, scroll internally and remain pointer-selectable`,async({page})=>{
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await page.setViewportSize({width,height:680});await open(page,'narrow&small');
 await expect(page.locator('html')).toHaveAttribute('data-theme',theme);const bounds=(await list(page).boundingBox())!;expect(bounds.x).toBeGreaterThanOrEqual(0);expect(bounds.y).toBeGreaterThanOrEqual(0);expect(bounds.x+bounds.width).toBeLessThanOrEqual(width);expect(bounds.y+bounds.height).toBeLessThanOrEqual(680);
 expect(await list(page).evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);expect(await page.locator('html').evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
 await field(page).fill('本地项目');for(let index=0;index<11;index++)await field(page).press('ArrowDown');await activeExists(page);
 const activeId=await field(page).getAttribute('aria-activedescendant');expect(activeId).toBeTruthy();expect(await list(page).evaluate((el,id)=>{const active=[...el.querySelectorAll('[role="option"]')].find(option=>option.id===id);if(!active)return false;const outer=el.getBoundingClientRect(),inner=active.getBoundingClientRect();return inner.top>=outer.top-1&&inner.bottom<=outer.bottom+1;},activeId)).toBe(true);
 expect(await list(page).evaluate(el=>el.scrollTop)).toBeGreaterThan(0);await field(page).fill('非常长的中文');await clickActualTarget(page,list(page).getByRole('option'));await expect(output(page,'项目受控值')).toHaveText('long');await expect(list(page)).toHaveCount(0);await expect(field(page)).toBeFocused();
 await page.getByRole('button',{name:'外部原生动作',exact:true}).click();await expect(output(page,'外部动作次数')).toHaveText('1');expect(errors).toEqual([]);
});
