import path from 'node:path';
import {expect,test,type Page} from '@playwright/test';

const fixture=(query='')=>`/@fs/${path.resolve('tests/visual-fixtures/numeric.html').replaceAll('\\','/')}?${query}`;
const number=(page:Page)=>page.getByRole('spinbutton',{name:'精确数值',exact:true});
const slider=(page:Page)=>page.getByRole('slider',{name:'拖动数值',exact:true});
async function dragStart(page:Page){
 const control=slider(page);await control.scrollIntoViewIfNeeded();const box=await control.boundingBox();expect(box).not.toBeNull();
 await page.mouse.move(box!.x+box!.width*0.6,box!.y+box!.height/2);await page.mouse.down();await page.mouse.move(box!.x+box!.width*0.8,box!.y+box!.height/2,{steps:5});
 return box!;
}
async function touchDragStart(page:Page){
 const control=slider(page);await control.scrollIntoViewIfNeeded();const box=await control.boundingBox();expect(box).not.toBeNull();
 const session=await page.context().newCDPSession(page);await session.send('Emulation.setTouchEmulationEnabled',{enabled:true});
 await session.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:box!.x+box!.width*0.6,y:box!.y+box!.height/2,id:0}]});
 await session.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:box!.x+box!.width*0.8,y:box!.y+box!.height/2,id:0}]});
 return {session,box:box!};
}

test('NumberField retains intermediate text and commits null, negative decimal and normalized bounds only at boundaries',async({page})=>{
 await page.goto(fixture());const field=number(page);
 await field.fill('-');await expect(field).toHaveValue('-');await expect(page.getByLabel('数值变化',{exact:true})).toHaveText('[]');
 await field.fill('-0.');await expect(field).toHaveValue('-0.');await expect(page.getByLabel('数值受控值')).toHaveText('0.2');
 await field.fill('-0.34');await field.press('Enter');await expect(field).toHaveValue('-0.3');await expect(page.getByLabel('数值受控值')).toHaveText('-0.3');
 await field.fill('2.7');await expect(field).toHaveValue('2.7');await expect(field).toHaveAttribute('aria-invalid','true');await page.getByRole('button',{name:'移出焦点'}).click();await expect(field).toHaveValue('1');
 await field.fill('');await field.press('Enter');await expect(field).toHaveValue('');await expect(page.getByLabel('数值受控值')).toHaveText('null');
 await expect(page.getByLabel('数值变化',{exact:true})).toHaveText('[-0.3,1,null]');await expect(page.getByLabel('表单提交次数')).toHaveText('0');
});

test('invalid drafts restore the accepted value without invalid callbacks; text navigation and selection remain normal',async({page})=>{
 await page.goto(fixture());const field=number(page);
 for(const draft of ['invalid','NaN','Infinity','-']){await field.fill(draft);await field.press('Enter');await expect(field).toHaveValue('0.2');}
 await field.fill('0.8');await field.press('Home');expect(await field.evaluate(el=>(el as HTMLInputElement).selectionStart)).toBe(0);
 await field.press('End');expect(await field.evaluate(el=>(el as HTMLInputElement).selectionStart)).toBe(3);
 await page.context().grantPermissions(['clipboard-read','clipboard-write']);await page.evaluate(()=>navigator.clipboard.writeText('-0.6'));
 await field.press('Control+A');await field.press('Control+V');await expect(field).toHaveValue('-0.6');
 await expect(page.getByLabel('数值变化',{exact:true})).toHaveText('[]');await field.press('Tab');await expect(page.getByLabel('数值受控值')).toHaveText('-0.6');
});

test('composition Enter does not submit or commit; final non-composing Enter commits once without submitting outer form',async({page})=>{
 await page.goto(fixture());const field=number(page);await field.focus();
 await field.dispatchEvent('compositionstart',{data:''});await field.fill('-0.6');
 await field.dispatchEvent('keydown',{key:'Enter',code:'Enter',isComposing:true,bubbles:true});
 await expect(page.getByLabel('数值变化',{exact:true})).toHaveText('[]');await expect(page.getByLabel('表单提交次数')).toHaveText('0');
 await field.dispatchEvent('compositionend',{data:'-0.6'});await field.press('Enter');
 await expect(page.getByLabel('数值变化',{exact:true})).toHaveText('[-0.6]');await field.press('Tab');await expect(page.getByLabel('数值变化',{exact:true})).toHaveText('[-0.6]');await expect(page.getByLabel('表单提交次数')).toHaveText('0');
});

test('arrow stepping preserves exact decimals and shared stepper buttons do not submit the form',async({page})=>{
 await page.goto(fixture('value=0'));const field=number(page);await field.focus();
 await field.press('ArrowUp');await field.press('ArrowUp');await field.press('ArrowUp');await expect(field).toHaveValue('0.3');
 await field.press('ArrowDown');await expect(field).toHaveValue('0.2');
 const stepper=field.locator('..').getByRole('button');await expect(stepper).toHaveCount(2);
 await stepper.last().click();await expect(field).toHaveValue('0.3');await expect(page.getByLabel('表单提交次数')).toHaveText('0');
 await expect(page.getByLabel('数值变化',{exact:true})).toHaveText('[0.1,0.2,0.3,0.2,0.3]');
});

test('stepper availability follows the active numeric draft instead of the old boundary value',async({page})=>{
 await page.goto(fixture('value=1'));const field=number(page),increase=page.getByRole('button',{name:'增加精确数值',exact:true});
 await expect(increase).toBeDisabled();await field.fill('-0.4');await expect(increase).toBeEnabled();await increase.click();await expect(field).toHaveValue('-0.3');
});

test('controlled rejection and external updates restore NumberField drafts, including read-only and disabled transitions',async({page})=>{
 await page.goto(fixture('reject'));const field=number(page);await field.fill('0.7');await field.press('Enter');await expect(field).toHaveValue('0.2');
 await field.press('ArrowUp');await expect(field).toHaveValue('0.2');await expect(page.getByLabel('数值变化',{exact:true})).toHaveText('[0.7,0.3]');
 await field.fill('0.9');await page.getByRole('button',{name:'外部设置为 -0.4'}).click();await expect(field).toHaveValue('-0.4');
 await field.fill('0.8');await page.getByRole('button',{name:'切换只读'}).click();await expect(field).toHaveValue('-0.4');await expect(field).toHaveAttribute('readonly','');
 await page.getByRole('button',{name:'切换只读'}).click();await field.fill('0.6');await page.getByRole('button',{name:'切换禁用'}).click();await expect(field).toHaveValue('-0.4');await expect(field).toBeDisabled();
});

test('form data uses accepted values, Enter stays local, and reset requests initial controlled values',async({page})=>{
 await page.goto(fixture());const field=number(page);await field.fill('0.8');await field.press('Enter');
 await slider(page).press('End');await page.getByRole('button',{name:'提交数值表单'}).click();await expect(page.getByLabel('表单结果')).toHaveText('[["amount","0.8"],["range","1"]]');
 await page.getByRole('button',{name:'重置数值表单'}).click();await expect(field).toHaveValue('0.2');await expect(slider(page)).toHaveValue('0.2');
 await expect(page.getByLabel('数值受控值')).toHaveText('0.2');await expect(page.getByLabel('滑块受控值')).toHaveText('0.2');
});

test('form reset honors controlled rejection and read-only fields retain the current value',async({page})=>{
 await page.goto(fixture('reject'));await page.getByRole('button',{name:'外部设置为 -0.4'}).click();await page.getByRole('button',{name:'重置数值表单'}).click();
 await expect(number(page)).toHaveValue('-0.4');await expect(slider(page)).toHaveValue('-0.4');await expect(page.getByLabel('数值变化',{exact:true})).toHaveText('[0.2]');
 await expect(page.getByLabel('滑块变化',{exact:true})).toHaveText('[0.2]');await expect(page.getByLabel('滑块完成')).toHaveText('[]');
 await page.goto(fixture('readonly'));await page.getByRole('button',{name:'外部设置为 -0.4'}).click();await page.getByRole('button',{name:'重置数值表单'}).click();
 await expect(number(page)).toHaveValue('-0.4');await expect(page.getByLabel('数值变化',{exact:true})).toHaveText('[]');
});

test('a later native reset listener can cancel a real mouse reset without values or callbacks changing',async({page})=>{
 await page.goto(fixture());await number(page).fill('0.8');await number(page).press('Enter');await slider(page).press('End');
 // Register after the component listeners. A real click exposes the browser's
 // microtask checkpoints between native listeners; form.reset() in evaluate does not.
 await page.locator('#numeric-form').evaluate(form=>form.addEventListener('reset',event=>event.preventDefault(),{once:true}));
 await page.getByRole('button',{name:'重置数值表单'}).click();
 await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
 await expect(number(page)).toHaveValue('0.8');await expect(slider(page)).toHaveValue('1');
 await expect(page.getByLabel('数值变化',{exact:true})).toHaveText('[0.8]');await expect(page.getByLabel('滑块变化',{exact:true})).toHaveText('[1]');await expect(page.getByLabel('滑块完成')).toHaveText('[1]');
});

for(const transition of ['disabled','unmount'])test(`reset followed immediately by ${transition} has no delayed numeric request`,async({page})=>{
 await page.goto(fixture());await number(page).fill('0.8');await number(page).press('Enter');await slider(page).press('End');
 await page.locator('#numeric-form').evaluate((form,label)=>form.addEventListener('reset',()=>{
  const button=[...document.querySelectorAll('button')].find(element=>element.textContent===label);
  button?.click();
 },{once:true}),transition==='disabled'?'切换禁用':'切换挂载');
 await page.getByRole('button',{name:'重置数值表单'}).click();
 if(transition==='disabled'){await expect(number(page)).toBeDisabled();await expect(slider(page)).toBeDisabled();}
 else{await expect(number(page)).toHaveCount(0);await expect(slider(page)).toHaveCount(0);}
 // Cross an actual rendering turn so any deferred reset task has had a chance to run.
 await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
 await expect(page.getByLabel('数值受控值')).toHaveText('0.8');await expect(page.getByLabel('滑块受控值')).toHaveText('1');
 await expect(page.getByLabel('数值变化',{exact:true})).toHaveText('[0.8]');await expect(page.getByLabel('滑块变化',{exact:true})).toHaveText('[1]');await expect(page.getByLabel('滑块完成')).toHaveText('[1]');
});

for(const scenario of [
 {query:'value=null',expected:'[["amount",""],["range","0.2"]]'},
 {query:'readonly',expected:'[["amount","0.2"],["range","0.2"]]'},
 {query:'disabled',expected:'[]'},
 {query:'unnamed',expected:'[]'},
 {query:'external',expected:'[["amount","0.2"],["range","0.2"]]'},
])test(`form participation: ${scenario.query}`,async({page})=>{
 await page.goto(fixture(scenario.query));await page.getByRole('button',{name:'提交数值表单'}).click();await expect(page.getByLabel('表单结果')).toHaveText(scenario.expected);
});

test('required null blocks native submit, then accepted finite input can submit',async({page})=>{
 await page.goto(fixture('required&value=null'));await page.getByRole('button',{name:'提交数值表单'}).click();await expect(page.getByLabel('表单提交次数')).toHaveText('0');
 await number(page).fill('0.5');await number(page).press('Enter');await page.getByRole('button',{name:'提交数值表单'}).click();await expect(page.getByLabel('表单提交次数')).toHaveText('1');
});

test('Slider keyboard changes and completion are distinct, with Home/End and no duplicate blur commit',async({page})=>{
 await page.goto(fixture());const control=slider(page);await control.focus();await page.keyboard.down('ArrowRight');
 await expect(page.getByLabel('滑块变化',{exact:true})).toHaveText('[0.3]');await expect(page.getByLabel('滑块完成')).toHaveText('[]');
 await page.keyboard.up('ArrowRight');await expect(page.getByLabel('滑块完成')).toHaveText('[0.3]');await control.press('Home');await expect(control).toHaveValue('-1');await control.press('End');await expect(control).toHaveValue('1');
 await page.getByRole('button',{name:'移出焦点'}).click();await expect(page.getByLabel('滑块完成')).toHaveText('[0.3,-1,1]');await expect(page.getByLabel('表单提交次数')).toHaveText('0');
});

test('held Slider key completes once on blur and Escape cancels the next keyboard operation',async({page})=>{
 await page.goto(fixture());const control=slider(page);await control.focus();await page.keyboard.down('ArrowRight');await page.keyboard.down('ArrowRight');
 await expect(page.getByLabel('滑块变化',{exact:true})).toHaveText('[0.3,0.4]');await expect(page.getByLabel('滑块完成')).toHaveText('[]');
 await page.getByRole('button',{name:'移出焦点'}).focus();await page.keyboard.up('ArrowRight');await expect(page.getByLabel('滑块完成')).toHaveText('[0.4]');
 await control.focus();await page.keyboard.down('ArrowLeft');await page.keyboard.press('Escape');await page.keyboard.up('ArrowLeft');await expect(page.getByLabel('滑块完成')).toHaveText('[0.4]');
});

test('NumberField and Slider use the same min-anchored grid when max is not step-aligned',async({page})=>{
 await page.goto(fixture('min=0&max=1&step=0.3&value=0&range=0'));
 await number(page).fill('1');await number(page).press('Enter');await expect(number(page)).toHaveValue('0.9');
 await slider(page).press('End');await expect(slider(page)).toHaveValue('0.9');
 await number(page).fill('0.45');await number(page).press('Enter');await expect(number(page)).toHaveValue('0.6');
 await slider(page).press('ArrowLeft');await expect(slider(page)).toHaveValue('0.6');
});

test('Slider pointer drag changes continuously and completes exactly once on release',async({page})=>{
 await page.goto(fixture());await dragStart(page);await expect(page.getByLabel('滑块完成')).toHaveText('[]');
 const current=await slider(page).inputValue();expect(Number(current)).toBeGreaterThan(0.2);await page.mouse.up();
 await expect(page.getByLabel('滑块完成')).toHaveText(`[${current}]`);await page.getByRole('button',{name:'移出焦点'}).click();await expect(page.getByLabel('滑块完成')).toHaveText(`[${current}]`);
});

test('Slider rejection restores its thumb and produces no successful completion',async({page})=>{
 await page.goto(fixture('reject'));const control=slider(page);await control.press('ArrowRight');await expect(control).toHaveValue('0.2');
 await dragStart(page);await page.mouse.up();await expect(control).toHaveValue('0.2');await expect(page.getByLabel('滑块受控值')).toHaveText('0.2');await expect(page.getByLabel('滑块完成')).toHaveText('[]');
});

test('a natively canceled pointer operation does not block later independent input events',async({page})=>{
 await page.goto(fixture());const control=slider(page);
 const inputValue=async(value:string)=>control.evaluate((element,value)=>{
  const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!;
  set.call(element,value);element.dispatchEvent(new Event('input',{bubbles:true}));
 },value);
 // Browser input events also represent changes from assistive input with no key or pointer start.
 await inputValue('0.4');await expect(page.getByLabel('滑块受控值')).toHaveText('0.4');await expect(page.getByLabel('滑块完成')).toHaveText('[0.4]');
 const {session}=await touchDragStart(page);expect(Number(await control.inputValue())).toBeGreaterThan(0.4);
 await session.send('Input.dispatchTouchEvent',{type:'touchCancel',touchPoints:[]});await expect(page.getByLabel('滑块完成')).toHaveText('[0.4]');
 await inputValue('-0.4');await expect(control).toHaveValue('-0.4');await expect(page.getByLabel('滑块受控值')).toHaveText('-0.4');await expect(page.getByLabel('滑块完成')).toHaveText('[0.4,-0.4]');
 await session.detach();
});

for(const cancel of ['pointercancel','Escape','disabled','external','unmount'])test(`active Slider drag cancels safely on ${cancel}`,async({page})=>{
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));await page.goto(fixture());
 const touch=cancel==='pointercancel'?await touchDragStart(page):undefined,box=touch?.box??await dragStart(page);
 // CDP touchCancel ends the browser's actual drag. A dispatched PointerEvent
 // alone leaves its native mouse drag running and does not model this contract.
 if(touch){expect(Number(await slider(page).inputValue())).toBeGreaterThan(0.2);await touch.session.send('Input.dispatchTouchEvent',{type:'touchCancel',touchPoints:[]});}
 else if(cancel==='Escape')await page.keyboard.press('Escape');
 else await page.getByRole('button',{name:cancel==='disabled'?'切换禁用':cancel==='external'?'外部设置为 -0.4':'切换挂载'}).evaluate(el=>(el as HTMLButtonElement).click());
 const changes=await page.getByLabel('滑块变化',{exact:true}).textContent();await page.mouse.move(box.x+box.width*0.1,box.y+box.height/2);await expect(page.getByLabel('滑块变化',{exact:true})).toHaveText(changes!);
 if(!touch)await page.mouse.up();await expect(page.getByLabel('滑块完成')).toHaveText('[]');
 await page.mouse.move(box.x+box.width*0.9,box.y+box.height/2);await expect(page.getByLabel('滑块变化',{exact:true})).toHaveText(changes!);expect(errors).toEqual([]);
 if(cancel==='external')await expect(slider(page)).toHaveValue('-0.4');
 if(cancel==='unmount'){await expect(slider(page)).toHaveCount(0);await page.getByRole('button',{name:'切换挂载'}).click();await expect(slider(page)).toHaveCount(1);}
 await touch?.session.detach();
});

for(const query of ['min=1&max=1&value=1&range=1','min=2&max=1','step=0','step=NaN','min=Infinity','value=Infinity&range=NaN'])test(`invalid or fixed numeric configuration never emits mount correction or non-finite ARIA: ${query}`,async({page})=>{
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));await page.goto(fixture(query));
 await expect(page.getByLabel('数值变化',{exact:true})).toHaveText('[]');await expect(page.getByLabel('滑块变化',{exact:true})).toHaveText('[]');
 for(const control of [number(page),slider(page)])for(const attr of ['aria-valuemin','aria-valuemax','aria-valuenow'])expect(await control.getAttribute(attr)??'').not.toMatch(/NaN|Infinity/);
 expect(errors).toEqual([]);
});

for(const theme of ['light','dark'])test(`numeric fields remain accessible and contained at narrow width in ${theme}`,async({page})=>{
 await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await page.setViewportSize({width:960,height:680});await page.goto(fixture('narrow&error'));
 await expect(page.locator('html')).toHaveAttribute('data-theme',theme);const field=number(page);await expect(field).toHaveAttribute('aria-invalid','true');await expect(field).toHaveAccessibleDescription(/较长的数值参数说明.*数值需要调用方确认/);
 await field.focus();await page.keyboard.press('Tab');await page.keyboard.press('Shift+Tab');await expect(field).toBeFocused();
 expect(await page.getByTestId('numeric-contract').evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
 expect(await page.locator('html').evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
 await slider(page).focus();await page.keyboard.press('ArrowRight');await expect(slider(page)).toBeFocused();
 const focus=await slider(page).evaluate(el=>{const css=getComputedStyle(el);return {outline:css.outlineStyle,shadow:css.boxShadow};});expect(focus.outline!=='none'||focus.shadow!=='none').toBe(true);
});

test('Lab combines nullable and decimal values, exposes rejection and preserves the independent Progress boundary demo',async({page})=>{
 await page.goto('/');await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'组件实验室',exact:true}).click();await page.getByRole('button',{name:'输入与搜索',exact:true}).click();
 const panel=page.getByTestId('numeric-parameters'),field=panel.getByRole('spinbutton',{name:'参数数值',exact:true}),range=panel.getByRole('slider',{name:'参数滑块',exact:true});
 await field.fill('-4');await field.press('Enter');await expect(range).toHaveValue('-4');await expect(panel.getByLabel('参数已提交值',{exact:true})).toHaveText('-4');
 await panel.getByRole('button',{name:'设为未设置'}).click();await expect(field).toHaveValue('');await expect(range).toBeDisabled();await expect(panel.getByLabel('参数已提交值',{exact:true})).toHaveText('未设置');
 await panel.getByRole('button',{name:'外部重置为 35'}).click();await panel.getByRole('checkbox',{name:'调用方拒绝更新'}).click();await field.fill('50');await field.press('Enter');await expect(field).toHaveValue('35');await expect(range).toHaveValue('35');
 await page.getByRole('button',{name:'状态与反馈',exact:true}).click();const progress=page.getByLabel('示例进度值',{exact:true});await progress.fill('-5');await expect(progress).toHaveValue('-5');await progress.fill('125');await expect(progress).toHaveValue('125');
 await expect(page.getByRole('progressbar',{name:'受控示例进度'})).toHaveAttribute('aria-valuenow','100');
 await page.getByRole('button',{name:'输入与搜索',exact:true}).click();await expect(page.getByLabel('参数已提交值',{exact:true})).toHaveText('35');
});
