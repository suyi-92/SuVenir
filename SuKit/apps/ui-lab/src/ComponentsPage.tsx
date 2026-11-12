import React,{useEffect,useLayoutEffect,useRef,useState} from 'react';
import {Collapsible,
 ActionButton,Badge,Button,CardGrid,Checkbox,CodeBlock,ContextMenu,DataTable,DetailHeader,DetailList,Dialog,Divider,DropdownMenu,EmptyState,Icon,IconButton,
 Inline,ItemIdentity,Notice,Page,PageHeader,Pagination,Panel,Progress,SearchField,SegmentedControl,SelectField,SettingRow,
 RadioGroup,Skeleton,Spinner,SplitView,Stack,SwatchGrid,TabBar,Text,TextArea,TextField,ThemeToggle,Toggle,Toolbar,Tooltip,uiVersion,useTheme,useToast,
 type ActionKind,type ButtonVariant,type CheckboxState,type Column,type DataTableSort,type IconName,type ThemeMode,
} from '@mono-ui/core';
import {initialRecords,sortProjectRecords,type ProjectRecord} from './model.mjs';
import {SimulatedTask} from './SimulatedTask.js';
import {NumericParameters,useNumericParameters} from './NumericParameters.js';
import {PopoverExamples,usePopoverExamples} from './PopoverExamples.js';
import {ComboboxExamples,useComboboxExamples} from './ComboboxExamples.js';
import {FoldingExamples,useFoldingExamples} from './FoldingExamples.js';
import {TabsExamples,useTabsExamples} from './TabsExamples.js';
import {ConfirmExamples} from './ConfirmExamples.js';
import {PathExamples,ResizableExamples,useResourceExamples} from './ResourceExamples.js';
import {TreeExamples,useTreeExamples} from './TreeExamples.js';
import {SimulatedContent,type ContentOutcome} from './SimulatedContent.js';
import {TaskLogExamples} from './TaskLogExamples.js';
import {labExampleTargets,labExampleDomId,type LabJumpRequest,type LabExampleId} from './showcase-registry.js';
import './showcase-catalog.css';

const sections=[['buttons','按钮'],['fields','输入与搜索'],['selection','选择与切换'],['feedback','状态与反馈'],['overlays','提示与浮层'],['display','文字与图标'],['layout','排列与分组'],['data','数据展示']] as const;
const variants=['primary','secondary','ghost','danger'] as const;
const variantNames={primary:'主要操作',secondary:'次要操作',ghost:'轻量操作',danger:'危险操作'};
const icons:IconName[]=['grid','layers','layout','columns','rows','grip','settings','search','plus','arrow','arrow-down','pause','chevron','check','close','sun','moon','monitor','folder','file','clock','code','trash','save','refresh','copy','download','info','link','sliders','more'];

function LabExample({id,children}:{id:LabExampleId;children:React.ReactNode}){
 return <div id={labExampleDomId(id)} className="lab-example" tabIndex={-1} role="region" aria-label={`${id} 示例定位`} data-showcase-example={id}>{children}</div>;
}
export interface ComponentsPageProps {
 feedback:(text:string)=>void;notice:string;jumpRequest?:LabJumpRequest|null;
 onJumpConsumed?:(requestId:number)=>void;onReturnToCatalog?:()=>void;onShowcase?:()=>void;
}
export function ComponentsPage({feedback,notice,jumpRequest,onJumpConsumed,onReturnToCatalog,onShowcase}:ComponentsPageProps){
 const {toast,dismiss}=useToast();
 const [category,setCategory]=useState<typeof sections[number][0]>(jumpRequest?.category??'buttons');
 const handledJump=useRef<number|null>(null),previousCategory=useRef<typeof category|null>(null);
 const [jumpIssue,setJumpIssue]=useState('');
 const categoryNav=useRef<HTMLDivElement>(null),demoToasts=useRef(new Set<string>());
 const showDemoToast:typeof toast=(...args)=>{
  const id=toast(...args);demoToasts.current.add(id);return id;
 };
 useEffect(()=>()=>{
  demoToasts.current.forEach(dismiss);demoToasts.current.clear();
 },[category,dismiss]);
 useLayoutEffect(()=>{
  const main=categoryNav.current?.closest('main'),categoryChanged=previousCategory.current!==category;
  previousCategory.current=category;
  if(jumpRequest&&handledJump.current!==jumpRequest.requestId){
   if(category!==jumpRequest.category){
    setCategory(jumpRequest.category);feedback('');
    setDialogOpen(false);setSideOpen(false);setOverlayOpen(false);setContextDetail(false);
    return;
   }
   const known=Object.prototype.hasOwnProperty.call(labExampleTargets,jumpRequest.exampleId)&&labExampleTargets[jumpRequest.exampleId as LabExampleId]===category;
   const focusTarget=known?document.getElementById(labExampleDomId(jumpRequest.exampleId)):null;
   if(focusTarget&&main){
    focusTarget.focus({preventScroll:true});
    const top=main.scrollTop+focusTarget.getBoundingClientRect().top-main.getBoundingClientRect().top-(categoryNav.current?.offsetHeight??0)-20;
    main.scrollTo({top:Math.max(0,top),behavior:'instant'});setJumpIssue('');
   }else{
    main?.scrollTo({top:0,behavior:'instant'});setJumpIssue('暂时找不到这个示例，请使用组件分类或返回图鉴重新选择。');
    categoryNav.current?.focus({preventScroll:true});
   }
   handledJump.current=jumpRequest.requestId;onJumpConsumed?.(jumpRequest.requestId);
  }else if(categoryChanged){
   // Ordinary category navigation retains the existing top-of-content behavior.
   main?.scrollTo({top:0,behavior:'instant'});
  }
 },[category,jumpRequest,feedback,onJumpConsumed]);
 const [progressValue,setProgressValue]=useState('35'),[progressUnknown,setProgressUnknown]=useState(false);
 const numericParameters=useNumericParameters();
 const popoverExamples=usePopoverExamples();
 const comboboxExamples=useComboboxExamples();
 const foldingExamples=useFoldingExamples();
 const tabsExamples=useTabsExamples();
 const resourceExamples=useResourceExamples();
 const treeExamples=useTreeExamples();
 const [contentOutcome,setContentOutcome]=useState<ContentOutcome>('success');
 const [dismissibleNoticeOpen,setDismissibleNoticeOpen]=useState(false),noticeTrigger=useRef<HTMLButtonElement>(null);
 const [label,setLabel]=useState('继续'),[variant,setVariant]=useState<ButtonVariant>('primary');
 const [disabled,setDisabled]=useState(false),[loading,setLoading]=useState(false);
 const [query,setQuery]=useState(''),[emptySelect,setEmptySelect]=useState('');
 const [toggleOff,setToggleOff]=useState(false),[toggleOn,setToggleOn]=useState(true);
 const [segment,setSegment]=useState('list'),[tab,setTab]=useState<'overview'|'activity'|'archive'>('overview');
 const [dialogOpen,setDialogOpen]=useState(false),[sideOpen,setSideOpen]=useState(false);
 const [overlayOpen,setOverlayOpen]=useState(false),[overlaySelect,setOverlaySelect]=useState('type-1');
 const [selected,setSelected]=useState(initialRecords[0]!.id);
 const [tableSort,setTableSort]=useState<DataTableSort|null>(null);
 const [examplePage,setExamplePage]=useState(1),[examplePageSize,setExamplePageSize]=useState(10);
 const [showDetail,setShowDetail]=useState(true);
 const [checkbox,setCheckbox]=useState<CheckboxState>(false),[checkboxLabel,setCheckboxLabel]=useState('包含项目说明');
 const [checkboxDisabled,setCheckboxDisabled]=useState(false),[checkOff,setCheckOff]=useState<CheckboxState>(false),[checkOn,setCheckOn]=useState<CheckboxState>(true),[checkMixed,setCheckMixed]=useState<CheckboxState>('indeterminate');
 const [radioValue,setRadioValue]=useState('summary'),[radioDisabled,setRadioDisabled]=useState(false);
 const [exampleTitle,setExampleTitle]=useState('选择控件示例'),[exampleMode,setExampleMode]=useState(''),[exampleError,setExampleError]=useState(''),[exampleResult,setExampleResult]=useState('');
 const [tooltipSide,setTooltipSide]=useState<'top'|'right'|'bottom'|'left'>('top'),[tooltipDelay,setTooltipDelay]=useState('500');
 const [menuDisabled,setMenuDisabled]=useState(false),[menuResult,setMenuResult]=useState('尚未执行菜单动作。');
 const [contextDisabled,setContextDisabled]=useState(false),[contextDetail,setContextDetail]=useState(false);
 const menuItems=[
  {id:'view',label:'打开示例弹窗',icon:'arrow' as const,onSelect:()=>setDialogOpen(true)},
  {id:'copy',action:'copy' as const,onSelect:()=>setMenuResult('复制动作示例已触发；此示例不写剪贴板。')},
  {id:'long',label:'查看包含较长中文名称与完整补充说明的项目操作示例',onSelect:()=>setMenuResult('长中文菜单项已执行。')},
  {id:'disabled',label:'暂不可用的操作（禁用项）',disabled:true,onSelect:()=>setMenuResult('不应执行禁用项。')},
  {id:'separator',type:'separator' as const},
  {id:'delete',action:'delete' as const,onSelect:()=>setMenuResult('删除动作仅作示例；真实列表会先确认。')},
 ];
 const {mode,setMode}=useTheme();
 const longOptions=Array.from({length:32},(_,index)=>({value:`type-${index+1}`,label:index===4?'用于检查超长项目类型名称、连续英文 LongProjectTypeWithoutBreaksAndMoreText 以及窗口边界的可读性':`项目类型 ${index+1}`,disabled:index===2}));
 const columns:Column<ProjectRecord>[]=[
  {key:'name',heading:'名称与说明',sortable:true,cell:row=><ItemIdentity title={row.name} description={row.description} onOpen={()=>setSelected(row.id)}/>},
  {key:'status',heading:'状态',width:100,cell:row=><Badge tone={row.status==='active'?'positive':'neutral'}>{row.status==='active'?'进行中':'草稿'}</Badge>},
  {key:'updated',heading:'更新日期',sortable:true,width:140,cell:row=><Text size="small" tone="secondary">{row.updated}</Text>},
  {key:'action',heading:'',width:64,cell:row=><IconButton icon="arrow" label={`选择示例 ${row.name}`} onClick={()=>setSelected(row.id)}/>},
 ];
 const selectedRecord=initialRecords.find(row=>row.id===selected)!;
 const previewProps={variant,disabled,loading};
 const changeCategory=(id:typeof category)=>{
  if(id===category)return;
  setCategory(id);feedback('');
  setDialogOpen(false);setSideOpen(false);setOverlayOpen(false);setContextDetail(false);
 };
 return <Page>
  <PageHeader title="组件实验室" description="按组件查看外观、状态和交互，所有示例直接使用共享实现。" actions={<Inline gap={3} wrap>{onShowcase&&<Button icon="grid" onClick={onShowcase}>查看全部组件效果</Button>}{onReturnToCatalog&&<Button onClick={onReturnToCatalog}>返回全组件图鉴</Button>}<Badge>源码联动</Badge></Inline>}/>
  <div ref={categoryNav} className="lab-component-index" tabIndex={-1}>
   <TabBar label="组件分类" value={category} onValueChange={changeCategory} items={sections.map(([value,label])=>({value,label}))}/>
  </div>
  <div id="lab-category-content" role="region" aria-label={sections.find(([id])=>id===category)![1]}>
  <Stack gap={8}>
   {jumpIssue&&<Notice tone="warning">{jumpIssue}</Notice>}
   {notice&&<Notice>{notice}</Notice>}
   {category==='buttons'&&<section id="lab-buttons" className="lab-section" aria-label="按钮示例">
    <Stack gap={5}>
     <LabExample id="buttons"><Panel title="Button / 通用按钮" description="先调整参数，再按尺寸比较文字、图文和图标按钮。">
      <Stack gap={6}>
       <div className="lab-button-controls">
        <TextField label="文字" value={label} onChange={event=>setLabel(event.target.value)}/>
        <SelectField label="外观" value={variant} onValueChange={value=>setVariant(value as ButtonVariant)} options={variants.map(value=>({value,label:variantNames[value]}))}/>
        <div className="lab-control-toggle"><Text>禁用</Text><div><Toggle label="禁用按钮" checked={disabled} onCheckedChange={setDisabled}/></div></div>
        <div className="lab-control-toggle"><Text>加载中</Text><div><Toggle label="按钮加载中" checked={loading} onCheckedChange={setLoading}/></div></div>
       </div>
       <Divider/>
       <div className="lab-size-comparison" data-testid="button-size-comparison">
        <div className="lab-size-row lab-matrix-heading"><Text size="small">尺寸</Text><Text size="small">文字</Text><Text size="small">图标与文字</Text><Text size="small">图标</Text></div>
        <div className="lab-size-row"><Text size="mono">md</Text><div><Button data-testid="preview-text" {...previewProps} onClick={()=>feedback('预览按钮已触发；调用方负责业务逻辑。')}>{label||'按钮'}</Button></div><div><Button data-testid="preview-icon-text" icon="arrow" {...previewProps}>{label||'按钮'}</Button></div><div><IconButton data-testid="preview-icon" label="图标按钮预览" icon="arrow" {...previewProps}/></div></div>
        <div className="lab-size-row"><Text size="mono">sm</Text><div><Button data-testid="preview-small" size="sm" {...previewProps} onClick={()=>feedback('小尺寸按钮已触发。')}>{label||'按钮'}</Button></div><div><Button data-testid="preview-small-icon-text" size="sm" icon="arrow" {...previewProps}>{label||'按钮'}</Button></div><div><IconButton data-testid="preview-icon-small" label="小图标按钮预览" size="sm" icon="arrow" {...previewProps}/></div></div>
       </div>
       <div className="lab-code-example"><Collapsible keepMounted title={"查看调用方式"}><CodeBlock>{`<Button variant="${variant}" disabled={${disabled}} loading={${loading}}>\n  ${label||'按钮'}\n</Button>`}</CodeBlock></Collapsible></div>
      </Stack>
     </Panel></LabExample>
     <div data-testid="button-states"><Panel title="按钮状态" description="按列比较普通、加载、禁用、图文与图标形态；Tab 可以查看焦点。">
      <div className="lab-button-states">
       <div className="lab-button-row lab-matrix-heading"><Text size="small">外观</Text>{['普通','加载','禁用','图文','图标'].map(text=><Text key={text} size="small">{text}</Text>)}</div>
       {variants.map(value=><div className="lab-button-row" key={value}><Text tone="secondary" size="small">{variantNames[value]}</Text><Button data-testid={`state-${value}`} variant={value}>继续</Button><Button variant={value} loading>继续</Button><Button variant={value} disabled>继续</Button><Button variant={value} icon="arrow">继续</Button><IconButton variant={value} icon="arrow" label={`${value} 图标按钮`}/></div>)}
      </div>
     </Panel></div>
     <LabExample id="actions"><Panel title="ActionButton / 语义操作" description="七种已登记操作，共用按钮实现。示例只反馈结果，不修改项目数据。">
      <div className="lab-action-grid">{(['create','save','delete','cancel','confirm','refresh','copy'] as ActionKind[]).map(action=><div key={action}><Text size="mono" tone="muted">{action}</Text><div><ActionButton action={action} onClick={()=>feedback(`${action} 操作示例已触发。`)}/></div></div>)}</div>
     </Panel></LabExample>
     <Panel title="长文案与宽度边界" description="每个容器宽 220px；只省略文字，图标和键盘焦点完整保留。">
      <div data-testid="button-boundaries" className="lab-button-boundaries">
       <div><Text size="small" tone="secondary">中文</Text><div><Button data-testid="boundary-chinese" loading={loading} title="保存当前工作区设置并继续处理所有未完成项目">保存当前工作区设置并继续处理所有未完成项目</Button></div></div>
       <div><Text size="small" tone="secondary">英文与图标</Text><div><Button data-testid="boundary-icon" icon="arrow" loading={loading} title="SaveAllWorkspacePreferencesAndContinueWithoutInterruption">SaveAllWorkspacePreferencesAndContinueWithoutInterruption</Button></div></div>
       <div><Text size="small" tone="secondary">React 内容</Text><div><Button data-testid="boundary-mixed" loading={loading} title="导出 SuKit 工作区配置 WorkspacePreferences"><strong>导出</strong> SuKit 工作区配置 WorkspacePreferences</Button></div></div>
       <div><Text size="small" tone="secondary">文字形态</Text><div><Button data-testid="boundary-text" treatment="text" icon="arrow" loading={loading} title="查看当前工作区的完整设置与历史记录">查看当前工作区的完整设置与历史记录</Button></div></div>
       <div><Text size="small" tone="secondary">占满容器</Text><div><Button data-testid="boundary-full" fullWidth loading={loading}>继续</Button></div></div>
      </div>
     </Panel>
    </Stack>
   </section>}
   {category==='fields'&&<section id="lab-fields" className="lab-section" aria-label="输入与搜索示例">
    <div data-testid="field-states"><Stack gap={5}>
     <LabExample id="numeric"><NumericParameters state={numericParameters}/></LabExample>
     <LabExample id="combobox"><ComboboxExamples state={comboboxExamples}/></LabExample>
     <LabExample id="path"><PathExamples state={resourceExamples}/></LabExample>
     <LabExample id="textfield"><Panel title="TextField / 单行输入" description="标签文字可聚焦输入；点击标签旁或字段外的空白可退出焦点。">
      <div className="lab-field-states">
       <TextField label="名称" placeholder="输入项目名称" description="可编辑的普通输入框。"/>
       <TextField label="错误名称" defaultValue="已有项目" description="名称应保持唯一。" error="这个名称已存在。" required/>
       <TextField label="禁用名称" defaultValue="暂不可编辑" disabled/>
       <TextField label="只读名称" value="SuKit" readOnly/>
      </div>
     </Panel></LabExample>
     <LabExample id="textarea"><Panel title="TextArea / 多行输入" description="默认、错误、禁用与只读独立排列，说明和错误都保留。">
      <div className="lab-field-states">
       <TextArea label="项目说明" placeholder="输入一段说明" description="支持多行输入。"/>
       <TextArea label="错误说明" defaultValue="内容需要修改" description="请简要描述用途。" error="请补充项目用途。" required/>
       <TextArea label="禁用说明" defaultValue="暂不可编辑" disabled/>
       <TextArea label="只读说明" value="共享控件在所有页面使用同一份实现。" readOnly/>
      </div>
     </Panel></LabExample>
     <LabExample id="search"><Panel title="SearchField / 搜索" description="输入后显示清除按钮；清除后回到搜索框，点击外侧空白退出焦点。">
      <div className="lab-search-example"><Toolbar><SearchField label="搜索示例" value={query} onValueChange={setQuery} placeholder="输入搜索内容…" shortcut="Ctrl K"/></Toolbar><Text size="small" tone="secondary">{query?`当前输入：${query}`:'支持受控输入与一键清除。'}</Text></div>
     </Panel></LabExample>
    </Stack></div>
   </section>}
   {category==='selection'&&<section id="lab-selection" className="lab-section" aria-label="选择与切换示例">
    <Stack gap={5}>
     <div data-testid="checkbox-examples"><LabExample id="checkbox"><Panel title="Checkbox / 复选框" description="受控 checked 支持 false、true 和 indeterminate。标签与 Space 均可操作，半选所代表的集合由调用方决定。"><Stack gap={5}>
      <div className="lab-field-states"><TextField label="复选框标签" value={checkboxLabel} onChange={event=>setCheckboxLabel(event.target.value)}/><SelectField label="checked 参数" value={String(checkbox)} onValueChange={value=>setCheckbox(value==='indeterminate'?'indeterminate':value==='true')} options={[{value:'false',label:'未选 false'},{value:'true',label:'选中 true'},{value:'indeterminate',label:'半选 indeterminate'}]}/></div>
      <Checkbox label="禁用预览复选框" checked={checkboxDisabled} onCheckedChange={value=>setCheckboxDisabled(value===true)}/>
      <Checkbox label={checkboxLabel||'包含项目说明'} checked={checkbox} onCheckedChange={setCheckbox} disabled={checkboxDisabled} description="只修改实验室状态，不写入项目记录。"/>
      <Divider/>
      <div className="lab-field-states" data-testid="checkbox-states">
       <Checkbox label="未选示例" checked={checkOff} onCheckedChange={setCheckOff}/><Checkbox label="选中示例" checked={checkOn} onCheckedChange={setCheckOn}/>
       <Checkbox label="半选示例" checked={checkMixed} onCheckedChange={setCheckMixed} description="点击半选后请求选中。"/><Checkbox label="错误复选框" checked={false} onCheckedChange={()=>{}} required description="示例说明与错误同时关联。" error="请先确认此项。"/>
       <Checkbox label="禁用未选" checked={false} disabled onCheckedChange={()=>{}}/><Checkbox label="禁用选中" checked disabled onCheckedChange={()=>{}}/>
       <Checkbox label="禁用半选" checked="indeterminate" disabled onCheckedChange={()=>{}}/>
      </div>
      <div className="lab-code-example"><Collapsible keepMounted title={"查看 Checkbox 调用方式"}><CodeBlock>{`const [checked, setChecked] = useState<CheckboxState>(false);\n<Checkbox label="包含项目说明" checked={checked}\n  onCheckedChange={setChecked} description="可点击标签或按 Space。"\n  name="includeDescription" value="yes" />`}</CodeBlock></Collapsible></div>
     </Stack></Panel></LabExample></div>
     <div data-testid="radio-examples"><LabExample id="radio"><Panel title="RadioGroup / 单选组" description="纵向单选，方向键移动并选择，跳过禁用项。组标签与每个选项标签分别关联。"><Stack gap={5}>
      <div className="lab-field-states">
       <RadioGroup label="内容展示（参数示例）" value={radioValue} onValueChange={setRadioValue} disabled={radioDisabled} description="选项可附带说明，长中文自然换行。" options={[
        {value:'summary',label:'摘要',description:'简要说明当前内容。'},
        {value:'locked',label:'完整报告（暂不可用）',description:'此项用于验证单项禁用。',disabled:true},
        {value:'detail',label:'展示每一项的完整名称与补充说明，以便在较窄窗口中核对较长的中文内容',description:'这里只演示换行与键盘选择，不改变应用的列表设置。'},
       ]}/>
       <Stack gap={4}><SelectField label="value 参数" value={radioValue} onValueChange={setRadioValue} options={[{value:'summary',label:'summary · 摘要'},{value:'detail',label:'detail · 完整说明'}]}/><Checkbox label="禁用整个单选组" checked={radioDisabled} onCheckedChange={value=>setRadioDisabled(value===true)}/><RadioGroup label="禁用组对照" value="summary" onValueChange={()=>{}} disabled options={[{value:'summary',label:'已选选项'},{value:'detail',label:'未选选项'}]}/></Stack>
      </div>
      <div className="lab-code-example"><Collapsible keepMounted title={"查看 RadioGroup 调用方式"}><CodeBlock>{`<RadioGroup label="展示方式" value={mode} onValueChange={setMode}\n  name="displayMode" required description="仅用于此示例。"\n  options={[\n    {value: 'summary', label: '摘要', description: '显示简要说明。'},\n    {value: 'detail', label: '完整说明'},\n    {value: 'locked', label: '暂不可用', disabled: true},\n  ]} />`}</CodeBlock></Collapsible></div>
     </Stack></Panel></LabExample></div>
     <div data-testid="selection-form"><Panel title="设置式表单 / 仅作组合示例" description="与 TextField、说明和错误提示一起使用。提交只显示表单值，不保存设置或项目数据。">
      <form onSubmit={event=>{event.preventDefault();if(!exampleMode){setExampleError('请选择示例展示方式。');event.currentTarget.querySelector<HTMLButtonElement>('[role="radio"]:not(:disabled)')?.focus();return;}setExampleError('');setExampleResult(JSON.stringify(Object.fromEntries(new FormData(event.currentTarget))));}} noValidate><Stack gap={5}>
       <TextField label="示例标题" name="title" value={exampleTitle} onChange={event=>setExampleTitle(event.target.value)} description="此标题仅在当前实验室会话中使用。"/>
       <RadioGroup label="示例展示方式" name="display" value={exampleMode} onValueChange={value=>{setExampleMode(value);setExampleError('');}} required description="先直接提交可查看错误状态，再选择一项。" error={exampleError} options={[{value:'summary',label:'只显示摘要',description:'适合快速查看。'},{value:'detail',label:'显示完整名称和详细说明',description:'保留长内容以验证表单组合与对齐。'}]}/>
       <Inline><ActionButton action="confirm" label="提交示例" type="submit"/><Button onClick={()=>{setExampleTitle('选择控件示例');setExampleMode('');setExampleError('');setExampleResult('');}}>重置示例</Button></Inline>
       {exampleResult&&<Text size="mono">{exampleResult}</Text>}
      </Stack></form>
     </Panel></div>
     <LabExample id="select"><Panel title="SelectField / 下拉选择" description="检查占位、禁用、错误、空值和长选项。Esc 返回触发器；点击外侧空白关闭并退出高亮。">
      <div className="lab-field-states">
       <SelectField label="默认类型" value={variant} onValueChange={value=>setVariant(value as ButtonVariant)} options={[{value:'primary',label:'主要操作'},{value:'secondary',label:'次要操作'},{value:'ghost',label:'轻量操作'},{value:'danger',label:'危险操作',disabled:true}]} description="危险操作项在此示例中禁用。"/>
       <SelectField label="错误类型" value="" onValueChange={()=>{}} options={[{value:'desktop',label:'桌面应用'}]} placeholder="请选择项目类型" description="选择一项以继续。" error="请选择类型。" required/>
       <SelectField label="禁用类型" value="desktop" onValueChange={()=>{}} options={[{value:'desktop',label:'桌面应用'}]} disabled/>
       <SelectField label="空值类型" value={emptySelect} onValueChange={setEmptySelect} options={[{value:'',label:'全部类型'},{value:'desktop',label:'桌面应用'},{value:'long',label:'用于验证菜单边界与换行策略的超长项目类型名称及说明文字'}]} placeholder="请选择类型"/>
      </div>
     </Panel></LabExample>
     <LabExample id="toggle"><Panel title="Toggle / 开关" description="对照可用与禁用的开关状态，Space 切换，Tab 查看焦点。">
      <div className="lab-toggle-grid">
       <SettingRow appearance="standalone" label="可用关闭"><Toggle label="可用关闭" checked={toggleOff} onCheckedChange={setToggleOff}/></SettingRow>
       <SettingRow appearance="standalone" label="可用开启"><Toggle label="可用开启" checked={toggleOn} onCheckedChange={setToggleOn}/></SettingRow>
       <SettingRow appearance="standalone" label="禁用关闭"><Toggle label="禁用关闭" checked={false} disabled onCheckedChange={()=>{}}/></SettingRow>
       <SettingRow appearance="standalone" label="禁用开启"><Toggle label="禁用开启" checked disabled onCheckedChange={()=>{}}/></SettingRow>
      </div>
     </Panel></LabExample>
     <LabExample id="segmented"><Panel title="SegmentedControl / 分段选择"><Stack gap={5}>
      <SettingRow label="界面主题" description="立即应用到整个程序，明暗颜色平滑过渡。"><Inline gap={3}><SegmentedControl<ThemeMode> label="界面主题" value={mode} onValueChange={setMode} options={[{value:'light',label:'明亮',icon:'sun'},{value:'dark',label:'黑夜',icon:'moon'},{value:'system',label:'系统',icon:'monitor'}]}/><ThemeToggle/></Inline></SettingRow>
      <SettingRow label="视图选项" description="图标与文字的选中反馈。"><SegmentedControl label="视图选项" value={segment} onValueChange={setSegment} options={[{value:'list',label:'列表',icon:'layers'},{value:'grid',label:'网格',icon:'grid'}]}/></SettingRow>
     </Stack></Panel></LabExample>
     <LabExample id="tabbar"><Panel title="TabBar / 页签导航" description="带计数的页签，共用按钮与键盘焦点。"><Stack gap={4}><TabBar<'overview'|'activity'|'archive'> label="页签示例" value={tab} onValueChange={setTab} items={[{value:'overview',label:'概览',count:7},{value:'activity',label:'记录',count:2},{value:'archive',label:'已归档'}]}/><Text tone="secondary">当前：{({overview:'概览',activity:'记录',archive:'已归档'})[tab]}</Text></Stack></Panel></LabExample>
    </Stack>
   </section>}
   {category==='feedback'&&<section id="lab-feedback" className="lab-section" aria-label="状态与反馈示例">
    <Stack gap={5}>
     <LabExample id="skeleton"><Panel title="Skeleton / 加载占位" description="文本、列表与内容块的真实装饰占位；加载生命周期在下方可交互体验。"><Stack gap={4}><Skeleton variant="text" lines={2}/><Skeleton variant="list" lines={2}/><Skeleton variant="block" size="sm"/></Stack></Panel><SimulatedContent outcome={contentOutcome} onOutcomeChange={setContentOutcome}/></LabExample>
     <SimulatedTask/>
     <LabExample id="tasks"><TaskLogExamples/></LabExample>
     <LabExample id="spinner"><Panel title="Spinner / 内容加载" description="与按钮使用相同图形；独立加载必须提供说明，按钮内部与下列静态尺寸对照只作装饰。"><Inline gap={6} wrap><Inline gap={3}><Spinner size="sm" decorative/><Text size="small">小 · 12px</Text></Inline><Inline gap={3}><Spinner decorative/><Text size="small">默认 · 16px</Text></Inline><Inline gap={3}><Spinner size="lg" decorative/><Text size="small">大 · 24px</Text></Inline></Inline></Panel></LabExample>
     <LabExample id="progress"><Panel title="Progress / 受控进度" description="有限数值限制在 0 到 max；未知或非有限值不显示百分比，无效 max 使用 100。"><Stack gap={4}><Inline gap={3} wrap><TextField label="示例进度值" type="number" value={progressValue} onChange={event=>setProgressValue(event.target.value)}/><Checkbox label="进度未知" checked={progressUnknown} onCheckedChange={value=>setProgressUnknown(value===true)}/></Inline><Progress label="受控示例进度" value={progressUnknown||progressValue===''?null:Number(progressValue)} description="可以输入负数或超过 100 的值观察边界。"/><Progress label="尚未开始" value={0}/><Progress label="已经完成" value={100}/></Stack></Panel></LabExample>
     <LabExample id="toast"><Panel title="Toast / 短消息" description="最多显示 3 条；活动中的相同消息合并且不延长计时。悬停、聚焦和窗口失焦时暂停，按 F8 进入通知。"><Inline gap={3} wrap><Button onClick={()=>showDemoToast('这是共享 Toast 的短消息。')}>发送示例通知</Button><Button onClick={()=>{for(let index=1;index<=4;index++)showDemoToast(`连续通知 ${index}：仅用于展示数量限制。`);}}>连续发送四条</Button><Button onClick={()=>showDemoToast('包含较长中文名称与完整说明的短消息会自然换行，不遮挡窗口之外的内容。',{tone:'positive'})}>发送长中文通知</Button></Inline></Panel></LabExample>
     <LabExample id="badge"><Panel title="Badge / 状态标签"><Inline gap={3} wrap><Badge>草稿</Badge><Badge tone="positive">进行中</Badge><Badge tone="accent">新能力</Badge><Badge tone="danger">需要处理</Badge></Inline></Panel></LabExample>
     <LabExample id="notice"><Panel title="Notice / 页面提示" description="持续展示在页面内，保留原因与下一步；短时通知使用 Toast。先体验手动关闭，再查看下方静态语义颜色示例。"><Stack gap={3}>
      <Inline><Button ref={noticeTrigger} onClick={()=>setDismissibleNoticeOpen(true)}>显示可关闭 Notice</Button></Inline>
      {dismissibleNoticeOpen&&<Notice tone="info" title="手动关闭示例" dismissLabel="关闭 Notice 示例" onDismiss={()=>{setDismissibleNoticeOpen(false);noticeTrigger.current?.focus();}}>这条页面提示没有自动关闭计时，点击右侧 × 后才会关闭；关闭后可再次点击上方按钮显示。</Notice>}
      <Notice announce={false} title="普通提示">内容仅保存在当前设备。</Notice>
      <Notice announce={false} tone="info" title="有新的说明">可以在设置中调整列表显示偏好。</Notice>
      <Notice announce={false} tone="positive" title="保存成功">设置已成功写入本地，重新打开后仍会保留。</Notice>
      <Notice announce={false} tone="warning" title="还有未保存的更改">离开前请确认当前希望保留的设置。</Notice>
      <Notice announce={false} tone="danger" title="保存失败">当前设置仍已应用，请检查存储状态后重试。</Notice>
      <div className="lab-code-example"><Collapsible keepMounted title={"查看 Notice 调用方式"}><CodeBlock>{`const [visible, setVisible] = useState(false);\n<Button onClick={() => setVisible(true)}>显示提示</Button>\n{visible && <Notice title="本地数据说明"\n  onDismiss={() => setVisible(false)}>\n  项目记录只保存在当前设备，不会自动同步。\n</Notice>}\n// 调用方维护可见状态与关闭后的焦点；Notice 没有自动关闭计时。`}</CodeBlock></Collapsible></div>
     </Stack></Panel></LabExample>
     <LabExample id="empty"><Panel title="EmptyState / 空状态" description="空内容使用简短说明和明确操作，不替换整个页面骨架。"><EmptyState title="暂无内容" description="创建第一项内容，或调整搜索与筛选条件。" action={<ActionButton action="create" label="新建示例" onClick={()=>feedback('空状态操作已触发；未创建项目数据。')}/>}/></Panel></LabExample>
    </Stack>
   </section>}
   {category==='overlays'&&<section id="lab-overlays" className="lab-section" aria-label="弹层示例">
    <Stack gap={5}>
    <LabExample id="confirm"><ConfirmExamples/></LabExample>
    <LabExample id="popover"><PopoverExamples state={popoverExamples}/></LabExample>
    <div data-testid="tooltip-examples"><LabExample id="tooltip"><Panel title="Tooltip / 说明提示" description="悬停延迟、键盘聚焦即显示，Esc 关闭。只补充说明，可访问名称始终在触发器上；必读信息和错误保持可见。"><Stack gap={5}>
     <div className="lab-field-states"><SelectField label="提示位置" value={tooltipSide} onValueChange={value=>setTooltipSide(value as typeof tooltipSide)} options={['top','right','bottom','left'].map(value=>({value,label:value}))}/><SelectField label="提示延迟" value={tooltipDelay} onValueChange={setTooltipDelay} options={[{value:'500',label:'500 ms（默认）'},{value:'800',label:'800 ms'}]}/></div>
     <Inline gap={4} wrap><Tooltip content="仅演示说明；此按钮不修改项目。" side={tooltipSide} delayDuration={Number(tooltipDelay)}><IconButton icon="info" label="查看提示示例" onClick={()=>setMenuResult('提示图标点击一次。')}/></Tooltip><Tooltip content="键盘聚焦后立即显示，按 Esc 关闭。" side="bottom"><Button>键盘提示示例</Button></Tooltip><Tooltip content="禁用按钮不会获得键盘焦点。"><IconButton icon="info" label="禁用提示按钮" disabled/></Tooltip><Text size="small" tone="secondary">Tab 可检查焦点，指针离开后提示关闭。</Text></Inline>
     <div className="lab-code-example"><Collapsible keepMounted title={"查看 Tooltip 调用方式"}><CodeBlock>{`// 应用根部：<TooltipProvider delayDuration={500}>{children}</TooltipProvider>\n<Tooltip content="项目操作说明" side="top">\n  <IconButton icon="info" label="查看说明" onClick={showInfo} />\n</Tooltip>`}</CodeBlock></Collapsible></div>
    </Stack></Panel></LabExample></div>
    <div data-testid="dropdown-examples"><LabExample id="dropdown"><Panel title="DropdownMenu / 操作菜单" description="执行动作，不表示选择值。方向键、Home/End、Enter/Space 与 Esc 使用菜单语义，禁用项跳过。复制和删除复用语义动作登记。"><Stack gap={5}>
     <Checkbox label="禁用菜单触发器" checked={menuDisabled} onCheckedChange={value=>setMenuDisabled(value===true)}/>
     <Inline gap={4} wrap><DropdownMenu align="start" trigger={<Button icon="more" disabled={menuDisabled}>示例操作菜单</Button>} items={menuItems}/><DropdownMenu trigger={<IconButton icon="more" label="图标操作菜单示例" disabled={menuDisabled}/>} tooltip="与菜单共用触发器，打开菜单后提示关闭" items={menuItems}/><DropdownMenu trigger={<Button disabled>禁用菜单对照</Button>} items={menuItems}/></Inline>
     <Text size="small" tone="secondary">{menuResult}</Text>
     <div className="lab-code-example"><Collapsible keepMounted title={"查看 DropdownMenu 调用方式"}><CodeBlock>{`<DropdownMenu trigger={<IconButton icon="more" label="更多操作" />}\n  tooltip="查看、复制或删除" items={[\n    {id:'view', label:'查看详情', icon:'arrow', onSelect:openDetails},\n    {id:'copy', action:'copy', label:'复制项目名称', onSelect:copyName},\n    {id:'line', type:'separator'},\n    {id:'delete', action:'delete', onSelect:openDeleteConfirmation},\n  ]} />`}</CodeBlock></Collapsible></div>
    </Stack></Panel></LabExample></div>
    <div data-testid="context-examples"><LabExample id="context"><Panel title="ContextMenu / 右键菜单" description="右键区域或聚焦后按 Shift+F10 / 菜单键。与普通操作菜单共享动作配置和视觉；输入框保留原生右键操作。"><Stack gap={5}>
     <Checkbox label="禁用右键区域" checked={contextDisabled} onCheckedChange={value=>setContextDisabled(value===true)}/>
     <ContextMenu label="实验室右键操作" disabled={contextDisabled} items={menuItems} trigger={<div className="lab-context-region" aria-label="右键操作示例区域"><Stack gap={3}><Text>在这里右键，或 Tab 聚焦后使用菜单键</Text><Text size="small" tone="secondary">包含图标、长中文、禁用项、分隔线和危险动作。普通点击不执行菜单动作。</Text><TextField label="保留原生右键的输入框" placeholder="试试复制、粘贴和选择文字"/></Stack></div>}/>
     <Text size="small" tone="secondary">最近操作：{menuResult}</Text>
     <div className="lab-code-example"><Collapsible keepMounted title={"查看 ContextMenu 调用方式"}><CodeBlock>{`const items: MenuItem[] = projectActions(project);\n// 同一份 items 同时传给 DropdownMenu 与 ContextMenu\n<ContextMenu label={project.name + '的操作'} items={items}\n  trigger={<div tabIndex={0}>右键或 Shift+F10 打开</div>} />\n\n<DataTable rows={projects} columns={columns} getKey={row => row.id}\n  renderRow={(row, element) => (\n    <ContextMenu label={row.name + '的操作'}\n      trigger={element} items={actions.get(row.id)!} />\n  )} />`}</CodeBlock></Collapsible></div>
    </Stack></Panel></LabExample></div>
    <LabExample id="dialog"><Panel title="Dialog / 弹窗与侧层" description="弹窗、侧层及菜单使用轻量进入与退出动效，保留初始焦点、Esc 和焦点返回。"><Stack gap={5}>
     <Inline gap={3} wrap><Button onClick={()=>setDialogOpen(true)}>打开弹窗</Button><Button onClick={()=>setSideOpen(true)}>打开侧层</Button><Button onClick={()=>setOverlayOpen(true)}>打开长表单</Button></Inline>
     <SelectField label="长列表类型" value={overlaySelect} onValueChange={setOverlaySelect} options={longOptions}/>
    </Stack></Panel></LabExample>
    </Stack>
    <Dialog open={dialogOpen} onOpenChange={setDialogOpen} title="操作弹窗" description="检查输入、下拉、弹窗内菜单和关闭后的焦点返回。" footer={<><ActionButton action="cancel" onClick={()=>setDialogOpen(false)}/><ActionButton action="confirm" onClick={()=>setDialogOpen(false)}/></>}><Stack gap={5}><TextField label="示例名称" placeholder="输入内容" autoFocus/><SelectField label="弹窗类型" value={overlaySelect} onValueChange={setOverlaySelect} options={longOptions}/><DropdownMenu align="start" trigger={<Button icon="more">弹窗内操作</Button>} items={[{id:'feedback',label:'显示示例反馈',onSelect:()=>setMenuResult('弹窗内菜单动作已执行。')},{id:'disabled',label:'禁用的弹窗内操作',disabled:true,onSelect:()=>{}},{id:'close',label:'关闭示例弹窗',onSelect:()=>setDialogOpen(false)}]}/>
     <ContextMenu label="弹窗内右键操作" trigger={<div className="lab-context-region" aria-label="弹窗内右键区域"><Text>右键打开弹窗内菜单，Esc 逐层返回</Text></div>} items={[{id:'detail',label:'打开内层详情',icon:'arrow',onSelect:()=>setContextDetail(true)},{id:'copy',action:'copy',onSelect:()=>setMenuResult('弹窗内右键动作已执行。')},{id:'disabled',label:'禁用的右键动作',disabled:true,onSelect:()=>{}},{id:'line',type:'separator'},{id:'close',label:'关闭示例弹窗',onSelect:()=>setDialogOpen(false)}]}/><Text size="small">{menuResult}</Text></Stack></Dialog>
    <Dialog open={contextDetail} onOpenChange={setContextDetail} title="右键菜单详情" description="关闭后回到外层弹窗的右键区域。"><TextField label="右键详情名称" autoFocus/></Dialog>
    <Dialog open={sideOpen} onOpenChange={setSideOpen} placement="side" title="详情侧层" description="使用 Dialog 的同一份交互实现。" footer={<Button onClick={()=>setSideOpen(false)}>关闭</Button>}><DetailList items={[{label:'组件',value:'Dialog'},{label:'形态',value:'side'},{label:'关闭',value:'Esc / 关闭按钮 / 外侧点击'}]}/></Dialog>
    <Dialog open={overlayOpen} onOpenChange={setOverlayOpen} title="长表单与浮层" description="标题和操作区固定，菜单可以越过内容滚动区。" footer={<><ActionButton action="cancel" onClick={()=>setOverlayOpen(false)}/><ActionButton action="confirm" label="完成检查" onClick={()=>setOverlayOpen(false)}/></>}>
     <Stack gap={5}><TextField label="自动聚焦名称" placeholder="打开时自动聚焦这里" autoFocus/><SelectField label="表单类型" value={overlaySelect} onValueChange={setOverlaySelect} options={longOptions} description="第 3 项禁用，第 5 项包含长文本。"/>{Array.from({length:8},(_,index)=><TextField key={index} label={`补充信息 ${index+1}`} placeholder="用于检查滚动与焦点"/>)}<SelectField label="底部类型" value={overlaySelect} onValueChange={setOverlaySelect} options={longOptions}/></Stack>
    </Dialog>
   </section>}
   {category==='display'&&<section id="lab-display" className="lab-section" aria-label="文字与图标示例"><Stack gap={5}>
    <LabExample id="text"><Panel title="Text / 文字层级"><div className="lab-text-samples"><Text size="label">分组标题 Label</Text><Text>正文内容 Body · SuKit 组件示例</Text><Text size="small" tone="secondary">说明文字 Small · 解释操作与内容。</Text><Text size="small" tone="muted">辅助文字 Muted · 用于次要信息。</Text><Text size="mono">Monospace · @mono-ui/core {uiVersion}</Text></div></Panel></LabExample>
    <LabExample id="icons"><Panel title="Icon / 图标" description={`当前全部 ${icons.length} 个图标，按钮中的图标使用统一控件描边。`}><div className="lab-icon-grid">{icons.map(name=><div key={name}><Icon name={name} size={24}/><Text size="mono" tone="secondary">{name}</Text></div>)}</div></Panel></LabExample>
    <LabExample id="swatches"><Panel title="SwatchGrid / 语义配色"><SwatchGrid items={[{name:'画布',token:'bg'},{name:'表面',token:'surface'},{name:'弱背景',token:'subtle'},{name:'分隔线',token:'border'},{name:'主要文字',token:'text'},{name:'辅助文字',token:'secondary'},{name:'主要操作',token:'primary'},{name:'成功状态',token:'positive'}]}/></Panel></LabExample>
   </Stack></section>}
   {category==='layout'&&<section id="lab-layout" className="lab-section" aria-label="排列与分组示例"><Stack gap={5}>
    <LabExample id="tree"><TreeExamples state={treeExamples}/></LabExample>
    <LabExample id="resizable"><ResizableExamples state={resourceExamples}/></LabExample>
    <LabExample id="tabs"><TabsExamples state={tabsExamples}/></LabExample>
    <LabExample id="folding"><FoldingExamples state={foldingExamples}/></LabExample>
    <LabExample id="layout"><Panel title="Stack / Inline / Divider" description="纵向与横向排列使用相同间距，边框只标示示例范围。"><div className="lab-layout-grid">
     <div><Text size="small" tone="secondary">Stack · 纵向排列</Text><div className="lab-layout-sample"><Stack gap={4} align="start"><Text>第一项</Text><Text>第二项</Text><Badge tone="positive">第三项</Badge></Stack></div></div>
     <div><Text size="small" tone="secondary">Inline · 横向排列</Text><div className="lab-layout-sample"><Inline gap={4} wrap><Text>第一项</Text><Text>第二项</Text><Badge tone="positive">第三项</Badge></Inline><Divider/><Text size="small" tone="secondary">Divider · 内容分隔</Text></div></div>
    </div></Panel></LabExample>
    <LabExample id="panel"><Panel title="Panel / SettingRow" description="分组标题与内容对齐，设置标签和右侧控件按同一行高排列。"><SettingRow label="工作区名称" description="说明放在标签下方，输入框与标签对齐。"><TextField label="示例工作区" hideLabel defaultValue="个人工作区"/></SettingRow><SettingRow label="显示辅助信息" description="开关沿用同一条控件对齐线。"><Toggle label="布局开关" checked={toggleOn} onCheckedChange={setToggleOn}/></SettingRow></Panel></LabExample>
    <LabExample id="cards"><Panel title="CardGrid / 卡片排列" description="根据可用宽度排列已有内容容器。"><CardGrid><Panel title="第一组"><Text tone="secondary">内容随容器宽度排列。</Text></Panel><Panel title="第二组"><Text tone="secondary">使用相同的 Panel。</Text></Panel></CardGrid></Panel></LabExample>
    <LabExample id="split"><Panel title="SplitView / DetailHeader" description="并排内容与信息区；窄窗口下信息区移到内容之前。"><SplitView detail={showDetail?<Stack gap={4}><DetailHeader title="信息区示例" subtitle="独立内容，不打开完整应用页面。" onClose={()=>setShowDetail(false)}/><DetailList items={[{label:'排列',value:'并排 / 窄窗纵向'},{label:'状态',value:'可关闭'}]}/></Stack>:<Button onClick={()=>setShowDetail(true)}>显示信息区</Button>}><Text>主要内容区域</Text></SplitView></Panel></LabExample>
   </Stack></section>}
   {category==='data'&&<section id="lab-data" className="lab-section" aria-label="数据展示示例"><Stack gap={5}>
    <LabExample id="table"><Panel title="DataTable / ItemIdentity" description="点击名称或更新日期，依次切换升序、降序和默认顺序；Tab 聚焦后可使用 Enter / Space。示例排序由页面受控，不修改项目记录。"><Stack gap={4}>
     <Inline gap={3} wrap><Text size="small" tone="secondary">{tableSort?`排序：${tableSort.columnKey==='name'?'名称':'更新日期'} · ${tableSort.direction==='asc'?'升序':'降序'}`:'默认顺序'}</Text><Button size="sm" variant="ghost" disabled={!tableSort} onClick={()=>setTableSort(null)}>清除示例排序</Button></Inline>
     <DataTable caption="组件实验室表格示例" rows={sortProjectRecords(initialRecords.slice(0,3),tableSort)} columns={columns} getKey={row=>row.id} selectedKey={selected} sort={tableSort} onSortChange={setTableSort}/>
     <div className="lab-code-example"><Collapsible keepMounted title={"查看 DataTable 排序调用方式"}><CodeBlock>{`const [sort, setSort] = useState<DataTableSort | null>(null);\nconst columns: Column<ProjectRecord>[] = [\n  {key:'name', heading:'名称', sortable:true, cell:row => row.name},\n  {key:'updated', heading:'更新日期', sortable:true, cell:row => row.updated},\n];\n// Lab 的比较函数：对完整筛选结果的副本稳定排序，null 恢复原顺序。\nconst rows = sortProjectRecords(filterRecords(records, query), sort);\n<DataTable rows={rows} columns={columns} getKey={row => row.id}\n  sort={sort} onSortChange={setSort} />\n// 表头只请求状态变化，父页面接受 sort 后再转换 rows。\n// 如有业务勾选，页面可在 onSortChange 中同时清空 checkedKeys。`}</CodeBlock></Collapsible></div>
    </Stack></Panel></LabExample>
    <LabExample id="pagination"><Panel title="Pagination / 受控分页" description="独立使用，不需要 DataTable。这里用 23 条示例总数展示末页；页码与每页数量由页面持有，不读取或保存项目记录。"><Stack gap={4}>
     <Pagination label="示例分页" page={examplePage} pageSize={examplePageSize} totalItems={23} onPageChange={setExamplePage} pageSizeOptions={[5,10,20]} onPageSizeChange={value=>{setExamplePageSize(value);setExamplePage(1);}}/>
     <div className="lab-code-example"><Collapsible keepMounted title={"查看 Pagination 调用方式"}><CodeBlock>{`const [page, setPage] = useState(1);\nconst [pageSize, setPageSize] = useState(10);\n// 筛选 → 对完整结果稳定排序 → 切分当前页。\nconst sorted = sortProjectRecords(filterRecords(records, query), sort);\nconst current = paginateProjectRecords(sorted, page, pageSize);\n<DataTable rows={current.rows} columns={columns} getKey={row => row.id} />\n<Pagination page={current.page} pageSize={pageSize} totalItems={sorted.length}\n  onPageChange={setPage} pageSizeOptions={[5, 10, 20]}\n  onPageSizeChange={size => { setPageSize(size); setPage(1); }} />\n// 项目页还在换页时清空勾选；排序/筛选/搜索变化时回到第一页。\n// 公共 Pagination 只请求变更，不切分业务数据、不写存档。`}</CodeBlock></Collapsible></div>
    </Stack></Panel></LabExample>
    <LabExample id="details"><Panel title="DetailList / 信息列表"><DetailList items={[{label:'名称',value:selectedRecord.name},{label:'项目类型',value:selectedRecord.kind},{label:'依赖版本',value:selectedRecord.version}]}/></Panel></LabExample>
   </Stack></section>}
  </Stack>
  </div>
 </Page>;
}
