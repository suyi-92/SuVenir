import React,{StrictMode,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Button,Checkbox,Combobox,DropdownMenu,IconButton,Inline,Page,Panel,Popover,SelectField,Stack,Text,ThemeProvider,TooltipProvider} from '@mono-ui/core';
import '@mono-ui/core/styles.css';

const params=new URLSearchParams(location.search);
const options=[{value:'one',label:'第一项'},{value:'two',label:'第二项'}];
function Contract(){
 const [popover,setPopover]=useState(false),[reject,setReject]=useState(params.has('reject'));
 const [selected,setSelected]=useState('one'),[project,setProject]=useState<string|null>('one'),[actions,setActions]=useState(0);
 const disabled=params.has('disabled');
 if(params.has('checkbox'))return <Page><Panel title="说明布局"><Stack gap={4}>
  <div style={{width:params.has('narrow')?240:800,maxWidth:'100%'}}><Checkbox label="暂停修改求解设置" description="准备完成后等待确认，再继续执行。" descriptionLayout="inline" checked={reject} onCheckedChange={next=>{setReject(next===true);setActions(n=>n+1);}} error={params.has('error')?'请选择后重试':undefined} disabled={disabled}/></div>
  <Checkbox label="默认说明布局" description="默认仍显示在下一行。" checked={false} onCheckedChange={()=>{}}/>
  <output aria-label="操作次数">{actions}</output>
 </Stack></Panel></Page>;
 return <Page><Panel title="浮层入口状态"><Stack gap={5}>
  <Inline gap={4}>
   <DropdownMenu trigger={<IconButton label="参数操作" icon="more" disabled={disabled}/>} items={[{id:'action',label:'执行参数操作',onSelect:()=>setActions(n=>n+1)}]}/>
   <DropdownMenu trigger={<Button variant="primary" disabled={disabled}>主要操作</Button>} items={[{id:'action',label:'执行主要操作',onSelect:()=>setActions(n=>n+1)}]}/>
   <Popover title="显示设置" open={popover} onOpenChange={next=>{if(next||!reject)setPopover(next);}} trigger={<Button variant="ghost" disabled={disabled}>筛选日志</Button>}>
    <Stack gap={3}><Checkbox label="拒绝关闭" checked={reject} onCheckedChange={next=>setReject(next===true)}/><Button onClick={()=>setActions(n=>n+1)}>浮层内操作</Button></Stack>
   </Popover>
  </Inline>
  <SelectField label="求解方式" value={selected} options={options} onValueChange={setSelected} disabled={disabled} error={params.has('error')?'请检查求解方式':undefined}/>
  <Combobox label="工程" value={project} options={options} onValueChange={setProject} disabled={disabled} error={params.has('error')?'请检查工程':undefined}/>
  <Button onClick={()=>setActions(n=>n+1)}>工作区操作</Button><Text>浮层展开时入口保留选中；关闭后恢复原有外观。</Text><output aria-label="操作次数">{actions}</output>
 </Stack></Panel></Page>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><ThemeProvider><TooltipProvider><Contract/></TooltipProvider></ThemeProvider></StrictMode>);
