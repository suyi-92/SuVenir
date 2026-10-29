import path from 'node:path';
import {expect,test,type Page} from '@playwright/test';

const fixture=(query='')=>`/@fs/${path.resolve('tests/visual-fixtures/task-list.html').replaceAll('\\','/')}?${query}`;
const list=(page:Page)=>page.getByRole('list',{name:'契约任务',exact:true});
const task=(page:Page,id:string)=>page.locator(`[data-task-id="${id}"]`);
const button=(page:Page,name:string)=>page.getByRole('button',{name,exact:true});
const action=(page:Page,id:string,name:string)=>task(page,id).getByRole('button',{name,exact:true});
const requests=(page:Page)=>page.getByLabel('请求记录',{exact:true});
async function retained(page:Page,name:string){await button(page,name).evaluate(element=>(element as HTMLButtonElement).click());}
async function freeze(page:Page){const now=new Date('2026-10-24T05:00:00Z');await page.clock.install({time:now});await page.clock.pauseAt(now);}

test('all task states use controlled text, Progress rules and allowed action intersection',async({page})=>{
 await page.goto(fixture());await expect(list(page)).toHaveCount(1);await expect(list(page).getByRole('listitem')).toHaveCount(6);
 await expect(list(page).getByRole('listitem',{name:'同名任务',exact:true})).toHaveCount(2);
 for(const [id,status] of [['queued','等待中'],['running','进行中'],['succeeded','已完成'],['failed','失败'],['cancelled','已取消']] as const)await expect(task(page,id).locator('.ui-task-status')).toHaveText(status);
 for(const id of ['queued','running']){await expect(action(page,id,'取消')).toBeEnabled();await expect(action(page,id,'重试')).toHaveCount(0);}
 for(const id of ['failed','cancelled']){await expect(action(page,id,'重试')).toBeEnabled();await expect(action(page,id,'取消')).toHaveCount(0);}
 await expect(task(page,'succeeded').getByRole('button')).toHaveCount(1);await expect(action(page,'succeeded','查看日志')).toBeEnabled();
 await expect(task(page,'queued').getByRole('progressbar')).not.toHaveAttribute('aria-valuenow');
 await expect(task(page,'running').getByRole('progressbar')).toHaveAttribute('aria-valuenow','100');await expect(task(page,'running')).toHaveAttribute('data-task-status','running');
 await expect(task(page,'failed').getByRole('progressbar')).toHaveAttribute('aria-valuenow','30');await expect(task(page,'failed').getByRole('progressbar')).toHaveAttribute('aria-valuemax','200');
 for(const id of ['succeeded','cancelled']){await expect(task(page,id).getByRole('progressbar')).toHaveCount(0);await expect(task(page,id).locator('.ui-spinner')).toHaveCount(0);await expect(task(page,id)).toContainText('最后进度未知');}
 await expect(task(page,' spaced ').getByRole('progressbar')).toHaveAttribute('aria-valuenow','0');await expect(task(page,' spaced ').getByRole('progressbar')).toHaveAttribute('aria-valuemax','100');
 await expect(list(page)).not.toHaveAttribute('aria-live');await expect(list(page)).not.toHaveAttribute('aria-busy');await expect(list(page).locator('[role="status"],[role="alert"]')).toHaveCount(0);
 await expect(list(page).locator('li[tabindex="-1"]')).toHaveCount(6);await expect(requests(page)).toHaveText('[]');
});

test('unknown queued and running progress stops its waiting indicator when the caller reports failure',async({page})=>{
 await page.emulateMedia({reducedMotion:'no-preference'});await page.goto(fixture());const current=task(page,'queued');
 for(const status of ['queued','running']){
  if(status==='running')await button(page,'外部未知进度运行').click();
  await expect(current).toHaveAttribute('data-task-status',status);
  const bar=current.getByRole('progressbar');await expect(bar).not.toHaveAttribute('aria-valuenow');
  await expect(bar).toHaveAttribute('aria-valuetext','进度未知');await expect(bar.locator('.ui-progress-indicator')).toHaveCSS('animation-name','ui-progress-travel');
 }
 await button(page,'外部失败队列').click();await expect(current).toHaveAttribute('data-task-status','failed');
 await expect(current.getByRole('progressbar')).toHaveCount(0);await expect(current.locator('.ui-spinner')).toHaveCount(0);
 await expect(current).toContainText('最后进度未知，任务已结束');await expect(current).toContainText('模拟转换失败');
 await expect(requests(page)).toHaveText('[]');
});

for(const query of ['no-callback','no-actions'])test(`${query} renders no inert operation entry`,async({page})=>{await page.goto(fixture(query));await expect(list(page).getByRole('button')).toHaveCount(0);});

test('rejected requests preserve state, error and button focus; later independent requests remain possible',async({page})=>{
 await page.goto(fixture('reject'));const retry=action(page,'failed','重试');await retry.click();await expect(retry).toBeFocused();await expect(task(page,'failed')).toHaveAttribute('data-task-status','failed');await expect(task(page,'failed')).toContainText('持续错误');
 await page.keyboard.press('Enter');await expect(requests(page)).toHaveText('["failed:retry","failed:retry"]');await expect(retry).toBeEnabled();await expect(task(page,'failed').getByRole('progressbar')).toHaveAttribute('aria-valuenow','30');
});

test('accepted pending prevents cancel/retry duplicates, keeps view available and preserves error until business acceptance',async({page})=>{
 await freeze(page);await page.goto(fixture('hold'));await action(page,'failed','重试').click();await expect(task(page,'failed')).toBeFocused();await expect(action(page,'failed','重试')).toBeDisabled();await expect(action(page,'failed','查看日志')).toBeEnabled();
 await expect(task(page,'failed')).toContainText('持续错误');await expect(task(page,'failed')).toHaveAttribute('data-task-status','failed');await expect(task(page,'failed')).toContainText('重试请求处理中');
 await action(page,'failed','查看日志').click();await expect(requests(page)).toHaveText('["failed:retry","failed:view"]');await expect(page.getByLabel('接受记录')).toHaveText('["failed:retry"]');
 await retained(page,'外部挂起取消');await expect(action(page,'queued','取消')).toBeDisabled();await expect(action(page,'queued','查看日志')).toBeEnabled();await action(page,'queued','查看日志').focus();await retained(page,'外部禁用队列');await expect(task(page,'queued')).toBeFocused();await expect(action(page,'queued','查看日志')).toBeDisabled();
});

test('caller synchronously occupies accepted action before delayed pending commits',async({page})=>{
 await freeze(page);await page.goto(fixture('delay&hold'));await action(page,'queued','取消').evaluate(element=>{(element as HTMLButtonElement).click();(element as HTMLButtonElement).click();});
 await expect(page.getByLabel('接受记录')).toHaveText('["queued:cancel"]');await expect(task(page,'queued')).toHaveAttribute('data-task-status','queued');await expect(action(page,'queued','取消')).toBeEnabled();
 await action(page,'queued','取消').focus();await page.clock.runFor(120);await expect(action(page,'queued','取消')).toBeDisabled();await expect(task(page,'queued')).toBeFocused();
});

test('real double click and subsequent keyboard activation cannot repeat an accepted operation',async({page})=>{
 await freeze(page);await page.goto(fixture('hold'));await action(page,'queued','取消').dblclick();
 await expect(action(page,'queued','取消')).toBeDisabled();await expect(task(page,'queued')).toBeFocused();await expect(page.getByLabel('接受记录')).toHaveText('["queued:cancel"]');
 await page.keyboard.press('Enter');await page.keyboard.press('Space');await expect(page.getByLabel('接受记录')).toHaveText('["queued:cancel"]');
 await page.keyboard.press('Tab');await expect(action(page,'queued','查看日志')).toBeFocused();await page.keyboard.press('Enter');await expect(requests(page)).toHaveText('["queued:cancel","queued:view"]');
});

test('pending changes leave a focused view action available and focused',async({page})=>{
 await page.goto(fixture('reject'));await action(page,'queued','查看日志').focus();await retained(page,'外部挂起取消');await expect(action(page,'queued','查看日志')).toBeFocused();await expect(action(page,'queued','查看日志')).toBeEnabled();
 await retained(page,'外部完成队列');await expect(action(page,'queued','查看日志')).toBeFocused();await expect(action(page,'queued','取消')).toHaveCount(0);await expect(requests(page)).toHaveText('[]');
});

test('delayed accepted request has no optimistic result and settles on original task identity',async({page})=>{
 await freeze(page);await page.goto(fixture());await action(page,'queued','取消').click();await expect(task(page,'queued')).toHaveAttribute('data-task-status','queued');await expect(task(page,'queued')).toBeFocused();await page.clock.runFor(120);
 await expect(task(page,'queued')).toHaveAttribute('data-task-status','cancelled');await expect(action(page,'queued','重试')).toBeEnabled();await expect(task(page,'queued')).toBeFocused();
});

for(const command of ['外部挂起取消','外部禁用队列','外部移除队列动作','外部完成队列'])test(`focused action changed by ${command} returns to same stable row`,async({page})=>{
 await page.goto(fixture('reject'));await action(page,'queued','取消').focus();await retained(page,command);await expect(task(page,'queued')).toBeFocused();await expect(requests(page)).toHaveText('[]');
});

test('row removal chooses next old survivor, previous survivor, then named empty state',async({page})=>{
 await page.goto(fixture());await action(page,'queued','取消').focus();await retained(page,'删除队列');await expect(task(page,'running')).toBeFocused();
 await retained(page,'删除运行');await expect(task(page,'succeeded')).toBeFocused();await task(page,' spaced ').focus();await retained(page,'删除末行');await expect(task(page,'cancelled')).toBeFocused();
 await retained(page,'清空任务');await expect(page.getByRole('group',{name:'契约任务',exact:true})).toBeFocused();await expect(page.getByRole('group',{name:'契约任务',exact:true})).toHaveText('没有合成任务');await expect(requests(page)).toHaveText('[]');
});

test('replacing all task IDs restores owned button or row focus to the first new task without callbacks',async({page})=>{
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
 await page.goto(fixture());
 for(const source of ['button','row']){
  if(source==='button')await action(page,'queued','取消').focus();else await task(page,'running').focus();
  await retained(page,'整批替换任务');
  await expect(list(page).getByRole('listitem')).toHaveCount(2);await expect(task(page,'new-first')).toBeFocused();
  await expect(task(page,'new-first')).toHaveAccessibleName('新批次首任务');await expect(task(page,'new-second')).toBeVisible();
  await expect(page.locator('[data-task-empty]')).toHaveCount(0);await expect(requests(page)).toHaveText('[]');await expect(page.getByLabel('接受记录')).toHaveText('[]');
  await retained(page,'恢复任务');
 }
 expect(errors).toEqual([]);
});

test('replacing all task IDs preserves focus and text in an external input without callbacks',async({page})=>{
 await page.goto(fixture());const field=page.getByLabel('任务外字段',{exact:true});await field.fill('正在编辑');
 await retained(page,'整批替换任务');await expect(list(page).getByRole('listitem')).toHaveCount(2);
 await expect(field).toBeFocused();await expect(field).toHaveValue('正在编辑');await expect(requests(page)).toHaveText('[]');await expect(page.getByLabel('接受记录')).toHaveText('[]');
});

test('ordinary rerenders, progress ticks, other rows and reorder retain focused button and node identity',async({page})=>{
 await page.goto(fixture('reject'));const cancel=action(page,'queued','取消');await cancel.focus();await cancel.evaluate(element=>(element as HTMLElement).dataset.identity='stable');
 for(const command of ['普通重渲染','进度更新','外部倒序','删除运行']){await retained(page,command);await expect(cancel).toBeFocused();await expect(cancel).toHaveAttribute('data-identity','stable');}
 await expect(requests(page)).toHaveText('[]');
});

test('external fields, body, Dialog and a newly focused commit target are never stolen',async({page})=>{
 await page.goto(fixture());await page.getByLabel('任务外字段',{exact:true}).focus();await retained(page,'外部禁用队列');await expect(page.getByLabel('任务外字段',{exact:true})).toBeFocused();
 await page.evaluate(()=>{(document.activeElement as HTMLElement)?.blur();});await retained(page,'删除队列');expect(await page.evaluate(()=>document.activeElement===document.body)).toBe(true);
 await retained(page,'恢复任务');await button(page,'打开外围弹窗').click();await page.getByLabel('弹窗外部字段',{exact:true}).focus();await retained(page,'弹窗中禁用队列');await expect(page.getByLabel('弹窗外部字段',{exact:true})).toBeFocused();
 await page.goto(fixture('focus-outside&hold'));await action(page,'queued','取消').click();await expect(page.getByLabel('任务外字段',{exact:true})).toBeFocused();await expect(action(page,'queued','取消')).toBeDisabled();
});

test('duplicate and empty IDs fail closed with one diagnostic per invalid episode and recover without callbacks',async({page})=>{
 const warnings:string[]=[],errors:string[]=[];page.on('console',message=>{if(message.type()==='warning')warnings.push(message.text());if(message.type()==='error')errors.push(message.text());});
 await page.goto(fixture());await retained(page,'重复任务身份');await expect(list(page)).toHaveCount(0);await expect(page.getByRole('group',{name:'契约任务：数据无效'})).toContainText('任务 ID 必须唯一且非空');await retained(page,'普通重渲染');await retained(page,'空任务身份');await expect(page.locator('[data-task-id]')).toHaveCount(0);
 expect(warnings.filter(value=>value.startsWith('TaskList：'))).toHaveLength(1);expect(errors.filter(value=>/key/.test(value))).toEqual([]);await retained(page,'恢复任务');await expect(list(page).getByRole('listitem')).toHaveCount(6);await expect(requests(page)).toHaveText('[]');
});

test('normal Tab order excludes row fallback containers and no callbacks happen on unmount',async({page})=>{
 await page.goto(fixture('reject'));await page.getByLabel('任务前字段',{exact:true}).focus();await page.keyboard.press('Tab');await expect(action(page,'queued','取消')).toBeFocused();await page.keyboard.press('Tab');await expect(action(page,'queued','查看日志')).toBeFocused();
 await retained(page,'卸载任务');await expect(page.locator('.ui-task-list')).toHaveCount(0);await expect(requests(page)).toHaveText('[]');expect(await page.evaluate(()=>document.activeElement===document.body)).toBe(true);
});

for(const theme of ['light','dark'])test(`long labels/errors fit narrow ${theme} container with visible fallback focus`,async({page})=>{
 await page.addInitScript(value=>localStorage.setItem('mono-theme',value),theme);await page.goto(fixture('narrow'));await task(page,' spaced ').focus();await expect(task(page,' spaced ')).toBeFocused();
 const layout=await page.locator('.ui-task-list').evaluate(element=>({client:element.clientWidth,scroll:element.scrollWidth,document:document.documentElement.scrollWidth,viewport:innerWidth}));expect(layout.scroll).toBeLessThanOrEqual(layout.client+1);expect(layout.document).toBeLessThanOrEqual(layout.viewport+1);
 expect(await task(page,' spaced ').evaluate(element=>getComputedStyle(element).outlineStyle)).not.toBe('none');await expect(list(page).locator('[role="status"],[role="alert"]')).toHaveCount(0);
});
