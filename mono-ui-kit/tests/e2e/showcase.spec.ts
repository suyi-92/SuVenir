import {test,expect,type Page} from '@playwright/test';
const nav=(page:Page,name:string)=>page.getByRole('navigation',{name:'主导航'}).getByRole('button',name==='所有项目'?{name:/^所有项目(?: \d+)?$/}:{name,exact:true});
const scene=(page:Page,name:string)=>page.getByRole('navigation',{name:'组件展厅页面'}).getByRole('button',{name,exact:true});
const task=(page:Page,id:string)=>page.getByTestId('task-log-examples').locator(`[data-task-id="${id}"]`);
async function enterTasks(page:Page){await page.goto('/');await nav(page,'界面模板').click();await scene(page,'任务与日志').click();}

for(const theme of ['light','dark'])for(const viewport of [{width:1280,height:880},{width:960,height:680}])test(`showcase discovery, all five scenes and old pages / ${theme} / ${viewport.width}`,async({page})=>{
 await page.setViewportSize(viewport);await page.emulateMedia({reducedMotion:'reduce'});await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));await page.goto('/');await expect(page.getByRole('heading',{name:'所有项目',exact:true})).toBeVisible();
 await page.getByRole('button',{name:'查看全部组件效果',exact:true}).click();await expect(scene(page,'项目工作台')).toHaveAttribute('aria-pressed','true');await expect(page.locator('tbody tr')).toHaveCount(5);
 for(const name of ['项目工作台','参数与设置','资源浏览','任务与日志','全组件图鉴']){
  await scene(page,name).click();await expect(page.getByRole('heading',{name:'界面模板 · 组件展厅',exact:true})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);expect(await page.locator('.ui-main').evaluate(node=>node.scrollWidth<=node.clientWidth+1)).toBe(true);
  await expect(page.getByRole('button',{name:'重置此场景',exact:true})).toBeVisible();
 }
 await nav(page,'设置').click();await expect(page.getByRole('textbox',{name:'工作区名称',exact:true})).toBeVisible();await nav(page,'组件实验室').click();await expect(page.locator('.lab-section')).toHaveAttribute('id','lab-buttons');await nav(page,'版本与交接').click();await expect(page.getByRole('heading',{name:'版本与交接',exact:true})).toBeVisible();expect(errors).toEqual([]);
});

test('showcase scenes and reset preserve preexisting project/preference bytes and unrelated notifications',async({page})=>{
 await page.clock.install({time:new Date('2026-10-24T08:00:00Z')});await page.clock.pauseAt(new Date('2026-10-24T08:00:01Z'));await page.emulateMedia({reducedMotion:'reduce'});
 const preferences=JSON.stringify({workspace:'展厅隔离检查',compact:false,showVersion:true}),records=JSON.stringify([{id:'showcase-protected',name:'原始项目',description:'保留原文',kind:'桌面应用',status:'active',updated:'2026-10-24',version:'0.4.0'}]);
 await page.addInitScript(({preferences,records})=>{localStorage.setItem('mono-preferences',preferences);localStorage.setItem('mono-records-v1',records);Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:()=>Promise.resolve()}});},{preferences,records});await page.goto('/');
 await page.getByRole('button',{name:'更多操作：原始项目',exact:true}).click();await page.getByRole('menuitem',{name:'复制项目名称',exact:true}).click();await expect(page.locator('.ui-toast-message')).toHaveText('已复制项目名称：原始项目');
 await nav(page,'界面模板').click();for(const name of ['项目工作台','参数与设置','资源浏览','任务与日志','全组件图鉴']){await scene(page,name).click();await page.getByRole('button',{name:'重置此场景',exact:true}).click();}
 expect(await page.evaluate(()=>({preferences:localStorage.getItem('mono-preferences'),records:localStorage.getItem('mono-records-v1')}))).toEqual({preferences,records});await expect(page.locator('.ui-toast-message')).toHaveText('已复制项目名称：原始项目');
 await nav(page,'所有项目').click();await expect(page.getByRole('button',{name:'原始项目',exact:true})).toBeVisible();
});

test('showcase tasks execute, cancel, retain failed attempt, retry and reset stale work',async({page})=>{
 await page.clock.install({time:new Date('2026-10-24T08:00:00Z')});await page.clock.pauseAt(new Date('2026-10-24T08:00:01Z'));await page.emulateMedia({reducedMotion:'reduce'});await enterTasks(page);
 await expect(page.getByRole('region',{name:'当前尝试日志',exact:true}).locator('[data-log-id]')).toHaveCount(12);
 await page.getByRole('button',{name:'开始模拟批处理',exact:true}).click();await task(page,'waiting').getByRole('button',{name:'取消',exact:true}).click();await expect(task(page,'waiting')).toHaveAttribute('data-task-status','queued');await page.clock.runFor(850);await expect(task(page,'waiting')).toHaveAttribute('data-task-status','cancelled');
 await page.clock.runFor(1800);await expect(task(page,'inspect')).toHaveAttribute('data-task-status','failed');await task(page,'inspect').getByRole('button',{name:'查看日志',exact:true}).click();await expect(page.getByLabel('当前日志尝试',{exact:true})).toHaveText('1');await task(page,'inspect').getByRole('button',{name:'重试',exact:true}).click();await page.clock.runFor(850);await expect(page.getByLabel('当前日志尝试',{exact:true})).toHaveText('2');
 await page.getByRole('button',{name:'重置此场景',exact:true}).click();await page.clock.runFor(6000);await expect(page.getByTestId('task-log-examples').locator('[data-task-status="queued"]')).toHaveCount(3);await expect(page.getByLabel('当前日志尝试',{exact:true})).toHaveText('0');await expect(page.getByRole('region',{name:'当前尝试日志',exact:true}).locator('[data-log-id]')).toHaveCount(12);
 await page.getByRole('button',{name:'开始模拟批处理',exact:true}).click();await scene(page,'资源浏览').click();await page.clock.runFor(6000);await scene(page,'任务与日志').click();await expect(page.getByTestId('task-log-examples').locator('[data-task-status="running"]')).toHaveCount(0);
});

test('showcase task clipboard waits for actual Promise and reset invalidates late completion',async({page})=>{
 await page.emulateMedia({reducedMotion:'reduce'});await page.addInitScript(()=>{(window as any).showcaseCopies=[];Object.defineProperty(navigator,'clipboard',{value:{writeText:(text:string)=>new Promise((resolve,reject)=>(window as any).showcaseCopies.push({text,resolve,reject}))},configurable:true});});await enterTasks(page);
 await page.getByRole('button',{name:'复制筛选日志',exact:true}).click();await expect(page.locator('.ui-toast')).toHaveCount(0);await page.evaluate(()=>(window as any).showcaseCopies[0].reject(new Error('test')));await expect(page.getByRole('alert')).toContainText('复制筛选日志失败');
 await page.getByRole('button',{name:'重试复制筛选日志',exact:true}).click();await page.getByRole('button',{name:'重置此场景',exact:true}).click();await page.evaluate(()=>(window as any).showcaseCopies[1].resolve());await expect(page.locator('.ui-toast')).toHaveCount(0);await expect(page.getByRole('alert')).toHaveCount(0);
 await page.getByRole('button',{name:'复制筛选日志',exact:true}).click();await page.evaluate(()=>(window as any).showcaseCopies[2].resolve());await expect(page.locator('.ui-toast-message')).toContainText('共 12 条');
 await scene(page,'资源浏览').click();await expect(page.locator('.ui-toast')).toHaveCount(0);
});
