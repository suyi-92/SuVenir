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
 const root=useRef<HTMLDivElement>(null),browseButton=useRef<HTMLButtonElement>(null),statusId=useId();
 const browseFocus=useRef<{container:HTMLDivElement;button:HTMLButtonElement;owned:boolean}|null>(null);
 const blocked=disabled||readOnly||busy;
 const active=root.current?.ownerDocument.activeElement;
 // Capture the browse owner before loading disables its native button.
 const previousBrowse=busy&&active===browseButton.current?browseButton.current:null;
 useLayoutEffect(()=>{
  const container=root.current,doc=container?.ownerDocument;
  if(!container||!doc)return;
  if(busy){
   if(!previousBrowse)return;
   const current=doc.activeElement;
   const pending={container,button:previousBrowse,owned:current===previousBrowse||current===doc.body||current===doc.documentElement};
   browseFocus.current=pending;
   const onFocus=(event:FocusEvent)=>{
    if(event.target!==pending.button&&event.target!==doc.body&&event.target!==doc.documentElement)pending.owned=false;
   };
   const onPointer=(event:PointerEvent)=>{
    if(!event.defaultPrevented&&event.target instanceof Node&&!container.contains(event.target))pending.owned=false;
   };
   const onKey=(event:KeyboardEvent)=>{if(event.key==='Tab')pending.owned=false;};
   doc.addEventListener('focusin',onFocus);
   doc.addEventListener('pointerdown',onPointer);
   doc.addEventListener('keydown',onKey);
   return ()=>{
    doc.removeEventListener('focusin',onFocus);
    doc.removeEventListener('pointerdown',onPointer);
    doc.removeEventListener('keydown',onKey);
   };
  }
  const pending=browseFocus.current;
  browseFocus.current=null;
  if(!pending?.owned||pending.container!==container||!container.isConnected||!onBrowse||
   disabled||readOnly||pending.button.disabled||browseButton.current!==pending.button)return;
  const current=doc.activeElement;
  if(current===pending.button||current===doc.body||current===doc.documentElement)pending.button.focus({preventScroll:true});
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
 const hasClear=value!=='';
 return <div className="ui-path-field" ref={root} data-busy={busy||undefined} data-has-browse={Boolean(onBrowse)||undefined} data-has-clear={hasClear||undefined}>
  <TextField {...field} aria-describedby={describedBy} type="text" value={value} name={name} form={form}
   placeholder={placeholder} autoFocus={autoFocus} disabled={disabled} readOnly={readOnly||busy}
   aria-busy={busy||undefined} onChange={event=>{if(!blocked)onValueChange(event.currentTarget.value);}}
   trailing={hasClear||onBrowse?<>
    {hasClear&&<IconButton type="button" label={`清除${field.label}`} icon="close" size="sm" data-ui-path-clear
     disabled={blocked} onClick={clear}/>}
    {onBrowse&&<IconButton ref={browseButton} type="button" label={`选择${field.label}`} icon="folder" size="sm" data-ui-path-browse
     disabled={disabled||readOnly} loading={busy} onClick={()=>{if(!blocked)onBrowse();}}/>}
   </>:undefined}/>
  {busy&&<p id={statusId} role="status" className="ui-field-help">正在选择{field.label}…</p>}
 </div>;
}
