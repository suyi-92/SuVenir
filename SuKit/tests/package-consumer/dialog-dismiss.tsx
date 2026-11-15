import React,{useEffect,useState} from 'react';
import {Button,Dialog,DropdownMenu,Stack,TextField,type DialogProps} from '@mono-ui/core';

export function DialogDismissSample(){
 const [kind,setKind]=useState<'closed'|'default'|'protected'|'modeless'>('closed'),[generation,setGeneration]=useState(1),[draft,setDraft]=useState('');
 const [requests,setRequests]=useState(0),[actions,setActions]=useState(0);
 const protectedPolicy:DialogProps['dismissOnOutsidePointer']=false;
 useEffect(()=>{
  (window as any).__packageReplaceDismissPrompt=()=>setGeneration(value=>value+1);
  return()=>{delete (window as any).__packageReplaceDismissPrompt;};
 },[]);
 const start=(value:typeof kind)=>{setGeneration(1);setDraft('');setKind(value);};
 return <section data-testid="package-dialog-dismiss"><Stack>
  <Button onClick={()=>start('default')}>包内默认提示</Button><Button onClick={()=>start('protected')}>包内保护提示</Button><Button onClick={()=>start('modeless')}>包内保护工具</Button><Button onClick={()=>setActions(value=>value+1)}>包内保护背景动作</Button>
  <output aria-label="包内保护关闭请求">{requests}</output><output aria-label="包内保护背景次数">{actions}</output>
  <Dialog open={kind!=='closed'} onOpenChange={value=>{if(!value){setRequests(count=>count+1);setKind('closed');}}} title={`包内凭据 ${generation}`} description="必须显式结束的凭据输入" modal={kind!=='modeless'} dismissOnOutsidePointer={kind==='default'?undefined:protectedPolicy}
   footer={<Button onClick={()=>setKind('closed')}>包内保护取消</Button>}>
   <TextField label="包内保护草稿" value={draft} onChange={event=>setDraft(event.target.value)} autoFocus/>
   <DropdownMenu trigger={<Button>包内保护菜单</Button>} items={[{id:'keep',label:'包内保留凭据',onSelect:()=>{}}]}/>
  </Dialog>
 </Stack></section>;
}
