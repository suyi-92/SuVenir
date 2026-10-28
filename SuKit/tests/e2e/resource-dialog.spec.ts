import {test,expect,type Locator,type Page} from '@playwright/test';

test.use({contextOptions:{reducedMotion:'no-preference'}});

type ExitSample={state:string|null;height:number;width:number;formHeight:number;title:string;footer:string;values:string[];toasts:string[]};
declare global {interface Window {resourceDialogExit?:{baseline:ExitSample;samples:ExitSample[]}}}
const workspace=(page:Page)=>page.getByTestId('integrated-workspace');
const editor=(page:Page)=>page.getByRole('dialog',{name:/^(添加|编辑)资源$/});

async function createProject(page:Page){
 await page.goto('/');
 await page.locator('.ui-page-header').getByRole('button',{name:'新建项目',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'新建项目',exact:true});
 await dialog.getByLabel('项目名称',{exact:true}).fill('弹窗退出验证');
 await dialog.getByRole('button',{name:'新建项目',exact:true}).click();
 await expect(dialog).toHaveCount(0);await expect(workspace(page)).toBeVisible();
}

async function recordExit(dialog:Locator){
 // Read layout dimensions rather than the animated transform. Observe the
 // first closed commit as well as every rendered frame of the real animation.
 await dialog.evaluate(async element=>{await Promise.all(element.getAnimations().map(animation=>animation.finished.catch(()=>{})));});
 await dialog.evaluate(element=>{
  const panel=element as HTMLElement;
  const sample=():ExitSample=>({state:panel.getAttribute('data-state'),height:panel.offsetHeight,width:panel.offsetWidth,formHeight:panel.querySelector('form')?.offsetHeight??0,title:panel.querySelector('h2')?.textContent??'',footer:panel.querySelector('footer')?.textContent??'',values:Array.from(panel.querySelectorAll<HTMLInputElement|HTMLTextAreaElement>('input,textarea'),field=>field.value),toasts:Array.from(panel.querySelectorAll('.ui-toast-message'),toast=>toast.textContent??'')});
  const recording={baseline:sample(),samples:[] as ExitSample[]};window.resourceDialogExit=recording;
  const observer=new MutationObserver(()=>{if(panel.isConnected)recording.samples.push(sample());});
  observer.observe(panel,{attributes:true,attributeFilter:['data-state'],childList:true,subtree:true});
  const tick=()=>{if(!panel.isConnected){observer.disconnect();return;}recording.samples.push(sample());requestAnimationFrame(tick);};
  requestAnimationFrame(tick);
 });
}

async function expectStableExit(page:Page,dialog:Locator,newToast?:string){
 await expect(dialog).toHaveCount(0);
 const recording=await page.evaluate(()=>window.resourceDialogExit!);
 const closed=recording.samples.filter(sample=>sample.state==='closed');
 expect(closed.length,'the real exit animation produced a closed frame').toBeGreaterThan(0);
 for(const sample of closed){
  // Saving adds a real success notification. It may grow the panel while the
  // form stays intact; cancellation has no new content and keeps exact bounds.
  if(newToast&&sample.toasts.includes(newToast)){
   expect(sample.height).toBeGreaterThanOrEqual(recording.baseline.height);
   expect(sample.toasts).toEqual([...recording.baseline.toasts,newToast]);
   expect({...sample,state:'open',height:recording.baseline.height,toasts:recording.baseline.toasts}).toEqual(recording.baseline);
  }else expect({...sample,state:'open'}).toEqual(recording.baseline);
 }
 if(newToast)await expect(page.locator('.ui-toast-message').filter({hasText:newToast})).toBeVisible();
 await expect(page.locator('.ui-dialog-overlay')).toHaveCount(0);
 await expect(page.locator('body')).not.toHaveCSS('pointer-events','none');
}

for(const theme of ['light','dark'] as const)for(const viewport of [{width:1280,height:880},{width:960,height:680}]){
 for(const close of ['cross','cancel','escape'] as const)test(`resource create retains form throughout ${close} exit / ${theme} / ${viewport.width}`,async({page})=>{
  await page.setViewportSize(viewport);await page.addInitScript(value=>localStorage.setItem('mono-theme',value),theme);
  await createProject(page);
  const trigger=workspace(page).getByRole('button',{name:'添加资源',exact:true}).first();await trigger.click();
  const dialog=editor(page);await expect(dialog.getByLabel('资源名称',{exact:true})).toBeFocused();
  await dialog.getByLabel('资源名称',{exact:true}).fill('未保存的资源');
  await dialog.getByLabel('文本内容',{exact:true}).fill('退出动画期间保持完整内容。');
  await recordExit(dialog);
  if(close==='cross')await dialog.getByRole('button',{name:'关闭弹窗',exact:true}).click();
  else if(close==='cancel')await dialog.getByRole('button',{name:'取消',exact:true}).click();
  else await page.keyboard.press('Escape');
  await expectStableExit(page,dialog);await expect(trigger).toBeFocused();
  await trigger.click();await expect(dialog.getByLabel('资源名称',{exact:true})).toHaveValue('');
  await expect(dialog.getByLabel('文本内容',{exact:true})).toHaveValue('');
  await expect(dialog.getByLabel('资源名称',{exact:true})).toBeFocused();
 });
 test(`resource editing retains title and draft on exit, reopens saved data / ${theme} / ${viewport.width}`,async({page})=>{
  await page.setViewportSize(viewport);await page.addInitScript(value=>localStorage.setItem('mono-theme',value),theme);
  await createProject(page);await workspace(page).getByRole('button',{name:'加入内置资源',exact:true}).click();
  await workspace(page).getByRole('button',{name:'项目说明.txt',exact:true}).click();
  const trigger=workspace(page).getByRole('button',{name:'编辑资源',exact:true});await trigger.click();
  const dialog=editor(page);await dialog.getByLabel('资源名称',{exact:true}).fill('没有保存的改名');await recordExit(dialog);
  await dialog.getByRole('button',{name:'关闭弹窗',exact:true}).click();await expectStableExit(page,dialog);
  await expect(trigger).toBeFocused();await trigger.click();await expect(dialog.getByLabel('资源名称',{exact:true})).toHaveValue('项目说明.txt');
  await dialog.getByLabel('资源名称',{exact:true}).fill('保存后的说明.txt');await recordExit(dialog);
  await dialog.getByRole('button',{name:'保存资源',exact:true}).click();await expectStableExit(page,dialog,'资源已更新。');
  await expect(workspace(page).getByRole('heading',{name:'保存后的说明.txt',exact:true})).toBeVisible();
  await trigger.click();await expect(dialog.getByLabel('资源名称',{exact:true})).toHaveValue('保存后的说明.txt');
  await dialog.getByRole('button',{name:'取消',exact:true}).click();await expect(dialog).toHaveCount(0);
  await workspace(page).getByRole('button',{name:'添加资源',exact:true}).first().click();
  await expect(dialog).toHaveAccessibleName('添加资源');await expect(dialog.getByLabel('资源名称',{exact:true})).toHaveValue('');
 });
}
