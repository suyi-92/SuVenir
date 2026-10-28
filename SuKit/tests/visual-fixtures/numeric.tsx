/** Maintained real React/browser fixture, served through Vite /@fs only. */
import React,{StrictMode,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Button,Inline,NumberField,Page,Panel,Slider,Stack,ThemeProvider} from '@mono-ui/core';
import '@mono-ui/core/styles.css';

const params=new URLSearchParams(location.search);
const readNumber=(name:string,fallback:number)=>params.has(name)?Number(params.get(name)):fallback;
const initial=params.get('value')==='null'?null:readNumber('value',0.2);
const min=readNumber('min',-1),max=readNumber('max',1),step=readNumber('step',0.1);
function NumericContract(){
 const [value,setValue]=useState(initial),[range,setRange]=useState(readNumber('range',0.2));
 const [changes,setChanges]=useState<(number|null)[]>([]),[rangeChanges,setRangeChanges]=useState<number[]>([]),[commits,setCommits]=useState<number[]>([]);
 const [disabled,setDisabled]=useState(params.has('disabled')),[readOnly,setReadOnly]=useState(params.has('readonly')),[mounted,setMounted]=useState(true),[reject,setReject]=useState(params.has('reject'));
 const [submitted,setSubmitted]=useState(''),[submitCount,setSubmitCount]=useState(0);
 const external=params.has('external');
 const number=<NumberField label="精确数值" value={value} onValueChange={next=>{setChanges(old=>[...old,next]);if(!reject)setValue(next);}} min={min} max={max} step={step} name={params.has('unnamed')?undefined:'amount'} form={external?'numeric-form':undefined} disabled={disabled} readOnly={readOnly} required={params.has('required')} showStepper size={params.has('small')?'sm':'md'} error={params.has('error')?'数值需要调用方确认。':undefined} description="较长的数值参数说明，用于检查窄容器内的换行、键盘焦点以及错误描述，不应隐藏有意义的字段信息。"/>;
 const slider=<Slider label="拖动数值" value={range} onValueChange={next=>{setRangeChanges(old=>[...old,next]);if(!reject)setRange(next);}} onValueCommit={next=>setCommits(old=>[...old,next])} min={min} max={max} step={step} name={params.has('unnamed')?undefined:'range'} form={external?'numeric-form':undefined} disabled={disabled} unit="%" description="可以使用方向键或指针调整；完成回调与变化回调独立。"/>;
 return <Page><Panel title="数值组件契约"><div data-testid="numeric-contract" style={{maxWidth:params.has('narrow')?240:640}}><Stack gap={5}>
  <form id="numeric-form" onSubmit={event=>{event.preventDefault();setSubmitted(JSON.stringify([...new FormData(event.currentTarget)]));setSubmitCount(count=>count+1);}}><Stack gap={5}>
   {!external&&mounted&&<>{number}{slider}</>}
   <Inline wrap><Button type="submit">提交数值表单</Button><Button type="reset">重置数值表单</Button></Inline>
  </Stack></form>
  {external&&mounted&&<>{number}{slider}</>}
  <Inline wrap>
   <Button onPointerDown={event=>event.preventDefault()} onClick={()=>{setValue(-0.4);setRange(-0.4);}}>外部设置为 -0.4</Button>
   <Button onPointerDown={event=>event.preventDefault()} onClick={()=>setDisabled(old=>!old)}>切换禁用</Button>
   <Button onPointerDown={event=>event.preventDefault()} onClick={()=>setReadOnly(old=>!old)}>切换只读</Button>
   <Button onPointerDown={event=>event.preventDefault()} onClick={()=>setMounted(old=>!old)}>切换挂载</Button>
   <Button onPointerDown={event=>event.preventDefault()} onClick={()=>setReject(old=>!old)}>切换拒绝</Button>
   <Button>移出焦点</Button>
  </Inline>
  <output aria-label="数值受控值">{String(value)}</output><output aria-label="数值变化">{JSON.stringify(changes)}</output>
  <output aria-label="滑块受控值">{String(range)}</output><output aria-label="滑块变化">{JSON.stringify(rangeChanges)}</output><output aria-label="滑块完成">{JSON.stringify(commits)}</output>
  <output aria-label="表单结果">{submitted}</output><output aria-label="表单提交次数">{submitCount}</output>
 </Stack></div></Panel></Page>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><ThemeProvider><NumericContract/></ThemeProvider></StrictMode>);
