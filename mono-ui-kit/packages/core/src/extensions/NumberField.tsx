import React,{useEffect,useLayoutEffect,useRef,useState} from 'react';
import {Button} from '../components.js';
import {Field,type FieldProps} from '../field.js';
import {useEscapeCancellation} from '../escape-cancellation.js';
import {normalizeNumber,numberRules,parseNumberDraft,stepNumber} from '../number-rules.js';

export interface NumberFieldProps extends FieldProps {
 value:number|null;
 onValueChange:(value:number|null)=>void;
 min?:number;
 max?:number;
 step?:number;
 size?:'sm'|'md';
 showStepper?:boolean;
 disabled?:boolean;
 readOnly?:boolean;
 name?:string;
 form?:string;
 placeholder?:string;
 autoFocus?:boolean;
}

/** The caller owns committed values; only an unfinished text draft lives here. */
export function NumberField({value,onValueChange,min,max,step=1,size='md',showStepper=false,
 disabled=false,readOnly=false,name,form,placeholder,autoFocus,...field}:NumberFieldProps) {
 const rules=numberRules({min,max,step});
 const current=value===null?null:normalizeNumber(value,rules);
 const text=current===null?'':String(current),blocked=disabled||!rules.valid;
 const [draft,setDraft]=useState<string|null>(null),[inputError,setInputError]=useState<string>();
 const input=useRef<HTMLInputElement>(null),composing=useRef(false),cancelComposition=useRef(false);
 const initial=useRef(value),resetVersion=useRef(0);
 const latest=useRef({current,rules,onValueChange,blocked,readOnly});
 latest.current={current,rules,onValueChange,blocked,readOnly};
 const cancelEditing=()=>{
  if(draft===null)return false;
  setDraft(null);setInputError(undefined);
  if(composing.current)cancelComposition.current=true;
  return true;
 };
 useEscapeCancellation(input,cancelEditing);

 // External changes replace unfinished editing, including IME drafts. No effect
 // writes back to the caller, and accepted/rejected requests both resolve to props.
 useLayoutEffect(()=>{
  resetVersion.current++;
  setDraft(null);setInputError(undefined);
  if(composing.current)cancelComposition.current=true;
 },[value,min,max,step,disabled,readOnly]);
 useLayoutEffect(()=>{
  input.current?.setCustomValidity(field.required&&current===null&&!readOnly&&!blocked?'请输入有效数值。':'');
 },[current,field.required,readOnly,blocked]);
 useEffect(()=>{
  const owner=input.current?.form;if(!owner)return;
  let alive=true;
  const timers=new Set<ReturnType<typeof setTimeout>>();
  // A microtask can run between native listeners; wait until all listeners have
  // had the opportunity to cancel this reset, including listeners added later.
  const reset=(event:Event)=>{
   const version=resetVersion.current;
   const timer=setTimeout(()=>{
   timers.delete(timer);
   if(!alive||event.defaultPrevented||version!==resetVersion.current)return;
   const state=latest.current;
   setDraft(null);setInputError(undefined);
   if(composing.current)cancelComposition.current=true;
   if(state.blocked||state.readOnly)return;
   const next=initial.current===null?null:normalizeNumber(initial.current,state.rules);
   if(next!==state.current)state.onValueChange(next);
   },0);
   timers.add(timer);
  };
  owner.addEventListener('reset',reset);
  return()=>{alive=false;for(const timer of timers)clearTimeout(timer);owner.removeEventListener('reset',reset);};
 },[form]);

 const request=(next:number|null)=>{
  setDraft(null);setInputError(undefined);
  if(!blocked&&!readOnly&&next!==current)onValueChange(next);
 };
 const commit=()=>{
  if(blocked||readOnly||composing.current||draft===null)return;
  const parsed=parseNumberDraft(draft);
  if(parsed===undefined){setDraft(null);setInputError('请输入有效数值，已恢复上次提交的值。');return;}
  request(parsed===null?null:normalizeNumber(parsed,rules));
 };
 const adjust=(direction:1|-1)=>{
  if(blocked||readOnly||composing.current)return;
  const parsed=draft===null?current:parseNumberDraft(draft);
  request(stepNumber(parsed===undefined?current:parsed,direction,rules));
 };
 const error=field.error??rules.error??inputError;
 const shown=draft??text,parsedShown=parseNumberDraft(shown);
 const ariaNow=typeof parsedShown==='number'?parsedShown:undefined;
 const draftInvalid=parsedShown===undefined||(typeof parsedShown==='number'&&normalizeNumber(parsedShown,rules)!==parsedShown);
 const stepBase=parsedShown===undefined?current:parsedShown;
 const atLimit=(direction:1|-1)=>stepBase!==null&&stepNumber(stepBase,direction,rules)===normalizeNumber(stepBase,rules);
 return <Field {...field} error={error}>{attributes=><>
  {name&&<input type="hidden" name={name} form={form} disabled={blocked} value={text}/>}
  <div className="ui-number-field" data-size={size}>
   <input {...attributes} ref={node=>{input.current=node;if(node)node.autofocus=!!autoFocus;}} className="ui-input ui-number-input"
    type="text" role="spinbutton" inputMode="decimal" autoComplete="off" value={shown} disabled={blocked} readOnly={readOnly}
    form={form} aria-required={field.required||undefined} placeholder={placeholder} autoFocus={autoFocus}
    aria-valuemin={rules.valid?min:undefined} aria-valuemax={rules.valid?max:undefined} aria-valuenow={ariaNow}
    aria-invalid={attributes['aria-invalid']||draftInvalid||undefined}
    aria-valuetext={shown===''?'未设置':ariaNow===undefined?'正在编辑':undefined}
    onChange={event=>{if(!cancelComposition.current&&!blocked&&!readOnly){setDraft(event.target.value);setInputError(undefined);}}}
    onCompositionStart={()=>{composing.current=true;cancelComposition.current=false;}}
    onCompositionEnd={event=>{
     composing.current=false;
     if(!cancelComposition.current&&!blocked&&!readOnly)setDraft(event.currentTarget.value);
     else setDraft(null);
     cancelComposition.current=false;
    }}
    onBlur={()=>{
     // Blurring mid-composition cancels unfinished input; late compositionend
     // must not restore a draft that the caller has already replaced.
     if(composing.current){cancelComposition.current=true;setDraft(null);return;}
     commit();
    }}
    onKeyDown={event=>{
     if(composing.current||event.nativeEvent.isComposing||event.keyCode===229)return;
     if(event.key==='Enter'){
      event.preventDefault();commit();
     }else if(event.key==='Escape'&&cancelEditing()){
      event.preventDefault();event.stopPropagation();
     }else if((event.key==='ArrowUp'||event.key==='ArrowDown')&&!event.altKey&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey){
      event.preventDefault();adjust(event.key==='ArrowUp'?1:-1);
     }
    }}/>
   {showStepper&&<div className="ui-number-stepper">
    <Button size={size} aria-label={`减少${field.label}`} disabled={blocked||readOnly||atLimit(-1)}
     onPointerDown={event=>{if(event.button===0)event.preventDefault();}} onClick={()=>adjust(-1)}>−</Button>
    <Button size={size} aria-label={`增加${field.label}`} disabled={blocked||readOnly||atLimit(1)}
     onPointerDown={event=>{if(event.button===0)event.preventDefault();}} onClick={()=>adjust(1)}>+</Button>
   </div>}
  </div>
 </>}</Field>;
}
