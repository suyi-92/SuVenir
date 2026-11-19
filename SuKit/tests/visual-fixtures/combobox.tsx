/** Maintained public React consumer; browser events exercise the real component. */
import React,{StrictMode,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Button,Combobox,Dialog,Inline,Page,Panel,Stack,TextField,ThemeProvider,type ComboboxOption} from '@mono-ui/core';
import '@mono-ui/core/styles.css';

const params=new URLSearchParams(location.search);
const initial=params.has('empty')?null:params.has('missing')?'gone':params.has('disabledSelected')?'locked':'alpha';
const original:readonly ComboboxOption[]=[
 {value:'alpha',label:'Atlas 中文项目'},
 {value:'beta',label:'边界验证项目'},
 {value:'locked',label:'已停用项目',disabled:true},
 {value:'same-a',label:'重复名称'},
 {value:'same-b',label:'重复名称'},
 ...Array.from({length:12},(_,index)=>({value:`project-${index+1}`,label:`本地项目 ${String(index+1).padStart(2,'0')}：中文候选用于验证稳定身份和内部滚动`})),
 {value:'long',label:'这是一个非常长的中文项目名称，用来验证候选列表在狭窄窗口边缘仍能完整换行、指针选中与内部滚动，不应让整个页面横向溢出'},
];
function ComboboxContract(){
 const [value,setValue]=useState<string|null>(initial),[options,setOptions]=useState<readonly ComboboxOption[]>(original);
 const [requests,setRequests]=useState<(string|null)[]>([]),[disabled,setDisabled]=useState(params.has('disabled')),[reject,setReject]=useState(params.has('reject')),[mounted,setMounted]=useState(true);
 const [submitted,setSubmitted]=useState(''),[submits,setSubmits]=useState(0),[outsideActions,setOutsideActions]=useState(0),[backgroundActions,setBackgroundActions]=useState(0),[dialog,setDialog]=useState(false),[closes,setCloses]=useState(0);
 const external=params.has('external'),inDialog=params.has('dialog');
 const field=mounted&&<Combobox label="契约项目" value={value} onValueChange={next=>{setRequests(old=>[...old,next]);if(!reject)setValue(next);}} options={options}
  name={params.has('unnamed')?undefined:'project'} form={external?'combobox-form':undefined} required={params.has('required')} disabled={disabled} size={params.has('small')?'sm':'md'}
  allowCustomValue={params.has('custom')} maxLength={params.has('length')?8:undefined}
  placeholder="输入项目名称" autoFocus={params.has('autofocus')} hideLabel={params.has('hideLabel')} id="contract-project" aria-describedby="extra-project-help"
  description="输入中文或英文片段搜索，只有明确选中候选才会提交。" error={params.has('error')?'项目需要调用方确认。':undefined}/>;
 const form=<Stack gap={4}>
  <p id="extra-project-help">项目身份与搜索文本分别管理。</p>
  <TextField label="前一个字段"/>
  <form id="combobox-form" onSubmit={event=>{event.preventDefault();setSubmitted(JSON.stringify([...new FormData(event.currentTarget)]));setSubmits(old=>old+1);}}><Stack gap={4}>
   {!external&&field}
   <TextField label="后一个字段"/>
   <Inline wrap><Button type="submit">提交项目表单</Button><Button type="reset">重置项目表单</Button></Inline>
  </Stack></form>
  {external&&field}
  <TextField label="外部字段"/>
  <Button onClick={()=>setOutsideActions(old=>old+1)}>外部原生动作</Button>
 </Stack>;
 return <Page><Panel title="Combobox 契约"><div data-testid="combobox-contract" style={{maxWidth:params.has('narrow')?240:640}}><Stack gap={5}>
  <div style={{position:'fixed',left:12,top:12,zIndex:1}}><Button onClick={()=>setBackgroundActions(old=>old+1)}>页面背景动作</Button></div>
  {inDialog?<Button onClick={()=>setDialog(true)}>打开项目弹窗</Button>:form}
  <Inline wrap>
   <Button onPointerDown={event=>event.preventDefault()} onClick={()=>setValue('beta')}>外部设置 Beta</Button>
   <Button onPointerDown={event=>event.preventDefault()} onClick={()=>setDisabled(old=>!old)}>切换禁用</Button>
   <Button onPointerDown={event=>event.preventDefault()} onClick={()=>setReject(old=>!old)}>切换拒绝</Button>
   <Button onPointerDown={event=>event.preventDefault()} onClick={()=>setMounted(old=>!old)}>切换挂载</Button>
   <Button onPointerDown={event=>event.preventDefault()} onClick={()=>setOptions(old=>old.map(item=>({...item})))}>重建相同候选</Button>
   <Button onPointerDown={event=>event.preventDefault()} onClick={()=>setOptions(old=>[...old].reverse())}>重排候选</Button>
   <Button onPointerDown={event=>event.preventDefault()} onClick={()=>setOptions(old=>old.filter(item=>item.value!==value))}>移除当前候选</Button>
   <Button onPointerDown={event=>event.preventDefault()} onClick={()=>setOptions(old=>old.filter(item=>item.value!=='beta'))}>移除 Beta 候选</Button>
   <Button onPointerDown={event=>event.preventDefault()} onClick={()=>setOptions(old=>old.map(item=>item.value===value?{...item,label:'外部更新后的项目名称'}:item))}>更新当前标签</Button>
   <Button onPointerDown={event=>event.preventDefault()} onClick={()=>setOptions(old=>old.map(item=>item.value===value?{...item,disabled:true}:item))}>禁用当前候选</Button>
   <Button onPointerDown={event=>event.preventDefault()} onClick={()=>setOptions([{value:'replacement',label:'全新替代候选'}])}>替换全部候选</Button>
   <Button onPointerDown={event=>event.preventDefault()} onClick={()=>setOptions([
    {value:'valid',label:'合法保留项'}, {value:'',label:'非法空值'}, {value:'duplicate',label:'歧义第一项'}, {value:'duplicate',label:'歧义第二项'},
    {label:'缺少身份'} as ComboboxOption,
   ])}>注入非法候选</Button>
  </Inline>
  <output aria-label="项目受控值">{String(value)}</output><output aria-label="项目变化请求">{JSON.stringify(requests)}</output>
  <output aria-label="项目表单结果">{submitted}</output><output aria-label="项目提交次数">{submits}</output><output aria-label="外部动作次数">{outsideActions}</output><output aria-label="页面背景动作次数">{backgroundActions}</output><output aria-label="项目弹窗关闭请求">{closes}</output>
 </Stack></div></Panel>
 <Dialog open={dialog} onOpenChange={next=>{setDialog(next);if(!next)setCloses(old=>old+1);}} title="项目选择弹窗" description="使用公共 Combobox 的真实表单组合。">{inDialog&&form}</Dialog>
 </Page>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><ThemeProvider><ComboboxContract/></ThemeProvider></StrictMode>);
