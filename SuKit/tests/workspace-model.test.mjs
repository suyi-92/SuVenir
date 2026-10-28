import test from 'node:test';
import assert from 'node:assert/strict';
import {createWorkspaceModel,workspaceStorageKey,defaultProcessingConfig,workspaceLogCapacity} from '../apps/ui-lab/src/workspace-model.mjs';

const flush=async()=>{for(let index=0;index<10;index++)await Promise.resolve();};
const deferred=()=>{let resolve,reject;const promise=new Promise((accept,fail)=>{resolve=accept;reject=fail;});return {promise,resolve,reject};};
function memory(initial={}){const data=new Map(Object.entries(initial));return {data,getItem:key=>data.get(key)??null,setItem:(key,value)=>data.set(key,value)};}
function clock(){let time=0;const timers=[];return {timers,schedule:(callback,delay)=>{const timer={at:time+delay,callback,cancelled:false,ran:false};timers.push(timer);return()=>{timer.cancelled=true;};},advance:async duration=>{const target=time+duration;for(;;){const next=timers.filter(timer=>!timer.ran&&!timer.cancelled&&timer.at<=target).sort((a,b)=>a.at-b.at)[0];if(!next)break;time=next.at;next.ran=true;next.callback();await flush();}time=target;await flush();}};}
function setup(options={}){const storage=memory(),timer=clock(),model=createWorkspaceModel({storage,schedule:timer.schedule,now:()=> '2026-10-24T12:00:00.000Z',...options});return {model,storage,timer,project:id=>model.getSnapshot().projects[id],run:(id,index=0)=>model.getSnapshot().projects[id].runs[index]};}
const text=(name='notes.txt',content='  Hello\n世界  ')=>({name,path:`/resources/${name}`,kind:'text',content,description:'用户输入'});
const json=(name='data.json',content='{"count":2}')=>({...text(name,content),kind:'json'});

test('resources and notes use stable project/resource identities and durable independent data',()=>{
 const {model,storage,project}=setup();model.ensureProject('A');model.ensureProject('B');const a1=model.addResource('A',text('A1.txt')),a2=model.addResource('A',text('A2.txt')),b=model.addResource('B',text('B.txt'));
 model.updateResource('A',a1,{note:'A1备注'});model.selectResource('A',a2);model.updateResource('A',a2,{note:'A2备注'});model.selectResource('A',a1);model.updateResource('B',b,{note:'B备注'});
 assert.equal(project('A').resources.find(resource=>resource.id===a1).note,'A1备注');assert.equal(project('A').resources.find(resource=>resource.id===a2).note,'A2备注');assert.equal(project('B').resources[0].note,'B备注');
 model.checkResources('A',[a1,a1,'absent']);assert.deepEqual(project('A').checkedResourceIds,[a1]);model.deleteResources('A',[a1]);assert.equal(project('A').selectedResourceId,a2);assert.deepEqual(project('A').checkedResourceIds,[]);
 const reopened=createWorkspaceModel({storage});reopened.ensureProject('A');reopened.ensureProject('B');assert.equal(reopened.getSnapshot().projects.A.resources[0].note,'A2备注');assert.equal(reopened.getSnapshot().projects.B.resources[0].note,'B备注');model.dispose();reopened.dispose();
});

test('successful config save disables redundant writes and navigation-independent drafts survive; reopen reads saved value',async()=>{
 const {model,storage,project}=setup();model.ensureProject('A');model.updateConfig('A',{prefix:'清单-A',format:'markdown'});assert.equal(await model.saveConfig('A'),true);assert.deepEqual(project('A').draftConfig,project('A').savedConfig);model.ensureProject('B');model.updateConfig('A',{prefix:'尚未保存'});
 const reopened=createWorkspaceModel({storage});reopened.ensureProject('A');assert.equal(reopened.getSnapshot().projects.A.savedConfig.prefix,'清单-A');assert.equal(project('A').draftConfig.prefix,'尚未保存');model.dispose();reopened.dispose();
});

test('config saving commits submitted snapshot while later edits and write failures remain retryable',async()=>{
 const gate=deferred(),storage=memory();let fail=true;const {model,project}=setup({storage:{getItem:storage.getItem,setItem:(key,value)=>{if(fail)throw new Error('磁盘满');storage.setItem(key,value);}},beforeSave:()=>gate.promise});
 model.ensureProject('A');model.updateConfig('A',{prefix:'submitted'});const saving=model.saveConfig('A');assert.equal(project('A').savePending,true);model.updateConfig('A',{prefix:'new-draft'});gate.resolve();assert.equal(await saving,false);assert.equal(project('A').savedConfig.prefix,defaultProcessingConfig.prefix);assert.equal(project('A').draftConfig.prefix,'new-draft');assert.match(project('A').saveError,/磁盘满/);
 fail=false;assert.equal(await model.saveConfig('A'),true);assert.equal(project('A').savedConfig.prefix,'new-draft');assert.equal(project('A').saveError,'');model.dispose();
});

test('editing during a successful save remains dirty and old success never overwrites current draft',async()=>{
 const gate=deferred(),{model,project}=setup({beforeSave:()=>gate.promise});model.ensureProject('A');model.updateConfig('A',{prefix:'submitted'});const save=model.saveConfig('A');model.updateConfig('A',{prefix:'later'});gate.resolve();assert.equal(await save,true);assert.equal(project('A').savedConfig.prefix,'submitted');assert.equal(project('A').draftConfig.prefix,'later');assert.match(model.startRun('A').error,/尚未保存/);model.dispose();
});

test('resource autosave queues newer edits, preserves failure dirty state, and retries current values',async()=>{
 const pending=[];let writesFail=false;const storage=memory(),{model,project}=setup({storage:{getItem:storage.getItem,setItem:(key,value)=>{if(writesFail)throw new Error('写入失败');storage.setItem(key,value);}},beforeSave:kind=>{if(kind!=='resources')return Promise.resolve();const next=deferred();pending.push(next);return next.promise;}});
 model.ensureProject('A');const rid=model.addResource('A',text());model.updateResource('A',rid,{note:'latest'});assert.equal(project('A').resourceSavePending,true);pending[0].resolve();await flush();assert.equal(pending.length,2);assert.equal(project('A').resourcesDirty,true);writesFail=true;pending[1].resolve();await flush();assert.equal(project('A').resourcesDirty,true);assert.match(project('A').resourceSaveError,/写入失败/);
 writesFail=false;const retry=model.saveResources('A');pending[2].resolve();assert.equal(await retry,true);assert.equal(project('A').resourcesDirty,false);assert.equal(JSON.parse(storage.getItem(workspaceStorageKey)).projects.A.resources[0].note,'latest');model.dispose();
});

for(const corrupt of ['{bad',JSON.stringify({version:2,projects:{}}),JSON.stringify({version:1,projects:{A:{resources:[],savedConfig:{...defaultProcessingConfig,concurrency:0}}}})])test(`invalid storage is protected as a whole: ${corrupt.slice(0,30)}`,async()=>{
 const storage=memory({[workspaceStorageKey]:corrupt}),{model,project}=setup({storage});assert.equal(model.getSnapshot().storageIssue.status,'invalid');model.ensureProject('A');model.addResource('A',text());model.updateConfig('A',{prefix:'changed'});assert.equal(await model.saveConfig('A'),false);assert.equal(storage.getItem(workspaceStorageKey),corrupt);assert.equal(project('A').resourcesDirty,true);assert.equal(model.removeProject('A'),false);
 const result=model.recoverStorage();assert.equal(result.ok,true);assert.equal(storage.getItem(result.backupKey),corrupt);assert.equal(await model.saveResources('A'),true);assert.equal(await model.saveConfig('A'),true);assert.equal(model.getSnapshot().storageIssue,null);model.dispose();
});

test('throwing localStorage getter is handled inside the protected read boundary',()=>{
 const descriptor=Object.getOwnPropertyDescriptor(globalThis,'localStorage');Object.defineProperty(globalThis,'localStorage',{configurable:true,get:()=>{throw new Error('读取被拒绝');}});
 try{const model=createWorkspaceModel();assert.equal(model.getSnapshot().storageIssue.status,'read-error');model.ensureProject('A');assert.equal(model.recoverStorage().ok,false);model.dispose();}finally{if(descriptor)Object.defineProperty(globalThis,'localStorage',descriptor);else delete globalThis.localStorage;}
});

test('complete runs read selected resource and saved rule snapshots with observable JSON and Markdown results',async()=>{
 const {model,timer,run}=setup();model.ensureProject('A');const first=model.addResource('A',text()),second=model.addResource('A',json());model.addResource('A',text('excluded.txt'));model.checkResources('A',[first,second]);model.updateConfig('A',{prefix:'我的清单',includeSummary:true,mode:'trim',concurrency:1});await model.saveConfig('A');const started=model.startRun('A');assert.equal(started.ok,true);assert.equal(run('A').tasks.filter(task=>task.status==='running').length,1);assert.equal(model.startRun('A').ok,false);
 model.ensureProject('B');model.addResource('B',text('other.txt'));model.updateResource('A',first,{content:'后来编辑不影响快照'});model.updateConfig('A',{prefix:'新草稿'});await timer.advance(5000);assert.equal(run('A').status,'succeeded');const manifest=JSON.parse(run('A').result);assert.equal(manifest.projectId,'A');assert.equal(manifest.runId,started.runId);assert.equal(manifest.prefix,'我的清单');assert.equal(manifest.resources.length,2);assert.equal(manifest.resources[0].content,'Hello\n世界');assert.deepEqual(manifest.resources[1].value,{count:2});assert.equal(manifest.summary.resourceCount,2);assert.match(run('A').resultName,/我的清单.*\.json$/);
 model.updateConfig('A',{format:'markdown',includeSummary:false});await model.saveConfig('A');const again=model.startRun('A');assert.notEqual(again.runId,started.runId);await timer.advance(5000);assert.match(run('A').result,/# 新草稿/);assert.match(run('A').result,/后来编辑不影响快照/);assert.equal(run('A').result.includes('## 汇总'),false);assert.equal(run('A',1).result,JSON.stringify(manifest,null,2));model.dispose();
});

test('JSON failure reports concrete cause; retry keeps old snapshot while fixed input requires a new run',async()=>{
 const {model,timer,run}=setup();model.ensureProject('A');const rid=model.addResource('A',json('bad.json','{bad'));model.startRun('A');await timer.advance(700);assert.equal(run('A').status,'failed');const original=run('A'),task=original.tasks[0];assert.match(task.error,/bad.json.*JSON/);model.updateResource('A',rid,{content:'{"fixed":true}'});model.requestTask('A',original.id,task.id,'retry');assert.equal(run('A').tasks[0].attemptId,task.attemptId);assert.equal(run('A').tasks[0].entries,task.entries);await timer.advance(1100);assert.equal(run('A').tasks[0].attempt,2);assert.notEqual(run('A').tasks[0].attemptId,task.attemptId);assert.equal(run('A').status,'failed');model.startRun('A');await timer.advance(2100);assert.equal(run('A').status,'succeeded');assert.deepEqual(JSON.parse(run('A').result).resources[0].value,{fixed:true});model.dispose();
});

test('concurrency limits actual running resources and queued cancellation frees only its own attempt',async()=>{
 const {model,timer,run}=setup();model.ensureProject('A');for(let index=0;index<4;index++)model.addResource('A',text(`${index}.txt`));model.updateConfig('A',{concurrency:2});await model.saveConfig('A');model.startRun('A');assert.equal(run('A').tasks.filter(task=>task.status==='running').length,2);const queued=run('A').tasks[3];model.requestTask('A',run('A').id,queued.id,'cancel');await timer.advance(400);assert.equal(run('A').tasks[3].status,'cancelled');assert.equal(model.removeProject('A'),false);await timer.advance(4000);assert.equal(run('A').tasks.filter(task=>task.status==='succeeded').length,3);assert.equal(run('A').status,'cancelled');assert.equal(model.hasActiveRun('A'),false);model.dispose();
});

test('failed cancel request keeps valid execution; terminal completion invalidates late rejection and finally',async()=>{
 const requests=[],{model,timer,run}=setup({requestOperation:()=>{const next=deferred();requests.push(next);return next.promise;}});model.ensureProject('A');model.addResource('A',text());model.startRun('A');const {id:runId,tasks:[task]}=run('A');model.requestTask('A',runId,task.id,'cancel');requests[0].reject(new Error('拒绝取消'));await flush();assert.equal(run('A').tasks[0].status,'running');assert.match(run('A').tasks[0].operationError,/拒绝取消/);model.requestTask('A',runId,task.id,'cancel');await timer.advance(2100);assert.equal(run('A').tasks[0].status,'succeeded');const completed=model.getSnapshot();requests[1].reject(new Error('迟到失败'));await flush();assert.equal(model.getSnapshot(),completed);model.dispose();
});

test('retry request failure preserves attempt/log stream and accepts a fresh identity only on success',async()=>{
 const pending=[],{model,timer,run}=setup({requestOperation:()=>{const next=deferred();pending.push(next);return next.promise;}});model.ensureProject('A');model.addResource('A',json('bad.json','bad'));model.startRun('A');await timer.advance(700);const first=run('A'),task=first.tasks[0];model.requestTask('A',first.id,task.id,'retry');model.requestTask('A',first.id,task.id,'retry');assert.equal(pending.length,1);pending[0].reject(new Error('暂时不可用'));await flush();assert.equal(run('A').tasks[0].attemptId,task.attemptId);assert.equal(run('A').tasks[0].entries,task.entries);assert.match(run('A').tasks[0].operationError,/暂时不可用/);model.requestTask('A',first.id,task.id,'retry');pending[1].resolve();await flush();assert.notEqual(run('A').tasks[0].attemptId,task.attemptId);assert.equal(run('A').tasks[0].operationError,'');model.dispose();
});

test('logs retain only the newest 500 real-input entries with unique attempt-scoped IDs',async()=>{
 const {model,timer,run}=setup();model.ensureProject('A');model.addResource('A',text('long.txt',Array.from({length:650},(_,index)=>`line${index}`).join('\n')));model.startRun('A');await timer.advance(2100);const task=run('A').tasks[0];assert.equal(task.entries.length,workspaceLogCapacity);assert.equal(task.discardedCount,154);assert.equal(new Set(task.entries.map(entry=>entry.id)).size,500);assert.equal(task.entries.every(entry=>entry.id.startsWith(task.attemptId)),true);assert.match(task.entries[0].message,/第 152 行/);model.dispose();
});

test('failed project removal retains retryable state and old pending save cannot resurrect a deleted project',async()=>{
 const storage=memory();let fail=false;const gates=[],{model,project}=setup({storage:{getItem:storage.getItem,setItem:(key,value)=>{if(fail)throw new Error('写保护');storage.setItem(key,value);}},beforeSave:(kind)=>{if(kind==='config'){const gate=deferred();gates.push(gate);return gate.promise;}return Promise.resolve();}});model.ensureProject('A');model.addResource('A',text());await flush();fail=true;assert.equal(model.removeProject('A'),false);assert.ok(project('A'));assert.match(project('A').resourceSaveError,/写保护/);fail=false;model.updateConfig('A',{prefix:'late'});const saving=model.saveConfig('A');assert.equal(model.removeProject('A'),true);gates[0].resolve();assert.equal(await saving,false);assert.equal(project('A'),undefined);assert.equal(JSON.parse(storage.getItem(workspaceStorageKey)).projects.A,undefined);model.dispose();
});

test('dispose invalidates timers/operations; activation safely resumes accepted snapshot after effect replay',async()=>{
 const {model,timer,run}=setup();model.ensureProject('A');model.addResource('A',text());model.startRun('A');const runId=run('A').id,attempt=run('A').tasks[0].attemptId,obsolete=timer.timers.slice();model.dispose();model.activate();const resumed=model.getSnapshot();for(const timer of obsolete)timer.callback();await flush();assert.equal(model.getSnapshot(),resumed);await timer.advance(2100);assert.equal(run('A').status,'succeeded');assert.equal(run('A').id,runId);assert.equal(run('A').tasks[0].attemptId,attempt);model.dispose();
});

test('pending retry reserves the project until acceptance so a new run cannot race the request',async()=>{
 const gate=deferred(),{model,timer,run}=setup({requestOperation:()=>gate.promise});model.ensureProject('A');const resource=model.addResource('A',json('bad.json','bad'));model.startRun('A');await timer.advance(700);const previous=run('A');model.requestTask('A',previous.id,previous.tasks[0].id,'retry');assert.equal(model.hasActiveRun('A'),true);model.updateResource('A',resource,{content:'{}'});assert.equal(model.startRun('A').ok,false);assert.equal(model.removeProject('A'),false);gate.reject(new Error('request rejected'));await flush();assert.equal(model.hasActiveRun('A'),false);assert.equal(model.startRun('A').ok,true);await timer.advance(2100);assert.equal(run('A').status,'succeeded');assert.equal(run('A',1).tasks[0].attempt,1);model.dispose();
});

test('recovery backs up original first and keeps protection if replacing the primary archive fails',()=>{
 const raw='{broken',storage=memory({[workspaceStorageKey]:raw});let primaryFails=true;const {model}=setup({storage:{getItem:storage.getItem,setItem:(key,value)=>{if(key===workspaceStorageKey&&primaryFails)throw new Error('primary denied');storage.setItem(key,value);}}});model.ensureProject('A');model.addResource('A',text());const attempt=model.recoverStorage();assert.equal(attempt.ok,false);assert.match(attempt.error,/primary denied/);assert.equal(storage.getItem(workspaceStorageKey),raw);assert.equal(storage.getItem(attempt.backupKey),raw);assert.equal(model.getSnapshot().storageIssue.status,'invalid');primaryFails=false;const accepted=model.recoverStorage();assert.equal(accepted.ok,true);assert.equal(JSON.parse(storage.getItem(workspaceStorageKey)).projects.A.resources.length,1);assert.equal(model.getSnapshot().projects.A.resourcesDirty,false);model.dispose();
});

test('accepted recovery invalidates older save continuations before they can replace recovered current values',async()=>{
 const storage=memory({[workspaceStorageKey]:'{broken'}),pending=[],{model,project}=setup({storage,beforeSave:()=>{const gate=deferred();pending.push(gate);return gate.promise;}});model.ensureProject('A');const rid=model.addResource('A',text());model.updateResource('A',rid,{note:'recovered-latest'});model.updateConfig('A',{prefix:'pending-config'});const saving=model.saveConfig('A');assert.equal(model.recoverStorage().ok,true);const recovered=storage.getItem(workspaceStorageKey);pending.forEach(gate=>gate.resolve());await saving;await flush();assert.equal(storage.getItem(workspaceStorageKey),recovered);assert.equal(JSON.parse(recovered).projects.A.resources[0].note,'recovered-latest');assert.equal(project('A').resourceSavePending,false);assert.equal(project('A').savePending,false);assert.equal(project('A').savedConfig.prefix,defaultProcessingConfig.prefix);assert.equal(project('A').draftConfig.prefix,'pending-config');model.dispose();
});

test('removing one project invalidates only its exact save identities, preserving colon-prefixed project IDs',async()=>{
 const gate=deferred(),{model,project}=setup({beforeSave:()=>gate.promise});model.ensureProject('p');model.ensureProject('p:child');model.updateConfig('p:child',{prefix:'child-config'});const save=model.saveConfig('p:child');assert.equal(project('p:child').savePending,true);assert.equal(model.removeProject('p'),true);gate.resolve();assert.equal(await save,true);assert.equal(project('p:child').savePending,false);assert.equal(project('p:child').savedConfig.prefix,'child-config');assert.equal(project('p'),undefined);model.dispose();
});
