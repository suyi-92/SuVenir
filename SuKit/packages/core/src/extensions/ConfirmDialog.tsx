import React,{useCallback,useLayoutEffect,useRef} from 'react';
import * as AlertDialogPrimitive from '@radix-ui/react-alert-dialog';
import {ActionButton,Notice} from '../components.js';
import {cancelPendingEscape} from '../escape-cancellation.js';
import {ModalScopeContext} from '../modal-scope.js';
import {useScrollArea} from '../scroll-area.js';
import {useExitPresentation} from '../exit-presentation.js';
import {PresentationScopeContext,useOwnedOpen,useOwnedPortal,usePresentationScope} from '../presentation-scope.js';
import {enterDialogTabOrder,useModalFocus} from '../modal-focus.js';
import {useDialogDrag} from '../dialog-drag.js';

export interface ConfirmDialogProps {
 open:boolean;
 onOpenChange:(open:boolean)=>void;
 title:string;
 description:string;
 confirmLabel?:string;
 intent?:'confirm'|'delete';
 onConfirm:()=>void;
 busy?:boolean;
 error?:string;
 children?:React.ReactNode;
 draggable?:boolean;
}
/** A controlled request. The caller owns execution, errors and accepted closure. */
export function ConfirmDialog({open:requestedOpen,onOpenChange,title,description,confirmLabel,intent='confirm',onConfirm,busy=false,error,children,draggable=true}:ConfirmDialogProps){
 const {open,active,changeOpen}=useOwnedOpen(requestedOpen,onOpenChange),{scope,bindOwner}=usePresentationScope(open),ownedPortal=useOwnedPortal();
 const {shown,release,blockClosed}=useExitPresentation(open,{title,description,confirmLabel,intent,busy,error,children,draggable});
 const drag=useDialogDrag(open,shown.draggable),bindDrag=drag.bind;
 const content=useRef<HTMLDivElement>(null),cancel=useRef<HTMLButtonElement>(null);
 const bindContent=useCallback((node:HTMLDivElement|null)=>{content.current=node;bindDrag(node);bindOwner(node);ownedPortal(node);if(!node)release();},[release,bindOwner,ownedPortal,bindDrag]);
 const bodyScroll=useScrollArea<HTMLDivElement>();
 const focus=useModalFocus(open,content,active);
 const wasBusy=useRef(false);
 const focusedAction=useRef<HTMLElement|null>(null),restoreCancel=useRef(false);
 useLayoutEffect(()=>{
  const panel=content.current;if(!open||!panel){wasBusy.current=busy;focusedAction.current=null;restoreCancel.current=false;return;}
  const active=panel.ownerDocument.activeElement;
  if(busy&&!wasBusy.current)restoreCancel.current=!!focusedAction.current?.matches(':disabled');
  // Disabling a focused action must keep the modal as the current focus scope.
  if(busy&&(active===panel.ownerDocument.body||active instanceof HTMLElement&&panel.contains(active)&&active.matches(':disabled')))panel.focus({preventScroll:true});
  else if(!busy&&wasBusy.current&&restoreCancel.current&&(active===panel||active===panel.ownerDocument.body))cancel.current?.focus({preventScroll:true});
  if(!busy)restoreCancel.current=false;
  wasBusy.current=busy;
 },[busy,open]);
 const requestOpen=(next:boolean)=>{if(next||open&&!busy)changeOpen(next);};
 return <AlertDialogPrimitive.Root open={open} onOpenChange={requestOpen}><ModalScopeContext.Provider value={content}><PresentationScopeContext.Provider value={scope}>{active&&<AlertDialogPrimitive.Portal>
  <AlertDialogPrimitive.Overlay className="ui-dialog-overlay" data-placement="center" onPointerDown={event=>{if(event.target===event.currentTarget)event.preventDefault();}}/>
  <AlertDialogPrimitive.Content ref={bindContent} className="ui-dialog ui-confirm-dialog" data-placement="center" data-draggable={shown.draggable||undefined} aria-modal="true" aria-busy={shown.busy||undefined} tabIndex={-1} inert={focus.inert} onKeyDown={enterDialogTabOrder} onClickCapture={blockClosed} onSubmitCapture={blockClosed}
   onFocusCapture={event=>{if(!busy)focusedAction.current=event.target instanceof HTMLElement&&event.target.matches('.ui-dialog-footer button')?event.target:null;else if(event.target!==content.current)restoreCancel.current=false;}}
   onPointerDownCapture={event=>{if(busy&&event.target===content.current)restoreCancel.current=false;}}
   onOpenAutoFocus={focus.onOpenAutoFocus} onCloseAutoFocus={focus.onCloseAutoFocus}
   onEscapeKeyDown={event=>{cancelPendingEscape(event);if(busy)event.preventDefault();}}
   >
   <header className="ui-dialog-header" onPointerDown={drag.onPointerDown} onDoubleClick={drag.onDoubleClick}><div title={shown.draggable?'拖动标题移动弹窗，双击标题居中':undefined}><AlertDialogPrimitive.Title>{shown.title}</AlertDialogPrimitive.Title><AlertDialogPrimitive.Description>{shown.description}</AlertDialogPrimitive.Description></div></header>
   <div ref={bodyScroll} className="ui-dialog-body ui-confirm-dialog-body">{shown.children}{shown.busy&&<p className="ui-confirm-dialog-status" role="status">处理中…</p>}{shown.error&&<Notice tone="danger">{shown.error}</Notice>}</div>
   <footer className="ui-dialog-footer">
    <AlertDialogPrimitive.Cancel asChild><ActionButton ref={cancel} action="cancel" disabled={shown.busy}/></AlertDialogPrimitive.Cancel>
    <ActionButton action={shown.intent} label={shown.confirmLabel} loading={shown.busy} onClick={()=>{if(open&&!busy)onConfirm();}}/>
   </footer>
  </AlertDialogPrimitive.Content>
 </AlertDialogPrimitive.Portal>}</PresentationScopeContext.Provider></ModalScopeContext.Provider></AlertDialogPrimitive.Root>;
}
