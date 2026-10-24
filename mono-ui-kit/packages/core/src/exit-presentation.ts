import {useCallback,useLayoutEffect,useRef,type SyntheticEvent} from 'react';

/** Keep the last committed open presentation while Radix Presence exits.
 * This retains public render inputs, not a descendant's private async state.
 * Callers still own target identity, requests, drafts and accepted closure. */
export function useExitPresentation<T>(open:boolean,value:T) {
 const lastOpen=useRef(value);
 const current=useRef({open,value});current.current={open,value};
 useLayoutEffect(()=>{if(open)lastOpen.current=value;});
 // Presence calls the component's ref with null after the real exit. Drop the
 // retained render inputs then; a closed mounted root must not keep old data.
 const release=useCallback(()=>{if(!current.current.open)lastOpen.current=current.current.value;},[]);
 const blockClosed=useCallback((event:SyntheticEvent)=>{if(!current.current.open){event.preventDefault();event.stopPropagation();}},[]);
 return {shown:open?value:lastOpen.current,release,blockClosed};
}
