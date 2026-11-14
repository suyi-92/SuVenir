import React,{useRef,useState} from 'react';
import {Button,Dialog,Stack,TextField,type DialogHandle} from '@mono-ui/core';
export function DialogActivationSample(){
 const [a,setA]=useState(false),[b,setB]=useState(false),first=useRef<DialogHandle>(null),entry=useRef<HTMLButtonElement>(null);
 return <section data-testid="package-dialog-activation"><Stack>
  <Button ref={entry} onClick={()=>a?first.current?.activate({returnFocus:entry.current,fallbackFocus:entry.current}):setA(true)}>包内激活 A</Button>
  <Button onClick={()=>setB(true)}>包内打开 B</Button>
  <Dialog ref={first} open={a} onOpenChange={setA} title="包内工具 A" modal={false}><TextField label="包内 A 草稿"/></Dialog>
  <Dialog open={b} onOpenChange={setB} title="包内工具 B" modal={false}><TextField label="包内 B 草稿"/></Dialog>
 </Stack></section>;
}
