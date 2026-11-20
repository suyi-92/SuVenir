import React,{StrictMode,useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Button,ConfirmDialog,Dialog,DropdownMenu,IconButton,Inline,Notice,Page,SegmentedControl,Stack,Text,ThemeProvider,Tooltip,TooltipProvider} from '@mono-ui/core';
import type {DialogHandle} from '@mono-ui/core';
import '@mono-ui/core/styles.css';

function EagerField(){
 const input=useRef<HTMLInputElement>(null);
 useLayoutEffect(()=>{input.current?.focus();},[]);
 useEffect(()=>{input.current?.focus();},[]);
 return <input ref={input} autoFocus aria-label="嵌套字段"/>;
}
function Contract(){
 const [open,setOpen]=useState(false),[confirm,setConfirm]=useState(false),[visits,setVisits]=useState(0);
 const params=new URLSearchParams(location.search),eager=params.has('eager'),modeless=params.has('modeless');
 const activateOnMount=useCallback((handle:DialogHandle|null)=>{handle?.activate();},[]);
 return <Page><Stack gap={5}>
  <Inline>
   <Tooltip content="直接方式的补充说明"><Button onClick={()=>setOpen(true)}>直接方式</Button></Tooltip>
   <DropdownMenu tooltip="参数操作说明" trigger={<IconButton label="参数操作" icon="more"/>} items={[
    {id:'check',label:'检查准备参数',onSelect:()=>{void Promise.resolve().then(()=>setOpen(true));}},
   ]}/>
   <Tooltip content="原生工具入口说明"><Button onClick={()=>setVisits(value=>value+1)}>原生工具入口</Button></Tooltip>
   <Button onClick={()=>setConfirm(true)}>打开确认</Button>
  </Inline>
  <output aria-label="工具访问次数">{visits}</output>
  <Button treatment="text">文字动作</Button>
  <SegmentedControl label="显示范围" value="common" onValueChange={()=>{}} options={[{value:'common',label:'常用'},{value:'all',label:'全部'}]}/>
  <Notice tone="positive" onDismiss={()=>{}}>已完成操作。</Notice>
  <Dialog ref={modeless?activateOnMount:undefined} modal={!modeless} open={open} onOpenChange={setOpen} title="准备参数检查"><Text>请选择一个 .gpc 项目文件。</Text>{eager&&<EagerField/>}</Dialog>
  <ConfirmDialog open={confirm} onOpenChange={setConfirm} title="确认处理" description="确认后执行操作。" onConfirm={()=>setConfirm(false)}>{eager&&<EagerField/>}</ConfirmDialog>
 </Stack></Page>;
}
const content=<TooltipProvider><Contract/></TooltipProvider>;
createRoot(document.getElementById('root')!).render(<StrictMode>{new URLSearchParams(location.search).has('no-theme')?content:<ThemeProvider>{content}</ThemeProvider>}</StrictMode>);
