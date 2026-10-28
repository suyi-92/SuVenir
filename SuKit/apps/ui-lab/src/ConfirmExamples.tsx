import React,{useEffect,useRef,useState} from 'react';
import {Collapsible,Button,Checkbox,CodeBlock,ConfirmDialog,Inline,Panel,SelectField,Stack,Text} from '@mono-ui/core';

type Intent='confirm'|'delete';
type Outcome='success'|'retry'|'failure';
type External='none'|'close'|'replace';
interface Target {id:number;name:string;intent:Intent}

export function ConfirmExamples(){
 const [target,setTarget]=useState<Target|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const [outcome,setOutcome]=useState<Outcome>('retry'),[external,setExternal]=useState<External>('none'),[reject,setReject]=useState(false);
 const [requests,setRequests]=useState(0),[lastRequest,setLastRequest]=useState('尚未请求。'),[result,setResult]=useState('尚未执行模拟动作。');
 const identity=useRef<Target|null>(null),generation=useRef(0),busyRef=useRef(false),attempt=useRef(0),nextId=useRef(0);
 const timers=useRef(new Set<ReturnType<typeof setTimeout>>());
 const later=(callback:()=>void,delay:number)=>{const timer=setTimeout(()=>{timers.current.delete(timer);callback();},delay);timers.current.add(timer);};
 useEffect(()=>()=>{generation.current++;identity.current=null;timers.current.forEach(clearTimeout);timers.current.clear();},[]);
 const show=(intent:Intent,name:string)=>{
  generation.current++;const next={id:++nextId.current,name,intent};identity.current=next;busyRef.current=false;attempt.current=0;
  setBusy(false);setError('');setTarget(next);
 };
 const close=()=>{generation.current++;identity.current=null;busyRef.current=false;setBusy(false);setTarget(null);};
 const requestOpen=(open:boolean)=>{
  setLastRequest(`${reject?'已拒绝':'已接受'}：${open?'打开':'关闭'}`);
  if(reject)setReject(false);
  if(!reject&&!open)close();
 };
 const confirm=()=>{
  const current=identity.current;if(!current||busyRef.current)return;
  // Claim the operation synchronously before React renders disabled buttons.
  busyRef.current=true;const token=++generation.current,run=++attempt.current;
  setBusy(true);setError('');setRequests(count=>count+1);setResult(`正在模拟：${current.name}`);
  if(external!=='none')later(()=>{
   if(generation.current!==token||identity.current?.id!==current.id)return;
   if(external==='close'){close();setResult('外部已关闭；旧结果将被忽略。');}
   else{show(current.intent,'另一份模拟目标 B');setResult('外部已切换目标；旧结果将被忽略。');}
  },300);
  void (async()=>{
   try{
    await new Promise<void>(resolve=>later(resolve,1200));
    if(outcome==='failure'||outcome==='retry'&&run===1)throw new Error('模拟失败：未执行任何真实操作。请重试或取消。');
    if(generation.current!==token||identity.current?.id!==current.id)return;
    setResult(`模拟完成：${current.name}。未修改真实记录或偏好。`);close();
   }catch(problem){
    if(generation.current!==token||identity.current?.id!==current.id)return;
    busyRef.current=false;setBusy(false);setError(problem instanceof Error?problem.message:'模拟失败，请重试。');
    setResult(`模拟失败保持：${current.name}`);
   }
  })();
 };
 return <div data-testid="confirm-examples"><Panel title="确认组合 / 仅作模拟" description="调用方管理异步、忙碌、错误和关闭。1.2 秒模拟不会删除项目、恢复存档或保存偏好；取消与 Esc 可请求关闭，遮罩不关闭。"><Stack gap={5}>
  <div className="lab-field-states"><SelectField label="确认模拟结果" value={outcome} onValueChange={value=>setOutcome(value as Outcome)} options={[{value:'retry',label:'首次失败，重试成功'},{value:'success',label:'成功'},{value:'failure',label:'持续失败'}]}/>
   <SelectField label="异步期间外部操作" value={external} onValueChange={value=>setExternal(value as External)} options={[{value:'none',label:'无外部操作'},{value:'close',label:'0.3 秒后外部关闭'},{value:'replace',label:'0.3 秒后改为目标 B'}]}/></div>
  <Checkbox label="拒绝下一次模拟确认框关闭请求" checked={reject} onCheckedChange={value=>setReject(value===true)}/>
  <Inline gap={3} wrap><Button onClick={()=>show('confirm','本地配置方案 A')}>打开普通确认示例</Button><Button onClick={()=>show('delete','模拟项目 A')}>打开删除确认示例</Button></Inline>
  <Text size="small" tone="secondary">最近关闭请求：<output aria-label="确认组合关闭请求">{lastRequest}</output></Text>
  <Text size="small">执行次数：<output aria-label="确认组合执行次数">{requests}</output></Text>
  <Text size="small"><output aria-label="确认组合结果">{result}</output></Text>
  <ConfirmDialog open={!!target} onOpenChange={requestOpen} title={target?.intent==='delete'?'删除模拟目标？':'应用模拟方案？'} description="这是隔离的组件组合。错误保持在框内，调用方确认成功后才关闭；处理中禁止重复确认与用户取消。" intent={target?.intent} confirmLabel={target?.intent==='delete'?'确认模拟删除':'应用模拟方案'} onConfirm={confirm} busy={busy} error={error}>
   <Text>当前目标：{target?.name}。{reject?'调用方将拒绝下一次取消或 Esc 关闭请求，之后可正常取消。':'操作不会影响本地项目存档。'}</Text>
  </ConfirmDialog>
  <div className="lab-code-example"><Collapsible keepMounted title={"查看 ConfirmDialog 调用方式"}><CodeBlock>{`<ConfirmDialog open={open} onOpenChange={setOpen}
  title="删除这个项目？" description="仅删除本地示例记录。"
  intent="delete" confirmLabel="确认删除"
  onConfirm={requestDeletion} busy={busy} error={error}>
  <Text>{target.name}</Text>
</ConfirmDialog>
// onConfirm 只请求执行。调用方同步设置 busy，并处理异常、
// 成功关闭、目标身份与过期结果；公共组件不读写存档。`}</CodeBlock></Collapsible></div>
 </Stack></Panel></div>;
}
