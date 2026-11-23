import React,{StrictMode,useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Button,Checkbox,ConfirmDialog,Dialog,DropdownMenu,IconButton,Inline,LogView,Notice,Page,ResizablePanels,SegmentedControl,SelectField,Stack,Tabs,Text,TextField,ThemeProvider,Toggle,Tooltip,TooltipProvider,TreeView} from '@sukit/core';
import type {DialogHandle} from '@sukit/core';
import '@sukit/core/styles.css';

function EagerField(){
 const input=useRef<HTMLInputElement>(null);
 useLayoutEffect(()=>{input.current?.focus();},[]);
 useEffect(()=>{input.current?.focus();},[]);
 return <input ref={input} autoFocus aria-label="嵌套字段"/>;
}
function Contract(){
 const [open,setOpen]=useState(false),[confirm,setConfirm]=useState(false),[visits,setVisits]=useState(0);
 const [checked,setChecked]=useState(false),[toggled,setToggled]=useState(false),[tab,setTab]=useState<string|null>('general'),[note,setNote]=useState('');
 const [mode,setMode]=useState('auto'),[expanded,setExpanded]=useState<readonly string[]>(['root']),[selectedNode,setSelectedNode]=useState<string|null>('leaf-a'),[follow,setFollow]=useState(true);
 const params=new URLSearchParams(location.search),eager=params.has('eager'),modeless=params.has('modeless');
 const activateOnMount=useCallback((handle:DialogHandle|null)=>{handle?.activate();},[]);
 return <Page><Stack gap={5}>
  <Inline>
   <Tooltip content="直接方式的补充说明"><Button onClick={()=>setOpen(true)}>直接方式</Button></Tooltip>
   <DropdownMenu tooltip="参数操作说明" trigger={<IconButton label="参数操作" icon="more"/>} items={[
    {id:'check',label:'检查准备参数',onSelect:()=>{void Promise.resolve().then(()=>setOpen(true));}},
   ]}/>
   <Tooltip content="原生工具入口说明"><Button onClick={()=>setVisits(value=>value+1)}>原生工具入口</Button></Tooltip>
   <Button onClick={()=>setConfirm(true)}>打开确认</Button>
  </Inline>
  <output aria-label="工具访问次数">{visits}</output>
  <Button treatment="text">文字动作</Button>
  <SegmentedControl label="显示范围" value="common" onValueChange={()=>{}} options={[{value:'common',label:'常用'},{value:'all',label:'全部'}]}/>
  <Notice tone="positive" onDismiss={()=>{}}>已完成操作。</Notice>
  <Tabs label="示例标签页" value={tab} onValueChange={setTab} items={[
   {value:'general',label:'常规参数',content:<Text>常规参数内容</Text>},
   {value:'advanced',label:'高级参数',content:<Text>高级参数内容</Text>},
  ]}/>
  <Checkbox label="保持后台刷新" checked={checked} onCheckedChange={next=>setChecked(Boolean(next))}/>
  <Toggle label="启用剪贴板同步" checked={toggled} onCheckedChange={setToggled}/>
  <TextField label="输入探针" value={note} onChange={event=>setNote(event.target.value)}/>
  <Inline>
   <Button onClick={()=>document.getElementById('focus-select-probe')?.focus()}>跳转选择框</Button>
   <SelectField id="focus-select-probe" label="运行模式" value={mode} onValueChange={setMode} options={[{value:'auto',label:'自动'},{value:'manual',label:'手动'}]}/>
  </Inline>
  <ResizablePanels primaryLabel="焦点分栏主区" secondaryLabel="焦点分栏副区" defaultPrimarySize={50}
   primary={<TreeView label="焦点树" expandedIds={expanded} onExpandedChange={setExpanded} selectedId={selectedNode} onSelectedChange={setSelectedNode}
    nodes={[{id:'root',label:'根节点',children:[{id:'leaf-a',label:'子节点 A'},{id:'leaf-b',label:'子节点 B'}]}]}/>}
   secondary={<LogView label="焦点日志" streamKey="focus-log" follow={follow} onFollowChange={setFollow} viewportHeight={140}
    entries={[{id:'l1',timestamp:'12:00:01',level:'info',message:'日志行一'},{id:'l2',timestamp:'12:00:02',level:'info',message:'日志行二'}]}/>}/>
  <Dialog ref={modeless?activateOnMount:undefined} modal={!modeless} open={open} onOpenChange={setOpen} title="准备参数检查"><Text>请选择一个 .gpc 项目文件。</Text>{eager&&<EagerField/>}</Dialog>
  <ConfirmDialog open={confirm} onOpenChange={setConfirm} title="确认处理" description="确认后执行操作。" onConfirm={()=>setConfirm(false)}>{eager&&<EagerField/>}</ConfirmDialog>
 </Stack></Page>;
}
const content=<TooltipProvider><Contract/></TooltipProvider>;
createRoot(document.getElementById('root')!).render(<StrictMode>{new URLSearchParams(location.search).has('no-theme')?content:<ThemeProvider>{content}</ThemeProvider>}</StrictMode>);
