import {createContext,useCallback,useContext,useLayoutEffect,useMemo,useRef,useState} from 'react';

interface PresentationScope {active:boolean;owners:readonly Set<HTMLElement>[]}
export const PresentationScopeContext=createContext<PresentationScope>({active:true,owners:[]});
const portalsByOwner=new WeakMap<HTMLElement,Set<HTMLElement>>();

/** React ownership crosses our portals. Only live surfaces belonging to this
 * ancestor are registered; there is no document-wide portal discovery/closing. */
export function usePresentationScope(active:boolean){
 const parent=useContext(PresentationScopeContext),portals=useRef(new Set<HTMLElement>()),ownerNode=useRef<HTMLElement|null>(null);
 const owners=useMemo(()=>[portals.current,...parent.owners],[parent.owners]);
 const scope=useMemo(()=>({active:active&&parent.active,owners}),[active,parent.active,owners]);
 const bindOwner=useCallback((node:HTMLElement|null)=>{if(ownerNode.current)portalsByOwner.delete(ownerNode.current);ownerNode.current=node;if(node)portalsByOwner.set(node,portals.current);},[]);
 return {scope,bindOwner};
}
export function ownsPresentationFocus(owner:HTMLElement,active:Element){
 return owner.contains(active)||Array.from(portalsByOwner.get(owner)??[]).some(portal=>portal.contains(active));
}
export function useOwnedPortal(){
 const {owners}=useContext(PresentationScopeContext);
 const current=useRef<HTMLElement|null>(null);
 return useCallback((node:HTMLElement|null)=>{
  if(current.current)for(const owner of owners)owner.delete(current.current);
  current.current=node;
  if(node)for(const owner of owners)owner.add(node);
 },[owners]);
}

/** A hidden ancestor invalidates temporary interaction, not ordinary child state.
 * Request controlled closure once, and suppress a refused/stale `true` until a
 * new explicit opening or an accepted false. Re-expansion never revives it. */
export function useOwnedOpen(requested:boolean,onOpenChange:(open:boolean)=>void){
 const {active}=useContext(PresentationScopeContext);
 const [suppressed,setSuppressed]=useState(false);
 const notified=useRef(false),latest=useRef(onOpenChange);latest.current=onOpenChange;
 const live=useRef(active);live.current=active;
 useLayoutEffect(()=>{
  if(!active){
   if(requested){setSuppressed(true);if(!notified.current){notified.current=true;latest.current(false);}}
  }else notified.current=false;
  if(!requested)setSuppressed(false);
 },[active,requested]);
 const changeOpen=useCallback((next:boolean)=>{
  if(next&&!live.current)return;
  if(next)setSuppressed(false);
  latest.current(next);
 },[]);
 const isActive=useCallback(()=>live.current,[]);
 return {open:requested&&active&&!suppressed,active,isActive,changeOpen};
}
