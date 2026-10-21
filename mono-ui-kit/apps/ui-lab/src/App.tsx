import React,{useEffect,useState} from 'react';
import {
 ActionButton,AppShell,Badge,Button,CardGrid,CodeBlock,DataTable,DetailList,Dialog,Divider,
 EmptyState,Icon,IconButton,Inline,ItemIdentity,Notice,Page,PageHeader,Panel,PatternCard,SearchField,
 SegmentedControl,SelectField,SettingRow,Stack,SwatchGrid,TabBar,Text,TextArea,TextField,
 ThemeProvider,Toggle,Toolbar,uiVersion,useTheme,
 type ButtonVariant,type Column,type NavigationItem,type ThemeMode,
} from '@mono-ui/core';
import {decodeRecords,filterRecords,validateName,type ProjectRecord} from './model.mjs';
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
 const persist=(next:ProjectRecord[])=>{setRecords(next);const saved=write('mono-records-v1',next);feedback(saved?'已保存到此设备的本地示例数据。':'当前环境无法保存到本地；本次会话内仍可继续使用。',!saved);};

 const visible=filterRecords(records,query,status,kind);
 const list=<div data-list-density={preferences.compact?'compact':'comfortable'}><ProjectList records={visible} selectedKey={selected} showVersion={preferences.showVersion} onOpen={setSelected} empty={<EmptyState icon="search" title={query||status!=='all'||kind!=='all'?'没有找到匹配项目':'从你的第一个项目开始'} description="尝试调整筛选条件，或创建一个新的本地示例项目。" action={<ActionButton action="create" onClick={()=>setCreateOpen(true)}/>}/>}/></div>;
 return <AppShell workspaceDescription="本地工作区" items={nav} activeId={view} onNavigate={navigate} workspace={preferences.workspace}>
  {view==='projects'&&<Page><PageHeader title="所有项目" actions={<ActionButton action="create" onClick={()=>setCreateOpen(true)}/>}/>
  <div className="lab-project-controls"><TabBar label="项目状态" value={status} onValueChange={setStatus} items={[{value:'all',label:'全部项目',count:records.length},{value:'active',label:'进行中',count:records.filter(x=>x.status==='active').length},{value:'draft',label:'草稿',count:records.filter(x=>x.status==='draft').length},{value:'archived',label:'已归档'}]}/>
  <Toolbar trailing={<Text size="small" tone="muted">{visible.length} 个项目</Text>}><SearchField value={query} onValueChange={setQuery} shortcut="Ctrl K"/><SelectField label="项目类型" hideLabel value={kind} onValueChange={setKind} options={[{value:'all',label:'所有类型'},...['桌面应用','效率工具','组件库','项目模板'].map(x=>({value:x,label:x}))]}/></Toolbar></div>
  <Stack gap={4}>{notice&&<Notice tone={failed?'danger':'positive'}>{notice}</Notice>}
  {list}
  <Text size="small" tone="muted">保存在此设备 · 本地示例数据</Text></Stack></Page>}
  <Dialog open={!!selectedRecord} onOpenChange={open=>{if(!open)setSelected(null);}} placement="side" title={selectedRecord?.name??'项目详情'} description={selectedRecord?.description||'暂无描述'} footer={<><ActionButton action="delete" label="删除项目" emphasis="subtle" onClick={()=>{if(selectedRecord)setDeleteTarget(selectedRecord);}}/><Button onClick={()=>setSelected(null)}>关闭</Button></>}>
   {selectedRecord&&<Stack gap={6}><Inline><Text size="small" tone="secondary">状态</Text><Badge tone={statusTone[selectedRecord.status]}>{statusLabel[selectedRecord.status]}</Badge></Inline><Divider/>
    <DetailList items={[{label:'项目类型',value:selectedRecord.kind},{label:'依赖版本',value:<Text size="mono">v{selectedRecord.version}</Text>},{label:'更新日期',value:selectedRecord.updated}]}/><Divider/>
    <Stack gap={2}><Text size="label">关于此项目</Text><Text size="small" tone="secondary">此记录用于预览项目界面，不会创建或删除电脑上的文件。</Text></Stack>
   </Stack>}
  </Dialog>
  {view==='components'&&<ComponentsPage openDialog={()=>setCreateOpen(true)} feedback={feedback} notice={notice}/>}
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
 const submit=(event:React.FormEvent)=>{event.preventDefault();const problem=validateName(name,records);if(problem){setError(problem);document.getElementById('project-name')?.focus();return;}onCreate({id:globalThis.crypto?.randomUUID?.()??`local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`,name:name.trim(),description:description.trim(),kind,status:'draft',updated:new Date().toISOString().slice(0,10),version:uiVersion});onOpenChange(false);};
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

function ComponentsPage({openDialog,feedback,notice}:{openDialog:()=>void;feedback:(text:string)=>void;notice:string}){
 const [label,setLabel]=useState('继续'),[variant,setVariant]=useState<ButtonVariant>('primary'),[disabled,setDisabled]=useState(false),[loading,setLoading]=useState(false);
 const [emptySelect,setEmptySelect]=useState(''),[overlayOpen,setOverlayOpen]=useState(false),[overlaySelect,setOverlaySelect]=useState('type-1');
 const [toggleOff,setToggleOff]=useState(false),[toggleOn,setToggleOn]=useState(true);
 const longOptions=Array.from({length:32},(_,index)=>({value:`type-${index+1}`,label:index===4?'用于检查超长项目类型名称、连续英文 LongProjectTypeWithoutBreaksAndMoreText 以及窗口边界的可读性':`项目类型 ${index+1}`,disabled:index===2}));
 return <Page><PageHeader title="组件实验室" description="调整参数，即时预览。所有页面都使用这里的同一份实现。" actions={<Badge>源码联动</Badge>}/><Stack gap={6}>
 {notice&&<Notice>{notice}</Notice>}
 <Panel title="Button / 通用按钮" description="用于普通交互；新建、保存、删除等业务动作统一通过 ActionButton。"><Stack gap={6}>
 <Inline gap={4} wrap><TextField label="文字" value={label} onChange={e=>setLabel(e.target.value)}/><SelectField label="外观" value={variant} onValueChange={v=>setVariant(v as ButtonVariant)} options={[{value:'primary',label:'主要操作'},{value:'secondary',label:'次要操作'},{value:'ghost',label:'轻量操作'},{value:'danger',label:'危险操作'}]}/><Inline><Text>禁用</Text><Toggle label="禁用按钮" checked={disabled} onCheckedChange={setDisabled}/></Inline><Inline><Text>加载中</Text><Toggle label="按钮加载中" checked={loading} onCheckedChange={setLoading}/></Inline></Inline>
 <Divider/><Inline gap={4} wrap><Button data-testid="preview-text" variant={variant} disabled={disabled} loading={loading} onClick={()=>feedback('预览按钮已触发；调用方负责业务逻辑。')}>{label||'按钮'}</Button><Button data-testid="preview-icon-text" variant={variant} icon="arrow" disabled={disabled} loading={loading}>{label||'按钮'}</Button><Button data-testid="preview-small" variant={variant} size="sm" disabled={disabled} loading={loading} onClick={()=>feedback('小尺寸按钮已触发。')}>{label||'按钮'}</Button><IconButton data-testid="preview-icon" label="图标按钮预览" icon="arrow" variant={variant} disabled={disabled} loading={loading}/><IconButton data-testid="preview-icon-small" label="小图标按钮预览" icon="arrow" size="sm" variant={variant} disabled={disabled} loading={loading}/><Text tone="muted" size="small">md / sm · 加载时保留尺寸</Text></Inline>
 <CodeBlock>{`<Button variant="${variant}" disabled={${disabled}} loading={${loading}}>\n  ${label||'按钮'}\n</Button>`}</CodeBlock>
 <div data-testid="button-boundaries"><Text size="small" tone="secondary">220px 容器 · 长文案与键盘焦点</Text><div className="lab-button-boundaries">
 <div><Button data-testid="boundary-chinese" loading={loading} title="保存当前工作区设置并继续处理所有未完成项目">保存当前工作区设置并继续处理所有未完成项目</Button></div>
 <div><Button data-testid="boundary-icon" icon="arrow" loading={loading} title="SaveAllWorkspacePreferencesAndContinueWithoutInterruption">SaveAllWorkspacePreferencesAndContinueWithoutInterruption</Button></div>
 <div><Button data-testid="boundary-mixed" loading={loading} title="导出 Mono UI 工作区配置 WorkspacePreferences"><strong>导出</strong> Mono UI 工作区配置 WorkspacePreferences</Button></div>
 <div><Button data-testid="boundary-text" treatment="text" icon="arrow" loading={loading} title="查看当前工作区的完整设置与历史记录">查看当前工作区的完整设置与历史记录</Button></div>
 <div><Button data-testid="boundary-full" fullWidth loading={loading}>继续</Button></div>
 </div></div></Stack></Panel>
 <div data-testid="button-states"><Panel title="按钮状态" description="鼠标悬停、按住或用 Tab 聚焦查看真实反馈。每一行使用相同的公共按钮。"><div className="lab-button-states">
 {(['primary','secondary','ghost','danger'] as const).map(value=><div className="lab-button-row" key={value}><Text tone="secondary">{({primary:'主要操作',secondary:'次要操作',ghost:'轻量操作',danger:'危险操作'})[value]}</Text><Button data-testid={`state-${value}`} variant={value}>继续</Button><Button variant={value} loading>继续</Button><Button variant={value} disabled>继续</Button><Button variant={value} icon="arrow">继续</Button><IconButton variant={value} icon="arrow" label={`${value} 图标按钮`}/></div>)}
 </div></Panel></div>
 <Panel title="浮层与长表单" description="页面与弹窗使用同一个选择器。Esc 先关闭菜单，再关闭弹窗；长表单只滚动内容。"><Inline gap={4} wrap><Button onClick={()=>setOverlayOpen(true)}>打开长表单</Button><SelectField label="长列表类型" value={overlaySelect} onValueChange={setOverlaySelect} options={longOptions}/></Inline></Panel>
 <Dialog open={overlayOpen} onOpenChange={setOverlayOpen} title="长表单与浮层" description="标题和操作区固定，菜单可以越过内容滚动区。" footer={<><ActionButton action="cancel" onClick={()=>setOverlayOpen(false)}/><ActionButton action="confirm" label="完成检查" onClick={()=>setOverlayOpen(false)}/></>}>
 <Stack gap={5}><TextField label="自动聚焦名称" placeholder="打开时自动聚焦这里" autoFocus/><SelectField label="表单类型" value={overlaySelect} onValueChange={setOverlaySelect} options={longOptions} description="第 3 项禁用，第 5 项包含长文本。"/>{Array.from({length:8},(_,index)=><TextField key={index} label={`补充信息 ${index+1}`} placeholder="用于检查滚动与焦点"/>)}<SelectField label="底部类型" value={overlaySelect} onValueChange={setOverlaySelect} options={longOptions}/></Stack>
 </Dialog>
 <div data-testid="field-states"><Panel title="字段状态" description="点击或用 Tab 聚焦；错误字段同时保留说明。只读内容可选择，禁用控件无法编辑。"><div className="lab-field-states">
 <TextField label="名称" placeholder="输入项目名称" description="可编辑的普通输入框。"/>
 <TextField label="错误名称" defaultValue="已有项目" description="名称应保持唯一。" error="这个名称已存在。" required/>
 <TextField label="禁用名称" defaultValue="暂不可编辑" disabled/>
 <TextField label="只读名称" value="Mono UI Studio" readOnly/>
 <TextArea label="项目说明" placeholder="输入一段说明" description="支持多行输入。"/>
 <TextArea label="错误说明" defaultValue="内容需要修改" description="请简要描述用途。" error="请补充项目用途。" required/>
 <TextArea label="禁用说明" defaultValue="暂不可编辑" disabled/>
 <TextArea label="只读说明" value="共享控件在所有页面使用同一份实现。" readOnly/>
 <SelectField label="默认类型" value={variant} onValueChange={v=>setVariant(v as ButtonVariant)} options={[{value:'primary',label:'主要操作'},{value:'secondary',label:'次要操作'},{value:'ghost',label:'轻量操作'},{value:'danger',label:'危险操作',disabled:true}]} description="危险操作项在此示例中禁用。"/>
 <SelectField label="错误类型" value="" onValueChange={()=>{}} options={[{value:'desktop',label:'桌面应用'}]} placeholder="请选择项目类型" description="选择一项以继续。" error="请选择类型。" required/>
 <SelectField label="禁用类型" value="desktop" onValueChange={()=>{}} options={[{value:'desktop',label:'桌面应用'}]} disabled/>
 <SelectField label="空值类型" value={emptySelect} onValueChange={setEmptySelect} options={[{value:'',label:'全部类型'},{value:'desktop',label:'桌面应用'},{value:'long',label:'用于验证菜单边界与换行策略的超长项目类型名称及说明文字'}]} placeholder="请选择类型"/>
 </div></Panel></div>
 <Panel title="ActionButton / 语义操作" description="操作类型控制默认图标、外观和标签；页面只传状态、文字与回调。"><Inline gap={3} wrap><ActionButton action="create" onClick={openDialog}/><ActionButton action="save" onClick={()=>feedback('保存操作示例：这里不修改任何业务数据。')}/><ActionButton action="cancel" onClick={()=>feedback('取消操作示例。')}/><ActionButton action="delete" onClick={()=>feedback('删除操作示例：实际删除需要确认弹窗。')}/><ActionButton action="save" loading/><ActionButton action="create" disabled/></Inline></Panel>
 <Panel title="语义配色" description="组件引用含义，而不是在页面中重复填写颜色。"><SwatchGrid items={[{name:'画布',token:'bg'},{name:'表面',token:'surface'},{name:'弱背景',token:'subtle'},{name:'分隔线',token:'border'},{name:'主要文字',token:'text'},{name:'辅助文字',token:'secondary'},{name:'主要操作',token:'primary'},{name:'成功状态',token:'positive'}]}/></Panel>
 <Panel title="状态与反馈"><Stack gap={4}><Inline gap={3} wrap><Badge>草稿</Badge><Badge tone="positive">进行中</Badge><Badge tone="accent">新能力</Badge><Badge tone="danger">需要处理</Badge><Button icon="layout" onClick={openDialog}>预览操作弹窗</Button></Inline><Inline gap={4} wrap><Text size="small" tone="secondary">开关状态</Text><Toggle label="可用关闭" checked={toggleOff} onCheckedChange={setToggleOff}/><Toggle label="可用开启" checked={toggleOn} onCheckedChange={setToggleOn}/><Toggle label="禁用关闭" checked={false} disabled onCheckedChange={()=>{}}/><Toggle label="禁用开启" checked disabled onCheckedChange={()=>{}}/></Inline></Stack></Panel>
 </Stack></Page>;
}
