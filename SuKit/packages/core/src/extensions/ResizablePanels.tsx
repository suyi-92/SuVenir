import React,{useEffect,useId,useLayoutEffect,useRef,useState} from 'react';
import {Text} from '../components.js';
import {useEscapeCancellation} from '../escape-cancellation.js';
import {usePointerFocus} from '../input-modality.js';
import {useScrollArea} from '../scroll-area.js';

export type ResizablePanelsSize = {
 primarySize:number;
 defaultPrimarySize?:never;
 onSizeChange:(size:number)=>void;
}|{
 primarySize?:never;
 defaultPrimarySize?:number;
 onSizeChange?:(size:number)=>void;
};
export type ResizablePanelsProps = ResizablePanelsSize & {
 primary:React.ReactNode;
 secondary:React.ReactNode;
 primaryLabel:string;
 secondaryLabel?:string;
 minSize?:number;
 maxSize?:number;
 disabled?:boolean;
 onSizeCommit?:(size:number)=>void;
};
type Operation = {
 kind:'pointer'|'keyboard';start:number;accepted:number;requested?:number;
 width:number;pointerId?:number;startX?:number;key?:string;
};
const adjustmentKeys=new Set(['ArrowLeft','ArrowRight','Home','End']);
const project=(size:number,min:number,max:number)=>Math.min(max,Math.max(min,size));

/** Two persistent content slots; sizes are percentages of width excluding the separator. */
export function ResizablePanels({primary,secondary,primaryLabel,secondaryLabel='副栏',primarySize,defaultPrimarySize,
 onSizeChange,onSizeCommit,minSize=20,maxSize=80,disabled=false}:ResizablePanelsProps){
 const controlled=useRef(primarySize!==undefined).current;
 const [internal,setInternal]=useState(()=>defaultPrimarySize??50);
 const [availableWidth,setAvailableWidth]=useState(0),[dragging,setDragging]=useState(false);
 const initialDefault=useRef(defaultPrimarySize);
 const root=useRef<HTMLDivElement>(null),separator=useRef<HTMLDivElement>(null),operation=useRef<Operation|null>(null);
 const primaryScroll=useScrollArea<HTMLDivElement>(),secondaryScroll=useScrollArea<HTMLDivElement>();
 const pointerCleanup=useRef<()=>void>(()=>{}),mounted=useRef(false);
 const primaryId=`${useId()}-primary`,secondaryId=`${useId()}-secondary`;
 const validRange=Number.isFinite(minSize)&&Number.isFinite(maxSize)&&0<minSize&&minSize<=maxSize&&maxSize<100;
 const minimum=validRange?minSize:20,maximum=validRange?maxSize:80;
 const source=controlled?primarySize:internal;
 const modeError=controlled!==(primarySize!==undefined)||(primarySize!==undefined&&defaultPrimarySize!==undefined);
 let error:string|undefined;
 if(modeError)error='primarySize 与 defaultPrimarySize 互斥，且挂载后不能切换受控模式。';
 else if(!validRange)error='minSize/maxSize 必须是有限百分比，且满足 0 < minSize ≤ maxSize < 100。';
 else if(!Number.isFinite(source)||(!controlled&&!Number.isFinite(initialDefault.current??50)))error='尺寸必须是有限百分比，不能使用 NaN 或 Infinity。';
 else if(!primaryLabel.trim())error='primaryLabel 必须提供主栏的可访问名称。';
 else if(controlled&&typeof onSizeChange!=='function')error='受控模式必须提供 onSizeChange。';
 const display=project(typeof source==='number'&&Number.isFinite(source)?source:50,minimum,maximum);
 const blocked=disabled||Boolean(error)||minimum===maximum||availableWidth<=0;
 const pointer=usePointerFocus(blocked);
 const latest=useRef({display,source,blocked,onSizeChange,onSizeCommit,minimum,maximum});
 latest.current={display,source,blocked,onSizeChange,onSizeCommit,minimum,maximum};
 const measure=()=>Math.max(0,(root.current?.getBoundingClientRect().width??0)-(separator.current?.getBoundingClientRect().width??0));
 const clearPointer=()=>{const cleanup=pointerCleanup.current;pointerCleanup.current=()=>{};cleanup();if(mounted.current)setDragging(false);};
 const cancel=()=>{operation.current=null;clearPointer();};
 const finish=()=>{
  const active=operation.current,state=latest.current;operation.current=null;clearPointer();
  if(active&&mounted.current&&!state.blocked&&Math.abs(measure()-active.width)<=.01&&state.display===active.accepted&&active.accepted!==active.start)
   state.onSizeCommit?.(active.accepted);
 };
 const cancelEscape=()=>{if(!operation.current)return false;cancel();return true;};
 useEscapeCancellation(separator,cancelEscape);
 const request=(next:number)=>{
  const active=operation.current,state=latest.current;if(!active||state.blocked)return;
  if(Math.abs(measure()-active.width)>.01){cancel();return;}
  const projected=project(Math.round(next*10000)/10000,state.minimum,state.maximum);
  if(projected===state.display)return;
  active.requested=projected;
  if(!controlled)setInternal(projected);
  state.onSizeChange?.(projected);
 };
 // A requested value echoed by the parent is acceptance; any unrelated external
 // size update cancels this operation, including updates with the same projection.
 const previousSource=useRef(source);
 useLayoutEffect(()=>{
  const changed=!Object.is(previousSource.current,source);previousSource.current=source;
  const active=operation.current;if(!active)return;
  if(blocked){cancel();return;}
  if(changed){
   if(source===active.requested&&display===active.requested){active.accepted=display;active.requested=undefined;}
   else cancel();
  }
 },[source,display,blocked]);
 useLayoutEffect(()=>{cancel();},[minSize,maxSize,disabled,modeError]);
 useLayoutEffect(()=>{
  const node=root.current;if(!node)return;
  let previous=measure();setAvailableWidth(previous);
  const observer=new ResizeObserver(()=>{
   const width=measure();if(Math.abs(width-previous)<=.01)return;
   previous=width;
   if(operation.current&&Math.abs(operation.current.width-width)>.01)cancel();
   setAvailableWidth(width);
  });
  observer.observe(node);
  return()=>observer.disconnect();
 },[]);
 useEffect(()=>{
  mounted.current=true;const view=separator.current?.ownerDocument.defaultView;
  const blur=()=>cancel();view?.addEventListener('blur',blur);
  return()=>{mounted.current=false;cancel();view?.removeEventListener('blur',blur);};
 },[]);
 return <div className="ui-resizable-layout">
  <div ref={root} className="ui-resizable-panels" data-resizing={dragging||undefined} dir="ltr"
   style={{gridTemplateColumns:`minmax(0,${display}fr) var(--ui-resizable-gutter) minmax(0,${100-display}fr)`}}>
   <div ref={primaryScroll} id={primaryId} className="ui-resizable-panel" data-panel="primary" role="region" aria-label={primaryLabel||'主栏'}>{primary}</div>
   <div ref={separator} className="ui-resizable-separator" role="separator" tabIndex={0} data-pointer-focus={pointer.pointerFocus||undefined}
    aria-label={primaryLabel||'主栏'} aria-orientation="vertical" aria-controls={primaryId}
    aria-valuemin={minimum} aria-valuemax={maximum} aria-valuenow={display} aria-valuetext={`${display}%`} aria-disabled={blocked||undefined}
    onFocus={pointer.onFocus}
    onPointerDown={event=>{
     pointer.onPointerDown(event);
     if(blocked||event.button!==0||!event.isPrimary)return;
     const width=measure();if(width<=0)return;
     event.preventDefault();cancel();event.currentTarget.focus({preventScroll:true});
     const node=event.currentTarget,view=node.ownerDocument.defaultView;if(!view)return;
     const pointerId=event.pointerId;
     operation.current={kind:'pointer',start:display,accepted:display,width,pointerId,startX:event.clientX};
     try{node.setPointerCapture(pointerId);}catch{cancel();return;}
     const move=(native:PointerEvent)=>{
      const active=operation.current;
      if(native.pointerId!==pointerId||active?.kind!=='pointer')return;
      native.preventDefault();request(active.start+(native.clientX-active.startX!)/active.width*100);
     };
     const up=(native:PointerEvent)=>{if(native.pointerId===pointerId)finish();};
     const abort=(native:PointerEvent)=>{if(native.pointerId===pointerId)cancel();};
     view.addEventListener('pointermove',move);view.addEventListener('pointerup',up);view.addEventListener('pointercancel',abort);
     pointerCleanup.current=()=>{
      view.removeEventListener('pointermove',move);view.removeEventListener('pointerup',up);view.removeEventListener('pointercancel',abort);
      if(node.hasPointerCapture(pointerId))node.releasePointerCapture(pointerId);
     };
     setDragging(true);
    }}
    onLostPointerCapture={event=>{if(operation.current?.kind==='pointer'&&operation.current.pointerId===event.pointerId)cancel();}}
    onKeyDown={event=>{
     pointer.onKeyDown(event);
     if(event.key==='Escape'&&cancelEscape()){event.preventDefault();event.stopPropagation();return;}
     if(!adjustmentKeys.has(event.key)||event.altKey||event.ctrlKey||event.metaKey||event.nativeEvent.isComposing||event.nativeEvent.keyCode===229||blocked)return;
     event.preventDefault();if(operation.current?.kind==='pointer')return;
     if(!operation.current){const width=measure();if(width<=0)return;operation.current={kind:'keyboard',start:display,accepted:display,width,key:event.key};}
     request(event.key==='Home'?minimum:event.key==='End'?maximum:latest.current.display+(event.key==='ArrowRight'?1:-1));
    }}
    onKeyUp={event=>{if(operation.current?.kind==='keyboard'&&operation.current.key===event.key)finish();}}
    onBlur={event=>{pointer.onBlur(event);if(operation.current?.kind==='pointer')cancel();else finish();}}/>
   <div ref={secondaryScroll} id={secondaryId} className="ui-resizable-panel" data-panel="secondary" role="region" aria-label={secondaryLabel}>{secondary}</div>
  </div>
  {error&&<Text tone="secondary">ResizablePanels 配置错误：{error}</Text>}
 </div>;
}
