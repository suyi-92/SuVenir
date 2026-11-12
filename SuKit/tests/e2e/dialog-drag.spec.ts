import {test,expect,type Locator,type Page} from '@playwright/test';
import path from 'node:path';

test.use({contextOptions:{reducedMotion:'no-preference'}});

async function bounds(element:Locator){
 const box=await element.boundingBox();expect(box).not.toBeNull();return box!;
}

async function settle(dialog:Locator){
 // Measure the completed, real entrance rather than disabling its animation.
 await dialog.evaluate(async element=>{await Promise.all(element.getAnimations().map(animation=>animation.finished.catch(()=>{})));});
}

async function openCreate(page:Page){
 const trigger=page.locator('.ui-page-header').getByRole('button',{name:'新建项目',exact:true});
 await trigger.click();
 const dialog=page.getByRole('dialog',{name:'新建项目',exact:true});
 await expect(dialog.getByLabel('项目名称',{exact:true})).toBeFocused();
 await settle(dialog);
 return {dialog,trigger};
}

async function dragHeader(page:Page,dialog:Locator,dx:number,dy:number){
 const header=await bounds(dialog.locator('header').first());
 const x=header.x+Math.min(80,header.width/3),y=header.y+Math.min(30,header.height/2);
 const draggable=await dialog.getAttribute('data-draggable')==='true';
 await page.mouse.move(x,y);if(draggable)await expect(dialog.locator('header').first()).toHaveCSS('cursor','default');await page.mouse.down();
 await page.mouse.move(x+dx,y+dy,{steps:8});if(draggable)await expect(dialog.locator('header').first()).toHaveCSS('cursor','default');await page.mouse.up();
}

async function expectInsideViewport(page:Page,dialog:Locator){
 await expect.poll(async()=>{
  const box=await bounds(dialog),viewport=page.viewportSize()!;
  return Math.min(box.x,box.y,viewport.width-box.x-box.width,viewport.height-box.y-box.height);
 }).toBeGreaterThanOrEqual(-1);
}

async function expectPosition(dialog:Locator,position:{x:number;y:number}){
 await expect.poll(async()=>{
  const box=await bounds(dialog);return Math.max(Math.abs(box.x-position.x),Math.abs(box.y-position.y));
 }).toBeLessThan(1);
}

for(const theme of ['light','dark'] as const){
 test.describe(`default draggable dialog / ${theme}`,()=>{
  test.beforeEach(async({page})=>{
   await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);
   await page.goto('/');
  });

  test('title dragging moves the panel while preserving the form draft and focused input',async({page})=>{
   const {dialog}=await openCreate(page),before=await bounds(dialog);
   await expect(dialog).toHaveAttribute('data-draggable','true');
   const name=dialog.getByLabel('项目名称',{exact:true}),description=dialog.getByLabel('描述（可选）',{exact:true});
   await name.fill('拖动草稿');await description.fill('移动弹窗后仍保留的说明');await name.click();
   await dragHeader(page,dialog,120,65);
   await expectPosition(dialog,{x:before.x+120,y:before.y+65});
   await expectInsideViewport(page,dialog);await expect(name).toBeFocused();
   await page.keyboard.press('End');await page.keyboard.type('保持');
   await expect(name).toHaveValue('拖动草稿保持');await expect(description).toHaveValue('移动弹窗后仍保留的说明');
   // Validation and its keyboard focus still work after the panel has moved.
   await name.fill('');await dialog.getByRole('button',{name:'新建项目',exact:true}).click();
   await expect(name).toBeFocused();await expect(dialog.getByText('请输入项目名称。',{exact:true})).toBeVisible();
   await expectInsideViewport(page,dialog);
  });

  test('dragging text fields does not move the dialog or interfere with its close button',async({page})=>{
   const {dialog,trigger}=await openCreate(page),before=await bounds(dialog);
   for(const field of [dialog.getByLabel('项目名称',{exact:true}),dialog.getByLabel('描述（可选）',{exact:true})]){
    await field.fill('字段内容可以选择');const box=await bounds(field);
    await page.mouse.move(box.x+15,box.y+15);await page.mouse.down();
    await page.mouse.move(box.x+Math.min(180,box.width-15),box.y+15,{steps:6});await page.mouse.up();
    await expectPosition(dialog,before);await expect(field).toHaveValue('字段内容可以选择');
   }
   await dialog.getByRole('button',{name:'关闭弹窗',exact:true}).click();
   await expect(dialog).toHaveCount(0);await expect(trigger).toBeFocused();
  });

  test('all four drag limits and viewport shrinking keep the title and actions reachable',async({page})=>{
   const {dialog}=await openCreate(page),before=await bounds(dialog);
   await dialog.getByLabel('项目名称',{exact:true}).fill('边界限制草稿');
   for(const [dx,dy] of [[-5000,-5000],[5000,-5000],[5000,5000],[-5000,5000]]){
    await dragHeader(page,dialog,dx,dy);await expectInsideViewport(page,dialog);
    const moved=await bounds(dialog);
    if(dx<0)expect(moved.x).toBeLessThan(before.x-40);else expect(moved.x).toBeGreaterThan(before.x+40);
    if(dy<0)expect(moved.y).toBeLessThan(before.y-40);else expect(moved.y).toBeGreaterThan(before.y+40);
   }
   await dragHeader(page,dialog,5000,5000);await expectInsideViewport(page,dialog);
   await page.setViewportSize({width:960,height:680});await expectInsideViewport(page,dialog);
   await expect(dialog.getByRole('heading',{name:'新建项目',exact:true})).toBeInViewport();
   await expect(dialog.getByRole('button',{name:'关闭弹窗',exact:true})).toBeInViewport();
   await expect(dialog.getByRole('button',{name:'新建项目',exact:true})).toBeInViewport();
   await expect(dialog.getByLabel('项目名称',{exact:true})).toHaveValue('边界限制草稿');
  });

  test('a real double click on the moved title recenters the dialog without clearing its draft',async({page})=>{
   const {dialog}=await openCreate(page),center=await bounds(dialog);
   const name=dialog.getByLabel('项目名称',{exact:true});await name.fill('双击居中草稿');
   await dragHeader(page,dialog,130,60);await expectPosition(dialog,{x:center.x+130,y:center.y+60});
   await dialog.getByRole('heading',{name:'新建项目',exact:true}).dblclick();
   await expectPosition(dialog,center);await expect(name).toHaveValue('双击居中草稿');await expect(name).toBeFocused();
  });

  test('Escape during a held drag cancels its tail events before a new opening',async({page})=>{
   const {dialog,trigger}=await openCreate(page),center=await bounds(dialog);
   await dialog.getByLabel('项目名称',{exact:true}).fill('旧拖动会话');
   const header=await bounds(dialog.locator('header').first()),x=header.x+80,y=header.y+30;
   await page.mouse.move(x,y);await page.mouse.down();
   try{
    await page.mouse.move(x+100,y+50,{steps:6});await expectPosition(dialog,{x:center.x+100,y:center.y+50});
    await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);await expect(trigger).toBeFocused();
    // Reopen through the focused real trigger while the old pointer is still
    // held, so its final move/up can expose a stale document drag listener.
    await page.keyboard.press('Enter');await expect(dialog).toBeVisible();await settle(dialog);
    await expectPosition(dialog,center);await expect(dialog.getByLabel('项目名称',{exact:true})).toBeFocused();
    await expect(dialog.getByLabel('项目名称',{exact:true})).toHaveValue('');
    await page.mouse.move(x+230,y+120,{steps:6});await expectPosition(dialog,center);
   }finally{await page.mouse.up();}
   await page.mouse.move(x+300,y+150,{steps:4});await expectPosition(dialog,center);
   const name=dialog.getByLabel('项目名称',{exact:true});await expect(name).toBeFocused();await name.fill('新会话仍可编辑');
   await expect(name).toHaveValue('新会话仍可编辑');await dialog.getByRole('button',{name:'关闭弹窗',exact:true}).click();
   await expect(dialog).toHaveCount(0);await expect(trigger).toBeFocused();
  });

  test('reopening recenters the dialog and the existing side detail does not become draggable',async({page})=>{
   const {dialog,trigger}=await openCreate(page),center=await bounds(dialog);
   await dialog.getByLabel('项目名称',{exact:true}).fill('尚未保存');
   await dragHeader(page,dialog,-110,70);await expectPosition(dialog,{x:center.x-110,y:center.y+70});
   await dialog.getByRole('button',{name:'取消',exact:true}).click();
   await expect(dialog).toHaveCount(0);await expect(trigger).toBeFocused();
   await trigger.click();await expect(dialog).toBeVisible();await settle(dialog);
   await expectPosition(dialog,center);await expect(dialog.getByLabel('项目名称',{exact:true})).toBeFocused();
   await expect(dialog.getByLabel('项目名称',{exact:true})).toHaveValue('');
   await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);await expect(trigger).toBeFocused();
   const detailTrigger=page.getByRole('button',{name:'Desktop Studio',exact:true});await detailTrigger.click();
   const detail=page.getByRole('dialog');await expect(detail).toBeVisible();await settle(detail);
   await expect(detail).not.toHaveAttribute('data-draggable');
   const side=await bounds(detail);await dragHeader(page,detail,-100,80);await expectPosition(detail,side);
   await page.keyboard.press('Escape');await expect(detail).toHaveCount(0);await expect(detailTrigger).toBeFocused();
  });

  test('an explicit false keeps the dialog fixed when its title is dragged',async({page})=>{
   await page.goto(`/@fs/${path.resolve('tests/visual-fixtures/log-view.html').replaceAll('\\','/')}?dialog`);
   const trigger=page.getByRole('button',{name:'打开日志弹窗',exact:true});await trigger.click();
   const dialog=page.getByRole('dialog',{name:'日志组合弹窗',exact:true});await expect(dialog).toBeVisible();await settle(dialog);
   await expect(dialog).not.toHaveAttribute('data-draggable');
   const before=await bounds(dialog);await dragHeader(page,dialog,120,65);await expectPosition(dialog,before);
   await dialog.getByRole('button',{name:'关闭弹窗',exact:true}).click();
   await expect(dialog).toHaveCount(0);await expect(trigger).toBeFocused();
  });
 });
}


test('native drag hint belongs only to the title text and cannot be inherited by the close action',async({page})=>{
 await page.goto('/');const {dialog}=await openCreate(page);
 const close=dialog.getByRole('button',{name:'关闭弹窗',exact:true});
 expect(await close.evaluate(element=>element.closest('[title]')?.getAttribute('title')??'')).toBe('');
 const heading=dialog.getByRole('heading',{name:'新建项目',exact:true});
 expect(await heading.evaluate(element=>element.closest('[title]')?.getAttribute('title')??'')).toBe('拖动标题移动弹窗，双击标题居中');
 await close.click();await expect(dialog).toHaveCount(0);
});
