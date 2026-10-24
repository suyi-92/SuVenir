import React,{useEffect,useRef,useState} from 'react';
import {Collapsible,ActionButton,Button,Checkbox,CodeBlock,Dialog,Inline,Panel,PathField,RadioGroup,ResizablePanels,SelectField,Stack,Text,TextField} from '@mono-ui/core';

type Outcome='success'|'cancel'|'failure';
export const resourcePaths={
 A:'E:\\合成资源\\项目 A\\说明 \'初稿\'.txt',
 B:'\\\\demo-server\\合成共享\\资源 B\\预览 "副本".txt',
 chinese:'  E:\\模拟资源\\很长的中文路径与空格\\设计说明和保留的原始字符串\\最终版本 \'副本\'.txt  ',
 english:'E:\\SyntheticResources\\'+'ContinuousEnglishDirectoryWithoutBreaks\\'.repeat(5)+'Preview.txt',
};

// Accepted values live outside the category branches. Every explicit external
// update has an identity, including a reset to the same string (ABA).
export function useResourceExamples(){
 const [path,setPath]=useState(resourcePaths.A),[target,setTarget]=useState<'A'|'B'>('A');
 const [disabled,setDisabled]=useState(false),[readOnly,setReadOnly]=useState(false),[reject,setReject]=useState(false);
 const [outcome,setOutcome]=useState<Outcome>('success'),[delay,setDelay]=useState('1200');
 const [requests,setRequests]=useState(0),[changes,setChanges]=useState(0),[result,setResult]=useState('尚未选择。');
 const [error,setError]=useState('');
 const [formResult,setFormResult]=useState('尚未提交。'),[size,setSize]=useState(45),[rejectSize,setRejectSize]=useState(false),[commit,setCommit]=useState('尚未完成调整。');
 const revision=useRef(0),currentTarget=useRef(target),rejectRef=useRef(reject),cancellers=useRef(new Set<()=>void>());
 rejectRef.current=reject;
 const invalidate=()=>{revision.current++;for(const cancel of cancellers.current)cancel();};
 const updatePath=(value:string)=>{invalidate();setPath(value);};
 const requestPath=(value:string)=>{setChanges(count=>count+1);if(!rejectRef.current)updatePath(value);};
 return {path,target,disabled,readOnly,reject,outcome,delay,requests,changes,result,error,setError,formResult,size,rejectSize,commit,
  revision,currentTarget,rejectRef,cancellers,invalidate,updatePath,requestPath,setReject,setOutcome,setDelay,setRequests,setChanges,setResult,setFormResult,setSize,setRejectSize,setCommit,
  changeTarget:()=>{invalidate();const next=currentTarget.current==='A'?'B':'A';currentTarget.current=next;setTarget(next);setPath(resourcePaths[next]);},
  changeDisabled:(value:boolean)=>{invalidate();setDisabled(value);},changeReadOnly:(value:boolean)=>{invalidate();setReadOnly(value);},
 };
}
type ResourceState=ReturnType<typeof useResourceExamples>;
interface Operation {id:number;revision:number;target:'A'|'B';cancel:()=>void}

function useSimulatedPicker(state:ResourceState){
 const [busy,setBusy]=useState(false);
 const active=useRef<Operation|null>(null),generation=useRef(0),alive=useRef(true);
 const invalidate=()=>{generation.current++;const previous=active.current;active.current=null;previous?.cancel();if(alive.current)setBusy(false);};
 useEffect(()=>{
  alive.current=true;state.cancellers.current.add(invalidate);
  return()=>{alive.current=false;state.cancellers.current.delete(invalidate);invalidate();};
 },[]);
 const browse=()=>{
  if(active.current||state.disabled||state.readOnly)return;
  const id=++generation.current,revision=state.revision.current,target=state.currentTarget.current,outcome=state.outcome;
  let timer:ReturnType<typeof setTimeout>;
  const task=new Promise<Outcome|'obsolete'>(resolve=>{
   timer=setTimeout(()=>resolve(outcome),Number(state.delay));
   active.current={id,revision,target,cancel:()=>{clearTimeout(timer);resolve('obsolete');}};
  });
  // Occupy synchronously before React renders busy; the identity also guards
  // catch/finally so a cancelled operation cannot finish a newer operation.
  setBusy(true);state.setError('');state.setRequests(count=>count+1);
  const current=()=>alive.current&&active.current?.id===id&&generation.current===id&&state.revision.current===revision&&state.currentTarget.current===target;
  void (async()=>{
   try{
    const outcome=await task;if(!current()||outcome==='obsolete')return;
    if(outcome==='failure')throw new Error('模拟路径选择失败；原路径保留，请重试。');
    if(outcome==='cancel'){state.setResult('用户取消模拟选择；保留调用方当前路径。');return;}
    // Finish ownership before publishing an accepted external value.
    active.current=null;setBusy(false);state.requestPath(resourcePaths[target]);
    state.setResult(state.rejectRef.current?'父级拒绝模拟选择结果；保留原路径。':`已接受目标 ${target} 的合成路径。`);
   }catch(problem){if(current()){state.setError(problem instanceof Error?problem.message:'模拟选择失败，请重试。');state.setResult('模拟失败，原路径未变。');}}
   finally{if(current()){active.current=null;setBusy(false);}}
  })();
 };
 return {busy,error:state.error,browse};
}

function PathEditor({state,prefix='',compact=false}:{state:ResourceState;prefix?:string;compact?:boolean}){
 const picker=useSimulatedPicker(state),form=useRef<HTMLFormElement>(null);
 const controls=<Stack gap={4}>
  <RadioGroup label={`${prefix}路径模拟结果`} value={state.outcome} onValueChange={value=>state.setOutcome(value as Outcome)} options={[
   {value:'success',label:'成功：返回当前目标的合成路径'},{value:'cancel',label:'用户取消：保留当前路径'},{value:'failure',label:'失败：保持错误直到重试'},
  ]}/>
  <SelectField label={`${prefix}模拟选择耗时`} value={state.delay} onValueChange={state.setDelay} options={[{value:'1200',label:'1.2 秒'},{value:'2400',label:'2.4 秒'}]}/>
  <Inline gap={3} wrap>
   <Checkbox label={`${prefix}拒绝路径修改请求`} checked={state.reject} onCheckedChange={value=>state.setReject(value===true)}/>
   <Checkbox label={`${prefix}禁用路径字段`} checked={state.disabled} onCheckedChange={value=>state.changeDisabled(value===true)}/>
   <Checkbox label={`${prefix}只读路径字段`} checked={state.readOnly} onCheckedChange={value=>state.changeReadOnly(value===true)}/>
  </Inline>
  <Inline gap={3} wrap>
   <Button onClick={()=>state.updatePath('')}>外部设为空路径</Button>
   <Button onClick={()=>state.updatePath(resourcePaths.chinese)}>外部设置长中文路径</Button>
   <Button onClick={()=>state.updatePath(resourcePaths.english)}>外部设置连续英文路径</Button>
   <Button onClick={()=>state.updatePath(state.path)}>外部重置为当前路径</Button>
   <Button onClick={()=>{state.updatePath(state.path);picker.browse();}} disabled={state.disabled||state.readOnly}>作废并重新选择</Button>
   <Button onClick={state.changeTarget}>切换模拟目标</Button>
  </Inline>
 </Stack>;
 return <Stack gap={4}>
  {compact?<Text size="small" tone="secondary">模拟路径选择，不读取真实文件。</Text>:<Stack gap={2}><Text size="label">模拟路径选择，不读取真实文件</Text><Text size="small" tone="secondary">合成名称、路径与预览仅属于本次 Lab 会话，不访问文件、网络或用户存档。</Text></Stack>}
  {!compact&&controls}
  <Text size="small">当前目标：<span aria-label={`${prefix}模拟路径目标`}>{state.target}</span></Text>
  <form ref={form} aria-label={`${prefix}路径示例表单`} onSubmit={event=>{event.preventDefault();state.setFormResult(JSON.stringify([...new FormData(event.currentTarget)]));}}>
   <Stack gap={4}>
    <PathField label={`${prefix}资源路径`} name="resourcePath" value={state.path} onValueChange={state.requestPath} onBrowse={picker.browse} disabled={state.disabled} readOnly={state.readOnly} busy={picker.busy} required error={picker.error} description="原始字符串直接参与 FormData；忙碌暂只读，是否阻止整表提交由调用方决定。"/>
    <Inline gap={3} wrap><ActionButton action="confirm" label={`${prefix}提交路径表单`} type="submit"/><Button onClick={()=>form.current?.requestSubmit()}>{prefix}通过 requestSubmit 提交路径</Button></Inline>
   </Stack>
  </form>
  {picker.error&&<ActionButton action="refresh" label={`${prefix}重试模拟路径选择`} onClick={event=>{
   // The explicit retry clears its persistent error and removes this action.
   // Hand off only this action's current focus before it unmounts.
   if(event.currentTarget.ownerDocument.activeElement===event.currentTarget)form.current?.querySelector('input')?.focus({preventScroll:true});
   picker.browse();
  }} disabled={state.disabled||state.readOnly||picker.busy}/>}
  {compact&&<div className="lab-code-example" data-testid="resource-picker-controls"><Collapsible keepMounted title={"模拟结果与外部状态"}>{controls}</Collapsible></div>}
  <Text size="small">选择次数：<span aria-label={`${prefix}路径选择次数`}>{state.requests}</span> · 值请求次数：<span aria-label={`${prefix}路径值请求次数`}>{state.changes}</span></Text>
  <Text size="small"><span aria-label={`${prefix}路径选择结果`}>{picker.busy?`正在模拟选择目标 ${state.target}。`:state.result}</span></Text>
  {!compact&&<Text as="div" size="mono">已接受原串：<span aria-label={`${prefix}已接受路径`}>{JSON.stringify(state.path)}</span></Text>}
  <Text as="div" size="mono">FormData：<span aria-label={`${prefix}路径 FormData`}>{state.formResult}</span></Text>
 </Stack>;
}

export function PathExamples({state}:{state:ResourceState}){
 return <div data-testid="path-examples"><Panel title="路径选择" description="PathField 保留原始文本；公共层只请求清除或选择，应用处理异步与平台适配。纳入内部固定 0.4.0，旧固定 0.3.0 不含此组件。"><Stack gap={5}>
  <PathEditor state={state}/>
  <div className="lab-field-states">
   <PathField label="禁用路径对照" value={resourcePaths.B} onValueChange={()=>{}} onBrowse={()=>{}} disabled/>
   <PathField label="只读路径对照" value={resourcePaths.A} onValueChange={()=>{}} onBrowse={()=>{}} readOnly/>
  </div>
  <div className="lab-code-example"><Collapsible keepMounted title={"未来应用选择适配方式"}><CodeBlock>{`// 应用 adapter 调用系统选择器；本 Lab 没有安装原生 dialog 插件。
// 同步占用请求身份/busy，并在外部重置、切目标和卸载时作废。
const result = await applicationAdapter.choosePath();
// 仅当前有效请求：成功 setPath(result.path)，取消保持当前值，失败保留错误。
<PathField label="资源路径" value={path} onValueChange={setPath}
  onBrowse={requestBrowse} busy={busy} error={error} name="resourcePath" />
// 原串不 trim、不变换斜杠、不推断路径存在。busy/readOnly 不参加原生 required 校验。`}</CodeBlock></Collapsible></div>
 </Stack></Panel></div>;
}

function ResourcePreview({state}:{state:ResourceState}){
 return <Stack gap={4}>
  <Text size="label">合成资源 {state.target} · 预览</Text>
  <Text as="div" size="mono"><span aria-label="资源预览路径">{state.path||'未设置路径'}</span></Text>
  <Text>此预览读取同一份已接受状态。输入的路径只是文字；下方内容为合成说明，并非文件内容。</Text>
  <TextField label="预览局部草稿" placeholder="拖动、缩窄后保留这份未提交文本"/>
  <div className="lab-resource-copy ui-scroll-area" tabIndex={0} aria-label="合成资源说明滚动区">
   {Array.from({length:8},(_,index)=><Text as="p" key={index}>合成段落 {index+1}：路径设置与预览共享状态。LongContinuousEnglishResourceNameWithoutBreaksAndWithMoreCharacters。拖动不卸载内容、不访问真实文件。</Text>)}
  </div>
 </Stack>;
}

function ResourcePanels({state,prefix=''}:{state:ResourceState;prefix?:string}){
 return <ResizablePanels primaryLabel={`${prefix}资源设置主栏`} secondaryLabel={`${prefix}合成资源预览`} primarySize={state.size} onSizeChange={value=>{if(!state.rejectSize)state.setSize(value);}} onSizeCommit={value=>state.setCommit(`${value.toFixed(2)}%`)} primary={<PathEditor state={state} prefix={prefix} compact/>} secondary={<ResourcePreview state={state}/>}/>;
}

export function ResizableExamples({state}:{state:ResourceState}){
 const [narrow,setNarrow]=useState(false),[open,setOpen]=useState(false);
 return <div data-testid="resizable-examples"><Panel title="可调整双栏与资源预览" description="左右双栏保持挂载。主栏比例为扣除分隔条后可分配宽度的百分比，范围 20%～80%，左右键每次 1%，Home/End 到边界。"><Stack gap={5}>
  <Inline gap={3} wrap><Checkbox label="拒绝双栏尺寸请求" checked={state.rejectSize} onCheckedChange={value=>state.setRejectSize(value===true)}/><Checkbox label="使用 360px 窄容器" checked={narrow} onCheckedChange={value=>setNarrow(value===true)}/><Button onClick={()=>state.setSize(40)}>外部重置主栏为 40%</Button><Button onClick={()=>{state.invalidate();setOpen(true);}}>打开资源预览组合弹窗</Button></Inline>
  <Text size="small">已接受主栏比例：<span aria-label="资源主栏比例">{state.size.toFixed(2)}%</span> · 最近完成：<span aria-label="资源尺寸完成值">{state.commit}</span></Text>
  <div className="lab-resource-container" data-narrow={narrow||undefined}><ResourcePanels state={state}/></div>
  <Dialog open={open} onOpenChange={value=>{state.invalidate();setOpen(value);}} title="资源预览组合弹窗" description="活动拖动先按 Esc 取消，保留已接受比例；再次 Esc 关闭弹窗。关闭同时卸载并清理本次选择任务。">
   <ResourcePanels state={state} prefix="弹窗"/>
  </Dialog>
  <div className="lab-code-example"><Collapsible keepMounted title={"查看 ResizablePanels 调用方式"}><CodeBlock>{`<ResizablePanels primaryLabel="资源设置主栏"
  primarySize={size} onSizeChange={setSize} onSizeCommit={recordAcceptedSize}
  primary={<PathField value={path} onValueChange={setPath} onBrowse={requestBrowse} label="路径" />}
  secondary={<Preview path={path} />} />
// 百分比扣除分隔条；受控父值唯一来源。正常结束且最终显示值改变才 commit。
// Esc/pointercancel/失焦/外部重置/约束或宽度变化/卸载只清理，不回滚已接受值。
// 首版 LTR 物理左右，不折叠、不持久化，不承诺固定像素最小宽度。`}</CodeBlock></Collapsible></div>
 </Stack></Panel></div>;
}
