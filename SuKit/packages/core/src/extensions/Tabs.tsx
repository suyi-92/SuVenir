import React,{useCallback,useLayoutEffect,useRef,useState} from 'react';
import * as TabsPrimitive from '@radix-ui/react-tabs';
import {Button} from '../components.js';
import {FoldingFocusBoundary} from '../folding-focus.js';
import {retainInputModality,usePointerFocus} from '../input-modality.js';
import {useScrollArea} from '../scroll-area.js';
import {PresentationScopeContext,usePresentationScope} from '../presentation-scope.js';

export interface TabsItem {value:string;label:string;content:React.ReactNode;disabled?:boolean}
export interface TabsProps {
 label:string;
 value:string|null;
 onValueChange:(value:string|null)=>void;
 items:readonly TabsItem[];
}
// Radix includes its internal value in DOM IDs. Encode every UTF-16 unit so
// arbitrary caller identities cannot turn an ARIA IDREF into multiple tokens.
const primitiveValue=(value:string)=>`v${Array.from({length:value.length},(_,index)=>value.charCodeAt(index).toString(16)).join('-')}`;
function Panel({item,active}:{item:TabsItem;active:boolean}){
 const ref=useRef<HTMLDivElement>(null),[hasControls,setHasControls]=useState(false);
 const pointer=usePointerFocus(!active);
 const {scope,bindOwner}=usePresentationScope(active);
 const bindPanel=useCallback((node:HTMLDivElement|null)=>{ref.current=node;bindOwner(node);},[bindOwner]);
 useLayoutEffect(()=>{
  const panel=ref.current;if(!panel)return;
  const update=()=>{
   const controls=panel.querySelectorAll<HTMLElement>('a[href],button,input:not([type="hidden"]),select,textarea,[tabindex],[contenteditable="true"]');
   setHasControls(Array.from(controls).some(node=>node.tabIndex>=0&&!node.matches(':disabled')&&!node.closest('[hidden],[inert]')&&node.getClientRects().length>0&&!['hidden','collapse'].includes(getComputedStyle(node).visibility)));
  };
  update();
  // Children can change their own controls without rerendering Tabs itself.
  const observer=new MutationObserver(update);
  observer.observe(panel,{subtree:true,childList:true,attributes:true,attributeFilter:['disabled','hidden','tabindex','inert','style','class']});
  return()=>observer.disconnect();
 },[active,item.content]);
 return <TabsPrimitive.Content ref={bindPanel} forceMount value={primitiveValue(item.value)} className="ui-content-tabs-panel"
  data-pointer-focus={pointer.pointerFocus||undefined} onPointerDown={pointer.onPointerDown} onFocus={pointer.onFocus} onKeyDown={pointer.onKeyDown} onBlur={pointer.onBlur}
  hidden={!active} tabIndex={active&&!hasControls?0:-1} data-ui-tabs-panel={item.value}><PresentationScopeContext.Provider value={scope}>{active?item.content:null}</PresentationScopeContext.Provider></TabsPrimitive.Content>;
}
/** Controlled horizontal content tabs. Arrow navigation never activates. */
export function Tabs({label,value,onValueChange,items}:TabsProps){
 useLayoutEffect(()=>(typeof document!=='undefined'?retainInputModality(document):undefined),[]);
 const listScroll=useScrollArea<HTMLDivElement>();
 const counts=new Map<string,number>();
 for(const item of items)if(typeof item?.value==='string'&&item.value.trim()!=='')counts.set(item.value,(counts.get(item.value)??0)+1);
 const valid=items.filter(item=>typeof item?.value==='string'&&item.value.trim()!==''&&counts.get(item.value)===1&&typeof item.label==='string');
 const current=valid.some(item=>item.value===value)?value:null;
 const enabled=valid.filter(item=>!item.disabled);
 const request=(next:string)=>{if(next!==current&&enabled.some(item=>item.value===next))onValueChange(next);};
 const returnTarget=(root:HTMLDivElement)=>{
  const tabs=Array.from(root.querySelectorAll<HTMLButtonElement>(':scope > [role="tablist"] > [data-ui-tabs-trigger]'));
  return tabs.find(tab=>!tab.disabled&&tab.dataset.uiTabsTrigger===current)??tabs.find(tab=>!tab.disabled)??root;
 };
 return <FoldingFocusBoundary openKey={current} panelAttribute="data-ui-tabs-panel" resolveReturnTarget={returnTarget}
  isInvalidTrigger={(root,active)=>active.parentElement?.parentElement===root&&active.hasAttribute('data-ui-tabs-trigger')&&!enabled.some(item=>item.value===active.getAttribute('data-ui-tabs-trigger'))}>
  {root=><TabsPrimitive.Root ref={root} value={current===null?'':primitiveValue(current)} orientation="horizontal" activationMode="manual"
   className="ui-content-tabs" tabIndex={-1} role="group" aria-label={label}>
   {valid.length!==items.length&&<p className="ui-content-tabs-diagnostic">标签 value 必须是唯一的非空字符串，异常标签已排除。</p>}
   <TabsPrimitive.List ref={listScroll} className="ui-content-tabs-list" aria-label={label} loop onFocusCapture={event=>{
    const target=event.target as HTMLElement,list=event.currentTarget;
    if(!target.hasAttribute('data-ui-tabs-trigger'))return;
    const bounds=list.getBoundingClientRect(),tab=target.getBoundingClientRect();
    if(tab.left<bounds.left)list.scrollLeft-=bounds.left-tab.left;
    else if(tab.right>bounds.right)list.scrollLeft+=tab.right-bounds.right;
   }}>
    {valid.map(item=><TabsPrimitive.Trigger key={item.value} asChild value={primitiveValue(item.value)} disabled={item.disabled} data-ui-tabs-trigger={item.value}
     onMouseDown={event=>{
      // Radix activates on mouse-down. Defer the request to a completed click,
      // while preserving the ordinary focus/blur ordering of a real button.
      event.preventDefault();
      if(event.button===0&&!event.ctrlKey&&!item.disabled)event.currentTarget.focus();
     }}
     onClick={event=>{if(!event.ctrlKey&&!event.metaKey&&!event.altKey)request(item.value);}}
     onKeyDown={event=>{if(event.target===event.currentTarget&&['Enter',' '].includes(event.key)){event.preventDefault();request(item.value);}}}>
     <Button variant="ghost">{item.label}</Button>
    </TabsPrimitive.Trigger>)}
   </TabsPrimitive.List>
   {valid.map(item=><Panel key={item.value} item={item} active={current===item.value}/>)}
  </TabsPrimitive.Root>}
 </FoldingFocusBoundary>;
}
