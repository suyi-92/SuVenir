import React,{useId,useLayoutEffect,useRef} from 'react';
import {IconButton,TextField} from '../components.js';
import type {FieldProps} from '../field.js';

export interface PathFieldProps extends FieldProps {
 value:string;
 onValueChange:(value:string)=>void;
 onBrowse?:()=>void;
 disabled?:boolean;
 readOnly?:boolean;
 busy?:boolean;
 name?:string;
 form?:string;
 placeholder?:string;
 autoFocus?:boolean;
}

/** A controlled, literal text value. The caller owns selection and path meaning. */
export function PathField({value,onValueChange,onBrowse,disabled=false,readOnly=false,busy=false,
 name,form,placeholder,autoFocus,...field}:PathFieldProps){
 const root=useRef<HTMLDivElement>(null),statusId=useId();
 const blocked=disabled||readOnly||busy;
 const active=root.current?.ownerDocument.activeElement;
 // Read before the commit: setting native disabled on a focused action can blur
 // it before a layout effect sees the old owner. An outside focus is never ours.
 const previousFocus=busy&&active&&root.current?.contains(active)?active:null;
 useLayoutEffect(()=>{
  const container=root.current,doc=container?.ownerDocument,input=container?.querySelector('input');
  if(!busy||!previousFocus||!container||!doc||!input||input.disabled)return;
  const current=doc.activeElement;
  if(current===previousFocus&&previousFocus instanceof HTMLButtonElement&&previousFocus.disabled||
   current===doc.body||current===doc.documentElement)input.focus({preventScroll:true});
 },[busy]);

 const clear=(event:React.MouseEvent<HTMLButtonElement>)=>{
  if(blocked||value==='')return;
  const action=event.currentTarget,container=root.current,doc=action.ownerDocument;
  onValueChange('');
  // React applies the caller's accepted/rejected value before this microtask.
  // Keep natural focus chosen by the caller, and never revive an unmounted field.
  queueMicrotask(()=>{
   const input=container?.isConnected?container.querySelector('input'):null;
   if(!input||input.disabled||root.current!==container)return;
   const current=doc.activeElement;
   if(current===action||current===input||current===doc.body||current===doc.documentElement)input.focus({preventScroll:true});
  });
 };
 const describedBy=[field['aria-describedby'],busy?statusId:null].filter(Boolean).join(' ')||undefined;
 return <div className="ui-path-field" ref={root} data-busy={busy||undefined} data-has-browse={Boolean(onBrowse)||undefined}>
  <TextField {...field} aria-describedby={describedBy} type="text" value={value} name={name} form={form}
   placeholder={placeholder} autoFocus={autoFocus} disabled={disabled} readOnly={readOnly||busy}
   aria-busy={busy||undefined} onChange={event=>{if(!blocked)onValueChange(event.currentTarget.value);}}
   trailing={<>
    <IconButton type="button" label={`清除${field.label}`} icon="close" size="sm" data-ui-path-clear
     disabled={blocked||value===''} onClick={clear}/>
    {onBrowse&&<IconButton type="button" label={`选择${field.label}`} icon="folder" size="sm" data-ui-path-browse
     disabled={disabled||readOnly} loading={busy} onClick={()=>{if(!blocked)onBrowse();}}/>}
   </>}/>
  {busy&&<p id={statusId} role="status" className="ui-field-help">正在选择{field.label}…</p>}
 </div>;
}
