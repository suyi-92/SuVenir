import React,{useState} from 'react';
import {Collapsible,Button,Checkbox,CodeBlock,EmptyState,Inline,Panel,PathField,ResizablePanels,Stack,Text,TextField,TreeView,type TreeViewNode} from '@mono-ui/core';
import {resourcePaths} from './ResourceExamples.js';

// Identity, display text and literal paths are intentionally separate.
const initialNodes:readonly TreeViewNode[]=[
 {id:'workspace',label:'合成工作区',children:[
  {id:'source',label:'资源分组',selectable:false,children:[
   {id:'resource-a',label:'资源 A'},
   {id:'resource-b',label:'资源 B'},
   {id:'nested',label:'多层分组',selectable:false,children:[
    {id:'resource-chinese',label:'很长的中文资源名称用于检查缩进与窄容器中的可读性和焦点边界'},
    {id:'resource-english',label:'ContinuousEnglishResourceNameWithoutBreaksAndWithMoreCharacters'},
   ]},
  ]},
  {id:'duplicate-a',label:'同名资源'},
  {id:'duplicate-b',label:'同名资源',children:[]},
 ]},
 {id:'restricted',label:'禁用分支',disabled:true,children:[
  {id:'disabled-resource',label:'继承禁用的资源'},
  {id:'disabled-group',label:'继承禁用的分组',selectable:false,children:[{id:'disabled-deep',label:'禁用的多层后代'}]},
 ]},
 {id:'unselectable-leaf',label:'仅供浏览的说明',selectable:false,children:[]},
];
const previews:Record<string,{path:string;description:string}>={
 workspace:{path:'E:\\合成资源',description:'可选择父节点。选择只更新预览；展开由图标或左右键单独请求。'},
 'resource-a':{path:resourcePaths.A,description:'资源 A 的内存说明，包含中文与单引号。'},
 'resource-b':{path:resourcePaths.B,description:'资源 B 的内存说明，路径为 UNC 合成原串并保留双引号。'},
 'resource-chinese':{path:resourcePaths.chinese,description:'前后空格、中文和引号均保留；此处不会解析或访问路径。'},
 'resource-english':{path:resourcePaths.english,description:'长连续英文路径仅作为字符串展示与复制。'},
 'duplicate-a':{path:'E:\\合成资源\\第一组\\同名.txt',description:'同名标签的第一个稳定 ID。'},
 'duplicate-b':{path:'E:\\合成资源\\第二组\\同名.txt',description:'同名标签的第二个稳定 ID；空 children 仍为叶节点。'},
 restricted:{path:'E:\\合成资源\\受限组',description:'外部状态仍可选中禁用节点；用户不能请求修改它。'},
 'disabled-resource':{path:'E:\\合成资源\\受限组\\说明.txt',description:'有效禁用继承祖先，仍可以由键盘发现。'},
 'disabled-deep':{path:'E:\\合成资源\\受限组\\多层\\说明.txt',description:'多层后代同样继承禁用。'},
};
function findNode(nodes:readonly TreeViewNode[],id:string|null):TreeViewNode|undefined{
 for(const node of nodes){if(node.id===id)return node;const nested=findNode(node.children??[],id);if(nested)return nested;}
}
function removeNode(nodes:readonly TreeViewNode[],id:string):readonly TreeViewNode[]{
 return nodes.filter(node=>node.id!==id).map(node=>node.children?{...node,children:removeNode(node.children,id)}:node);
}

// Accepted state belongs to ComponentsPage, so changing category only unmounts
// transient DOM focus, drafts and scroll. No resource picker state is shared.
export function useTreeExamples(){
 const [nodes,setNodes]=useState(initialNodes),[expandedIds,setExpandedIds]=useState<readonly string[]>(['workspace','source','restricted']);
 const [selectedId,setSelectedId]=useState<string|null>('resource-a'),[size,setSize]=useState(42);
 const [rejectExpansion,setRejectExpansion]=useState(false),[rejectSelection,setRejectSelection]=useState(false);
 const [expansionRequests,setExpansionRequests]=useState(0),[selectionRequests,setSelectionRequests]=useState(0);
 return {nodes,expandedIds,selectedId,size,rejectExpansion,rejectSelection,expansionRequests,selectionRequests,
  setExpandedIds,setSelectedId,setSize,setRejectExpansion,setRejectSelection,
  requestExpanded:(next:readonly string[])=>{setExpansionRequests(value=>value+1);if(!rejectExpansion)setExpandedIds(next);},
  requestSelected:(next:string|null)=>{setSelectionRequests(value=>value+1);if(!rejectSelection)setSelectedId(next);},
  deleteSelected:()=>{if(selectedId!==null)setNodes(current=>removeNode(current,selectedId));},
  replaceData:()=>setNodes(initialNodes.map(node=>node.id==='workspace'?{...node,label:'替换后的合成工作区'}:node)),
  clearData:()=>setNodes([]),restoreData:()=>setNodes(initialNodes),
 };
}
type TreeState=ReturnType<typeof useTreeExamples>;

function TreePreview({state}:{state:TreeState}){
 const node=findNode(state.nodes,state.selectedId),preview=node&&node.selectable!==false?previews[node.id]:undefined;
 return <Stack gap={4}>
  <Text size="label">已接受选择的资源预览</Text>
  {node&&preview?<>
   <Text as="div"><span aria-label="树资源预览名称">{node.label}</span></Text>
   <PathField label="树资源原始路径" value={preview.path} onValueChange={()=>{}} onBrowse={()=>{}} readOnly description="只读原始模拟路径，可聚焦、选取和复制；不读取真实文件。"/>
   <Text>{preview.description}</Text>
  </>:<EmptyState title={state.selectedId===null?'尚未选择资源':'已选资源不可用'} description={state.selectedId===null?'使用鼠标、Enter 或 Space 请求选择；方向键只移动焦点。':'父级选择保持原值，当前数据中已无可用的对应资源。请明确选择其他资源或恢复数据。'}/>}
  <TextField label="树预览局部草稿" placeholder="调整双栏或缩窄容器后保留"/>
  <div className="lab-resource-copy ui-scroll-area" tabIndex={0} aria-label="树资源说明滚动区">
   {Array.from({length:8},(_,index)=><Text as="p" key={index}>合成说明 {index+1}：方向键浏览不会改变预览，父级接受选择才更新名称与路径。调整分栏保留内容挂载与滚动，不读取文件、不写入真实存档。</Text>)}
  </div>
 </Stack>;
}

export function TreeExamples({state}:{state:TreeState}){
 const [narrow,setNarrow]=useState(false);
 return <div data-testid="tree-examples"><Panel title="树形资源浏览" description="TreeView 受控展开与单选，配合可调整双栏和只读路径。第八轮新增，纳入内部固定 0.4.0；旧固定 0.3.0 不包含此能力。"><Stack gap={5}>
  <Text size="small" tone="secondary">模拟资源，不读取真实文件。方向键只移焦；点击行或 Enter / Space 请求选择，不自动展开。不可选择分组的默认动作是展开或收起。</Text>
  <Inline gap={3} wrap><Checkbox label="树示例使用 360px 窄容器" checked={narrow} onCheckedChange={value=>setNarrow(value===true)}/><Text size="small">已接受主栏比例：<span aria-label="树主栏比例">{state.size.toFixed(2)}%</span></Text></Inline>
  <div className="lab-resource-container" data-narrow={narrow||undefined}>
   <ResizablePanels primaryLabel="树形资源主栏" secondaryLabel="树资源预览" primarySize={state.size} onSizeChange={state.setSize}
    primary={<TreeView label="合成资源树" nodes={state.nodes} expandedIds={state.expandedIds} onExpandedChange={state.requestExpanded} selectedId={state.selectedId} onSelectedChange={state.requestSelected} emptyMessage="暂无资源，可通过下方控制恢复合成树。"/>}
    secondary={<TreePreview state={state}/>}/>
  </div>
  <Text as="div" size="mono">已接受 ID：<span aria-label="树已接受选择">{state.selectedId??'null'}</span> · 展开请求：<span aria-label="树展开请求次数">{state.expansionRequests}</span> · 选择请求：<span aria-label="树选择请求次数">{state.selectionRequests}</span></Text>
  <div className="lab-code-example" data-testid="tree-controls"><Collapsible keepMounted title={"树状态与数据控制"}><Stack gap={4}>
   <Inline gap={3} wrap><Checkbox label="拒绝树展开请求" checked={state.rejectExpansion} onCheckedChange={value=>state.setRejectExpansion(value===true)}/><Checkbox label="拒绝树选择请求" checked={state.rejectSelection} onCheckedChange={value=>state.setRejectSelection(value===true)}/></Inline>
   <Inline gap={3} wrap>
    <Button onClick={()=>state.setSelectedId('resource-b')}>外部选择资源 B</Button>
    <Button onClick={()=>state.setSelectedId(null)}>外部清空树选择</Button>
    <Button onClick={()=>state.setExpandedIds([])}>折叠全部树节点</Button>
    <Button onClick={()=>state.setExpandedIds(state.expandedIds.filter(id=>id!=='source'))}>隐藏已选资源分组</Button>
    <Button onClick={state.deleteSelected} disabled={state.selectedId===null}>从树中删除已选资源</Button>
    <Button onClick={state.replaceData}>替换合成树数据</Button>
    <Button onClick={state.clearData}>清空合成树</Button>
    <Button onClick={state.restoreData}>恢复合成树</Button>
   </Inline>
   <Text size="small" tone="secondary">外部操作不会请求业务回调或把焦点拉回树。折叠只隐藏资源，保留选择及预览；删除已选资源后显示不可用，不替选其他资源。切分类保留已接受的展开、选择与比例。</Text>
  </Stack></Collapsible></div>
  <div className="lab-code-example"><Collapsible keepMounted title={"查看 TreeView 调用方式"}><CodeBlock>{`const [expandedIds, setExpandedIds] = useState<readonly string[]>([]);
const [selectedId, setSelectedId] = useState<string | null>(null);
<TreeView label="资源" nodes={nodes}
  expandedIds={expandedIds} onExpandedChange={setExpandedIds}
  selectedId={selectedId} onSelectedChange={setSelectedId} />
// 预览只从已接受 selectedId 查当前节点与原始路径；路径不另存状态。
// 禁用继承祖先；selectable=false 仅影响当前节点。
// 内部 0.4.0 包含 TreeView、PathField、ResizablePanels；旧固定 0.3.0 不含这些接口。`}</CodeBlock></Collapsible></div>
 </Stack></Panel></div>;
}
