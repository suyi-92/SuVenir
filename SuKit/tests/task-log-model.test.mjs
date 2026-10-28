import test from 'node:test';
import assert from 'node:assert/strict';
import {createTaskLogModel,filterTaskLogs,serializeLogEntries,taskLogCapacity} from '../apps/ui-lab/src/task-log-model.mjs';

const flush=async()=>{for(let index=0;index<8;index++)await Promise.resolve();};
function controlledClock(){
 let time=0;const timers=[];
 return {
  timers,
  schedule:(callback,delay)=>{const timer={callback,at:time+delay,cancelled:false,ran:false};timers.push(timer);return()=>{timer.cancelled=true;};},
  advance:async duration=>{const target=time+duration;for(;;){const next=timers.filter(timer=>!timer.cancelled&&!timer.ran&&timer.at<=target).sort((left,right)=>left.at-right.at)[0];if(!next)break;time=next.at;next.ran=true;next.callback();await flush();}time=target;await flush();},
 };
}
const deferred=()=>{let resolve,reject;const promise=new Promise((accept,fail)=>{resolve=accept;reject=fail;});return {promise,resolve,reject};};
function setup(options={}){const clock=controlledClock(),model=createTaskLogModel({schedule:clock.schedule,now:()=> '12:34:56',...options});return {model,clock,task:id=>model.getSnapshot().tasks.find(task=>task.id===id)};}

test('finite simulations have stable task IDs, unknown failure and a new stream only when retry is accepted',async()=>{
 const {model,clock,task}=setup();model.start();const originalIds=model.getSnapshot().tasks.map(task=>task.id);
 await clock.advance(1900);assert.equal(task('prepare').progress.value,40);assert.equal(task('inspect').progress.value,null);assert.equal(task('inspect').status,'running');
 const announcement=model.getSnapshot().announcement;await clock.advance(200);assert.equal(model.getSnapshot().announcement,announcement);
 await clock.advance(400);assert.equal(task('inspect').status,'failed');assert.match(task('inspect').error,/模拟内容检查失败/);
 model.select('inspect');const originalEntries=task('inspect').entries,revision=model.getSnapshot().streamRevision;
 model.request('inspect','retry',{retryRequestFails:true});assert.equal(task('inspect').pendingAction,'retry');assert.equal(task('inspect').entries,originalEntries);assert.match(task('inspect').error,/模拟内容检查失败/);
 await clock.advance(800);assert.equal(task('inspect').status,'failed');assert.equal(task('inspect').attempt,1);assert.equal(task('inspect').entries,originalEntries);assert.equal(model.getSnapshot().streamRevision,revision);assert.match(task('inspect').error,/模拟重试请求失败/);
 model.request('inspect','retry',{retryOutcome:'succeeded'});await clock.advance(800);assert.equal(task('inspect').attempt,2);assert.equal(task('inspect').pendingAction,null);assert.equal(task('inspect').error,'');assert.equal(task('inspect').entries.length,1);assert.notEqual(model.getSnapshot().streamRevision,revision);
 await clock.advance(5000);assert.equal(task('inspect').status,'succeeded');assert.deepEqual(model.getSnapshot().tasks.map(task=>task.id),originalIds);model.dispose();
});

test('cancel failure keeps the executor alive; accepted queued cancellation stops the attempt',async()=>{
 const {model,clock,task}=setup();model.start();model.request('waiting','cancel');model.request('waiting','cancel');
 assert.equal(task('waiting').pendingAction,'cancel');assert.equal(task('waiting').status,'queued');
 await clock.advance(800);assert.equal(task('waiting').status,'cancelled');assert.equal(task('waiting').attempt,1);
 model.request('prepare','cancel',{cancelFails:true});await clock.advance(800);assert.equal(task('prepare').status,'running');assert.equal(task('prepare').pendingAction,null);assert.match(task('prepare').error,/取消请求失败/);
 await clock.advance(5000);assert.equal(task('prepare').status,'succeeded');assert.equal(task('waiting').status,'cancelled');assert.equal(task('waiting').entries.length,2);model.dispose();
});

test('a terminal result invalidates pending cancellation so its late rejection/finally cannot overwrite completion',async()=>{
 const pending=deferred(),{model,clock,task}=setup({requestOperation:()=>pending.promise});model.start();await clock.advance(3500);model.request('prepare','cancel');assert.equal(task('prepare').pendingAction,'cancel');
 await clock.advance(250);assert.equal(task('prepare').status,'succeeded');assert.equal(task('prepare').pendingAction,null);const finished=model.getSnapshot();
 pending.reject(new Error('迟到取消异常'));await flush();assert.equal(model.getSnapshot(),finished);model.dispose();
});

for(const oldResult of ['resolve','reject'])test(`old operation ${oldResult} and finally after reset cannot clear a newer retry's pending/error/log/status`,async()=>{
 const requests=[],{model,clock,task}=setup({requestOperation:(action,task)=>{const pending=deferred();requests.push({action,id:task.id,...pending});return pending.promise;}});
 model.start();await clock.advance(2500);model.select('inspect');model.request('inspect','retry');model.request('inspect','retry');assert.equal(requests.length,1);
 model.reset();model.start();await clock.advance(2500);model.select('inspect');model.request('inspect','retry');assert.equal(requests.length,2);const current=model.getSnapshot();
 if(oldResult==='resolve')requests[0].resolve();else requests[0].reject(new Error('过期重试失败'));
 await flush();assert.equal(model.getSnapshot(),current);assert.equal(task('inspect').pendingAction,'retry');assert.equal(task('inspect').attempt,1);assert.match(task('inspect').error,/内容检查失败/);
 requests[1].resolve();await flush();assert.equal(task('inspect').pendingAction,null);assert.equal(task('inspect').attempt,2);assert.equal(task('inspect').entries.length,1);model.dispose();
});

test('cancelled timer callbacks may still arrive after restart and disposal without mutating the new execution',async()=>{
 const {model,clock,task}=setup();model.start();const obsolete=clock.timers.slice();model.start();const fresh=model.getSnapshot();
 for(const timer of obsolete)timer.callback();await flush();assert.equal(model.getSnapshot(),fresh);assert.equal(task('prepare').status,'queued');
 await clock.advance(1300);assert.equal(task('prepare').progress.value,20);
 const pending=clock.timers.filter(timer=>!timer.ran);model.dispose();const disposed=model.getSnapshot();for(const timer of pending)timer.callback();await flush();assert.equal(model.getSnapshot(),disposed);
});

for(const oldResult of ['resolve','reject'])test(`an uncancellable obsolete execution ${oldResult}/catch/finally arrives while a new attempt owns cancellation`,async()=>{
 const steps=[],operation=deferred();
 const {model,task}=setup({waitForExecution:step=>{const pending=deferred();steps.push({...step,...pending});return pending.promise;},requestOperation:()=>operation.promise});
 model.start();const old=steps[0];model.start();const currentStep=steps[3];model.request('prepare','cancel');const pending=model.getSnapshot();
 assert.equal(task('prepare').pendingAction,'cancel');
 if(oldResult==='resolve')old.resolve();else old.reject(new Error('旧执行迟到异常'));
 await flush();assert.equal(model.getSnapshot(),pending);assert.equal(task('prepare').pendingAction,'cancel');assert.equal(task('prepare').error,'');
 // If the obsolete finally deleted the new executor, its actual continuation
 // could not publish running or progress. Resolve it rather than inspecting a token.
 currentStep.resolve();await flush();assert.equal(task('prepare').status,'running');assert.equal(task('prepare').pendingAction,'cancel');
 const next=steps.at(-1);assert.equal(next.id,'prepare');assert.equal(next.step,1);next.resolve();await flush();assert.equal(task('prepare').progress.value,20);assert.equal(task('prepare').pendingAction,'cancel');
 operation.resolve();await flush();assert.equal(task('prepare').status,'cancelled');model.dispose();
});

test('bounded current-attempt logs keep stable IDs, distinguish filtering from discarded capacity, and serialize text snapshots',()=>{
 const {model,task}=setup();model.appendSynthetic(320);const before=task('prepare').entries;model.appendSynthetic(240);const current=task('prepare');
 assert.equal(current.entries.length,taskLogCapacity);assert.equal(current.discardedCount,60);assert.equal(current.entries[0].id,'entry-61');assert.equal(new Set(current.entries.map(entry=>entry.id)).size,500);
 assert.equal(before.length,320);const warnings=filterTaskLogs(current.entries,'warning');assert.equal(current.entries.length-warnings.length+warnings.length,500);assert.equal(model.getSnapshot().tasks.filter(task=>task.id!=='prepare').every(task=>task.entries.length===0),true);
 const text=serializeLogEntries(warnings);assert.match(text,/12:34:56 \[warning\]/);assert.match(text,/<script>window.shouldNotRun=true<\/script> \\path\\file\n第二行/);assert.equal(text.includes('[debug]'),false);
 model.clear();assert.equal(task('prepare').entries.length,0);assert.equal(task('prepare').discardedCount,60);model.appendSynthetic(1);assert.equal(task('prepare').entries[0].id,'entry-561');model.dispose();
});

test('copy snapshots retained filtered logs at each click; rejection persists and explicit retry snapshots the latest data',async()=>{
 const {model}=setup();model.appendSynthetic(520);const pending=deferred(),written=[],success=[];
 const copying=model.copy('warning',text=>{written.push(text);return pending.promise;},count=>success.push(count));assert.equal(model.getSnapshot().copyPending,true);assert.equal(success.length,0);
 model.appendSynthetic(5);pending.reject(new Error('clipboard denied'));await copying;assert.match(model.getSnapshot().copyError,/复制筛选日志失败/);assert.equal(model.getSnapshot().copyPending,false);assert.equal(success.length,0);
 const expected=serializeLogEntries(filterTaskLogs(model.getSnapshot().tasks[0].entries,'warning'));await model.copy('warning',text=>{written.push(text);return Promise.resolve();},count=>success.push(count));
 assert.equal(written[1],expected);assert.notEqual(written[0],written[1]);assert.equal(model.getSnapshot().copyError,'');assert.equal(success[0],filterTaskLogs(model.getSnapshot().tasks[0].entries,'warning').length);model.dispose();
});

for(const oldResult of ['resolve','reject'])test(`A → B → A and a newer copy reject stale ${oldResult}, including its finally`,async()=>{
 const {model}=setup(),first=deferred(),second=deferred(),success=[];model.appendSynthetic(4);
 const oldCopy=model.copy('all',()=>first.promise,count=>success.push(count));model.select('inspect');model.select('prepare');
 const newCopy=model.copy('all',()=>second.promise,count=>success.push(count));const waiting=model.getSnapshot();assert.equal(waiting.copyPending,true);
 if(oldResult==='resolve')first.resolve();else first.reject(new Error('obsolete clipboard failure'));await oldCopy;
 assert.equal(model.getSnapshot(),waiting);assert.equal(success.length,0);second.resolve();await newCopy;assert.deepEqual(success,[4]);assert.equal(model.getSnapshot().copyPending,false);
 const last=deferred(),leaving=model.copy('all',()=>last.promise,count=>success.push(count));model.dispose();const disposed=model.getSnapshot();last.resolve();await leaving;assert.equal(model.getSnapshot(),disposed);assert.deepEqual(success,[4]);
});
