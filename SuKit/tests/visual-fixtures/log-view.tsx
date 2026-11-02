/** Pure in-memory log snapshots; controls simulate a caller accepting/rejecting requests. */
import React,{StrictMode,useEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Button,Dialog,IconButton,Inline,LogView,Page,Panel,ResizablePanels,Stack,TextField,ThemeProvider,Tooltip,TooltipProvider,type LogEntry,type LogViewProps} from '@mono-ui/core';
import '@mono-ui/core/styles.css';

const params=new URLSearchParams(location.search);
const entry=(n:number):LogEntry=>Object.freeze({id:`line-${n}`,timestamp:`T${String(n).padStart(4,'0')}`,level:(['debug','info','progress','warning','error'] as const)[n%5]!,message:`日志 ${n} · 中文与 LongUnbrokenEnglishMessageThatMustWrapWithoutPageOverflow `.repeat(n%3===0?4:1)});
const initial=Object.freeze(Array.from({length:80},(_,i)=>entry(i)));
function LogContract(){
 const [entries,setEntries]=useState<readonly LogEntry[]>(params.has('empty')?[]:initial),[follow,setFollow]=useState(!params.has('paused'));
 const [requests,setRequests]=useState<boolean[]>([]),[stream,setStream]=useState('alpha'),[mounted,setMounted]=useState(true),[narrow,setNarrow]=useState(params.has('narrow'));
 const [renders,setRenders]=useState(0),[open,setOpen]=useState(false),[dialog,setDialog]=useState(false),[discarded,setDiscarded]=useState(0),[actionCount,setActionCount]=useState(0);
 const [viewportHeight,setViewportHeight]=useState<number|undefined>(params.has('height')?Number(params.get('height')):undefined);
 const sequence=useRef(80),timers=useRef<ReturnType<typeof setTimeout>[]>([]),ratio=useState(48);
 useEffect(()=>()=>timers.current.forEach(clearTimeout),[]);
 const append=(amount:number)=>{const added=Array.from({length:amount},()=>entry(sequence.current++));setEntries(previous=>Object.freeze([...previous,...added]));};
 const appendBounded=()=>{const all=[...entries,...Array.from({length:540},()=>entry(sequence.current++))];setDiscarded(total=>total+Math.max(0,all.length-500));setEntries(Object.freeze(all.slice(-500)));};
 const props:LogViewProps={label:'契约日志',streamKey:stream,entries,follow,onFollowChange:next=>{
  setRequests(old=>[...old,next]);if(params.has('reject'))return;
  if(params.has('delay'))timers.current.push(setTimeout(()=>setFollow(next),150));else setFollow(next);
 },viewportHeight,discardedCount:discarded,emptyMessage:'尚无合成日志',density:params.has('compact')?'compact':'standard',
 followControl:params.has('icons')?'icon':'text',actions:params.has('actions')?<Tooltip content="请求导出当前日志"><IconButton icon="download" label="导出契约日志" size="sm" onClick={()=>setActionCount(count=>count+1)}/></Tooltip>:undefined};
 const log=<LogView {...props}/>;
 return <Page><Panel title="LogView 契约"><Stack gap={5}>
  <TextField label="日志外字段"/>
  <div data-testid="log-width" style={{width:narrow?240:760,maxWidth:'100%'}}>{mounted&&(params.has('dialog')?<Button onClick={()=>setDialog(true)}>打开日志弹窗</Button>:params.has('split')?<ResizablePanels primarySize={ratio[0]} onSizeChange={ratio[1]} primaryLabel="说明" secondaryLabel="日志" primary={<div>合成日志内容</div>} secondary={log}/>:log)}</div>
  <Inline wrap>
   <Button onClick={()=>setViewportHeight(520)}>增高日志视口</Button><Button onClick={()=>setViewportHeight(240)}>缩短日志视口</Button>
   <Button onClick={()=>append(1)}>追加一条</Button><Button onClick={()=>append(20)}>追加二十条</Button>
   <Button onClick={appendBounded}>追加并限量</Button>
   <Button onClick={()=>setEntries(old=>Object.freeze(old.slice(10)))}>裁剪前十条</Button>
   <Button onClick={()=>setEntries(old=>Object.freeze(old.filter((_,i)=>i%2===0)))}>过滤偶数位置</Button>
   <Button onClick={()=>setEntries(old=>Object.freeze(old.slice(0,3)))}>只留旧序列前三条</Button>
   <Button onClick={()=>setEntries(old=>Object.freeze(old.slice(0,18)))}>只留旧序列前十八条</Button>
   <Button onClick={()=>setEntries(Object.freeze(Array.from({length:30},(_,i)=>entry(1000+i))))}>替换无交集</Button>
   <Button onClick={()=>setEntries([])}>清空日志</Button><Button onClick={()=>setEntries(initial)}>恢复日志</Button>
   <Button onClick={()=>setEntries(old=>Object.freeze([...old]))}>同内容新数组</Button>
   <Button onClick={()=>setEntries(Object.freeze([{id:'literal',timestamp:'原始时间字符串',level:'error',message:String.raw`<script>window.logExecuted=true</script> <img src=x onerror="window.logExecuted=true"> '引号' \\path\中文`+'\n第二行\u001b[31m红字？'}]))}>纯文本日志</Button>
   <Button onClick={()=>setEntries([entry(1),entry(1)])}>重复日志 ID</Button><Button onClick={()=>setEntries([{...entry(0),id:''}])}>空日志 ID</Button>
   <Button onClick={()=>setFollow(false)}>外部暂停</Button><Button onClick={()=>setFollow(true)}>外部恢复</Button>
   <Button onClick={()=>{setStream(old=>old==='alpha'?'beta':'alpha');setEntries(initial);}}>切换日志流</Button>
   <Button onClick={()=>setNarrow(old=>!old)}>切换宽度</Button><Button onClick={()=>setMounted(old=>!old)}>切换挂载</Button>
   <Button onClick={()=>setRenders(old=>old+1)}>普通重渲染 {renders}</Button>
   <Button onClick={()=>setOpen(true)}>打开外围弹窗</Button>
  </Inline>
  <output aria-label="跟随请求">{JSON.stringify(requests)}</output><output aria-label="父级跟随">{String(follow)}</output><output aria-label="当前日志流">{stream}</output>
  <output aria-label="日志动作请求">{actionCount}</output>
  <output aria-label="原始输入">{JSON.stringify(initial)}</output>
  <Dialog open={open} onOpenChange={setOpen} title="日志外围弹窗" description="日志更新不抢走外部焦点。"><TextField label="外围弹窗字段" autoFocus/></Dialog>
  {params.has('dialog')&&<Dialog open={dialog} onOpenChange={setDialog} title="日志组合弹窗" size={params.has('wide')?'wide':'default'} draggable={params.has('wide')} description="日志使用原生阅读键，不截获 Esc。">{mounted&&log}</Dialog>}
 </Stack></Panel></Page>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><ThemeProvider><TooltipProvider><LogContract/></TooltipProvider></ThemeProvider></StrictMode>);
