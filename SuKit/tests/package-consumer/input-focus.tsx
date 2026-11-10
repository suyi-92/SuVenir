import React,{useRef,useState} from 'react';
import {Button,Dialog,DropdownMenu,SelectField,Stack,Text,TextField,Tooltip} from '@mono-ui/core';

/** Real installed package contracts, gated by the exact release capabilities. */
export function InputFocusSample({formFocus}:{formFocus:boolean}){
 const tip=useRef<HTMLButtonElement>(null),[open,setOpen]=useState(false),[staticOpen,setStaticOpen]=useState(false),[choice,setChoice]=useState('');
 const [cancelReset,setCancelReset]=useState(true),[requests,setRequests]=useState<string[]>([]),[menu,setMenu]=useState(true);
 return <section data-testid="package-input-focus"><Stack gap={4}>
  <Tooltip content="包内输入方式说明"><Button ref={tip} onClick={()=>setStaticOpen(true)}>包内焦点提示入口</Button></Tooltip>
  <Button onClick={()=>tip.current?.focus()}>包内指针程序聚焦</Button>
  <Dialog open={staticOpen} onOpenChange={setStaticOpen} title="包内静态正文"><Text>仅静态说明内容。</Text></Dialog>
  {formFocus&&<>
   <form data-testid="package-select-focus-form" onReset={event=>{if(cancelReset)event.preventDefault();}} onSubmit={event=>event.preventDefault()}>
    <SelectField label="包内必填可见选择" name="choice" value={choice} onValueChange={value=>{setRequests(previous=>[...previous,value]);setChoice(value);}} options={[{value:'alpha',label:'包内 Alpha'},{value:'beta',label:'包内 Beta'}]} required/>
    <Button type="submit">提交包内必填选择</Button><Button type="reset">重置包内必填选择</Button>
   </form>
   <output aria-label="包内选择请求">{JSON.stringify(requests)}</output>
   <Button onClick={()=>setCancelReset(false)}>允许包内重置</Button>
   <Button onClick={()=>{setCancelReset(true);setMenu(true);setRequests([]);}}>恢复包内焦点样例</Button>
   <Button onClick={()=>setOpen(true)}>打开包内移除菜单弹窗</Button>
   <Dialog open={open} onOpenChange={setOpen} title="包内菜单焦点回退">
    <TextField label="包内菜单后续字段" autoFocus/>
    {menu&&<DropdownMenu trigger={<Button>包内待移除菜单</Button>} items={[{id:'remove',label:'卸载包内菜单',onSelect:()=>setMenu(false)}]}/>}
   </Dialog>
  </>}
 </Stack></section>;
}
