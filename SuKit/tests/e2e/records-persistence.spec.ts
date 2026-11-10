import {test,expect,type Page} from '@playwright/test';

const nav=(page:Page,name:string)=>page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:name==='所有项目'?/^所有项目/:name,exact:true}).click();
async function create(page:Page,name:string){
 await page.locator('.ui-page-header').getByRole('button',{name:'新建项目',exact:true}).click();const dialog=page.getByRole('dialog',{name:'新建项目',exact:true});
 await dialog.getByLabel('项目名称',{exact:true}).fill(name);await dialog.getByRole('button',{name:'新建项目',exact:true}).click();
 await expect(page.locator('.ui-dialog')).toHaveCount(0);
 await page.getByRole('button',{name:'返回所有项目',exact:true}).click();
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
const savedMessage='已保存到此设备的本地示例数据。';
const savedToast=(page:Page)=>page.locator('.ui-toast').filter({hasText:savedMessage});
test.beforeEach(async({page})=>{await page.goto('/');});
test('successful creation is durable after reload',async({page})=>{
 await create(page,'成功记录');await expect(savedToast(page)).toBeVisible();
 await expect(page.getByRole('button',{name:'重试保存记录'})).toHaveCount(0);
 await page.reload();await expect(page.getByRole('button',{name:'成功记录',exact:true})).toBeVisible();
});

for(const theme of ['light','dark'] as const){
 test(`project save Toast closes manually or after five seconds without leaving an inline success / ${theme}`,async({page})=>{
  await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);
  await page.clock.install({time:new Date('2026-10-23T12:00:00Z')});await page.clock.pauseAt(new Date('2026-10-23T12:00:01Z'));await page.reload();
  const trigger=page.locator('.ui-page-header').getByRole('button',{name:'新建项目',exact:true});
  await create(page,'手动关闭通知');await expect(savedToast(page)).toHaveAttribute('data-tone','positive');
  // Flush the Dialog's deferred return focus and Toast's two-frame announcement.
  await page.clock.runFor(34);
  await expect(page.locator('.ui-notice').filter({hasText:savedMessage})).toHaveCount(0);await expect(trigger).toBeFocused();
  await page.getByRole('button',{name:`关闭通知：${savedMessage}`,exact:true}).click();await expect(savedToast(page)).toHaveCount(0);await expect(trigger).toBeFocused();
  await create(page,'键盘关闭通知');await page.clock.runFor(34);
  await expect(page.getByRole('status').filter({hasText:savedMessage})).toHaveAttribute('aria-live','polite');
  await page.keyboard.press('F8');await page.keyboard.press('Tab');await expect(savedToast(page)).toBeFocused();
  await page.clock.runFor(6000);await expect(savedToast(page)).toBeVisible();
  await page.keyboard.press('Escape');await expect(savedToast(page)).toHaveCount(0);await expect(trigger).toBeFocused();
  await create(page,'自动关闭通知');await page.mouse.move(1,1);
  await page.clock.runFor(4900);await expect(savedToast(page)).toBeVisible();
  await page.clock.runFor(101);await expect(savedToast(page)).toHaveCount(0);
  await expect(page.getByRole('button',{name:'自动关闭通知',exact:true})).toBeVisible();
  expect((await stored(page)).map(record=>record.name).slice(0,3)).toEqual(['自动关闭通知','键盘关闭通知','手动关闭通知']);
 });

 test(`a later failed save removes stale success, keeps a persistent warning and notifies only after retry succeeds / ${theme}`,async({page})=>{
  await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);
  await page.clock.install({time:new Date('2026-10-23T12:00:00Z')});await page.clock.pauseAt(new Date('2026-10-23T12:00:01Z'));await page.reload();
  await create(page,'已成功保存');await expect(savedToast(page)).toBeVisible();
  await failWrites(page);await create(page,'失败后重试保存');await expect(savedToast(page)).toHaveCount(0);
  const warning=page.getByText('项目变更尚未保存到此设备',{exact:true}),retry=page.getByRole('button',{name:'重试保存记录',exact:true});
  await expect(warning).toBeVisible();await expect(retry).toBeEnabled();
  await page.clock.runFor(6000);await expect(warning).toBeVisible();
  await page.locator('thead').getByRole('button',{name:/^项目名称，/}).click();await expect(warning).toBeVisible();
  expect((await stored(page)).map(record=>record.name)).not.toContain('失败后重试保存');
  await page.evaluate(()=>(window as typeof window & {recordWriteControl:{fail:boolean}}).recordWriteControl.fail=false);
  await retry.click();await expect(warning).toHaveCount(0);await expect(retry).toHaveCount(0);await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(savedToast(page)).toBeVisible();await expect(page.locator('.ui-notice').filter({hasText:savedMessage})).toHaveCount(0);
  await page.mouse.move(1,1);await page.clock.runFor(5001);await expect(savedToast(page)).toHaveCount(0);
  await page.reload();await expect(page.getByRole('button',{name:'失败后重试保存',exact:true})).toBeVisible();await expect(warning).toHaveCount(0);
 });
}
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

const validRecord={id:'stored-project',name:'已有合法记录',description:'完整原存档必须保留',kind:'桌面应用',status:'active',updated:'2020-12-31',version:'0.1.0'};
type ReadControl={failRead:boolean;failWrite:''|'backup'|'primary';writes:{key:string;value:string}[];raw:()=>string|null};
const readControl=(page:Page)=>page.evaluate(()=>{
 const control=(window as typeof window & {recordReadControl:ReadControl}).recordReadControl;
 return {raw:control.raw(),writes:control.writes};
});
async function loadArchive(page:Page,raw:string|null,failRead=false){
 await page.evaluate(raw=>{if(raw===null)localStorage.removeItem('mono-records-v1');else localStorage.setItem('mono-records-v1',raw);},raw);
 await page.addInitScript(({failRead})=>{
  const get=Storage.prototype.getItem,set=Storage.prototype.setItem;
  const control:ReadControl={failRead,failWrite:'',writes:[],raw:()=>get.call(localStorage,'mono-records-v1')};
  Object.assign(window,{recordReadControl:control});
  Storage.prototype.getItem=function(key){
   if(key==='mono-records-v1'&&control.failRead)throw new DOMException('Injected read failure','SecurityError');
   return get.call(this,key);
  };
  Storage.prototype.setItem=function(key,value){
   if(key==='mono-records-v1'||key.startsWith('mono-records-v1-backup-')){
    control.writes.push({key,value});
    if(control.failWrite==='primary'&&key==='mono-records-v1'||control.failWrite==='backup'&&key.startsWith('mono-records-v1-backup-')){
     throw new DOMException('Injected restore write failure','QuotaExceededError');
    }
   }
   set.call(this,key,value);
  };
 },{failRead});
 await page.reload();
}
for(const theme of ['light','dark'])for(const [label,raw] of [
 ['mixed legal and illegal records',JSON.stringify([validRecord,{...validRecord,id:'invalid-project',status:'unknown'}])],
 ['broken JSON','[{"broken":'],
 ['empty project ID',JSON.stringify([validRecord,{...validRecord,id:'',name:'空 ID 项目'}])],
 ['whitespace project ID',JSON.stringify([validRecord,{...validRecord,id:' \t\n',name:'空白 ID 项目'}])],
 ['duplicate project ID',JSON.stringify([validRecord,{...validRecord,name:'重复 ID 项目'}])],
]){
 test(`${label} protect the entire archive through ordinary operations and navigation / ${theme}`,async({page})=>{
  await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);
  await loadArchive(page,raw);
  await expect(page.getByText('项目记录格式异常，原存档已保留',{exact:true})).toBeVisible();
  await expect(page.locator('tbody tr')).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Desktop Studio',exact:true})).toHaveCount(0);
  await expect(page.getByRole('button',{name:validRecord.name,exact:true})).toHaveCount(0);
  await create(page,'受保护会话项目');
  await expect(page.getByText('原存档受保护 · 当前列表仅在本次会话中使用',{exact:true})).toBeVisible();
  await nav(page,'设置');
  await page.getByLabel('工作区名称').fill('普通设置操作');
  await page.getByRole('button',{name:'保存更改',exact:true}).click();
  await nav(page,'所有项目');
  await remove(page,'受保护会话项目');
  await create(page,'另一个会话项目');
  await expect(page.getByRole('button',{name:'重试保存记录'})).toHaveCount(0);
  expect(await readControl(page)).toEqual({raw,writes:[]});
  await page.reload();
  await expect(page.getByText('项目记录格式异常，原存档已保留',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'另一个会话项目',exact:true})).toHaveCount(0);
  expect(await readControl(page)).toEqual({raw,writes:[]});
 });
}
test('read failure remains protected until an explicit successful reread',async({page})=>{
 const raw=JSON.stringify([validRecord]);
 await loadArchive(page,raw,true);
 await expect(page.getByText('无法读取项目记录',{exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:'恢复示例记录'})).toHaveCount(0);
 await expect(page.locator('tbody tr')).toHaveCount(0);
 await create(page,'未读存档时的会话项目');
 await nav(page,'组件实验室');await nav(page,'所有项目');
 await expect(page.getByText('无法读取项目记录',{exact:true})).toBeVisible();
 expect(await readControl(page)).toEqual({raw,writes:[]});
 await page.evaluate(()=>(window as typeof window & {recordReadControl:ReadControl}).recordReadControl.failRead=false);
 // Read access returning does not itself release the write guard.
 await create(page,'恢复读取前仍不可覆盖');
 expect(await readControl(page)).toEqual({raw,writes:[]});
 await page.getByRole('button',{name:'重新读取记录',exact:true}).click();
 await expect(page.getByRole('button',{name:validRecord.name,exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:'未读存档时的会话项目',exact:true})).toHaveCount(0);
 await create(page,'成功读取后新增');
 expect((await stored(page)).map(record=>record.name)).toEqual(['成功读取后新增',validRecord.name]);
});
test('a valid empty archive stays empty across reloads and supports normal saves',async({page})=>{
 await loadArchive(page,'[]');
 await expect(page.getByText('从你的第一个项目开始',{exact:true})).toBeVisible();
 await expect(page.getByRole('alert')).toHaveCount(0);
 expect(await readControl(page)).toEqual({raw:'[]',writes:[]});
 await create(page,'空存档中的新项目');
 expect((await stored(page)).map(record=>record.name)).toEqual(['空存档中的新项目']);
 await remove(page,'空存档中的新项目');
 await page.reload();
 await expect(page.getByText('从你的第一个项目开始',{exact:true})).toBeVisible();
 expect(await readControl(page)).toEqual({raw:'[]',writes:[]});
});
test('first use shows examples without eagerly persisting them',async({page})=>{
 await loadArchive(page,null);
 await expect(page.locator('tbody tr')).toHaveCount(7);
 await expect(page.getByText('首次使用 · 本地示例数据尚未保存',{exact:true})).toBeVisible();
 expect(await readControl(page)).toEqual({raw:null,writes:[]});
 await create(page,'首次保存');
 expect(await stored(page)).toHaveLength(8);
 await page.reload();
 await expect(page.getByRole('button',{name:'首次保存',exact:true})).toBeVisible();
});
for(const [label,raw] of [
 ['malformed record',JSON.stringify([validRecord,{illegal:true}])],
 ['duplicate project ID',JSON.stringify([validRecord,{...validRecord,name:'重复 ID 项目'}],null,2)],
])test(`restoring examples is explicit and keeps the exact complete ${label} archive in a backup`,async({page})=>{
 await loadArchive(page,raw);
 await page.getByRole('button',{name:'恢复示例记录',exact:true}).click();
 const dialog=page.getByRole('alertdialog',{name:'恢复示例记录？',exact:true});
 await dialog.getByRole('button',{name:'取消',exact:true}).click();
 await expect(page.locator('.ui-dialog')).toHaveCount(0);
 expect(await readControl(page)).toEqual({raw,writes:[]});
 await page.getByRole('button',{name:'恢复示例记录',exact:true}).click();
 await dialog.getByRole('button',{name:'备份并恢复示例',exact:true}).click();
 await expect(page.locator('.ui-dialog')).toHaveCount(0);
 await expect(page.locator('tbody tr')).toHaveCount(7);
 const result=await readControl(page);
 expect(result.writes).toHaveLength(2);
 expect(result.writes[0]).toEqual({key:expect.stringMatching(/^mono-records-v1-backup-/),value:raw});
 expect(result.writes[1].key).toBe('mono-records-v1');
 expect(await page.evaluate(key=>localStorage.getItem(key),result.writes[0].key)).toBe(raw);
 await expect(page.getByText(`已恢复示例。原始内容保留在本地存储键 ${result.writes[0].key}。`,{exact:true})).toBeVisible();
 await page.reload();await expect(page.locator('tbody tr')).toHaveCount(7);
});
for(const failWrite of ['backup','primary'] as const){
 test(`failed ${failWrite} write during explicit restore keeps the archive protected`,async({page})=>{
  const raw='[{"broken":';
  await loadArchive(page,raw);
  await page.evaluate(failWrite=>(window as typeof window & {recordReadControl:ReadControl}).recordReadControl.failWrite=failWrite,failWrite);
  await page.getByRole('button',{name:'恢复示例记录',exact:true}).click();
  await page.getByRole('button',{name:'备份并恢复示例',exact:true}).click();
  await expect(page.locator('.ui-dialog')).toHaveCount(0);
  await expect(page.getByText(/恢复示例失败：Injected restore write failure/)).toBeVisible();
  const result=await readControl(page);
  expect(result.raw).toBe(raw);
  expect(result.writes).toHaveLength(failWrite==='backup'?1:2);
  const backupKey=result.writes[0].key;
  expect(await page.evaluate(key=>localStorage.getItem(key),backupKey)).toBe(failWrite==='backup'?null:raw);
  if(failWrite==='primary')await expect(page.getByText(new RegExp(`原始内容已备份到本地存储键 ${backupKey}`))).toBeVisible();
  await create(page,'恢复失败后普通新增');
  expect(await readControl(page)).toEqual(result);
 });
}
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
