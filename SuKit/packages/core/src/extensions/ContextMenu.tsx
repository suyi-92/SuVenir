import React,{useCallback,useLayoutEffect,useRef,useState} from 'react';
import * as MenuPrimitive from '@radix-ui/react-context-menu';
import {Icon} from '../icons.js';
import {retainInputModality} from '../input-modality.js';
import {type MenuItem,resolveMenuAction} from '../menu-items.js';
import {captureReturnFocus,focusEnteredAnotherDialog,registerMenuTrigger,restoreReturnFocus} from '../menu-focus.js';
import {useScrollArea} from '../scroll-area.js';
import {useOwnedOpen,useOwnedPortal} from '../presentation-scope.js';

export type ContextMenuItem=MenuItem;
export interface ContextMenuProps {
 trigger:React.ReactElement;
 label:string;
 items:ReadonlyArray<ContextMenuItem>;
 disabled?:boolean;
 onOpenChange?:(open:boolean)=>void;
}
const nativeEditing='input,textarea,select,[contenteditable]:not([contenteditable="false"])';
/** One real trigger element (including a table row); never wraps it in another DOM node. */
export function ContextMenu({trigger,label,items,disabled=false,onOpenChange}:ContextMenuProps){
 useLayoutEffect(()=>(typeof document!=='undefined'?retainInputModality(document):undefined),[]);
 const [requestedOpen,setOpen]=useState(false);
 const {open,active,isActive,changeOpen}=useOwnedOpen(requestedOpen,next=>{setOpen(next);onOpenChange?.(next);},true),ownedPortal=useOwnedPortal();
 const triggerRef=useRef<HTMLElement>(null);
 const scrollRef=useScrollArea<HTMLDivElement>();
 const bindContent=useCallback((node:HTMLDivElement|null)=>{scrollRef(node);ownedPortal(node);registerMenuTrigger(node,triggerRef.current);},[scrollRef,ownedPortal]);
 const returnFocus=useRef<ReturnType<typeof captureReturnFocus>>({target:null,scope:null});
 const props=trigger.props as {tabIndex?:number;disabled?:boolean;loading?:boolean};
 return <MenuPrimitive.Root open={open} onOpenChange={changeOpen}>
  <MenuPrimitive.Trigger asChild ref={triggerRef} tabIndex={props.tabIndex??0} aria-haspopup="menu" aria-disabled={disabled||props.disabled||props.loading||undefined} data-ui-context-trigger="" disabled={disabled||props.disabled||props.loading}
   onContextMenuCapture={event=>{
    // Stop the region handler, while leaving the browser's native menu available.
    if(event.target instanceof Element&&event.target.closest(nativeEditing))event.stopPropagation();
   }}
   onContextMenu={event=>{
    returnFocus.current=captureReturnFocus(event.currentTarget);
   }}>{trigger}</MenuPrimitive.Trigger>
  {active&&<MenuPrimitive.Portal><MenuPrimitive.Content ref={bindContent} aria-label={label} className="ui-action-menu ui-context-menu" data-ui-menu-content="" data-ui-primitive="context-menu" collisionPadding={12} loop
   onCloseAutoFocus={event=>{
    event.preventDefault();
    if(!isActive())return;
    const doc=triggerRef.current?.ownerDocument??document;
    if(focusEnteredAnotherDialog(triggerRef.current,doc))return;
    // Closing the containing Dialog owns its own return; never focus its exiting tree.
    const scope=returnFocus.current.scope;
    if(scope&&(!scope.isConnected||scope.dataset.state!=='open'))return;
    restoreReturnFocus(returnFocus.current,doc);
   }}>
   {items.map(item=>{
    if(item.type==='separator')return <MenuPrimitive.Separator key={item.id} className="ui-menu-separator"/>;
    const {label:itemLabel,icon,danger}=resolveMenuAction(item);
    return <MenuPrimitive.Item key={item.id} className="ui-menu-item" disabled={item.disabled} data-danger={danger||undefined} data-ui-action={item.action} onSelect={()=>{if(open)item.onSelect();}}>
     {icon&&<Icon name={icon} size={16}/>}<span>{itemLabel}</span>
    </MenuPrimitive.Item>;
   })}
  </MenuPrimitive.Content></MenuPrimitive.Portal>}
 </MenuPrimitive.Root>;
}
