/** Real public components; only the caller simulates request acceptance. */
import React,{StrictMode,useEffect,useLayoutEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Button,Dialog,Inline,Page,Panel,Stack,TaskList,TextField,ThemeProvider,type TaskAction,type TaskListItem,type TaskListProps} from '@mono-ui/core';
import '@mono-ui/core/styles.css';

const params=new URLSearchParams(location.search);
const actions=Object.freeze(['cancel','retry','view'] as const);
const initial:readonly TaskListItem[]=Object.freeze([
 {id:'queued',title:'同名任务',status:'queued',description:'等待接受运行',actions},
 {id:'running',title:'同名任务',status:'running',progress:Object.freeze({value:100}),actions},
 {id:'succeeded',title:'成功任务',status:'succeeded',progress:Object.freeze({value:null}),actions},
 {id:'failed',title:'失败任务',status:'failed',progress:Object.freeze({value:30,max:200}),error:'持续错误：重试请求本身不能提前清除。',actions},
 {id:'cancelled',title:'取消任务',status:'cancelled',progress:Object.freeze({value:Infinity}),actions},
 {id:' spaced ',title:'长中文任务及连续EnglishWordWithoutBreaks'.repeat(5),status:'running',progress:Object.freeze({value:-20,max:0}),error:'很长错误LongErrorWithNoSpaces'.repeat(9),actions},
].map(item=>Object.freeze(item as TaskListItem)));
function CommitFocus({move,field}:{move:boolean;field:React.RefObject<HTMLDivElement|null>}){useLayoutEffect(()=>{if(move)field.current?.querySelector('input')?.focus();},[move,field]);return null;}
function Contract(){
 const [tasks,setTasks]=useState(initial),[requests,setRequests]=useState<string[]>([]),[accepted,setAccepted]=useState<string[]>([]),[mounted,setMounted]=useState(true),[renders,setRenders]=useState(0),[open,setOpen]=useState(false),[move,setMove]=useState(false);
 const timers=useRef<ReturnType<typeof setTimeout>[]>([]),locks=useRef(new Set<string>()),field=useRef<HTMLDivElement>(null);
 useEffect(()=>()=>timers.current.forEach(clearTimeout),[]);
 const update=(id:string,change:Partial<TaskListItem>)=>setTasks(old=>old.map(task=>task.id===id?{...task,...change}:task));
 const later=(fn:()=>void)=>timers.current.push(setTimeout(fn,120));
 const request=(id:string,action:TaskAction)=>{
  setRequests(old=>[...old,`${id}:${action}`]);
  if(params.has('reject')||action==='view')return;
  if(locks.current.has(id))return;
  locks.current.add(id);setAccepted(old=>[...old,`${id}:${action}`]);
  const occupy=()=>update(id,{pendingAction:action as 'cancel'|'retry'});
  if(params.has('delay'))later(occupy);else occupy();
  if(params.has('focus-outside'))setMove(true);
  if(!params.has('hold'))later(()=>{locks.current.delete(id);update(id,{status:action==='cancel'?'cancelled':'running',pendingAction:null,...(action==='retry'?{error:undefined,progress:{value:null}}:{})});});
 };
 const props:TaskListProps={label:'契约任务',tasks:params.has('no-actions')?tasks.map(task=>({...task,actions:undefined})):tasks,onAction:params.has('no-callback')?undefined:request,emptyMessage:'没有合成任务'};
 return <Page><Panel title="TaskList 契约"><Stack gap={4}>
  <TextField label="任务前字段"/>
  <div style={{width:params.has('narrow')?240:740,maxWidth:'100%'}}>{mounted&&<TaskList {...props}/>}</div>
  <div ref={field}><TextField label="任务外字段"/></div><CommitFocus move={move} field={field}/>
  <Inline wrap>
   <Button onClick={()=>update('queued',{pendingAction:'cancel'})}>外部挂起取消</Button>
   <Button onClick={()=>update('queued',{status:'succeeded',progress:{value:100},pendingAction:null})}>外部完成队列</Button>
   <Button onClick={()=>update('queued',{status:'running',progress:{value:null},pendingAction:null})}>外部未知进度运行</Button>
   <Button onClick={()=>update('queued',{status:'failed',progress:{value:null},pendingAction:null,error:'模拟转换失败'})}>外部失败队列</Button>
   <Button onClick={()=>update('queued',{disabled:true})}>外部禁用队列</Button>
   <Button onClick={()=>update('queued',{actions:['view']})}>外部移除队列动作</Button>
   <Button onClick={()=>update('queued',{pendingAction:null})}>外部解除挂起</Button>
   <Button onClick={()=>setTasks(old=>old.filter(task=>task.id!=='queued'))}>删除队列</Button>
   <Button onClick={()=>setTasks(old=>old.filter(task=>task.id!=='running'))}>删除运行</Button>
   <Button onClick={()=>setTasks(old=>old.filter(task=>task.id!==' spaced '))}>删除末行</Button>
   <Button onClick={()=>setTasks([])}>清空任务</Button>
   <Button onClick={()=>setTasks([{...initial[0]!,id:'new-first',title:'新批次首任务'},{...initial[1]!,id:'new-second',title:'新批次末任务'}])}>整批替换任务</Button>
   <Button onClick={()=>{locks.current.clear();setTasks(initial);}}>恢复任务</Button>
   <Button onClick={()=>setTasks(old=>[...old].reverse())}>外部倒序</Button>
   <Button onClick={()=>update('running',{progress:{value:65}})}>进度更新</Button>
   <Button onClick={()=>setTasks([initial[0]!,{...initial[1]!,id:'queued'}])}>重复任务身份</Button>
   <Button onClick={()=>setTasks([{...initial[0]!,id:''}])}>空任务身份</Button>
   <Button onClick={()=>setRenders(value=>value+1)}>普通重渲染</Button>
   <Button onClick={()=>setMounted(false)}>卸载任务</Button>
   <Button onClick={()=>setOpen(true)}>打开外围弹窗</Button>
  </Inline>
  <output aria-label="请求记录">{JSON.stringify(requests)}</output><output aria-label="接受记录">{JSON.stringify(accepted)}</output><output aria-label="重绘次数">{renders}</output>
  <Dialog open={open} onOpenChange={setOpen} title="任务外弹窗"><TextField label="弹窗外部字段"/><Button onClick={()=>update('queued',{disabled:true})}>弹窗中禁用队列</Button></Dialog>
 </Stack></Panel></Page>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><ThemeProvider><Contract/></ThemeProvider></StrictMode>);
