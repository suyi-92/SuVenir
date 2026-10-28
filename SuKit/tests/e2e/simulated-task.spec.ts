import {test,expect,type Page} from '@playwright/test';
async function setup(page:Page){
 await page.clock.install({time:new Date('2026-10-22T12:00:00Z')});await page.clock.pauseAt(new Date('2026-10-22T12:00:01Z'));
 await page.goto('/');await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'组件实验室'}).click();
 await page.getByRole('button',{name:'状态与反馈',exact:true}).click();
}
test('simulated task prepares, reports determinate progress, cancels without completion and ignores the old run on restart',async({page})=>{
 await setup(page);await page.getByRole('button',{name:'开始模拟任务',exact:true}).click();const bar=page.getByRole('progressbar',{name:'模拟任务进度'});
 await expect(page.getByRole('status').filter({hasText:'模拟任务准备中'})).toBeVisible();await expect(bar).not.toHaveAttribute('aria-valuenow');
 await page.clock.runFor(1500);await expect(bar).toHaveAttribute('aria-valuenow','20');await page.getByRole('button',{name:'取消模拟任务',exact:true}).click();
 await page.clock.runFor(6000);await expect(page.getByText('模拟任务已取消',{exact:true})).toBeVisible();await expect(page.locator('.ui-toast')).toHaveCount(0);await expect(bar).toHaveCount(0);
 await page.getByRole('button',{name:'重新开始模拟任务',exact:true}).click();await page.clock.runFor(1500);await expect(bar).toHaveAttribute('aria-valuenow','20');
 await page.getByRole('button',{name:'重新开始模拟任务',exact:true}).click();await page.clock.runFor(2500);await expect(bar).toHaveAttribute('aria-valuenow','40');await expect(page.locator('.ui-toast')).toHaveCount(0);
 await page.clock.runFor(1400);await expect(bar).toHaveAttribute('aria-valuenow','100');await expect(page.locator('.ui-toast-message')).toHaveText('模拟任务已完成，未执行真实文件操作。');
 await expect(page.getByText('模拟任务完成',{exact:true})).toBeVisible();await expect(page.locator('.ui-notice').filter({hasText:'模拟任务完成'})).not.toHaveAttribute('role');
});
test('task failure stays readable with retry; leaving the lab cleans the old callbacks and notices',async({page})=>{
 await setup(page);await page.getByRole('checkbox',{name:'模拟任务失败（在 60% 停止）',exact:true}).click();await page.getByRole('button',{name:'开始模拟任务',exact:true}).click();await page.clock.runFor(5000);
 await expect(page.getByRole('alert').filter({hasText:'模拟任务失败'})).toBeVisible();await expect(page.getByRole('button',{name:'重试模拟任务',exact:true})).toBeVisible();await expect(page.locator('.ui-toast')).toHaveCount(0);
 await page.clock.runFor(10000);await expect(page.getByRole('alert').filter({hasText:'模拟任务失败'})).toBeVisible();
 await page.getByRole('checkbox',{name:'模拟任务失败（在 60% 停止）',exact:true}).click();await page.getByRole('button',{name:'重试模拟任务',exact:true}).click();await page.clock.runFor(1500);
 await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'所有项目'}).click();await page.clock.runFor(10000);await expect(page.locator('.ui-toast')).toHaveCount(0);
 await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'组件实验室'}).click();await page.getByRole('button',{name:'状态与反馈',exact:true}).click();await expect(page.getByRole('button',{name:'开始模拟任务',exact:true})).toBeVisible();await expect(page.getByRole('progressbar',{name:'模拟任务进度'})).toHaveCount(0);
});

test('a successful copy Toast leaves a record read error and its retry visible',async({page})=>{
 await page.clock.install({time:new Date('2026-10-22T12:00:00Z')});await page.clock.pauseAt(new Date('2026-10-22T12:00:01Z'));
 await page.addInitScript(()=>{
  localStorage.setItem('mono-records-v1','protected archive');
  const get=Storage.prototype.getItem;Storage.prototype.getItem=function(key){if(this===localStorage&&key==='mono-records-v1')throw new DOMException('Injected read denial','SecurityError');return get.call(this,key);};
  Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:()=>Promise.resolve()}});
 });
 await page.goto('/');const error=page.getByRole('alert').filter({hasText:'无法读取项目记录'});await expect(error).toBeVisible();
 await page.getByRole('button',{name:'新建项目',exact:true}).first().click();const dialog=page.getByRole('dialog',{name:'新建项目'});await dialog.getByRole('textbox',{name:'项目名称',exact:true}).fill('读取异常下的会话项目');await dialog.getByRole('button',{name:'新建项目',exact:true}).click();await page.getByRole('button',{name:'返回所有项目',exact:true}).click();
 await page.getByRole('button',{name:'更多操作：读取异常下的会话项目',exact:true}).click();await page.getByRole('menuitem',{name:'复制项目名称'}).click();
 await expect(page.locator('.ui-toast-message')).toHaveText('已复制项目名称：读取异常下的会话项目');await expect(error).toBeVisible();await expect(page.getByRole('button',{name:'重新读取记录',exact:true})).toBeVisible();
 await page.clock.runFor(6000);await expect(page.locator('.ui-toast')).toHaveCount(0);await expect(error).toBeVisible();
});
for(const theme of ['light','dark'] as const){
 test(`copy Toast waits for success; unsaved records and settings errors stay persistent / ${theme}`,async({page})=>{
  await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await page.goto('/');
  await page.evaluate(()=>{
   Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:()=>new Promise<void>(resolve=>(window as any).copyDone=resolve)}});
   const set=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(key==='mono-records-v1'||key==='mono-preferences')throw new DOMException('Injected failure','QuotaExceededError');set.call(this,key,value);};
  });
  await page.getByRole('button',{name:'更多操作：文件整理助手',exact:true}).click();await page.getByRole('menuitem',{name:'删除项目'}).click();await page.getByRole('button',{name:'确认删除'}).click();await expect(page.getByText('项目变更尚未保存到此设备',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'更多操作：Desktop Studio',exact:true}).click();await page.getByRole('menuitem',{name:'复制项目名称'}).click();await expect(page.locator('.ui-toast')).toHaveCount(0);
  await page.evaluate(()=>(window as any).copyDone());await expect(page.locator('.ui-toast-message')).toHaveText('已复制项目名称：Desktop Studio');await expect(page.locator('.ui-notice').filter({hasText:'已复制项目名称'})).toHaveCount(0);await expect(page.getByRole('button',{name:'重试保存记录'})).toBeVisible();
  await page.getByRole('button',{name:'关闭通知：已复制项目名称：Desktop Studio',exact:true}).click();
  await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'设置',exact:true}).click();await page.getByRole('textbox',{name:'工作区名称'}).fill('失败后仍应用的工作区');await page.getByRole('button',{name:'保存更改',exact:true}).click();
  await expect(page.getByRole('alert').filter({hasText:'设置已应用，但本地保存失败。'})).toBeVisible();await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'所有项目'}).click();
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:()=>Promise.reject(new Error('denied'))}}));await page.getByRole('button',{name:'更多操作：Desktop Studio',exact:true}).click();await page.getByRole('menuitem',{name:'复制项目名称'}).click();
  await expect(page.getByRole('alert').filter({hasText:'复制项目名称失败'})).toContainText('复制项目名称失败，请检查剪贴板权限后重试。');await expect(page.getByRole('button',{name:'重试复制项目名称'})).toBeVisible();await expect(page.locator('.ui-toast')).toHaveCount(0);
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:()=>Promise.resolve()}}));await page.getByRole('button',{name:'重试复制项目名称'}).click();await expect(page.locator('.ui-toast-message')).toHaveText('已复制项目名称：Desktop Studio');await expect(page.getByText('项目变更尚未保存到此设备',{exact:true})).toBeVisible();
  await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'设置',exact:true}).click();await expect(page.getByRole('alert').filter({hasText:'设置已应用，但本地保存失败。'})).toBeVisible();
 });
}
