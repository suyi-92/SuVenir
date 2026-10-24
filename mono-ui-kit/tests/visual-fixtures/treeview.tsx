/** Contract fixture: in-memory nodes only; no file access or application storage. */
import React,{StrictMode,useEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Button,Dialog,Inline,Page,Panel,PathField,Stack,TextField,ThemeProvider,TreeView,type TreeViewNode,type TreeViewProps} from '@mono-ui/core';
import '@mono-ui/core/styles.css';

const params=new URLSearchParams(location.search);
function freeze(nodes:TreeViewNode[]):readonly TreeViewNode[]{
 for(const node of nodes){if(node.children)freeze(node.children as TreeViewNode[]);Object.freeze(node);}
 return Object.freeze(nodes);
}
const original=freeze([
 {id:'project',label:'Alpha 项目',children:[
  {id:'alpha',label:'Alpha document'},
  {id:'group',label:'资料分组',selectable:false,children:[{id:'nested',label:'Beta nested'}]},
 ]},
 {id:'locked',label:'禁用目录',disabled:true,children:[{id:'locked-child',label:'禁用后代',children:[{id:'locked-leaf',label:'禁用深层资源'}]}]},
 {id:'beta',label:'Beta resource'},
 {id:'bravo',label:'Bravo resource'},
 {id:'same-a',label:'同名资源'},
 {id:'same-b',label:'同名资源'},
 {id:'empty-leaf',label:'空 children 叶节点',children:[]},
 {id:'unselectable',label:'不可选叶节点',selectable:false},
 {id:'emoji-a',label:'😀 第一资源'},
 {id:'emoji-b',label:'😀 第二资源'},
 {id:'long',label:'很长的中文资源名称用于验证窄容器多层缩进和连续英文 LongUnbrokenEnglishResourceNameWithoutSpacesAtAll'.repeat(3)},
 {id:' spaced ',label:'保留 ID 原文'},
]);
const clone=(nodes:readonly TreeViewNode[]):TreeViewNode[]=>nodes.map(node=>({...node,...(node.children?{children:clone(node.children)}:{})}));
function mapNode(nodes:readonly TreeViewNode[],id:string,change:(node:TreeViewNode)=>TreeViewNode):TreeViewNode[]{
 return nodes.map(node=>node.id===id?change(node):{...node,...(node.children?{children:mapNode(node.children,id,change)}:{})});
}
function remove(nodes:readonly TreeViewNode[],id:string):TreeViewNode[]{
 return nodes.filter(node=>node.id!==id).map(node=>({...node,...(node.children?{children:remove(node.children,id)}:{})}));
}
const allExpanded=Object.freeze(['project','group','locked','locked-child']);
const initial=()=>params.has('empty')?[]:params.has('all-disabled')?freeze(clone(original).map(node=>({...node,disabled:true}))):original;
function TreeContract(){
 const [nodes,setNodes]=useState<readonly TreeViewNode[]>(initial),[expanded,setExpanded]=useState<readonly string[]>(()=>Object.freeze(params.has('collapsed')?[]:(params.get('expanded')?.split(',')??[...allExpanded])));
 const [selected,setSelected]=useState<string|null>(params.get('selected')),[expRequests,setExpRequests]=useState<readonly string[][]>([]),[selectionRequests,setSelectionRequests]=useState<(string|null)[]>([]);
 const [mounted,setMounted]=useState(true),[open,setOpen]=useState(false),[outsideOpen,setOutsideOpen]=useState(false),[renders,setRenders]=useState(0),[submits,setSubmits]=useState(0);
 const timers=useRef<ReturnType<typeof setTimeout>[]>([]);
 useEffect(()=>()=>timers.current.forEach(clearTimeout),[]);
 const later=(action:()=>void)=>{timers.current.push(setTimeout(action,100));};
 const props:TreeViewProps={label:'契约资源树',nodes,expandedIds:expanded,selectedId:selected,
  onExpandedChange:next=>{setExpRequests(old=>[...old,[...next]]);if(params.has('reject-expand'))return;if(params.has('delay-expand'))later(()=>setExpanded(next));else setExpanded(next);},
  onSelectedChange:next=>{setSelectionRequests(old=>[...old,next]);if(params.has('reject-select'))return;if(params.has('delay-select'))later(()=>setSelected(next));else setSelected(next);},emptyMessage:'暂无测试资源'};
 const content=<Stack gap={4}><TextField label="树前字段"/><form onSubmit={event=>{event.preventDefault();setSubmits(value=>value+1);}}><Stack gap={4}>
  {mounted&&<TreeView {...props}/>}
  <PathField label="树后只读路径" value={String.raw`  \\server\合成资源\中文 '副本' "原串".txt  `} onValueChange={()=>{}} onBrowse={()=>{}} readOnly/>
 </Stack></form></Stack>;
 return <Page><Panel title="TreeView 契约"><Stack gap={5}>
  <div data-testid="tree-fixture-width" style={{width:params.has('narrow')?220:680,maxWidth:'100%'}}>{params.has('dialog')?<Button onClick={()=>setOpen(true)}>打开树弹窗</Button>:content}</div>
  <TextField label="树外字段"/>
  <Inline wrap>
   <Button onClick={()=>setExpanded(allExpanded)}>外部展开全部</Button><Button onClick={()=>setExpanded([])}>外部收起全部</Button>
   <Button onClick={()=>setSelected('alpha')}>外部选择子项</Button><Button onClick={()=>setSelected('locked-child')}>外部选择禁用后代</Button>
   <Button onClick={()=>setSelected('missing')}>外部选择无效</Button><Button onClick={()=>setSelected(null)}>外部清除选择</Button>
   <Button onClick={()=>setNodes(old=>mapNode(old,'alpha',node=>({...node,selectable:false})))}>不可选择子项</Button>
   <Button onClick={()=>setNodes(old=>mapNode(old,'alpha',node=>({...node,disabled:true})))}>禁用子项</Button>
   <Button onClick={()=>setNodes(old=>remove(old,'alpha'))}>删除子项</Button><Button onClick={()=>setNodes(old=>remove(old,'project'))}>删除首根</Button><Button onClick={()=>setNodes(old=>remove(old,' spaced '))}>删除末项</Button>
   <Button onClick={()=>setNodes(old=>[...old].reverse())}>重排数据</Button><Button onClick={()=>setNodes(old=>clone(old))}>替换相同数据</Button>
   <Button onClick={()=>setNodes(old=>{const next=remove(old,'alpha');return mapNode(next,'locked',node=>({...node,children:[{id:'alpha',label:'Alpha document'},...(node.children??[])]}));})}>移动子项</Button>
   <Button onClick={()=>setNodes([{id:'only',label:'唯一资源'}])}>仅保留一项</Button><Button onClick={()=>setNodes([])}>清空数据</Button>
   <Button onClick={()=>setNodes(original)}>恢复数据</Button>
   <Button onClick={()=>{setExpanded([]);setNodes([{id:'branch',label:'隐藏分支',children:[{id:'collision',label:'隐藏冲突'}]},{id:'collision',label:'同 ID 冲突'}]);}}>设置隐藏重复 ID</Button>
   <Button onClick={()=>setNodes([{id:'',label:'空 ID 节点'}])}>设置空 ID</Button>
   <Button onClick={()=>setRenders(value=>value+1)}>普通重渲染 {renders}</Button><Button onClick={()=>setMounted(old=>!old)}>切换树挂载</Button>
   <Button onClick={()=>later(()=>setExpanded([]))}>延迟外部收起</Button><Button onClick={()=>later(()=>setNodes([]))}>延迟清空数据</Button>
   <Button onClick={()=>setOutsideOpen(true)}>打开独立外层弹窗</Button>
  </Inline>
  <output aria-label="展开请求">{JSON.stringify(expRequests)}</output><output aria-label="选择请求">{JSON.stringify(selectionRequests)}</output>
  <output aria-label="父级展开">{JSON.stringify(expanded)}</output><output aria-label="父级选择">{JSON.stringify(selected)}</output>
  <output aria-label="表单提交次数">{submits}</output><output aria-label="不可变输入">{JSON.stringify(original)}</output>
  {params.has('second')&&<TreeView {...props} label="第二资源树"/>}
  {params.has('dialog')&&<Dialog open={open} onOpenChange={setOpen} title="树外围弹窗" description="树没有待取消事务，Esc 交给外围 Dialog。">{content}</Dialog>}
  <Dialog open={outsideOpen} onOpenChange={setOutsideOpen} title="独立外层弹窗" description="树更新期间已获得焦点的外部 Dialog。"><TextField label="独立弹窗字段" autoFocus/></Dialog>
 </Stack></Panel></Page>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><ThemeProvider><TreeContract/></ThemeProvider></StrictMode>);
