import {useLayoutEffect,useRef,type RefObject} from 'react';

// Radix invokes the top layer's Escape callback during document capture, before
// React handlers on its children. Let the focused editor cancel there first.
const cancellations=new WeakMap<HTMLElement,{cancel:(event:KeyboardEvent)=>boolean;duringComposition:boolean}>();
export function useEscapeCancellation(ref:RefObject<HTMLElement|null>,cancel:(event:KeyboardEvent)=>boolean,duringComposition=false){
 const latest=useRef(cancel);latest.current=cancel;
 useLayoutEffect(()=>{
  const node=ref.current;if(!node)return;
  cancellations.set(node,{cancel:event=>latest.current(event),duringComposition});
  return()=>{cancellations.delete(node);};
 },[ref,duringComposition]);
}
export function cancelPendingEscape(event:KeyboardEvent){
 if(event.defaultPrevented)return;
 let target=event.target instanceof HTMLElement?event.target:null;
 while(target){
  const editor=cancellations.get(target);
  if(editor&&(!(event.isComposing||event.keyCode===229)||editor.duringComposition)&&editor.cancel(event)){
   event.preventDefault();event.stopPropagation();return;
  }
  target=target.parentElement;
 }
}
