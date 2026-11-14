import React,{StrictMode,useEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Button,ConfirmDialog,ContextMenu,Dialog,DropdownMenu,IconButton,Inline,Page,Panel,Popover,SelectField,Stack,TextField,ThemeProvider,Tooltip,TooltipProvider} from '@mono-ui/core';
import '@mono-ui/core/styles.css';
import type {DialogHandle} from '@mono-ui/core';
function ActivationContract(){
 const [a,setA]=useState(false),[b,setB]=useState(false),[modal,setModal]=useState(false),[result,setResult]=useState('');
 const first=useRef<DialogHandle>(null),second=useRef<DialogHandle>(null),entry=useRef<HTMLButtonElement>(null);
 const [popover,setPopover]=useState(false),[mode,setMode]=useState('one'),[escapes,setEscapes]=useState(0),[popupModal,setPopupModal]=useState(false);
 useEffect(()=>{(window as any).__openActivationModal=()=>setModal(true);return()=>{delete (window as any).__openActivationModal;};},[]);
 const activate=()=>setResult(String(first.current?.activate({returnFocus:entry.current,fallbackFocus:entry.current})??false));
 const modalChoice=<SelectField label="所属确认选择" value={mode} onValueChange={setMode} options={[{value:"one",label:"One"},{value:"two",label:"Two"}]}/>;
 return <Page><Panel title="工具窗口激活"><Stack><Inline><Button ref={entry} onClick={()=>a?activate():setA(true)}>打开或激活 A</Button><Button onClick={()=>setB(true)}>打开 B</Button><Button onClick={()=>setA(false)}>主区关闭 A</Button></Inline><TextField label="主区输入" onKeyDown={event=>{if(event.key==='Escape')setEscapes(value=>value+1);}}/><output aria-label="主区取消次数">{escapes}</output><output aria-label="激活结果">{result}</output></Stack></Panel>
  <Dialog ref={first} open={a} onOpenChange={setA} title="工具 A" modal={false}><TextField label="A 草稿"/><SelectField label="A 选择" value={mode} onValueChange={setMode} options={[{value:'one',label:'One'},{value:'two',label:'Two'}]}/><DropdownMenu trigger={<Button>A 菜单</Button>} items={[{id:'keep',label:'保留 A',onSelect:()=>{}}]}/><Popover open={popover} onOpenChange={value=>{if(!value&&new URLSearchParams(location.search).has('refuse'))return;setPopover(value);}} title="A 浮层" trigger={<Button>A 浮层入口</Button>}><TextField label="浮层输入"/><Button onClick={()=>setPopupModal(true)}>浮层内打开确认</Button>{new URLSearchParams(location.search).has('nestedConfirm')?<ConfirmDialog open={popupModal} onOpenChange={setPopupModal} title="浮层所属确认" description="保留父浮层" onConfirm={()=>setPopupModal(false)}>{modalChoice}</ConfirmDialog>:<Dialog open={popupModal} onOpenChange={setPopupModal} title="浮层所属确认"><TextField label="所属确认字段" autoFocus/>{modalChoice}</Dialog>}</Popover></Dialog>
  <Dialog ref={second} open={b} onOpenChange={setB} title="工具 B" modal={false}><TextField label="B 草稿"/><Button onClick={()=>setModal(true)}>打开认证模态</Button><Tooltip content="B 工具补充说明"><Button>B 提示按钮</Button></Tooltip></Dialog>
  <Dialog open={modal} onOpenChange={setModal} title="认证模态"><TextField label="认证值" autoFocus/><Button onClick={activate}>请求激活 A</Button><SelectField label="认证选择" value={mode} onValueChange={setMode} options={[{value:'one',label:'One'},{value:'two',label:'Two'}]}/></Dialog>
 </Page>;
}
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
function MenuDialogContract(){
 const params=new URLSearchParams(location.search);
 const [open,setOpen]=useState(false),[mounted,setMounted]=useState(true);
 const items=[{id:'tool',label:'打开菜单工具',onSelect:()=>{setOpen(true);if(params.has('unmount'))setMounted(false);}}];
 return <Page><Panel title="菜单与非模态工具焦点"><Stack gap={4}>
  <Button>背景操作</Button>
  {mounted&&(params.get('menu')==='context'
   ?<ContextMenu label="工具右键菜单" trigger={<Button>工具菜单入口</Button>} items={items}/>
   :<DropdownMenu trigger={<Button>工具菜单入口</Button>} items={items}/>)}
 </Stack></Panel>
 <Dialog modal={false} open={open} onOpenChange={setOpen} title="菜单工具"><Stack gap={4}>
  <TextField label="工具输入" autoFocus/>
  <DropdownMenu trigger={<Button>工具内操作</Button>} items={[{id:'noop',label:'保留工具',onSelect:()=>{}}]}/>
 </Stack></Dialog>
 </Page>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><ThemeProvider><TooltipProvider>{new URLSearchParams(location.search).has('activation')?<ActivationContract/>:new URLSearchParams(location.search).has('menu')?<MenuDialogContract/>:<Contract/>}</TooltipProvider></ThemeProvider></StrictMode>);
