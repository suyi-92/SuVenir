import React,{createContext,useCallback,useContext,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import * as ToastPrimitive from '@radix-ui/react-toast';
import {IconButton} from '../components.js';
import {Icon} from '../icons.js';
import {captureReturnFocus,restoreReturnFocus} from '../menu-focus.js';

export type ToastOptions={tone?:'neutral'|'positive'};
export interface ToastApi {
 toast:(message:string,options?:ToastOptions)=>string;
 dismiss:(id:string)=>void;
}
export interface ToastProviderProps {children:React.ReactNode;duration?:number}
export interface ToastProps {id?:string;message:string;tone?:'neutral'|'positive';onClose:()=>void}
type Entry={id:string;message:string;tone:'neutral'|'positive'};
const Context=createContext<ToastApi|null>(null);

/** Presentation used by the provider; no second timer or competing live region. */
export function Toast({id,message,tone='neutral',onClose}:ToastProps){
 return <ToastPrimitive.Root className="ui-toast" data-tone={tone} data-ui-toast="" data-toast-id={id} type="background" open onOpenChange={open=>{if(!open)onClose();}}>
  <Icon name={tone==='positive'?'check':'info'} size={18}/>
  <ToastPrimitive.Title className="ui-toast-message">{message}</ToastPrimitive.Title>
  <ToastPrimitive.Close asChild><IconButton label={`关闭通知：${message}`} icon="close" size="sm"/></ToastPrimitive.Close>
 </ToastPrimitive.Root>;
}

export function ToastProvider({children,duration=5000}:ToastProviderProps){
 const [entries,setEntries]=useState<Entry[]>([]),current=useRef<Entry[]>([]),sequence=useRef(0);
 const [host,setHost]=useState<HTMLDivElement|null>(null);
 const savedFocus=useRef<ReturnType<typeof captureReturnFocus>>({target:null,scope:null}),returnPending=useRef(false);
 const update=useCallback((next:Entry[])=>{current.current=next;setEntries(next);},[]);
 const dismiss=useCallback((id:string)=>{
  if(!current.current.some(entry=>entry.id===id))return;
  const active=host?.ownerDocument.activeElement;
  // Radix moves a manually closed Toast's focus to the viewport before onClose.
  if(active instanceof HTMLElement&&(active.closest<HTMLElement>('[data-ui-toast]')?.dataset.toastId===id||active===host?.querySelector('.ui-toast-viewport')))returnPending.current=true;
  update(current.current.filter(entry=>entry.id!==id));
 },[host,update]);
 const toast=useCallback((message:string,{tone='neutral'}:ToastOptions={})=>{
  const text=message.trim();if(!text)return '';
  const duplicate=current.current.find(entry=>entry.message===text&&entry.tone===tone);
  if(duplicate)return duplicate.id; // Active duplicates neither stack nor restart their clock.
  const id=`mono-toast-${++sequence.current}`;
  const active=host?.ownerDocument.activeElement;
  if(current.current.length===3&&active instanceof HTMLElement&&host?.querySelector('.ui-toast')?.contains(active))returnPending.current=true;
  update([...current.current.slice(-2),{id,message:text,tone}]);
  return id;
 },[host,update]);
 // Keep a stable portal host inside the active Dialog's focus/aria scope. Moving
 // the host preserves Toast instances, remaining time and single announcements.
 useLayoutEffect(()=>{
  const node=document.createElement('div');node.className='ui-toast-host';node.setAttribute('aria-live','off');
  const place=()=>{
   const dialogs=document.querySelectorAll<HTMLElement>('[role="dialog"][data-state="open"]');
   const parent=dialogs.item(dialogs.length-1)??document.body;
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
   const target=event.target.closest<HTMLElement>('[data-ui-toast]');
   const entry=current.current.find(item=>item.id===target?.dataset.toastId);
   if(entry){event.preventDefault();event.stopPropagation();dismiss(entry.id);}
  };
  host.ownerDocument.defaultView?.addEventListener('keydown',escape,true);
  return()=>host.ownerDocument.defaultView?.removeEventListener('keydown',escape,true);
 },[host,dismiss]);
 useLayoutEffect(()=>{
  if(returnPending.current&&host){
   returnPending.current=false;
   const next=host.querySelector<HTMLElement>('.ui-toast');
   if(next)next.focus({preventScroll:true});else restoreReturnFocus(savedFocus.current,host.ownerDocument);
  }
 },[entries,host]);
 const api=useMemo(()=>({toast,dismiss}),[toast,dismiss]);
 const timeout=Number.isFinite(duration)&&duration>0?duration:5000;
 return <Context.Provider value={api}><ToastPrimitive.Provider duration={timeout} label="通知" announcerContainer={host??undefined}>
  {children}
  {entries.map(entry=><Toast key={entry.id} {...entry} onClose={()=>dismiss(entry.id)}/>)}
  {host&&createPortal(<ToastPrimitive.Viewport className="ui-toast-viewport" label="通知（按 {hotkey} 聚焦）" onFocusCapture={event=>{
   if(event.relatedTarget instanceof HTMLElement&&!event.currentTarget.contains(event.relatedTarget))savedFocus.current=captureReturnFocus(event.relatedTarget);
  }}/>,host)}
 </ToastPrimitive.Provider></Context.Provider>;
}

export function useToast():ToastApi {
 const api=useContext(Context);if(!api)throw new Error('useToast must be used within ToastProvider.');return api;
}
