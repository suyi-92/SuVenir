import React,{useCallback,useLayoutEffect,useRef} from 'react';
import * as AlertDialogPrimitive from '@radix-ui/react-alert-dialog';
import {ActionButton,Notice} from '../components.js';
import {cancelPendingEscape} from '../escape-cancellation.js';
import {captureReturnFocus,restoreReturnFocus} from '../menu-focus.js';
import {ModalScopeContext} from '../modal-scope.js';
import {useScrollArea} from '../scroll-area.js';
import {useExitPresentation} from '../exit-presentation.js';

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
 const {shown,release,blockClosed}=useExitPresentation(open,{title,description,confirmLabel,intent,busy,error,children});
 const content=useRef<HTMLDivElement>(null),cancel=useRef<HTMLButtonElement>(null);
 const bindContent=useCallback((node:HTMLDivElement|null)=>{content.current=node;if(!node)release();},[release]);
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
 const requestOpen=(next:boolean)=>{if(next||open&&!busy)onOpenChange(next);};
 return <AlertDialogPrimitive.Root open={open} onOpenChange={requestOpen}><ModalScopeContext.Provider value={content}><AlertDialogPrimitive.Portal>
  <AlertDialogPrimitive.Overlay className="ui-dialog-overlay" data-placement="center" onPointerDown={event=>{if(event.target===event.currentTarget)event.preventDefault();}}/>
  <AlertDialogPrimitive.Content ref={bindContent} className="ui-dialog ui-confirm-dialog" data-placement="center" aria-modal="true" aria-busy={shown.busy||undefined} inert={!open} onClickCapture={blockClosed} onSubmitCapture={blockClosed}
   onOpenAutoFocus={event=>{event.preventDefault();(busy?content.current:cancel.current)?.focus({preventScroll:true});}}
   onEscapeKeyDown={event=>{cancelPendingEscape(event);if(busy)event.preventDefault();}}
   onCloseAutoFocus={event=>{event.preventDefault();restoreReturnFocus(returnFocus.current,content.current?.ownerDocument??document);}}>
   <header className="ui-dialog-header"><div><AlertDialogPrimitive.Title>{shown.title}</AlertDialogPrimitive.Title><AlertDialogPrimitive.Description>{shown.description}</AlertDialogPrimitive.Description></div></header>
   <div ref={bodyScroll} className="ui-dialog-body ui-confirm-dialog-body">{shown.children}{shown.busy&&<p className="ui-confirm-dialog-status" role="status">处理中…</p>}{shown.error&&<Notice tone="danger">{shown.error}</Notice>}</div>
   <footer className="ui-dialog-footer">
    <AlertDialogPrimitive.Cancel asChild><ActionButton ref={cancel} action="cancel" disabled={shown.busy}/></AlertDialogPrimitive.Cancel>
    <ActionButton action={shown.intent} label={shown.confirmLabel} loading={shown.busy} onClick={()=>{if(open&&!busy)onConfirm();}}/>
   </footer>
  </AlertDialogPrimitive.Content>
 </AlertDialogPrimitive.Portal></ModalScopeContext.Provider></AlertDialogPrimitive.Root>;
}
