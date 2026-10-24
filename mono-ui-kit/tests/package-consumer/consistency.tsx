import React,{useRef,useState} from 'react';
import {Button,Collapsible,Dialog,ItemIdentity,SelectField,SettingRow,Stack,TextArea,TextField,Toolbar,type CollapsibleProps} from '@mono-ui/core';

/** Compiles against the installed tgz declarations, with no development alias. */
export function ConsistencySample(){
 const [target,setTarget]=useState<string|null>(null),[choice,setChoice]=useState('1'),button=useRef<HTMLButtonElement>(null);
 const disclosure:CollapsibleProps={title:'包内保留折叠',defaultOpen:true,keepMounted:true,children:<TextField label="包内保留草稿" defaultValue="包内草稿"/>};
 return <section data-testid="package-consistency"><Stack gap={4}>
  <Toolbar spacing="compact" wrap><Button onClick={()=>setTarget('包内目标 A')}>包内打开目标</Button><Button onClick={()=>button.current?.focus()}>包内聚焦名称</Button></Toolbar>
  <ItemIdentity title="包内名称入口" description="正式 ref" buttonRef={button} onOpen={()=>setTarget('包内目标 A')}/>
  <SettingRow label="包内独立排列" appearance="standalone"><TextField label="包内独立字段"/></SettingRow>
  <Collapsible {...disclosure}/>
  <TextArea label="包内组合滚动字段" rows={2} defaultValue={'包内多行内容\n'.repeat(30)}/>
  <SelectField label="包内共享长列表" value={choice} onValueChange={setChoice} options={Array.from({length:50},(_,i)=>({value:String(i+1),label:`包内选项 ${i+1}`}))}/>
  <Dialog open={target!==null} onOpenChange={next=>{if(!next)setTarget(null);}} title={target??'已清空目标'} description={`包内说明 ${target??'已清空'}`} footer={<Button onClick={()=>setTarget(null)}>包内关闭目标</Button>}><TextField label="包内目标字段" value={target??''} readOnly/></Dialog>
 </Stack></section>;
}
