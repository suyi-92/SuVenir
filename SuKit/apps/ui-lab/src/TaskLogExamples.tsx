import React,{useEffect,useRef,useState} from 'react';
import {Collapsible,ActionButton,Button,Checkbox,CodeBlock,Dialog,IconButton,Inline,LogView,Notice,Panel,RadioGroup,ResizablePanels,SelectField,Stack,TaskList,Text,TextField,Tooltip,useToast} from '@mono-ui/core';
import {createTaskLogModel,filterTaskLogs,type LogFilter} from './task-log-model.mjs';
import './task-log-examples.css';

/** This sample owns execution, operation identities, bounded logs and clipboard. */
export function TaskLogExamples({showcase=false}:{showcase?:boolean}={}){
 const {toast,dismiss}=useToast(),[model]=useState(()=>{const next=createTaskLogModel();if(showcase)next.appendSynthetic(12);return next;}),[state,setState]=useState(model.getSnapshot);
 const [level,setLevel]=useState<LogFilter>('all'),[follow,setFollow]=useState(true),[size,setSize]=useState(42),[narrow,setNarrow]=useState(false),[dialog,setDialog]=useState(false);
 const [iconToolbar,setIconToolbar]=useState(false);
 const [cancelFails,setCancelFails]=useState(false),[retryRequestFails,setRetryRequestFails]=useState(false),[retryOutcome,setRetryOutcome]=useState<'succeeded'|'failed'>('succeeded');
 const completionToast=useRef(''),streamRevision=useRef(state.streamRevision);
 useEffect(()=>{
  model.activate();
  const unsubscribe=model.subscribe(()=>{
   const next=model.getSnapshot();
   if(next.streamRevision!==streamRevision.current){streamRevision.current=next.streamRevision;dismiss(completionToast.current);completionToast.current='';}
   setState(next);
  });
  return()=>{unsubscribe();model.dispose();dismiss(completionToast.current);};
 },[model,dismiss]);
 const selected=state.tasks.find(task=>task.id===state.selectedId)!,entries=filterTaskLogs(selected.entries,level),streamKey=`${selected.id}:attempt-${selected.attempt}:reset-${state.streamRevision}`;
 const copy=()=>void model.copy(level,text=>navigator.clipboard.writeText(text),count=>{dismiss(completionToast.current);completionToast.current=toast(`已复制当前筛选日志，共 ${count} 条。`,{tone:'positive'});});
 const controls=<div className="lab-code-example" data-testid="task-log-controls"><Collapsible keepMounted title={"模拟结果与容量边界"}><Stack gap={4}>
   <Checkbox label="模拟取消请求失败" checked={cancelFails} onCheckedChange={value=>setCancelFails(value===true)}/>
   <Checkbox label="模拟重试请求失败" checked={retryRequestFails} onCheckedChange={value=>setRetryRequestFails(value===true)}/>
   <RadioGroup label="重试真正开始后的结果" value={retryOutcome} onValueChange={value=>setRetryOutcome(value as 'succeeded'|'failed')} options={[{value:'succeeded',label:'成功：完成五个步骤'},{value:'failed',label:'失败：第三步保持错误'}]}/>
   <Inline gap={3} wrap><Button onClick={()=>model.appendSynthetic()}>追加 520 条合成日志</Button><Checkbox label="批处理使用 360px 窄容器" checked={narrow} onCheckedChange={value=>setNarrow(value===true)}/></Inline>
   <Text size="small" tone="secondary">每个任务只保留当前尝试最近 500 条。重试请求失败保留旧流，真正开始才替换为新尝试。容量按钮只追加有限合成文本。</Text>
  </Stack></Collapsible></div>;
 return <div data-testid="task-log-examples"><Panel title="模拟批处理任务与日志" description={showcase?'准备、检查、等待三个合成任务。点击开始体验进度、失败重试与取消；查看切换当前尝试日志。':'三个有限合成任务，只更新本页内存；没有真实文件、网络、扫描或下载。离开分类即停止，返回恢复初始示例。'}><Stack gap={showcase?3:5}>
  <Inline gap={3} wrap>
   <Button variant="primary" onClick={()=>model.start()}>{state.started?'重新开始模拟批处理':'开始模拟批处理'}</Button>
   <ActionButton action="refresh" label="重置模拟批处理" onClick={()=>model.reset()}/>
   <Button onClick={()=>setDialog(true)}>打开批处理说明弹窗</Button>
  </Inline>
  <div role="status" aria-live="polite" aria-atomic="true" aria-label="批处理任务状态"><Text size="small">{state.announcement}</Text></div>
  {!showcase&&controls}
  <div className="lab-task-log-container" data-narrow={narrow||undefined}>
   <ResizablePanels primaryLabel="模拟任务主栏" secondaryLabel="当前尝试日志副栏" primarySize={size} onSizeChange={setSize}
    primary={<TaskList label="模拟批处理任务" tasks={state.tasks} onAction={(id,action)=>model.request(id,action,{cancelFails,retryRequestFails,retryOutcome})}/>}
    secondary={<Stack gap={4}>
     <Text size="label"><span aria-label="当前日志任务">{selected.title}</span> · 第 <span aria-label="当前日志尝试">{selected.attempt}</span> 次尝试</Text>
     <SelectField label="日志级别筛选" value={level} onValueChange={value=>setLevel(value as LogFilter)} options={[{value:'all',label:'全部级别'},{value:'debug',label:'debug'},{value:'info',label:'info'},{value:'warning',label:'warning'},{value:'error',label:'error'}]}/>
     <Checkbox label="仅图标日志工具栏" checked={iconToolbar} onCheckedChange={value=>setIconToolbar(value===true)}/>
     {!iconToolbar&&<Inline gap={3} wrap>
      <ActionButton action="copy" label={state.copyError?'重试复制筛选日志':'复制筛选日志'} aria-disabled={state.copyPending||undefined} onClick={copy}/>
      <Button onClick={()=>model.clear()}>清空当前尝试日志</Button>
     </Inline>}
     <Text size="small"><span aria-label="筛选显示日志数">当前筛选显示 {entries.length} 条</span>；<span aria-label="筛选未显示日志数">因筛选未显示 {selected.entries.length-entries.length} 条</span>；<span aria-label="容量丢弃日志数">容量已丢弃 {selected.discardedCount} 条</span>。</Text>
     <Text size="small" tone="secondary">复制范围为当前已保留、已筛选的全部日志，包含滚动区外的条目；排除筛选隐藏和容量丢弃内容。{state.copyPending?'正在等待剪贴板完成。':''}</Text>
     {state.copyError&&<Notice tone="danger" title="筛选日志复制失败">{state.copyError}</Notice>}
     <div id={showcase?undefined:'lab-example-logs'} tabIndex={-1} role="region" aria-label="LogView 日志示例定位"><LogView label="当前尝试日志" streamKey={streamKey} entries={entries} follow={follow} onFollowChange={setFollow} discardedCount={selected.discardedCount} emptyMessage="当前尝试没有符合筛选的已保留日志。" followControl={iconToolbar?'icon':'text'} actions={iconToolbar?<><Tooltip content={state.copyError?'重试复制筛选日志':'复制筛选日志'}><IconButton icon="copy" size="sm" label={state.copyError?'重试复制筛选日志':'复制筛选日志'} aria-disabled={state.copyPending||undefined} onClick={copy}/></Tooltip><Tooltip content="清空当前尝试日志"><IconButton icon="trash" size="sm" label="清空当前尝试日志" onClick={()=>model.clear()}/></Tooltip></>:undefined}/></div>
    </Stack>}/>
  </div>
  {showcase&&controls}
  <Dialog open={dialog} onOpenChange={setDialog} title="批处理说明弹窗" description="此弹窗不会停止本页有效模拟；背景更新只修改任务和本地日志，不夺取弹窗焦点。"><Stack gap={4}><Text>这是应用层有限模拟，不包含调度器、真实系统调用或持久化。</Text><TextField label="批处理说明草稿" placeholder="后台进度和日志更新时保留焦点"/></Stack></Dialog>
  <div className="lab-code-example"><Collapsible keepMounted title={"查看任务与日志调用边界"}><CodeBlock>{`<TaskList label="任务" tasks={acceptedTasks} onAction={requestAction} />
<LogView label="当前尝试日志" streamKey={attemptKey}
  entries={filteredRetainedLogs} follow={follow} onFollowChange={setFollow}
  discardedCount={discardedCount} followControl="icon"
  actions={<Tooltip content="复制筛选日志"><IconButton icon="copy"
    label="复制筛选日志" onClick={copyFilteredLogs}/></Tooltip>} />
// 使用图标模式时由应用根提供 TooltipProvider；默认 followControl="text"。
// 应用同步占用操作身份，再公布 pending；只有已接受结果更新任务。
// 执行代次、请求代次和页面重置身份共同保护所有异步写入。
// 重试真正开始才换流。每流仅保留 500 条，过滤不改变缓存。
// 剪贴板每次取得当前筛选文本快照，等待实际 Promise 成功才显示 Toast。
// 切流（含 A→B→A）、新请求和卸载作废旧复制完成、错误及 finally。`}</CodeBlock></Collapsible></div>
 </Stack></Panel></div>;
}
