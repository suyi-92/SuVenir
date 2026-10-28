import {expect,test,type Page} from '@playwright/test';

async function noSelection(page:Page){
 await expect(page.getByText(/^已选 \d+ 项$/)).toHaveCount(0);
 await expect(page.locator('tbody [role="checkbox"][aria-checked="true"]')).toHaveCount(0);
}

const records=Array.from({length:23},(_,index)=>{
 const n=23-index;
 return {id:`columns-${n}`,name:`项目${n}`,description:`列回归记录 ID ${n}`,kind:n%2?'桌面应用':'效率工具',status:n%5===0?'archived':n%3===0?'draft':'active',updated:`2026-10-${String(n).padStart(2,'0')}`,version:'0.1.0'};
});
const preferences={workspace:'列选择工作区',compact:false,showVersion:true};
const navigate=(page:Page,name:string)=>page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:name==='所有项目'?/^所有项目/:name,exact:name!=='所有项目'}).click();
const picker=(page:Page)=>page.getByRole('dialog',{name:'显示列',exact:true});
const pickerTrigger=(page:Page)=>page.getByRole('button',{name:'显示列',exact:true});
const rowNames=(page:Page)=>page.locator('tbody .ui-item-copy > button');
const row=(page:Page,n:number)=>page.locator('tbody tr').filter({has:page.getByText(`列回归记录 ID ${n}`,{exact:true})});
const pager=(page:Page)=>page.getByRole('navigation',{name:'项目分页',exact:true});
const checked=(page:Page,n:number)=>page.getByRole('checkbox',{name:`选择 项目${n}`,exact:true});
const optionalHeader=(page:Page,name:string)=>page.locator('thead th').filter({hasText:name});
const dateSort=(page:Page)=>page.locator('thead').getByRole('button',{name:/^更新日期，/});
const category=(page:Page,name:string)=>page.getByRole('navigation',{name:'组件分类'}).getByRole('button',{name,exact:true}).click();
async function openPicker(page:Page){await pickerTrigger(page).click();await expect(picker(page)).toBeVisible();}
async function closePicker(page:Page){await picker(page).getByRole('button',{name:'关闭显示列',exact:true}).click();await expect(picker(page)).toHaveCount(0);}
async function noWrites(page:Page){
 expect(await page.evaluate(()=>(window as any).columnWrites)).toEqual([]);
 expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('mono-records-v1')!))).toEqual(records);
 expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('mono-preferences')!))).toEqual(preferences);
}

for(const theme of ['light','dark'] as const){
 test.describe(`project columns and Popover examples / ${theme}`,()=>{
  test.beforeEach(async({page})=>{
   await page.addInitScript(({theme,records,preferences})=>{
    localStorage.setItem('mono-theme',theme);localStorage.setItem('mono-records-v1',JSON.stringify(records));localStorage.setItem('mono-preferences',JSON.stringify(preferences));
    (window as any).columnWrites=[];
    const original=Storage.prototype.setItem;
    Storage.prototype.setItem=function(key,value){
     if(this===localStorage&&(key==='mono-records-v1'||key==='mono-preferences')){
      (window as any).columnWrites.push({key,value});
      if(key==='mono-preferences'&&sessionStorage.getItem('fail-column-preferences'))throw new DOMException('Injected preference failure','QuotaExceededError');
     }
     return original.call(this,key,value);
    };
   },{theme,records,preferences});
   await page.goto('/');
  });

  test('second-page selections, IDs and menus survive continuous column changes and navigation without writes',async({page})=>{
   await pager(page).getByRole('button',{name:'下一页',exact:true}).click();
   const names=records.slice(10,20).map(record=>record.name);
   await checked(page,13).click();await checked(page,12).click();await openPicker(page);
   for(const name of ['状态','类型','更新日期']){
    await picker(page).getByRole('checkbox',{name,exact:true}).click();
    await expect(picker(page)).toHaveAttribute('data-state','open');
    await expect(picker(page).getByRole('checkbox',{name,exact:true})).not.toBeChecked();
    await expect(optionalHeader(page,name)).toHaveCount(0);
   }
   await expect(rowNames(page)).toHaveText(names);await expect(pager(page)).toContainText('第 2 / 3 页');
   await expect(pager(page).getByRole('combobox',{name:'每页数量',exact:true})).toContainText('10 条 / 页');
   await expect(checked(page,13)).toBeChecked();await expect(checked(page,12)).toBeChecked();
   await expect(page.getByText('已选 2 项',{exact:true})).toBeVisible();
   await expect(page.locator('thead').getByRole('button',{name:/^项目名称，/})).toBeVisible();
   await expect(page.getByRole('button',{name:'更多操作：项目13',exact:true})).toBeVisible();
   await expect(optionalHeader(page,'UI 版本')).toBeVisible();
   // Clicking a real name outside the non-modal picker still opens that exact ID.
   await row(page,13).getByRole('button',{name:'项目13',exact:true}).click();
   const detail=page.getByRole('dialog',{name:'项目13',exact:true});
   await expect(detail).toContainText('列回归记录 ID 13');await expect(row(page,13)).toHaveAttribute('aria-current','true');
   await expect(picker(page)).toHaveCount(0);
   await page.keyboard.press('Escape');await expect(detail).toHaveCount(0);await expect(checked(page,13)).toBeChecked();
   await page.getByRole('button',{name:'更多操作：项目12',exact:true}).click();await page.getByRole('menuitem',{name:'查看详情',exact:true}).click();
   await expect(page.getByRole('dialog',{name:'项目12',exact:true})).toContainText('列回归记录 ID 12');
   await page.keyboard.press('Escape');await expect(page.getByRole('dialog')).toHaveCount(0);
   await row(page,13).getByRole('button',{name:'项目13',exact:true}).click({button:'right'});await page.getByRole('menuitem',{name:'查看详情',exact:true}).click();
   await expect(detail).toContainText('列回归记录 ID 13');await page.keyboard.press('Escape');await expect(detail).toHaveCount(0);
   await openPicker(page);const kind=picker(page).getByRole('checkbox',{name:'类型',exact:true});await kind.focus();await page.keyboard.press('Space');
   await expect(kind).toBeChecked();await expect(picker(page)).toBeVisible();await closePicker(page);await expect(pickerTrigger(page)).toBeFocused();
   await openPicker(page);await navigate(page,'设置');await expect(picker(page)).toHaveCount(0);await navigate(page,'所有项目');
   await expect(rowNames(page)).toHaveText(names);await expect(pager(page)).toContainText('第 2 / 3 页');await expect(checked(page,13)).toBeChecked();await expect(checked(page,12)).toBeChecked();
   await expect(optionalHeader(page,'状态')).toHaveCount(0);await expect(optionalHeader(page,'类型')).toBeVisible();await expect(optionalHeader(page,'更新日期')).toHaveCount(0);
   await openPicker(page);await expect(picker(page).getByRole('checkbox',{name:'状态',exact:true})).not.toBeChecked();await closePicker(page);
   await noWrites(page);
  });

  test('hiding active date sorting only removes its header state and explicit clearing retains the existing reset policy',async({page})=>{
   await dateSort(page).click();await pager(page).getByRole('button',{name:'下一页',exact:true}).click();await checked(page,11).click();
   const sortedNames=Array.from({length:10},(_,index)=>`项目${index+11}`);await expect(rowNames(page)).toHaveText(sortedNames);
   await openPicker(page);await picker(page).getByRole('checkbox',{name:'更新日期',exact:true}).click();await closePicker(page);
   await expect(optionalHeader(page,'更新日期')).toHaveCount(0);await expect(page.locator('th[aria-sort]')).toHaveCount(0);
   await expect(page.getByText('排序：更新日期 · 升序',{exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'清除排序',exact:true})).toBeVisible();
   await expect(pager(page)).toContainText('第 2 / 3 页');await expect(checked(page,11)).toBeChecked();await expect(rowNames(page)).toHaveText(sortedNames);
   await openPicker(page);await picker(page).getByRole('checkbox',{name:'更新日期',exact:true}).click();await closePicker(page);
   await expect(optionalHeader(page,'更新日期')).toHaveAttribute('aria-sort','ascending');await expect(rowNames(page)).toHaveText(sortedNames);
   await openPicker(page);await picker(page).getByRole('checkbox',{name:'更新日期',exact:true}).click();await closePicker(page);
   await page.getByRole('button',{name:'清除排序',exact:true}).click();
   await expect(pager(page)).toContainText('第 1 / 3 页');await noSelection(page);
   await expect(rowNames(page)).toHaveText(records.slice(0,10).map(record=>record.name));await expect(page.locator('th[aria-sort]')).toHaveCount(0);
   await noWrites(page);
  });

  test('1280 to 960 to 1280 keeps allowed columns separate from responsive hiding and theme changes',async({page})=>{
   await openPicker(page);await picker(page).getByRole('checkbox',{name:'状态',exact:true}).click();await closePicker(page);
   await expect(optionalHeader(page,'类型')).toBeVisible();await expect(optionalHeader(page,'更新日期')).toBeVisible();
   await page.setViewportSize({width:960,height:680});await expect(optionalHeader(page,'类型')).toBeHidden();await expect(optionalHeader(page,'更新日期')).toBeHidden();
   await openPicker(page);await expect(picker(page).getByRole('checkbox',{name:'状态',exact:true})).not.toBeChecked();
   await expect(picker(page).getByRole('checkbox',{name:'类型',exact:true})).toBeChecked();await expect(picker(page).getByRole('checkbox',{name:'更新日期',exact:true})).toBeChecked();
   await expect(picker(page)).toContainText('窄窗口仍会按布局隐藏部分列');
   await picker(page).getByRole('checkbox',{name:'类型',exact:true}).click();await closePicker(page);
   expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
   await page.getByRole('button',{name:theme==='light'?'切换深色模式':'切换浅色模式',exact:true}).click();
   await page.setViewportSize({width:1280,height:880});
   await expect(optionalHeader(page,'状态')).toHaveCount(0);await expect(optionalHeader(page,'类型')).toHaveCount(0);await expect(optionalHeader(page,'更新日期')).toBeVisible();
   await openPicker(page);await expect(picker(page).getByRole('checkbox',{name:'更新日期',exact:true})).toBeChecked();
   const bounds=await picker(page).boundingBox();expect(bounds).not.toBeNull();expect(bounds!.x).toBeGreaterThanOrEqual(0);expect(bounds!.x+bounds!.width).toBeLessThanOrEqual(1280);
   await closePicker(page);await noWrites(page);
  });

  test('only saved showVersion controls the version column and column picking does not apply an unsaved settings draft',async({page})=>{
   await navigate(page,'设置');await page.getByRole('switch',{name:'显示 UI 版本',exact:true}).uncheck();
   await navigate(page,'所有项目');await expect(optionalHeader(page,'UI 版本')).toBeVisible();
   await openPicker(page);await picker(page).getByRole('checkbox',{name:'状态',exact:true}).click();await expect(picker(page)).toContainText('UI 版本：显示');await closePicker(page);await noWrites(page);
   await navigate(page,'设置');await page.getByRole('switch',{name:'显示 UI 版本',exact:true}).uncheck();await page.getByRole('button',{name:'保存更改',exact:true}).click();
   await navigate(page,'所有项目');await expect(optionalHeader(page,'UI 版本')).toHaveCount(0);
   await openPicker(page);await expect(picker(page)).toContainText('UI 版本：隐藏');
   for(const name of ['状态','类型','更新日期'])await picker(page).getByRole('checkbox',{name,exact:true}).click();
   await closePicker(page);await expect(optionalHeader(page,'UI 版本')).toHaveCount(0);
   expect(await page.evaluate(()=>(window as any).columnWrites.length)).toBe(1);
   await navigate(page,'设置');await page.getByRole('switch',{name:'显示 UI 版本',exact:true}).check();await page.getByRole('button',{name:'保存更改',exact:true}).click();
   await navigate(page,'所有项目');await expect(optionalHeader(page,'UI 版本')).toBeVisible();await expect(optionalHeader(page,'类型')).toHaveCount(0);
   expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('mono-preferences')!).showVersion)).toBe(true);
   expect(await page.evaluate(()=>(window as any).columnWrites.map((entry:{key:string})=>entry.key))).toEqual(['mono-preferences','mono-preferences']);
  });

  test('failed preferences survive picking columns and navigation, then retry saves the latest draft',async({page})=>{
   await navigate(page,'设置');await page.evaluate(()=>sessionStorage.setItem('fail-column-preferences','1'));
   const workspace=page.getByRole('textbox',{name:'工作区名称',exact:true}),save=page.getByRole('button',{name:'保存更改',exact:true});
   await workspace.fill('列选择后仍待保存');await page.getByRole('switch',{name:'显示 UI 版本',exact:true}).uncheck();await save.click();
   await expect(page.getByRole('alert')).toHaveText('设置已应用，但本地保存失败。');
   await navigate(page,'所有项目');await expect(optionalHeader(page,'UI 版本')).toHaveCount(0);
   await openPicker(page);await picker(page).getByRole('checkbox',{name:'状态',exact:true}).click();await picker(page).getByRole('checkbox',{name:'类型',exact:true}).click();await closePicker(page);
   expect(await page.evaluate(()=>(window as any).columnWrites.length)).toBe(1);expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('mono-preferences')!))).toEqual(preferences);
   await navigate(page,'设置');await expect(page.getByRole('alert')).toHaveText('设置已应用，但本地保存失败。');await expect(workspace).toHaveValue('列选择后仍待保存');await expect(save).toBeEnabled();
   await workspace.fill('重试最新设置');await page.getByRole('switch',{name:'显示 UI 版本',exact:true}).check();await page.getByRole('switch',{name:'紧凑列表',exact:true}).check();
   await page.evaluate(()=>sessionStorage.removeItem('fail-column-preferences'));await save.click();await expect(save).toBeDisabled();
   expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('mono-preferences')!))).toEqual({workspace:'重试最新设置',compact:true,showVersion:true});
   await navigate(page,'所有项目');await expect(optionalHeader(page,'UI 版本')).toBeVisible();await expect(optionalHeader(page,'状态')).toHaveCount(0);await expect(optionalHeader(page,'类型')).toHaveCount(0);
   expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('mono-records-v1')!))).toEqual(records);
  });

  test('Lab Popover examples retain values, honor rejected requests and clean up on category changes',async({page})=>{
   await navigate(page,'组件实验室');await category(page,'提示与浮层');const examples=page.getByTestId('popover-examples');
   const trigger=examples.getByRole('button',{name:'打开 Popover 示例',exact:true}),basic=page.getByRole('dialog',{name:'显示设置示例',exact:true});
   await trigger.click();const title=basic.getByRole('textbox',{name:'浮层标题',exact:true});await title.fill('用于验证浮层长中文文案及正常换行的显示标题');
   await basic.getByRole('checkbox',{name:'显示说明',exact:true}).click();await expect(basic).toBeVisible();
   await basic.getByRole('combobox',{name:'显示方式',exact:true}).click();await page.getByRole('option',{name:'包含较长中文说明、额外字段与完整上下文的显示方式',exact:true}).click();
   await expect(basic).toBeVisible();await basic.getByRole('button',{name:'完成设置',exact:true}).click();await expect(basic).toHaveCount(0);await expect(trigger).toBeFocused();
   await trigger.click();await expect(title).toHaveValue('用于验证浮层长中文文案及正常换行的显示标题');
   const outside=examples.getByRole('textbox',{name:'浮层外输入',exact:true});await outside.click();await outside.fill('外部继续输入');await expect(basic).toHaveCount(0);await expect(outside).toBeFocused();
   await examples.getByRole('checkbox',{name:'拒绝打开请求',exact:true}).click();const controlledTrigger=examples.getByRole('button',{name:'受控 Popover 入口',exact:true}),controlled=page.getByRole('dialog',{name:'受控浮层',exact:true});
   await controlledTrigger.click();await expect(controlled).toHaveCount(0);await expect(examples.getByLabel('Popover 最近请求')).toHaveText('请求打开');
   await examples.getByRole('checkbox',{name:'拒绝打开请求',exact:true}).click();await examples.getByRole('checkbox',{name:'拒绝关闭请求',exact:true}).click();await controlledTrigger.click();await expect(controlled).toBeVisible();
   await page.keyboard.press('Escape');await expect(controlled).toBeVisible();await controlled.getByRole('button',{name:'关闭受控浮层',exact:true}).click();await expect(controlled).toBeVisible();
   await examples.getByRole('button',{name:'外部关闭浮层',exact:true}).click();await expect(controlled).toHaveCount(0);
   await controlledTrigger.click();await category(page,'按钮');await expect(controlled).toHaveCount(0);
   await category(page,'提示与浮层');await expect(page.getByRole('dialog')).toHaveCount(0);await trigger.click();await expect(title).toHaveValue('用于验证浮层长中文文案及正常换行的显示标题');
   await page.keyboard.press('Escape');await expect(basic).toHaveCount(0);await expect(page.locator('body')).not.toHaveCSS('pointer-events','none');
   await noWrites(page);
  });

  test('Lab nested Select and numeric cancellation leave the outer Dialog open until its own Escape',async({page})=>{
   await navigate(page,'组件实验室');await category(page,'提示与浮层');await page.getByRole('button',{name:'打开 Popover 组合弹窗',exact:true}).click();
   const dialog=page.getByRole('dialog',{name:'Popover 组合弹窗',exact:true}),nestedTrigger=dialog.getByRole('button',{name:'打开弹窗内 Popover',exact:true}),popover=page.getByRole('dialog',{name:'数值与选择',exact:true});
   await nestedTrigger.click();await popover.getByRole('combobox',{name:'浮层类型',exact:true}).click();await expect(page.getByRole('listbox')).toBeVisible();
   await page.keyboard.press('Escape');await expect(page.getByRole('listbox')).toHaveCount(0);await expect(popover).toBeVisible();await expect(dialog).toBeVisible();
   const field=popover.getByRole('spinbutton',{name:'浮层数值',exact:true});await field.fill('0.8');await page.keyboard.press('Escape');
   await expect(field).toHaveValue('0.2');await expect(popover).toHaveAttribute('data-state','open');await expect(dialog).toHaveAttribute('data-state','open');
   await page.keyboard.press('Escape');await expect(popover).toHaveCount(0);await expect(dialog).toBeVisible();await expect(nestedTrigger).toBeFocused();
   await nestedTrigger.click();const slider=popover.getByRole('slider',{name:'浮层滑块',exact:true});await slider.focus();await page.keyboard.down('ArrowRight');
   await expect(slider).toHaveValue('0.3');await page.keyboard.press('Escape');await page.keyboard.up('ArrowRight');
   await expect(popover.getByLabel('浮层滑块完成值')).toHaveText('尚未完成');await expect(popover).toHaveAttribute('data-state','open');
   await page.keyboard.press('Escape');await expect(popover).toHaveCount(0);await expect(dialog).toBeVisible();
   await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);await expect(page.getByRole('button',{name:'打开 Popover 组合弹窗',exact:true})).toBeFocused();
   await noWrites(page);
  });
 });
}
