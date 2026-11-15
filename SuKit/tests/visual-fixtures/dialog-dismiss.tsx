import React,{StrictMode,useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Button,Dialog,DropdownMenu,Inline,Page,Panel,Popover,SelectField,Stack,TextField,ThemeProvider} from '@mono-ui/core';
import '@mono-ui/core/styles.css';
import {DialogDismissSample} from '../package-consumer/dialog-dismiss';

function Contract(){
 const params=new URLSearchParams(location.search),protectedDialog=params.has('protected'),modeless=params.has('modeless');
 const [open,setOpen]=useState(false),[generation,setGeneration]=useState(1),[changes,setChanges]=useState(0),[background,setBackground]=useState(0);
 const [popover,setPopover]=useState(false),[choice,setChoice]=useState('one'),[credential,setCredential]=useState('');
 useEffect(()=>{
  (window as any).__replaceDismissDialog=()=>{setGeneration(value=>value+1);setOpen(true);};
  (window as any).__setDismissDialog=(value:boolean)=>setOpen(value);
  return()=>{delete (window as any).__replaceDismissDialog;delete (window as any).__setDismissDialog;};
 },[]);
 return <Page><Panel title="弹窗关闭合同"><Stack>
  <Inline><Button onClick={()=>setOpen(true)}>打开弹窗</Button><Button onClick={()=>setBackground(value=>value+1)}>背景操作</Button></Inline>
  <TextField label="背景输入"/><output aria-label="关闭请求">{changes}</output><output aria-label="背景次数">{background}</output>
 </Stack></Panel>
 <Dialog open={open} onOpenChange={value=>{if(!value)setChanges(count=>count+1);setOpen(value);}} title={`认证提示 ${generation}`} description="输入凭据或显式取消。" modal={!modeless} dismissOnOutsidePointer={protectedDialog?false:params.has('explicit')?true:undefined}
  footer={<Button onClick={()=>setOpen(false)}>取消</Button>}>
  <Stack><TextField label="凭据" value={credential} onChange={event=>setCredential(event.target.value)} autoFocus/><SelectField label="认证方式" value={choice} onValueChange={setChoice} options={[{value:'one',label:'密码'},{value:'two',label:'私钥'}]}/>
   <DropdownMenu trigger={<Button>提示菜单</Button>} items={[{id:'keep',label:'保留凭据',onSelect:()=>{}}]}/>
   <Popover open={popover} onOpenChange={setPopover} title="认证帮助" trigger={<Button>提示浮层</Button>}><TextField label="帮助草稿"/></Popover>
  </Stack>
 </Dialog></Page>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><ThemeProvider>{new URLSearchParams(location.search).has('consumer')?<DialogDismissSample/>:<Contract/>}</ThemeProvider></StrictMode>);
