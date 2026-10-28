import React,{useEffect,useRef,useState} from 'react';
import {ActionButton,Badge,Button,CardGrid,Checkbox,CodeBlock,ConfirmDialog,DataTable,DetailList,Dialog,Divider,EmptyState,Inline,ItemIdentity,LogView,Notice,NumberField,Page,PathField,RadioGroup,ResizablePanels,SearchField,SegmentedControl,SelectField,Slider,Stack,TabBar,TaskList,Text,TextArea,TextField,TreeView,useToast,type Column,type DataTableSort,type LogEntry,type TreeViewNode} from '@mono-ui/core';
import type {ProjectRecord} from './model.mjs';
import type {createWorkspaceModel,WorkspaceSnapshot,ProjectWorkspace,WorkspaceResource as Resource,ProcessingConfig} from './workspace-model.mjs';
import './integrated-workspace.css';

type WorkspaceTab='resources'|'config'|'tasks';
type WorkspaceModel=ReturnType<typeof createWorkspaceModel>;
type ResourceView='list'|'tree'|'cards';
type ResourceForm=Omit<Resource,'id'|'note'>;
const emptyResource:ResourceForm={name:'',path:'',kind:'text',content:'',description:''};
const runStatus={running:'处理中',succeeded:'已完成',failed:'有错误',cancelled:'已取消'} as const;
const builtins:ResourceForm[]=[
 {name:'项目说明.txt',path:'/文档/项目说明.txt',kind:'text',content:'  用统一工作台整理资源，校验文本与 JSON，并生成资源清单。  \n资源内容来自项目表单，不读取磁盘。',description:'项目的文字说明'},
 {name:'主题配置.json',path:'/配置/主题配置.json',kind:'json',content:'{"theme":"mono","colors":["light","dark"],"version":1}',description:'用于校验的 JSON 配置'},
];
function sameConfig(a:ProcessingConfig,b:ProcessingConfig){return JSON.stringify(a)===JSON.stringify(b);}

/** The model is owned above navigation. Only transient view state belongs here. */
export function IntegratedWorkspace({project,model,snapshot,onBack}:{project:ProjectRecord;model:WorkspaceModel;snapshot:WorkspaceSnapshot;onBack:()=>void}){
 const data=snapshot.projects[project.id];
 if(!data)return <Page><EmptyState title="正在打开项目" description="准备项目资源与处理配置。"/></Page>;
 return <ProjectWorkspaceView key={project.id} project={project} model={model} snapshot={snapshot} data={data} onBack={onBack}/>;
}

function ProjectWorkspaceView({project,model,snapshot,data,onBack}:{project:ProjectRecord;model:WorkspaceModel;snapshot:WorkspaceSnapshot;data:ProjectWorkspace;onBack:()=>void}){
 const {toast,dismiss}=useToast();
 const [tab,setTab]=useState<WorkspaceTab>('resources'),[resourceView,setResourceView]=useState<ResourceView>('list');
 const [query,setQuery]=useState(''),[resourceSort,setResourceSort]=useState<DataTableSort|null>(null),[size,setSize]=useState(50),[taskSize,setTaskSize]=useState(42);
 const [expanded,setExpanded]=useState<readonly string[]>(['resources']),[editor,setEditor]=useState<{id?:string;value:ResourceForm}|null>(null),[editorError,setEditorError]=useState('');
 const [editorOpen,setEditorOpen]=useState(false);
 const [deleteIds,setDeleteIds]=useState<string[]>([]),[startError,setStartError]=useState(''),[recoveryOpen,setRecoveryOpen]=useState(false),[recoveryError,setRecoveryError]=useState('');
 const [level,setLevel]=useState<'all'|LogEntry['level']>('all'),[follow,setFollow]=useState(true),[taskPane,setTaskPane]=useState('logs');
 const [copyState,setCopyState]=useState<{scope:string;epoch:number;pending:boolean;error:string}>({scope:'',epoch:0,pending:false,error:''});
 const mounted=useRef(true),copyIdentity=useRef({scope:'',epoch:0,request:0}),copyToast=useRef('');
 const activeRun=data.runs.find(run=>run.id===data.selectedRunId)??data.runs[0];
 const selectedTask=activeRun?.tasks.find(task=>task.id===data.selectedTaskId)??activeRun?.tasks[0];
 const otherRunBusy=Boolean(activeRun&&data.runs.some(run=>run.id!==activeRun.id&&run.tasks.some(task=>task.status==='queued'||task.status==='running'||task.pendingAction==='retry')));
 const retryBlocked=project.status==='archived'||otherRunBusy;
 const retryBlockedReason=project.status==='archived'?'项目已归档，不能重试任务。':'其他批次仍在执行或等待重试，请完成或取消后再重试本批次。';
 const visibleTasks=activeRun?.tasks.map(task=>retryBlocked?{...task,actions:task.actions?.filter(action=>action!=='retry')}:task)??[];
 const scope=`${project.id}:${tab}:${activeRun?.id??''}:${selectedTask?.attemptId??''}:${taskPane}:${level}`;
 if(copyIdentity.current.scope!==scope){copyIdentity.current={scope,epoch:copyIdentity.current.epoch+1,request:copyIdentity.current.request};}
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;copyIdentity.current.epoch++;dismiss(copyToast.current);};},[dismiss]);
 useEffect(()=>{dismiss(copyToast.current);copyToast.current='';},[scope,dismiss]);
 const copy=async(text:string,label:string)=>{
  const current=copyIdentity.current,epoch=current.epoch,request=++current.request;
  const owns=()=>mounted.current&&copyIdentity.current.epoch===epoch&&copyIdentity.current.request===request;
  dismiss(copyToast.current);setCopyState({scope,epoch,pending:true,error:''});
  try{await navigator.clipboard.writeText(text);if(owns())copyToast.current=toast(`已复制${label}。`,{tone:'positive'});}
  catch{if(owns())setCopyState({scope,epoch,pending:false,error:`复制${label}失败，请检查剪贴板权限后重试。`});}
  finally{if(owns())setCopyState(value=>({...value,pending:false}));}
 };
 const dirty=!sameConfig(data.draftConfig,data.savedConfig),running=model.hasActiveRun(project.id),archived=project.status==='archived';
 const selected=data.resources.find(resource=>resource.id===data.selectedResourceId);
 const selectedInputs=data.resources.filter(resource=>data.checkedResourceIds.includes(resource.id));
 const matching=data.resources.filter(resource=>`${resource.name} ${resource.path} ${resource.description}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
 const visible=resourceSort?[...matching].sort((a,b)=>new Intl.Collator('zh-CN',{numeric:true}).compare(a.name,b.name)*(resourceSort.direction==='asc'?1:-1)):matching;
 const nodes:TreeViewNode[]=[{id:'resources',label:`项目资源 (${data.resources.length})`,selectable:false,children:visible.map(resource=>({id:resource.id,label:resource.name}))}];
 const setConfig=(patch:Partial<ProcessingConfig>)=>model.updateConfig(project.id,patch);
 const changeTab=(value:string)=>{setStartError('');setTab(value as WorkspaceTab);};
 const checkResource=(id:string,checked:boolean)=>model.checkResources(project.id,checked?[...new Set([...data.checkedResourceIds,id])]:data.checkedResourceIds.filter(value=>value!==id));
 // Keep the last form snapshot while Dialog finishes its exit animation.
 // Each new opening creates a fresh draft, so cancelled values never return.
 const openEditor=(resource?:Resource)=>{setEditorError('');setEditor(resource?{id:resource.id,value:{name:resource.name,path:resource.path,kind:resource.kind,content:resource.content,description:resource.description}}:{value:{...emptyResource}});setEditorOpen(true);};
 const updateEditor=(patch:Partial<ResourceForm>)=>setEditor(previous=>previous?{...previous,value:{...previous.value,...patch}}:null);
 const submitResource=()=>{
  if(!editorOpen||!editor)return;
  if(!editor.value.name.trim()){setEditorError('请输入资源名称。');return;}
  const value={...editor.value,name:editor.value.name.trim()};
  if(editor.id)model.updateResource(project.id,editor.id,value);else model.addResource(project.id,value);
  setEditorOpen(false);toast(editor.id?'资源已更新。':'资源已添加。',{tone:'positive'});
 };
 const save=async()=>{const success=await model.saveConfig(project.id);if(success&&mounted.current)toast('处理配置已保存到此设备。',{tone:'positive'});return success;};
 const start=()=>{
  const result=model.startRun(project.id);
  if(!result.ok){setStartError(result.error??'暂时无法开始处理。');return;}
  setStartError('');setTaskPane('logs');setTab('tasks');
 };
 const saveAndStart=async()=>{if(await save())if(mounted.current)start();};
 const addBuiltins=()=>{for(const resource of builtins)model.addResource(project.id,{...resource});toast('已加入 2 份内置资源。',{tone:'positive'});};
 const columns:Column<Resource>[]=[
  {key:'name',heading:'资源名称',sortable:true,cell:resource=><ItemIdentity title={resource.name} description={resource.description} icon={resource.kind==='json'?'code':'file'} onOpen={()=>model.selectResource(project.id,resource.id)}/>},
  {key:'kind',heading:'类型',width:76,cell:resource=><Badge>{resource.kind==='json'?'JSON':'文本'}</Badge>},
 ];
 const resourceList=<DataTable caption="项目资源列表" rows={visible} columns={columns} getKey={resource=>resource.id} selectedKey={data.selectedResourceId} checkedKeys={data.checkedResourceIds} onCheckedKeysChange={ids=>model.checkResources(project.id,ids)} getRowLabel={resource=>`选择资源 ${resource.name}`} sort={resourceSort} onSortChange={setResourceSort} empty={<EmptyState title={data.resources.length?'没有匹配的资源':'添加第一份资源'} description="使用文本或 JSON 内容生成可检查的清单。" action={<ActionButton action="create" label="添加资源" onClick={()=>openEditor()}/>}/>}/>;
 const resourceCards=<CardGrid>{visible.map(resource=><article className="iw-resource-card" key={resource.id} data-selected={resource.id===data.selectedResourceId||undefined}>
  <ItemIdentity title={resource.name} description={resource.description} icon={resource.kind==='json'?'code':'file'} onOpen={()=>model.selectResource(project.id,resource.id)}/>
  <Inline justify="between" wrap><Checkbox label={`选择资源 ${resource.name}`} checked={data.checkedResourceIds.includes(resource.id)} onCheckedChange={value=>checkResource(resource.id,value===true)}/><Badge>{resource.kind==='json'?'JSON':'文本'}</Badge></Inline>
 </article>)}</CardGrid>;
 const resourcePreview=<div className="iw-preview"><Stack gap={4}>
  {selected?<>
   <div className="iw-object-heading"><div><Text size="small" tone="muted">资源详情</Text><h2>{selected.name}</h2></div><Button size="sm" onClick={()=>openEditor(selected)}>编辑资源</Button></div>
   <Inline justify="between" wrap><Badge>{selected.kind==='json'?'JSON':'文本'} · {selected.content.length} 字符</Badge><Checkbox label="加入本次处理" checked={data.checkedResourceIds.includes(selected.id)} onCheckedChange={value=>checkResource(selected.id,value===true)}/></Inline>
   {selected.description&&<Text as="p" size="small" tone="secondary">{selected.description}</Text>}
   <PathField label="资源逻辑路径" value={selected.path} onValueChange={()=>{}} onBrowse={()=>{}} readOnly/>
   <div className="iw-content-preview ui-scroll-area" aria-label="资源文本预览"><CodeBlock>{selected.content||'（空文本）'}</CodeBlock></div>
   <TextArea label="预览备注" rows={2} value={selected.note} onChange={event=>model.updateResource(project.id,selected.id,{note:event.target.value})} placeholder="只属于这份资源的备注"/>
   <Inline justify="between" wrap><Text size="small" tone="muted">备注与资源一起保存</Text><ActionButton action="delete" emphasis="subtle" size="sm" label="删除此资源" onClick={()=>setDeleteIds([selected.id])}/></Inline>
  </>:<EmptyState title="选择一份资源" description="在左侧查看资源；勾选的内容会参与处理。"/>}
 </Stack></div>;
 const executionSummary=<aside className="iw-execution-summary"><Stack gap={5}>
  <div><Text size="small" tone="muted">执行摘要</Text><h2>生成资源清单</h2></div>
  <DetailList items={[{label:'当前项目',value:project.name},{label:'处理范围',value:`${selectedInputs.length} / ${data.resources.length} 份资源`},{label:'预计输出',value:`${data.draftConfig.prefix||'未命名'}.${data.draftConfig.format==='json'?'json':'md'}`}]}/>
  {selectedInputs.length?<ul className="iw-input-list ui-scroll-area" aria-label="本次处理资源">{selectedInputs.map(resource=><li key={resource.id}><Text size="small">{resource.name}</Text><Badge>{resource.kind==='json'?'JSON 校验':'文本整理'}</Badge></li>)}</ul>:<Text as="p" size="small" tone="secondary">先回到资源页，勾选需要处理的内容。</Text>}
  <Text as="p" size="small" tone="secondary">{data.draftConfig.mode==='trim'?'移除文本两端空白；':'保留原始文本；'}JSON 将校验语法。{data.draftConfig.includeSummary?'输出包含项目摘要与资源统计。':'输出仅保留资源清单。'}最多同时处理 {data.draftConfig.concurrency} 份资源。</Text>
  {startError&&<Notice tone="danger" title="尚未开始处理">{startError}</Notice>}
  {running&&<Notice tone="info" announce={false}>该项目仍有批次进行中。请在任务页查看或取消后再运行。</Notice>}
  <Button variant="primary" disabled={archived||running||!selectedInputs.length||data.savePending} loading={data.savePending} onClick={()=>{if(dirty||data.saveError)void saveAndStart();else start();}}>{dirty||data.saveError?'保存并开始':'开始处理'}</Button>
  {archived&&<Text size="small" tone="secondary">项目已归档，不能开始新的处理。</Text>}
 </Stack></aside>;
 const entries=selectedTask?.entries.filter(entry=>level==='all'||entry.level===level)??[];
 const copyVisible=copyState.scope===scope&&copyState.epoch===copyIdentity.current.epoch?copyState:{pending:false,error:''};
 return <Page><div className="iw-workspace" data-testid="integrated-workspace" data-project-id={project.id}>
  <header className="iw-header"><div className="iw-title"><Inline gap={3} wrap><h1>{project.name}</h1><Badge tone={project.status==='active'?'positive':'neutral'}>{project.status==='archived'?'已归档':project.status==='draft'?'草稿':'进行中'}</Badge></Inline>{project.description&&<Text as="p" size="small" tone="secondary">{project.description}</Text>}</div><Button size="sm" variant="ghost" onClick={onBack}>返回所有项目</Button></header>
  <TabBar label="项目工作区" value={tab} onValueChange={changeTab} items={[{value:'resources',label:'资源',count:data.resources.length},{value:'config',label:'处理配置'},{value:'tasks',label:'任务与结果',count:data.runs.length}]}/>
  {snapshot.storageIssue&&<Notice tone="danger" title="工作区存储受保护"><Stack gap={3}><Text size="small">{snapshot.storageIssue.message} 当前更改仅在本次会话保留，原存档不会被覆盖。</Text><Inline wrap><ActionButton action="refresh" label="重新读取工作区" disabled={Object.keys(snapshot.projects).some(id=>model.hasActiveRun(id))} onClick={()=>model.reloadStorage()}/>{snapshot.storageIssue.status==='invalid'&&<Button onClick={()=>setRecoveryOpen(true)}>备份并恢复工作区</Button>}</Inline></Stack></Notice>}
  {(data.resourceSaveError||data.resourcesDirty)&&<Notice tone={data.resourceSaveError?'danger':'warning'} title={data.resourceSaveError?'资源尚未保存':'资源有未保存更改'} announce={Boolean(data.resourceSaveError)}><Stack gap={3}><Text size="small">{data.resourceSaveError||'正在保存当前资源与备注。'}</Text><Inline><ActionButton action="save" label="重试保存资源" loading={data.resourceSavePending} onClick={()=>void model.saveResources(project.id)}/></Inline></Stack></Notice>}
  {tab==='resources'&&<Stack gap={4}>
   <div className="iw-resource-toolbar"><div className="iw-resource-toolbar-start"><SearchField label="搜索资源" placeholder="搜索资源…" value={query} onValueChange={setQuery}/><SegmentedControl label="资源视图" value={resourceView} onValueChange={value=>setResourceView(value as ResourceView)} options={[{value:'list',label:'列表'},{value:'tree',label:'目录'},{value:'cards',label:'卡片'}]}/></div><Inline gap={3} wrap><Button size="sm" onClick={addBuiltins}>加入内置资源</Button><ActionButton action="create" label="添加资源" size="sm" onClick={()=>openEditor()}/></Inline></div>
   {data.checkedResourceIds.length>0&&<div className="iw-selection"><Inline gap={3} wrap><Text size="small">已选 {data.checkedResourceIds.length} 份资源</Text><Button size="sm" variant="primary" onClick={()=>changeTab('config')}>处理所选资源</Button><ActionButton action="delete" label="删除所选资源" emphasis="subtle" size="sm" onClick={()=>setDeleteIds(data.checkedResourceIds)}/><Button variant="ghost" size="sm" onClick={()=>model.checkResources(project.id,[])}>清除选择</Button></Inline></div>}
   <div className="iw-resource-panels"><ResizablePanels primaryLabel="项目资源" secondaryLabel="资源详情" primarySize={size} minSize={35} maxSize={65} onSizeChange={setSize} primary={<div className="iw-resource-browser">{resourceView==='list'?resourceList:resourceView==='tree'?<TreeView label="项目资源目录" nodes={data.resources.length?nodes:[]} expandedIds={expanded} onExpandedChange={setExpanded} selectedId={data.selectedResourceId} onSelectedChange={id=>model.selectResource(project.id,id??'')} emptyMessage="还没有资源，请添加文本或 JSON。"/>:resourceCards}</div>} secondary={resourcePreview}/></div>
   <Text size="small" tone="muted">处理表单中的文本与元数据；逻辑路径用于清单定位，不读取磁盘文件。</Text>
  </Stack>}
  {tab==='config'&&<div className="iw-config-layout"><form aria-label="项目处理配置" onSubmit={event=>{event.preventDefault();void save();}}><Stack gap={5}>
   <div className="iw-section-heading"><h2>处理规则</h2><Badge tone={dirty?'neutral':'positive'}>{data.savePending?'正在保存':dirty?'有未保存更改':'已保存'}</Badge></div>
   {data.saveError&&<Notice tone="danger" title="配置保存失败">{data.saveError} 当前修改已保留，可按当前值重试。</Notice>}
   <div className="iw-fields"><TextField label="输出前缀" value={data.draftConfig.prefix} required maxLength={80} onChange={event=>setConfig({prefix:event.target.value})}/><SelectField label="结果格式" value={data.draftConfig.format} onValueChange={value=>setConfig({format:value as ProcessingConfig['format']})} options={[{value:'json',label:'JSON'},{value:'markdown',label:'Markdown'}]}/></div>
   <RadioGroup label="文本规则" value={data.draftConfig.mode} onValueChange={value=>setConfig({mode:value as ProcessingConfig['mode']})} options={[{value:'preserve',label:'保留原文',description:'在清单中保留输入文本。'},{value:'trim',label:'整理空白',description:'移除文本两端的空格和空行。'}]}/>
   <div className="iw-fields"><NumberField label="并发数" value={data.draftConfig.concurrency} onValueChange={value=>{if(value!==null)setConfig({concurrency:value});}} min={1} max={4} showStepper required/><Slider label="调整并发数" value={data.draftConfig.concurrency} onValueChange={value=>setConfig({concurrency:value})} min={1} max={4}/></div>
   <Checkbox label="包含处理摘要" checked={data.draftConfig.includeSummary} onCheckedChange={value=>setConfig({includeSummary:value===true})}/>
   <Divider/>
   <Inline justify="between" wrap><Text size="small" tone="secondary">配置属于此项目，切换页面保留草稿。</Text><ActionButton action="save" type="submit" label={data.saveError?'重试保存配置':'保存配置'} loading={data.savePending} disabled={!dirty&&!data.saveError}/></Inline>
  </Stack></form>{executionSummary}</div>}
  {tab==='tasks'&&(!activeRun?<EmptyState title="尚未开始处理" description="选择项目资源并保存配置，即可生成第一份清单。" action={<Button variant="primary" onClick={()=>changeTab('config')}>配置处理规则</Button>}/>:<Stack gap={4}>
   <div data-run-id={activeRun.id} className="iw-run-header"><Inline gap={3} wrap><SelectField label="批次" value={activeRun.id} onValueChange={id=>model.selectRun(project.id,id)} options={data.runs.map((run,index)=>({value:run.id,label:`批次 ${data.runs.length-index} · ${run.resultName} · ${runStatus[run.status]}`}))}/><Badge tone={activeRun.status==='succeeded'?'positive':activeRun.status==='failed'?'danger':activeRun.status==='running'?'accent':'neutral'}>{runStatus[activeRun.status]}</Badge></Inline><Button size="sm" disabled={running||archived||!selectedInputs.length} onClick={()=>{if(dirty||data.saveError)changeTab('config');else start();}}>{dirty||data.saveError?'保存配置后重新运行':'按当前配置重新运行'}</Button></div>
   {startError&&<Notice tone="danger" title="尚未开始处理">{startError}</Notice>}
   {retryBlocked&&activeRun.tasks.some(task=>task.status==='failed'||task.status==='cancelled')&&<Notice tone="info" announce={false}>{retryBlockedReason}</Notice>}
   <Text size="small" tone="secondary">本批次：{activeRun.resources.length} 份资源 · {activeRun.config.prefix} · {activeRun.config.format==='json'?'JSON':'Markdown'} · {activeRun.config.mode==='trim'?'整理空白':'保留原文'} · 并发 {activeRun.config.concurrency}。重试沿用本批次快照；修改后请新建运行。</Text>
   <div className="iw-task-panels"><ResizablePanels primaryLabel="资源处理任务" secondaryLabel="任务日志与结果" primarySize={taskSize} minSize={30} maxSize={55} onSizeChange={setTaskSize} primary={<div className="iw-task-list ui-scroll-area"><TaskList label="资源处理任务" tasks={visibleTasks} onAction={(id,action)=>{if(action==='view'){model.selectTask(project.id,activeRun.id,id);setTaskPane('logs');}else model.requestTask(project.id,activeRun.id,id,action);}}/></div>} secondary={<div className="iw-run-details"><Stack gap={4}>
    <SegmentedControl label="任务详情" value={taskPane} onValueChange={setTaskPane} options={[{value:'logs',label:'任务日志'},{value:'result',label:'生成结果'}]}/>
    {taskPane==='logs'&&selectedTask?<>
     <SelectField label="当前任务" value={selectedTask.id} onValueChange={id=>model.selectTask(project.id,activeRun.id,id)} options={activeRun.tasks.map(task=>({value:task.id,label:task.title}))}/>
     <div className="iw-log-controls"><SelectField label="日志级别" value={level} onValueChange={value=>setLevel(value as typeof level)} options={[{value:'all',label:'全部级别'},{value:'debug',label:'调试'},{value:'info',label:'信息'},{value:'warning',label:'警告'},{value:'error',label:'错误'}]}/><ActionButton action="copy" label={copyVisible.error?'重试复制日志':'复制日志'} size="sm" loading={copyVisible.pending} onClick={()=>void copy(entries.map(entry=>`${entry.timestamp} [${entry.level}] ${entry.message}`).join('\n'),'筛选日志')}/></div>
     <Text size="small" tone="secondary">第 {selectedTask.attempt} 次尝试 · 筛选隐藏 {selectedTask.entries.length-entries.length} 条；每次最多保留 500 条。</Text>
     <LogView label="当前任务日志" streamKey={`${activeRun.id}:${selectedTask.attemptId}`} entries={entries} follow={follow} onFollowChange={setFollow} discardedCount={selectedTask.discardedCount}/>
    </>:taskPane==='result'?<>
     <div className="iw-section-heading"><h2>{activeRun.resultName}</h2><ActionButton action="copy" label={copyVisible.error?'重试复制结果':'复制完整结果'} size="sm" loading={copyVisible.pending} disabled={!activeRun.result} onClick={()=>void copy(activeRun.result,'完整结果')}/></div>
     {(activeRun.status==='failed'||activeRun.status==='cancelled')&&<Notice tone="warning" announce={false} title="本批次未全部完成">下方清单仅包含成功处理的资源。请检查失败或已取消的任务；重试使用原快照，修正输入后需新建运行。</Notice>}
     {activeRun.result?<div className="iw-result ui-scroll-area" data-testid="workbench-result" aria-label="生成结果预览"><CodeBlock>{activeRun.result}</CodeBlock></div>:<EmptyState title={activeRun.status==='running'?'等待资源处理完成':'本批次没有生成结果'} description={activeRun.status==='running'?'处理完成后可在此预览并复制清单。':'查看任务错误，重试原快照或修正资源后重新运行。'}/>}
    </>:null}
    {copyVisible.error&&<Notice tone="danger" title="复制未完成">{copyVisible.error}</Notice>}
   </Stack></div>}/></div>
  </Stack>)}
  <Dialog open={editorOpen} onOpenChange={setEditorOpen} title={editor?.id?'编辑资源':'添加资源'} description="输入资源文本和逻辑位置，用于当前项目的清单处理。" footer={<><Button onClick={()=>setEditorOpen(false)}>取消</Button><ActionButton action={editor?.id?'save':'create'} label={editor?.id?'保存资源':'添加到项目'} type="submit" form="integrated-resource-form"/></>}>
   {editor&&<form id="integrated-resource-form" onSubmit={event=>{event.preventDefault();submitResource();}}><Stack gap={4}>
    <TextField label="资源名称" autoFocus required value={editor.value.name} onChange={event=>updateEditor({name:event.target.value})} error={editorError}/>
    <SelectField label="资源类型" value={editor.value.kind} onValueChange={value=>updateEditor({kind:value as Resource['kind']})} options={[{value:'text',label:'文本'},{value:'json',label:'JSON'}]}/>
    <PathField label="逻辑路径" value={editor.value.path} onValueChange={path=>updateEditor({path})} onBrowse={()=>updateEditor({path:`/resources/${editor.value.name||'未命名.txt'}`})} description="可手工填写；文件夹按钮按资源名称生成逻辑路径。"/>
    <TextArea label="文本内容" rows={5} value={editor.value.content} onChange={event=>updateEditor({content:event.target.value})} placeholder={editor.value.kind==='json'?'例如：{"name":"SuKit"}':'输入需要整理的文字'}/>
    <TextField label="资源说明" value={editor.value.description} onChange={event=>updateEditor({description:event.target.value})}/>
   </Stack></form>}
  </Dialog>
  <ConfirmDialog open={deleteIds.length>0} onOpenChange={open=>{if(!open)setDeleteIds([]);}} title="删除资源" description={`从项目中删除 ${deleteIds.length} 份资源及其备注？已有批次的输入快照将保留。`} intent="delete" confirmLabel="删除资源" onConfirm={()=>{model.deleteResources(project.id,deleteIds);setDeleteIds([]);toast('资源已删除。',{tone:'positive'});}}/>
  <ConfirmDialog open={recoveryOpen} onOpenChange={setRecoveryOpen} title="备份并恢复工作区" description="先保留异常存档的原始内容，再以当前会话资源与配置恢复本机保存。任务与日志仍仅保留在本次会话。" confirmLabel="备份并恢复" error={recoveryError} onConfirm={()=>{const result=model.recoverStorage();if(result.ok){setRecoveryOpen(false);setRecoveryError('');toast('工作区已恢复，原始存档已备份。',{tone:'positive'});}else setRecoveryError(result.error??'恢复失败，原存档已保留。');}}/>
 </div></Page>;
}
