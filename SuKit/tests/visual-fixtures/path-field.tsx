/** Maintained public-component fixture. No path is resolved or read. */
import React,{StrictMode,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Button,Dialog,Inline,Page,Panel,PathField,Stack,TextField,ThemeProvider,type PathFieldProps} from '@mono-ui/core';
import '@mono-ui/core/styles.css';

const params=new URLSearchParams(location.search);
const initial=params.has('empty')?'':String.raw`  \\合成服务器\资源\中文 O'Neil "原图".png  `;
function PathFieldContract(){
 const [value,setValue]=useState(initial),[requests,setRequests]=useState<string[]>([]),[browseCount,setBrowseCount]=useState(0);
 const [busy,setBusy]=useState(params.has('busy')),[disabled,setDisabled]=useState(params.has('disabled')),[mounted,setMounted]=useState(true);
 const [readOnly,setReadOnly]=useState(params.has('readonly')),[selectionResult,setSelectionResult]=useState('');
 const [submitted,setSubmitted]=useState(''),[submits,setSubmits]=useState(0),[other,setOther]=useState('');
 const [dialogOpen,setDialogOpen]=useState(false);
 const outside=useRef<HTMLDivElement>(null),external=params.has('external');
 const finishSelection=(result:'success'|'cancelled'|'error')=>{
  if(result==='success')setValue(String.raw`D:\选择结果\新的路径.txt`);
  if(params.has('finishDisable'))setDisabled(true);
  if(params.has('finishReadonly'))setReadOnly(true);
  if(params.has('finishUnmount'))setMounted(false);
  setSelectionResult(result);setBusy(false);
 };
 const inputProps:PathFieldProps={label:'契约资源路径',value,onValueChange:next=>{
  setRequests(previous=>[...previous,next]);
  if(!params.has('reject'))setValue(next);
  if(next===''){
   if(params.has('clearFocusOutside'))outside.current?.querySelector('input')?.focus();
   if(params.has('clearUnmount'))setMounted(false);
   if(params.has('clearDisable'))setDisabled(true);
  }
 },onBrowse:params.has('no-browse')?undefined:()=>{
  setBrowseCount(count=>count+1);
  if(params.has('browseBusy'))setBusy(true);
  if(params.has('browseFocusOutside'))outside.current?.querySelector('input')?.focus();
 },name:params.has('unnamed')?undefined:'resourcePath',form:external?'path-field-form':undefined,
 disabled,readOnly,busy,required:params.has('required'),autoFocus:params.has('autofocus'),
 description:'只保留原始文本，不解释或读取路径。',error:params.has('error')?'调用方校验失败，可修改后重试。':undefined,
 'aria-describedby':'path-extra-help',id:'contract-resource-path'};
 const field=mounted&&<PathField {...inputProps}/>;
 if(params.has('dialog'))return <Page><Button onClick={()=>setDialogOpen(true)}>打开路径弹窗</Button>
  <Dialog open={dialogOpen} onOpenChange={setDialogOpen} title="路径选择设置" description="选择路径时保持布局稳定。" footer={<Button onClick={()=>setDialogOpen(false)}>关闭路径弹窗</Button>}>
   <Stack gap={4}>
    <p id="path-extra-help">合成路径仅用于显示。</p>{field}<TextField label="后一个字段"/>
    <Inline wrap>
     <Button onPointerDown={event=>event.preventDefault()} onClick={()=>finishSelection('success')}>完成路径选择</Button>
     <Button onPointerDown={event=>event.preventDefault()} onClick={()=>finishSelection('cancelled')}>取消路径选择</Button>
     <Button onPointerDown={event=>event.preventDefault()} onClick={()=>finishSelection('error')}>路径选择失败</Button>
    </Inline>
    <output aria-label="路径选择请求次数">{browseCount}</output><output aria-label="路径选择结果">{selectionResult||'等待选择'}</output>
   </Stack>
  </Dialog>
 </Page>;
 return <Page><Panel title="PathField 契约"><div data-testid="path-field-contract" style={{maxWidth:params.has('narrow')?180:640,overflowWrap:'anywhere'}}><Stack gap={4}>
  <p id="path-extra-help">合成路径仅用于显示。</p>
  <TextField label="前一个字段"/>
  <form id="path-field-form" onSubmit={event=>{event.preventDefault();setSubmitted(JSON.stringify([...new FormData(event.currentTarget)]));setSubmits(count=>count+1);}}><Stack gap={4}>
   {!external&&field}
   <TextField label="后一个字段"/>
   <Inline wrap><Button type="submit">提交路径表单</Button><Button type="reset">重置路径表单</Button></Inline>
  </Stack></form>
  {external&&field}
  <div ref={outside}><TextField label="外部字段" value={other} onChange={event=>setOther(event.currentTarget.value)}/></div>
  <Inline wrap>
   <Button onClick={()=>setBusy(current=>!current)}>切换忙碌</Button>
   <Button onClick={()=>setBusy(false)}>结束忙碌</Button>
   <Button onPointerDown={event=>event.preventDefault()} onClick={()=>finishSelection('success')}>完成路径选择</Button>
   <Button onPointerDown={event=>event.preventDefault()} onClick={()=>finishSelection('cancelled')}>取消路径选择</Button>
   <Button onPointerDown={event=>event.preventDefault()} onClick={()=>finishSelection('error')}>路径选择失败</Button>
   <Button onPointerDown={event=>event.preventDefault()} onClick={()=>setDisabled(current=>!current)}>切换禁用</Button>
   <Button onClick={()=>setValue(String.raw`D:\外部资源\新的路径.txt`)}>外部更新路径</Button>
  </Inline>
  {params.has('second')&&<PathField label="第二资源路径" value="" onValueChange={()=>{}} onBrowse={()=>{}}/>}
  <output aria-label="路径变化请求">{JSON.stringify(requests)}</output>
  <output aria-label="路径选择请求次数">{browseCount}</output>
  <output aria-label="路径选择结果">{selectionResult}</output>
  <output aria-label="路径表单结果">{submitted}</output>
  <output aria-label="路径提交次数">{submits}</output>
 </Stack></div></Panel></Page>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><ThemeProvider><PathFieldContract/></ThemeProvider></StrictMode>);
