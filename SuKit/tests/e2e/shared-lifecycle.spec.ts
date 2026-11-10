import path from 'node:path';
import {test,expect,type Locator,type Page} from '@playwright/test';

test.use({locale:'zh-CN',timezoneId:'Asia/Singapore',contextOptions:{reducedMotion:'no-preference'}});
const fixture=(confirm=false)=>`/@fs/${path.resolve('tests/visual-fixtures/shared-consistency.html').replaceAll('\\','/')}?${confirm?'confirm':''}`;
async function settled(panel:Locator){await panel.evaluate(async node=>{await Promise.all(node.getAnimations().map(animation=>animation.finished.catch(()=>{})));});}
async function unlocked(page:Page){await expect(page.locator('body')).not.toHaveCSS('pointer-events','none');await expect(page.locator('#root')).not.toHaveAttribute('aria-hidden','true');await page.getByRole('textbox',{name:'组合单行字段',exact:true}).fill('关闭后页面可编辑');}

for(const kind of ['select','popover'] as const)test(`retained folding closes its live ${kind}, preserves nodes/drafts and never revives a stale popup`,async({page})=>{
 await page.goto(fixture());const toggle=page.getByRole('button',{name:'保留子树的折叠',exact:true});await toggle.click();
 const draft=page.getByRole('textbox',{name:'折叠草稿',exact:true});await draft.fill('未提交的折叠草稿');const original=await draft.elementHandle();
 await page.evaluate(()=>window.consistency.rejectChild(true));
 if(kind==='select'){await page.getByRole('combobox',{name:'折叠选择',exact:true}).click();await expect(page.getByRole('option',{name:'选项 1',exact:true})).toBeFocused();}
 else{await page.getByRole('button',{name:'打开折叠浮层',exact:true}).click();await page.getByRole('textbox',{name:'折叠浮层字段',exact:true}).fill('保留浮层草稿');}
 await page.evaluate(()=>window.consistency.fold(false));
 // Input is sent to the actual focused surface, including the real exit window.
 if(kind==='select'){await page.keyboard.press('ArrowDown');await page.keyboard.press('Enter');}
 else await page.keyboard.type('x');
 await expect(page.getByRole('listbox')).toHaveCount(0);await expect(page.getByRole('dialog',{name:'折叠浮层',exact:true})).toHaveCount(0);
 await expect(page.getByText('已接受选项：option-1',{exact:true})).toBeVisible();
 if(kind==='popover')await expect(page.getByText('浮层草稿：保留浮层草稿',{exact:true})).toBeVisible();
 expect(await original!.evaluate(node=>node.isConnected)).toBe(true);
 expect(await page.locator('#retained-form').evaluate(node=>Object.fromEntries(new FormData(node as HTMLFormElement)))).toEqual({draft:'未提交的折叠草稿','retained-choice':'option-1'});
 await page.evaluate(()=>window.dispatchEvent(new Event('consistency-child')));
 await page.evaluate(()=>window.consistency.fold(true));await expect(draft).toHaveValue('未提交的折叠草稿');await expect(page.getByRole('listbox')).toHaveCount(0);await expect(page.getByRole('dialog',{name:'折叠浮层',exact:true})).toHaveCount(0);
 await expect(page.locator('#retained-form').getByText('内部异步已更新',{exact:true})).toBeVisible();
 if(kind==='popover'){await page.getByRole('button',{name:'打开折叠浮层',exact:true}).click();await expect(page.getByRole('textbox',{name:'折叠浮层字段',exact:true})).toHaveValue('保留浮层草稿');await page.keyboard.press('Escape');await page.evaluate(()=>window.consistency.fold(false));}
 await unlocked(page);
});

for(const confirm of [false,true]){
 test(`trusted keyboard entry reopens an exiting modal with internal focus and final B return / confirm=${confirm}`,async({page})=>{
  await page.goto(fixture(confirm));const trigger=page.getByRole('button',{name:'打开 B',exact:true,includeHidden:true});await trigger.click();const panel=page.getByRole(confirm?'alertdialog':'dialog',{name:confirm?'确认 B':'详情 B',exact:true,includeHidden:true});await settled(panel);
  const original=await panel.elementHandle();
  const click=await trigger.evaluateHandle((button,panel)=>{
   const observed:{trusted?:boolean;connected?:boolean;state?:string|null;inert?:boolean;exiting?:boolean}={};
   const observeClick=(event:Event)=>Object.assign(observed,{trusted:event.isTrusted,connected:panel!.isConnected,state:panel!.getAttribute('data-state'),inert:panel!.hasAttribute('inert'),exiting:panel!.getAnimations().some(animation=>animation.playState==='running')});
   button.addEventListener('click',observeClick,{capture:true,once:true});
   let resolveClosed!:()=>void;const closed=new Promise<void>(resolve=>{resolveClosed=resolve;});
   // Focus the real entry in the closing commit's browser callback. No attribute
   // polling or locator focus round trip consumes the natural exit window.
   const observer=new MutationObserver(()=>{
    if(panel!.getAttribute('data-state')!=='closed')return;
    observer.disconnect();button.focus();resolveClosed();
   });
   observer.observe(panel!,{attributes:true,attributeFilter:['data-state']});
   return {observed,closed,cleanup:()=>{observer.disconnect();button.removeEventListener('click',observeClick,true);}};
  },original);
  try{
   await click.evaluate(async({closed})=>{window.consistency.close();await closed;});await page.keyboard.press('Enter');
   expect(await click.evaluate(({observed})=>observed)).toEqual({trusted:true,connected:true,state:'closed',inert:true,exiting:true});
   await expect(panel).toHaveAttribute('data-state','open');expect(await panel.evaluate((node,old)=>node===old,original)).toBe(true);
   await settled(panel);await expect.poll(()=>panel.evaluate(node=>node.contains(node.ownerDocument.activeElement))).toBe(true);
   await expect(panel.getByRole('button',{name:confirm?'取消':'关闭弹窗',exact:true})).toBeFocused();
   await page.keyboard.press('Escape');await expect(panel).toHaveCount(0);await expect(trigger).toBeFocused();await unlocked(page);
  }finally{await click.evaluate(({cleanup})=>cleanup());await click.dispose();await original!.dispose();}
 });
 test(`unhandled or refused activation expires and a new external focus wins before the opening commit / controlled exit completion / confirm=${confirm}`,async({page})=>{
  for(const mode of ['unhandled','refused','external'] as const){
   await page.goto(fixture(confirm));const trigger=page.getByRole('button',{name:'打开 B',exact:true,includeHidden:true});await trigger.click();const panel=page.getByRole(confirm?'alertdialog':'dialog',{name:confirm?'确认 B':'详情 B',exact:true,includeHidden:true});await settled(panel);const original=await panel.elementHandle();
   const outside=page.getByRole('textbox',{name:'组合单行字段',exact:true,includeHidden:true});
   const entry=mode==='unhandled'?page.getByRole('button',{name:'保留子树的折叠',exact:true,includeHidden:true}):trigger;
   if(mode==='refused')await page.evaluate(()=>window.consistency.rejectOpening(true));
   if(mode==='external')await trigger.evaluate((button,field)=>{button.addEventListener('click',()=>field!.focus(),{once:true});},await outside.elementHandle());
   // Only this negative scenario controls exit completion. The observer pauses
   // the actual old surface as soon as it closes, before any protocol round trip
   // can consume its natural exit window. Task-boundary activation expiry stays
   // real; the separate trusted-keyboard test above retains natural animation.
   const exit=await original!.evaluateHandle(node=>{
    const animations:Animation[]=[];
    const observer=new MutationObserver(()=>{
     if(node.getAttribute('data-state')!=='closed')return;
     animations.push(...node.getAnimations());for(const animation of animations)animation.pause();observer.disconnect();
    });
    observer.observe(node,{attributes:true,attributeFilter:['data-state']});
    return {animations,observer};
   });
   const release=()=>exit.evaluate(({animations,observer})=>{observer.disconnect();for(const animation of animations)if(animation.playState==='paused')animation.play();});
   try{
    const click=await entry.evaluateHandle((button,node)=>{
     const observed:{trusted?:boolean;connected?:boolean;state?:string|null;inert?:boolean;paused?:boolean}={};
     button.addEventListener('click',event=>Object.assign(observed,{trusted:event.isTrusted,connected:node!.isConnected,state:node!.getAttribute('data-state'),inert:node!.hasAttribute('inert'),paused:node!.getAnimations().some(animation=>animation.playState==='paused')}),{capture:true,once:true});
     return observed;
    },original);
    await page.evaluate(()=>window.consistency.close());
    await expect.poll(()=>exit.evaluate(({animations})=>animations.length)).toBeGreaterThan(0);
    await entry.focus();await page.keyboard.press('Enter');
    expect(await click.jsonValue()).toEqual({trusted:true,connected:true,state:'closed',inert:true,paused:true});await click.dispose();
    if(mode!=='external'){
     if(mode==='refused')await page.evaluate(()=>window.consistency.rejectOpening(false));
     // A real new task expires activation independently of animation completion.
     await page.evaluate(()=>new Promise<void>(resolve=>setTimeout(resolve,0)));
     expect(await original!.evaluate(node=>{const observed={connected:node.isConnected,state:node.getAttribute('data-state'),inert:node.hasAttribute('inert'),paused:node.getAnimations().some(animation=>animation.playState==='paused')};window.consistency.open('B');return observed;})).toEqual({connected:true,state:'closed',inert:true,paused:true});
    }
    await expect(panel).toHaveAttribute('data-state','open');
    expect(await panel.evaluate((node,old)=>node===old,original)).toBe(true);
    await release();await settled(panel);await expect(mode==='external'?outside:entry).toBeFocused();
    // The final close is natural again, including unmount and focus protection.
    await page.evaluate(()=>window.consistency.close());await expect(panel).toHaveCount(0);await expect(mode==='external'?outside:entry).toBeFocused();
   }finally{await release();await exit.dispose();}
  }
 });
 for(const kind of ['select','popover'] as const)test(`accepted modal close stops its live ${kind} during exit / confirm=${confirm}`,async({page})=>{
  await page.goto(fixture(confirm));await page.getByRole('button',{name:'打开 B',exact:true}).click();const panel=page.getByRole(confirm?'alertdialog':'dialog',{name:confirm?'确认 B':'详情 B',exact:true});await settled(panel);
  if(kind==='select')await panel.getByRole('combobox',{name:'弹层长列表',exact:true}).click();
  else{await panel.getByRole('button',{name:'打开内层编辑',exact:true}).click();await page.getByRole('textbox',{name:'内层字段',exact:true}).fill('退出前草稿');}
  await page.evaluate(()=>window.consistency.close());
  if(kind==='select'){await page.keyboard.press('ArrowDown');await page.keyboard.press('Enter');}
  else await page.keyboard.type('x');
  await expect(page.getByText('已接受选项：option-1',{exact:true})).toBeVisible();
  if(kind==='popover')await expect(page.getByText('浮层草稿：退出前草稿',{exact:true})).toBeVisible();
  await expect(panel).toHaveCount(0);await expect(page.getByRole('listbox')).toHaveCount(0);await expect(page.getByRole('dialog',{name:'内层编辑',exact:true})).toHaveCount(0);await expect(page.getByRole('button',{name:'打开 B',exact:true})).toBeFocused();await unlocked(page);
 });
 for(const target of ['B','A'])test(`rapid reopen from B restores internal focus and the real final return target ${target} / confirm=${confirm}`,async({page})=>{
  await page.goto(fixture(confirm));const trigger=page.getByRole('button',{name:'打开 B',exact:true});await trigger.click();const panel=page.getByRole(confirm?'alertdialog':'dialog',{name:confirm?'确认 B':'详情 B',exact:true});await settled(panel);
  await page.evaluate(target=>{window.consistency.close();setTimeout(()=>window.consistency.open(target),30);},target);
  const reopened=page.getByRole(confirm?'alertdialog':'dialog',{name:`${confirm?'确认':'详情'} ${target}`,exact:true});await settled(reopened);
  await expect.poll(()=>reopened.evaluate(node=>node.contains(node.ownerDocument.activeElement))).toBe(true);
  if(confirm)await expect(reopened.getByRole('button',{name:'取消',exact:true})).toBeFocused();
  await page.keyboard.press('Escape');await expect(reopened).toHaveCount(0);await expect(trigger).toBeFocused();await unlocked(page);
 });
 test(`refused parent close keeps child input valid; closing a child modal preserves its parent / confirm=${confirm}`,async({page})=>{
  await page.goto(fixture(confirm));await page.getByRole('button',{name:'打开 B',exact:true}).click();const panel=page.getByRole(confirm?'alertdialog':'dialog',{name:confirm?'确认 B':'详情 B',exact:true});await settled(panel);
  await page.evaluate(()=>window.consistency.reject(true));await panel.getByRole('button',{name:'打开内层编辑',exact:true}).click();const input=page.getByRole('textbox',{name:'内层字段',exact:true});await input.fill('父层拒绝前');
  // The parent receives a real public close request, while its child still owns focus.
  await page.evaluate(()=>window.consistency.requestClose());
  await page.keyboard.type('仍可输入');await expect(input).toHaveValue('父层拒绝前仍可输入');await page.keyboard.press('Escape');await expect(page.getByRole('dialog',{name:'内层编辑',exact:true})).toHaveCount(0);
  await panel.getByRole('button',{name:'打开嵌套模态',exact:true}).click();const child=page.getByRole('dialog',{name:'存活子模态',exact:true});await child.getByRole('textbox',{name:'子模态字段',exact:true}).fill('子层');await page.keyboard.press('Escape');await expect(child).toHaveCount(0);await expect(panel.getByRole('button',{name:'打开嵌套模态',exact:true})).toBeFocused();await expect(panel).toHaveAttribute('data-state','open');
  await page.evaluate(()=>window.consistency.close());await expect(panel).toHaveCount(0);await unlocked(page);
 });
 test(`reopen respects reduced motion, a new real entry and invalid return targets / confirm=${confirm}`,async({page})=>{
  await page.goto(fixture(confirm));
  for(const state of ['disabled','removed','hidden'] as const){
   await page.evaluate(()=>window.consistency.entrance('normal'));await page.getByRole('button',{name:'打开 B',exact:true}).click();const panel=page.getByRole(confirm?'alertdialog':'dialog',{name:confirm?'确认 B':'详情 B',exact:true});await settled(panel);
   await page.evaluate(state=>{window.consistency.entrance(state);window.consistency.close();setTimeout(()=>window.consistency.open('B'),30);},state);
   await settled(panel);await expect.poll(()=>panel.evaluate(node=>node.contains(node.ownerDocument.activeElement))).toBe(true);await page.keyboard.press('Escape');await expect(panel).toHaveCount(0);await expect(page.getByRole('button',{name:'打开 A',exact:true})).toBeFocused();
  }
  await page.emulateMedia({reducedMotion:'reduce'});await page.evaluate(()=>window.consistency.entrance('normal'));await page.getByRole('button',{name:'打开 B',exact:true}).click();await page.keyboard.press('Escape');await expect(page.getByRole(confirm?'alertdialog':'dialog')).toHaveCount(0);await expect(page.getByRole('button',{name:'打开 B',exact:true})).toBeFocused();
  await page.getByRole('button',{name:'打开 A',exact:true}).click();await page.keyboard.press('Escape');await expect(page.getByRole(confirm?'alertdialog':'dialog')).toHaveCount(0);await expect(page.getByRole('button',{name:'打开 A',exact:true})).toBeFocused();await unlocked(page);
 });
 test(`reversal and final exit preserve a valid external focus already chosen by the caller / confirm=${confirm}`,async({page})=>{
  await page.goto(fixture(confirm));await page.getByRole('button',{name:'打开 B',exact:true}).click();const panel=page.getByRole(confirm?'alertdialog':'dialog',{name:confirm?'确认 B':'详情 B',exact:true});await settled(panel);
  await page.evaluate(()=>window.consistency.close());const outside=page.getByRole('textbox',{name:'组合单行字段',exact:true,includeHidden:true});await outside.focus();await page.evaluate(()=>window.consistency.open('B'));await settled(panel);await expect(outside).toBeFocused();
  await page.evaluate(()=>window.consistency.close());await expect(panel).toHaveCount(0);await expect(outside).toBeFocused();await page.keyboard.press('Home');await page.keyboard.type('继续外部编辑');await expect(outside).toHaveValue('继续外部编辑可编辑');await unlocked(page);
 });
}

test('a refused folding request keeps its open Select keyboard selection valid',async({page})=>{
 await page.goto(fixture());await page.getByRole('button',{name:'保留子树的折叠',exact:true}).click();await page.evaluate(()=>window.consistency.reject(true));await page.getByRole('combobox',{name:'折叠选择',exact:true}).click();await page.evaluate(()=>window.consistency.requestFold());await expect(page.locator('#retained-form').getByRole('button',{name:'保留子树的折叠',exact:true,includeHidden:true})).toHaveAttribute('aria-expanded','true');await page.keyboard.press('ArrowDown');await expect(page.getByRole('option',{name:'选项 2',exact:true})).toBeFocused();await page.keyboard.press('Enter');await expect(page.getByText('已接受选项：option-2',{exact:true})).toBeVisible();
});

test('retained hidden Select still accepts native form.reset without reviving its popup',async({page})=>{
 await page.goto(fixture());const toggle=page.getByRole('button',{name:'保留子树的折叠',exact:true});await toggle.click();await page.getByRole('combobox',{name:'折叠选择',exact:true}).click();await page.keyboard.press('ArrowDown');await expect(page.getByRole('option',{name:'选项 2',exact:true})).toBeFocused();await page.keyboard.press('Enter');await expect(page.getByText('已接受选项：option-2',{exact:true})).toBeVisible();
 await page.evaluate(()=>window.consistency.fold(false));await page.locator('#retained-form').evaluate(node=>(node as HTMLFormElement).reset());await expect(page.getByText('已接受选项：option-1',{exact:true})).toBeVisible();expect(await page.locator('#retained-form').evaluate(node=>new FormData(node as HTMLFormElement).get('retained-choice'))).toBe('option-1');await toggle.click();await expect(page.getByRole('combobox',{name:'折叠选择',exact:true})).toHaveText('选项 1');await expect(page.getByRole('listbox')).toHaveCount(0);
});

test('folding only affects its owned portals and preserves a sibling popup and outside focus',async({page})=>{
 await page.goto(fixture());await page.evaluate(()=>window.consistency.fold(true));await page.getByRole('button',{name:'打开独立浮层',exact:true}).click();const input=page.getByRole('textbox',{name:'独立浮层字段',exact:true});await input.fill('独立区域');await page.evaluate(()=>window.consistency.fold(false));await page.keyboard.type('继续');await expect(input).toHaveValue('独立区域继续');await expect(input).toBeFocused();
});

for(const kind of ['combobox','dropdown','context'] as const)test(`folding releases its ${kind} portal and keyboard action without changing accepted business state`,async({page})=>{
 await page.goto(fixture());const toggle=page.getByRole('button',{name:'保留子树的折叠',exact:true,includeHidden:true});await toggle.click();
 if(kind==='combobox'){await page.getByRole('combobox',{name:'所属搜索选择',exact:true}).fill('选项');await page.keyboard.press('ArrowDown');}
 else if(kind==='dropdown'){await page.getByRole('button',{name:'所属动作菜单',exact:true}).click();await page.keyboard.press('ArrowDown');}
 else{await page.getByRole('button',{name:'所属右键区域',exact:true}).click({button:'right'});await page.keyboard.press('ArrowDown');}
 await expect(page.getByRole(kind==='combobox'?'listbox':'menu')).toBeVisible();await page.evaluate(()=>window.consistency.fold(false));
 // The fixture requests a React update; its return is not the accepted close.
 // Observe the parent commit, without waiting for the child Portal to disappear.
 await expect(toggle).toHaveAttribute('aria-expanded','false');await page.keyboard.press('Enter');
 await expect(page.getByRole('menu')).toHaveCount(0);await expect(page.getByRole('listbox')).toHaveCount(0);await expect(page.getByText('执行次数：0',{exact:true})).toBeVisible();await expect(page.getByText('已接受选项：option-1',{exact:true})).toBeVisible();await unlocked(page);
});

test('Select and TextArea share the forced-colors native scrollbar policy',async({page})=>{
 await page.goto(fixture());await page.emulateMedia({forcedColors:'active'});await page.getByRole('combobox',{name:'独立长列表',exact:true}).click();const viewport=page.locator('.ui-select-viewport');await expect(viewport).toHaveCSS('scrollbar-width','thin');await expect(viewport).toHaveCSS('scrollbar-color','auto');await expect(page.getByRole('textbox',{name:'组合多行字段',exact:true,includeHidden:true})).toHaveCSS('scrollbar-width','thin');await page.keyboard.press('End');await expect(page.getByRole('option',{name:'选项 60',exact:true})).toBeFocused();await page.keyboard.press('Enter');await expect(page.getByRole('combobox',{name:'独立长列表',exact:true})).toHaveText('选项 60');
});
