import React,{useEffect,useRef,useState} from 'react';
import {Collapsible,ActionButton,Badge,Button,Checkbox,ConfirmDialog,DetailHeader,DetailList,Dialog,Divider,EmptyState,Inline,Notice,Pagination,Popover,SearchField,SelectField,SplitView,Stack,TabBar,Text,TextArea,TextField,Toolbar,uiVersion,useToast,type DataTableSort} from '@mono-ui/core';
import {filterRecords,paginateProjectRecords,sortProjectRecords,validateName,type ProjectRecord} from './model.mjs';
import {ProjectList,optionalProjectColumns,statusLabel,statusTone,type ProjectColumnVisibility} from './ProjectList.js';
import './showcase-projects.css';

const projectKinds=['桌面应用','效率工具','组件库','项目模板'];
const sampleNames=['设计资源工作台','文件整理助手','批量图片导出','SuKit组件样例','项目启动模板','包含多层资源与长中文说明的桌面项目工作空间','ContinuousEnglishProjectNameWithoutSpacesForOverflowReview','笔记与阅读','数据归档','本地素材库','任务监控','图标预览'];
export const showcaseProjectRecords:ProjectRecord[]=Array.from({length:28},(_,index)=>({
 id:`showcase-project-${String(index+1).padStart(2,'0')}`,
 name:`${sampleNames[index%sampleNames.length]}${index>=sampleNames.length?` ${index+1}`:''}`,
 description:['统一界面的组合演示','独立内存样例 · 可安全尝试','长中文与稳定身份的可交互项目记录'][index%3]!,
 kind:projectKinds[index%projectKinds.length]!,status:(['active','draft','archived','active'] as const)[index%4]!,updated:`2026-10-${String(24-index%20).padStart(2,'0')}`,version:uiVersion,
}));

/** A complete workbench made from the same list composition as the real projects page. */
export function ShowcaseProjects(){
 const {toast,dismiss}=useToast(),api=useRef({toast,dismiss});api.current={toast,dismiss};
 const container=useRef<HTMLElement>(null),selectedNameRef=useRef<HTMLButtonElement>(null);
 const [records,setRecords]=useState(()=>showcaseProjectRecords.map(record=>({...record})));
 const [query,setQuery]=useState(''),[status,setStatus]=useState('all'),[kind,setKind]=useState('all');
 const [sort,setSort]=useState<DataTableSort|null>(null),[page,setPage]=useState(1),[pageSize,setPageSize]=useState(5);
 const [checked,setChecked]=useState<string[]>([]),[selected,setSelected]=useState<string|null>(showcaseProjectRecords[0]!.id);
 const [columns,setColumns]=useState<ProjectColumnVisibility>({status:true,kind:false,updated:true}),[columnsOpen,setColumnsOpen]=useState(false);
 const [detailDialog,setDetailDialog]=useState<'center'|'side'|null>(null),[createOpen,setCreateOpen]=useState(false);
 const [name,setName]=useState(''),[description,setDescription]=useState(''),[newKind,setNewKind]=useState('桌面应用'),[createError,setCreateError]=useState('');
 const [createBusy,setCreateBusy]=useState(false),[deleteTarget,setDeleteTarget]=useState<ProjectRecord|null>(null),[deleteBusy,setDeleteBusy]=useState(false),[deleteError,setDeleteError]=useState('');
 const [failNext,setFailNext]=useState(false),[copyError,setCopyError]=useState<ProjectRecord|null>(null),[notice,setNotice]=useState('');
 const alive=useRef(true),generation=useRef(0),operation=useRef(false),copyRequest=useRef(0),sequence=useRef(0),timers=useRef(new Set<ReturnType<typeof setTimeout>>()),toastIds=useRef(new Set<string>());
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;generation.current++;copyRequest.current++;timers.current.forEach(clearTimeout);timers.current.clear();toastIds.current.forEach(id=>api.current.dismiss(id));};},[]);
 const announce=(message:string)=>{const id=api.current.toast(message,{tone:'positive'});toastIds.current.add(id);};
 const delay=(callback:()=>void)=>{const token=generation.current;const timer=setTimeout(()=>{timers.current.delete(timer);if(alive.current&&token===generation.current)callback();},700);timers.current.add(timer);};
 const resetPosition=()=>{setPage(1);setChecked([]);};
 const clearFilters=()=>{setQuery('');setStatus('all');setKind('all');resetPosition();};
 const filtered=sortProjectRecords(filterRecords(records,query,status,kind),sort),current=paginateProjectRecords(filtered,page,pageSize),record=records.find(item=>item.id===selected);
 const updateRecords=(next:ProjectRecord[])=>{
  setRecords(next);const nextPage=paginateProjectRecords(sortProjectRecords(filterRecords(next,query,status,kind),sort),page,pageSize);setPage(nextPage.page);
  setChecked(keys=>nextPage.page===page?keys.filter(key=>nextPage.rows.some(item=>item.id===key&&item.status!=='archived')):[]);
 };
 const copyName=async(target:ProjectRecord)=>{
  const request=++copyRequest.current,token=generation.current,text=target.name;setCopyError(null);
  try{await navigator.clipboard.writeText(text);if(alive.current&&token===generation.current&&request===copyRequest.current)announce(`已复制演示项目名称：${text}`);}
  catch{if(alive.current&&token===generation.current&&request===copyRequest.current)setCopyError(target);}
 };
 const openCreate=()=>{setName('');setDescription('');setNewKind('桌面应用');setCreateError('');setCreateOpen(true);};
 const submitCreate=(event:React.FormEvent)=>{
  event.preventDefault();if(operation.current)return;
  const problem=validateName(name,records);if(problem){setCreateError(problem);document.getElementById('showcase-project-name')?.focus();return;}
  operation.current=true;setCreateBusy(true);setCreateError('');const shouldFail=failNext;setFailNext(false);
  const created:ProjectRecord={id:`showcase-created-${++sequence.current}`,name:name.trim(),description:description.trim(),kind:newKind,status:'draft',updated:'2026-10-24',version:uiVersion};
  delay(()=>{operation.current=false;setCreateBusy(false);if(shouldFail){setCreateError('演示创建失败。字段已保留，请修改当前值后重试。');return;}setRecords(previous=>[created,...previous]);clearFilters();setSort(null);setSelected(created.id);setCreateOpen(false);setNotice('新建项目已保存在本次演示的内存中。离开展厅或重置后恢复初始样例。');announce('演示项目已新建。');});
 };
 const requestDelete=(target:ProjectRecord)=>{if(operation.current)return;setDeleteTarget(target);setDeleteError('');};
 const remove=()=>{
  if(!deleteTarget||operation.current)return;operation.current=true;setDeleteBusy(true);const target=deleteTarget,shouldFail=failNext;setFailNext(false);setDeleteError('');
  delay(()=>{operation.current=false;setDeleteBusy(false);if(shouldFail){setDeleteError('演示删除失败。记录仍保留，请再次确认重试。');return;}updateRecords(records.filter(item=>item.id!==target.id));if(selected===target.id){setSelected(null);setDetailDialog(null);}setDeleteTarget(null);setNotice(`已从本次演示内存删除“${target.name}”。电脑文件与原项目存档不受影响。`);announce('演示项目已删除。');});
 };
 const closeDetail=()=>{
  const target=selectedNameRef.current??container.current?.querySelector<HTMLInputElement>('input[type="search"]');
  target?.focus();setSelected(null);setDetailDialog(null);
 };
 const details=record?<Stack gap={4}><DetailHeader title={record.name} subtitle={record.description||'暂无描述'} onClose={closeDetail}/><Badge tone={statusTone[record.status]}>{statusLabel[record.status]}</Badge><DetailList items={[{label:'项目类型',value:record.kind},{label:'更新日期',value:record.updated},{label:'UI 版本',value:`v${record.version}`}]}/><Divider/><Text size="small" tone="secondary">当前记录来自演示内存，查看与勾选分别控制。</Text><Inline wrap><Button size="sm" onClick={()=>setDetailDialog('center')}>居中查看</Button><Button size="sm" onClick={()=>setDetailDialog('side')}>侧层查看</Button><ActionButton size="sm" action="delete" label="删除此演示项目" onClick={()=>requestDelete(record)}/></Inline></Stack>:<EmptyState icon="folder" title="未选择演示项目" description="点击左侧项目名称查看详情，勾选状态保持独立。"/>;
 const table=<Stack gap={4}><ProjectList selectedNameRef={selectedNameRef} records={current.rows} selectedKey={selected} showVersion={false} columnVisibility={columns} onOpen={setSelected} onCopy={copyName} onDelete={requestDelete} checkedKeys={checked} onCheckedKeysChange={setChecked} sort={sort} onSortChange={next=>{setSort(next);resetPosition();}} empty={<EmptyState icon="search" title="没有匹配的演示项目" description="清空搜索与筛选，恢复完整项目列表。" action={<Button onClick={clearFilters}>清空筛选</Button>}/>}/><Pagination label="演示项目分页" page={current.page} pageSize={pageSize} totalItems={filtered.length} onPageChange={next=>{setPage(next);setChecked([]);}} pageSizeOptions={[5,10,20]} onPageSizeChange={next=>{setPageSize(next);resetPosition();}}/></Stack>;
 return <section ref={container} aria-label="项目工作台场景" className="showcase-projects"><Stack gap={4}>
  <Toolbar spacing="compact" wrap trailing={<ActionButton action="create" label="新建演示项目" onClick={openCreate}/>}><Text size="small" tone="secondary">项目列表</Text><Badge>{records.length} 个内存样例</Badge></Toolbar>
  <TabBar label="演示项目状态" value={status} onValueChange={next=>{setStatus(next);resetPosition();}} items={[{value:'all',label:'全部',count:records.length},{value:'active',label:'进行中'},{value:'draft',label:'草稿'},{value:'archived',label:'已归档'}]}/>
  <Toolbar spacing="compact" wrap trailing={<Popover open={columnsOpen} onOpenChange={setColumnsOpen} title="演示显示列" description="连续勾选调整表格列，必要列始终保留。" trigger={<Button icon="sliders">显示列</Button>}><Stack gap={4}>{optionalProjectColumns.map(column=><Checkbox key={column.key} label={column.label} checked={columns[column.key]} onCheckedChange={next=>setColumns(previous=>({...previous,[column.key]:next===true}))}/>)}<Divider/><Text size="small" tone="secondary">名称、勾选和操作始终保留。窄窗按原有规则隐藏类型与日期；列选择不会重置排序、页码或勾选。</Text></Stack></Popover>}><div className="showcase-project-search"><SearchField label="搜索演示项目" value={query} onValueChange={next=>{setQuery(next);resetPosition();}} placeholder="搜索项目名称、说明或类型…"/></div><SelectField label="演示项目类型" hideLabel value={kind} onValueChange={next=>{setKind(next);resetPosition();}} options={[{value:'all',label:'所有类型'},...projectKinds.map(value=>({value,label:value}))]}/></Toolbar>
  {notice&&<Notice tone="info" title="仅本次演示内存状态">{notice}</Notice>}
  {copyError&&<Notice tone="danger" title="复制演示项目名称失败"><Stack gap={3}><Text size="small">剪贴板未接受文本，请检查权限后重试。此错误不会因筛选或翻页消失。</Text><Inline><ActionButton action="copy" label="重试复制演示名称" onClick={()=>void copyName(copyError)}/></Inline></Stack></Notice>}
  <Inline justify="between" wrap><Inline gap={3}><Text size="small">已选 {checked.length} 项</Text><Button size="sm" variant="ghost" disabled={!checked.length} onClick={()=>setChecked([])}>清除勾选</Button></Inline>{sort?<Inline gap={3}><Text size="small">排序：{sort.columnKey==='name'?'名称':'更新日期'} · {sort.direction==='asc'?'升序':'降序'}</Text><Button size="sm" variant="ghost" onClick={()=>{setSort(null);resetPosition();}}>清除排序</Button></Inline>:<Text size="small" tone="muted">点击名称查看 · 已归档行不可勾选</Text>}</Inline>
  <SplitView detail={details}>{table}</SplitView>
  <div className="showcase-project-options"><Collapsible keepMounted title={"演示设置"}><Stack gap={3}><Checkbox label="下一次创建或删除模拟失败" checked={failNext} onCheckedChange={value=>setFailNext(value===true)}/><Text size="small" tone="muted">操作等待约 0.7 秒。失败后保留表单或确认框，再次提交当前值即可重试；取消不修改记录。</Text></Stack></Collapsible></div>
 </Stack>
 <Dialog open={!!detailDialog&&!!record} onOpenChange={open=>{if(!open)setDetailDialog(null);}} placement={detailDialog??'center'} title={record?.name??'演示项目详情'} description="同一条内存记录的 Dialog 展示。" footer={<Button onClick={()=>setDetailDialog(null)}>关闭</Button>}>{record&&<Stack gap={4}><Badge tone={statusTone[record.status]}>{statusLabel[record.status]}</Badge><DetailList items={[{label:'描述',value:record.description||'暂无描述'},{label:'项目类型',value:record.kind},{label:'更新日期',value:record.updated},{label:'组件版本',value:`v${record.version}`}]}/><ActionButton action="delete" label="删除此演示项目" onClick={()=>requestDelete(record)}/></Stack>}</Dialog>
 <Dialog open={createOpen} onOpenChange={open=>{if(!createBusy)setCreateOpen(open);}} title="新建演示项目" description="仅保存到本次展厅内存，不写入原项目存档。" footer={<><ActionButton action="cancel" disabled={createBusy} onClick={()=>setCreateOpen(false)}/><ActionButton action="create" label="创建演示项目" loading={createBusy} type="submit" form="showcase-create-project"/></>}><form id="showcase-create-project" onSubmit={submitCreate} noValidate><Stack gap={4}><TextField id="showcase-project-name" label="演示项目名称" value={name} maxLength={40} required autoFocus readOnly={createBusy} error={createError} onChange={event=>setName(event.target.value)}/><SelectField label="新项目类型" value={newKind} onValueChange={setNewKind} disabled={createBusy} options={projectKinds.map(value=>({value,label:value}))}/><TextArea label="演示项目描述" value={description} maxLength={200} readOnly={createBusy} onChange={event=>setDescription(event.target.value)}/>{createBusy&&<Text size="small">正在创建演示内存记录…</Text>}</Stack></form></Dialog>
 <ConfirmDialog open={!!deleteTarget} onOpenChange={open=>{if(!open&&!deleteBusy)setDeleteTarget(null);}} title="删除这条演示项目？" description={`只从当前场景内存删除“${deleteTarget?.name??''}”，重置场景可恢复。`} intent="delete" confirmLabel={deleteError?'重试删除演示项目':'确认删除演示项目'} busy={deleteBusy} error={deleteError} onConfirm={remove}/>
 </section>;
}
