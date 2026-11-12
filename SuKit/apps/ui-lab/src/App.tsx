import React,{useEffect,useRef,useState,useSyncExternalStore} from 'react';
import {
 ActionButton,AppShell,Badge,Button,Checkbox,CodeBlock,ConfirmDialog,DetailList,Dialog,Divider,
 EmptyState,Inline,Notice,Page,PageHeader,Pagination,Panel,Popover,SearchField,
 SegmentedControl,SelectField,SettingRow,Stack,TabBar,Text,TextArea,TextField,
 ThemeProvider,ToastProvider,Toggle,Toolbar,TooltipProvider,uiVersion,useTheme,useToast,
 type DataTableSort,type NavigationItem,type ThemeMode,
} from '@mono-ui/core';
import {filterRecords,formatLocalDate,loadRecords,paginateProjectRecords,recordsStorageKey,restoreDefaultRecords,sortProjectRecords,validateName,type ProjectRecord} from './model.mjs';
import {ComponentsPage} from './ComponentsPage.js';
import {ShowcasePage,type ShowcaseTab} from './ShowcasePage.js';
import type {LabJumpRequest} from './showcase-registry.js';
import {ProjectList,optionalProjectColumns,statusLabel,statusTone,type ProjectColumnVisibility} from './ProjectList.js';
import {createWorkspaceModel} from './workspace-model.mjs';
import {IntegratedWorkspace} from './IntegratedWorkspace.js';
export {ProjectList} from './ProjectList.js';
import './lab.css';

type View='projects'|'workspace'|'components'|'templates'|'versions'|'settings';
const read=(key:string)=>{try{return localStorage.getItem(key);}catch{return null;}};
const write=(key:string,value:unknown)=>{try{localStorage.setItem(key,JSON.stringify(value));return true;}catch{return false;}};
function loadPreferences(){try{const v=JSON.parse(read('mono-preferences')??'{}');return {workspace:typeof v.workspace==='string'?v.workspace:'个人工作区',compact:!!v.compact,showVersion:v.showVersion!==false};}catch{return {workspace:'个人工作区',compact:false,showVersion:true};}}
export function App(){return <ThemeProvider><TooltipProvider><ToastProvider><Workbench/></ToastProvider></TooltipProvider></ThemeProvider>;}
function Workbench(){
 const {toast,dismiss}=useToast();
 const copyToast=useRef('');
 const recordsToast=useRef('');
 const pendingResourceDeletions=useRef(new Set<string>());
 const noticeDemoTrigger=useRef<HTMLButtonElement>(null),createProjectTrigger=useRef<HTMLButtonElement>(null),navigationRef=useRef<HTMLElement>(null);
 const [noticeDemoOpen,setNoticeDemoOpen]=useState(false);
 const [copyError,setCopyError]=useState<ProjectRecord|null>(null);
 const [view,setView]=useState<View>('projects');
 const [workspaceModel]=useState(()=>createWorkspaceModel());
 const workspaceSnapshot=useSyncExternalStore(workspaceModel.subscribe,workspaceModel.getSnapshot);
 const [activeProjectId,setActiveProjectId]=useState<string|null>(null);
 useEffect(()=>{workspaceModel.activate();return()=>workspaceModel.dispose();},[workspaceModel]);
 const [showcaseTab,setShowcaseTab]=useState<ShowcaseTab>('projects'),[catalogQuery,setCatalogQuery]=useState(''),[catalogGroup,setCatalogGroup]=useState('all');
 const [labJump,setLabJump]=useState<LabJumpRequest|undefined>(),[returnToCatalog,setReturnToCatalog]=useState(false);
 const jumpSequence=useRef(0);
 const openShowcase=()=>{setLabJump(undefined);setReturnToCatalog(false);setShowcaseTab('projects');navigate('templates');};
 const openExample=(request:Omit<LabJumpRequest,'requestId'>)=>{setLabJump({...request,requestId:++jumpSequence.current});setReturnToCatalog(true);navigate('components');};
 const backToCatalog=()=>{setLabJump(undefined);setReturnToCatalog(false);setShowcaseTab('catalog');navigate('templates');};
 const [recordsLoad,setRecordsLoad]=useState(()=>loadRecords());
 const [records,setRecords]=useState<ProjectRecord[]>(()=>recordsLoad.records);
 const [recordsSaveFailed,setRecordsSaveFailed]=useState(false);
 const [restoreOpen,setRestoreOpen]=useState(false),[recordsRecoveryMessage,setRecordsRecoveryMessage]=useState('');
 const [query,setQuery]=useState(''),[status,setStatus]=useState('all'),[kind,setKind]=useState('all');
 const [sort,setSort]=useState<DataTableSort|null>(null);
 const [page,setPage]=useState(1),[pageSize,setPageSize]=useState(10);
 const [checkedKeys,setCheckedKeys]=useState<string[]>([]);
 const [columnVisibility,setColumnVisibility]=useState<ProjectColumnVisibility>({status:true,kind:true,updated:true});
 const [columnsOpen,setColumnsOpen]=useState(false);
 const resetListPosition=()=>{setPage(1);setCheckedKeys([]);};
 const changeQuery=(value:string)=>{setQuery(value);resetListPosition();};
 const changeStatus=(value:string)=>{setStatus(value);resetListPosition();};
 const changeKind=(value:string)=>{setKind(value);resetListPosition();};
 const changeSort=(value:DataTableSort|null)=>{setSort(value);resetListPosition();};
 const changePage=(value:number)=>{setPage(value);setCheckedKeys([]);};
 const changePageSize=(value:number)=>{setPageSize(value);resetListPosition();};
 const [selected,setSelected]=useState<string|null>(null),[createOpen,setCreateOpen]=useState(false),[deleteTarget,setDeleteTarget]=useState<ProjectRecord|null>(null);
 const [archiveOpen,setArchiveOpen]=useState(false),[projectActionError,setProjectActionError]=useState('');
 const [notice,setNotice]=useState(''),[failed,setFailed]=useState(false),[preferences,setPreferences]=useState(loadPreferences);
 // Applied values and durable values can differ after a failed local write.
 // Keep this status above the settings page; navigation only clears temporary feedback.
 const [persistedPreferences,setPersistedPreferences]=useState(preferences),[preferenceSaveFailed,setPreferenceSaveFailed]=useState(false);
 const recordsIssue=recordsLoad.status==='invalid'||recordsLoad.status==='read-error'?recordsLoad:null;
 const selectedRecord=records.find(x=>x.id===selected);
 const activeProject=records.find(x=>x.id===activeProjectId);
 const openWorkspace=(id:string)=>{workspaceModel.ensureProject(id);setActiveProjectId(id);setSelected(null);setView('workspace');};
 const returnToProjects=()=>{navigate('projects');requestAnimationFrame(()=>createProjectTrigger.current?.focus());};
 const nav:NavigationItem[]=[{id:'projects',label:'所有项目',icon:'grid',count:records.length},...(activeProject?[{id:'workspace',label:'当前项目',icon:'folder' as const}]:[]),{id:'settings',label:'设置',icon:'settings'},{id:'components',label:'组件实验室',icon:'layers'},{id:'templates',label:'界面模板',icon:'layout'},{id:'versions',label:'版本与交接',icon:'code'}];
 const navigate=(id:string)=>{setView(id as View);setColumnsOpen(false);setNotice('');if(id!=='components'){setLabJump(undefined);setReturnToCatalog(false);}};
 const feedback=(message:string,isError=false)=>{setNotice(message);setFailed(isError);};
 const copyProjectName=async(record:ProjectRecord)=>{
  dismiss(copyToast.current);setCopyError(null);
  try{await navigator.clipboard.writeText(record.name);copyToast.current=toast(`已复制项目名称：${record.name}`,{tone:'positive'});}
  catch{setCopyError(record);}
 };
 useEffect(()=>{const listener=(event:KeyboardEvent)=>{if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='k'&&!document.querySelector(':is([role="dialog"],[role="alertdialog"])[aria-modal="true"][data-state="open"]')){event.preventDefault();setView('projects');setTimeout(()=>document.querySelector<HTMLInputElement>('input[type="search"]')?.focus(),0);}};window.addEventListener('keydown',listener);return()=>window.removeEventListener('keydown',listener);},[]);
 const persist=(next:ProjectRecord[])=>{
  // A previous success must not remain visible if this write fails or is protected.
  dismiss(recordsToast.current);recordsToast.current='';
  setRecords(next);
  // A deletion can remove the final row on this page. Converge here without
  // saving again or asking Pagination to own record/selection policy.
  const nextPage=paginateProjectRecords(sortProjectRecords(filterRecords(next,query,status,kind),sort),page,pageSize);
  setPage(nextPage.page);
  setCheckedKeys(keys=>nextPage.page!==page?[]:keys.filter(key=>nextPage.rows.some(row=>row.id===key&&row.status!=='archived')));
  if(recordsIssue){
   // Ordinary create/delete/retry paths must never replace an archive we could not load.
   return;
  }
  const saved=write(recordsStorageKey,next);
  setRecordsSaveFailed(!saved);
  if(saved){
   for(const id of pendingResourceDeletions.current){if(next.some(record=>record.id===id)||workspaceModel.removeProject(id))pendingResourceDeletions.current.delete(id);}
   setProjectActionError(pendingResourceDeletions.current.size?'项目记录已删除，资源存档清理未完成，原资源仍保留。请重试清理。':'');
   setRecordsLoad({status:'ready',records:next});
   setNotice('');
   recordsToast.current=toast('已保存到此设备的本地示例数据。',{tone:'positive'});
  }else feedback('当前环境无法保存到本地；本次会话内仍可继续使用。',true);
 };
 const reloadRecords=()=>{
  if(Object.keys(workspaceSnapshot.projects).some(id=>workspaceModel.hasActiveRun(id))){feedback('仍有项目正在处理，请先完成或取消任务，再重新读取项目记录。',true);return;}
  const loaded=loadRecords();
  setRecordsLoad(loaded);
  setRecords(loaded.records);
  for(const record of loaded.records)pendingResourceDeletions.current.delete(record.id);
  resetListPosition();
  setRecordsSaveFailed(false);
  setRecordsRecoveryMessage('');
  setSelected(null);
  setDeleteTarget(null);
  feedback(loaded.status==='ready'||loaded.status==='missing'?'已重新读取项目记录。':'');
 };
 const restoreRecords=()=>{
  if(Object.keys(workspaceSnapshot.projects).some(id=>workspaceModel.hasActiveRun(id))){setRecordsRecoveryMessage('仍有项目正在处理，请先完成或取消任务，再恢复示例。');setRestoreOpen(false);return;}
  const result=restoreDefaultRecords(recordsLoad);
  setRestoreOpen(false);
  if(!result.ok){
   const backup=result.backupKey?`原始内容已备份到本地存储键 ${result.backupKey}。`:'未替换原存档。';
   setRecordsRecoveryMessage(`恢复示例失败：${result.message} ${backup}`);
   return;
  }
  setRecords(result.records);
  for(const record of result.records)pendingResourceDeletions.current.delete(record.id);
  resetListPosition();
  setRecordsLoad({status:'ready',records:result.records});
  setRecordsSaveFailed(false);
  setRecordsRecoveryMessage('');
  setSelected(null);
  setDeleteTarget(null);
  feedback(`已恢复示例。原始内容保留在本地存储键 ${result.backupKey}。`);
 };

 const visible=sortProjectRecords(filterRecords(records,query,status,kind),sort);
 const currentPage=paginateProjectRecords(visible,page,pageSize);
 let emptyTitle='从你的第一个项目开始';
 if(query||status!=='all'||kind!=='all')emptyTitle='没有找到匹配项目';
 else if(recordsIssue)emptyTitle='原存档未加载';
 const list=<div data-list-density={preferences.compact?'compact':'comfortable'}>
  <ProjectList records={currentPage.rows} sort={sort} onSortChange={changeSort} selectedKey={selected} checkedKeys={checkedKeys} onCheckedKeysChange={setCheckedKeys} showVersion={preferences.showVersion} columnVisibility={columnVisibility} onOpen={setSelected} onCopy={copyProjectName} onDelete={setDeleteTarget} empty={
   <EmptyState icon="search" title={emptyTitle}
    description={recordsIssue?'可以创建仅供本次会话使用的项目；原存档保持受保护。':'尝试调整筛选条件，或创建一个新的本地示例项目。'}
    action={<ActionButton action="create" onClick={()=>setCreateOpen(true)}/>}/>
  }/>
 </div>;
 let recordsSummary='保存在此设备 · 本地示例数据';
 let recordsNotice:React.ReactNode;
 if(recordsIssue){
  recordsSummary='原存档受保护 · 当前列表仅在本次会话中使用';
  recordsNotice=<Notice tone="danger" title={recordsIssue.status==='invalid'?'项目记录格式异常，原存档已保留':'无法读取项目记录'}><Stack gap={3}>
   <Text size="small">{recordsIssue.message}</Text>
   <Text size="small">当前列表仅用于本次会话，新增或删除不会写入原存档。重新读取会替换当前会话列表。</Text>
   {recordsRecoveryMessage&&<Text size="small">{recordsRecoveryMessage}</Text>}
   <Inline wrap><ActionButton action="refresh" label="重新读取记录" onClick={reloadRecords}/>{recordsIssue.status==='invalid'&&<Button onClick={()=>setRestoreOpen(true)}>恢复示例记录</Button>}</Inline>
  </Stack></Notice>;
 }else if(recordsSaveFailed){
  recordsSummary='未保存到此设备 · 仅当前会话可用';
  recordsNotice=<Notice tone="warning" title="项目变更尚未保存到此设备"><Stack gap={3}>
   <Text size="small">当前列表包含仅在本次会话中生效的新增或删除。请重试保存；重新加载可能丢失这些变更。</Text>
   <Inline><ActionButton action="save" label="重试保存记录" onClick={()=>persist(records)}/></Inline>
  </Stack></Notice>;
 }else{
  if(recordsLoad.status==='missing')recordsSummary='首次使用 · 本地示例数据尚未保存';
  if(notice)recordsNotice=<Notice tone={failed?'danger':'positive'}>{notice}</Notice>;
 }
 return <AppShell navigationRef={navigationRef} workspaceDescription="本地工作区" items={nav} activeId={view} onNavigate={navigate} workspace={preferences.workspace}>
  {view==='workspace'&&activeProject&&<>{(recordsIssue||recordsSaveFailed)&&<div className="lab-workspace-record-notice">{recordsNotice}</div>}<IntegratedWorkspace project={activeProject} model={workspaceModel} snapshot={workspaceSnapshot} onBack={returnToProjects}/></>}
  {view==='projects'&&<Page><PageHeader title="所有项目" description="打开项目，整理资源并生成清单。" actions={<ActionButton ref={createProjectTrigger} action="create" onClick={()=>setCreateOpen(true)}/>}/>
  <div className="lab-project-controls"><TabBar label="项目状态" value={status} onValueChange={changeStatus} items={[{value:'all',label:'全部项目',count:records.length},{value:'active',label:'进行中',count:records.filter(x=>x.status==='active').length},{value:'draft',label:'草稿',count:records.filter(x=>x.status==='draft').length},{value:'archived',label:'已归档'}]}/>
  <div className="lab-project-toolbar"><Toolbar spacing="none" wrap trailing={<Inline gap={3} wrap><Popover open={columnsOpen} onOpenChange={setColumnsOpen} title="显示列" description="连续勾选需要显示的项目列。" trigger={<Button icon="sliders">显示列</Button>}><Stack gap={4}>
   {optionalProjectColumns.map(column=><Checkbox key={column.key} label={column.label} checked={columnVisibility[column.key]} onCheckedChange={checked=>setColumnVisibility(previous=>({...previous,[column.key]:checked===true}))}/>)}
   <Divider/><Text size="small" tone="secondary">项目名称与更多操作始终保留。勾选表示允许显示；窄窗口仍会按布局隐藏部分列。</Text>
   <Text size="small" tone="secondary">UI 版本：{preferences.showVersion?'显示':'隐藏'}。请在“设置 → 显示 UI 版本”中更改。</Text>
   <Text size="small" tone="muted">列选择仅在本次会话保留，不保存到设备。</Text>
  </Stack></Popover><Text size="small" tone="muted">{visible.length} 个项目</Text></Inline>}><div className="lab-project-search"><SearchField value={query} onValueChange={changeQuery} shortcut="Ctrl K"/></div><SelectField label="项目类型" hideLabel value={kind} onValueChange={changeKind} options={[{value:'all',label:'所有类型'},...['桌面应用','效率工具','组件库','项目模板'].map(x=>({value:x,label:x}))]}/></Toolbar></div>
  {sort&&<Inline gap={3} wrap><Text size="small" tone="secondary">排序：{sort.columnKey==='name'?'名称':'更新日期'} · {sort.direction==='asc'?'升序':'降序'}</Text><Button size="sm" variant="ghost" onClick={()=>changeSort(null)}>清除排序</Button></Inline>}</div>
  <Stack gap={4}>{recordsNotice}{(recordsIssue||recordsSaveFailed)&&notice&&<Notice tone={failed?'danger':'positive'}>{notice}</Notice>}{copyError&&<Notice tone="danger"><Stack gap={3}><Text>复制项目名称失败，请检查剪贴板权限后重试。</Text><Inline><ActionButton action="copy" label="重试复制项目名称" onClick={()=>copyProjectName(copyError)}/></Inline></Stack></Notice>}
   {projectActionError&&<Notice tone="danger"><Stack gap={3}><Text>{projectActionError}</Text>{pendingResourceDeletions.current.size>0&&<Inline><Button onClick={()=>persist(records)}>重试清理资源存档</Button></Inline>}</Stack></Notice>}
   {!!checkedKeys.length&&<Inline justify="between" wrap><Inline gap={3}><Text size="small">已选 {checkedKeys.length} 项</Text><Button size="sm" onClick={()=>setArchiveOpen(true)}>归档所选项目</Button><Button size="sm" variant="ghost" onClick={()=>setCheckedKeys([])}>清除选择</Button></Inline></Inline>}{list}
   <Pagination label="项目分页" page={currentPage.page} pageSize={pageSize} totalItems={visible.length} onPageChange={changePage} pageSizeOptions={[5,10,20]} onPageSizeChange={changePageSize}/>
   <Text size="small" tone="muted">{recordsSummary}</Text></Stack></Page>}
  <Dialog open={!!selectedRecord} onOpenChange={open=>{if(!open)setSelected(null);}} placement="side" title={selectedRecord?.name??'项目详情'} description={selectedRecord?.description||'暂无描述'} footer={<><ActionButton action="delete" label="删除项目" emphasis="subtle" onClick={()=>{if(selectedRecord)setDeleteTarget(selectedRecord);}}/><Button onClick={()=>setSelected(null)}>关闭</Button><Button variant="primary" onClick={()=>{if(selectedRecord)openWorkspace(selectedRecord.id);}}>打开工作区</Button></>}>
   {selectedRecord&&<Stack gap={6}><Inline><Text size="small" tone="secondary">状态</Text><Badge tone={statusTone[selectedRecord.status]}>{statusLabel[selectedRecord.status]}</Badge></Inline><Divider/>
    <DetailList items={[{label:'项目类型',value:selectedRecord.kind},{label:'依赖版本',value:<Text size="mono">v{selectedRecord.version}</Text>},{label:'更新日期',value:selectedRecord.updated}]}/><Divider/>
    <Stack gap={2}><Text size="label">项目资源处理</Text><Text size="small" tone="secondary">在工作区添加文本或 JSON 资源、保存处理规则，生成可预览和复制的资源清单。逻辑路径不会读取电脑文件。</Text></Stack>
   </Stack>}
  </Dialog>
  {view==='components'&&<ComponentsPage feedback={feedback} notice={notice} jumpRequest={labJump} onJumpConsumed={requestId=>setLabJump(current=>current?.requestId===requestId?undefined:current)} onReturnToCatalog={returnToCatalog?backToCatalog:undefined} onShowcase={openShowcase}/>}
  {view==='templates'&&<><div className="lab-development-notice"><Inline gap={3}><Text size="small" tone="secondary">开发工具 · 独立组件示例</Text><Button ref={noticeDemoTrigger} icon="info" onClick={()=>setNoticeDemoOpen(true)}>体验 Notice</Button></Inline>
   {noticeDemoOpen&&<Notice tone="info" title="Notice / 页面提示体验" dismissLabel="关闭 Notice 体验提示" onDismiss={()=>{setNoticeDemoOpen(false);noticeDemoTrigger.current?.focus();}}><Stack gap={2}><Text size="small">例如：项目记录只保存在当前设备，换设备后不会自动同步。这类与当前页面有关、需要留意的说明适合用 Notice。</Text><Text size="small">这条提示不会自动消失，请点击右侧 × 手动关闭。你可以继续搜索、排序或切换页面再回来；提示会保留，也不会修改项目记录。保存成功等短暂反馈使用 Toast。</Text></Stack></Notice>}
  </div><ShowcasePage onFocusNavigation={()=>navigationRef.current?.focus({preventScroll:true})} tab={showcaseTab} onTabChange={setShowcaseTab} query={catalogQuery} onQueryChange={setCatalogQuery} group={catalogGroup} onGroupChange={setCatalogGroup} onOpenExample={openExample} onOpenPage={target=>{if(target==='projects')setSelected(records[0]?.id??null);navigate(target);}} onOpenDialog={()=>setCreateOpen(true)}/></>}
  {view==='settings'&&<SettingsPage value={preferences} persistedValue={persistedPreferences} saveFailed={preferenceSaveFailed} onSave={value=>{setPreferences(value);const ok=write('mono-preferences',value);if(ok)setPersistedPreferences(value);setPreferenceSaveFailed(!ok);feedback(ok?'设置已保存，所有页面已应用。':'设置已应用，但本地保存失败。',!ok);}} notice={notice} failed={failed}/>}
  {view==='versions'&&<Page narrow><PageHeader title="版本与交接" description="开发时联动，发布时固定，升级时可检查、可回退。"/><Stack gap={6}>
   <Panel title="当前运行方式"><DetailList items={[{label:'源码版本标记',value:<Badge>@mono-ui/core v{uiVersion}</Badge>},{label:'调试台依赖',value:'开发源码（Vite alias）'},{label:'当前源码能力',value:'公共布局与拖动图标、Dialog/ConfirmDialog 默认拖动、菜单焦点与表单生命周期'},{label:'固定组件归档',value:`@mono-ui/core ${uiVersion} · 公共布局与拖动图标`},{label:'保留的历史归档',value:'既有正式归档与依赖回退材料'},{label:'视觉状态',value:<Badge>草案 · 未经用户确认</Badge>},{label:'Windows 验收',value:'EXE 构建、原生操作与安装验收分别记录'}]}/><Text tone="secondary">Lab 联动当前维护源码。固定 {uiVersion} 提供共享分屏与拖动把手图标。居中 Dialog/ConfirmDialog 默认支持标题拖动，标题区使用普通箭头，支持双击居中与显式 draggable=false 固定位置。菜单工具窗焦点交接与 SelectField 表单生命周期按公共合同处理。实际归档和验收结果见源码 docs/VALIDATION.md。</Text></Panel>
   <Panel title="创建固定版本的业务项目" description={`当前内部固定归档为 ${uiVersion}。生成器校验版本和 SHA-256，独立应用安装固定包。以下为 PowerShell 命令。`}><CodeBlock>{`# 工作目录为 SuKit 工程根\nnpm.cmd run app:create -- my-desktop-app ./releases/mono-ui-core-${uiVersion}.tgz\n# 省略归档参数时，生成器查找当前 core 版本对应的正式包\n\n# 进入生成的独立项目\ncd ./projects/my-desktop-app\n# 首次安装后保存 package-lock.json\nnpm.cmd install\nnpm.cmd run verify\nnpm.cmd run dev\n# 后续按已有锁文件安装使用 npm.cmd ci`}</CodeBlock></Panel>
  <Panel title="Windows 应用构建" description="工作目录：生成的 projects/my-desktop-app。先结束开发服务，再按需构建。"><CodeBlock>{`npm.cmd run desktop:build\n# 分别核对 EXE 与 NSIS 安装包结果，再做原生操作和安装验收`}</CodeBlock><Text tone="secondary">显示名包含 ASCII 单引号时，生成器保留原名并提示，Windows NSIS 构建预检会提前拒绝。需要安装包时请主动选择不含该字符的名称，例如中文引号；网页或 EXE 可构建不代表完整安装包可交付。</Text></Panel>
   <Panel title="升级与回退" description="工作目录为 SuKit 工程根。脚本先展示计划，显式 --apply 才修改依赖。依赖更新后仍需安装和验证。"><CodeBlock>{`npm.cmd run app:upgrade -- ./projects/my-desktop-app ./releases/mono-ui-core-${uiVersion}.tgz\n# 核对计划后，在上面的命令末尾加 --apply\n# 然后进入业务项目执行 npm.cmd install → npm.cmd run verify\n# 检查代表页面、实际运行版本并重新构建\n\n# 回退时对保留的 0.4.16 归档重复预演、--apply、安装和验证\nnpm.cmd run app:upgrade -- ./projects/my-desktop-app ./releases/mono-ui-core-0.4.16.tgz\n# 保留 vendor 和 .ui-history\n# 0.4.16 的 Dialog 拖动默认关闭，ConfirmDialog 尚无 draggable 参数\n# 回退时核对参数兼容性及菜单工具窗焦点、外部表单重置行为`}</CodeBlock></Panel>
  <Panel title="组件维护者：发布新版本" description="仅在需要交付新的组件能力时执行；创建每个应用无需重新发布组件包。"><CodeBlock>{`# 工作目录：SuKit 工程根\n# 先按 docs/VERSIONING.md 确定新版本并同步版本记录与 CHANGELOG\nnpm.cmd run ui:release\n# 同版本 .tgz 或元数据已存在即拒绝，全部旧归档保持原字节\n# 按文档验证新归档，再由各应用显式升级`}</CodeBlock></Panel>
   <Notice>独立应用须明确选用或升级固定包。0.4.17 的居中 Dialog/ConfirmDialog 默认支持标题拖动，显式 draggable=false 可固定位置。回退至 0.4.16 及更早归档前核对参数和默认行为兼容性。项目数据校验、任务执行、日志生成与平台适配属于应用层。</Notice>
  </Stack></Page>}
  <CreateProjectDialog open={createOpen} onOpenChange={setCreateOpen} records={records} onCreate={record=>{persist([record,...records]);changeSort(null);changeQuery('');changeStatus('all');changeKind('all');openWorkspace(record.id);}}/>
  <ConfirmDialog open={restoreOpen} onOpenChange={setRestoreOpen} title="恢复示例记录？" description="先备份完整原始存档，再用示例记录替换。当前会话中的新增或删除将被替换。" confirmLabel="备份并恢复示例" onConfirm={restoreRecords}>
   <Text>只有备份成功后才会写入示例。备份保留在此设备的本地存储中，不会自动清理；此操作不会修复或迁移原存档。</Text>
  </ConfirmDialog>
  <ConfirmDialog open={archiveOpen} onOpenChange={setArchiveOpen} title="归档所选项目？" description="归档后保留资源、配置与结果，项目不可开始新的处理。" confirmLabel="确认归档" onConfirm={()=>{if(checkedKeys.some(id=>workspaceModel.hasActiveRun(id))){setProjectActionError('所选项目仍在处理，请先在任务与结果中取消任务，再归档。');setArchiveOpen(false);return;}persist(records.map(row=>checkedKeys.includes(row.id)?{...row,status:'archived'}:row));setCheckedKeys([]);setProjectActionError('');setArchiveOpen(false);}}><Text>将归档 {checkedKeys.length} 个项目。</Text></ConfirmDialog>
  <ConfirmDialog open={!!deleteTarget} onOpenChange={open=>{if(!open)setDeleteTarget(null);}} title="删除这个项目？" description="这会删除项目及其资源和配置，不会删除任何电脑文件。" intent="delete" confirmLabel="确认删除" onConfirm={()=>{if(deleteTarget){if(workspaceModel.hasActiveRun(deleteTarget.id)){setProjectActionError('项目仍在处理，请先在任务与结果中取消任务，再删除。');setSelected(null);setDeleteTarget(null);return;}pendingResourceDeletions.current.add(deleteTarget.id);persist(records.filter(x=>x.id!==deleteTarget.id));if(selected===deleteTarget.id)setSelected(null);if(activeProjectId===deleteTarget.id)setActiveProjectId(null);}setDeleteTarget(null);}}><Text>“{deleteTarget?.name}”将从列表中移除。此操作无法在界面中撤销。</Text></ConfirmDialog>
 </AppShell>;
}

function CreateProjectDialog({open,onOpenChange,records,onCreate}:{open:boolean;onOpenChange:(value:boolean)=>void;records:ProjectRecord[];onCreate:(row:ProjectRecord)=>void}){
 const [name,setName]=useState(''),[description,setDescription]=useState(''),[kind,setKind]=useState('桌面应用'),[error,setError]=useState('');
 useEffect(()=>{if(open){setName('');setDescription('');setKind('桌面应用');setError('');}},[open]);
 const submit=(event:React.FormEvent)=>{event.preventDefault();const problem=validateName(name,records);if(problem){setError(problem);document.getElementById('project-name')?.focus();return;}onCreate({id:globalThis.crypto?.randomUUID?.()??`local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`,name:name.trim(),description:description.trim(),kind,status:'draft',updated:formatLocalDate(),version:uiVersion});onOpenChange(false);};
 return <Dialog open={open} onOpenChange={onOpenChange} title="新建项目" description="添加名称与类型，创建一个本地项目记录。" footer={<><ActionButton action="cancel" onClick={()=>onOpenChange(false)}/><ActionButton action="create" type="submit" form="create-project-form"/></>}>
 <form id="create-project-form" onSubmit={submit} noValidate><Stack gap={5}><TextField id="project-name" label="项目名称" placeholder="例如：我的桌面工具" value={name} maxLength={40} autoFocus required error={error} onChange={e=>{setName(e.target.value);setError('');}}/><SelectField label="项目类型" value={kind} onValueChange={setKind} options={['桌面应用','效率工具','组件库','项目模板'].map(x=>({value:x,label:x}))}/><TextArea label="描述（可选）" value={description} maxLength={200} placeholder="用一句话说明这个项目…" onChange={e=>setDescription(e.target.value)}/></Stack></form>
 </Dialog>;
}

export function SettingsPage({value,persistedValue=value,saveFailed=false,onSave,notice,failed}:{value:ReturnType<typeof loadPreferences>;persistedValue?:ReturnType<typeof loadPreferences>;saveFailed?:boolean;onSave:(v:ReturnType<typeof loadPreferences>)=>void;notice:string;failed:boolean}){
 const [draft,setDraft]=useState(value),[error,setError]=useState('');const {mode,setMode}=useTheme();
 const dirty=draft.workspace!==persistedValue.workspace||draft.compact!==persistedValue.compact||draft.showVersion!==persistedValue.showVersion;
 const submit=(e:React.FormEvent)=>{e.preventDefault();if(!draft.workspace.trim()){setError('请输入工作区名称。');document.getElementById('workspace-name')?.focus();return;}setError('');const next={...draft,workspace:draft.workspace.trim()};setDraft(next);onSave(next);};
 return <Page narrow><PageHeader title="设置" description="管理工作区与界面偏好。"/><form id="settings-form" onSubmit={submit} noValidate><Stack gap={8}>
 {saveFailed?<Notice tone="danger">设置已应用，但本地保存失败。</Notice>:notice&&<Notice tone={failed?'danger':'positive'}>{notice}</Notice>}
 <Panel title="工作区" surface="plain"><SettingRow label="工作区名称" description="显示在侧边栏，仅保存在当前设备。"><TextField id="workspace-name" label="工作区名称" hideLabel value={draft.workspace} maxLength={30} error={error} onChange={e=>{setDraft({...draft,workspace:e.target.value});setError('');}}/></SettingRow></Panel>
 <Panel title="外观与显示" surface="plain"><SettingRow label="界面主题" description="选择外观，立即应用到所有页面。"><SegmentedControl<ThemeMode> label="界面主题" value={mode} onValueChange={setMode} options={[{value:'light',label:'明亮',icon:'sun'},{value:'dark',label:'黑夜',icon:'moon'},{value:'system',label:'系统',icon:'monitor'}]}/></SettingRow>
 <SettingRow label="紧凑列表" description="减少行间距，显示更多项目。"><Toggle label="紧凑列表" checked={draft.compact} onCheckedChange={v=>setDraft({...draft,compact:v})}/></SettingRow>
 <SettingRow label="显示 UI 版本" description="在项目列表中显示依赖的组件版本。"><Toggle label="显示 UI 版本" checked={draft.showVersion} onCheckedChange={v=>setDraft({...draft,showVersion:v})}/></SettingRow></Panel>
 <div className="lab-settings-actions"><Text size="small" tone="muted">{saveFailed?'本地保存失败，可重试当前设置':dirty?'有未保存的更改':'没有未保存的更改'}</Text><ActionButton action="save" type="submit" disabled={!dirty&&!saveFailed}/></div>
 </Stack></form></Page>;
}
