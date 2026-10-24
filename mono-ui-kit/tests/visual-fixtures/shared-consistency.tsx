import React,{StrictMode,useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {ActionButton,Button,Collapsible,ConfirmDialog,Dialog,Inline,NumberField,Page,Panel,Popover,SelectField,Stack,Text,TextArea,TextField,ThemeProvider,ToastProvider,useToast} from '@mono-ui/core';
import '@mono-ui/core/styles.css';

declare global {interface Window {consistency:{open:(target:string)=>void;update:(target:string)=>void;close:()=>void;busy:(busy:boolean)=>void;error:(error:string)=>void}}}
function AsyncChild(){
 const [value,setValue]=useState('初始内部状态');
 useEffect(()=>{const update=()=>setValue('内部异步已更新');window.addEventListener('consistency-child',update);return()=>window.removeEventListener('consistency-child',update);},[]);
 return <Text>{value}</Text>;
}
function Contract(){
 const confirm=new URLSearchParams(location.search).has('confirm'),{toast}=useToast();
 const [target,setTarget]=useState<string|null>(null),[open,setOpen]=useState(false),[count,setCount]=useState(0),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const [choice,setChoice]=useState('option-1'),[popover,setPopover]=useState(false),[fieldState,setFieldState]=useState('normal');
 const close=()=>{setOpen(false);setTarget(null);setError('');setBusy(false);};
 const show=(value:string)=>{setTarget(value);setOpen(true);};
 window.consistency={open:show,update:setTarget,close,busy:setBusy,error:setError};
 const options=Array.from({length:60},(_,i)=>({value:`option-${i+1}`,label:`选项 ${i+1}`,disabled:i===2}));
 const fields=<Stack gap={4}><Text>目标正文：{target}</Text><TextField label="目标字段" value={target??''} readOnly/>
  <SelectField label="弹层长列表" value={choice} onValueChange={setChoice} options={options}/>
  <Popover open={popover} onOpenChange={setPopover} title="内层编辑" trigger={<Button>打开内层编辑</Button>}><TextField label="内层字段"/></Popover>
  <Button onClick={()=>toast('弹层内共享通知')}>发出通知</Button><AsyncChild/>
 </Stack>;
 return <Page><Panel title="共享能力组合契约"><Stack gap={5}>
  <Inline wrap><Button onClick={()=>show('A')}>打开 A</Button><Button onClick={()=>show('B')}>打开 B</Button><Text>执行次数：{count}</Text></Inline>
  <SelectField label="字段共同状态" value={fieldState} onValueChange={setFieldState} options={['normal','error','disabled','readonly'].map(value=>({value,label:value}))}/>
  <TextField label="组合单行字段" defaultValue="可编辑" disabled={fieldState==='disabled'} readOnly={fieldState==='readonly'} error={fieldState==='error'?'共同错误':undefined}/><TextArea label="组合多行字段" rows={3} defaultValue={Array.from({length:30},(_,i)=>`第 ${i+1} 行`).join('\n')} disabled={fieldState==='disabled'} readOnly={fieldState==='readonly'} error={fieldState==='error'?'共同错误':undefined}/><NumberField label="组合数值字段" value={5} onValueChange={()=>{}} disabled={fieldState==='disabled'} readOnly={fieldState==='readonly'} error={fieldState==='error'?'共同错误':undefined}/>
  <SelectField label="独立长列表" value={choice} onValueChange={setChoice} options={options}/>
  <form id="retained-form"><Collapsible title="保留子树的折叠" keepMounted><TextField label="折叠草稿" name="draft" defaultValue="初始草稿"/><AsyncChild/></Collapsible></form>
  <form id="unmounted-form"><Collapsible title="卸载字段的折叠" defaultOpen><TextField label="卸载草稿" name="removed" defaultValue="卸载值"/></Collapsible></form>
  {confirm?<ConfirmDialog open={open} onOpenChange={next=>{if(!next)close();}} title={`确认 ${target??'空'}`} description={`确认目标 ${target??'空'}`} busy={busy} error={error} onConfirm={()=>{setCount(value=>value+1);close();}}>{fields}</ConfirmDialog>
   :<Dialog open={open} onOpenChange={next=>{if(!next)close();}} title={`详情 ${target??'空'}`} description={`目标说明 ${target??'空'}`} footer={<><ActionButton action="cancel" onClick={close}/><ActionButton action="confirm" onClick={()=>{setCount(value=>value+1);close();}}/></>}>{fields}</Dialog>}
 </Stack></Panel></Page>;
}
const bare=new URLSearchParams(location.search).has('bare');
createRoot(document.getElementById('root')!).render(<StrictMode><ThemeProvider>{bare?<div className="ui-scroll-area" role="region" aria-label="仅 Provider 滚动区" tabIndex={0} style={{height:100,overflow:'auto'}}><div style={{height:700}}>只有应用容器，没有其他 core viewport</div></div>:<ToastProvider><Contract/></ToastProvider>}</ThemeProvider></StrictMode>);
