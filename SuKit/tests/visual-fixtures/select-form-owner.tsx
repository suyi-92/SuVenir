import React,{useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {flushSync} from 'react-dom';
import {Button,Page,SelectField,Stack,ThemeProvider} from '@mono-ui/core';
import '@mono-ui/core/styles.css';

const params=new URLSearchParams(location.search);
function Fixture(){
 const [value,setValue]=useState('alpha'),[requests,setRequests]=useState<string[]>([]);
 const [generation,setGeneration]=useState(0),[present,setPresent]=useState(!params.has('absent'));
 const [replaceOnReset,setReplaceOnReset]=useState(params.has('replace-on-reset')),[locked,setLocked]=useState(false);
 const [emptyOption,setEmptyOption]=useState(params.has('empty-option'));
 const [updateOnReset,setUpdateOnReset]=useState(params.get('update-on-reset'));
 const previous=useRef<HTMLFormElement|null>(null);
 const replace=()=>{previous.current=document.getElementById('edge-form') as HTMLFormElement|null;setGeneration(current=>current+1);setPresent(true);};
 const updateDuringReset=(phase:string,event:React.FormEvent<HTMLFormElement>)=>{
  if(updateOnReset!==phase)return;
  if(params.has('cancel-update'))event.preventDefault();
  flushSync(()=>{setUpdateOnReset(null);setValue('gamma');});
 };
 return <ThemeProvider><Page><Stack gap={4}>
  {present&&<form key={generation} id="edge-form" data-generation={generation} onResetCapture={event=>updateDuringReset('capture',event)} onReset={event=>{
   updateDuringReset('bubble',event);
   if(params.has('cancel'))event.preventDefault();
   if(replaceOnReset)flushSync(()=>{setReplaceOnReset(false);replace();});
  }}><Button type="reset">重置当前表单</Button></form>}
  <SelectField label="外部选择" name="choice" form="edge-form" value={value} onValueChange={next=>{setRequests(current=>[...current,next]);if(!locked)setValue(next);}} options={[...(emptyOption?[{value:'',label:'空值选项'}]:[]),{value:'alpha',label:'Alpha'},{value:'beta',label:'Beta'},{value:'gamma',label:'Gamma'}]}/>
  <Button onClick={replace}>替换同 ID 表单</Button>
  <Button onClick={()=>previous.current?.reset()}>重置已移除表单</Button>
  <Button onClick={()=>setLocked(true)}>拒绝后续请求</Button>
  <Button onClick={()=>setValue('')}>清空受控值</Button>
  <Button onClick={()=>setEmptyOption(current=>!current)}>切换空值选项</Button>
  <output aria-label="选择请求">{JSON.stringify(requests)}</output>
  <output aria-label="当前值">{value}</output>
 </Stack></Page></ThemeProvider>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
