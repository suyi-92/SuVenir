/** Maintained NumberField regressions using the actual public React control. */
import React,{StrictMode,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Button,Dialog,NumberField,Page,Panel,Stack,ThemeProvider} from '@mono-ui/core';
import '@mono-ui/core/styles.css';

const params=new URLSearchParams(location.search);
function NumberFieldReview(){
 const [value,setValue]=useState<number|null>(params.has('empty')?null:0.2);
 const [changes,setChanges]=useState<(number|null)[]>([]);
 const [submitted,setSubmitted]=useState(''),[submitCount,setSubmitCount]=useState(0);
 const [open,setOpen]=useState(false),[closeRequests,setCloseRequests]=useState(0);
 const external=params.has('external');
 const field=<NumberField label="复核数值" name="amount" value={value}
  onValueChange={next=>{setChanges(previous=>[...previous,next]);if(!params.has('reject'))setValue(next);}}
  min={-1} max={1} step={0.1} showStepper required
  readOnly={params.has('readonly')} disabled={params.has('disabled')}
  form={external?'numberfield-review-form':undefined}/>;
 // Keep the submit target above the field so a newly revealed blur error cannot
 // move it between pointerdown and pointerup. This isolates native validation
 // and blur ordering without changing or retrying the actual submit click.
 const form=<form id="numberfield-review-form" onSubmit={event=>{
   event.preventDefault();setSubmitted(JSON.stringify([...new FormData(event.currentTarget)]));setSubmitCount(count=>count+1);
  }}><Stack><Button type="submit">提交复核表单</Button>{!external&&field}</Stack></form>;
 return <Page><Panel title="NumberField 复核回归"><Stack>
  {params.has('dialog')?<><Button onClick={()=>setOpen(true)}>打开数值弹窗</Button>
   <Dialog open={open} onOpenChange={next=>{setOpen(next);if(!next)setCloseRequests(count=>count+1);}}
    title="NumberField 编辑弹窗" description="真实公共弹窗内取消数值草稿。">{form}</Dialog>
  </>:form}
  {external&&field}
  <output aria-label="复核已提交值">{String(value)}</output>
  <output aria-label="复核数值请求">{JSON.stringify(changes)}</output>
  <output aria-label="复核表单结果">{submitted}</output>
  <output aria-label="复核提交次数">{submitCount}</output>
  <output aria-label="弹窗关闭请求">{closeRequests}</output>
 </Stack></Panel></Page>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><ThemeProvider><NumberFieldReview/></ThemeProvider></StrictMode>);
