import React,{useLayoutEffect,useRef} from 'react';
import * as AlertDialogPrimitive from '@radix-ui/react-alert-dialog';
import {ActionButton,Notice} from '../components.js';
import {cancelPendingEscape} from '../escape-cancellation.js';
import {captureReturnFocus,restoreReturnFocus} from '../menu-focus.js';
import {ModalScopeContext} from '../modal-scope.js';
import {useScrollArea} from '../scroll-area.js';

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
}
/** A controlled request. The caller owns execution, errors and accepted closure. */
export function ConfirmDialog({open,onOpenChange,title,description,confirmLabel,intent='confirm',onConfirm,busy=false,error,children}:ConfirmDialogProps){
 const content=useRef<HTMLDivElement>(null),cancel=useRef<HTMLButtonElement>(null);
 const bodyScroll=useScrollArea<HTMLDivElement>();
 const returnFocus=useRef<ReturnType<typeof captureReturnFocus>>({target:null,scope:null});
 const wasBusy=useRef(false);
 useLayoutEffect(()=>{
  if(open)returnFocus.current=captureReturnFocus(document.activeElement instanceof HTMLElement?document.activeElement:null);
 },[open]);
 useLayoutEffect(()=>{
  const panel=content.current;if(!open||!panel){wasBusy.current=busy;return;}
  const active=panel.ownerDocument.activeElement;
  // Disabling a focused action must keep the modal as the current focus scope.
  if(busy&&(active===panel.ownerDocument.body||active instanceof HTMLElement&&panel.contains(active)&&active.matches(':disabled')))panel.focus({preventScroll:true});
  else if(!busy&&wasBusy.current&&(active===panel||active===panel.ownerDocument.body))cancel.current?.focus({preventScroll:true});
  wasBusy.current=busy;
 },[busy,open]);
 const requestOpen=(next:boolean)=>{if(next||!busy)onOpenChange(next);};
 return <AlertDialogPrimitive.Root open={open} onOpenChange={requestOpen}><ModalScopeContext.Provider value={content}><AlertDialogPrimitive.Portal>
  <AlertDialogPrimitive.Overlay className="ui-dialog-overlay" data-placement="center" onPointerDown={event=>{if(event.target===event.currentTarget)event.preventDefault();}}/>
  <AlertDialogPrimitive.Content ref={content} className="ui-dialog ui-confirm-dialog" data-placement="center" aria-modal="true" aria-busy={busy||undefined}
   onOpenAutoFocus={event=>{event.preventDefault();(busy?content.current:cancel.current)?.focus({preventScroll:true});}}
   onEscapeKeyDown={event=>{cancelPendingEscape(event);if(busy)event.preventDefault();}}
   onCloseAutoFocus={event=>{event.preventDefault();restoreReturnFocus(returnFocus.current,content.current?.ownerDocument??document);}}>
   <header className="ui-dialog-header"><div><AlertDialogPrimitive.Title>{title}</AlertDialogPrimitive.Title><AlertDialogPrimitive.Description>{description}</AlertDialogPrimitive.Description></div></header>
   <div ref={bodyScroll} className="ui-dialog-body ui-confirm-dialog-body">{children}{busy&&<p className="ui-confirm-dialog-status" role="status">处理中…</p>}{error&&<Notice tone="danger">{error}</Notice>}</div>
   <footer className="ui-dialog-footer">
    <AlertDialogPrimitive.Cancel asChild><ActionButton ref={cancel} action="cancel" disabled={busy}/></AlertDialogPrimitive.Cancel>
    <ActionButton action={intent} label={confirmLabel} loading={busy} onClick={()=>{if(!busy)onConfirm();}}/>
   </footer>
  </AlertDialogPrimitive.Content>
 </AlertDialogPrimitive.Portal></ModalScopeContext.Provider></AlertDialogPrimitive.Root>;
}
