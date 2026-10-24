import {test,expect,type Page} from '@playwright/test';

async function noSelection(page:Page){
 await expect(page.getByText(/^已选 \d+ 项$/)).toHaveCount(0);
 await expect(page.locator('tbody [role="checkbox"][aria-checked="true"]')).toHaveCount(0);
}

// Deliberately unsorted storage, equal names/dates and distinct IDs/descriptions.
const records=[
 {id:'ten',name:'项目10',description:'记录十',kind:'桌面应用',status:'active',updated:'2026-02-10',version:'0.1.0'},
 {id:'two-first',name:'项目2',description:'同名先记录',kind:'桌面应用',status:'draft',updated:'2026-10-02',version:'0.1.0'},
 {id:'two-second',name:'项目2',description:'同名后记录',kind:'效率工具',status:'active',updated:'2026-02-10',version:'0.1.0'},
 {id:'alpha',name:'阿尔法',description:'最早日期记录',kind:'桌面应用',status:'active',updated:'2025-12-31',version:'0.1.0'},
 {id:'middle',name:'中间',description:'归档记录',kind:'项目模板',status:'archived',updated:'2027-01-01',version:'0.1.0'},
 {id:'one',name:'项目1',description:'记录一',kind:'桌面应用',status:'active',updated:'2026-01-09',version:'0.1.0'},
];
const original=records.map(row=>row.description);
const rowOrder=(page:Page)=>page.locator('tbody tr .ui-item-copy > small');
const header=(page:Page,heading:string)=>page.locator('thead').getByRole('button',{name:new RegExp(`^${heading}，`)});
const clear=(page:Page)=>page.getByRole('button',{name:'清除排序',exact:true});
const all=(page:Page)=>page.getByRole('checkbox',{name:'全选当前可选行',exact:true});
const selected=(page:Page,n:number)=>page.getByText(`已选 ${n} 项`,{exact:true});
const row=(page:Page,description:string)=>page.locator('tbody tr').filter({has:page.getByText(description,{exact:true})});
async function chooseType(page:Page,label:string){
 await page.getByRole('combobox',{name:'项目类型',exact:true}).click();
 await page.getByRole('option',{name:label,exact:true}).click();
}
async function assertNoStorageWrites(page:Page){
 expect(await page.evaluate(()=>(window as any).recordWrites)).toEqual([]);
 expect(await page.evaluate(()=>localStorage.getItem('mono-records-v1'))).toBe(JSON.stringify(records));
}

for(const theme of ['light','dark'] as const){
 test.describe(`project sorting / ${theme}`,()=>{
  test.beforeEach(async({page})=>{
   await page.addInitScript(({theme,records})=>{
    localStorage.setItem('mono-theme',theme);
    localStorage.setItem('mono-records-v1',JSON.stringify(records));
    (window as any).recordWrites=[];
    const original=Storage.prototype.setItem;
    Storage.prototype.setItem=function(key,value){
     if(key==='mono-records-v1')(window as any).recordWrites.push(value);
     return original.call(this,key,value);
    };
   },{theme,records});
   await page.goto('/');
  });

  test('sorts the entire filtered copy naturally and stably, cycles dates, restores storage order without writes',async({page})=>{
   await expect(rowOrder(page)).toHaveText(original);
   await header(page,'项目名称').click();
   await expect(rowOrder(page)).toHaveText(['最早日期记录','记录一','同名先记录','同名后记录','记录十','归档记录']);
   await header(page,'项目名称').click();
   await expect(rowOrder(page)).toHaveText(['归档记录','记录十','同名先记录','同名后记录','记录一','最早日期记录']);
   await header(page,'项目名称').click();
   await expect(rowOrder(page)).toHaveText(original);
   await header(page,'更新日期').click();
   await expect(rowOrder(page)).toHaveText(['最早日期记录','记录一','记录十','同名后记录','同名先记录','归档记录']);
   await header(page,'更新日期').press('Enter');
   await expect(rowOrder(page)).toHaveText(['归档记录','同名先记录','记录十','同名后记录','记录一','最早日期记录']);
   await header(page,'更新日期').press('Space');
   await expect(rowOrder(page)).toHaveText(original);
   await page.getByRole('searchbox',{name:'搜索项目'}).fill('项目');
   await chooseType(page,'桌面应用');
   await header(page,'项目名称').click();
   await expect(rowOrder(page)).toHaveText(['记录一','同名先记录','记录十']);
   await clear(page).click();
   await expect(rowOrder(page)).toHaveText(['记录十','同名先记录','记录一']);
   await assertNoStorageWrites(page);
  });

  test('sorting, search and filters clear checks; empty results retain a way to clear sorting',async({page})=>{
   await all(page).click();await expect(selected(page,5)).toBeVisible();
   await header(page,'项目名称').click();await noSelection(page);
   await all(page).click();await header(page,'项目名称').click();await noSelection(page);
   await all(page).click();await clear(page).click();await noSelection(page);
   await all(page).click();await header(page,'更新日期').click();await noSelection(page);
   await all(page).click();await page.getByRole('searchbox',{name:'搜索项目'}).fill('项目');await noSelection(page);
   await all(page).click();await page.getByRole('navigation',{name:'项目状态'}).getByRole('button',{name:/^进行中/}).click();await noSelection(page);
   await all(page).click();await chooseType(page,'桌面应用');await noSelection(page);
   await expect(rowOrder(page)).toHaveText(['记录一','记录十']);
   await page.getByRole('searchbox',{name:'搜索项目'}).fill('不存在');
   await expect(page.getByRole('table')).toHaveCount(0);await expect(clear(page)).toBeVisible();
   await clear(page).click();await page.getByRole('button',{name:'清除搜索'}).click();
   await expect(rowOrder(page)).toHaveText(['记录十','最早日期记录','记录一']);
   await expect(page.locator('th[aria-sort]')).toHaveCount(0);
   await assertNoStorageWrites(page);
  });

  test('hidden date column retains visible current direction and keyboard clear action at minimum width',async({page})=>{
   await header(page,'更新日期').click();await header(page,'更新日期').click();
   await page.setViewportSize({width:960,height:680});
   await expect(header(page,'更新日期')).toBeHidden();
   await expect(page.getByText(/更新日期.*降序/).filter({visible:true}).first()).toBeVisible();
   await expect(clear(page)).toBeVisible();
   await all(page).click();await clear(page).focus();await page.keyboard.press('Enter');
   await expect(rowOrder(page)).toHaveText(original);await noSelection(page);
   await expect(page.locator('th[aria-sort]')).toHaveCount(0);
   expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
   await assertNoStorageWrites(page);
  });

  test('creating a project resets sort and filters, retaining the new record first in the original archive order',async({page})=>{
   await header(page,'项目名称').click();await all(page).click();
   await page.getByRole('searchbox',{name:'搜索项目'}).fill('项目');
   await page.getByRole('button',{name:'新建项目',exact:true}).click();
   const dialog=page.getByRole('dialog',{name:'新建项目',exact:true});
   await dialog.getByRole('textbox',{name:'项目名称',exact:true}).fill('新增项目99');
   await dialog.getByRole('textbox',{name:'描述（可选）',exact:true}).fill('新建置顶记录');
   await dialog.getByRole('button',{name:'新建项目',exact:true}).click();await page.getByRole('button',{name:'返回所有项目',exact:true}).click();
   await expect(dialog).toHaveCount(0);await expect(rowOrder(page)).toHaveText(['新建置顶记录',...original]);
   await expect(page.locator('th[aria-sort]')).toHaveCount(0);await noSelection(page);
   await expect(page.getByRole('searchbox',{name:'搜索项目'})).toHaveValue('');
   const stored=await page.evaluate(()=>JSON.parse(localStorage.getItem('mono-records-v1')!));
   expect(stored[0].name).toBe('新增项目99');expect(stored.slice(1)).toEqual(records);
   expect(await page.evaluate(()=>(window as any).recordWrites.length)).toBe(1);
  });

  test('reordered rows keep ID-based details and both menu targets, including equal names and deletion',async({page})=>{
   await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async(value:string)=>{(window as any).copiedNames=[...((window as any).copiedNames??[]),value];}}}));
   await header(page,'更新日期').click();
   await row(page,'同名后记录').getByRole('button',{name:'项目2',exact:true}).click();
   const detail=page.getByRole('dialog',{name:'项目2',exact:true});
   await expect(detail).toBeVisible();await expect(detail).toContainText('同名后记录');await expect(detail).toContainText('效率工具');
   await page.keyboard.press('Escape');
   await row(page,'同名先记录').getByRole('button',{name:'更多操作：项目2',exact:true}).click();
   await page.getByRole('menuitem',{name:'查看详情',exact:true}).click();
   await expect(detail).toBeVisible();await expect(detail).toContainText('同名先记录');await expect(detail).toContainText('2026-10-02');
   await page.keyboard.press('Escape');
   await row(page,'记录一').getByRole('button',{name:'更多操作：项目1',exact:true}).click();
   await page.getByRole('menuitem',{name:'复制项目名称',exact:true}).click();
   await expect(page.locator('.ui-toast-message')).toHaveText('已复制项目名称：项目1');
   await row(page,'记录十').locator('td').nth(2).click({button:'right'});
   await page.getByRole('menuitem',{name:'复制项目名称',exact:true}).click();
   expect(await page.evaluate(()=>(window as any).copiedNames)).toEqual(['项目1','项目10']);
   await row(page,'同名后记录').locator('td').nth(2).click({button:'right'});
   await page.getByRole('menuitem',{name:'查看详情',exact:true}).click();
   await expect(detail).toContainText('同名后记录');await page.keyboard.press('Escape');
   await row(page,'同名后记录').locator('td').nth(2).click({button:'right'});
   await page.getByRole('menuitem',{name:'删除项目',exact:true}).click();
   await page.getByRole('button',{name:'确认删除',exact:true}).click();
   await expect(row(page,'同名后记录')).toHaveCount(0);await expect(row(page,'同名先记录')).toHaveCount(1);
   await clear(page).click();await expect(rowOrder(page)).toHaveText(original.filter(value=>value!=='同名后记录'));
   expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('mono-records-v1')!))).toEqual(records.filter(row=>row.id!=='two-second'));
  });
 });
}
