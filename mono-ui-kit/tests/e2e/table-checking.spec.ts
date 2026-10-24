import {test,expect,type Page} from '@playwright/test';

async function noSelection(page:Page){
 await expect(page.getByText(/^已选 \d+ 项$/)).toHaveCount(0);
 await expect(page.locator('tbody [role="checkbox"][aria-checked="true"]')).toHaveCount(0);
}

const all=(page:Page)=>page.getByRole('checkbox',{name:'全选当前可选行',exact:true});
const selected=(page:Page,count:number)=>page.getByText(`已选 ${count} 项`,{exact:true});
const chooseType=async(page:Page,label:string)=>{await page.getByRole('combobox',{name:'项目类型',exact:true}).click();await page.getByRole('option',{name:label,exact:true}).click();};

for(const theme of ['light','dark'] as const){
 test.describe(`table checking / ${theme}`,()=>{
  test.beforeEach(async({page})=>{await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await page.goto('/');});
  test('header mixed/all state, clear action and detail state remain independent',async({page})=>{
   await page.getByRole('checkbox',{name:'选择 Desktop Studio',exact:true}).click();await expect(selected(page,1)).toBeVisible();await expect(all(page)).toHaveAttribute('aria-checked','mixed');await expect(page.getByRole('dialog')).toHaveCount(0);
   await all(page).click();await expect(selected(page,6)).toBeVisible();await expect(all(page)).toBeChecked();await expect(page.getByRole('checkbox',{name:'选择 项目启动模板',exact:true})).not.toBeChecked();
   await page.getByRole('button',{name:'Desktop Studio',exact:true}).click();await expect(page.getByRole('dialog',{name:'Desktop Studio',exact:true})).toBeVisible();
   await page.keyboard.press('Escape');await expect(selected(page,6)).toBeVisible();await expect(all(page)).toBeChecked();
   await page.getByRole('button',{name:'清除选择',exact:true}).click();await noSelection(page);await expect(all(page)).not.toBeChecked();await expect(page.getByRole('button',{name:'清除选择'})).toHaveCount(0);
  });
  test('search, status and type changes clear checked rows; all acts on current eligible rows only',async({page})=>{
   await all(page).click();await page.getByRole('searchbox',{name:'搜索项目'}).fill('文件');await noSelection(page);await expect(page.locator('tbody tr')).toHaveCount(1);
   await all(page).click();await expect(selected(page,1)).toBeVisible();await page.getByRole('button',{name:'清除搜索'}).click();await noSelection(page);
   await all(page).click();await page.getByRole('navigation',{name:'项目状态'}).getByRole('button',{name:/^草稿/}).click();await noSelection(page);await all(page).click();await expect(selected(page,2)).toBeVisible();
   await chooseType(page,'桌面应用');await noSelection(page);await all(page).click();await expect(selected(page,2)).toBeVisible();
   await page.getByRole('navigation',{name:'项目状态'}).getByRole('button',{name:'已归档',exact:true}).click();await chooseType(page,'所有类型');await noSelection(page);await expect(all(page)).toBeDisabled();
   await page.getByRole('searchbox',{name:'搜索项目'}).fill('不存在的项目');await expect(page.getByRole('table')).toHaveCount(0);await noSelection(page);
  });
  test('deleting a checked record removes its key without clearing other choices; persistence failure stays visible',async({page})=>{
   await page.getByRole('checkbox',{name:'选择 Desktop Studio',exact:true}).click();await page.getByRole('checkbox',{name:'选择 文件整理助手',exact:true}).click();
   await page.evaluate(()=>{const original=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(key==='mono-records-v1')throw new DOMException('Injected selection test','QuotaExceededError');original.call(this,key,value);};});
   await page.getByRole('button',{name:'Desktop Studio',exact:true}).click();await page.getByRole('button',{name:'删除项目',exact:true}).click();await page.getByRole('button',{name:'确认删除',exact:true}).click();
   await expect(page.getByRole('alertdialog',{name:'删除这个项目？',exact:true})).toHaveCount(0);await expect(page.getByRole('dialog')).toHaveCount(0);await expect(selected(page,1)).toBeVisible();await expect(page.getByRole('checkbox',{name:'选择 文件整理助手',exact:true})).toBeChecked();
   await expect(page.getByRole('button',{name:'Desktop Studio',exact:true})).toHaveCount(0);await expect(page.getByRole('button',{name:'重试保存记录',exact:true})).toBeEnabled();
   await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'设置',exact:true}).click();await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:/^所有项目/}).click();
   await expect(page.getByText('项目变更尚未保存到此设备',{exact:true})).toBeVisible();await expect(selected(page,1)).toBeVisible();
  });
 });
}
