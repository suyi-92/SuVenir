/** Real React/Radix contract fixture. Served by Vite only in tests; not a product route. */
import React,{StrictMode,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {ActionButton,AppShell,Button,Dialog,Inline,Page,Panel,SearchField,SelectField,Stack,Text,TextArea,TextField,ThemeProvider} from '@mono-ui/core';
import '@mono-ui/core/styles.css';

const options=[{value:'alpha',label:'Alpha'},{value:'beta',label:'Beta'},{value:'locked',label:'Locked',disabled:true}];
const params=new URLSearchParams(location.search);
function Fields(){
 const [text,setText]=useState('保留 selection 文字'),[search,setSearch]=useState('搜索'),[count,setCount]=useState(0),[open,setOpen]=useState(false),[choice,setChoice]=useState('alpha');
 return <Stack gap={5}>
  <TextField label="字段一" value={text} onChange={event=>setText(event.target.value)}/>
  <TextField label="字段二"/><TextArea label="多行说明"/>
  <Inline wrap><Button onPointerDown={event=>event.preventDefault()} onClick={()=>setCount(count+1)}>保留输入焦点</Button><Button onClick={()=>setCount(count+1)}>普通按钮</Button><a href="#link">原生链接</a><span tabIndex={0}>可聚焦内容</span><div contentEditable suppressContentEditableWarning>可编辑内容</div></Inline>
  <output aria-label="动作次数">{count}</output><SearchField label="测试搜索" value={search} onValueChange={setSearch}/>
  <div data-testid="blank">真正的非交互空白</div>
  <Button onClick={()=>setOpen(true)}>打开字段弹窗</Button>
  <Dialog open={open} onOpenChange={setOpen} title="字段 Portal"><TextField label="弹窗字段" autoFocus/><SelectField label="弹窗选择" value={choice} onValueChange={setChoice} options={options}/></Dialog>
 </Stack>;
}
function FormContract(){
 const initial=params.get('value')??'',hasEmpty=params.has('empty'),external=params.has('external'),[value,setValue]=useState(initial),[submitted,setSubmitted]=useState(''),[open,setOpen]=useState(false),[locked,setLocked]=useState(false);
 const field=<SelectField label="表单选择" name={params.has('unnamed')?undefined:'choice'} value={value} onValueChange={locked?()=>{}:setValue} options={hasEmpty?[{value:'',label:'全部选项'},...options]:options} required={params.has('required')} disabled={params.has('disabled')} form={external?'contract-form':undefined} autoFocus={params.has('auto')}/>;
 const submit=(event:React.FormEvent<HTMLFormElement>)=>{event.preventDefault();setSubmitted(JSON.stringify([...new FormData(event.currentTarget)]));};
 return <Stack gap={5}>
  <form id="contract-form" onSubmit={submit}><Stack gap={4}>{!external&&field}<Inline><ActionButton action="confirm" type="submit" label="提交表单"/><Button type="reset">重置表单</Button></Inline></Stack></form>
  {external&&field}<output aria-label="受控值">{JSON.stringify(value)}</output><output aria-label="提交结果">{submitted}</output>
  {params.has('ignore')&&<Button onClick={()=>setLocked(true)}>锁定受控值</Button>}
  <Button onClick={()=>setOpen(true)}>打开初始聚焦弹窗</Button>
  <Dialog open={open} onOpenChange={setOpen} title="Select 初始聚焦"><Stack gap={4}><TextField label="弹窗首个文本框"/><SelectField label="初始选择" value={value} onValueChange={setValue} options={options} autoFocus/></Stack></Dialog>
 </Stack>;
}
function Lifecycle(){
 const [mounted,setMounted]=useState(true),[open,setOpen]=useState(false),[count,setCount]=useState(0),[choice,setChoice]=useState('alpha');
 const fields=(prefix:string)=><Inline wrap>{['A','B','C'].map(id=><SelectField key={id} label={`${prefix}${id}`} value={choice} onValueChange={setChoice} options={options}/>)}</Inline>;
 return <Stack gap={5}>
  {mounted&&fields('页面')}<Inline><Button onClick={()=>setMounted(!mounted)}>切换页面夹具</Button><Button onClick={()=>setOpen(true)}>打开生命周期弹窗</Button><Button onClick={()=>setCount(count+1)}>背景动作</Button></Inline>
  <output aria-label="背景次数">{count}</output><output aria-label="选择结果">{choice}</output>
  <Dialog open={open} onOpenChange={setOpen} title="生命周期弹窗" footer={<ActionButton action="cancel" onClick={()=>setOpen(false)}/>}><Stack gap={4}>{fields('弹窗')}<Button onClick={()=>setOpen(false)}>关闭父弹窗</Button></Stack></Dialog>
 </Stack>;
}
function ScrollContract(){
 const [open,setOpen]=useState(false);
 const paragraphs=(prefix:string)=>Array.from({length:60},(_,index)=><Text key={index}>{prefix} {index+1}：共享 Page 的长内容保留正常滚动。</Text>);
 const content=<Page><Panel title="长 Page 滚动夹具"><Stack gap={5}>
  <Button onClick={()=>setOpen(true)}>打开滚动弹窗</Button>{paragraphs('页面内容')}<Text>页面末尾</Text>
 </Stack></Panel><Dialog open={open} onOpenChange={setOpen} title="长内容滚动弹窗" description="只有内容区滚动，标题和操作区保留。" footer={<ActionButton action="cancel" onClick={()=>setOpen(false)}/>}>
  <Stack gap={5}><TextField label="弹窗初始字段" autoFocus/>{paragraphs('弹窗内容')}<Text>弹窗末尾</Text></Stack>
 </Dialog></Page>;
 if(params.has('shell')){
  return <AppShell items={[{id:'scroll',label:'滚动页面',icon:'layout'}]} activeId="scroll" onNavigate={()=>{}}>{content}</AppShell>;
 }
 return content;
}
const content=params.get('case')==='scroll'?<ScrollContract/>:<Page narrow><Panel title="共享组件行为夹具（非完整应用）">{params.get('case')==='form'?<FormContract/>:params.get('case')==='lifecycle'?<Lifecycle/>:<Fields/>}</Panel></Page>;
createRoot(document.getElementById('root')!).render(<StrictMode><ThemeProvider>{content}</ThemeProvider></StrictMode>);
