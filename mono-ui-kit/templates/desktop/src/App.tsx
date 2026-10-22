import React,{useState} from 'react';
import {ActionButton,AppShell,Dialog,EmptyState,Notice,Page,PageHeader,Stack,TextField,ThemeProvider,uiVersion} from '@mono-ui/core';
import {appName} from './app-config';
export function App(){return <ThemeProvider><Home/></ThemeProvider>;}
function Home(){
 const [open,setOpen]=useState(false),[name,setName]=useState(''),[message,setMessage]=useState('');
 return <AppShell brand={appName} workspace="本地工作区" items={[{id:'home',label:'工作台',icon:'grid'}]} activeId="home" onNavigate={()=>{}}>
  <Page><PageHeader title="工作台" description={`开始接入你的业务 · UI ${uiVersion}`} actions={<ActionButton action="create" label="新建内容" onClick={()=>setOpen(true)}/>}/>
  <Stack>{message&&<Notice>{message}</Notice>}<EmptyState title="从这里开始" description="页面负责业务内容，共享组件负责一致的显示与交互。" action={<ActionButton action="create" label="新建内容" onClick={()=>setOpen(true)}/>}/></Stack></Page>
  <Dialog open={open} onOpenChange={setOpen} title="新建内容" description="这是一个受控组件调用示例，尚未接入业务存储。" footer={<><ActionButton action="cancel" onClick={()=>setOpen(false)}/><ActionButton action="create" label="新建内容" disabled={!name.trim()} onClick={()=>{setMessage(`示例回调：${name.trim()}。请在业务层接入真实数据。`);setName('');setOpen(false);}}/></>}><TextField label="名称" value={name} onChange={event=>setName(event.target.value)}/></Dialog>
 </AppShell>;
}
