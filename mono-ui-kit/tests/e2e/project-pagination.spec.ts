import {expect,test,type Page} from '@playwright/test';

async function noSelection(page:Page){
 await expect(page.getByText(/^已选 \d+ 项$/)).toHaveCount(0);
 await expect(page.locator('tbody [role="checkbox"][aria-checked="true"]')).toHaveCount(0);
}

const makeRecords=(count=23)=>Array.from({length:count},(_,index)=>{
 const n=count-index;
 return {id:`p${n}`,name:`项目${n}`,description:`记录 ID p${n}`,kind:n%2?'桌面应用':'效率工具',status:n%5===0?'archived':n%3===0?'draft':'active',updated:`2026-10-${String(n).padStart(2,'0')}`,version:'0.1.0'};
});
const records=makeRecords();
const pager=(page:Page)=>page.getByRole('navigation',{name:'项目分页',exact:true});
const next=(page:Page)=>pager(page).getByRole('button',{name:'下一页',exact:true});
const prev=(page:Page)=>pager(page).getByRole('button',{name:'上一页',exact:true});
const rowNames=(page:Page)=>page.locator('tbody .ui-item-copy > button');
const selected=(page:Page,count:number)=>page.getByText(`已选 ${count} 项`,{exact:true});
const all=(page:Page)=>page.getByRole('checkbox',{name:'全选当前可选行',exact:true});
const sort=(page:Page)=>page.locator('thead').getByRole('button',{name:/^项目名称，/});
const row=(page:Page,name:string)=>page.locator('tbody tr').filter({has:page.getByRole('button',{name,exact:true})});
const names=(items:ReturnType<typeof makeRecords>)=>items.map(item=>item.name);
async function seed(page:Page,theme:string,items=records){
 await page.addInitScript(({theme,items})=>{
  localStorage.setItem('mono-theme',theme);localStorage.setItem('mono-records-v1',JSON.stringify(items));
  (window as any).recordWrites=[];
  const original=Storage.prototype.setItem;
  Storage.prototype.setItem=function(key,value){if(key==='mono-records-v1')(window as any).recordWrites.push(value);return original.call(this,key,value);};
 },{theme,items});
 await page.goto('/');
}
async function chooseSize(page:Page,size:number){
 await pager(page).getByRole('combobox',{name:'每页数量',exact:true}).click();
 await page.getByRole('option',{name:`${size} 条 / 页`,exact:true}).click();
}
async function chooseKind(page:Page,label:string){
 await page.getByRole('combobox',{name:'项目类型',exact:true}).click();await page.getByRole('option',{name:label,exact:true}).click();
}
async function noWrites(page:Page,items=records){
 expect(await page.evaluate(()=>(window as any).recordWrites)).toEqual([]);
 expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('mono-records-v1')!))).toEqual(items);
}
async function pageNumber(page:Page,current:number,total:number){await expect(pager(page).getByText(`第 ${current} / ${total} 页`,{exact:true})).toBeVisible();}

for(const theme of ['light','dark'] as const){
 test.describe(`project pagination / ${theme}`,()=>{
  test('default ten items, complete-result sorting before slicing, partial last page and reset without writes',async({page})=>{
   await seed(page,theme);await pageNumber(page,1,3);await expect(rowNames(page)).toHaveText(names(records.slice(0,10)));
   await expect(pager(page)).toContainText('第 1–10 条，共 23 条');await expect(prev(page)).toBeDisabled();
   await next(page).click();await pageNumber(page,2,3);await expect(rowNames(page)).toHaveText(names(records.slice(10,20)));
   await sort(page).click();await pageNumber(page,1,3);await expect(rowNames(page)).toHaveText(Array.from({length:10},(_,i)=>`项目${i+1}`));
   await next(page).click();await expect(rowNames(page)).toHaveText(Array.from({length:10},(_,i)=>`项目${i+11}`));
   await next(page).press('Enter');await pageNumber(page,3,3);await expect(rowNames(page)).toHaveText(['项目21','项目22','项目23']);
   await expect(pager(page)).toContainText('第 21–23 条，共 23 条');await expect(next(page)).toBeDisabled();
   await prev(page).press('Space');await pageNumber(page,2,3);
   await page.getByRole('button',{name:'清除排序',exact:true}).click();await pageNumber(page,1,3);await expect(rowNames(page)).toHaveText(names(records.slice(0,10)));
   await noWrites(page);
  });

  test('checking is current-page only with mixed/all states; page, size, sort and filter changes clear selection',async({page})=>{
   await seed(page,theme);
   await page.getByRole('checkbox',{name:'选择 项目23',exact:true}).click();await expect(all(page)).toHaveAttribute('aria-checked','mixed');
   await all(page).click();await expect(selected(page,8)).toBeVisible();await expect(all(page)).toBeChecked();
   await expect(page.getByRole('checkbox',{name:'选择 项目20',exact:true})).toBeDisabled();
   await next(page).click();await noSelection(page);await expect(all(page)).not.toBeChecked();
   await all(page).click();await expect(selected(page,8)).toBeVisible();await prev(page).click();await noSelection(page);
   await all(page).click();await chooseSize(page,5);await pageNumber(page,1,5);await noSelection(page);
   await next(page).click();await all(page).click();await sort(page).click();await pageNumber(page,1,5);await noSelection(page);
   await next(page).click();await all(page).click();await page.getByRole('searchbox',{name:'搜索项目'}).fill('项目1');await pageNumber(page,1,3);await noSelection(page);
   await next(page).click();await all(page).click();await chooseKind(page,'桌面应用');await pageNumber(page,1,2);await noSelection(page);
   await all(page).click();await page.getByRole('navigation',{name:'项目状态'}).getByRole('button',{name:/^进行中/}).click();await pageNumber(page,1,1);await noSelection(page);
   await expect(rowNames(page)).toHaveText(['项目1','项目11','项目13','项目17','项目19']);await noWrites(page);
  });

  test('search shrinking page count and empty results reset the page; changing size supports 5/10/20',async({page})=>{
   await seed(page,theme);await next(page).click();await next(page).click();
   await page.getByRole('searchbox',{name:'搜索项目'}).fill('记录 ID p23');await pageNumber(page,1,1);await expect(rowNames(page)).toHaveText(['项目23']);
   await expect(prev(page)).toBeDisabled();await expect(next(page)).toBeDisabled();
   await page.getByRole('searchbox',{name:'搜索项目'}).fill('没有这样的项目');
   await expect(page.getByRole('table')).toHaveCount(0);await expect(pager(page)).toContainText('共 0 条');await expect(pager(page)).toContainText('暂无数据');
   await expect(pager(page)).not.toContainText('1 / 0');await expect(prev(page)).toBeDisabled();await expect(next(page)).toBeDisabled();
   await page.getByRole('button',{name:'清除搜索',exact:true}).click();await pageNumber(page,1,3);
   await chooseSize(page,20);await pageNumber(page,1,2);await expect(rowNames(page)).toHaveCount(20);await next(page).click();await expect(rowNames(page)).toHaveCount(3);
   await chooseSize(page,5);await pageNumber(page,1,5);await expect(rowNames(page)).toHaveCount(5);
   await chooseSize(page,10);await pageNumber(page,1,3);await noWrites(page);
  });

  for(const menu of ['more','context'] as const){
   test(`deleting the last row on the last page via ${menu} clamps page and returns focus after trigger removal`,async({page})=>{
    const items=makeRecords(11);await seed(page,theme,items);await next(page).click();await expect(rowNames(page)).toHaveText(['项目1']);
    await page.getByRole('checkbox',{name:'选择 项目1',exact:true}).click();
    const open=async()=>{if(menu==='more')await page.getByRole('button',{name:'更多操作：项目1',exact:true}).click();else await row(page,'项目1').locator('td').nth(2).click({button:'right'});};
    await open();await page.getByRole('menuitem',{name:'查看详情',exact:true}).click();
    const detail=page.getByRole('dialog',{name:'项目1',exact:true});await expect(detail).toContainText('记录 ID p1');await expect(detail).toContainText('2026-10-01');await page.keyboard.press('Escape');
    await open();await page.getByRole('menuitem',{name:'删除项目',exact:true}).click();await page.getByRole('button',{name:'取消',exact:true}).click();
    if(menu==='more')await expect(page.getByRole('button',{name:'更多操作：项目1',exact:true})).toBeFocused();else await expect(row(page,'项目1')).toBeFocused();
    await expect(selected(page,1)).toBeVisible();await open();await page.getByRole('menuitem',{name:'删除项目',exact:true}).click();await page.getByRole('button',{name:'确认删除',exact:true}).click();
    await expect(page.getByRole('alertdialog',{name:'删除这个项目？',exact:true})).toHaveCount(0);await expect(page.getByRole('dialog')).toHaveCount(0);await pageNumber(page,1,1);await expect(rowNames(page)).toHaveText(names(items.slice(0,10)));await noSelection(page);
    await expect(page.getByRole('button',{name:'新建项目',exact:true})).toBeFocused();await expect(page.locator('body')).not.toHaveCSS('pointer-events','none');await expect(page.locator('body')).not.toHaveAttribute('data-scroll-locked');
    expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('mono-records-v1')!))).toEqual(items.slice(0,10));
   });
  }

  test('deleting the only record shows zero results and usable fallback focus',async({page})=>{
   await seed(page,theme,makeRecords(1));await pageNumber(page,1,1);await expect(prev(page)).toBeDisabled();await expect(next(page)).toBeDisabled();
   await page.getByRole('button',{name:'项目1',exact:true}).click();await page.getByRole('button',{name:'删除项目',exact:true}).click();await page.getByRole('button',{name:'确认删除',exact:true}).click();
   await expect(page.getByRole('alertdialog',{name:'删除这个项目？',exact:true})).toHaveCount(0);await expect(page.getByRole('dialog')).toHaveCount(0);await expect(page.getByRole('table')).toHaveCount(0);await expect(pager(page)).toContainText('共 0 条');await expect(prev(page)).toBeDisabled();await expect(next(page)).toBeDisabled();
   await expect(page.getByRole('button',{name:'新建项目',exact:true}).first()).toBeFocused();
   expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('mono-records-v1')!))).toEqual([]);
  });

  test('new record resets sort and filters to first page; paging preserves persistent save/copy errors without extra writes',async({page})=>{
   await seed(page,theme);await chooseSize(page,5);await sort(page).click();await page.getByRole('searchbox',{name:'搜索项目'}).fill('项目1');await next(page).click();
   await page.evaluate(()=>{const original=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(key==='mono-records-v1'){(window as any).recordWrites.push(value);throw new DOMException('Injected failure','QuotaExceededError');}original.call(this,key,value);};});
   await page.getByRole('button',{name:'新建项目',exact:true}).click();const dialog=page.getByRole('dialog',{name:'新建项目',exact:true});
   await dialog.getByRole('textbox',{name:'项目名称',exact:true}).fill('新记录99');await dialog.getByRole('button',{name:'新建项目',exact:true}).click();await page.getByRole('button',{name:'返回所有项目',exact:true}).click();
   await pageNumber(page,1,5);await expect(rowNames(page).first()).toHaveText('新记录99');await expect(page.locator('th[aria-sort]')).toHaveCount(0);await expect(page.getByRole('searchbox',{name:'搜索项目'})).toHaveValue('');
   await expect(page.getByText('项目变更尚未保存到此设备',{exact:true})).toBeVisible();
   await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:()=>Promise.reject(new Error('Injected clipboard failure'))}}));
   await page.getByRole('button',{name:'更多操作：新记录99',exact:true}).click();await page.getByRole('menuitem',{name:'复制项目名称',exact:true}).click();
   await expect(page.getByRole('button',{name:'重试复制项目名称',exact:true})).toBeVisible();
   await next(page).click();await sort(page).click();await next(page).click();await chooseSize(page,10);
   await expect(page.getByRole('button',{name:'重试保存记录',exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'重试复制项目名称',exact:true})).toBeVisible();
   expect(await page.evaluate(()=>(window as any).recordWrites.length)).toBe(1);expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('mono-records-v1')!))).toEqual(records);
  });

  test('narrow layout preserves keyboard pagination, count/size controls and per-record menus after sorting',async({page})=>{
   await seed(page,theme);await sort(page).click();await chooseSize(page,5);await page.setViewportSize({width:960,height:680});
   await next(page).focus();await page.keyboard.press('Enter');await pageNumber(page,2,5);await expect(rowNames(page)).toHaveText(['项目6','项目7','项目8','项目9','项目10']);
   await expect(pager(page)).toContainText('第 6–10 条，共 23 条');await expect(pager(page).getByRole('combobox',{name:'每页数量',exact:true})).toBeVisible();
   expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
   expect(await pager(page).evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
   await page.getByRole('button',{name:'更多操作：项目7',exact:true}).click();await page.getByRole('menuitem',{name:'查看详情',exact:true}).click();await expect(page.getByRole('dialog',{name:'项目7',exact:true})).toContainText('记录 ID p7');await page.keyboard.press('Escape');
   await row(page,'项目9').locator('td').nth(2).click({button:'right'});await page.getByRole('menuitem',{name:'查看详情',exact:true}).click();await expect(page.getByRole('dialog',{name:'项目9',exact:true})).toContainText('记录 ID p9');await page.keyboard.press('Escape');
   await noWrites(page);
  });
 });
}
