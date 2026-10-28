import {useCallback,useRef,type RefObject} from 'react';

interface ScrollController {
 retain:()=>()=>void;
 stop:(node:HTMLElement)=>void;
}
const controllers=new WeakMap<Document,ScrollController>();
const bindings=new WeakMap<HTMLElement,{users:number;authored:boolean}>();

/** One passive listener per document, including portals and explicit app scroll areas. */
function controllerFor(doc:Document):ScrollController {
 const existing=controllers.get(doc);if(existing)return existing;
 const view=doc.defaultView;
 const idle=new Map<HTMLElement,number>();
 const observer=view?new view.MutationObserver(()=>{
  for(const node of idle.keys())if(!node.isConnected)stop(node);
 }):null;
 let users=0;
 const stop=(node:HTMLElement)=>{
  const timer=idle.get(node);if(timer!==undefined)view?.clearTimeout(timer);
  idle.delete(node);node.removeAttribute('data-scrolling');
  if(idle.size===0)observer?.disconnect();
 };
 const scroll=(event:Event)=>{
  const node=event.target===doc?doc.scrollingElement:event.target;
  if(!view||!(node instanceof view.HTMLElement)||!node.classList.contains('ui-scroll-area'))return;
  const timer=idle.get(node);if(timer!==undefined)view.clearTimeout(timer);
  node.setAttribute('data-scrolling','true');
  idle.set(node,view.setTimeout(()=>stop(node),500));
  if(idle.size===1)observer?.observe(doc,{subtree:true,childList:true});
 };
 const controller:ScrollController={stop,retain:()=>{
  if(users++===0)doc.addEventListener('scroll',scroll,{capture:true,passive:true});
  let retained=true;
  return()=>{
   if(!retained)return;retained=false;
   if(--users===0){
    doc.removeEventListener('scroll',scroll,true);
    for(const node of idle.keys())stop(node);
    controllers.delete(doc);
   }
  };
 }};
 controllers.set(doc,controller);return controller;
}

/** ThemeProvider enables the documented ui-scroll-area CSS behavior marker. */
export function retainScrollAreas(doc:Document){
 const root=doc.scrollingElement??doc.documentElement;
 return bindScrollArea(root as HTMLElement);
}

/** Existing native viewports keep their DOM, refs, focus and scroll semantics. */
export function bindScrollArea(node:HTMLElement){
 const controller=controllerFor(node.ownerDocument),release=controller.retain();
 const binding=bindings.get(node)??{users:0,authored:node.classList.contains('ui-scroll-area')};
 binding.users++;bindings.set(node,binding);node.classList.add('ui-scroll-area');
 let bound=true;
 return()=>{
  if(!bound)return;bound=false;
  if(--binding.users===0){controller.stop(node);if(!binding.authored)node.classList.remove('ui-scroll-area');bindings.delete(node);}
  release();
 };
}

/** Stable callback ref; bindings and their pending idle timers end at unmount. */
export function useScrollArea<T extends HTMLElement>(target?:RefObject<T|null>){
 const current=useRef<T|null>(null),cleanup=useRef<(()=>void)|undefined>(undefined);
 return useCallback((node:T|null)=>{
  if(current.current===node)return;
  cleanup.current?.();cleanup.current=undefined;current.current=node;
  if(target)target.current=node;
  if(node)cleanup.current=bindScrollArea(node);
 },[target]);
}
