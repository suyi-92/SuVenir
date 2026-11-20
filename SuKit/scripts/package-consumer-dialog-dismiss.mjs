import assert from 'node:assert/strict';

export async function checkDialogDismissConsumer(page, dialogContainerFocus = false){
 const sample=page.getByTestId('package-dialog-dismiss'),panel=(generation=1)=>page.getByRole('dialog',{name:`包内凭据 ${generation}`,exact:true});
 const requests=()=>sample.getByLabel('包内保护关闭请求').textContent();
 const outside=()=>page.locator('.ui-dialog-overlay[data-state="open"]').click({position:{x:8,y:8}});
 const start=async(name='包内保护提示')=>{await sample.getByRole('button',{name,exact:true}).click();await panel().waitFor();};
 const focused=async locator=>page.waitForFunction(element=>document.activeElement===element,await locator.elementHandle());
 const baseline=Number(await requests());
 await start();let generation=1;
 if(dialogContainerFocus){
  await focused(panel());
  await page.keyboard.press('Enter');await page.keyboard.press('Space');
  assert.equal(await requests(),String(baseline));await focused(panel());
 }
 for(let cycle=0;cycle<2;cycle++){
  const input=panel(generation).getByLabel('包内保护草稿');await input.fill(`包内凭据 ${cycle}`);await outside();
  assert.equal(await panel(generation).getAttribute('data-state'),'open');assert.equal(await input.inputValue(),`包内凭据 ${cycle}`);await focused(input);
  await page.mouse.move(8,8);await page.mouse.down();
  try{await page.evaluate(()=>window.__packageReplaceDismissPrompt());generation++;await panel(generation).waitFor();}finally{await page.mouse.up();}
  assert.equal(await requests(),String(baseline));await focused(panel(generation).getByLabel('包内保护草稿'));
 }
 // Native outside target bypasses the Overlay handler, covering Content too.
 await page.evaluate(()=>{const target=document.createElement('div');target.dataset.packageOutsideProbe='';target.style.cssText='position:fixed;left:0;top:0;width:20px;height:20px;z-index:99999;pointer-events:auto';document.body.append(target);});
 try{await page.locator('[data-package-outside-probe]').click();assert.equal(await requests(),String(baseline));assert.equal(await panel(generation).getAttribute('data-state'),'open');}
 finally{await page.locator('[data-package-outside-probe]').evaluate(node=>node.remove());}
 await panel(generation).getByRole('button',{name:'包内保护菜单',exact:true}).click();await page.getByRole('menu').waitFor();await outside();await page.getByRole('menu').waitFor({state:'detached'});assert.equal(await panel(generation).getAttribute('data-state'),'open');
 await panel(generation).getByRole('button',{name:'关闭弹窗',exact:true}).click();await panel(generation).waitFor({state:'detached'});assert.equal(await requests(),String(baseline+1));
 for(const mode of ['isComposing','229','composition']){
  await start();const input=panel().getByLabel('包内保护草稿');await input.fill('组合草稿');
  if(mode==='composition')await input.dispatchEvent('compositionstart',{data:''});
  for(const key of ['Process','Dead'])await input.dispatchEvent('keydown',{key,code:'Escape',bubbles:true,cancelable:true});
  await input.dispatchEvent('keydown',{key:'Escape',code:'Escape',isComposing:mode==='isComposing',keyCode:mode==='229'?229:27,bubbles:true,cancelable:true});
  assert.equal(await panel().getAttribute('data-state'),'open');assert.equal(await input.inputValue(),'组合草稿');
  await input.dispatchEvent('compositionend',{data:'稿'});await page.keyboard.press('Escape');await panel().waitFor({state:'detached'});
 }
 await start();await panel().getByRole('button',{name:'包内保护取消',exact:true}).click();await panel().waitFor({state:'detached'});assert.equal(await requests(),String(baseline+4));
 await start('包内默认提示');await outside();await panel().waitFor({state:'detached'});assert.equal(await requests(),String(baseline+5));
 await start('包内保护工具');const tool=panel(),background=sample.getByRole('button',{name:'包内保护背景动作',exact:true}),before=Number(await sample.getByLabel('包内保护背景次数').textContent());
 assert.equal(await tool.getAttribute('aria-modal'),'false');await background.click();await focused(background);assert.equal(await sample.getByLabel('包内保护背景次数').textContent(),String(before+1));
 await page.keyboard.press('Escape');assert.equal(await tool.getAttribute('data-state'),'open');
 const input=tool.getByLabel('包内保护草稿');await input.focus();await input.dispatchEvent('compositionstart',{data:''});await input.dispatchEvent('keydown',{key:'Escape',code:'Escape',bubbles:true,cancelable:true});assert.equal(await tool.getAttribute('data-state'),'open');
 await tool.getByRole('button',{name:'包内保护取消',exact:true}).focus();await input.focus();await page.keyboard.press('Escape');await tool.waitFor({state:'detached'});
 return {status:'passed',checks:'DialogProps outside policy, protected Overlay and Content pointer paths, two prompt replacements and pointer tails, child Menu first dismissal, explicit X/cancel/ordinary Escape, default outside compatibility, IME flags/composition/blur cleanup, modeless native background focus/actions'};
}
