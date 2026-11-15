import {expect,test,type Page} from '@playwright/test';
import {chooseApplicationAction,emitSsh,installSshMock,sshCalls,terminalShortcut} from './ssh-fixture';
const one={id:'workflow-one',name:'流程主机一',address:'192.0.2.61',port:22,user:'tester',group:'测试',note:''};
const two={...one,id:'workflow-two',name:'流程主机二',address:'192.0.2.62'};
const tool=(page:Page,name:string)=>page.getByRole('dialog',{name,exact:true});
async function seed(page:Page){await installSshMock(page);await page.goto('/');await page.evaluate(hosts=>localStorage.setItem('suterm.hosts.v1',JSON.stringify(hosts)),[one,two]);await page.reload();}
async function hostTool(page:Page,host:typeof one,name:string){const trigger=page.getByRole('button',{name:`${host.name} 工具`,exact:true});await trigger.focus();await trigger.press('Enter');await page.getByRole('menuitem',{name,exact:true}).click();}

test('one global entry keeps first use unselected and contextual opens capture only their host',async({page})=>{
 await seed(page);await chooseApplicationAction(page,'SFTP 文件管理');const files=tool(page,'SFTP 文件管理');
 await expect(files.getByRole('combobox',{name:'文件主机',exact:true})).toContainText('选择已有主机');expect(await sshCalls(page,'tool_start')).toHaveLength(0);
 await files.getByRole('button',{name:'隐藏文件窗口'}).click();await hostTool(page,one,'SFTP 文件管理');await expect(files.getByRole('combobox',{name:'文件主机',exact:true})).toContainText(one.name);
 await hostTool(page,two,'SFTP 文件管理');await expect(files.getByRole('combobox',{name:'文件主机',exact:true})).toContainText(two.name);
 await files.getByRole('button',{name:'隐藏文件窗口'}).click();await chooseApplicationAction(page,'SFTP 文件管理');await expect(files.getByRole('combobox',{name:'文件主机',exact:true})).toContainText(two.name);
 expect(await sshCalls(page,'tool_start')).toHaveLength(0);await files.getByRole('button',{name:'隐藏文件窗口'}).click();
 await page.getByRole('button',{name:'应用设置',exact:true}).click();await expect(page.getByRole('menuitem',{name:'SFTP 文件管理',exact:true})).toHaveCount(0);await page.keyboard.press('Escape');
});

test('the fixed SFTP history entry opens durable evidence with zero activity and ordinary shortcuts preserve the last view',async({page})=>{
 await seed(page);await page.getByRole('button',{name:'工具与后台',exact:true}).click();const hub=tool(page,'工具与后台');
 await expect(hub).toContainText('0 项活动工具 · 0 项需关注工具');
 await expect(hub.getByRole('group',{name:'打开工具',exact:true}).getByRole('button')).toHaveCount(4);
 await hub.getByRole('button',{name:'查看 SFTP 持久历史',exact:true}).click();const files=tool(page,'SFTP 文件管理');
 await expect(hub).toHaveCount(0);await expect(files.getByRole('region',{name:'SFTP 持久历史',exact:true})).toBeVisible();
 await expect(files.getByRole('region',{name:'持久历史当前页',exact:true})).toHaveAttribute('aria-busy','false');
 await expect(files).toContainText('第 1 页');await expect(files.getByRole('combobox',{name:'文件主机',exact:true})).toContainText('选择已有主机');
 expect((await sshCalls(page,'sftp_history')).at(-1)!.args).toEqual({cursor:0,attentionOnly:false});
 expect(await sshCalls(page,'tool_start')).toHaveLength(0);expect(await sshCalls(page,'sftp_action')).toHaveLength(0);
 await files.getByRole('checkbox',{name:'仅看需关注历史',exact:true}).check();
 await files.getByRole('button',{name:'隐藏文件窗口',exact:true}).click();await chooseApplicationAction(page,'SFTP 文件管理');
 await expect(files.getByRole('region',{name:'SFTP 持久历史',exact:true})).toBeVisible();
 await expect(files.getByRole('checkbox',{name:'仅看需关注历史',exact:true})).toBeChecked();
 await files.getByRole('button',{name:'返回文件操作',exact:true}).click();await files.getByRole('button',{name:'隐藏文件窗口',exact:true}).click();
 await chooseApplicationAction(page,'SFTP 文件管理');await expect(files.getByRole('region',{name:'SFTP 持久历史',exact:true})).toHaveCount(0);
 await files.getByRole('button',{name:'隐藏文件窗口',exact:true}).click();await page.getByRole('button',{name:'工具与后台',exact:true}).click();
 await expect(hub).toContainText('0 项活动工具 · 0 项需关注工具');await hub.getByRole('button',{name:'查看 SFTP 持久历史',exact:true}).click();
 await expect(files.getByRole('region',{name:'SFTP 持久历史',exact:true})).toBeVisible();await expect(files.getByRole('checkbox',{name:'仅看需关注历史',exact:true})).not.toBeChecked();expect(await sshCalls(page,'tool_start')).toHaveLength(0);
});

test('global return activates existing windows without remounting or losing forward drafts',async({page})=>{
 await seed(page);await hostTool(page,one,'端口转发');const forward=tool(page,'端口转发');await forward.getByRole('button',{name:'新增转发规则'}).click();
 const name=forward.getByRole('textbox',{name:'规则名称',exact:true});await name.fill('未保存的精确草稿');await name.evaluate(node=>(window as any).__draftNode=node);
 await chooseApplicationAction(page,'SFTP 文件管理');await expect(tool(page,'工具与后台')).toHaveCount(0);
 await chooseApplicationAction(page,'端口转发');await expect(name).toHaveValue('未保存的精确草稿');expect(await name.evaluate(node=>node===(window as any).__draftNode)).toBe(true);
 await expect(forward.getByRole('combobox',{name:'SSH 主机',exact:true})).toContainText(one.name);
 await hostTool(page,two,'端口转发');await expect(forward).toContainText('未保存的规则草稿已保留');await expect(name).toHaveValue('未保存的精确草稿');await expect(forward.getByRole('combobox',{name:'SSH 主机',exact:true})).toContainText(one.name);
 await chooseApplicationAction(page,'端口转发');
 await forward.getByRole('button',{name:'隐藏转发窗口'}).click();await expect(forward).toHaveCount(0);await expect(page.getByRole('button',{name:'工具与后台',exact:true})).toBeFocused();
 expect(await sshCalls(page,'tool_start')).toHaveLength(0);expect(await sshCalls(page,'tool_cancel')).toHaveLength(0);
});

test('monitor context changes wait for explicit stop and real cleanup before preselecting the next host',async({page})=>{
 await seed(page);await hostTool(page,one,'Linux 主机监控');const monitor=tool(page,'Linux 主机监控');await monitor.getByRole('button',{name:'开始监控',exact:true}).click();
 const first=(await sshCalls(page,'tool_start')).at(-1)!.args.request.jobId;
 await page.evaluate(()=>(window as any).__sshTest.controls.holdToolCancel=true);await hostTool(page,two,'Linux 主机监控');
 await expect(monitor).toContainText(`待切换：${two.name}`);expect(await sshCalls(page,'tool_cancel')).toHaveLength(0);expect(await sshCalls(page,'tool_start')).toHaveLength(1);
 await monitor.getByRole('button',{name:'停止并切换',exact:true}).click();await expect(monitor.getByRole('combobox',{name:'监控主机',exact:true})).toContainText(one.name);
 await expect(monitor.getByRole('button',{name:'开始监控',exact:true})).toBeDisabled();expect(await sshCalls(page,'tool_start')).toHaveLength(1);
 await emitSsh(page,first,{type:'finished',reason:'cancelled',exitCode:1,message:'已清理'});await expect(monitor.getByRole('combobox',{name:'监控主机',exact:true})).toContainText(two.name);expect(await sshCalls(page,'tool_start')).toHaveLength(1);
 await monitor.getByRole('button',{name:'开始监控',exact:true}).click();expect((await sshCalls(page,'tool_start')).at(-1)!.args.request.host.id).toBe(two.id);
});

test('check failures stay attention-worthy and opening a retained result never restarts it',async({page})=>{
 await seed(page);await hostTool(page,one,'工具连接检查');const check=tool(page,'工具连接检查');await check.getByRole('button',{name:'开始检查'}).click();const id=(await sshCalls(page,'tool_start')).at(-1)!.args.request.jobId;
 await emitSsh(page,id,{type:'finished',reason:'completed',exitCode:0,message:'未收到标记'});await page.getByRole('button',{name:'工具与后台',exact:true}).click();const hub=tool(page,'工具与后台');
 await expect(hub).toContainText('0 项活动工具 · 1 项需关注工具');await expect(hub).toContainText('客户端退出码 0 · 未收到检查标记');
 await hub.getByRole('button',{name:`打开并管理 工具连接检查 · ${one.name}`,exact:true}).click();await expect(hub).toHaveCount(0);await expect(check).toBeVisible();expect(await sshCalls(page,'tool_start')).toHaveLength(1);
});
test('a previously stopped monitor can explicitly switch its pending target without another native event',async({page})=>{
 await seed(page);await hostTool(page,one,'Linux 主机监控');const monitor=tool(page,'Linux 主机监控');await monitor.getByRole('button',{name:'开始监控',exact:true}).click();const id=(await sshCalls(page,'tool_start')).at(-1)!.args.request.jobId;
 await hostTool(page,two,'Linux 主机监控');await monitor.getByRole('button',{name:'停止监控',exact:true}).click();await expect(monitor.getByText('已停止',{exact:true})).toBeVisible();
 await monitor.getByRole('button',{name:'停止并切换',exact:true}).click();await expect(monitor.getByRole('combobox',{name:'监控主机',exact:true})).toContainText(two.name);await expect(monitor.getByRole('button',{name:'开始监控',exact:true})).toBeEnabled();
 expect(await sshCalls(page,'tool_start')).toHaveLength(1);expect((await sshCalls(page,'tool_cancel')).every(call=>call.args.jobId===id)).toBe(true);
});

test('authentication keeps priority and the global surface does not reopen after it finishes',async({page})=>{
 await seed(page);await hostTool(page,one,'工具连接检查');const check=tool(page,'工具连接检查');await check.getByRole('button',{name:'开始检查'}).click();const id=(await sshCalls(page,'tool_start')).at(-1)!.args.request.jobId;
 await page.getByRole('button',{name:'工具与后台',exact:true}).click();await emitSsh(page,id,{type:'prompt',id:'auth',text:'Password'});const auth=tool(page,'工具 SSH 认证');await expect(auth.getByLabel('认证响应')).toBeFocused();
 await expect(page.locator('button[aria-label="工具与后台"]')).toBeDisabled();await auth.getByRole('button',{name:'取消此工具作业'}).click();await expect(auth).toHaveCount(0);await expect(tool(page,'工具与后台')).toHaveCount(0);
});
test('an open modeless tool leaves terminal search Escape working in the main area',async({page})=>{
 await seed(page);await page.getByRole('button',{name:`打开 ${one.name} 终端`,exact:true}).click();await chooseApplicationAction(page,'SFTP 文件管理');
 await terminalShortcut(page,'Control+Shift+F');const search=page.getByRole('textbox',{name:'搜索终端',exact:true});await expect(search).toBeFocused();await search.fill('main search');await page.keyboard.press('Escape');
 await expect(search).toHaveCount(0);await expect(tool(page,'SFTP 文件管理')).toBeVisible();
});

for(const theme of ['dark','light'])test(`global shortcuts and bounded records remain reachable at 920 by 620 in ${theme}`,async({page})=>{
 await page.setViewportSize({width:920,height:620});await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await seed(page);await page.getByRole('button',{name:'工具与后台',exact:true}).click();const hub=tool(page,'工具与后台');
 await expect(hub.getByRole('button',{name:'SFTP 文件管理',exact:true})).toBeVisible();const bounds=await hub.boundingBox();expect(bounds!.x).toBeGreaterThanOrEqual(0);expect(bounds!.y).toBeGreaterThanOrEqual(0);expect(bounds!.x+bounds!.width).toBeLessThanOrEqual(921);expect(bounds!.y+bounds!.height).toBeLessThanOrEqual(621);
 await hub.getByRole('button',{name:'Linux 主机监控',exact:true}).focus();await page.keyboard.press('Enter');await expect(tool(page,'Linux 主机监控')).toBeVisible();await expect(hub).toHaveCount(0);
});

test('summary retains precise uncertain and residual semantics without duplicate parent rows',async({page})=>{
 await seed(page);
 const values=await page.evaluate(async()=>{
  const {toolRecords}=await import('/src/tool-workflow.ts');
  const host={id:'x',name:'x',user:'u',address:'192.0.2.1',port:22};
  const job={id:'j',owner:'sftp',host,status:'running',prompts:[],error:'',result:null};
  const base={jobId:'j',host,job,ready:true,finalizing:false,error:'',tasks:[],previousTasks:[],notices:[],pollingError:'',batchPollingError:'',batchPageError:'',batchStarting:false,batch:null,previousBatch:null};
  const batch={id:'b',state:'uncertain',verified:true,residual:null,bytes:64,totalBytes:null,completed:1,totalItems:2};
  const empty={host:null,jobId:null,attemptId:null,status:'idle'};
  const verified=toolRecords([job],[{...base,batch}],[],empty);
  const residual=toolRecords([job],[{...base,previousBatch:{...batch,residual:'/exact/.part'}}],[],empty);
  return {verified,residual};
 });
 expect(values.verified).toHaveLength(1);expect(values.verified[0].attention).toBe(false);expect(values.verified[0].summary).toContain('64 / 未知 字节');expect(values.residual[0].attention).toBe(true);
});
