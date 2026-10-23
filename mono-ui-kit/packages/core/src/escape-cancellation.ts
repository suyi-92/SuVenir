import {useLayoutEffect,useRef,type RefObject} from 'react';

// Radix invokes the top layer's Escape callback during document capture, before
// React handlers on its children. Let the focused editor cancel there first.
const cancellations=new WeakMap<HTMLElement,()=>boolean>();
export function useEscapeCancellation(ref:RefObject<HTMLElement|null>,cancel:()=>boolean){
 const latest=useRef(cancel);latest.current=cancel;
 useLayoutEffect(()=>{
  const node=ref.current;if(!node)return;
  cancellations.set(node,()=>latest.current());
  return()=>{cancellations.delete(node);};
 },[ref]);
}
export function cancelPendingEscape(event:KeyboardEvent){
 if(event.defaultPrevented||event.isComposing||event.keyCode===229)return;
 let target=event.target instanceof HTMLElement?event.target:null;
 while(target){
  if(cancellations.get(target)?.()){
   event.preventDefault();event.stopPropagation();return;
  }
  target=target.parentElement;
 }
}
