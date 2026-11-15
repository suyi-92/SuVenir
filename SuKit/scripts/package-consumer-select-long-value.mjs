import assert from 'node:assert/strict';

async function settledText(locator,text){
 const deadline=Date.now()+5000;
 while(await locator.textContent()!==text){
  if(Date.now()>deadline)assert.equal(await locator.textContent(),text);
  await new Promise(resolve=>setTimeout(resolve,20));
 }
}
export async function assertSelectedLine(trigger,label){
 await settledText(trigger,label);
 const layout=await trigger.evaluate(element=>{
  const value=element.querySelector('.ui-select-value'),text=value.querySelector('.ui-select-item-text'),chevron=element.querySelector('.ui-select-chevron');
  const range=document.createRange();range.selectNodeContents(text??value);
  const lines=[...new Set([...range.getClientRects()].map(rect=>Math.round(rect.top*10)/10))];
  const control=element.getBoundingClientRect(),box=value.getBoundingClientRect(),ink=range.getBoundingClientRect(),arrow=chevron.getBoundingClientRect();
  return {lines:lines.length,nowrap:getComputedStyle(text??value).whiteSpace,ellipsis:getComputedStyle(value).textOverflow,clipped:value.scrollWidth>value.clientWidth,
   contained:ink.top>=control.top&&ink.bottom<=control.bottom,arrowVisible:arrow.left>=box.right-1&&arrow.right<=control.right&&arrow.top>=control.top&&arrow.bottom<=control.bottom,
   overflow:element.scrollWidth-element.clientWidth,height:control.height};
 });
 assert.equal(layout.lines,1,'The selected value paints exactly one text line');
 assert.equal(layout.nowrap,'nowrap');assert.equal(layout.ellipsis,'ellipsis');
 assert.equal(layout.contained,true,'Selected text stays vertically within its control');
 assert.equal(layout.arrowVisible,true,'The complete chevron retains its own space');
 assert.ok(layout.overflow<=1,'No selected-control horizontal overflow');
 return layout;
}
export async function checkLongSelectConsumer(page,{screenshot}={}){
 const sample=page.getByTestId('select-long-value'),trigger=sample.getByRole('combobox',{name:'长值选择',exact:true,includeHidden:true});
 const labels=['生产主机中文名称'.repeat(38),'Production server with a complete readable name '.repeat(9),'LongUnbrokenHostIdentity'.repeat(18),'/home/完整路径/production/host/'.repeat(18),'  前后空白与换行完整标签\n'.repeat(24)+'  '];
 const values=['host/中文"原值','host/spaced','host/unbroken','host/path','host/whitespace'];
 const entries=()=>sample.getByTestId('select-long-form').evaluate(form=>[...new FormData(form)]);
 const waitClosed=()=>page.waitForFunction(()=>!document.querySelector('.ui-select-menu'));
 const focused=async locator=>page.waitForFunction(element=>element===document.activeElement,await locator.elementHandle());
 const initial=await assertSelectedLine(trigger,labels[0]);assert.equal(initial.clipped,true);
 assert.equal(await trigger.getAttribute('aria-describedby')!==null,true);assert.deepEqual(await entries(),[['original-choice',values[0]]]);
 for(let index=0;index<labels.length;index++){
  await trigger.click();const option=page.getByRole('option',{name:labels[index].replace(/\s+/g,' ').trim(),exact:true});
  assert.equal(await option.textContent(),labels[index]);
  const candidate=await option.evaluate(element=>{
   const text=element.querySelector('.ui-select-item-text'),range=document.createRange();range.selectNodeContents(text);
   const rect=element.getBoundingClientRect(),ink=range.getBoundingClientRect();
   return {wrap:getComputedStyle(text).whiteSpace,lines:new Set([...range.getClientRects()].map(rect=>Math.round(rect.top))).size,
    fits:ink.left>=rect.left&&ink.right<=rect.right+1,overflow:element.scrollWidth-element.clientWidth};
  });
  assert.equal(candidate.wrap,'normal');assert.ok(candidate.lines>1);assert.equal(candidate.fits,true);assert.ok(candidate.overflow<=1);
  await option.click();await waitClosed();
  const layout=await assertSelectedLine(trigger,labels[index]);assert.equal(layout.clipped,true);assert.equal(layout.height,initial.height);
  assert.deepEqual(await entries(),[['original-choice',values[index]]]);
 }
 if(screenshot)await sample.screenshot({path:screenshot,animations:'disabled'});
 // Sibling handoff and disabled discovery retain the existing one-click contract.
 await trigger.click();const sibling=sample.getByRole('combobox',{name:'相邻选择',exact:true,includeHidden:true});await sibling.click();
 assert.equal(await sibling.getAttribute('aria-expanded'),'true');assert.equal(await trigger.getAttribute('aria-expanded'),'false');
 await page.keyboard.press('Escape');await waitClosed();assert.equal(await sibling.evaluate(element=>element===document.activeElement),true);
 assert.equal(await sample.getByRole('combobox',{name:'禁用长值选择',exact:true}).isDisabled(),true);
 await trigger.click();const disabled=page.getByRole('option',{name:'禁用的完整候选'.repeat(32),exact:true});assert.equal(await disabled.getAttribute('aria-disabled'),'true');
 await focused(page.getByRole('option',{name:labels.at(-1).replace(/\s+/g,' ').trim(),exact:true}));
 await page.keyboard.press('End');await focused(page.getByRole('option',{name:'短值',exact:true}));await page.keyboard.press('Enter');await waitClosed();await assertSelectedLine(trigger,'短值');assert.deepEqual(await entries(),[['original-choice','short']]);
 await sample.getByRole('button',{name:'清空长值',exact:true}).click();await settledText(trigger,'请选择完整主机');assert.deepEqual(await entries(),[['original-choice','']]);
 await sample.getByRole('button',{name:'切换真实空值候选',exact:true}).click();await settledText(trigger,'全部主机');
 await sample.getByRole('button',{name:'切换受控拒绝',exact:true}).click();await trigger.click();await page.getByRole('option',{name:labels[0],exact:true}).click();await waitClosed();await settledText(trigger,'全部主机');assert.deepEqual(await entries(),[['original-choice','']]);
 await sample.getByRole('button',{name:'切换受控拒绝',exact:true}).click();await trigger.focus();await page.keyboard.press('Space');await focused(page.getByRole('option',{name:'全部主机',exact:true}));await page.keyboard.press('ArrowDown');await focused(page.getByRole('option',{name:labels[0],exact:true}));await page.keyboard.press('Enter');await waitClosed();await assertSelectedLine(trigger,labels[0]);
 await sample.getByRole('button',{name:'打开长值弹窗',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'长值弹窗',exact:true}),inside=dialog.getByRole('combobox',{name:'弹窗长值选择',exact:true});await assertSelectedLine(inside,labels[0]);
 await inside.click();await page.keyboard.press('Escape');await waitClosed();assert.equal(await inside.evaluate(element=>element===document.activeElement),true);
 await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});
 await sample.getByRole('button',{name:'切换真实空值候选',exact:true}).click();
 return {checks:'selected single text line and ellipsis, contained ink/chevron/height, complete Chinese/spaced/unbroken/path labels and raw form values, wrapped full accessible candidates, keyboard/disabled/sibling handoff, placeholder/real empty/controlled rejection, Dialog Escape and focus return'};
}
