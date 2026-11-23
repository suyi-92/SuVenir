import React,{useCallback,useLayoutEffect,useRef,useState} from 'react';
import * as MenuPrimitive from '@radix-ui/react-dropdown-menu';
import {type ButtonProps} from '../components.js';
import {Icon} from '../icons.js';
import {type MenuItem,resolveMenuAction} from '../menu-items.js';
import {captureReturnFocus,focusEnteredAnotherDialog,isUsableFocusTarget,registerMenuTrigger,restoreReturnFocus} from '../menu-focus.js';
import {Tooltip} from './Tooltip.js';
import {useScrollArea} from '../scroll-area.js';
import {useOwnedOpen,useOwnedPortal} from '../presentation-scope.js';
import {shouldClearPointerFocus} from '../input-modality.js';

export type DropdownMenuItem = MenuItem;
export interface DropdownMenuProps {
 trigger:React.ReactElement;
 items:ReadonlyArray<DropdownMenuItem>;
 tooltip?:string;
 side?:'top'|'right'|'bottom'|'left';
 align?:'start'|'center'|'end';
 open?:boolean;
 onOpenChange?:(open:boolean)=>void;
}
/** Executes actions; selection values, records and confirmations belong to the caller. */
export function DropdownMenu({trigger,items,tooltip,side='bottom',align='end',open:controlledOpen,onOpenChange}:DropdownMenuProps){
 const [internalOpen,setInternalOpen]=useState(false);
 const triggerRef=useRef<HTMLButtonElement>(null);
 const scrollRef=useScrollArea<HTMLDivElement>();
 const ownedPortal=useOwnedPortal();
 const bindContent=useCallback((node:HTMLDivElement|null)=>{scrollRef(node);ownedPortal(node);registerMenuTrigger(node,triggerRef.current);},[scrollRef,ownedPortal]);
 const returningFocus=useRef(false);
 const [pointerFocus,setPointerFocus]=useState(false);
 const pointerDismiss=useRef(false),closeTimer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
 const latestOnOpenChange=useRef(onOpenChange);latestOnOpenChange.current=onOpenChange;
 const requestOpen=(next:boolean)=>{
  const defer=!next&&pointerDismiss.current&&triggerRef.current?.closest('[data-ui-popover-content]');
  pointerDismiss.current=false;
  if(closeTimer.current!==undefined){clearTimeout(closeTimer.current);closeTimer.current=undefined;}
  // A synchronous outside close can remove the parent Popover's document
  // listener before it clears this pointer's React-tree marker. Let the same
  // native dispatch finish before removing this nested modal layer.
  if(defer){closeTimer.current=setTimeout(()=>{closeTimer.current=undefined;setInternalOpen(false);latestOnOpenChange.current?.(false);},0);}
  else{setInternalOpen(next);onOpenChange?.(next);}
 };
 const {open,active,isActive,changeOpen}=useOwnedOpen(controlledOpen??internalOpen,requestOpen,true);
 const returnFocus=useRef<ReturnType<typeof captureReturnFocus>>({target:null,scope:null});
 useLayoutEffect(()=>{
  if(open)returnFocus.current=captureReturnFocus(triggerRef.current);
 },[open]);
 useLayoutEffect(()=>{
  // A newer controlled state owns the menu; never replay a prior pointer close.
  if(closeTimer.current!==undefined){clearTimeout(closeTimer.current);closeTimer.current=undefined;}
  return()=>{if(closeTimer.current!==undefined)clearTimeout(closeTimer.current);};
 },[controlledOpen]);
 const triggerProps=trigger.props as ButtonProps;
 const button=<MenuPrimitive.Trigger ref={triggerRef} asChild data-ui-popup-trigger="" data-pointer-focus={pointerFocus||undefined} disabled={triggerProps.disabled||triggerProps.loading}
  onPointerDown={()=>setPointerFocus(true)}
  onKeyDown={event=>{if(shouldClearPointerFocus(event.nativeEvent))setPointerFocus(false);}}
  onBlur={event=>{if(event.currentTarget.ownerDocument.activeElement!==event.currentTarget)setPointerFocus(false);}}
  onFocus={event=>{
   if(returningFocus.current){returningFocus.current=false;event.preventDefault();}
  }}>{trigger}</MenuPrimitive.Trigger>;
 return <MenuPrimitive.Root open={open} onOpenChange={changeOpen}>
  {tooltip?<Tooltip content={tooltip} disabled={open}>{button}</Tooltip>:button}
  {active&&<MenuPrimitive.Portal><MenuPrimitive.Content ref={bindContent} className="ui-action-menu ui-dropdown-menu" data-ui-menu-content="" data-ui-primitive="dropdown-menu" side={side} align={align} sideOffset={6} collisionPadding={12} loop
   onPointerDownCapture={()=>setPointerFocus(true)} onKeyDownCapture={event=>{if(shouldClearPointerFocus(event.nativeEvent))setPointerFocus(false);}}
   onPointerDownOutside={()=>{setPointerFocus(true);pointerDismiss.current=true;queueMicrotask(()=>{pointerDismiss.current=false;});}}
   onCloseAutoFocus={event=>{
    if(!isActive()){event.preventDefault();return;}
    const doc=event.target instanceof HTMLElement?event.target.ownerDocument:document;
    const saved=returnFocus.current;
    // A closing parent Dialog owns its return; never focus its exiting tree.
    if(saved.scope&&(!saved.scope.isConnected||saved.scope.dataset.state!=='open')){event.preventDefault();return;}
    // A selected action may have opened a new Dialog. Its focus must win over
    // the menu's normal return to its trigger; ordinary menu dismissal is unchanged.
    returningFocus.current=true;
    if(focusEnteredAnotherDialog(triggerRef.current??saved.scope??saved.target,doc)){
     event.preventDefault();
     // Keep the one-focus marker until the new Dialog returns to this trigger.
    }else{
     // Radix only knows its current trigger ref, which is null after a row/menu
     // unmount. Keep the opening scope so shared fallback can find a live target.
     if(!isUsableFocusTarget(triggerRef.current)){
      event.preventDefault();restoreReturnFocus(saved,doc);
     }
     // Radix normally returns focus synchronously after this callback. Suppress
     // that tooltip focus event, but allow subsequent hover and keyboard visits.
     queueMicrotask(()=>{returningFocus.current=false;});
    }
   }}>
   {items.map(item=>{
    if(item.type==='separator')return <MenuPrimitive.Separator key={item.id} className="ui-menu-separator"/>;
    const {label,icon,danger}=resolveMenuAction(item);
    return <MenuPrimitive.Item key={item.id} className="ui-menu-item" disabled={item.disabled} data-danger={danger||undefined} data-ui-action={item.action} onSelect={()=>{if(open)item.onSelect();}}>
     {icon&&<Icon name={icon} size={16}/>}<span>{label}</span>
    </MenuPrimitive.Item>;
   })}
  </MenuPrimitive.Content></MenuPrimitive.Portal>}
 </MenuPrimitive.Root>;
}
