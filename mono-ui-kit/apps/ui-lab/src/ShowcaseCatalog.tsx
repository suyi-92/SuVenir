import React,{useEffect,useRef} from 'react';
import {ActionButton,Badge,Button,CardGrid,CodeBlock,Divider,EmptyState,Icon,Inline,Page,PageHeader,Panel,PatternCard,SearchField,SelectField,Stack,Text,ThemeToggle,Toolbar,Tooltip,uiVersion,useToast} from '@mono-ui/core';
import {labExampleTargets,showcaseGroups,showcaseRegistry,supportApis,type ShowcaseEntry,type ShowcaseExampleRequest} from './showcase-registry.js';
import './showcase-catalog.css';

export interface ShowcaseCatalogProps {
 query:string;onQueryChange:(query:string)=>void;group:string;onGroupChange:(group:string)=>void;
 onOpenExample:(request:ShowcaseExampleRequest)=>void;
 onOpenPage:(view:'projects'|'settings'|'components')=>void;onOpenDialog?:()=>void;
}
/** Focus one mounted heading and scroll only its owning application content. */
function focusSample(id:string){
 if(id==='shell'){
  const nav=document.querySelector<HTMLElement>('.ui-nav');
  if(nav){nav.tabIndex=-1;nav.focus({preventScroll:true});}
  return;
 }
 const sample=document.getElementById(`catalog-example-${id}`);
 const heading=sample?.querySelector<HTMLElement>('h1,h2,h3')??sample;
 if(!heading)return;
 heading.tabIndex=-1;heading.focus({preventScroll:true});heading.scrollIntoView({block:'start',behavior:'instant'});
}
export function ShowcaseCatalog({query,onQueryChange,group,onGroupChange,onOpenExample,onOpenPage,onOpenDialog}:ShowcaseCatalogProps){
 const {toast,dismiss}=useToast(),notifications=useRef(new Set<string>());
 useEffect(()=>()=>{notifications.current.forEach(dismiss);notifications.current.clear();},[dismiss]);
 const filtered=showcaseRegistry.filter(entry=>(group==='all'||entry.group===group)&&`${entry.name} ${entry.chinese} ${entry.aliases} ${entry.purpose} ${entry.scene}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
 const open=(entry:ShowcaseEntry)=>{
  if(entry.target.kind==='catalog')focusSample(entry.target.exampleId);
  else onOpenExample({category:labExampleTargets[entry.target.exampleId],exampleId:entry.target.exampleId});
 };
 return <Stack gap={5}>
  <div id="catalog-example-page" className="catalog-example" data-testid="catalog-controls">
   <Toolbar trailing={<Badge tone="positive">已覆盖 {showcaseRegistry.length} / {showcaseRegistry.length}</Badge>}>
    <SearchField label="搜索全部组件" placeholder="英文名称或中文用途，例如 Slider / 路径" value={query} onValueChange={onQueryChange}/>
    <SelectField label="组件分组" hideLabel value={group} onValueChange={onGroupChange} options={[{value:'all',label:'全部分组'},...showcaseGroups.map(value=>({value,label:value}))]}/>
   </Toolbar>
   <Text size="small" tone="secondary">{showcaseRegistry.length} 个公开可视组件、布局原语与页面模式 · 当前找到 {filtered.length} 项。点击条目可直接定位真实示例，返回时保留本次检索。</Text>
  </div>
  {filtered.length?<div className="catalog-groups">{showcaseGroups.map(title=>{
   const entries=filtered.filter(entry=>entry.group===title);if(!entries.length)return null;
   return <Panel key={title} title={`${title} · ${entries.length}`}><div className="catalog-entries">{entries.map(entry=><article className="catalog-entry" key={entry.name} data-catalog-component={entry.name}>
    <div><Text size="mono">{entry.name}</Text><Text size="small" tone="secondary">{entry.chinese}</Text></div>
    <Text size="small">{entry.purpose}</Text>
    <Text size="small" tone="secondary">{entry.states}</Text>
    <div className="catalog-entry-footer"><Text size="small" tone="muted">{entry.scene}</Text><Button size="sm" variant="ghost" icon="arrow" onClick={()=>open(entry)} aria-label={`查看 ${entry.name} 示例`}>查看示例</Button></div>
   </article>)}</div></Panel>;
  })}</div>:<EmptyState title="没有匹配的组件" description="试试英文导出名、中文名称或用途，或恢复完整清单。" action={<Button onClick={()=>{onQueryChange('');onGroupChange('all');}}>清空图鉴搜索</Button>}/>}
  <div id="catalog-example-layout" className="catalog-example" role="region" aria-label="布局原语真实小样"><Panel title="Stack · Inline · Divider · Panel" description="这里是实际布局组件：纵向组织内容、横向排列状态、分隔相关内容。"><Stack gap={4}>
   <Inline gap={3} wrap><Badge>待处理</Badge><Badge tone="positive">已完成</Badge><Text size="small" tone="secondary">Inline：横向排列并在窄窗换行</Text></Inline>
   <Divider/><Text>Stack：这一行与上方内容按共享间距纵向排列。</Text>
  </Stack></Panel></div>
  <div id="catalog-example-patterns" className="catalog-example" role="region" aria-label="页面模式与原有页面入口"><Stack gap={4}>
   <Text size="label">页面模式 / 原有页面入口</Text>
   <Text size="small" tone="secondary">CardGrid 自动排列下方真实 PatternCard。缩略图表达结构，点击后打开原有页面。</Text>
   <CardGrid>
    <PatternCard title="列表 / 详情" description="搜索筛选与项目详情，打开原有项目页。" kind="list" onOpen={()=>onOpenPage('projects')}/>
    <PatternCard title="设置页面" description="工作区与外观偏好，打开原有设置页。" kind="settings" onOpen={()=>onOpenPage('settings')}/>
    <PatternCard title="操作弹窗" description="名称、类型与说明，打开原有新建弹窗。" kind="dialog" onOpen={onOpenDialog??(()=>onOpenPage('projects'))}/>
   </CardGrid>
  </Stack></div>
  <div id="catalog-example-code" className="catalog-example" role="region" aria-label="页面与代码真实小样"><Panel title="Page · PageHeader · CodeBlock" description="小范围展示页面骨架与只读调用文本；当前展厅本身也使用这套骨架。">
   <Page narrow><PageHeader title="页面结构小样" description="Page 中的标题、说明和语义操作。" actions={<ActionButton action="confirm" label="查看完整实验室" onClick={()=>onOpenPage('components')}/>}/>
    <CodeBlock>{`import {Page, PageHeader, ActionButton} from '@mono-ui/core';\n<Page>\n  <PageHeader title="批处理参数" actions={<ActionButton action="save" />} />\n</Page>`}</CodeBlock>
   </Page>
  </Panel></div>
  <div id="catalog-example-theme" className="catalog-example" role="region" aria-label="主题与支撑API真实小样"><Panel title="主题、提示与通知" description="真实主题切换作用于整个应用；提示与通知使用应用根部已有 Provider。"><Stack gap={4}>
   <Inline gap={3} wrap><ThemeToggle/><Tooltip content="TooltipProvider 统一提示的延迟与焦点范围。"><Button icon="info">查看提示作用</Button></Tooltip><Button onClick={()=>{const id=toast('图鉴示例通知：由 useToast 请求 ToastProvider 展示。',{tone:'positive'});notifications.current.add(id);}}>体验支撑 API 通知</Button><Badge>uiVersion {uiVersion}</Badge></Inline>
   <details><summary>支撑 API · {supportApis.length} 项（单列，不计入可视控件）</summary><Stack gap={3}>{supportApis.map(([name,purpose])=><div key={name}><Text size="mono">{name}</Text><Text size="small" tone="secondary"> · {purpose}</Text></div>)}<Text size="small" tone="secondary">actionRegistry 的七类动作可在“基础动作 → ActionButton”中逐项点击。Provider 沿用应用根部实例。</Text></Stack></details>
  </Stack></Panel></div>
  <div id="catalog-example-shell" className="catalog-example"><Inline gap={3} wrap><Icon name="layout"/><Text size="small" tone="secondary">AppShell：当前窗口左侧主导航、顶栏和滚动内容区就是真实实例。</Text><Button size="sm" variant="ghost" onClick={()=>focusSample('shell')}>定位当前应用外壳</Button></Inline></div>
 </Stack>;
}
