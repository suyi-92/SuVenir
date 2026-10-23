import path from 'node:path';
import {expect,test,type Page} from '@playwright/test';

const fixture=(query='')=>`/@fs/${path.resolve('tests/visual-fixtures/slider-review.html').replaceAll('\\','/')}?${query}`;
const slider=(page:Page)=>page.getByRole('slider',{name:'混合输入滑块',exact:true});
const commits=(page:Page)=>page.getByLabel('混合输入完成',{exact:true});
const changes=(page:Page)=>page.getByLabel('混合输入变化',{exact:true});
async function dragStart(page:Page){
 const control=slider(page);await control.scrollIntoViewIfNeeded();const box=await control.boundingBox();expect(box).not.toBeNull();
 await page.mouse.move(box!.x+box!.width*0.6,box!.y+box!.height/2);await page.mouse.down();await page.mouse.move(box!.x+box!.width*0.8,box!.y+box!.height/2,{steps:5});
 return box!;
}
async function independentInput(page:Page,value:number){
 // Isolated native input models the assistive-input pathway, not a real screen reader.
 await slider(page).evaluate((element,value)=>{
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(element,String(value));
  element.dispatchEvent(new Event('input',{bubbles:true}));
 },value);
}

for(const key of ['ArrowRight','Home','PageDown'])test(`held pointer merges ${key} and further movement into one completion`,async({page})=>{
 await page.goto(fixture());const box=await dragStart(page),before=Number(await slider(page).inputValue());expect(before).toBeGreaterThan(0.2);
 await page.keyboard.press(key);expect(Number(await slider(page).inputValue())).not.toBe(before);await expect(commits(page)).toHaveText('[]');
 await page.mouse.move(box.x+box.width*0.2,box.y+box.height/2,{steps:6});await expect(commits(page)).toHaveText('[]');
 const final=await slider(page).inputValue();expect(Number(final)).toBeLessThan(0.2);await page.mouse.up();await expect(commits(page)).toHaveText(`[${final}]`);
 await page.getByRole('button',{name:'移出焦点'}).focus();await expect(commits(page)).toHaveText(`[${final}]`);
});

for(const cancel of ['Escape','external','disable-and-enable'])test(`mixed pointer canceled by ${cancel} ignores the old physical drag until release`,async({page})=>{
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));await page.goto(fixture());const box=await dragStart(page);
 await page.keyboard.press('ArrowRight');await expect(commits(page)).toHaveText('[]');
 if(cancel==='Escape')await page.keyboard.press('Escape');
 else if(cancel==='external')await page.getByRole('button',{name:'外部设置为 -0.4'}).evaluate(el=>(el as HTMLButtonElement).click());
 else{
  // Programmatic fixture state transitions keep the real mouse button held.
  await page.getByRole('button',{name:'切换禁用'}).evaluate(el=>(el as HTMLButtonElement).click());await expect(slider(page)).toBeDisabled();
  await page.getByRole('button',{name:'切换禁用'}).evaluate(el=>(el as HTMLButtonElement).click());await expect(slider(page)).toBeEnabled();
 }
 const accepted=await page.getByLabel('混合输入受控值',{exact:true}).textContent(),requested=await changes(page).textContent();
 await page.keyboard.press('ArrowLeft');await page.mouse.move(box.x+box.width*0.2,box.y+box.height/2,{steps:6});
 await expect(changes(page)).toHaveText(requested!);await expect(page.getByLabel('混合输入受控值',{exact:true})).toHaveText(accepted!);await expect(commits(page)).toHaveText('[]');
 await page.mouse.up();await expect(commits(page)).toHaveText('[]');
 await independentInput(page,-0.8);await expect(commits(page)).toHaveText('[-0.8]');expect(errors).toEqual([]);
});

test('mixed pointer returning to its original accepted value has no completion',async({page})=>{
 await page.goto(fixture());await dragStart(page);await page.keyboard.press('Home');
 for(let index=0;index<12;index++)await page.keyboard.press('ArrowRight');
 await expect(slider(page)).toHaveValue('0.2');await expect(commits(page)).toHaveText('[]');await page.mouse.up();await expect(commits(page)).toHaveText('[]');
});

test('controlled rejection keeps the physical pointer session without successful completion',async({page})=>{
 await page.goto(fixture('reject'));const box=await dragStart(page);await page.keyboard.press('ArrowRight');
 await page.mouse.move(box.x+box.width*0.2,box.y+box.height/2,{steps:6});await expect(slider(page)).toHaveValue('0.2');await expect(commits(page)).toHaveText('[]');
 await page.mouse.up();await expect(commits(page)).toHaveText('[]');expect(JSON.parse((await changes(page).textContent())!)).not.toHaveLength(0);
});

test('blur completes a mixed pointer once while remaining native movement stays suppressed',async({page})=>{
 await page.goto(fixture());const box=await dragStart(page);await page.keyboard.press('ArrowRight');const accepted=await slider(page).inputValue();
 await page.getByRole('button',{name:'移出焦点'}).focus();await expect(commits(page)).toHaveText(`[${accepted}]`);const requested=await changes(page).textContent();
 await page.mouse.move(box.x+box.width*0.2,box.y+box.height/2,{steps:6});await page.mouse.up();await expect(changes(page)).toHaveText(requested!);await expect(commits(page)).toHaveText(`[${accepted}]`);
});

for(const mode of ['pointer','keyboard'])test(`Dialog first Escape cancels an active Slider ${mode}; idle Escape closes without a stale completion`,async({page})=>{
 await page.goto(fixture('dialog'));await page.getByRole('button',{name:'打开滑块弹窗'}).click();
 const dialog=page.getByRole('dialog',{name:'滑块取消弹窗',exact:true}),openRequests=page.getByLabel('滑块弹窗开关请求',{exact:true});
 await expect(dialog).toBeVisible();
 const box=mode==='pointer'?await dragStart(page):undefined;
 if(mode==='keyboard'){await slider(page).focus();await page.keyboard.down('ArrowRight');}
 else await page.keyboard.press('ArrowRight');
 await page.keyboard.press('Escape');await expect(openRequests).toHaveText('[]');await expect(dialog).toHaveAttribute('data-state','open');
 // Cross the actual exit-animation duration, so a closing-but-present Dialog
 // cannot satisfy this assertion. Both Esc presses are real keyboard events.
 await page.waitForTimeout(220);await expect(dialog).toHaveAttribute('data-state','open');await expect(commits(page)).toHaveText('[]');
 if(box){
  const requested=await changes(page).textContent();await page.mouse.move(box.x+box.width*0.2,box.y+box.height/2,{steps:5});await expect(changes(page)).toHaveText(requested!);
 }else{await page.keyboard.up('ArrowRight');await expect(commits(page)).toHaveText('[]');}
 await page.keyboard.press('Escape');await expect(openRequests).toHaveText('[false]');await expect(dialog).toHaveCount(0);
 // Pointer remains held through the second Esc. Its release after unmount must
 // not complete; keyboard's stale keyup was checked while Dialog was still open.
 if(box)await page.mouse.up();await expect(commits(page)).toHaveText('[]');
 await expect(page.getByRole('button',{name:'打开滑块弹窗'})).toBeFocused();
});
