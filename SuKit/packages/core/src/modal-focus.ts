import {useCallback,useLayoutEffect,useRef,type RefObject} from 'react';
import {captureReturnFocus,isUsableFocusTarget,restoreReturnFocus} from './menu-focus.js';
import {ownsPresentationFocus} from './presentation-scope.js';
import {openModalSelector} from './modal-scope.js';
import {isPointerInteraction,retainInputModality} from './input-modality.js';
import type {DialogActivationOptions} from './dialog-activation.js';

type AutoFocusEvent=Event;
const candidates='button:not(:disabled),input:not(:disabled):not([type="hidden"]),textarea:not(:disabled),select:not(:disabled),a[href],[tabindex]:not([tabindex="-1"])';
/** One session's return identity survives a Presence exit reversal. Radix's
 * mount-only autofocus still handles mounting; a reused surface also repairs
 * focus after inert sent it to body. No page timers or guessed exit duration. */
export function useModalFocus(open:boolean,content:RefObject<HTMLDivElement|null>,preferred?:()=>HTMLElement|null,active=true,preferPanelForPointer=false){
 useLayoutEffect(()=>retainInputModality(content.current?.ownerDocument??document),[content]);
 const saved=useRef<ReturnType<typeof captureReturnFocus>|null>(null);
 if(saved.current===null)saved.current=captureReturnFocus(document.activeElement instanceof HTMLElement?document.activeElement:null);
 const pinnedReturn=useRef(false);
 const current=useRef({open,preferred,active,preferPanelForPointer});
 if(open&&!current.current.open)pinnedReturn.current=false;
 current.current={open,preferred,active,preferPanelForPointer};
 const openingEntry=useRef<HTMLElement|null>(null);
 const fallback=useRef<HTMLElement|null>(null);
 const remember=useCallback(()=>{
  if(pinnedReturn.current)return;
  const panel=content.current,doc=panel?.ownerDocument??document,active=doc.activeElement;
  if(active instanceof HTMLElement&&isUsableFocusTarget(active)&&(!panel||!ownsPresentationFocus(panel,active)))saved.current=captureReturnFocus(active);
 },[content]);
 const focusContent=useCallback(()=>{
  const panel=content.current;if(!current.current.open||!panel)return;
  const explicit=current.current.preferred?.(),autofocus=panel.querySelectorAll<HTMLElement>('[autofocus]');
  const body=panel.querySelector('.ui-dialog-body');
  const staticContent=current.current.preferPanelForPointer&&!explicit&&!autofocus.length
   &&!body?.querySelector(candidates);
  const pointerPanel=staticContent&&isPointerInteraction(panel.ownerDocument)?panel:null;
  const targets=[explicit,...autofocus,pointerPanel,...panel.querySelectorAll<HTMLElement>(candidates),panel];
  for(const target of targets)if(isUsableFocusTarget(target)){target.focus({preventScroll:true});if(panel.ownerDocument.activeElement===target)break;}
 },[content]);
 const repair=useCallback(()=>{
  const panel=content.current;if(!current.current.open||!panel)return;
  const active=panel.ownerDocument.activeElement;
  if(active instanceof HTMLElement&&isUsableFocusTarget(active)){
   if(ownsPresentationFocus(panel,active))return;
   if(openingEntry.current!==active)return;
  }
  focusContent();
 },[content,focusContent]);
 useLayoutEffect(()=>{
  const doc=content.current?.ownerDocument??document;
  const focused=()=>{openingEntry.current=null;if(!open)remember();};
  doc.addEventListener('focusin',focused);
  if(open){
   remember();repair();const frame=doc.defaultView?.requestAnimationFrame(()=>{repair();openingEntry.current=null;});
   return()=>{if(frame!==undefined)doc.defaultView?.cancelAnimationFrame(frame);doc.removeEventListener('focusin',focused);openingEntry.current=null;};
  }
  // Capture a real new entrance before React mounts/autoFocuses its children.
  // Body, exiting surfaces and hidden fields cannot overwrite this identity.
  let expiry:ReturnType<typeof setTimeout>|undefined;
  const clicked=(event:MouseEvent)=>{
   if(!event.isTrusted)return;
   remember();const target=doc.activeElement;
   openingEntry.current=target instanceof HTMLElement&&isUsableFocusTarget(target)?target:null;
   // A capture-phase microtask precedes React's delegated click/commit. Expire
   // unhandled/refused activation at the dispatch task boundary instead; an
   // accepted open cancels expiry and consumes it during focus repair above.
   if(expiry!==undefined)clearTimeout(expiry);
   expiry=setTimeout(()=>{openingEntry.current=null;},0);
  };
  doc.addEventListener('click',clicked,true);
  return()=>{doc.removeEventListener('focusin',focused);doc.removeEventListener('click',clicked,true);if(expiry!==undefined)clearTimeout(expiry);if(!current.current.open)openingEntry.current=null;};
 },[open,content,remember,repair]);
 const onOpenAutoFocus=useCallback((event:AutoFocusEvent)=>{
  event.preventDefault();if(!current.current.open)return;
  remember();
  const panel=content.current,active=panel?.ownerDocument.activeElement;
  const other=active instanceof HTMLElement?active.closest(openModalSelector):null;
  if(other&&other!==panel&&saved.current?.scope!==other)return;
  focusContent();
 },[content,remember,focusContent]);
 const onCloseAutoFocus=useCallback((event:AutoFocusEvent)=>{
  event.preventDefault();
  if(!current.current.active)return;
  if(current.current.open){repair();return;}
  const panel=event.target instanceof HTMLElement?event.target:content.current,doc=panel?.ownerDocument??document,active=doc.activeElement;
  if(active instanceof HTMLElement&&isUsableFocusTarget(active)&&(!panel||!ownsPresentationFocus(panel,active)))return;
  if(!isUsableFocusTarget(saved.current?.target)&&isUsableFocusTarget(fallback.current)&&!doc.querySelector(openModalSelector)){fallback.current.focus({preventScroll:true});return;}
  if(saved.current)restoreReturnFocus(saved.current,doc);
 },[content,repair]);
 const activate=useCallback((options?:DialogActivationOptions,preferredTarget?:HTMLElement|null)=>{
  const panel=content.current;if(!current.current.open||!panel)return;
  const active=panel.ownerDocument.activeElement;
  if(options?.returnFocus!==undefined){saved.current=captureReturnFocus(options.returnFocus);pinnedReturn.current=true;}else{pinnedReturn.current=false;remember();}
  if(options?.fallbackFocus!==undefined)fallback.current=options.fallbackFocus;
  if(active&&ownsPresentationFocus(panel,active))return;
  if(isUsableFocusTarget(preferredTarget)&&ownsPresentationFocus(panel,preferredTarget))preferredTarget.focus({preventScroll:true});else focusContent();
 },[content,remember,focusContent]);
 return {onOpenAutoFocus,onCloseAutoFocus,activate};
}
