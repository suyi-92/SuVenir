import React,{useEffect,useLayoutEffect,useState} from 'react';
import * as TooltipPrimitive from '@radix-ui/react-tooltip';
import {useOwnedOpen,useOwnedPortal} from '../presentation-scope.js';
import {isPointerInteraction,retainInputModality} from '../input-modality.js';

export interface TooltipProviderProps {
 children:React.ReactNode;
 delayDuration?:number;
 skipDelayDuration?:number;
}
/** Place once beside ThemeProvider in the consuming app. Content is explanatory text only. */
export function TooltipProvider({children,delayDuration=500,skipDelayDuration=300}:TooltipProviderProps){
 useLayoutEffect(()=>retainInputModality(document),[]);
 return <TooltipPrimitive.Provider delayDuration={delayDuration} skipDelayDuration={skipDelayDuration}>{children}</TooltipPrimitive.Provider>;
}
export interface TooltipProps {
 children:React.ReactElement;
 content:string;
 side?:'top'|'right'|'bottom'|'left';
 align?:'start'|'center'|'end';
 delayDuration?:number;
 disabled?:boolean;
}
/** One ref/event-forwarding trigger (Button or IconButton); no extra DOM button. */
export function Tooltip({children,content,side='top',align='center',delayDuration,disabled=false}:TooltipProps){
 const [requestedOpen,setOpen]=useState(false);
 const {open,active,changeOpen}=useOwnedOpen(requestedOpen,setOpen,true),ownedPortal=useOwnedPortal();
 const triggerProps=children.props as {disabled?:boolean;loading?:boolean};
 const unavailable=disabled||!!triggerProps.disabled||!!triggerProps.loading;
 useEffect(()=>{if(unavailable)setOpen(false);},[unavailable]);
 return <TooltipPrimitive.Root open={open&&!unavailable} onOpenChange={next=>changeOpen(next&&!unavailable)} delayDuration={delayDuration}>
  <TooltipPrimitive.Trigger asChild onFocus={event=>{if(isPointerInteraction(event.currentTarget.ownerDocument))event.preventDefault();}}>{children}</TooltipPrimitive.Trigger>
  {active&&<TooltipPrimitive.Portal><TooltipPrimitive.Content ref={ownedPortal} className="ui-tooltip" side={side} align={align} sideOffset={6} collisionPadding={12}>{content}</TooltipPrimitive.Content></TooltipPrimitive.Portal>}
 </TooltipPrimitive.Root>;
}
