import React,{useEffect,useRef,useState} from 'react';
import {ActionButton,Badge,Button,Checkbox,Collapsible,DetailList,Divider,EmptyState,Inline,Notice,Panel,PathField,RadioGroup,ResizablePanels,Stack,Text,TextField,TreeView,type TreeViewNode} from '@mono-ui/core';
import {resourcePaths} from './ResourceExamples.js';
import './showcase-resources.css';

type ResourceMode='normal'|'empty'|'long';
type PickerOutcome='success'|'cancel'|'failure';
interface ResourcePreview {name:string;path:string;kind:string;size:string;description:string;}
const resources={
 brief:{name:'品牌视觉规范 · 设计说明.txt',path:"E:\\合成资源\\设计文档\\品牌视觉规范 '初稿'.txt",kind:'文本说明',size:'2.4 KB',description:'这是项目设计交付的合成说明。使用中性色、明确层级与共享组件，保持不同页面的交互一致。'},
 palette:{name:'主题与颜色清单.txt',path:'E:\\合成资源\\设计文档\\主题与颜色清单.txt',kind:'文本说明',size:'1.2 KB',description:'浅色与深色使用同一份结构。颜色来自共享语义参数，内容不访问磁盘。'},
 chinese:{name:'很长的中文资源名称用于检查目录缩进和窄窗口预览中的清晰层级与完整路径.txt',path:resourcePaths.chinese,kind:'长中文样例',size:'3.8 KB',description:'长名称、空格与引号均为合成内容。树焦点可独立移动，右侧始终只读取已接受的选择。'},
 english:{name:'ContinuousEnglishResourceNameWithoutBreaksAndWithMoreCharacters.txt',path:resourcePaths.english,kind:'长路径样例',size:'4.1 KB',description:'这份长路径是普通字符串，可在只读路径输入中选取、浏览和复制。不会解析目录或检查是否存在。'},
 cover:{name:'封面排版说明.txt',path:'E:\\合成资源\\导出材料\\封面排版说明.txt',kind:'交付说明',size:'840 B',description:'封面包含标题、版本与日期三个层级；该预览仅为内存文本，不显示或读取真实文件。'},
} satisfies Readonly<Record<string,ResourcePreview>>;
const resourceById:Readonly<Record<string,ResourcePreview>>=resources;
const normalNodes:readonly TreeViewNode[]=[
 {id:'design',label:'设计资源',selectable:false,children:[
  {id:'documents',label:'设计文档',selectable:false,children:[{id:'brief',label:resources.brief.name},{id:'palette',label:resources.palette.name}]},
  {id:'long-names',label:'长名称与路径',selectable:false,children:[{id:'chinese',label:resources.chinese.name},{id:'english',label:resources.english.name}]},
 ]},
 {id:'exports',label:'导出材料',selectable:false,children:[{id:'cover',label:resources.cover.name}]},
 {id:'locked',label:'归档资源（禁用）',disabled:true,selectable:false,children:[{id:'locked-file',label:'仅供查看的旧规范.txt'}]},
 {id:'reference',label:'资源分组说明（不可选）',selectable:false},
];
const longNodes:readonly TreeViewNode[]=[{id:'long-root',label:'合成资源 · 长路径检查',selectable:false,children:[{id:'chinese',label:resources.chinese.name},{id:'english',label:resources.english.name}]}];

/** All values and picker work belong to this mounted demonstration only. */
export function ShowcaseResources(){
 const [mode,setMode]=useState<ResourceMode>('normal');
 const [expanded,setExpanded]=useState<readonly string[]>(['design','documents','long-names','exports','locked','long-root']);
 const [selected,setSelected]=useState<string|null>('brief');
 const [size,setSize]=useState(40),[commit,setCommit]=useState('尚未调整');
 const [path,setPath]=useState(resources.brief.path),[outcome,setOutcome]=useState<PickerOutcome>('success');
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[result,setResult]=useState('可手动输入，或模拟选择一份合成资源。');
 const [settingsOpen,setSettingsOpen]=useState(false),[readOnly,setReadOnly]=useState(false),[disabled,setDisabled]=useState(false);
 const alive=useRef(true),revision=useRef(0),active=useRef<{id:number;timer:ReturnType<typeof setTimeout>}|null>(null);
 const sequence=useRef(0);
 const invalidate=()=>{
  revision.current++;
  if(active.current)clearTimeout(active.current.timer);
  active.current=null;
  if(alive.current)setBusy(false);
 };
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;invalidate();};},[]);
 const changePath=(value:string)=>{invalidate();setPath(value);setResult('已接受手动路径，仅更新本次演示内存状态。');};
 const browse=()=>{
  if(active.current||disabled||readOnly)return;
  const id=++sequence.current,version=revision.current,requestedOutcome=outcome;
  const current=()=>alive.current&&revision.current===version&&active.current?.id===id;
  // Ownership is synchronous, so a second click cannot launch a duplicate task.
  const timer=setTimeout(()=>{
   if(!current())return;
   try{
    if(requestedOutcome==='failure')throw new Error('模拟选择失败：合成选择器暂时不可用。原路径保留，请重试。');
    if(requestedOutcome==='cancel'){setResult('已取消模拟选择，保留当前路径。');return;}
    setPath(resourcePaths.B);setResult('已接受模拟选择：资源 B。仅更新本次演示内存状态。');
   }catch(problem){if(current()){setError(problem instanceof Error?problem.message:'模拟选择失败，请重试。');setResult('本次模拟失败，路径未改变。');}}
   finally{if(current()){active.current=null;setBusy(false);}}
  },700);
  active.current={id,timer};setBusy(true);setError('');setResult('正在模拟选择，不会打开系统选择器。');
 };
 const changeMode=(next:ResourceMode)=>{
  invalidate();setMode(next);setError('');
  setSelected(next==='empty'?null:next==='long'?'english':'brief');
  setExpanded(['design','documents','long-names','exports','locked','long-root']);
  setResult('已切换合成资源样例；导入路径仍保留当前内存值。');
 };
 const nodes=mode==='empty'?[]:mode==='long'?longNodes:normalNodes;
 const preview=selected?resourceById[selected]:undefined;
 return <div data-testid="showcase-resources"><Stack gap={5}>
  <Inline gap={3} wrap>
   <Badge>合成资源 · 不读取磁盘</Badge>
   <Button size="sm" variant={mode==='normal'?'secondary':'ghost'} aria-pressed={mode==='normal'} onClick={()=>changeMode('normal')}>正常资源</Button>
   <Button size="sm" variant={mode==='empty'?'secondary':'ghost'} aria-pressed={mode==='empty'} onClick={()=>changeMode('empty')}>空资源</Button>
   <Button size="sm" variant={mode==='long'?'secondary':'ghost'} aria-pressed={mode==='long'} onClick={()=>changeMode('long')}>长路径</Button>
   {mode!=='normal'&&<ActionButton action="refresh" label="恢复正常资源" size="sm" onClick={()=>changeMode('normal')}/>}
  </Inline>
  <section id="showcase-resource-panels" className="showcase-resource-panels" aria-label="资源树与预览">
   <ResizablePanels primaryLabel="展厅资源目录" secondaryLabel="已选资源预览" primarySize={size} onSizeChange={setSize} onSizeCommit={value=>setCommit(`${value.toFixed(1)}%`)}
    primary={<div id="showcase-resource-tree"><Stack gap={3}>
     <Text size="label">资源目录</Text>
     <TreeView label="展厅合成资源树" nodes={nodes} expandedIds={expanded} onExpandedChange={setExpanded} selectedId={selected} onSelectedChange={setSelected} emptyMessage="当前样例没有资源，请点击“恢复正常资源”。"/>
     <Text size="small" tone="secondary">方向键浏览 · Enter / Space 选择</Text>
    </Stack></div>}
    secondary={<div id="showcase-resource-preview"><Stack gap={4}>
     <Inline gap={3} wrap><Text size="label">资源预览</Text><Badge tone={preview?'positive':'neutral'}>{preview?'已接受选择':'未选择'}</Badge></Inline>
     {preview?<>
      <h2><span aria-label="展厅预览资源名称">{preview.name}</span></h2>
      <Text>{preview.description}</Text>
      <DetailList items={[{label:'资源类型',value:preview.kind},{label:'示例大小',value:preview.size},{label:'更新日期',value:'2026-10-24'},{label:'数据来源',value:'本次演示内存样例'}]}/>
      <PathField label="所选资源路径" value={preview.path} onValueChange={()=>{}} onBrowse={()=>{}} readOnly description="只读原始路径，可选取与复制；不检查文件是否存在。"/>
      <Divider/>
      <TextField label="预览备注" placeholder="拖动分栏后，这份局部草稿仍保留"/>
     </>:<EmptyState title="尚未选择资源" description="恢复正常资源，或从左侧选择一份合成说明。" action={<Button onClick={()=>changeMode('normal')}>恢复正常资源</Button>}/>}
    </Stack></div>}/>
  </section>
  <section id="showcase-resource-path"><Panel title="导入路径" description="模拟选择，不读取真实文件，也不会打开系统选择器。"><Stack gap={4}>
   <PathField label="导入路径（模拟选择）" value={path} onValueChange={changePath} onBrowse={browse} busy={busy} readOnly={readOnly} disabled={disabled} description="支持手动输入与清除；模拟成功返回合成 UNC 路径，取消保留原值。"/>
   {error&&<Notice tone="danger" title="模拟路径选择未完成">{error}<Inline gap={3} wrap><ActionButton action="refresh" label="重试模拟选择" onClick={browse} disabled={busy||readOnly||disabled}/><Text size="small">可在演示设置中改为“成功”后重试。</Text></Inline></Notice>}
   <Text size="small" tone="secondary"><span aria-label="展厅路径选择结果">{result}</span></Text>
  </Stack></Panel></section>
  <Collapsible title="演示设置" description="选择结果、只读与禁用只影响本页样例。" open={settingsOpen} onOpenChange={setSettingsOpen}><Stack gap={4}>
   <RadioGroup label="模拟选择结果" value={outcome} onValueChange={value=>setOutcome(value as PickerOutcome)} disabled={busy} options={[{value:'success',label:'成功：返回合成路径'},{value:'cancel',label:'取消：保留当前路径'},{value:'failure',label:'失败：保留错误与重试入口'}]}/>
   <Inline gap={3} wrap>
    <Checkbox label="导入路径只读" checked={readOnly} onCheckedChange={value=>{invalidate();setReadOnly(value===true);setResult('已更新只读状态，旧模拟选择已作废。');}}/>
    <Checkbox label="禁用导入路径" checked={disabled} onCheckedChange={value=>{invalidate();setDisabled(value===true);setResult('已更新禁用状态，旧模拟选择已作废。');}}/>
    <Button onClick={()=>changePath('')}>设置空路径</Button>
    <Button onClick={()=>changePath(resourcePaths.chinese)}>设置长中文路径</Button>
   </Inline>
   <Text size="small">已接受目录宽度：<span aria-label="展厅目录宽度">{size.toFixed(1)}%</span> · 最近完成调整：{commit}。分隔条支持拖动、左右键及 Home / End。</Text>
  </Stack></Collapsible>
 </Stack></div>;
}
