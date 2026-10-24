import React,{useEffect,useRef,useState} from 'react';
import {Collapsible,ActionButton,Button,Checkbox,CodeBlock,Inline,Notice,Panel,Progress,Spinner,Stack,Text,useToast} from '@mono-ui/core';

type Phase='idle'|'preparing'|'running'|'success'|'failed'|'cancelled';
/** Lab-only timers. No download, scan, file operation or business persistence. */
export function SimulatedTask(){
 const {toast,dismiss}=useToast();
 const completionToast=useRef('');
 const [phase,setPhase]=useState<Phase>('idle'),[value,setValue]=useState(0),[fail,setFail]=useState(false);
 const generation=useRef(0),timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
 const stop=()=>{generation.current++;clearTimeout(timer.current);timer.current=undefined;};
 useEffect(()=>()=>{generation.current++;clearTimeout(timer.current);dismiss(completionToast.current);},[dismiss]);
 const start=()=>{
  stop();dismiss(completionToast.current);const run=generation.current,willFail=fail;
  setValue(0);setPhase('preparing');
  const later=(callback:()=>void,delay:number)=>{timer.current=setTimeout(()=>{if(generation.current===run)callback();},delay);};
  const tick=(next:number)=>{
   setValue(next);
   if(willFail&&next===60){timer.current=undefined;setPhase('failed');return;}
   if(next===100){timer.current=undefined;setPhase('success');completionToast.current=toast('模拟任务已完成，未执行真实文件操作。',{tone:'positive'});return;}
   later(()=>tick(next+20),600);
  };
  later(()=>{setPhase('running');later(()=>tick(20),600);},900);
 };
 const busy=phase==='preparing'||phase==='running';
 return <Panel title="模拟任务 / 仅作组件组合" description="仅使用定时器模拟准备与进度，没有执行真实下载、扫描或文件操作。切换类别或离开组件实验室会停止示例。"><Stack gap={5}>
  <Checkbox label="模拟任务失败（在 60% 停止）" checked={fail} onCheckedChange={value=>setFail(value===true)} disabled={busy}/>
  <Inline gap={3} wrap>
   <Button variant="primary" onClick={start}>{phase==='idle'?'开始模拟任务':'重新开始模拟任务'}</Button>
   <ActionButton action="cancel" label="取消模拟任务" disabled={!busy} onClick={()=>{stop();setPhase('cancelled');}}/>
   {busy&&<Button loading size="sm">模拟处理中</Button>}
  </Inline>
  {phase==='idle'&&<Text tone="secondary">等待开始。此示例只在当前页面会话中运行。</Text>}
  {phase==='preparing'&&<Inline gap={3}><Spinner label="模拟任务准备中"/><Text>准备中，尚不知道进度。</Text></Inline>}
  {busy&&<Progress label="模拟任务进度" value={phase==='preparing'?null:value} description="模拟进度，不代表真实文件处理数量。"/>}
  {phase==='success'&&<><Progress label="模拟任务进度" value={100}/><Notice tone="positive" announce={false} title="模拟任务完成">本轮仅更新了示例状态。完成结果由 Toast 播报一次。</Notice></>}
  {phase==='failed'&&<Notice tone="danger" title="模拟任务失败"><Stack gap={3}><Text>已在模拟进度 60% 停止，没有执行真实文件操作。可关闭失败选项后重试。</Text><Inline><ActionButton action="refresh" label="重试模拟任务" onClick={start}/></Inline></Stack></Notice>}
  {phase==='cancelled'&&<Notice title="模拟任务已取消">旧定时器已清理，不会继续更新进度或发出完成通知。</Notice>}
  <div className="lab-code-example"><Collapsible keepMounted title={"查看加载、进度与通知调用方式"}><CodeBlock>{`<ToastProvider>\n  <App />\n</ToastProvider>\n\nconst { toast, dismiss } = useToast();\n<Spinner label="正在加载内容" />\n<Progress label="处理进度" value={progress} max={100} />\n// value={null} 表示未知，不显示百分比\nconst id = toast('处理完成', { tone: 'positive' });\ndismiss(id);\n// 失败和需要持续处理的问题留在 Notice 中`}</CodeBlock></Collapsible></div>
 </Stack></Panel>;
}
