import {test,expect,type Page} from '@playwright/test';

const nav=(page:Page,name:string)=>page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:name==='所有项目'?/^所有项目/:name,exact:true}).click();
async function create(page:Page,name:string){
 await page.getByRole('button',{name:'新建项目',exact:true}).click();const dialog=page.getByRole('dialog',{name:'新建项目',exact:true});
 await dialog.getByLabel('项目名称',{exact:true}).fill(name);await dialog.getByRole('button',{name:'新建项目',exact:true}).click();
 await expect(page.locator('.ui-dialog')).toHaveCount(0);
}
async function remove(page:Page,name:string){
 await page.getByRole('button',{name,exact:true}).click();await page.getByRole('button',{name:'删除项目',exact:true}).click();
 await page.getByRole('button',{name:'确认删除',exact:true}).click();await expect(page.locator('.ui-dialog')).toHaveCount(0);
}
async function failWrites(page:Page){
 await page.evaluate(()=>{
  const original=Storage.prototype.setItem;
  Object.assign(window,{recordWriteControl:{fail:true,attempts:[] as string[]}});
  Storage.prototype.setItem=function(key,value){
   const control=(window as typeof window & {recordWriteControl:{fail:boolean;attempts:string[]}}).recordWriteControl;
   if(key==='mono-records-v1'){control.attempts.push(value);if(control.fail)throw new DOMException('Injected quota failure','QuotaExceededError');}
   original.call(this,key,value);
  };
 });
}
const stored=(page:Page)=>page.evaluate(()=>JSON.parse(localStorage.getItem('mono-records-v1')??'[]') as {name:string;updated:string}[]);
test.beforeEach(async({page})=>{await page.goto('/');});
test('successful creation is durable after reload',async({page})=>{
 await create(page,'成功记录');await expect(page.getByText('已保存到此设备的本地示例数据。')).toBeVisible();
 await expect(page.getByRole('button',{name:'重试保存记录'})).toHaveCount(0);
 await page.reload();await expect(page.getByRole('button',{name:'成功记录',exact:true})).toBeVisible();
});
test('failed creation remains visibly unsaved after navigation and retries the latest collection',async({page})=>{
 await failWrites(page);await create(page,'失败后待保存');
 await expect(page.getByRole('button',{name:'重试保存记录'})).toBeVisible();
 await expect(page.getByText('保存在此设备 · 本地示例数据',{exact:true})).toHaveCount(0);
 await nav(page,'设置');await page.getByLabel('工作区名称').fill('普通通知已替换');await page.getByRole('button',{name:'保存更改',exact:true}).click();
 await nav(page,'所有项目');await expect(page.getByText('设置已保存，所有页面已应用。')).toHaveCount(0);
 await expect(page.getByText('项目变更尚未保存到此设备',{exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'重试保存记录'})).toBeEnabled();
 await page.getByRole('button',{name:'重试保存记录'}).click();await expect(page.getByRole('button',{name:'重试保存记录'})).toBeEnabled();
 await create(page,'最新新增记录');await remove(page,'失败后待保存');
 expect((await stored(page)).map(record=>record.name)).not.toContain('最新新增记录');
 await page.evaluate(()=>(window as typeof window & {recordWriteControl:{fail:boolean}}).recordWriteControl.fail=false);
 await page.getByRole('button',{name:'重试保存记录'}).click();await expect(page.getByRole('button',{name:'重试保存记录'})).toHaveCount(0);
 const names=(await stored(page)).map(record=>record.name);expect(names).toContain('最新新增记录');expect(names).not.toContain('失败后待保存');
 await page.reload();await expect(page.getByRole('button',{name:'最新新增记录',exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'失败后待保存',exact:true})).toHaveCount(0);
});
test('failed deletion is session-only until a successful retry',async({page})=>{
 await create(page,'待删除记录');await failWrites(page);await remove(page,'待删除记录');
 expect((await stored(page)).map(record=>record.name)).toContain('待删除记录');
 await nav(page,'界面模板');await nav(page,'所有项目');await expect(page.getByText('项目变更尚未保存到此设备',{exact:true})).toBeVisible();
 await expect(page.getByText('未保存到此设备 · 仅当前会话可用',{exact:true})).toBeVisible();
 await page.evaluate(()=>(window as typeof window & {recordWriteControl:{fail:boolean}}).recordWriteControl.fail=false);
 await page.getByRole('button',{name:'重试保存记录'}).click();await page.reload();
 await expect(page.getByRole('button',{name:'待删除记录',exact:true})).toHaveCount(0);
});
for(const example of [
 {zone:'Asia/Shanghai',instant:'2026-12-31T16:15:00Z',expected:'2027-01-01'},
 {zone:'America/Los_Angeles',instant:'2026-03-01T03:15:00Z',expected:'2026-02-28'},
]){
 test.describe(`local project date / ${example.zone}`,()=>{
  test.use({timezoneId:example.zone});
  test('creation uses the device calendar date',async({page})=>{
   await page.clock.setFixedTime(new Date(example.instant));await create(page,'本地日历日');
   expect((await stored(page)).find(record=>record.name==='本地日历日')!.updated).toBe(example.expected);
  });
 });
}
