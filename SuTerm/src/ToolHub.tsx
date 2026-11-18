import { NativeDialog as Dialog } from "./native-windows";
import {useState,type Ref} from 'react';
import {Badge,Button,Notice,type DialogHandle} from '@mono-ui/core';
import {toolNames,type ToolKind,type ToolRecord} from './tool-workflow';
import './tool-hub.css';

export function ToolHub({open,onOpenChange,dialogRef,records,error,onOpen,onSftpHistory}:{open:boolean;onOpenChange:(open:boolean)=>void;dialogRef:Ref<DialogHandle>;records:readonly ToolRecord[];error:string;onOpen:(kind:ToolKind,record?:ToolRecord)=>void;onSftpHistory:()=>void}){
 const [history,setHistory]=useState(false);
 const active=records.filter(record=>record.active).length,attention=records.filter(record=>record.attention).length;
 const visible=records.filter(record=>history||record.active||record.attention);
 return <Dialog nativeKind="hub" ref={dialogRef} open={open} onOpenChange={onOpenChange} title="工具与后台" modal={false} size="wide" description="同一主机的终端与工具共享 SSH 连接，各工具独立持有通道。打开工具后手动连接。关闭此总览不停止作业。">
  <div className="tool-hub">
   <div className="tool-hub-shortcuts" role="group" aria-label="打开工具">{(Object.keys(toolNames) as ToolKind[]).map(kind=><Button key={kind} onClick={()=>onOpen(kind)}>{toolNames[kind]}</Button>)}</div>
   <p role="status">{active} 项活动工具 · {attention} 项需关注工具</p>
   <p className="ssh-hint">每个工具连接或作业计一次，两项计数可重叠。文件排队和目录批次另列；此处数量不代表后台配额占用。</p>
   <div className="tool-hub-shortcuts"><Button size="sm" variant="secondary" onClick={onSftpHistory}>查看 SFTP 持久历史</Button></div>
   {error&&<Notice tone="warning">{error}</Notice>}
   <Button size="sm" variant="ghost" aria-expanded={history} onClick={()=>setHistory(value=>!value)}>{history?'收起已保留的结束记录':'查看已保留的结束记录'}</Button>
   <div className="tool-hub-records ui-scroll-area" role="region" aria-label="后台工具记录" tabIndex={0}>
    {!visible.length&&<p className="ssh-hint">{records.length?'没有活动或需关注的工具，可展开查看已保留记录。':'暂无工具记录，请从上方打开工具。'}</p>}
    <ul>{visible.map(record=><li key={record.id} className="tool-hub-record" aria-label={record.title}>
     <div className="tool-hub-heading"><strong>{record.title}</strong><Badge tone={record.attention?'danger':record.active?'positive':'neutral'}>{record.status}</Badge></div>
     <p className="tool-hub-target">{record.target}</p><p>{record.summary}</p>
     <Button size="sm" variant="secondary" onClick={()=>onOpen(record.kind,record)} aria-label={`打开并管理 ${record.title}`}>打开并管理</Button>
    </li>)}</ul>
   </div>
  </div>
 </Dialog>;
}
