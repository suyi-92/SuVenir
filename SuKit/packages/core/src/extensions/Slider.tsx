import React,{useEffect,useLayoutEffect,useRef} from 'react';
import {Field,type FieldProps} from '../field.js';
import {normalizeNumber,numberRules,stepNumber} from '../number-rules.js';
import {useEscapeCancellation} from '../escape-cancellation.js';
import {usePointerFocus} from '../input-modality.js';

export interface SliderProps extends Omit<FieldProps,'required'> {
 value:number;
 onValueChange:(value:number)=>void;
 onValueCommit?:(value:number)=>void;
 min?:number;
 max?:number;
 step?:number;
 disabled?:boolean;
 unit?:string;
 name?:string;
 form?:string;
}
type Operation={kind:'pointer'|'keyboard'|'assistive';start:number;requested?:number;accepted:number;key?:string};
const adjustmentKeys=new Set(['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End','PageUp','PageDown']);

/** Native horizontal range interaction, with explicit controlled completion. */
export function Slider({value,onValueChange,onValueCommit,min=0,max=100,step=1,disabled=false,unit,name,form,...field}:SliderProps) {
 const rules=numberRules({min,max,step}),current=normalizeNumber(value,rules);
 const maximum=normalizeNumber(max,rules);
 const blocked=disabled||!rules.valid||current===null||maximum===null||min===maximum;
 const focusState=usePointerFocus(blocked);
 const input=useRef<HTMLInputElement>(null),operation=useRef<Operation|null>(null);
 const pointerCleanup=useRef<()=>void>(()=>{}),pointer=useRef<number|null>(null),ignorePointer=useRef(false),mounted=useRef(false),initial=useRef(value),resetVersion=useRef(0);
 const latest=useRef({current,onValueChange,onValueCommit,blocked,rules});
 latest.current={current,onValueChange,onValueCommit,blocked,rules};
 const clearPointer=()=>{pointerCleanup.current();pointerCleanup.current=()=>{};pointer.current=null;ignorePointer.current=false;};
 const cancel=()=>{
  if(pointer.current!==null)ignorePointer.current=true;
  // Keep only the current pointer's end listeners until it ends. In-flight native
  // input remains ignored, but a later assistive change is not permanently blocked.
  operation.current=null;
 };
 const finish=()=>{
  const active=operation.current,state=latest.current;
  // Logical completion (for example blur) does not end a physical drag. Keep
  // its identity and suppress remaining native input until its matching end.
  operation.current=null;if(pointer.current!==null)ignorePointer.current=true;
  if(active&&mounted.current&&!state.blocked&&state.current===active.accepted&&active.accepted!==active.start)
   state.onValueCommit?.(active.accepted);
 };
 const cancelEscape=()=>{if(!operation.current)return false;cancel();return true;};
 useEscapeCancellation(input,cancelEscape);
 const request=(next:number|null)=>{
  const state=latest.current,active=operation.current;
  if(!active||next===null||state.blocked||next===state.current)return;
  active.requested=next;state.onValueChange(next);
 };
 // Only an echo of this operation's requested value is acceptance. Any unrelated
 // external update cancels it, so stale pointerup/keyup cannot commit reset state.
 useLayoutEffect(()=>{
  if(blocked){cancel();return;}
  const active=operation.current;if(!active)return;
  if(current!==active.accepted){
   if(current!==null&&current===active.requested){active.accepted=current;active.requested=undefined;}
   else cancel();
  }
 },[value,current,blocked]);
 useLayoutEffect(()=>cancel(),[min,max,step,disabled]);
 useLayoutEffect(()=>{resetVersion.current++;},[value,min,max,step,disabled]);
 useEffect(()=>{
  mounted.current=true;
  const windowBlur=()=>cancel();
  const view=input.current?.ownerDocument.defaultView;
  view?.addEventListener('blur',windowBlur);
  return()=>{mounted.current=false;cancel();clearPointer();view?.removeEventListener('blur',windowBlur);};
 },[]);
 useEffect(()=>{
  const owner=input.current?.form;if(!owner)return;
  let alive=true;
  const timers=new Set<ReturnType<typeof setTimeout>>();
  const reset=(event:Event)=>{
   const version=resetVersion.current;
   const timer=setTimeout(()=>{
   timers.delete(timer);
   if(!alive||event.defaultPrevented||version!==resetVersion.current)return;
   cancel();
   const state=latest.current,next=normalizeNumber(initial.current,state.rules);
   if(!state.blocked&&next!==null&&next!==state.current)state.onValueChange(next);
   },0);
   timers.add(timer);
  };
  owner.addEventListener('reset',reset);
  return()=>{alive=false;for(const timer of timers)clearTimeout(timer);owner.removeEventListener('reset',reset);};
 },[form]);

 const display=current===null?'未设置':`${current}${unit?` ${unit}`:''}`;
 return <Field {...field} error={field.error??rules.error}>{attributes=><>
  {name&&<input type="hidden" name={name} form={form} value={current??''} disabled={disabled||!rules.valid||current===null}/>}
  <div className="ui-slider-control" data-disabled={blocked||undefined}>
   <input {...attributes} ref={input} className="ui-slider" type="range" dir="ltr" form={form}
    data-pointer-focus={focusState.pointerFocus||undefined}
    min={rules.valid?min:0} max={rules.valid&&maximum!==null?maximum:100} step={rules.valid?step:1}
    value={current??(rules.valid?min:0)} disabled={blocked} aria-orientation="horizontal" aria-valuetext={display}
    onFocus={focusState.onFocus}
    onPointerDown={event=>{
     focusState.onPointerDown(event);
     if(blocked||event.button!==0||!event.isPrimary||current===null)return;
     cancel();clearPointer();
     operation.current={kind:'pointer',start:current,accepted:current};
     const view=event.currentTarget.ownerDocument.defaultView,pointerId=event.pointerId;
     if(!view)return;
     pointer.current=pointerId;
     const up=(native:PointerEvent)=>{if(native.pointerId===pointerId){finish();clearPointer();}};
     const abort=(native:PointerEvent)=>{if(native.pointerId===pointerId){cancel();clearPointer();}};
     view.addEventListener('pointerup',up);view.addEventListener('pointercancel',abort);
     pointerCleanup.current=()=>{view.removeEventListener('pointerup',up);view.removeEventListener('pointercancel',abort);};
    }}
    onChange={event=>{
     if(blocked||current===null||ignorePointer.current)return;
     const standalone=!operation.current;
     if(standalone)operation.current={kind:'assistive',start:current,accepted:current};
     request(normalizeNumber(event.currentTarget.valueAsNumber,rules));
     if(standalone)queueMicrotask(()=>{if(operation.current?.kind==='assistive')finish();});
    }}
    onKeyDown={event=>{
     focusState.onKeyDown(event);
     if(event.key==='Escape'&&cancelEscape()){event.preventDefault();event.stopPropagation();return;}
     if(!adjustmentKeys.has(event.key)||event.altKey||event.ctrlKey||event.metaKey||blocked||current===null)return;
     event.preventDefault();
     // Adjustment keys during a drag belong to that pointer operation. A
     // canceled pointer stays suppressed until it physically ends.
     if(ignorePointer.current)return;
     if(operation.current?.kind!=='keyboard'&&operation.current?.kind!=='pointer'){
      cancel();operation.current={kind:'keyboard',start:current,accepted:current,key:event.key};
     }
     let next:number|null;
     if(event.key==='Home')next=min;
     else if(event.key==='End')next=maximum;
     else if(event.key==='PageUp'||event.key==='PageDown')next=normalizeNumber(current,rules,event.key==='PageUp'?10:-10);
     else next=stepNumber(current,event.key==='ArrowRight'||event.key==='ArrowUp'?1:-1,rules);
     request(next);
    }}
    onKeyUp={event=>{if(operation.current?.kind==='keyboard'&&event.key===operation.current.key)finish();}}
    onBlur={event=>{focusState.onBlur(event);finish();}}/>
   <span className="ui-slider-value" aria-hidden="true">{display}</span>
  </div>
 </>}</Field>;
}
