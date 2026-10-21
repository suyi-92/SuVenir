import React,{useState} from 'react';
import {
 ActionButton,Badge,Button,CardGrid,CodeBlock,DataTable,DetailHeader,DetailList,Dialog,Divider,EmptyState,Icon,IconButton,
 Inline,ItemIdentity,Notice,Page,PageHeader,Panel,SearchField,SegmentedControl,SelectField,SettingRow,
 SplitView,Stack,SwatchGrid,TabBar,Text,TextArea,TextField,ThemeToggle,Toggle,Toolbar,useTheme,
 type ActionKind,type ButtonVariant,type Column,type IconName,type ThemeMode,
} from '@mono-ui/core';
import {initialRecords,type ProjectRecord} from './model.mjs';

const sections=[['buttons','按钮'],['fields','输入与搜索'],['selection','选择与切换'],['feedback','状态与反馈'],['overlays','弹窗与侧层'],['display','文字与图标'],['layout','排列与分组'],['data','数据展示']] as const;
const variants=['primary','secondary','ghost','danger'] as const;
const variantNames={primary:'主要操作',secondary:'次要操作',ghost:'轻量操作',danger:'危险操作'};
const icons:IconName[]=['grid','layers','layout','settings','search','plus','arrow','chevron','check','close','sun','moon','monitor','folder','file','clock','code','trash','save','refresh','copy','download','info','link','sliders'];

export function ComponentsPage({feedback,notice}:{feedback:(text:string)=>void;notice:string}){
 const [label,setLabel]=useState('继续'),[variant,setVariant]=useState<ButtonVariant>('primary');
 const [disabled,setDisabled]=useState(false),[loading,setLoading]=useState(false);
 const [query,setQuery]=useState(''),[emptySelect,setEmptySelect]=useState('');
 const [toggleOff,setToggleOff]=useState(false),[toggleOn,setToggleOn]=useState(true);
 const [segment,setSegment]=useState('list'),[tab,setTab]=useState<'overview'|'activity'|'archive'>('overview');
 const [dialogOpen,setDialogOpen]=useState(false),[sideOpen,setSideOpen]=useState(false);
 const [overlayOpen,setOverlayOpen]=useState(false),[overlaySelect,setOverlaySelect]=useState('type-1');
 const [selected,setSelected]=useState(initialRecords[0]!.id);
 const [showDetail,setShowDetail]=useState(true);
 const {mode,setMode}=useTheme();
 const longOptions=Array.from({length:32},(_,index)=>({value:`type-${index+1}`,label:index===4?'用于检查超长项目类型名称、连续英文 LongProjectTypeWithoutBreaksAndMoreText 以及窗口边界的可读性':`项目类型 ${index+1}`,disabled:index===2}));
 const columns:Column<ProjectRecord>[]=[
  {key:'name',heading:'名称与说明',cell:row=><ItemIdentity title={row.name} description={row.description} onOpen={()=>setSelected(row.id)}/>},
  {key:'status',heading:'状态',width:100,cell:row=><Badge tone={row.status==='active'?'positive':'neutral'}>{row.status==='active'?'进行中':'草稿'}</Badge>},
  {key:'action',heading:'',width:64,cell:row=><IconButton icon="arrow" label={`选择示例 ${row.name}`} onClick={()=>setSelected(row.id)}/>},
 ];
 const selectedRecord=initialRecords.find(row=>row.id===selected)!;
 const previewProps={variant,disabled,loading};
 const goToSection=(id:string)=>{
  const section=document.getElementById(`lab-${id}`),main=section?.closest('main');if(!section||!main)return;
  const index=main.querySelector('.lab-component-index');
  const top=section.getBoundingClientRect().top-main.getBoundingClientRect().top+main.scrollTop-(index?.getBoundingClientRect().height??0)-16;
  // Scroll the app content only; scrollIntoView also moves the document around the shell.
  main.scrollTo({top,behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
 };
 return <Page>
  <PageHeader title="组件实验室" description="按组件查看外观、状态和交互，所有示例直接使用共享实现。" actions={<Badge>源码联动</Badge>}/>
  <nav className="lab-component-index" aria-label="组件分类">
   {sections.map(([id,title])=><Button key={id} size="sm" variant="ghost" aria-controls={`lab-${id}`} onClick={()=>goToSection(id)}>{title}</Button>)}
  </nav>
  <Stack gap={8}>
   {notice&&<Notice>{notice}</Notice>}
   <section id="lab-buttons" className="lab-section" aria-label="按钮示例">
    <Stack gap={5}>
     <Panel title="Button / 通用按钮" description="先调整参数，再按尺寸比较文字、图文和图标按钮。">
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
       <details className="lab-code-example"><summary>查看调用方式</summary><CodeBlock>{`<Button variant="${variant}" disabled={${disabled}} loading={${loading}}>\n  ${label||'按钮'}\n</Button>`}</CodeBlock></details>
      </Stack>
     </Panel>
     <div data-testid="button-states"><Panel title="按钮状态" description="按列比较普通、加载、禁用、图文与图标形态；Tab 可以查看焦点。">
      <div className="lab-button-states">
       <div className="lab-button-row lab-matrix-heading"><Text size="small">外观</Text>{['普通','加载','禁用','图文','图标'].map(text=><Text key={text} size="small">{text}</Text>)}</div>
       {variants.map(value=><div className="lab-button-row" key={value}><Text tone="secondary" size="small">{variantNames[value]}</Text><Button data-testid={`state-${value}`} variant={value}>继续</Button><Button variant={value} loading>继续</Button><Button variant={value} disabled>继续</Button><Button variant={value} icon="arrow">继续</Button><IconButton variant={value} icon="arrow" label={`${value} 图标按钮`}/></div>)}
      </div>
     </Panel></div>
     <Panel title="ActionButton / 语义操作" description="七种已登记操作，共用按钮实现。示例只反馈结果，不修改项目数据。">
      <div className="lab-action-grid">{(['create','save','delete','cancel','confirm','refresh','copy'] as ActionKind[]).map(action=><div key={action}><Text size="mono" tone="muted">{action}</Text><div><ActionButton action={action} onClick={()=>feedback(`${action} 操作示例已触发。`)}/></div></div>)}</div>
     </Panel>
     <Panel title="长文案与宽度边界" description="每个容器宽 220px；只省略文字，图标和键盘焦点完整保留。">
      <div data-testid="button-boundaries" className="lab-button-boundaries">
       <div><Text size="small" tone="secondary">中文</Text><div><Button data-testid="boundary-chinese" loading={loading} title="保存当前工作区设置并继续处理所有未完成项目">保存当前工作区设置并继续处理所有未完成项目</Button></div></div>
       <div><Text size="small" tone="secondary">英文与图标</Text><div><Button data-testid="boundary-icon" icon="arrow" loading={loading} title="SaveAllWorkspacePreferencesAndContinueWithoutInterruption">SaveAllWorkspacePreferencesAndContinueWithoutInterruption</Button></div></div>
       <div><Text size="small" tone="secondary">React 内容</Text><div><Button data-testid="boundary-mixed" loading={loading} title="导出 Mono UI 工作区配置 WorkspacePreferences"><strong>导出</strong> Mono UI 工作区配置 WorkspacePreferences</Button></div></div>
       <div><Text size="small" tone="secondary">文字形态</Text><div><Button data-testid="boundary-text" treatment="text" icon="arrow" loading={loading} title="查看当前工作区的完整设置与历史记录">查看当前工作区的完整设置与历史记录</Button></div></div>
       <div><Text size="small" tone="secondary">占满容器</Text><div><Button data-testid="boundary-full" fullWidth loading={loading}>继续</Button></div></div>
      </div>
     </Panel>
    </Stack>
   </section>
   <section id="lab-fields" className="lab-section" aria-label="输入与搜索示例">
    <div data-testid="field-states"><Stack gap={5}>
     <Panel title="TextField / 单行输入" description="标签文字可聚焦输入；点击标签旁或字段外的空白可退出焦点。">
      <div className="lab-field-states">
       <TextField label="名称" placeholder="输入项目名称" description="可编辑的普通输入框。"/>
       <TextField label="错误名称" defaultValue="已有项目" description="名称应保持唯一。" error="这个名称已存在。" required/>
       <TextField label="禁用名称" defaultValue="暂不可编辑" disabled/>
       <TextField label="只读名称" value="Mono UI Studio" readOnly/>
      </div>
     </Panel>
     <Panel title="TextArea / 多行输入" description="默认、错误、禁用与只读独立排列，说明和错误都保留。">
      <div className="lab-field-states">
       <TextArea label="项目说明" placeholder="输入一段说明" description="支持多行输入。"/>
       <TextArea label="错误说明" defaultValue="内容需要修改" description="请简要描述用途。" error="请补充项目用途。" required/>
       <TextArea label="禁用说明" defaultValue="暂不可编辑" disabled/>
       <TextArea label="只读说明" value="共享控件在所有页面使用同一份实现。" readOnly/>
      </div>
     </Panel>
     <Panel title="SearchField / 搜索" description="输入后显示清除按钮；清除后回到搜索框，点击外侧空白退出焦点。">
      <div className="lab-search-example"><Toolbar><SearchField label="搜索示例" value={query} onValueChange={setQuery} placeholder="输入搜索内容…" shortcut="Ctrl K"/></Toolbar><Text size="small" tone="secondary">{query?`当前输入：${query}`:'支持受控输入与一键清除。'}</Text></div>
     </Panel>
    </Stack></div>
   </section>
   <section id="lab-selection" className="lab-section" aria-label="选择与切换示例">
    <Stack gap={5}>
     <Panel title="SelectField / 下拉选择" description="检查占位、禁用、错误、空值和长选项。Esc 返回触发器；点击外侧空白关闭并退出高亮。">
      <div className="lab-field-states">
       <SelectField label="默认类型" value={variant} onValueChange={value=>setVariant(value as ButtonVariant)} options={[{value:'primary',label:'主要操作'},{value:'secondary',label:'次要操作'},{value:'ghost',label:'轻量操作'},{value:'danger',label:'危险操作',disabled:true}]} description="危险操作项在此示例中禁用。"/>
       <SelectField label="错误类型" value="" onValueChange={()=>{}} options={[{value:'desktop',label:'桌面应用'}]} placeholder="请选择项目类型" description="选择一项以继续。" error="请选择类型。" required/>
       <SelectField label="禁用类型" value="desktop" onValueChange={()=>{}} options={[{value:'desktop',label:'桌面应用'}]} disabled/>
       <SelectField label="空值类型" value={emptySelect} onValueChange={setEmptySelect} options={[{value:'',label:'全部类型'},{value:'desktop',label:'桌面应用'},{value:'long',label:'用于验证菜单边界与换行策略的超长项目类型名称及说明文字'}]} placeholder="请选择类型"/>
      </div>
     </Panel>
     <Panel title="Toggle / 开关" description="对照可用与禁用的开关状态，Space 切换，Tab 查看焦点。">
      <div className="lab-toggle-grid">
       <SettingRow label="可用关闭"><Toggle label="可用关闭" checked={toggleOff} onCheckedChange={setToggleOff}/></SettingRow>
       <SettingRow label="可用开启"><Toggle label="可用开启" checked={toggleOn} onCheckedChange={setToggleOn}/></SettingRow>
       <SettingRow label="禁用关闭"><Toggle label="禁用关闭" checked={false} disabled onCheckedChange={()=>{}}/></SettingRow>
       <SettingRow label="禁用开启"><Toggle label="禁用开启" checked disabled onCheckedChange={()=>{}}/></SettingRow>
      </div>
     </Panel>
     <Panel title="SegmentedControl / 分段选择"><Stack gap={5}>
      <SettingRow label="界面主题" description="立即应用到整个程序，明暗颜色平滑过渡。"><Inline gap={3}><SegmentedControl<ThemeMode> label="界面主题" value={mode} onValueChange={setMode} options={[{value:'light',label:'明亮',icon:'sun'},{value:'dark',label:'黑夜',icon:'moon'},{value:'system',label:'系统',icon:'monitor'}]}/><ThemeToggle/></Inline></SettingRow>
      <SettingRow label="视图选项" description="图标与文字的选中反馈。"><SegmentedControl label="视图选项" value={segment} onValueChange={setSegment} options={[{value:'list',label:'列表',icon:'layers'},{value:'grid',label:'网格',icon:'grid'}]}/></SettingRow>
     </Stack></Panel>
     <Panel title="TabBar / 页签导航" description="带计数的页签，共用按钮与键盘焦点。"><Stack gap={4}><TabBar<'overview'|'activity'|'archive'> label="页签示例" value={tab} onValueChange={setTab} items={[{value:'overview',label:'概览',count:7},{value:'activity',label:'记录',count:2},{value:'archive',label:'已归档'}]}/><Text tone="secondary">当前：{({overview:'概览',activity:'记录',archive:'已归档'})[tab]}</Text></Stack></Panel>
    </Stack>
   </section>
   <section id="lab-feedback" className="lab-section" aria-label="状态与反馈示例">
    <Stack gap={5}>
     <Panel title="Badge / 状态标签"><Inline gap={3} wrap><Badge>草稿</Badge><Badge tone="positive">进行中</Badge><Badge tone="accent">新能力</Badge><Badge tone="danger">需要处理</Badge></Inline></Panel>
     <Panel title="Notice / 通知" description="按情况使用语义颜色；标题强调关键结果，正文保留原因与下一步。下列为静态示例。"><Stack gap={3}>
      <Notice announce={false} title="普通提示">内容仅保存在当前设备。</Notice>
      <Notice announce={false} tone="info" title="有新的说明">可以在设置中调整列表显示偏好。</Notice>
      <Notice announce={false} tone="positive" title="保存成功">设置已成功写入本地，重新打开后仍会保留。</Notice>
      <Notice announce={false} tone="warning" title="还有未保存的更改">离开前请确认当前希望保留的设置。</Notice>
      <Notice announce={false} tone="danger" title="保存失败">当前设置仍已应用，请检查存储状态后重试。</Notice>
     </Stack></Panel>
     <Panel title="EmptyState / 空状态" description="空内容使用简短说明和明确操作，不替换整个页面骨架。"><EmptyState title="暂无内容" description="创建第一项内容，或调整搜索与筛选条件。" action={<ActionButton action="create" label="新建示例" onClick={()=>feedback('空状态操作已触发；未创建项目数据。')}/>}/></Panel>
    </Stack>
   </section>
   <section id="lab-overlays" className="lab-section" aria-label="弹层示例">
    <Panel title="Dialog / 弹窗与侧层" description="弹窗、侧层及菜单使用轻量进入与退出动效，保留初始焦点、Esc 和焦点返回。"><Stack gap={5}>
     <Inline gap={3} wrap><Button onClick={()=>setDialogOpen(true)}>打开弹窗</Button><Button onClick={()=>setSideOpen(true)}>打开侧层</Button><Button onClick={()=>setOverlayOpen(true)}>打开长表单</Button></Inline>
     <SelectField label="长列表类型" value={overlaySelect} onValueChange={setOverlaySelect} options={longOptions}/>
    </Stack></Panel>
    <Dialog open={dialogOpen} onOpenChange={setDialogOpen} title="操作弹窗" description="检查输入、下拉和关闭后的焦点返回。" footer={<><ActionButton action="cancel" onClick={()=>setDialogOpen(false)}/><ActionButton action="confirm" onClick={()=>setDialogOpen(false)}/></>}><Stack gap={5}><TextField label="示例名称" placeholder="输入内容" autoFocus/><SelectField label="弹窗类型" value={overlaySelect} onValueChange={setOverlaySelect} options={longOptions}/></Stack></Dialog>
    <Dialog open={sideOpen} onOpenChange={setSideOpen} placement="side" title="详情侧层" description="使用 Dialog 的同一份交互实现。" footer={<Button onClick={()=>setSideOpen(false)}>关闭</Button>}><DetailList items={[{label:'组件',value:'Dialog'},{label:'形态',value:'side'},{label:'关闭',value:'Esc / 关闭按钮 / 外侧点击'}]}/></Dialog>
    <Dialog open={overlayOpen} onOpenChange={setOverlayOpen} title="长表单与浮层" description="标题和操作区固定，菜单可以越过内容滚动区。" footer={<><ActionButton action="cancel" onClick={()=>setOverlayOpen(false)}/><ActionButton action="confirm" label="完成检查" onClick={()=>setOverlayOpen(false)}/></>}>
     <Stack gap={5}><TextField label="自动聚焦名称" placeholder="打开时自动聚焦这里" autoFocus/><SelectField label="表单类型" value={overlaySelect} onValueChange={setOverlaySelect} options={longOptions} description="第 3 项禁用，第 5 项包含长文本。"/>{Array.from({length:8},(_,index)=><TextField key={index} label={`补充信息 ${index+1}`} placeholder="用于检查滚动与焦点"/>)}<SelectField label="底部类型" value={overlaySelect} onValueChange={setOverlaySelect} options={longOptions}/></Stack>
    </Dialog>
   </section>
   <section id="lab-display" className="lab-section" aria-label="文字与图标示例"><Stack gap={5}>
    <Panel title="Text / 文字层级"><div className="lab-text-samples"><Text size="label">分组标题 Label</Text><Text>正文内容 Body · Mono UI 组件示例</Text><Text size="small" tone="secondary">说明文字 Small · 解释操作与内容。</Text><Text size="small" tone="muted">辅助文字 Muted · 用于次要信息。</Text><Text size="mono">Monospace · @mono-ui/core 0.1.1</Text></div></Panel>
    <Panel title="Icon / 图标" description="当前全部 25 个图标；按钮中的图标使用更清楚的控件描边。"><div className="lab-icon-grid">{icons.map(name=><div key={name}><Icon name={name} size={24}/><Text size="mono" tone="secondary">{name}</Text></div>)}</div></Panel>
    <Panel title="SwatchGrid / 语义配色"><SwatchGrid items={[{name:'画布',token:'bg'},{name:'表面',token:'surface'},{name:'弱背景',token:'subtle'},{name:'分隔线',token:'border'},{name:'主要文字',token:'text'},{name:'辅助文字',token:'secondary'},{name:'主要操作',token:'primary'},{name:'成功状态',token:'positive'}]}/></Panel>
   </Stack></section>
   <section id="lab-layout" className="lab-section" aria-label="排列与分组示例"><Stack gap={5}>
    <Panel title="Stack / Inline / Divider" description="纵向与横向排列使用相同间距，边框只标示示例范围。"><div className="lab-layout-grid">
     <div><Text size="small" tone="secondary">Stack · 纵向排列</Text><div className="lab-layout-sample"><Stack gap={4} align="start"><Text>第一项</Text><Text>第二项</Text><Badge tone="positive">第三项</Badge></Stack></div></div>
     <div><Text size="small" tone="secondary">Inline · 横向排列</Text><div className="lab-layout-sample"><Inline gap={4} wrap><Text>第一项</Text><Text>第二项</Text><Badge tone="positive">第三项</Badge></Inline><Divider/><Text size="small" tone="secondary">Divider · 内容分隔</Text></div></div>
    </div></Panel>
    <Panel title="Panel / SettingRow" description="分组标题与内容对齐，设置标签和右侧控件按同一行高排列。"><SettingRow label="工作区名称" description="说明放在标签下方，输入框与标签对齐。"><TextField label="示例工作区" hideLabel defaultValue="个人工作区"/></SettingRow><SettingRow label="显示辅助信息" description="开关沿用同一条控件对齐线。"><Toggle label="布局开关" checked={toggleOn} onCheckedChange={setToggleOn}/></SettingRow></Panel>
    <Panel title="CardGrid / 卡片排列" description="根据可用宽度排列已有内容容器。"><CardGrid><Panel title="第一组"><Text tone="secondary">内容随容器宽度排列。</Text></Panel><Panel title="第二组"><Text tone="secondary">使用相同的 Panel。</Text></Panel></CardGrid></Panel>
    <Panel title="SplitView / DetailHeader" description="并排内容与信息区；窄窗口下信息区移到内容之前。"><SplitView detail={showDetail?<Stack gap={4}><DetailHeader title="信息区示例" subtitle="独立内容，不打开完整应用页面。" onClose={()=>setShowDetail(false)}/><DetailList items={[{label:'排列',value:'并排 / 窄窗纵向'},{label:'状态',value:'可关闭'}]}/></Stack>:<Button onClick={()=>setShowDetail(true)}>显示信息区</Button>}><Text>主要内容区域</Text></SplitView></Panel>
   </Stack></section>
   <section id="lab-data" className="lab-section" aria-label="数据展示示例"><Stack gap={5}>
    <Panel title="DataTable / ItemIdentity" description="使用固定示例数据查看列、名称说明和选中行，不修改项目记录。"><DataTable caption="组件实验室表格示例" rows={initialRecords.slice(0,3)} columns={columns} getKey={row=>row.id} selectedKey={selected}/></Panel>
    <Panel title="DetailList / 信息列表"><DetailList items={[{label:'名称',value:selectedRecord.name},{label:'项目类型',value:selectedRecord.kind},{label:'依赖版本',value:selectedRecord.version}]}/></Panel>
   </Stack></section>
  </Stack>
 </Page>;
}
