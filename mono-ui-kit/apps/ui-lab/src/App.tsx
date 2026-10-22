import React,{useEffect,useState} from 'react';
import {
 ActionButton,AppShell,Badge,Button,CardGrid,CodeBlock,DataTable,DetailList,Dialog,Divider,
 EmptyState,Icon,IconButton,Inline,ItemIdentity,Notice,Page,PageHeader,Panel,PatternCard,SearchField,
 SegmentedControl,SelectField,SettingRow,Stack,TabBar,Text,TextArea,TextField,
 ThemeProvider,Toggle,Toolbar,uiVersion,useTheme,
 type Column,type NavigationItem,type ThemeMode,
} from '@mono-ui/core';
import {decodeRecords,filterRecords,formatLocalDate,validateName,type ProjectRecord} from './model.mjs';
import {ComponentsPage} from './ComponentsPage.js';
import './lab.css';

type View='projects'|'components'|'templates'|'versions'|'settings';
const statusLabel={active:'进行中',draft:'草稿',archived:'已归档'} as const;
const statusTone={active:'positive',draft:'neutral',archived:'neutral'} as const;
const read=(key:string)=>{try{return localStorage.getItem(key);}catch{return null;}};
const write=(key:string,value:unknown)=>{try{localStorage.setItem(key,JSON.stringify(value));return true;}catch{return false;}};
function loadPreferences(){try{const v=JSON.parse(read('mono-preferences')??'{}');return {workspace:typeof v.workspace==='string'?v.workspace:'个人工作区',compact:!!v.compact,showVersion:v.showVersion!==false};}catch{return {workspace:'个人工作区',compact:false,showVersion:true};}}
export function App(){return <ThemeProvider><Workbench/></ThemeProvider>;}
function Workbench(){
 const [view,setView]=useState<View>('projects');
 const [records,setRecords]=useState<ProjectRecord[]>(()=>decodeRecords(read('mono-records-v1')));
 const [recordsSaveFailed,setRecordsSaveFailed]=useState(false);
 const [query,setQuery]=useState(''),[status,setStatus]=useState('all'),[kind,setKind]=useState('all');
 const [selected,setSelected]=useState<string|null>(null),[createOpen,setCreateOpen]=useState(false),[deleteTarget,setDeleteTarget]=useState<ProjectRecord|null>(null);
 const [notice,setNotice]=useState(''),[failed,setFailed]=useState(false),[preferences,setPreferences]=useState(loadPreferences);
 // Applied values and durable values can differ after a failed local write.
 // Keep this status above the settings page; navigation only clears temporary feedback.
 const [persistedPreferences,setPersistedPreferences]=useState(preferences),[preferenceSaveFailed,setPreferenceSaveFailed]=useState(false);
 const selectedRecord=records.find(x=>x.id===selected);
 const nav:NavigationItem[]=[{id:'projects',label:'所有项目',icon:'grid',count:records.length},{id:'components',label:'组件实验室',icon:'layers'},{id:'templates',label:'界面模板',icon:'layout'},{id:'versions',label:'版本与交接',icon:'code'},{id:'settings',label:'设置',icon:'settings'}];
 const navigate=(id:string)=>{setView(id as View);setNotice('');};
 const feedback=(message:string,isError=false)=>{setNotice(message);setFailed(isError);};
 useEffect(()=>{const listener=(event:KeyboardEvent)=>{if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='k'&&!document.querySelector('[role="dialog"][data-state="open"]')){event.preventDefault();setView('projects');setTimeout(()=>document.querySelector<HTMLInputElement>('input[type="search"]')?.focus(),0);}};window.addEventListener('keydown',listener);return()=>window.removeEventListener('keydown',listener);},[]);
 const persist=(next:ProjectRecord[])=>{setRecords(next);const saved=write('mono-records-v1',next);setRecordsSaveFailed(!saved);feedback(saved?'已保存到此设备的本地示例数据。':'当前环境无法保存到本地；本次会话内仍可继续使用。',!saved);};

 const visible=filterRecords(records,query,status,kind);
 const list=<div data-list-density={preferences.compact?'compact':'comfortable'}><ProjectList records={visible} selectedKey={selected} showVersion={preferences.showVersion} onOpen={setSelected} empty={<EmptyState icon="search" title={query||status!=='all'||kind!=='all'?'没有找到匹配项目':'从你的第一个项目开始'} description="尝试调整筛选条件，或创建一个新的本地示例项目。" action={<ActionButton action="create" onClick={()=>setCreateOpen(true)}/>}/>}/></div>;
 return <AppShell workspaceDescription="本地工作区" items={nav} activeId={view} onNavigate={navigate} workspace={preferences.workspace}>
  {view==='projects'&&<Page><PageHeader title="所有项目" actions={<ActionButton action="create" onClick={()=>setCreateOpen(true)}/>}/>
  <div className="lab-project-controls"><TabBar label="项目状态" value={status} onValueChange={setStatus} items={[{value:'all',label:'全部项目',count:records.length},{value:'active',label:'进行中',count:records.filter(x=>x.status==='active').length},{value:'draft',label:'草稿',count:records.filter(x=>x.status==='draft').length},{value:'archived',label:'已归档'}]}/>
  <Toolbar trailing={<Text size="small" tone="muted">{visible.length} 个项目</Text>}><SearchField value={query} onValueChange={setQuery} shortcut="Ctrl K"/><SelectField label="项目类型" hideLabel value={kind} onValueChange={setKind} options={[{value:'all',label:'所有类型'},...['桌面应用','效率工具','组件库','项目模板'].map(x=>({value:x,label:x}))]}/></Toolbar></div>
  <Stack gap={4}>{recordsSaveFailed?<Notice tone="warning" title="项目变更尚未保存到此设备"><Stack gap={3}><Text size="small">当前列表包含仅在本次会话中生效的新增或删除。请重试保存；重新加载可能丢失这些变更。</Text><Inline><ActionButton action="save" label="重试保存记录" onClick={()=>persist(records)}/></Inline></Stack></Notice>:notice&&<Notice tone={failed?'danger':'positive'}>{notice}</Notice>}
  {list}
  <Text size="small" tone="muted">{recordsSaveFailed?'未保存到此设备 · 仅当前会话可用':'保存在此设备 · 本地示例数据'}</Text></Stack></Page>}
  <Dialog open={!!selectedRecord} onOpenChange={open=>{if(!open)setSelected(null);}} placement="side" title={selectedRecord?.name??'项目详情'} description={selectedRecord?.description||'暂无描述'} footer={<><ActionButton action="delete" label="删除项目" emphasis="subtle" onClick={()=>{if(selectedRecord)setDeleteTarget(selectedRecord);}}/><Button onClick={()=>setSelected(null)}>关闭</Button></>}>
   {selectedRecord&&<Stack gap={6}><Inline><Text size="small" tone="secondary">状态</Text><Badge tone={statusTone[selectedRecord.status]}>{statusLabel[selectedRecord.status]}</Badge></Inline><Divider/>
    <DetailList items={[{label:'项目类型',value:selectedRecord.kind},{label:'依赖版本',value:<Text size="mono">v{selectedRecord.version}</Text>},{label:'更新日期',value:selectedRecord.updated}]}/><Divider/>
    <Stack gap={2}><Text size="label">关于此项目</Text><Text size="small" tone="secondary">此记录用于预览项目界面，不会创建或删除电脑上的文件。</Text></Stack>
   </Stack>}
  </Dialog>
  {view==='components'&&<ComponentsPage feedback={feedback} notice={notice}/>}
  {view==='templates'&&<Page><PageHeader title="界面模板" description="不是重新搭一遍组件，而是复用已经打磨过的页面结构。"/><Stack gap={6}><CardGrid>
   <PatternCard title="列表 / 详情" description="搜索、筛选与侧栏详情。适合文件、任务和内容管理。" kind="list" onOpen={()=>{setSelected(records[0]?.id??null);navigate('projects');}}/>
   <PatternCard title="设置页面" description="分组表单、明暗主题与统一保存操作。" kind="settings" onOpen={()=>navigate('settings')}/>
   <PatternCard title="操作弹窗" description="明确的输入、即时校验与一致的确认操作。" kind="dialog" onOpen={()=>setCreateOpen(true)}/>
  </CardGrid><Panel title="让页面反过来完善组件" description="先在实际页面中验证，再把有共性的改进沉淀为组件接口。"><Inline gap={4}><Icon name="layers" size={24}/><Text tone="secondary">组件实验室、页面模板和业务界面，引用的是同一个 @mono-ui/core。</Text></Inline></Panel><Notice>模板缩略图是结构示意；点击后打开真实可操作的页面。视觉基准尚待你的确认。</Notice></Stack></Page>}
  {view==='settings'&&<SettingsPage value={preferences} persistedValue={persistedPreferences} saveFailed={preferenceSaveFailed} onSave={value=>{setPreferences(value);const ok=write('mono-preferences',value);if(ok)setPersistedPreferences(value);setPreferenceSaveFailed(!ok);feedback(ok?'设置已保存，所有页面已应用。':'设置已应用，但本地保存失败。',!ok);}} notice={notice} failed={failed}/>}
  {view==='versions'&&<Page narrow><PageHeader title="版本与交接" description="开发时联动，发布时固定，升级时可检查、可回退。"/><Stack gap={6}>
  <Panel title="当前运行方式"><DetailList items={[{label:'组件库',value:<Badge>@mono-ui/core v{uiVersion}</Badge>},{label:'调试台依赖',value:'开发源码（Vite alias）'},{label:'视觉状态',value:<Badge>草案 · 未经用户确认</Badge>},{label:'Windows 构建',value:'需在你的 Windows 环境验证'}]}/></Panel>
  <Panel title="创建固定版本的业务项目" description="以下命令在工程根目录运行。本界面不执行系统命令。"><CodeBlock>{`npm run ui:release\nnpm run app:create -- my-desktop-app\n# 新项目引用本地不可变 .tgz，不复制组件源码`}</CodeBlock></Panel>
  <Panel title="升级与回退" description="升级脚本先给出计划，显式 --apply 才修改依赖。"><CodeBlock>{`npm run app:upgrade -- ./projects/my-desktop-app ./releases/mono-ui-core-0.1.1.tgz\n# 检查计划后加 --apply；回退使用已保留的旧版本包\n# 改依赖后重新安装、检查页面并构建应用`}</CodeBlock></Panel>
  <Notice>这里的版本记录用于说明流程；发布命令才会实际构建组件包并计算校验值。升级不意味着已安装的软件会自动更新。</Notice>
  </Stack></Page>}
  <CreateProjectDialog open={createOpen} onOpenChange={setCreateOpen} records={records} onCreate={record=>{persist([record,...records]);setQuery('');setStatus('all');setKind('all');setView('projects');}}/>
  <Dialog open={!!deleteTarget} onOpenChange={open=>{if(!open)setDeleteTarget(null);}} title="删除这个项目？" description="这会删除本地示例记录，不会删除任何电脑文件。" footer={<><ActionButton action="cancel" onClick={()=>setDeleteTarget(null)}/><ActionButton action="delete" label="确认删除" onClick={()=>{if(deleteTarget){persist(records.filter(x=>x.id!==deleteTarget.id));if(selected===deleteTarget.id)setSelected(null);}setDeleteTarget(null);}}/></>}><Text>“{deleteTarget?.name}”将从列表中移除。此操作无法在界面中撤销。</Text></Dialog>
 </AppShell>;
}

/** Page-level column configuration, reused by the real workbench and visual fixtures. */
export function ProjectList({records,selectedKey,showVersion=true,onOpen,empty}:{records:ProjectRecord[];selectedKey?:string|null;showVersion?:boolean;onOpen:(id:string)=>void;empty?:React.ReactNode}) {
 const tableColumns:Column<ProjectRecord>[]=[
  {key:'name',heading:'项目名称',cell:row=><ItemIdentity title={row.name} description={row.description} icon={row.kind==='组件库'?'layers':'folder'} onOpen={()=>onOpen(row.id)}/>},
  {key:'status',heading:'状态',width:116,cell:row=><Badge tone={statusTone[row.status]}>{statusLabel[row.status]}</Badge>},
  {key:'kind',heading:'类型',width:144,hideBelow:'medium',cell:row=><Text size="small" tone="secondary">{row.kind}</Text>},
  ...(showVersion?[{key:'version',heading:'UI 版本',width:104,hideBelow:'small' as const,cell:(row:ProjectRecord)=><Text size="mono" tone="secondary">v{row.version}</Text>}]:[]),
  {key:'updated',heading:'更新日期',width:140,hideBelow:'medium',cell:row=><Text size="small" tone="muted">{row.updated.replaceAll('-','.')}</Text>},
  {key:'actions',heading:'',width:64,align:'right',cell:row=><IconButton label={`查看 ${row.name}`} icon="arrow" size="sm" onClick={()=>onOpen(row.id)}/>},
 ];
 return <DataTable rows={records} columns={tableColumns} getKey={row=>row.id} selectedKey={selectedKey} empty={empty}/>;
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
 {notice&&<Notice tone={failed?'danger':'positive'}>{notice}</Notice>}
 <Panel title="工作区" surface="plain"><SettingRow label="工作区名称" description="显示在侧边栏，仅保存在当前设备。"><TextField id="workspace-name" label="工作区名称" hideLabel value={draft.workspace} maxLength={30} error={error} onChange={e=>{setDraft({...draft,workspace:e.target.value});setError('');}}/></SettingRow></Panel>
 <Panel title="外观与显示" surface="plain"><SettingRow label="界面主题" description="选择外观，立即应用到所有页面。"><SegmentedControl<ThemeMode> label="界面主题" value={mode} onValueChange={setMode} options={[{value:'light',label:'明亮',icon:'sun'},{value:'dark',label:'黑夜',icon:'moon'},{value:'system',label:'系统',icon:'monitor'}]}/></SettingRow>
 <SettingRow label="紧凑列表" description="减少行间距，显示更多项目。"><Toggle label="紧凑列表" checked={draft.compact} onCheckedChange={v=>setDraft({...draft,compact:v})}/></SettingRow>
 <SettingRow label="显示 UI 版本" description="在项目列表中显示依赖的组件版本。"><Toggle label="显示 UI 版本" checked={draft.showVersion} onCheckedChange={v=>setDraft({...draft,showVersion:v})}/></SettingRow></Panel>
 <div className="lab-settings-actions"><Text size="small" tone="muted">{saveFailed?'本地保存失败，可重试当前设置':dirty?'有未保存的更改':'没有未保存的更改'}</Text><ActionButton action="save" type="submit" disabled={!dirty&&!saveFailed}/></div>
 </Stack></form></Page>;
}
