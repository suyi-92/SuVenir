import React,{StrictMode,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Button,Dialog,DropdownMenu,IconButton,Inline,Page,Panel,SelectField,Stack,TextField,ThemeProvider,TooltipProvider} from '@mono-ui/core';
import '@mono-ui/core/styles.css';
function Contract(){
 const [open,setOpen]=useState(false),[parent,setParent]=useState(false),[nested,setNested]=useState(false),[confirm,setConfirm]=useState(false);
 const [threads,setThreads]=useState('24'),[mode,setMode]=useState('direct'),[runs,setRuns]=useState(0),[applied,setApplied]=useState(0);
 const fields=<Stack gap={4}><TextField label="线程数" value={threads} onChange={event=>setThreads(event.target.value)}/><SelectField label="输入方式" value={mode} onValueChange={setMode} options={[{value:'direct',label:'Direct'},{value:'bah',label:'BAH'}]}/><DropdownMenu trigger={<IconButton label="参数操作" icon="more"/>} items={[{id:'preview',label:'参数检查',onSelect:()=>setConfirm(true)}]}/><Button onClick={()=>setConfirm(true)}>打开参数确认</Button></Stack>;
 return <Page><Panel title="仿真工作区"><Stack gap={4}>
  <Inline><Button onClick={()=>setOpen(true)}>打开参数工具</Button><Button onClick={()=>setRuns(n=>n+1)}>开始求解</Button><Button onClick={()=>setOpen(false)}>主区关闭工具</Button><Button onClick={()=>setParent(true)}>打开模态父层</Button></Inline>
  <TextField label="主区字段"/><output aria-label="求解次数">{runs}</output><output aria-label="应用次数">{applied}</output>
 </Stack></Panel>
 <Dialog modal={false} draggable size="wide" open={open} onOpenChange={setOpen} title="参数工具" description="工具保持打开时，主区仍可操作。" footer={<Inline><Button onClick={()=>setApplied(n=>n+1)}>应用</Button><Button onClick={()=>{setApplied(n=>n+1);setOpen(false);}}>确定</Button></Inline>}>{fields}</Dialog>
 <Dialog open={confirm} onOpenChange={setConfirm} title="参数确认"><TextField label="确认字段" autoFocus/></Dialog>
 <Dialog open={parent} onOpenChange={setParent} title="模态父层"><Button onClick={()=>setNested(true)}>打开嵌套工具</Button><Dialog modal={false} open={nested} onOpenChange={setNested} title="父层内工具"><TextField label="嵌套字段" autoFocus/></Dialog></Dialog>
 </Page>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><ThemeProvider><TooltipProvider><Contract/></TooltipProvider></ThemeProvider></StrictMode>);
