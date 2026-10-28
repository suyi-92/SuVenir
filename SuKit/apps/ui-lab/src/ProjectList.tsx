import React from 'react';
import {Badge,ContextMenu,DataTable,DropdownMenu,IconButton,ItemIdentity,Text,type Column,type DataTableSorting,type MenuItem} from '@mono-ui/core';
import type {ProjectRecord} from './model.mjs';
export type ProjectOptionalColumn='status'|'kind'|'updated';
export type ProjectColumnVisibility=Record<ProjectOptionalColumn,boolean>;
export const optionalProjectColumns=[{key:'status',label:'状态'},{key:'kind',label:'类型'},{key:'updated',label:'更新日期'}] as const;
export const statusLabel={active:'进行中',draft:'草稿',archived:'已归档'} as const;
export const statusTone={active:'positive',draft:'neutral',archived:'neutral'} as const;
/** Page-level column configuration, reused by the real workbench and visual fixtures. */
export function ProjectList({records,selectedKey,showVersion=true,columnVisibility,onOpen,onCopy,onDelete,empty,checkedKeys,onCheckedKeysChange,sort,onSortChange,selectedNameRef}:{records:ProjectRecord[];selectedKey?:string|null;showVersion?:boolean;columnVisibility?:Partial<ProjectColumnVisibility>;onOpen:(id:string)=>void;onCopy?:(record:ProjectRecord)=>void;onDelete?:(record:ProjectRecord)=>void;empty?:React.ReactNode;checkedKeys?:ReadonlyArray<string>;onCheckedKeysChange?:(keys:string[])=>void;selectedNameRef?:React.Ref<HTMLButtonElement>}&DataTableSorting) {
 const actions=new Map(records.map(row=>[row.id,[
  {id:'view',label:'查看详情',icon:'arrow',onSelect:()=>onOpen(row.id)},
  ...(onCopy?[{id:'copy',action:'copy' as const,label:'复制项目名称',onSelect:()=>onCopy(row)}]:[]),
  ...(onDelete?[{id:'divider',type:'separator' as const},{id:'delete',action:'delete' as const,label:'删除项目',onSelect:()=>onDelete(row)}]:[]),
 ] satisfies MenuItem[]]));
 const tableColumns:Column<ProjectRecord>[]=[
  {key:'name',heading:'项目名称',sortable:true,cell:row=><ItemIdentity title={row.name} description={row.description} icon={row.kind==='组件库'?'layers':'folder'} buttonRef={row.id===selectedKey?selectedNameRef:undefined} onOpen={()=>onOpen(row.id)}/>},
  {key:'status',heading:'状态',width:116,cell:row=><Badge tone={statusTone[row.status]}>{statusLabel[row.status]}</Badge>},
  {key:'kind',heading:'类型',width:144,hideBelow:'medium',cell:row=><Text size="small" tone="secondary">{row.kind}</Text>},
  ...(showVersion?[{key:'version',heading:'UI 版本',width:104,hideBelow:'small' as const,cell:(row:ProjectRecord)=><Text size="mono" tone="secondary">v{row.version}</Text>}]:[]),
  {key:'updated',heading:'更新日期',sortable:true,width:140,hideBelow:'medium',cell:row=><Text size="small" tone="muted">{row.updated.replaceAll('-','.')}</Text>},
  {key:'actions',heading:'',width:64,align:'right',cell:row=><DropdownMenu trigger={<IconButton label={`更多操作：${row.name}`} icon="more" size="sm"/>} tooltip="项目操作：查看、复制名称或删除" items={actions.get(row.id)!}/>},
 ];
 const visibleColumns=tableColumns.filter(column=>!optionalProjectColumns.some(option=>option.key===column.key)||columnVisibility?.[column.key as ProjectOptionalColumn]!==false);
 // Only project header state; the Workbench retains its real sorting and row order.
 const sorting:DataTableSorting=onSortChange&&sort!==undefined?{sort:sort&&visibleColumns.some(column=>column.key===sort.columnKey)?sort:null,onSortChange}:{};
 const base={...sorting,rows:records,columns:visibleColumns,getKey:(row:ProjectRecord)=>row.id,selectedKey,empty,
  renderRow:(row:ProjectRecord,element:React.ReactElement)=><ContextMenu trigger={element} label={`项目操作：${row.name}`} items={actions.get(row.id)!}/>,
 };
 return checkedKeys&&onCheckedKeysChange
  ?<DataTable {...base} checkedKeys={checkedKeys} onCheckedKeysChange={onCheckedKeysChange} getRowLabel={row=>`选择 ${row.name}`} isRowCheckable={row=>row.status!=='archived'}/>
  :<DataTable {...base}/>;
}
