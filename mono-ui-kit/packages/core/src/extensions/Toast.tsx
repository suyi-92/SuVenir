import React,{createContext,useCallback,useContext,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {createPortal,flushSync} from 'react-dom';
import * as ToastPrimitive from '@radix-ui/react-toast';
import {IconButton} from '../components.js';
import {Icon} from '../icons.js';
import {captureReturnFocus,restoreReturnFocus} from '../menu-focus.js';
import {closedModalSelector,openModalSelector} from '../modal-scope.js';
import {useScrollArea} from '../scroll-area.js';

export type ToastOptions={tone?:'neutral'|'positive'};
export interface ToastApi {
 toast:(message:string,options?:ToastOptions)=>string;
 dismiss:(id:string)=>void;
}
export interface ToastProviderProps {children:React.ReactNode;duration?:number}
export interface ToastProps {id?:string;message:string;tone?:'neutral'|'positive';onClose:()=>void}
type Entry={id:string;message:string;tone:'neutral'|'positive';open:boolean};
const Context=createContext<ToastApi|null>(null);

/** Presentation used by the provider; no second timer or competing live region. */
export function Toast({id,message,tone='neutral',onClose}:ToastProps){
 return <ToastPresentation id={id} message={message} tone={tone} onClose={onClose} open/>;
}

/** Keep the Radix instance mounted until Presence finishes its CSS exit. */
function ToastPresentation({id,message,tone='neutral',onClose,open,onExited}:ToastProps&{open:boolean;onExited?:()=>void}){
 const node=useRef<HTMLLIElement|null>(null),latest=useRef({open,onExited});
 latest.current={open,onExited};
 const setNode=useCallback((element:HTMLLIElement|null)=>{
  node.current=element;
  if(!element&&!latest.current.open)latest.current.onExited?.();
 },[]);
 // A notification created and dismissed in the same render never mounts a node.
 useLayoutEffect(()=>{if(!open&&!node.current)onExited?.();},[open,onExited]);
 return <ToastPrimitive.Root ref={setNode} className="ui-toast" data-tone={tone} data-ui-toast="" data-toast-id={id} type="background" open={open} inert={!open||undefined} aria-hidden={!open||undefined} tabIndex={open?0:-1} onOpenChange={next=>{if(!next)onClose();}}>
  <Icon name={tone==='positive'?'check':'info'} size={18}/>
  <ToastPrimitive.Title className="ui-toast-message">{message}</ToastPrimitive.Title>
  <ToastPrimitive.Close asChild><IconButton label={`关闭通知：${message}`} icon="close" size="sm"/></ToastPrimitive.Close>
 </ToastPrimitive.Root>;
}

export function ToastProvider({children,duration=5000}:ToastProviderProps){
 const viewportScroll=useScrollArea<HTMLOListElement>();
 const [entries,setEntries]=useState<Entry[]>([]),current=useRef<Entry[]>([]),sequence=useRef(0);
 const [host,setHost]=useState<HTMLDivElement|null>(null);
 const savedFocus=useRef<ReturnType<typeof captureReturnFocus>>({target:null,scope:null}),returnPending=useRef(false);
 const update=useCallback((next:Entry[])=>{current.current=next;setEntries(next);},[]);
 const removeClosed=useCallback((id:string)=>{
  if(current.current.some(entry=>entry.id===id&&!entry.open))update(current.current.filter(entry=>entry.id!==id));
 },[update]);
 const dismiss=useCallback((id:string)=>{
  if(!current.current.some(entry=>entry.id===id&&entry.open))return;
  const active=host?.ownerDocument.activeElement;
  // Radix moves a manually closed Toast's focus to the viewport before onClose.
  if(active instanceof HTMLElement&&(active.closest<HTMLElement>('[data-ui-toast]')?.dataset.toastId===id||active===host?.querySelector('.ui-toast-viewport')))returnPending.current=true;
  update(current.current.map(entry=>entry.id===id?{...entry,open:false}:entry));
 },[host,update]);
 const toast=useCallback((message:string,{tone='neutral'}:ToastOptions={})=>{
  const text=message.trim();if(!text)return '';
  const duplicate=current.current.find(entry=>entry.open&&entry.message===text&&entry.tone===tone);
  if(duplicate)return duplicate.id; // Active duplicates neither stack nor restart their clock.
  const id=`mono-toast-${++sequence.current}`;
  const active=host?.ownerDocument.activeElement;
  // A closing visual must not evict a still-active notification unnecessarily.
  const evicted=current.current.length===3?(current.current.find(entry=>!entry.open)??current.current[0]):undefined;
  if(evicted&&active instanceof HTMLElement&&host?.querySelector(`[data-toast-id="${evicted.id}"]`)?.contains(active))returnPending.current=true;
  update([...current.current.filter(entry=>entry!==evicted),{id,message:text,tone,open:true}]);
  return id;
 },[host,update]);
 // Keep a stable portal host inside the active Dialog's focus/aria scope. Moving
 // the host preserves Toast instances, remaining time and single announcements.
 useLayoutEffect(()=>{
  const node=document.createElement('div');node.className='ui-toast-host';node.setAttribute('aria-live','off');
  const place=()=>{
   const dialogs=document.querySelectorAll<HTMLElement>(openModalSelector);
   // A closing modal remains visible during Presence's exit animation. Keep
   // its host in place until removal so the panel does not suddenly shrink.
   // A new or outer open modal always takes precedence for focus/aria scope.
   const exiting=node.parentElement?.isConnected&&node.parentElement.matches(closedModalSelector)?node.parentElement:null;
   const parent=dialogs.item(dialogs.length-1)??exiting??document.body;
   if(node.parentElement!==parent)parent.appendChild(node);
  };
  place();setHost(node);
  const observer=new MutationObserver(place);observer.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['data-state']});
  return()=>{observer.disconnect();node.remove();};
 },[]);
 useLayoutEffect(()=>{
  if(!host)return;
  const escape=(event:KeyboardEvent)=>{
   if(event.key!=='Escape'||!(event.target instanceof Element))return;
   // Presence retains a Radix layer during exit. Release closed layers before
   // this real Escape reaches the next Dialog/menu; never replay the key.
   if(current.current.some(entry=>!entry.open))flushSync(()=>update(current.current.filter(entry=>entry.open)));
   const target=event.target.closest<HTMLElement>('[data-ui-toast]');
   const entry=current.current.find(item=>item.open&&item.id===target?.dataset.toastId);
   if(entry){event.preventDefault();event.stopPropagation();dismiss(entry.id);}
  };
  host.ownerDocument.defaultView?.addEventListener('keydown',escape,true);
  return()=>host.ownerDocument.defaultView?.removeEventListener('keydown',escape,true);
 },[host,dismiss,update]);
 useLayoutEffect(()=>{
  if(returnPending.current&&host){
   returnPending.current=false;
   const next=host.querySelector<HTMLElement>('.ui-toast[data-state="open"]');
   if(next)next.focus({preventScroll:true});else restoreReturnFocus(savedFocus.current,host.ownerDocument);
  }
 },[entries,host]);
 const api=useMemo(()=>({toast,dismiss}),[toast,dismiss]);
 const timeout=Number.isFinite(duration)&&duration>0?duration:5000;
 return <Context.Provider value={api}><ToastPrimitive.Provider duration={timeout} label="通知" announcerContainer={host??undefined}>
  {children}
  {entries.map(entry=><ToastPresentation key={entry.id} {...entry} onClose={()=>dismiss(entry.id)} onExited={()=>removeClosed(entry.id)}/>)}
  {host&&createPortal(<ToastPrimitive.Viewport ref={viewportScroll} className="ui-toast-viewport" label="通知（按 {hotkey} 聚焦）" onFocusCapture={event=>{
   if(event.relatedTarget instanceof HTMLElement&&!event.currentTarget.contains(event.relatedTarget))savedFocus.current=captureReturnFocus(event.relatedTarget);
  }}/>,host)}
 </ToastPrimitive.Provider></Context.Provider>;
}

export function useToast():ToastApi {
 const api=useContext(Context);if(!api)throw new Error('useToast must be used within ToastProvider.');return api;
}
