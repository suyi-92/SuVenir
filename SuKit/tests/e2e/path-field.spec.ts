import {expect,test,type Page} from '@playwright/test';
import {fileURLToPath} from 'node:url';

const fixture=(query='')=>`/@fs/${fileURLToPath(new URL('../visual-fixtures/path-field.html',import.meta.url)).replaceAll('\\','/')}?${query}`;
const field=(page:Page)=>page.getByRole('textbox',{name:'契约资源路径',exact:true});
const clear=(page:Page)=>page.getByRole('button',{name:'清除契约资源路径',exact:true});
const browse=(page:Page)=>page.getByRole('button',{name:'选择契约资源路径',exact:true});
const output=(page:Page,label:string)=>page.getByLabel(label,{exact:true});
const requestSubmit=(page:Page)=>page.locator('#path-field-form').evaluate(form=>(form as HTMLFormElement).requestSubmit());
const original=String.raw`  \\合成服务器\资源\中文 O'Neil "原图".png  `;

for(const path of [
 String.raw`  C:\中文 资源\O'Neil\"双引号".png  `,
 String.raw`\\server\share\连续中文目录\文件.txt`,
 String.raw`%USERPROFILE%\MixedCASE\..\输入.png`,
 `C:\\${'VeryLongContinuousEnglishResource'.repeat(18)}.txt`,
 '',
])test(`literal text is preserved in the real input and singular FormData: ${path.slice(0,40)||'empty'}`,async({page})=>{
 await page.goto(fixture());const input=field(page);
 await expect(input).toHaveAttribute('type','text');await input.fill(path);
 await page.getByRole('button',{name:'提交路径表单',exact:true}).click();
 await expect(input).toHaveValue(path);await expect(output(page,'路径表单结果')).toHaveText(JSON.stringify([['resourcePath',path]]));
 await expect(output(page,'路径提交次数')).toHaveText('1');
 expect(await page.locator('input[name="resourcePath"]').count()).toBe(1);
 expect(await page.locator('input[type="hidden"][name="resourcePath"]').count()).toBe(0);
});

test('manual mode without a browse callback preserves typing, clear, Tab order and busy FormData',async({page})=>{
 await page.goto(fixture('no-browse'));const input=field(page);
 await expect(browse(page)).toHaveCount(0);await expect(page.locator('.ui-path-field button')).toHaveCount(1);
 const path=String.raw`  C:\手动 路径\O'Neil\"原串".aedt  `;
 await input.fill(path);await requestSubmit(page);
 await expect(input).toHaveValue(path);await expect(output(page,'路径表单结果')).toHaveText(JSON.stringify([['resourcePath',path]]));
 await clear(page).click();await expect(input).toHaveValue('');await expect(input).toBeFocused();await expect(clear(page)).toHaveCount(0);
 await expect(output(page,'路径提交次数')).toHaveText('1');
 await input.press('Tab');await expect(page.getByRole('textbox',{name:'后一个字段',exact:true})).toBeFocused();
 const emptyPadding=await input.evaluate(element=>getComputedStyle(element).paddingRight);
 expect(emptyPadding).toBe(await page.getByRole('textbox',{name:'后一个字段',exact:true}).evaluate(element=>getComputedStyle(element).paddingRight));
 await input.fill(path);await input.press('Tab');await expect(clear(page)).toBeFocused();
 await page.keyboard.press('Tab');await expect(page.getByRole('textbox',{name:'后一个字段',exact:true})).toBeFocused();
 await page.getByRole('button',{name:'切换忙碌',exact:true}).click();await expect(input).toHaveAttribute('readonly','');await expect(clear(page)).toBeDisabled();
 await expect(browse(page)).toHaveCount(0);await requestSubmit(page);await expect(output(page,'路径表单结果')).toHaveText(JSON.stringify([['resourcePath',path]]));
 await page.getByRole('button',{name:'结束忙碌',exact:true}).click();await expect(input).not.toHaveAttribute('readonly');await expect(clear(page)).toBeEnabled();
 await expect(output(page,'路径选择请求次数')).toHaveText('0');
});

test('controlled rejection restores typing and clear to props, with clear focus and unchanged FormData',async({page})=>{
 await page.goto(fixture('reject'));const input=field(page);
 await input.fill('a completely rejected path');await expect(input).toHaveValue(original);
 await clear(page).click();await expect(input).toHaveValue(original);await expect(input).toBeFocused();
 await expect(output(page,'路径变化请求')).toHaveText(JSON.stringify(['a completely rejected path','']));
 await requestSubmit(page);await expect(output(page,'路径表单结果')).toHaveText(JSON.stringify([['resourcePath',original]]));
 await expect(output(page,'路径提交次数')).toHaveText('1');
});

test('native clipboard paste and copy retain the complete path without normalization',async({page,context})=>{
 await context.grantPermissions(['clipboard-read','clipboard-write']);await page.goto(fixture());
 const path=String.raw`  \\合成服务器\共享 资源\O'Neil\"未读取".png  `;
 await page.evaluate(path=>navigator.clipboard.writeText(path),path);
 await field(page).focus();await field(page).press('Control+A');await field(page).press('Control+V');await expect(field(page)).toHaveValue(path);
 await field(page).press('Control+A');await field(page).press('Control+C');expect(await page.evaluate(()=>navigator.clipboard.readText())).toBe(path);
 await requestSubmit(page);await expect(output(page,'路径表单结果')).toHaveText(JSON.stringify([['resourcePath',path]]));
});

test('normal pointer and keyboard clear request empty once and focus the input without submitting',async({page})=>{
 await page.goto(fixture());const input=field(page);
 await expect(clear(page)).toHaveAttribute('type','button');await expect(browse(page)).toHaveAttribute('type','button');
 await clear(page).click();await expect(input).toHaveValue('');await expect(input).toBeFocused();await expect(clear(page)).toHaveCount(0);
 await expect(output(page,'路径变化请求')).toHaveText('[""]');await expect(output(page,'路径提交次数')).toHaveText('0');
 await input.fill(original);await input.press('Tab');await expect(clear(page)).toBeFocused();await page.keyboard.press('Enter');
 await expect(input).toHaveValue('');await expect(input).toBeFocused();await expect(output(page,'路径提交次数')).toHaveText('0');
 await expect(clear(page)).toHaveCount(0);await expect(browse(page)).toHaveAttribute('type','button');
});

for(const action of ['clearFocusOutside','clearUnmount','clearDisable'])test(`clear respects caller ${action} focus and lifetime changes`,async({page})=>{
 await page.goto(fixture(action));await clear(page).click();
 if(action==='clearFocusOutside')await expect(page.getByRole('textbox',{name:'外部字段',exact:true})).toBeFocused();
 else if(action==='clearUnmount')await expect(field(page)).toHaveCount(0);
 else {await expect(field(page)).toBeDisabled();expect(await field(page).evaluate(input=>document.activeElement===input)).toBe(false);}
 await expect(output(page,'路径变化请求')).toHaveText('[""]');
});

for(const mode of ['disabled','readonly','busy'])test(`${mode} prevents all modification entries and preserves native form rules`,async({page})=>{
 await page.goto(fixture(mode));const input=field(page);
 await expect(clear(page)).toBeDisabled();await expect(browse(page)).toBeDisabled();
 expect(await input.evaluate(element=>({disabled:(element as HTMLInputElement).disabled,readOnly:(element as HTMLInputElement).readOnly}))).toEqual({disabled:mode==='disabled',readOnly:mode!=='disabled'});
 if(mode!=='disabled'){
  await input.focus();await input.press('Control+A');await input.press('Backspace');await expect(input).toHaveValue(original);
  await input.press('Home');expect(await input.evaluate(element=>(element as HTMLInputElement).selectionStart)).toBe(0);
  await input.press('End');expect(await input.evaluate(element=>(element as HTMLInputElement).selectionEnd)).toBe(original.length);
 }
 await requestSubmit(page);await expect(output(page,'路径表单结果')).toHaveText(JSON.stringify(mode==='disabled'?[]:[['resourcePath',original]]));
 await expect(output(page,'路径变化请求')).toHaveText('[]');await expect(output(page,'路径选择请求次数')).toHaveText('0');
 if(mode==='busy')await expect(page.locator('.ui-path-field [role="status"]')).toHaveText('正在选择契约资源路径…');
});

for(const query of ['required&empty','required&empty&external'])test(`required empty real input blocks requestSubmit and focuses the field: ${query}`,async({page})=>{
 await page.goto(fixture(query));await requestSubmit(page);
 await expect(output(page,'路径提交次数')).toHaveText('0');await expect(field(page)).toBeFocused();
 expect(await field(page).evaluate(input=>({missing:(input as HTMLInputElement).validity.valueMissing,required:(input as HTMLInputElement).required}))).toEqual({missing:true,required:true});
 await field(page).fill('   ');await requestSubmit(page);
 await expect(output(page,'路径表单结果')).toHaveText(JSON.stringify([['resourcePath','   ']]));
});

for(const mode of ['disabled','readonly','busy'])test(`required obeys native ${mode} exemption without inventing a hidden value`,async({page})=>{
 await page.goto(fixture(`required&empty&external&${mode}`));await requestSubmit(page);
 await expect(output(page,'路径提交次数')).toHaveText('1');
 await expect(output(page,'路径表单结果')).toHaveText(mode==='disabled'?'[]':'[["resourcePath",""]]');
 expect(await field(page).evaluate(element=>(element as HTMLInputElement).willValidate)).toBe(false);
});

test('busy begins without focusing the input and preserves a caller-selected completion target',async({page})=>{
 await page.goto(fixture('browseBusy'));await browse(page).click();
 await expect(field(page)).not.toBeFocused();await expect(browse(page)).toBeDisabled();await expect(clear(page)).toBeDisabled();
 await expect(output(page,'路径选择请求次数')).toHaveText('1');
 await requestSubmit(page);await expect(output(page,'路径表单结果')).toHaveText(JSON.stringify([['resourcePath',original]]));
 const finish=page.getByRole('button',{name:'结束忙碌',exact:true});await finish.click();await expect(finish).toBeFocused();await expect(browse(page)).toBeEnabled();
 await expect(field(page)).not.toBeFocused();await expect(output(page,'路径选择请求次数')).toHaveText('1');
 await page.goto(fixture('browseBusy&browseFocusOutside'));await browse(page).click();
 await expect(page.getByRole('textbox',{name:'外部字段',exact:true})).toBeFocused();await expect(browse(page)).toBeDisabled();
 await page.getByRole('button',{name:'取消路径选择',exact:true}).click();
 await expect(page.getByRole('textbox',{name:'外部字段',exact:true})).toBeFocused();
});

for(const outcome of [
 {label:'完成路径选择',result:'success',value:String.raw`D:\选择结果\新的路径.txt`},
 {label:'取消路径选择',result:'cancelled',value:original},
 {label:'路径选择失败',result:'error',value:original},
])test(`browse restores its own button after ${outcome.result}, without an input caret or extra request`,async({page})=>{
 await page.goto(fixture('browseBusy'));await browse(page).click();
 await expect(field(page)).not.toBeFocused();await expect(browse(page)).toBeDisabled();
 await page.getByRole('button',{name:outcome.label,exact:true}).click();
 await expect(output(page,'路径选择结果')).toHaveText(outcome.result);
 await expect(field(page)).toHaveValue(outcome.value);await expect(field(page)).not.toBeFocused();
 await expect(browse(page)).toBeEnabled();await expect(browse(page)).toBeFocused();
 await expect(output(page,'路径选择请求次数')).toHaveText('1');
 await page.keyboard.press('Tab');await expect(page.getByRole('textbox',{name:'后一个字段',exact:true})).toBeFocused();
});

for(const target of ['外部字段','契约资源路径'])test(`browse completion preserves deliberate focus on ${target}`,async({page})=>{
 await page.goto(fixture('browseBusy'));await browse(page).click();
 const chosen=page.getByRole('textbox',{name:target,exact:true});await chosen.focus();
 await page.getByRole('button',{name:'完成路径选择',exact:true}).click();
 await expect(chosen).toBeFocused();await expect(browse(page)).not.toBeFocused();
});

for(const mode of ['finishDisable','finishReadonly','finishUnmount'])test(`browse completion does not restore an unavailable ${mode} field`,async({page})=>{
 await page.goto(fixture(`browseBusy&${mode}`));await browse(page).click();
 await page.getByRole('button',{name:'取消路径选择',exact:true}).click();
 await expect(output(page,'路径选择结果')).toHaveText('cancelled');
 if(mode==='finishUnmount')await expect(field(page)).toHaveCount(0);
 else {await expect(browse(page)).toBeDisabled();await expect(browse(page)).not.toBeFocused();await expect(field(page)).not.toBeFocused();}
});

test('busy state started outside a browse request never creates a focus return target',async({page})=>{
 await page.goto(fixture());const trigger=page.getByRole('button',{name:'切换忙碌',exact:true});await trigger.click();
 await expect(field(page)).not.toBeFocused();await page.getByRole('button',{name:'取消路径选择',exact:true}).click();
 await expect(trigger).toBeFocused();await expect(browse(page)).not.toBeFocused();
});

test('input and its two named actions keep ordinary forward and reverse Tab order',async({page})=>{
 await page.goto(fixture());const input=field(page);
 await page.getByRole('textbox',{name:'前一个字段',exact:true}).focus();await page.keyboard.press('Tab');await expect(input).toBeFocused();
 await page.keyboard.press('Tab');await expect(clear(page)).toBeFocused();await page.keyboard.press('Tab');await expect(browse(page)).toBeFocused();
 await page.keyboard.press('Tab');await expect(page.getByRole('textbox',{name:'后一个字段',exact:true})).toBeFocused();
 await page.keyboard.press('Shift+Tab');await expect(browse(page)).toBeFocused();await page.keyboard.press('Shift+Tab');await expect(clear(page)).toBeFocused();
 await page.goto(fixture('empty'));await field(page).focus();await page.keyboard.press('Tab');await expect(browse(page)).toBeFocused();
 await expect(clear(page)).toHaveCount(0);
});

test('Field associations, unique names, text selection and unhandled Enter/Escape remain native',async({page})=>{
 await page.goto(fixture('error&second'));const input=field(page);
 await expect(input).toHaveAttribute('aria-invalid','true');
 const descriptions=(await input.getAttribute('aria-describedby'))!.split(' ');
 expect(descriptions).toEqual(['path-extra-help','contract-resource-path-description','contract-resource-path-error']);
 for(const id of descriptions)expect(await page.locator(`[id="${id}"]`).count()).toBe(1);
 await expect(page.getByRole('button',{name:'选择第二资源路径',exact:true})).toBeEnabled();
 await input.focus();await input.press('Home');expect(await input.evaluate(element=>(element as HTMLInputElement).selectionStart)).toBe(0);
 await input.press('End');expect(await input.evaluate(element=>(element as HTMLInputElement).selectionStart)).toBe(original.length);
 await input.press('Control+A');expect(await input.evaluate(element=>(element as HTMLInputElement).selectionEnd!-(element as HTMLInputElement).selectionStart!)).toBe(original.length);
 await input.press('Escape');await expect(input).toHaveValue(original);await expect(output(page,'路径变化请求')).toHaveText('[]');
 await input.press('Enter');await expect(output(page,'路径提交次数')).toHaveText('1');await expect(output(page,'路径选择请求次数')).toHaveText('0');
});

test('composition simulation does not map Enter, Escape or 229 to browse or clear',async({page})=>{
 await page.goto(fixture());const input=field(page);
 await input.focus();await input.dispatchEvent('compositionstart',{data:''});
 for(const event of [{key:'Enter',isComposing:true},{key:'Escape',isComposing:true},{key:'Enter',keyCode:229}])await input.dispatchEvent('keydown',event);
 await input.dispatchEvent('compositionend',{data:'中文'});
 await expect(input).toHaveValue(original);await expect(output(page,'路径变化请求')).toHaveText('[]');
 await expect(output(page,'路径选择请求次数')).toHaveText('0');await expect(output(page,'路径提交次数')).toHaveText('0');
});

for(const theme of ['light','dark'])test(`long text, buttons and focus remain local in a narrow ${theme} container with reduced motion`,async({page})=>{
 await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await page.emulateMedia({reducedMotion:'reduce'});
 await page.setViewportSize({width:960,height:880});await page.goto(fixture('narrow'));
 const input=field(page),long=String.raw`C:\很长的中文路径`+'\\'+'ContinuousEnglishResource'.repeat(30);
 await input.fill(long);await input.press('End');await expect(input).toHaveValue(long);
 const inputBox=await input.boundingBox(),clearBox=await clear(page).boundingBox(),browseBox=await browse(page).boundingBox();
 expect(inputBox&&clearBox&&browseBox).toBeTruthy();expect(browseBox!.x+browseBox!.width).toBeLessThanOrEqual(inputBox!.x+inputBox!.width+1);
 expect(clearBox!.x).toBeGreaterThan(inputBox!.x);expect(clearBox!.x+clearBox!.width).toBeLessThanOrEqual(browseBox!.x+1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 expect(await input.evaluate(element=>(element as HTMLInputElement).scrollWidth>element.clientWidth)).toBe(true);
 await browse(page).click();await expect(output(page,'路径选择请求次数')).toHaveText('1');
 const fullPadding=await input.evaluate(element=>parseFloat(getComputedStyle(element).paddingRight));
 await clear(page).click();await expect(input).toHaveValue('');await expect(input).toBeFocused();await expect(clear(page)).toHaveCount(0);
 expect(await input.evaluate(element=>parseFloat(getComputedStyle(element).paddingRight))).toBeLessThan(fullPadding);
});

for(const theme of ['light','dark'])test(`disabled clear remains a flat icon in the ${theme} theme`,async({page})=>{
 await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await page.goto(fixture('readonly'));
 await expect(clear(page)).toBeDisabled();
 const appearance=await clear(page).evaluate(element=>{const style=getComputedStyle(element);return {background:style.backgroundColor,border:style.borderTopColor,shadow:style.boxShadow};});
 expect(appearance).toEqual({background:'rgba(0, 0, 0, 0)',border:'rgba(0, 0, 0, 0)',shadow:'none'});
});

for(const theme of ['light','dark'])test(`busy feedback preserves field and enclosing Dialog geometry in ${theme}`,async({page})=>{
 await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await page.emulateMedia({reducedMotion:'reduce'});
 await page.goto(fixture('dialog&browseBusy'));await page.getByRole('button',{name:'打开路径弹窗',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'路径选择设置',exact:true}),input=field(page),next=page.getByRole('textbox',{name:'后一个字段',exact:true});
 await expect(dialog).toHaveCSS('opacity','1');
 const geometry=async()=>({dialog:await dialog.boundingBox(),field:await page.locator('.ui-path-field').boundingBox(),input:await input.boundingBox(),browse:await browse(page).boundingBox(),next:await next.boundingBox()});
 const before=await geometry(),descriptions=(await input.getAttribute('aria-describedby'))!.split(' ');
 await browse(page).click();await expect(input).toHaveAttribute('aria-busy','true');await expect(input).not.toBeFocused();
 await expect(browse(page)).toBeDisabled();await expect(browse(page)).toHaveAttribute('data-loading','true');
 await expect(browse(page).locator('.ui-spinner')).toBeVisible();await expect(browse(page).locator('.ui-button-spinner .ui-loading')).toHaveAttribute('aria-hidden','true');
 const status=page.locator('.ui-path-field [role="status"]');await expect(status).toHaveText('正在选择契约资源路径…');
 const statusId=await status.getAttribute('id');expect(statusId).toBeTruthy();
 const busyDescriptions=(await input.getAttribute('aria-describedby'))!.split(' ');expect(busyDescriptions).toContain(statusId);expect(busyDescriptions.filter(id=>id!==statusId)).toEqual(descriptions);
 expect(await status.evaluate(element=>({position:getComputedStyle(element).position,width:element.getBoundingClientRect().width,height:element.getBoundingClientRect().height}))).toEqual({position:'absolute',width:1,height:1});
 const during=await geometry();expect(during).toEqual(before);
 await page.getByRole('button',{name:'取消路径选择',exact:true}).click();await expect(browse(page)).toBeFocused();await expect(input).not.toBeFocused();
 await expect(status).toHaveCount(0);await expect(input).not.toHaveAttribute('aria-busy');expect((await input.getAttribute('aria-describedby'))!.split(' ')).toEqual(descriptions);
 const after=await geometry();expect(after).toEqual(before);await expect(output(page,'路径选择请求次数')).toHaveText('1');
 await test.info().attach(`stable-picker-${theme}`,{body:JSON.stringify({before,during,after}),contentType:'application/json'});
 await page.getByRole('button',{name:'关闭路径弹窗',exact:true}).click();await expect(dialog).toHaveCount(0);await expect(page.getByRole('button',{name:'打开路径弹窗',exact:true})).toBeFocused();
});
