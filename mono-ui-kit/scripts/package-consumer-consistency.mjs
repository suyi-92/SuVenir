import assert from 'node:assert/strict';
import {expect} from '@playwright/test';

export async function checkConsistencyConsumer(page){
 const sample=page.getByTestId('package-consistency'),trigger=sample.getByRole('button',{name:'包内保留折叠',exact:true}),field=sample.getByRole('textbox',{name:'包内保留草稿',exact:true});
 await field.fill('固定包中的未提交草稿');const node=await field.elementHandle();await trigger.click();assert.equal(await field.isVisible(),false);assert.equal(await node.evaluate(node=>node.isConnected),true);await trigger.click();assert.equal(await field.inputValue(),'固定包中的未提交草稿');
 await sample.getByRole('button',{name:'包内聚焦名称',exact:true}).click();const name=sample.getByRole('button',{name:'包内名称入口',exact:true});assert.equal(await name.evaluate(node=>node===document.activeElement),true);
 const area=sample.getByRole('textbox',{name:'包内组合滚动字段',exact:true}),transition=await area.evaluate(node=>getComputedStyle(node).transitionProperty);assert.match(transition,/border-color/);assert.match(transition,/box-shadow/);assert.match(transition,/--ui-scrollbar-ink/);
 await sample.getByRole('combobox',{name:'包内共享长列表',exact:true}).click();const viewport=page.locator('.ui-select-viewport');assert.equal(await viewport.evaluate(node=>getComputedStyle(node,'::-webkit-scrollbar').display!=='none'),true);await viewport.evaluate(node=>new Promise(resolve=>{node.addEventListener('scroll',resolve,{once:true});node.scrollTop+=30;}));assert.equal(await viewport.getAttribute('data-scrolling'),'true');await page.keyboard.press('Escape');await page.getByRole('listbox').waitFor({state:'detached'});
 await sample.getByRole('button',{name:'包内打开目标',exact:true}).click();const panel=page.getByRole('dialog',{name:'包内目标 A',exact:true});await panel.waitFor();await panel.evaluate(async node=>Promise.all(node.getAnimations().map(animation=>animation.finished.catch(()=>{}))));
 await panel.evaluate(node=>{const saved={title:node.querySelector('h2').textContent,value:node.querySelector('input').value,changed:false};window.__packageConsistency=saved;const observer=new MutationObserver(()=>{if(node.isConnected&&(node.querySelector('h2').textContent!==saved.title||node.querySelector('input').value!==saved.value))saved.changed=true;if(!node.isConnected)observer.disconnect();});observer.observe(node.ownerDocument.body,{childList:true,subtree:true,characterData:true,attributes:true});});
 await panel.getByRole('button',{name:'包内关闭目标',exact:true}).click();await panel.waitFor({state:'detached'});assert.equal(await page.evaluate(()=>window.__packageConsistency.changed),false);
 await sample.getByRole('combobox',{name:'包内所属选择',exact:true}).click();await page.evaluate(()=>window.packageLifecycle.fold());await page.keyboard.press('ArrowDown');await page.keyboard.press('Enter');await expect(page.getByRole('listbox')).toHaveCount(0);await expect(sample.getByText('包内已接受选择：1',{exact:true})).toBeVisible();assert.equal(await node.evaluate(node=>node.isConnected),true);
 for(const confirm of [false,true]){
  const entry=sample.getByRole('button',{name:confirm?'包内确认 B':'包内生命周期 B',exact:true});await entry.click();const modal=page.getByRole(confirm?'alertdialog':'dialog',{name:confirm?'包内确认生命周期':'包内生命周期',exact:true});await modal.evaluate(async node=>Promise.all(node.getAnimations().map(animation=>animation.finished.catch(()=>{}))));
  await page.evaluate(()=>{window.packageLifecycle.close();setTimeout(()=>window.packageLifecycle.reopen(),30);});await expect.poll(()=>modal.evaluate(node=>node.contains(node.ownerDocument.activeElement))).toBe(true);
  if(confirm)await expect(modal.getByRole('button',{name:'取消',exact:true})).toBeFocused();
  await modal.getByRole('combobox',{name:'包内所属选择',exact:true}).click();await page.evaluate(()=>window.packageLifecycle.close());await page.keyboard.press('ArrowDown');await page.keyboard.press('Enter');await expect(modal).toHaveCount(0);await expect(sample.getByText('包内已接受选择：1',{exact:true})).toBeVisible();await expect(entry).toBeFocused();
 }
 return {status:0,capabilities:'0.4.1 retained drafts, owned portals/keyboard, rapid modal focus/return, public ref/layout, field/scroll, Select and stable target exit'};
}
