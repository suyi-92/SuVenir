import React,{useEffect,useId,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {Icon} from '../icons.js';
import {isPointerInteraction,retainInputModality,shouldClearPointerFocus} from '../input-modality.js';
import {useScrollArea} from '../scroll-area.js';

export interface TreeViewNode {
 id:string;
 label:string;
 children?:readonly TreeViewNode[];
 disabled?:boolean;
 selectable?:boolean;
}
export interface TreeViewProps {
 label:string;
 nodes:readonly TreeViewNode[];
 expandedIds:readonly string[];
 onExpandedChange:(next:readonly string[])=>void;
 selectedId:string|null;
 onSelectedChange:(next:string|null)=>void;
 emptyMessage?:string;
}
interface Entry {node:TreeViewNode;parent:string|null;ancestors:readonly string[];disabled:boolean;level:number;position:number;count:number}
interface Index {entries:Map<string,Entry>;invalid:boolean}
function indexNodes(nodes:readonly TreeViewNode[]):Index {
 const entries=new Map<string,Entry>();let invalid=false;
 const visit=(siblings:readonly TreeViewNode[],parent:string|null,ancestors:readonly string[],disabled:boolean)=>{
  siblings.forEach((node,position)=>{
   if(typeof node.id!=='string'||node.id.length===0||entries.has(node.id)){invalid=true;return;}
   const entry={node,parent,ancestors,disabled:disabled||Boolean(node.disabled),level:ancestors.length+1,position:position+1,count:siblings.length};
   entries.set(node.id,entry);
   if(node.children?.length)visit(node.children,node.id,[...ancestors,node.id],entry.disabled);
  });
 };
 visit(nodes,null,[],false);return {entries,invalid};
}
const isBranch=(entry:Entry)=>Boolean(entry.node.children?.length);
// Encode UTF-16 units without interpreting caller IDs as CSS selectors or IDREF tokens.
const domKey=(id:string)=>Array.from({length:id.length},(_,i)=>id.charCodeAt(i).toString(16)).join('-');
function reveal(root:HTMLDivElement,item:HTMLElement){
 const row=item.firstElementChild??item,bounds=root.getBoundingClientRect(),rect=row.getBoundingClientRect();
 const left=bounds.left+root.clientLeft,top=bounds.top+root.clientTop,right=left+root.clientWidth,bottom=top+root.clientHeight;
 if(rect.top<top||rect.height>root.clientHeight)root.scrollTop+=rect.top-top;
 else if(rect.bottom>bottom)root.scrollTop+=rect.bottom-bottom;
 // Narrow panels keep a readable row width. Reveal its start and label using
 // this tree's own scroll offsets; never scroll the page or either outer panel.
 if(rect.left<left||(rect.width>root.clientWidth&&rect.right>right))root.scrollLeft+=rect.left-left;
 else if(rect.right>right)root.scrollLeft+=rect.right-right;
}
interface FocusProps {root:React.RefObject<HTMLDivElement|null>;index:Index;visible:readonly string[];entryId:string|undefined;children:React.ReactNode}
interface Snapshot {active:Element;document:Document;id:string|null;previous:Index;visible:readonly string[]}
/** React's pre-mutation snapshot captures ownership before a focused row disappears. */
class TreeFocusBoundary extends React.Component<FocusProps,Record<string,never>,Snapshot|null> {
 state:Record<string,never>={};
 getSnapshotBeforeUpdate(previous:FocusProps):Snapshot|null {
  const root=this.props.root.current,doc=root?.ownerDocument,active=doc?.activeElement;
  if(!root||!doc||!active||!root.contains(active))return null;
  return {active,document:doc,id:active===root?null:active.getAttribute('data-tree-id'),previous:previous.index,visible:previous.visible};
 }
 componentDidUpdate(_previous:FocusProps,_state:Record<string,never>,snapshot:Snapshot|null){
  if(!snapshot)return;
  const root=this.props.root.current;if(!root)return;
  const current=snapshot.document.activeElement;
  // A field, external control or newly opened Dialog can win focus in this commit.
  if(current&&current!==snapshot.active&&current!==snapshot.document.body&&current!==snapshot.document.documentElement)return;
  if(snapshot.id!==null&&this.props.visible.includes(snapshot.id)&&current===snapshot.active&&snapshot.active.isConnected)return;
  if(snapshot.id===null&&!this.props.visible.length)return;
  const visible=new Set(this.props.visible);
  let targetId=snapshot.id!==null&&visible.has(snapshot.id)?snapshot.id:undefined;
  if(!targetId&&snapshot.id!==null){
   const before=this.props.index.entries.get(snapshot.id)??snapshot.previous.entries.get(snapshot.id),position=snapshot.visible.indexOf(snapshot.id);
   targetId=before&&[...before.ancestors].reverse().find(id=>visible.has(id));
   if(!targetId&&position>=0)targetId=snapshot.visible.slice(position+1).find(id=>visible.has(id))??snapshot.visible.slice(0,position).reverse().find(id=>visible.has(id));
  }
  targetId??=this.props.entryId;
  const target=targetId===undefined?root:Array.from(root.querySelectorAll<HTMLElement>('[data-tree-id]')).find(item=>item.dataset.treeId===targetId);
  if(target?.isConnected&&!target.closest('[hidden],[inert]')){target.focus({preventScroll:true});if(target!==root)reveal(root,target);}
 }
 render(){return this.props.children;}
}

/** Controlled, single-select in-memory tree. Navigation never changes selection. */
export function TreeView({label,nodes,expandedIds,onExpandedChange,selectedId,onSelectedChange,emptyMessage='暂无资源'}:TreeViewProps){
 useLayoutEffect(()=>(typeof document!=='undefined'?retainInputModality(document):undefined),[]);
 const index=useMemo(()=>indexNodes(nodes),[nodes]),root=useRef<HTMLDivElement>(null),instance=useId();
 const scrollRef=useScrollArea(root);
 const [focusedId,setFocusedId]=useState<string|null>(null),[pointerFocusedId,setPointerFocusedId]=useState<string|null>(null),[treePointerFocus,setTreePointerFocus]=useState(false),composing=useRef(false);
 const prefix=useRef(''),timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
 const clearPrefix=()=>{prefix.current='';if(timer.current!==undefined)clearTimeout(timer.current);timer.current=undefined;};
 useEffect(()=>{clearPrefix();return clearPrefix;},[nodes]);
 const diagnostic=useRef(false);
 useEffect(()=>{
  if(index.invalid&&!diagnostic.current)console.warn('TreeView：树数据无效，整棵树的节点 ID 必须是唯一的非空字符串。');
  diagnostic.current=index.invalid;
 },[index.invalid]);
 const expanded=new Set(expandedIds.filter(id=>{const entry=index.entries.get(id);return entry&&isBranch(entry);}));
 const visible:string[]=[];
 const collect=(siblings:readonly TreeViewNode[])=>{for(const node of siblings){visible.push(node.id);if(node.children?.length&&expanded.has(node.id))collect(node.children);}};
 if(!index.invalid)collect(nodes);
 const visibleSet=new Set(visible),selected=selectedId===null?undefined:index.entries.get(selectedId);
 const acceptedSelection=selected?.node.selectable===false?undefined:selected;
 const entryId=acceptedSelection?(visibleSet.has(acceptedSelection.node.id)?acceptedSelection.node.id:[...acceptedSelection.ancestors].reverse().find(id=>visibleSet.has(id))??visible[0]):visible[0];
 const tabId=focusedId!==null&&visibleSet.has(focusedId)?focusedId:entryId;
 const focus=(id:string|undefined)=>{
  if(id===undefined)return;
  const container=root.current,target=container&&Array.from(container.querySelectorAll<HTMLElement>('[data-tree-id]')).find(item=>item.dataset.treeId===id);
  if(container&&target){target.focus({preventScroll:true});reveal(container,target);}
 };
 const toggle=(entry:Entry)=>{
  if(entry.disabled||!isBranch(entry)||index.invalid)return;
  const next=new Set(expanded);if(next.has(entry.node.id))next.delete(entry.node.id);else next.add(entry.node.id);
  onExpandedChange([...next]);
 };
 const activate=(entry:Entry)=>{
  if(entry.disabled||index.invalid)return;
  if(entry.node.selectable===false){if(isBranch(entry))toggle(entry);}
  else if(selectedId!==entry.node.id)onSelectedChange(entry.node.id);
 };
 const keyDown=(event:React.KeyboardEvent<HTMLDivElement>,entry:Entry)=>{
  if(event.target!==event.currentTarget||event.ctrlKey||event.metaKey||event.altKey||event.nativeEvent.isComposing||event.nativeEvent.keyCode===229||composing.current)return;
  const id=entry.node.id,position=visible.indexOf(id),key=event.key;
  if(['ArrowUp','ArrowDown','Home','End','ArrowLeft','ArrowRight','Enter',' '].includes(key)){
   event.preventDefault();event.stopPropagation();clearPrefix();
   if(key==='ArrowUp')focus(visible[Math.max(0,position-1)]);
   else if(key==='ArrowDown')focus(visible[Math.min(visible.length-1,position+1)]);
   else if(key==='Home')focus(visible[0]);
   else if(key==='End')focus(visible.at(-1));
   else if(key==='ArrowRight'){
    if(isBranch(entry)){if(expanded.has(id))focus(entry.node.children?.[0]?.id);else toggle(entry);}
   }else if(key==='ArrowLeft'){
    if(isBranch(entry)&&expanded.has(id))toggle(entry);else focus(entry.parent??undefined);
   }else if(!event.repeat)activate(entry);
   return;
  }
  // Ignore Dead/Process/Unidentified keys and all control characters. Space activates.
  if(Array.from(key).length!==1||/[\p{Cc}\p{Cf}]/u.test(key))return;
  event.preventDefault();event.stopPropagation();
  const character=key.toLocaleLowerCase(),repeated=prefix.current.length>0&&Array.from(prefix.current).every(part=>part===character);
  prefix.current=repeated?character:prefix.current+character;
  const match=prefix.current;
  if(timer.current!==undefined)clearTimeout(timer.current);
  timer.current=setTimeout(()=>{prefix.current='';timer.current=undefined;},1000);
  // Continuing a multi-character prefix may keep the current match; a new
  // single character starts at the next row and cycles through matching labels.
  const order=Array.from(match).length>1?[...visible.slice(position),...visible.slice(0,position)]:[...visible.slice(position+1),...visible.slice(0,position+1)];
  focus(order.find(candidate=>index.entries.get(candidate)!.node.label.toLocaleLowerCase().startsWith(match)));
 };
 const renderNodes=(siblings:readonly TreeViewNode[]):React.ReactNode=>siblings.map(node=>{
  const entry=index.entries.get(node.id)!,branch=isBranch(entry),open=branch&&expanded.has(node.id),labelId=`${instance}-tree-${domKey(node.id)}`;
  return <div key={node.id} className="ui-tree-item" role="treeitem" data-tree-id={node.id} data-pointer-focus={pointerFocusedId===node.id?'':undefined} tabIndex={tabId===node.id?0:-1}
   aria-labelledby={labelId} aria-level={entry.level} aria-posinset={entry.position} aria-setsize={entry.count}
   aria-expanded={branch?open:undefined} aria-selected={node.selectable===false?undefined:acceptedSelection?.node.id===node.id}
   aria-disabled={entry.disabled||undefined} onKeyDown={event=>keyDown(event,entry)}>
   <div className="ui-tree-row" onClick={event=>{event.stopPropagation();setPointerFocusedId(node.id);focus(node.id);activate(entry);}}>
    <span className="ui-tree-toggle" data-tree-toggle={branch?'':undefined} aria-hidden="true" onClick={branch?event=>{event.stopPropagation();setPointerFocusedId(node.id);focus(node.id);toggle(entry);}:undefined}>
     {branch&&<Icon name="chevron" size={14}/>}
    </span>
    <Icon name={branch?'folder':'file'} size={16}/><span id={labelId} className="ui-tree-label">{node.label}</span>
   </div>
   {open&&<div role="group" className="ui-tree-group">{renderNodes(node.children!)}</div>}
  </div>;
 });
 const hasItems=visible.length>0,descriptionId=`${instance}-tree-empty`;
 return <TreeFocusBoundary root={root} index={index} visible={visible} entryId={entryId}>
  <div ref={scrollRef} className="ui-tree" role={hasItems?'tree':'group'} aria-label={label} dir="ltr"
   data-pointer-focus={treePointerFocus?'':undefined}
   aria-describedby={hasItems?undefined:descriptionId} tabIndex={hasItems?-1:0}
   onPointerDownCapture={event=>{
    if(event.target===event.currentTarget){event.currentTarget.setAttribute('data-pointer-focus','');setTreePointerFocus(true);}
    else{const item=(event.target as Element).closest<HTMLElement>('[data-tree-id]');if(item&&event.currentTarget.contains(item)){item.setAttribute('data-pointer-focus','');setPointerFocusedId(item.dataset.treeId??null);}}
   }}
   onKeyDownCapture={event=>{
    if(shouldClearPointerFocus(event.nativeEvent)){
     (event.target as HTMLElement).removeAttribute?.('data-pointer-focus');
     event.currentTarget.removeAttribute('data-pointer-focus');
     setPointerFocusedId(null);setTreePointerFocus(false);
    }
   }}
   onFocusCapture={event=>{
    if(event.target!==event.currentTarget){
     const id=(event.target as HTMLElement).getAttribute('data-tree-id');
     setFocusedId(id);
     if(isPointerInteraction(event.currentTarget.ownerDocument)){(event.target as HTMLElement).setAttribute('data-pointer-focus','');setPointerFocusedId(id);}
    }else if(isPointerInteraction(event.currentTarget.ownerDocument)){
     event.currentTarget.setAttribute('data-pointer-focus','');setTreePointerFocus(true);
    }
   }}
   onBlurCapture={event=>{
    if(!event.currentTarget.contains(event.relatedTarget as Node|null)){setFocusedId(null);clearPrefix();composing.current=false;}
    const doc=event.currentTarget.ownerDocument;
    if(doc.activeElement!==event.target){
     (event.target as HTMLElement).removeAttribute?.('data-pointer-focus');
     if(!event.currentTarget.contains(doc.activeElement)){event.currentTarget.removeAttribute('data-pointer-focus');setPointerFocusedId(null);setTreePointerFocus(false);}
    }
   }}
   onCompositionStart={()=>{composing.current=true;clearPrefix();}} onCompositionEnd={()=>{composing.current=false;}}>
   {hasItems?renderNodes(nodes):<p id={descriptionId} className="ui-tree-empty">{index.invalid?'树数据无效':emptyMessage}</p>}
  </div>
 </TreeFocusBoundary>;
}
