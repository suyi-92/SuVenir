import React,{useRef,useState} from 'react';
import * as MenuPrimitive from '@radix-ui/react-dropdown-menu';
import {type ButtonProps} from '../components.js';
import {Icon} from '../icons.js';
import {type MenuItem,resolveMenuAction} from '../menu-items.js';
import {focusEnteredAnotherDialog,registerMenuTrigger} from '../menu-focus.js';
import {Tooltip} from './Tooltip.js';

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
 const returningFocus=useRef(false);
 const open=controlledOpen??internalOpen;
 const changeOpen=(next:boolean)=>{setInternalOpen(next);onOpenChange?.(next);};
 const triggerProps=trigger.props as ButtonProps;
 const button=<MenuPrimitive.Trigger ref={triggerRef} asChild disabled={triggerProps.disabled||triggerProps.loading}
  onFocus={event=>{
   if(returningFocus.current){returningFocus.current=false;event.preventDefault();}
  }}>{trigger}</MenuPrimitive.Trigger>;
 return <MenuPrimitive.Root open={open} onOpenChange={changeOpen}>
  {tooltip?<Tooltip content={tooltip} disabled={open}>{button}</Tooltip>:button}
  <MenuPrimitive.Portal><MenuPrimitive.Content ref={node=>{registerMenuTrigger(node,triggerRef.current);}} className="ui-action-menu ui-dropdown-menu" data-ui-menu-content="" data-ui-primitive="dropdown-menu" side={side} align={align} sideOffset={6} collisionPadding={12} loop
   onCloseAutoFocus={event=>{
    // A selected action may have opened a new Dialog. Its focus must win over
    // the menu's normal return to its trigger; ordinary menu dismissal is unchanged.
    returningFocus.current=true;
    if(focusEnteredAnotherDialog(triggerRef.current,event.target instanceof HTMLElement?event.target.ownerDocument:document)){
     event.preventDefault();
     // Keep the one-focus marker until the new Dialog returns to this trigger.
    }else{
     // Radix normally returns focus synchronously after this callback. Suppress
     // that tooltip focus event, but allow subsequent hover and keyboard visits.
     queueMicrotask(()=>{returningFocus.current=false;});
    }
   }}>
   {items.map(item=>{
    if(item.type==='separator')return <MenuPrimitive.Separator key={item.id} className="ui-menu-separator"/>;
    const {label,icon,danger}=resolveMenuAction(item);
    return <MenuPrimitive.Item key={item.id} className="ui-menu-item" disabled={item.disabled} data-danger={danger||undefined} data-ui-action={item.action} onSelect={()=>item.onSelect()}>
     {icon&&<Icon name={icon} size={16}/>}<span>{label}</span>
    </MenuPrimitive.Item>;
   })}
  </MenuPrimitive.Content></MenuPrimitive.Portal>
 </MenuPrimitive.Root>;
}
