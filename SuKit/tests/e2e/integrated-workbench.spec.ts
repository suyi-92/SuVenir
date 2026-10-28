import {test,expect,type Page} from '@playwright/test';
test.use({timezoneId:'Asia/Singapore'});

const workspace=(page:Page)=>page.getByTestId('integrated-workspace');
const nav=(page:Page,name:string)=>page.getByRole('navigation',{name:'主导航'}).getByRole('button',name==='所有项目'?{name:/^所有项目(?: \d+)?$/}:{name,exact:true});
const section=(page:Page,name:string)=>workspace(page).getByRole('navigation',{name:'项目工作区'}).getByRole('button',{name:new RegExp('^'+name+'(?: \\d+)?$')});
const result=(page:Page)=>page.getByTestId('workbench-result');
const tasks=(page:Page)=>workspace(page).locator('[data-task-id]');
async function choose(page:Page,label:string,option:string){await page.getByRole('combobox',{name:label,exact:true}).click();await page.getByRole('option',{name:option,exact:true}).click();}
async function freeze(page:Page){await page.clock.install({time:new Date('2026-10-25T04:00:00Z')});await page.clock.pauseAt(new Date('2026-10-25T04:00:01Z'));}
async function createProject(page:Page,name:string){
 await nav(page,'所有项目').click();await page.locator('.ui-page-header').getByRole('button',{name:'新建项目',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'新建项目',exact:true});await dialog.getByLabel('项目名称',{exact:true}).fill(name);await dialog.getByRole('button',{name:'新建项目',exact:true}).click();
 await expect(workspace(page)).toBeVisible();await expect(workspace(page).getByRole('heading',{name,exact:true})).toBeVisible();
 return (await workspace(page).getAttribute('data-project-id'))!;
}
async function openProject(page:Page,name:string){await nav(page,'所有项目').click();await page.getByRole('button',{name,exact:true}).click();await page.getByRole('dialog',{name,exact:true}).getByRole('button',{name:'打开工作区',exact:true}).click();await expect(workspace(page)).toBeVisible();}
async function addResource(page:Page,name:string,content:string,type:'text'|'json'='text'){
 await section(page,'资源').click();await workspace(page).getByRole('button',{name:'添加资源',exact:true}).first().click();
 const dialog=page.getByRole('dialog',{name:'添加资源',exact:true});await dialog.getByLabel('资源名称',{exact:true}).fill(name);
 if(type==='json'){await dialog.getByRole('combobox',{name:'资源类型',exact:true}).click();await page.getByRole('option',{name:'JSON',exact:true}).click();}
 await dialog.getByLabel('逻辑路径',{exact:true}).fill(`resources/${name}`);await dialog.getByLabel('文本内容',{exact:true}).fill(content);await dialog.getByRole('button',{name:'添加到项目',exact:true}).click();await expect(dialog).toHaveCount(0);
 await expect(workspace(page).getByRole('button',{name,exact:true})).toBeVisible();
}
async function checkResource(page:Page,name:string){await workspace(page).getByRole('checkbox',{name:`选择资源 ${name}`,exact:true}).check();}
async function selectResource(page:Page,name:string){await workspace(page).getByRole('button',{name,exact:true}).click();}
async function saveConfig(page:Page){await workspace(page).getByRole('button',{name:'保存配置',exact:true}).click();await page.clock.runFor(1000);await expect(workspace(page).getByRole('button',{name:'保存配置',exact:true})).toBeDisabled();}
async function begin(page:Page){await workspace(page).getByRole('button',{name:'开始处理',exact:true}).click();await expect(section(page,'任务与结果')).toHaveAttribute('aria-pressed','true');return (await workspace(page).locator('[data-run-id]').getAttribute('data-run-id'))!;}
async function finish(page:Page){await page.clock.runFor(20000);await expect(workspace(page).locator('[data-task-status="running"]')).toHaveCount(0);await expect(workspace(page).locator('[data-task-status="succeeded"]')).not.toHaveCount(0);await workspace(page).getByRole('button',{name:'生成结果',exact:true}).click();}

for(const theme of ['light','dark'] as const)test(`one project connects resources, identity notes, saved rules and background results / ${theme}`,async({page})=>{
 await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await freeze(page);await page.goto('/');
 const projectId=await createProject(page,'连续业务验收 A');
 await addResource(page,'说明 A.txt','  第一行\n第二行  ');await addResource(page,'数据 A.json','{"purpose":"connected","count":2}','json');
 await selectResource(page,'说明 A.txt');await page.getByLabel('预览备注',{exact:true}).fill('只属于 A1 的备注');await selectResource(page,'数据 A.json');await expect(page.getByLabel('预览备注',{exact:true})).toHaveValue('');await page.getByLabel('预览备注',{exact:true}).fill('只属于 A2 的备注');await selectResource(page,'说明 A.txt');await expect(page.getByLabel('预览备注',{exact:true})).toHaveValue('只属于 A1 的备注');
 await checkResource(page,'说明 A.txt');await checkResource(page,'数据 A.json');
 await section(page,'处理配置').click();const prefix=page.getByLabel('输出前缀',{exact:true});await prefix.fill('connected-A');await choose(page,'结果格式','JSON');await saveConfig(page);
 await section(page,'资源').click();await section(page,'处理配置').click();await expect(prefix).toHaveValue('connected-A');await expect(page.getByRole('button',{name:'保存配置',exact:true})).toBeDisabled();
 const runId=await begin(page);expect(runId).toBeTruthy();await page.clock.runFor(100);
 await section(page,'资源').click();await page.getByLabel('预览备注',{exact:true}).focus();await page.clock.runFor(100);await expect(page.getByLabel('预览备注',{exact:true})).toBeFocused();
 await openProject(page,'Desktop Studio');await expect(workspace(page)).not.toHaveAttribute('data-project-id',projectId);await section(page,'任务与结果').click();await expect(workspace(page).locator('[data-run-id]')).toHaveCount(0);await page.clock.runFor(1000);
 await openProject(page,'连续业务验收 A');await expect(workspace(page)).toHaveAttribute('data-project-id',projectId);await section(page,'任务与结果').click();await expect(workspace(page).locator('[data-run-id]')).toHaveAttribute('data-run-id',runId);expect(Number(await workspace(page).locator('[data-task-status="running"]').first().getByRole('progressbar').getAttribute('aria-valuenow'))).toBeGreaterThan(0);await finish(page);
 await expect(result(page)).toContainText('说明 A.txt');await expect(result(page)).toContainText('数据 A.json');await expect(result(page)).toContainText('connected-A');await expect(result(page)).toContainText('connected');
 const output=JSON.parse((await result(page).textContent())!);expect(output.projectId).toBe(projectId);expect(output.runId).toBe(runId);expect(output.prefix).toBe('connected-A');expect(output.summary.resourceCount).toBe(2);expect(output.resources.map((resource:{name:string;note:string})=>[resource.name,resource.note])).toEqual([['说明 A.txt','只属于 A1 的备注'],['数据 A.json','只属于 A2 的备注']]);expect(output.resources[1].value).toEqual({purpose:'connected',count:2});
 const originalResult=await result(page).textContent();await section(page,'处理配置').click();await prefix.fill('new-draft');await section(page,'任务与结果').click();await expect(result(page)).toHaveText(originalResult!);await expect(workspace(page).locator('[data-run-id]')).toHaveAttribute('data-run-id',runId);
 await section(page,'处理配置').click();await saveConfig(page);await begin(page);await finish(page);await expect(result(page)).toContainText('new-draft');await expect(workspace(page).locator('[data-run-id]')).not.toHaveAttribute('data-run-id',runId);
 await page.reload();await openProject(page,'连续业务验收 A');await selectResource(page,'数据 A.json');await expect(page.getByLabel('预览备注',{exact:true})).toHaveValue('只属于 A2 的备注');await section(page,'处理配置').click();await expect(prefix).toHaveValue('new-draft');await expect(page.getByRole('button',{name:'保存配置',exact:true})).toBeDisabled();await section(page,'任务与结果').click();await expect(workspace(page).locator('[data-task-status="running"]')).toHaveCount(0);
});

test('new project uses the device date and reports creation through one success announcement',async({page})=>{
 await freeze(page);await page.goto('/');await createProject(page,'未来日期项目');await page.clock.runFor(34);
 const stored=await page.evaluate(()=>JSON.parse(localStorage.getItem('mono-records-v1')??'[]'));expect(stored.find((record:{name:string})=>record.name==='未来日期项目').updated).toBe('2026-10-25');expect(stored.find((record:{id:string})=>record.id==='desktop').updated).toBe('2026-10-18');
 await expect(page.locator('.ui-notice[role="status"]').filter({hasText:'已保存'})).toHaveCount(0);await expect(page.getByRole('status').filter({hasText:'已保存'})).toHaveCount(1);
 await nav(page,'所有项目').click();await expect(page.getByRole('button',{name:'未来日期项目',exact:true})).toBeVisible();await expect(page.getByText(/^已选 \d+ 项$/)).toHaveCount(0);await expect(page.locator('tbody [role="checkbox"][aria-checked="true"]')).toHaveCount(0);
});

test('invalid JSON fails from real content, retry retains its input and a new run accepts the correction',async({page})=>{
 await freeze(page);await page.goto('/');await createProject(page,'格式校验项目');await addResource(page,'broken.json','{"broken":','json');await checkResource(page,'broken.json');await section(page,'处理配置').click();await begin(page);await page.clock.runFor(3000);
 const originalRun=(await workspace(page).locator('[data-run-id]').getAttribute('data-run-id'))!,failed=workspace(page).locator('[data-task-status="failed"]');await expect(failed).toHaveCount(1);await expect(failed).toContainText(/JSON|格式|解析/);const taskId=(await failed.getAttribute('data-task-id'))!;
 await section(page,'资源').click();await selectResource(page,'broken.json');await workspace(page).getByRole('button',{name:'编辑资源',exact:true}).click();const edit=page.getByRole('dialog',{name:'编辑资源',exact:true});await edit.getByLabel('文本内容',{exact:true}).fill('{"fixed":true}');await edit.getByRole('button',{name:'保存资源',exact:true}).click();
 await section(page,'任务与结果').click();await failed.getByRole('button',{name:'重试',exact:true}).click();await page.clock.runFor(4000);await expect(workspace(page).locator(`[data-task-id="${taskId}"]`)).toHaveAttribute('data-task-status','failed');await expect(workspace(page).locator('[data-run-id]')).toHaveAttribute('data-run-id',originalRun);
 await section(page,'处理配置').click();await begin(page);await finish(page);await expect(result(page)).toContainText('fixed');await expect(result(page)).toContainText('true');await expect(workspace(page).locator('[data-run-id]')).not.toHaveAttribute('data-run-id',originalRun);
});

test('cancellation acts on this attempt and navigation does not resurrect its execution',async({page})=>{
 await freeze(page);await page.goto('/');await createProject(page,'取消流程项目');await addResource(page,'cancel.txt','取消前的输入');await section(page,'处理配置').click();const runId=await begin(page);
 const row=tasks(page).first();await row.getByRole('button',{name:'取消',exact:true}).click();await expect(row.getByRole('button',{name:'取消',exact:true})).toBeDisabled();await page.clock.runFor(500);await expect(row).toHaveAttribute('data-task-status','cancelled');
 await section(page,'资源').click();await page.clock.runFor(10000);await section(page,'任务与结果').click();await expect(workspace(page).locator('[data-run-id]')).toHaveAttribute('data-run-id',runId);await expect(row).toHaveAttribute('data-task-status','cancelled');await row.getByRole('button',{name:'重试',exact:true}).click();await finish(page);await expect(row).toHaveAttribute('data-task-status','succeeded');await expect(result(page)).toContainText('取消前的输入');
});

test('resource and configuration write failures retain current values and retry a durable save',async({page})=>{
 await freeze(page);await page.goto('/');const projectId=await createProject(page,'保存重试项目');
 await page.evaluate(()=>{const set=Storage.prototype.setItem;Object.assign(window,{workbenchWriteFailure:true});Storage.prototype.setItem=function(key,value){if(key==='mono-workbench-v1'&&(window as any).workbenchWriteFailure)throw new DOMException('Injected workbench quota failure','QuotaExceededError');return set.call(this,key,value);};});
 await addResource(page,'unsaved.txt','仍在会话内');await expect(workspace(page).getByRole('alert').filter({hasText:'资源尚未保存'})).toBeVisible();await expect(workspace(page).getByRole('button',{name:'重试保存资源',exact:true})).toBeEnabled();
 await section(page,'处理配置').click();await page.getByLabel('输出前缀',{exact:true}).fill('failed-prefix');await page.getByRole('button',{name:'保存配置',exact:true}).click();await expect(workspace(page).getByRole('alert').filter({hasText:'配置尚未保存'})).toBeVisible();await page.getByLabel('输出前缀',{exact:true}).fill('latest-prefix');
 await section(page,'资源').click();await expect(workspace(page).getByRole('alert').filter({hasText:'资源尚未保存'})).toBeVisible();await page.evaluate(()=>(window as any).workbenchWriteFailure=false);await page.getByRole('button',{name:'重试保存资源',exact:true}).click();await section(page,'处理配置').click();await page.getByRole('button',{name:'重试保存配置',exact:true}).click();await expect(page.getByRole('button',{name:'保存配置',exact:true})).toBeDisabled();
 const persisted=await page.evaluate(id=>JSON.parse(localStorage.getItem('mono-workbench-v1')!).projects[id],projectId);expect(persisted.resources[0].name).toBe('unsaved.txt');expect(persisted.savedConfig.prefix).toBe('latest-prefix');
 await page.reload();await openProject(page,'保存重试项目');await expect(workspace(page).getByRole('button',{name:'unsaved.txt',exact:true})).toBeVisible();await section(page,'处理配置').click();await expect(page.getByLabel('输出前缀',{exact:true})).toHaveValue('latest-prefix');
});

for(const readFailure of [false,true])test(`unknown workspace archive remains protected through normal edits / ${readFailure?'read error':'invalid bytes'}`,async({page})=>{
 const raw='{"unknown":"original protected workspace"}';await page.addInitScript(({raw,readFailure})=>{localStorage.setItem('mono-workbench-v1',raw);const get=Storage.prototype.getItem,set=Storage.prototype.setItem;Object.assign(window,{workbenchArchiveWrites:[] as string[],readWorkbenchRaw:()=>get.call(localStorage,'mono-workbench-v1')});Storage.prototype.getItem=function(key){if(key==='mono-workbench-v1'&&readFailure)throw new DOMException('Injected denied read','SecurityError');return get.call(this,key);};Storage.prototype.setItem=function(key,value){if(key==='mono-workbench-v1')(window as any).workbenchArchiveWrites.push(value);return set.call(this,key,value);};},{raw,readFailure});
 await page.goto('/');await createProject(page,readFailure?'读取异常项目':'格式异常项目');await addResource(page,'protected.txt','会话更改不能覆盖未知存档');await section(page,'处理配置').click();await page.getByLabel('输出前缀',{exact:true}).fill('protected');await page.getByRole('button',{name:'保存配置',exact:true}).click();await expect(workspace(page).getByRole('alert').filter({hasText:'工作区存储受保护'})).toBeVisible();
 expect(await page.evaluate(()=>({raw:(window as any).readWorkbenchRaw(),writes:(window as any).workbenchArchiveWrites}))).toEqual({raw,writes:[]});await nav(page,'所有项目').click();expect(await page.evaluate(()=>(window as any).readWorkbenchRaw())).toBe(raw);
});


test('Markdown, trimming, summary choice and concurrency affect real output; log clipboard owns its snapshot',async({page})=>{
 await freeze(page);await page.goto('/');await createProject(page,'文本规则与日志');await addResource(page,'log-A.txt','  '+Array.from({length:620},(_,index)=>`内容 ${index+1}`).join('\n')+'  ');await addResource(page,'log-B.txt','  第二份文本  ');
 await section(page,'处理配置').click();await page.getByLabel('输出前缀',{exact:true}).fill('markdown-report');await choose(page,'结果格式','Markdown');await page.getByRole('radio',{name:'整理空白',exact:true}).check();await page.getByRole('checkbox',{name:'包含处理摘要',exact:true}).uncheck();const concurrency=page.getByRole('spinbutton',{name:'并发数',exact:true});await concurrency.fill('1');await concurrency.press('Enter');await saveConfig(page);await begin(page);
 await expect(workspace(page).locator('[data-task-status="running"]')).toHaveCount(1);await expect(workspace(page).locator('[data-task-status="queued"]')).toHaveCount(1);await finish(page);
 await expect(result(page)).toContainText('# markdown-report');await expect(result(page)).toContainText('去除首尾空白');await expect(result(page)).toContainText('> 第二份文本');expect(await result(page).textContent()).not.toContain('>   第二份文本');await expect(result(page)).not.toContainText('## 汇总');
 await workspace(page).getByRole('button',{name:'任务日志',exact:true}).click();await choose(page,'当前任务','log-A.txt');const log=page.getByRole('region',{name:'当前任务日志',exact:true});await expect(log.locator('[data-log-id]')).toHaveCount(500);await expect(workspace(page)).toContainText(/容量已丢弃 [1-9]\d* 条/);await page.getByRole('button',{name:'暂停跟随',exact:true}).click();await log.focus();await page.keyboard.press('Home');await expect.poll(()=>log.evaluate(node=>node.scrollTop)).toBe(0);
 await choose(page,'日志级别','调试');await expect.poll(()=>log.locator('[data-log-id]').count()).toBeGreaterThan(450);const visibleCount=await log.locator('[data-log-id]').count();expect(visibleCount).toBeLessThan(500);
 await page.evaluate(()=>{(window as any).integratedCopies=[];Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:(text:string)=>new Promise<void>((resolve,reject)=>(window as any).integratedCopies.push({text,resolve,reject}))}});});
 await page.getByRole('button',{name:'复制日志',exact:true}).click();const copied=await page.evaluate(()=>(window as any).integratedCopies[0].text);expect(copied).toContain('[debug]');expect(copied).not.toContain('[info]');expect(copied.split('\n')).toHaveLength(visibleCount);await expect(page.locator('.ui-toast-message')).toHaveCount(0);
 await choose(page,'当前任务','log-B.txt');await choose(page,'当前任务','log-A.txt');await page.getByRole('button',{name:'复制日志',exact:true}).click();await page.evaluate(()=>(window as any).integratedCopies[0].reject(new Error('late old failure')));await expect(page.getByRole('button',{name:'复制日志',exact:true})).toBeDisabled();await expect(workspace(page).getByRole('alert')).toHaveCount(0);await page.evaluate(()=>(window as any).integratedCopies[1].reject(new Error('current clipboard denial')));await expect(workspace(page).getByRole('alert')).toContainText('复制筛选日志失败');
 await page.getByRole('button',{name:'重试复制日志',exact:true}).click();await page.evaluate(()=>(window as any).integratedCopies[2].resolve());await expect(page.locator('.ui-toast-message')).toHaveText('已复制筛选日志。');await expect(workspace(page).getByRole('alert')).toHaveCount(0);await expect(page.getByRole('button',{name:'回到最新',exact:true})).toBeVisible();await page.getByRole('button',{name:'回到最新',exact:true}).click();await expect(page.getByRole('button',{name:'暂停跟随',exact:true})).toBeVisible();
 await workspace(page).getByRole('button',{name:'生成结果',exact:true}).click();const expected=await result(page).textContent();await page.getByRole('button',{name:'复制完整结果',exact:true}).click();expect(await page.evaluate(()=>(window as any).integratedCopies[3].text)).toBe(expected);await section(page,'资源').click();await page.evaluate(()=>(window as any).integratedCopies[3].resolve());await expect(page.locator('.ui-toast-message')).toHaveCount(0);
});

for(const theme of ['light','dark'] as const)test(`workspace primary actions, local panels and focus fit 960 by 680 / ${theme}`,async({page})=>{
 await page.setViewportSize({width:960,height:680});await page.emulateMedia({reducedMotion:'reduce'});await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await freeze(page);await page.goto('/');await createProject(page,'紧凑窗口验收');await addResource(page,'窗口说明.txt','窗口验证内容');
 for(const name of ['资源','处理配置']){await section(page,name).click();expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);expect(await page.locator('.ui-main').evaluate(node=>node.scrollWidth<=node.clientWidth+1)).toBe(true);}
 const button=page.getByRole('button',{name:'开始处理',exact:true});await expect(button).toBeVisible();await button.click();await section(page,'资源').click();await page.getByRole('button',{name:'编辑资源',exact:true}).click();const dialog=page.getByRole('dialog',{name:'编辑资源',exact:true}),content=dialog.getByLabel('文本内容',{exact:true});await page.clock.runFor(34);await content.fill('后台完成时保留弹窗焦点');await page.clock.runFor(10000);await expect(content).toBeFocused();await expect(dialog).toBeVisible();expect(await dialog.evaluate(node=>node.scrollWidth<=node.clientWidth+1)).toBe(true);await page.keyboard.press('Escape');await section(page,'任务与结果').click();expect(await page.locator('.ui-main').evaluate(node=>node.scrollWidth<=node.clientWidth+1)).toBe(true);await expect(workspace(page).locator('[data-task-status="succeeded"]')).toHaveCount(1);
});


test('active runs block destructive project actions, then confirmed archive and deletion update the shared collection',async({page})=>{
 await freeze(page);await page.goto('/');const projectId=await createProject(page,'活动项目保护');await addResource(page,'active.txt','仍在处理的资源');await section(page,'处理配置').click();await begin(page);await nav(page,'所有项目').click();
 await page.getByRole('checkbox',{name:'选择 活动项目保护',exact:true}).check();await page.getByRole('button',{name:'归档所选项目',exact:true}).click();await page.getByRole('alertdialog',{name:'归档所选项目？',exact:true}).getByRole('button',{name:'确认归档',exact:true}).click();await expect(page.getByRole('alert')).toContainText('所选项目仍在处理');
 await page.getByRole('button',{name:'活动项目保护',exact:true}).click();await page.getByRole('dialog',{name:'活动项目保护',exact:true}).getByRole('button',{name:'删除项目',exact:true}).click();await page.getByRole('alertdialog',{name:'删除这个项目？',exact:true}).getByRole('button',{name:'确认删除',exact:true}).click();await expect(page.getByRole('alert')).toContainText('项目仍在处理');await expect(page.getByRole('button',{name:'活动项目保护',exact:true})).toBeVisible();
 await openProject(page,'活动项目保护');await section(page,'任务与结果').click();await tasks(page).first().getByRole('button',{name:'取消',exact:true}).click();await page.clock.runFor(500);await nav(page,'所有项目').click();await page.getByRole('button',{name:'归档所选项目',exact:true}).click();await page.getByRole('button',{name:'确认归档',exact:true}).click();expect(await page.evaluate(id=>JSON.parse(localStorage.getItem('mono-records-v1')!).find((row:{id:string})=>row.id===id).status,projectId)).toBe('archived');
 await openProject(page,'活动项目保护');await section(page,'处理配置').click();await expect(page.getByRole('button',{name:'开始处理',exact:true})).toBeDisabled();await nav(page,'所有项目').click();await page.getByRole('button',{name:'活动项目保护',exact:true}).click();await page.getByRole('button',{name:'删除项目',exact:true}).click();await page.getByRole('button',{name:'确认删除',exact:true}).click();await expect(page.getByRole('button',{name:'活动项目保护',exact:true})).toHaveCount(0);expect(await page.evaluate(id=>JSON.parse(localStorage.getItem('mono-workbench-v1')!).projects[id],projectId)).toBeUndefined();
});

test('failed project-record deletion preserves durable resources until deletion really saves',async({page})=>{
 await page.goto('/');const projectId=await createProject(page,'删除存档失败保护');await addResource(page,'retained.txt','项目记录恢复时必须保留的内容');await page.getByLabel('预览备注',{exact:true}).fill('仍属于原始资源');
 await page.evaluate(()=>{const set=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(key==='mono-records-v1')throw new DOMException('Injected project deletion failure','QuotaExceededError');return set.call(this,key,value);};});await nav(page,'所有项目').click();await page.getByRole('button',{name:'删除存档失败保护',exact:true}).click();await page.getByRole('button',{name:'删除项目',exact:true}).click();await page.getByRole('button',{name:'确认删除',exact:true}).click();await expect(page.getByText('项目变更尚未保存到此设备',{exact:true})).toBeVisible();
 expect(await page.evaluate(id=>JSON.parse(localStorage.getItem('mono-workbench-v1')!).projects[id].resources[0].content,projectId)).toBe('项目记录恢复时必须保留的内容');await page.reload();await openProject(page,'删除存档失败保护');await expect(workspace(page).getByRole('button',{name:'retained.txt',exact:true})).toBeVisible();await expect(page.getByLabel('预览备注',{exact:true})).toHaveValue('仍属于原始资源');
 await nav(page,'所有项目').click();await page.getByRole('button',{name:'删除存档失败保护',exact:true}).click();await page.getByRole('button',{name:'删除项目',exact:true}).click();await page.getByRole('button',{name:'确认删除',exact:true}).click();expect(await page.evaluate(id=>JSON.parse(localStorage.getItem('mono-workbench-v1')!).projects[id],projectId)).toBeUndefined();
});




test('retry is unavailable for an older batch while a newer batch owns execution and after project archival',async({page})=>{
 await freeze(page);await page.goto('/');await createProject(page,'历史重试边界');await addResource(page,'history.json','{invalid','json');await section(page,'处理配置').click();const oldRun=await begin(page);await page.clock.runFor(1000);await expect(workspace(page).locator('[data-task-status="failed"]')).toHaveCount(1);
 const oldOption=(await page.getByRole('combobox',{name:'批次',exact:true}).textContent())!;await section(page,'资源').click();await workspace(page).getByRole('button',{name:'编辑资源',exact:true}).click();const editor=page.getByRole('dialog',{name:'编辑资源',exact:true});await editor.getByLabel('文本内容',{exact:true}).fill('{"corrected":true}');await editor.getByRole('button',{name:'保存资源',exact:true}).click();await section(page,'任务与结果').click();await page.getByRole('button',{name:'按当前配置重新运行',exact:true}).click();const currentRun=(await workspace(page).locator('[data-run-id]').getAttribute('data-run-id'))!;expect(currentRun).not.toBe(oldRun);
 await choose(page,'批次',oldOption);await expect(workspace(page).locator('[data-run-id]')).toHaveAttribute('data-run-id',oldRun);await expect(workspace(page).getByRole('button',{name:'重试',exact:true})).toHaveCount(0);await expect(workspace(page).getByText('其他批次仍在执行或等待重试，请完成或取消后再重试本批次。',{exact:true})).toBeVisible();
 await page.clock.runFor(5000);await expect(workspace(page).getByRole('button',{name:'重试',exact:true})).toBeEnabled();await expect(workspace(page).locator('[data-task-status="failed"]')).toHaveCount(1);
 await nav(page,'所有项目').click();await page.getByRole('checkbox',{name:'选择 历史重试边界',exact:true}).check();await page.getByRole('button',{name:'归档所选项目',exact:true}).click();await page.getByRole('button',{name:'确认归档',exact:true}).click();await openProject(page,'历史重试边界');await section(page,'任务与结果').click();await expect(workspace(page).locator('[data-run-id]')).toHaveAttribute('data-run-id',oldRun);await expect(workspace(page).getByRole('button',{name:'重试',exact:true})).toHaveCount(0);await expect(workspace(page).getByText('项目已归档，不能重试任务。',{exact:true})).toBeVisible();
});
