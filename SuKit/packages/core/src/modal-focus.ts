import {useCallback,useLayoutEffect,useRef,useState,type RefObject} from 'react';
import {captureReturnFocus,isUsableFocusTarget,restoreReturnFocus} from './menu-focus.js';
import {ownsPresentationFocus} from './presentation-scope.js';
import {openModalSelector} from './modal-scope.js';
import {retainInputModality} from './input-modality.js';
import type {DialogActivationOptions} from './dialog-activation.js';

type AutoFocusEvent=Event;
const candidates='button,input:not([type="hidden"]),textarea,select,a[href],summary,[tabindex],[contenteditable="true"]';
function tabStops(root:HTMLElement){
 return Array.from(root.querySelectorAll<HTMLElement>(candidates)).filter(node=>node.tabIndex>=0&&!node.hasAttribute('data-radix-focus-guard')&&isUsableFocusTarget(node))
  .sort((a,b)=>(a.tabIndex||Infinity)-(b.tabIndex||Infinity));
}
export function enterDialogTabOrder(event:React.KeyboardEvent<HTMLElement>,modal=true){
 const panel=event.currentTarget,target=event.target;
 if(event.key!=='Tab'||event.defaultPrevented||event.altKey||event.ctrlKey||event.metaKey||!(target instanceof HTMLElement)||!panel.contains(target))return;
 if(target!==panel&&modal)return;
 const stops=tabStops(panel);
 if(target===panel){
  event.preventDefault();
  (event.shiftKey?stops.at(-1):stops[0])?.focus();
 }else if(target===(event.shiftKey?stops[0]:stops.at(-1))){
  // Radix also loops nonmodal Content. Continue through the document's usable
  // controls instead when a keyboard user leaves a top-level tool.
  const page=tabStops(panel.ownerDocument.body),origin=page.indexOf(target),step=event.shiftKey?-1:1;
  if(origin<0)return;
  for(let distance=1;distance<page.length;distance++){
   const next=page[(origin+step*distance+page.length)%page.length];
   if(next&&!panel.contains(next)){event.preventDefault();next.focus();break;}
  }
 }
}
/** One session's return identity survives a Presence exit reversal. Radix's
 * mount-only autofocus still handles mounting; a reused surface also repairs
 * focus after inert sent it to body. No page timers or guessed exit duration. */
export function useModalFocus(open:boolean,content:RefObject<HTMLDivElement|null>,active=true){
 useLayoutEffect(()=>retainInputModality(content.current?.ownerDocument??document),[content]);
 const saved=useRef<ReturnType<typeof captureReturnFocus>|null>(null);
 if(saved.current===null)saved.current=captureReturnFocus(document.activeElement instanceof HTMLElement?document.activeElement:null);
 const pinnedReturn=useRef(false);
 const current=useRef({open,active});
 const opening=useRef(open);
 const [unlocked,setUnlocked]=useState(false);
 if(!open||!current.current.open)opening.current=open;
 if(open&&!current.current.open)pinnedReturn.current=false;
 current.current={open,active};
 const openingEntry=useRef<HTMLElement|null>(null);
 const fallback=useRef<HTMLElement|null>(null);
 const remember=useCallback(()=>{
  if(pinnedReturn.current)return;
  const panel=content.current,doc=panel?.ownerDocument??document,active=doc.activeElement;
  if(active instanceof HTMLElement&&isUsableFocusTarget(active)&&(!panel||!ownsPresentationFocus(panel,active)))saved.current=captureReturnFocus(active);
 },[content]);
 const focusContent=useCallback(()=>{
  const panel=content.current;if(!current.current.open||!panel)return;
  if(isUsableFocusTarget(panel)&&panel.ownerDocument.activeElement!==panel)panel.focus({preventScroll:true});
 },[content]);
 const unlock=useCallback(()=>{
  const panel=content.current;
  if(!current.current.open||!panel||!opening.current)return;
  // Descendants mounted with inert already present, including arbitrary React
  // autoFocus inputs and layout-effect editors. Release only for this entrance.
  opening.current=false;panel.inert=false;setUnlocked(true);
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
   remember();unlock();repair();const frame=doc.defaultView?.requestAnimationFrame(()=>{repair();openingEntry.current=null;});
   return()=>{if(frame!==undefined)doc.defaultView?.cancelAnimationFrame(frame);doc.removeEventListener('focusin',focused);openingEntry.current=null;};
  }
  // Capture a real new entrance before React mounts/autoFocuses its children.
  // Body, exiting surfaces and hidden fields cannot overwrite this identity.
  if(content.current)content.current.inert=true;
  setUnlocked(false);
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
 },[open,content,remember,repair,unlock]);
 const onOpenAutoFocus=useCallback((event:AutoFocusEvent)=>{
  event.preventDefault();if(!current.current.open)return;
  remember();unlock();
  const panel=content.current,active=panel?.ownerDocument.activeElement;
  const other=active instanceof HTMLElement?active.closest(openModalSelector):null;
  if(other&&other!==panel&&saved.current?.scope!==other)return;
  if(active instanceof HTMLElement&&panel&&ownsPresentationFocus(panel,active))return;
  focusContent();
 },[content,remember,focusContent,unlock]);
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
 return {inert:!open||!unlocked,onOpenAutoFocus,onCloseAutoFocus,activate};
}
