import React,{useCallback,useEffect,useId,useLayoutEffect,useRef,useState} from 'react';
import {useScrollArea} from '../scroll-area.js';
import * as PopoverPrimitive from '@radix-ui/react-popover';
import {IconButton} from '../components.js';
import {Field,type FieldProps} from '../field.js';
import {cancelPendingEscape,useEscapeCancellation} from '../escape-cancellation.js';
import {useOwnedOpen,useOwnedPortal} from '../presentation-scope.js';

export interface ComboboxOption {value:string;label:string;disabled?:boolean}
export interface ComboboxProps extends FieldProps {
 value:string|null;
 onValueChange:(value:string|null)=>void;
 options:readonly ComboboxOption[];
 size?:'sm'|'md';
 disabled?:boolean;
 name?:string;
 form?:string;
 placeholder?:string;
 autoFocus?:boolean;
 clearable?:boolean;
 allowCustomValue?:boolean;
 maxLength?:number;
}

// Exclude every occurrence of an ambiguous identity, rather than choosing one.
function inspectOptions(options:readonly ComboboxOption[]){
 const counts=new Map<string,number>();
 for(const option of options)if(typeof option?.value==='string'&&option.value!=='')counts.set(option.value,(counts.get(option.value)??0)+1);
 const valid=options.filter(option=>typeof option?.value==='string'&&option.value!==''&&counts.get(option.value)===1&&typeof option.label==='string');
 return {valid,invalid:valid.length!==options.length};
}
const identity=(value:string)=>value.split('').map(character=>character.charCodeAt(0).toString(16)).join('-');

export function Combobox({value,onValueChange,options,size='md',disabled=false,name,form,
 placeholder='搜索并选择…',autoFocus,clearable=true,allowCustomValue=false,maxLength,...field}:ComboboxProps){
 const {valid,invalid}=inspectOptions(options);
 const selected=valid.find(option=>option.value===value);
 const signature=JSON.stringify(valid.map(option=>[option.value,option.label,!!option.disabled]));
 const committed=(allowCustomValue?value:selected?.value)??'';
 const display=allowCustomValue?committed:selected?.label??(value===null?'':'当前选项不可用');
 const [requestedOpen,setOpen]=useState(false),[query,setQuery]=useState<string|null>(null),[active,setActive]=useState<string|null>(null);
 const ownedPortal=useOwnedPortal();
 const input=useRef<HTMLInputElement>(null),anchor=useRef<HTMLDivElement>(null),list=useRef<HTMLDivElement>(null);
 const scrollRef=useScrollArea(list);
 const [listNode,setListNode]=useState<HTMLDivElement|null>(null);
 const bindList=useCallback((node:HTMLDivElement|null)=>{scrollRef(node);ownedPortal(node);setListNode(node);},[scrollRef,ownedPortal]);
 const composing=useRef(false),cancelComposition=useRef(false),resetVersion=useRef(0),initial=useRef(value);
 const generated=useId(),listId=`${generated}-list`;
 const {open,active:present}=useOwnedOpen(requestedOpen,next=>{if(!next)close();},true);
 const expanded=open&&!disabled;
 const search=allowCustomValue&&query!==null&&!composing.current?display:query;
 const filtered=valid.filter(option=>search===null||option.label.toLowerCase().includes(search.trim().toLowerCase()));
 const enabled=filtered.filter(option=>!option.disabled);
 const activeOption=expanded?(enabled.find(option=>option.value===active)??(allowCustomValue?undefined:enabled[0])):undefined;
 const activeId=activeOption?`${listId}-${identity(activeOption.value)}`:undefined;
 const latest=useRef({value,onValueChange,disabled});latest.current={value,onValueChange,disabled};
 const close=()=>{
  setOpen(false);setQuery(null);setActive(null);
  if(composing.current){cancelComposition.current=true;composing.current=false;}
 };
 const show=()=>{if(present&&!disabled){setOpen(true);setActive(!allowCustomValue&&selected&&!selected.disabled?selected.value:null);}};
 const edit=(text:string)=>{
  setQuery(text);setActive(null);setOpen(true);
  if(allowCustomValue&&present&&!composing.current){
   const next=text||null;
   if(next!==value)onValueChange(next);
  }
 };
 const cancel=(event:KeyboardEvent)=>{
  // Radix calls during capture, including when a parent Dialog is the top layer.
  if(composing.current||event.isComposing||event.keyCode===229)return true;
  if(!expanded&&query===null)return false;
  close();return true;
 };
 useEscapeCancellation(input,cancel,true);
 useLayoutEffect(()=>{resetVersion.current++;if(!allowCustomValue||composing.current)close();},[value,allowCustomValue]);
 useLayoutEffect(()=>{resetVersion.current++;close();},[disabled,allowCustomValue]);
 useLayoutEffect(()=>{resetVersion.current++;},[signature]);
 useLayoutEffect(()=>{setActive(activeOption?.value??null);},[activeOption?.value]);
 useLayoutEffect(()=>{
  input.current?.setCustomValidity(field.required&&!committed&&!disabled?(allowCustomValue?'请输入或选择一个值。':'请选择有效选项。'):'');
 },[committed,field.required,disabled,allowCustomValue]);
 useLayoutEffect(()=>{
  const panel=listNode;if(!expanded||!panel)return;
  const reveal=()=>{
   const node=activeId?panel.ownerDocument.getElementById(activeId):null;if(!node)return;
   // Portal mount and Popper collision sizing happen after the owning field's
   // first layout. Observe that viewport too, and scroll only this list.
   const bounds=panel.getBoundingClientRect(),row=node.getBoundingClientRect();
   if(row.top<bounds.top)panel.scrollTop+=row.top-bounds.top;
   else if(row.bottom>bounds.bottom)panel.scrollTop+=row.bottom-bounds.bottom;
  };
  reveal();const observer=new ResizeObserver(reveal);observer.observe(panel);
  return()=>observer.disconnect();
 },[expanded,activeId,signature,query,listNode]);
 useEffect(()=>{
  const owner=input.current?.form;if(!owner)return;
  let alive=true;const timers=new Set<ReturnType<typeof setTimeout>>();
  const reset=(event:Event)=>{
   const version=resetVersion.current;
   const timer=setTimeout(()=>{
    timers.delete(timer);
    if(!alive||event.defaultPrevented||version!==resetVersion.current)return;
    close();const state=latest.current;
    if(!state.disabled&&initial.current!==state.value)state.onValueChange(initial.current);
   },0);timers.add(timer);
  };
  owner.addEventListener('reset',reset);
  return()=>{alive=false;for(const timer of timers)clearTimeout(timer);owner.removeEventListener('reset',reset);};
 },[form]);
 const request=(next:string|null)=>{
  close();
  if(present&&!disabled&&next!==value&&(next===null||valid.some(option=>option.value===next&&!option.disabled)))onValueChange(next);
 };
 const move=(direction:1|-1)=>{
  if(!expanded)show();
  if(!expanded&&!allowCustomValue&&selected&&!selected.disabled)return;
  const index=enabled.findIndex(option=>option.value===activeOption?.value);
  const next=index<0?(direction===1?0:enabled.length-1):Math.max(0,Math.min(enabled.length-1,index+direction));
  setActive(enabled[next]?.value??null);
 };
 return <Field {...field} error={field.error??(invalid?'候选值必须是唯一的非空字符串，异常候选已排除。':undefined)}>{attributes=><>
  {name&&<input type="hidden" name={name} form={form} disabled={disabled} value={committed}/>}
  <PopoverPrimitive.Root modal={false} open={expanded} onOpenChange={next=>{if(next)show();else close();}}>
   <PopoverPrimitive.Anchor asChild><div ref={anchor} className="ui-input-wrap ui-combobox" data-size={size}>
    <input {...attributes} ref={node=>{input.current=node;if(node)node.autofocus=!!autoFocus;}}
     className="ui-input ui-combobox-input" type="text" role="combobox" autoComplete="off" spellCheck={false}
     value={allowCustomValue&&!composing.current?display:query??display} disabled={disabled} form={form} autoFocus={autoFocus} placeholder={placeholder} maxLength={maxLength}
     aria-autocomplete="list" aria-haspopup="listbox" aria-expanded={expanded} aria-controls={expanded?listId:undefined}
     aria-activedescendant={activeId} aria-required={field.required||undefined}
     onClick={()=>{if(!composing.current)cancelComposition.current=false;if(!expanded)show();}}
     onChange={event=>{if(!disabled&&!cancelComposition.current&&event.currentTarget.ownerDocument.activeElement===event.currentTarget)edit(event.currentTarget.value);}}
     onCompositionStart={()=>{if(!disabled){composing.current=true;cancelComposition.current=false;}}}
     onPaste={()=>{if(!composing.current)cancelComposition.current=false;}}
     onCut={()=>{if(!composing.current)cancelComposition.current=false;}}
     onCompositionEnd={event=>{
      composing.current=false;
      if(!cancelComposition.current&&!disabled&&event.currentTarget===event.currentTarget.ownerDocument.activeElement)edit(event.currentTarget.value);
      else close();
     }}
     onBlur={event=>{
      if(event.relatedTarget instanceof Node&&(anchor.current?.contains(event.relatedTarget)||list.current?.contains(event.relatedTarget)))return;
      close();
     }}
     onKeyDown={event=>{
      if(composing.current||event.nativeEvent.isComposing||event.keyCode===229){
       if(event.key==='Enter'){event.preventDefault();event.stopPropagation();}
       return;
      }
      if(event.key==='Escape'&&cancel(event.nativeEvent)){event.preventDefault();event.stopPropagation();}
      else if(event.key==='Tab')close();
      else if(event.key==='Enter'&&expanded){
       if(activeOption){event.preventDefault();request(activeOption.value);}
       else if(allowCustomValue)close();
       else event.preventDefault();
      }
      else if((event.key==='ArrowDown'||event.key==='ArrowUp')&&!event.altKey&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey){event.preventDefault();move(event.key==='ArrowDown'?1:-1);}
      else if(!event.ctrlKey&&!event.metaKey&&!event.altKey)cancelComposition.current=false;
     }}/>
    <span className="ui-input-trailing">
     {clearable&&value!==null&&<IconButton size="sm" icon="close" label={`清除${field.label}选择`} disabled={disabled}
      onPointerDown={event=>{if(event.button===0)event.preventDefault();}} onClick={()=>{request(null);input.current?.focus({preventScroll:true});}}/>}
     <IconButton size="sm" icon="chevron" tabIndex={-1} label={`${expanded?'收起':'展开'}${field.label}候选`} disabled={disabled}
      aria-expanded={expanded} aria-controls={expanded?listId:undefined} data-ui-popup-trigger=""
      onPointerDown={event=>{if(event.button===0)event.preventDefault();}}
      onClick={()=>{if(expanded)close();else show();input.current?.focus({preventScroll:true});}}/>
    </span>
   </div></PopoverPrimitive.Anchor>
   {present&&<PopoverPrimitive.Portal><PopoverPrimitive.Content ref={bindList} id={listId} role="listbox" aria-label={`${field.label}候选`}
    className="ui-combobox-list" align="start" sideOffset={6} collisionPadding={12} tabIndex={-1}
    onOpenAutoFocus={event=>event.preventDefault()} onCloseAutoFocus={event=>event.preventDefault()}
    onEscapeKeyDown={cancelPendingEscape}
    onInteractOutside={event=>{if(event.target instanceof Node&&anchor.current?.contains(event.target))event.preventDefault();}}
    onPointerDown={event=>{if(event.button===0)event.preventDefault();}}>
    {filtered.map(option=><div key={option.value} id={`${listId}-${identity(option.value)}`} role="option"
     aria-selected={option.value===value} aria-disabled={option.disabled||undefined} className="ui-combobox-option"
     data-highlighted={option.value===activeOption?.value||undefined}
     onPointerMove={()=>{if(!option.disabled)setActive(option.value);}}
     onClick={()=>{if(!option.disabled){request(option.value);input.current?.focus({preventScroll:true});}}}>
     <span>{option.label}</span>{option.value===value&&<span aria-hidden="true">✓</span>}
    </div>)}
    {filtered.length===0&&<div className="ui-combobox-empty" role="status">没有匹配的选项</div>}
   </PopoverPrimitive.Content></PopoverPrimitive.Portal>}
  </PopoverPrimitive.Root>
 </>}</Field>;
}
