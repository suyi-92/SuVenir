import React,{useRef,useState} from 'react';
import {Button,Collapsible,ConfirmDialog,Dialog,ItemIdentity,Popover,SelectField,SettingRow,Stack,Text,TextArea,TextField,Toolbar,type CollapsibleProps} from '@mono-ui/core';

declare global {interface Window {packageLifecycle:{fold:()=>void;close:()=>void;reopen:()=>void}}}
function TransientControls({choice,onChoice}:{choice:string;onChoice:(value:string)=>void}){
 const [popup,setPopup]=useState(false);
 return <><SelectField label="包内所属选择" value={choice} onValueChange={onChoice} options={Array.from({length:50},(_,i)=>({value:String(i+1),label:`包内选项 ${i+1}`}))}/><Popover title="包内所属浮层" open={popup} onOpenChange={setPopup} trigger={<Button>包内打开浮层</Button>}><TextField label="包内浮层草稿"/></Popover></>;
}
/** Compiles against the installed tgz declarations, with no development alias. */
export function ConsistencySample(){
 const [target,setTarget]=useState<string|null>(null),[choice,setChoice]=useState('1'),button=useRef<HTMLButtonElement>(null);
 const [expanded,setExpanded]=useState(true),[confirm,setConfirm]=useState(false),[modal,setModal]=useState(false);
 const options=Array.from({length:50},(_,i)=>({value:String(i+1),label:`包内选项 ${i+1}`}));
 const transient=<TransientControls choice={choice} onChoice={setChoice}/>;
 const disclosure:CollapsibleProps={title:'包内保留折叠',open:expanded,onOpenChange:setExpanded,keepMounted:true,children:<><TextField label="包内保留草稿" defaultValue="包内草稿"/>{transient}</>};
 // Public state updates reproduce a parent acceptance without first closing its child.
 const commands={fold:()=>setExpanded(false),close:()=>setModal(false),reopen:()=>setModal(true)};
 window.packageLifecycle=commands;
 return <section data-testid="package-consistency"><Stack gap={4}>
  <Toolbar spacing="compact" wrap><Button onClick={()=>setTarget('包内目标 A')}>包内打开目标</Button><Button onClick={()=>button.current?.focus()}>包内聚焦名称</Button></Toolbar>
  <ItemIdentity title="包内名称入口" description="正式 ref" buttonRef={button} onOpen={()=>setTarget('包内目标 A')}/>
  <SettingRow label="包内独立排列" appearance="standalone"><TextField label="包内独立字段"/></SettingRow>
  <Collapsible {...disclosure}/>
  <Text>包内已接受选择：{choice}</Text>
  <Button onClick={()=>{setConfirm(false);setModal(true);}}>包内生命周期 B</Button><Button onClick={()=>{setConfirm(true);setModal(true);}}>包内确认 B</Button>
  {confirm?<ConfirmDialog open={modal} onOpenChange={setModal} title="包内确认生命周期" description="真实包取消与回焦" onConfirm={()=>setModal(false)}>{transient}</ConfirmDialog>:<Dialog open={modal} onOpenChange={setModal} title="包内生命周期"><TextField label="包内生命周期字段"/>{transient}</Dialog>}
  <TextArea label="包内组合滚动字段" rows={2} defaultValue={'包内多行内容\n'.repeat(30)}/>
  <SelectField label="包内共享长列表" value={choice} onValueChange={setChoice} options={options}/>
  <Dialog open={target!==null} onOpenChange={next=>{if(!next)setTarget(null);}} title={target??'已清空目标'} description={`包内说明 ${target??'已清空'}`} footer={<Button onClick={()=>setTarget(null)}>包内关闭目标</Button>}><TextField label="包内目标字段" value={target??''} readOnly/></Dialog>
 </Stack></section>;
}
