import React,{useCallback,useLayoutEffect,useRef} from 'react';
import * as PopoverPrimitive from '@radix-ui/react-popover';
import {IconButton,type ButtonProps} from '../components.js';
import {cancelPendingEscape} from '../escape-cancellation.js';
import {retainInputModality} from '../input-modality.js';
import {captureReturnFocus,focusEnteredAnotherDialog,registerPopoverTrigger,restoreReturnFocus} from '../menu-focus.js';
import {useScrollArea} from '../scroll-area.js';
import {PresentationScopeContext,useOwnedOpen,useOwnedPortal,usePresentationScope,ownsPresentationFocus} from '../presentation-scope.js';

export interface PopoverProps {
  trigger:React.ReactElement;
  open:boolean;
  onOpenChange:(open:boolean)=>void;
  title: string;
  description?: string;
  children:React.ReactNode;
  side?:'top'|'right'|'bottom'|'left';
  align?:'start'|'center'|'end';
}
/** A controlled, non-modal editor. Values and persistence belong to the caller. */
export function Popover({trigger,open:requestedOpen,onOpenChange,title,description,children,side='bottom',align='end'}:PopoverProps){
 useLayoutEffect(()=>(typeof document!=='undefined'?retainInputModality(document):undefined),[]);
 const triggerRef=useRef<HTMLButtonElement>(null),contentRef=useRef<HTMLDivElement>(null);
 const {open,active,isActive,changeOpen}=useOwnedOpen(requestedOpen,onOpenChange,true,contentRef),{scope,bindOwner}=usePresentationScope(open),ownedPortal=useOwnedPortal();
 const scrollRef=useScrollArea(contentRef);
 const bindContent=useCallback((node:HTMLDivElement|null)=>{scrollRef(node);ownedPortal(node);bindOwner(node);registerPopoverTrigger(node,triggerRef.current);},[scrollRef,ownedPortal,bindOwner]);
 const outside=useRef(false),returnFocus=useRef<ReturnType<typeof captureReturnFocus>>({target:null,scope:null});
 useLayoutEffect(()=>{
  if(open){outside.current=false;returnFocus.current=captureReturnFocus(triggerRef.current);}
 },[open]);
 const props=trigger.props as ButtonProps;
 return <PopoverPrimitive.Root modal={false} open={open} onOpenChange={changeOpen}>
  <PopoverPrimitive.Trigger asChild ref={triggerRef} data-ui-popup-trigger="" disabled={props.disabled||props.loading} onClick={()=>{outside.current=false;}}>{trigger}</PopoverPrimitive.Trigger>
  {active&&<PresentationScopeContext.Provider value={scope}><PopoverPrimitive.Portal><PopoverPrimitive.Content ref={bindContent} className="ui-popover" data-ui-popover-content="" aria-modal={false} inert={!open}
   side={side} align={align} sideOffset={6} collisionPadding={12}
   onFocusCapture={()=>{outside.current=false;}} onPointerDownCapture={()=>{outside.current=false;}}
   onEscapeKeyDown={event=>{cancelPendingEscape(event);if(!event.defaultPrevented)outside.current=false;}}
   onOpenAutoFocus={event=>{
    const panel=contentRef.current;if(!panel)return;
    event.preventDefault();
    const body=panel.querySelector<HTMLElement>('.ui-popover-body');
    const autofocus=body?.querySelectorAll<HTMLElement>('[autofocus]');
    const candidates=body?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled):not([type="hidden"]),textarea:not(:disabled),select:not(:disabled),a[href],[tabindex]:not([tabindex="-1"])');
    for(const target of new Set([...Array.from(autofocus??[]),...Array.from(candidates??[]),panel])){
     const visibility=target.ownerDocument.defaultView?.getComputedStyle(target).visibility;
     if(target.matches(':disabled')||target.closest('[hidden],[inert]')||!target.getClientRects().length||visibility==='hidden'||visibility==='collapse')continue;
     target.focus({preventScroll:true});
     if(target.ownerDocument.activeElement===target)break;
    }
   }}
   onInteractOutside={event=>{
    if(contentRef.current&&event.target instanceof Element&&ownsPresentationFocus(contentRef.current,event.target)){event.preventDefault();return;}
    // Preserve Radix's trigger-click and pointer/focus coordination. A rejected
    // close does not turn this into a modal: outside controls remain usable.
    if(!event.defaultPrevented&&!triggerRef.current?.contains(event.target as Node))outside.current=true;
   }}
   onFocusOutside={event=>{
    if(contentRef.current&&event.target instanceof Element&&ownsPresentationFocus(contentRef.current,event.target)){event.preventDefault();return;}
    // Radix remembers an outside pointer until unmount. If a controlled caller
    // refused that close, a later independent focus exit must still request it.
    // Own this one request so the primitive cannot suppress it or emit it twice.
    event.preventDefault();
    if(!open)return;
    if(triggerRef.current?.contains(event.target as Node))return;
    if(contentRef.current?.ownerDocument.querySelector('.ui-select-menu[data-state="open"],[data-ui-menu-content][data-state="open"]'))return;
    outside.current=true;changeOpen(false);
   }}
   onCloseAutoFocus={event=>{
    event.preventDefault();
    const doc=event.target instanceof HTMLElement?event.target.ownerDocument:document;
    if(!isActive()||outside.current||focusEnteredAnotherDialog(triggerRef.current,doc))return;
    const scope=returnFocus.current.scope;
    if(scope&&(!scope.isConnected||scope.dataset.state!=='open'))return;
    restoreReturnFocus(returnFocus.current,doc);
   }}>
   <header className="ui-popover-header"><PopoverPrimitive.Title>{title}</PopoverPrimitive.Title><PopoverPrimitive.Close asChild><IconButton size="sm" icon="close" label={`关闭${title}`}/></PopoverPrimitive.Close></header>
   {description&&<PopoverPrimitive.Description className="ui-popover-description">{description}</PopoverPrimitive.Description>}
   <div className="ui-popover-body">{children}</div>
  </PopoverPrimitive.Content></PopoverPrimitive.Portal></PresentationScopeContext.Provider>}
 </PopoverPrimitive.Root>;
}
