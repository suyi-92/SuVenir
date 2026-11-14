import {useRef} from 'react';
import {DropdownMenu,IconButton} from '@mono-ui/core';
import {toolNames,type ToolKind} from './tool-workflow';
export type OpenHostTool=(kind:ToolKind,hostId:string,entry:HTMLElement|null)=>void;
export function HostToolMenu({hostId,hostName,onOpenTool}:{hostId:string;hostName:string;onOpenTool:OpenHostTool}){
 const trigger=useRef<HTMLButtonElement>(null);
 return <DropdownMenu trigger={<IconButton ref={trigger} icon="more" label={`${hostName} 工具`} size="sm"/>} items={(Object.keys(toolNames) as ToolKind[]).map(kind=>({id:kind,label:toolNames[kind],onSelect:()=>onOpenTool(kind,hostId,trigger.current)}))}/>;
}
