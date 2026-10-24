import React,{useLayoutEffect,useRef,useState} from 'react';
import {ActionButton,Collapsible,Page,PageHeader,Stack,TabBar,Text} from '@mono-ui/core';
import {ShowcaseProjects} from './ShowcaseProjects.js';
import {ShowcaseSettings} from './ShowcaseSettings.js';
import {ShowcaseResources} from './ShowcaseResources.js';
import {ShowcaseTasks} from './ShowcaseTasks.js';
import {ShowcaseCatalog} from './ShowcaseCatalog.js';
import type {LabJumpRequest} from './showcase-registry.js';
import './showcase.css';

export type ShowcaseTab='projects'|'settings'|'resources'|'tasks'|'catalog';
const pages=[{value:'projects',label:'项目工作台'},{value:'settings',label:'参数与设置'},{value:'resources',label:'资源浏览'},{value:'tasks',label:'任务与日志'},{value:'catalog',label:'全组件图鉴'}];
const components:Record<ShowcaseTab,string>={
 projects:'Toolbar · SearchField · TabBar · SelectField · DataTable · Checkbox · Pagination · Popover · DropdownMenu · ContextMenu · SplitView · DetailHeader · DetailList · ItemIdentity · Badge · Dialog · ConfirmDialog · Notice · Toast',
 settings:'TextField · TextArea · SelectField · Combobox · NumberField · Slider · Checkbox · RadioGroup · Toggle · SegmentedControl · Tabs · Collapsible · Accordion · SettingRow · Panel · Stack · Inline · Divider',
 resources:'TreeView · ResizablePanels · PathField · DetailList · EmptyState · Notice · Panel',
 tasks:'TaskList · LogView · Progress · Spinner · Notice · Toast · Skeleton · EmptyState · ResizablePanels',
 catalog:'58 个公开可视组件、布局原语与页面模式，以及 7 个支撑 API；每项均有精确示例入口。',
};
export function ShowcasePage({tab,onTabChange,query,onQueryChange,group,onGroupChange,onOpenExample,onOpenPage,onOpenDialog,onFocusNavigation}:{onFocusNavigation:()=>void;tab:ShowcaseTab;onTabChange:(tab:ShowcaseTab)=>void;query:string;onQueryChange:(value:string)=>void;group:string;onGroupChange:(value:string)=>void;onOpenExample:(request:Omit<LabJumpRequest,'requestId'>)=>void;onOpenPage:(view:'projects'|'settings'|'components')=>void;onOpenDialog:()=>void}){
 const sceneRoot=useRef<HTMLDivElement>(null);
 const [generation,setGeneration]=useState(0),[explanation,setExplanation]=useState(false);
 useLayoutEffect(()=>{sceneRoot.current?.closest('main')?.scrollTo({top:0});setExplanation(false);},[tab]);
 return <Page><PageHeader title="界面模板 · 组件展厅" description="四个可操作场景，集中体验共享组件的真实组合。示例仅保存在当前演示内存中。" actions={<ActionButton action="refresh" label="重置此场景" onClick={()=>{setGeneration(value=>value+1);if(tab==='catalog'){onQueryChange('');onGroupChange('all');}}}/>}/>
  <Stack gap={4}><TabBar label="组件展厅页面" value={tab} onValueChange={value=>onTabChange(value as ShowcaseTab)} items={pages}/>
   <div ref={sceneRoot} key={`${tab}-${generation}`} className="showcase-scene" data-showcase-scene={tab}>
    {tab==='projects'&&<ShowcaseProjects/>}{tab==='settings'&&<ShowcaseSettings/>}{tab==='resources'&&<ShowcaseResources/>}{tab==='tasks'&&<ShowcaseTasks/>}
    {tab==='catalog'&&<ShowcaseCatalog onFocusNavigation={onFocusNavigation} query={query} onQueryChange={onQueryChange} group={group} onGroupChange={onGroupChange} onOpenExample={onOpenExample} onOpenPage={onOpenPage} onOpenDialog={onOpenDialog}/>}
   </div>
   <Collapsible title="本页用到的组件" open={explanation} onOpenChange={setExplanation}><Text size="small" tone="secondary">{components[tab]}</Text></Collapsible>
  </Stack>
 </Page>;
}
