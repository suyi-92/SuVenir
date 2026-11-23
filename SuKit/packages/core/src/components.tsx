import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import * as SelectPrimitive from '@radix-ui/react-select';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { Icon, type IconName } from './icons.js';
import {Spinner} from './extensions/Spinner.js';
import {Field,type FieldProps} from './field.js';
import {cancelPendingEscape} from './escape-cancellation.js';
import {ModalScopeContext,modalSelector} from './modal-scope.js';
import {retainScrollAreas,useScrollArea} from './scroll-area.js';
import {useExitPresentation} from './exit-presentation.js';
import {PresentationScopeContext,useOwnedOpen,useOwnedPortal,usePresentationScope,ownsPresentationFocus} from './presentation-scope.js';
import {enterDialogTabOrder,useModalFocus} from './modal-focus.js';
import {useDialogDrag} from './dialog-drag.js';
import {useDialogActivation,type DialogHandle} from './dialog-activation.js';
export type {DialogHandle,DialogActivationOptions} from './dialog-activation.js';
import {isPointerInteraction,retainInputModality,shouldClearPointerFocus,usePointerFocus} from './input-modality.js';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonProps = Omit<React.ComponentPropsWithRef<'button'>, 'className' | 'style'> & {
  variant?: ButtonVariant; size?: 'sm' | 'md'; icon?: IconName; loading?: boolean; fullWidth?: boolean;
  treatment?: 'control' | 'text';
};
/** Shared authored button primitive; semantic controls compose this implementation. */
export function Button({variant='secondary', size='md', icon, loading=false, fullWidth=false, treatment='control', children, disabled, type='button', onPointerDown, onFocus, onKeyDown, onBlur, ...props}: ButtonProps) {
  const unavailable=Boolean(disabled||loading);
  const pointer=usePointerFocus(unavailable);
  const externalPointerFocus=(props as Record<string,unknown>)['data-pointer-focus'];
  const hasPointerFocus=pointer.pointerFocus||(externalPointerFocus!==undefined&&externalPointerFocus!==false);
  return <button {...props} type={type} className="ui-button" data-variant={variant} data-treatment={treatment} data-size={size} data-full={fullWidth || undefined}
    data-pointer-focus={hasPointerFocus||undefined}
    disabled={unavailable} data-loading={loading || undefined} aria-busy={loading || undefined}
    onPointerDown={event=>{pointer.onPointerDown(event);onPointerDown?.(event);}}
    onFocus={event=>{pointer.onFocus(event);onFocus?.(event);}}
    onKeyDown={event=>{pointer.onKeyDown(event);onKeyDown?.(event);}}
    onBlur={event=>{pointer.onBlur(event);onBlur?.(event);}}>
    <span className="ui-button-content">{icon && <Icon name={icon} size={16}/>}{children!=null&&<span className="ui-button-label">{children}</span>}</span>
    {loading && <span className="ui-button-spinner"><Spinner decorative/></span>}
  </button>;
}
export type ActionKind = 'create' | 'save' | 'delete' | 'cancel' | 'confirm' | 'refresh' | 'copy';
export const actionRegistry: Record<ActionKind, {label: string; icon?: IconName; variant: ButtonVariant}> = {
  create:{label:'新建项目',icon:'plus',variant:'primary'}, save:{label:'保存更改',icon:'check',variant:'primary'},
  delete:{label:'删除',icon:'trash',variant:'danger'}, cancel:{label:'取消',variant:'secondary'},
  confirm:{label:'确认',variant:'primary'}, refresh:{label:'刷新',icon:'refresh',variant:'secondary'},
  copy:{label:'复制',icon:'copy',variant:'secondary'},
};
export function ActionButton({action, label, emphasis='default', ...props}: Omit<ButtonProps,'variant'|'icon'|'children'> & {action: ActionKind; label?: string; emphasis?: 'default' | 'subtle'}) {
  const spec=actionRegistry[action];
  return <Button {...props} variant={emphasis==='subtle'&&action!=='delete'?'ghost':spec.variant} data-emphasis={emphasis} icon={spec.icon} data-ui-action={action}>{label ?? spec.label}</Button>;
}
export function IconButton({label, icon, ...props}: Omit<ButtonProps,'icon'|'children'> & {label: string; icon: IconName}) {
  return <Button {...props} variant={props.variant ?? 'ghost'} icon={icon} data-icon-only aria-label={label}/>;
}
export function Badge({children,tone='neutral'}: {children:React.ReactNode;tone?:'neutral'|'positive'|'accent'|'danger'}) {
 return <span className="ui-badge" data-tone={tone}>{tone==='positive'&&<span className="ui-status-dot"/>}{children}</span>;
}
export function Text({children,tone='default',size='body',as:Tag='span'}:{children:React.ReactNode;tone?:'default'|'secondary'|'muted';size?:'body'|'small'|'label'|'mono';as?:'span'|'p'|'div'}) {
 return <Tag className="ui-text" data-tone={tone} data-size={size}>{children}</Tag>;
}
export function Stack({children,gap=4,align='stretch'}:{children:React.ReactNode;gap?:2|3|4|5|6|8|10;align?:'stretch'|'start'|'center'|'end'}) { return <div className="ui-stack" data-gap={gap} data-align={align}>{children}</div>; }
export function Inline({children,gap=2,justify='start',wrap=false}:{children:React.ReactNode;gap?:1|2|3|4|6;justify?:'start'|'between'|'end';wrap?:boolean}) {
 return <div className="ui-inline" data-gap={gap} data-justify={justify} data-wrap={wrap || undefined}>{children}</div>;
}
export function Divider(){return <hr className="ui-divider"/>;}
export function Panel({title,description,children,footer,surface='card',fill=false}:{title?:string;description?:string;children:React.ReactNode;footer?:React.ReactNode;surface?:'card'|'plain';fill?:boolean}) {
 return <section className="ui-panel" data-surface={surface} data-fill={fill||undefined}>{title&&<header className="ui-panel-heading"><h2>{title}</h2>{description&&<p>{description}</p>}</header>}<div className="ui-panel-body">{children}</div>{footer&&<footer className="ui-panel-footer">{footer}</footer>}</section>;
}

type InputProps=Omit<React.InputHTMLAttributes<HTMLInputElement>,'className'|'style'|'size'>;
// Keep the DOM attribute available to field consumers and Popover.
function syncAutofocus(node:HTMLInputElement|HTMLTextAreaElement|null,autoFocus?:boolean){if(node)node.autofocus=!!autoFocus;}
export function TextField({label,description,error,hideLabel,icon,trailing,id,required,'aria-describedby':describedBy,...props}:InputProps&FieldProps&{icon?:IconName;trailing?:React.ReactNode}) {
 return <Field {...{label,description,error,hideLabel,id,required}} aria-describedby={describedBy}>{attributes=><div className="ui-input-wrap">
  {icon&&<span className="ui-input-icon"><Icon name={icon} size={16}/></span>}
  <input {...props} {...attributes} aria-invalid={attributes['aria-invalid']??props['aria-invalid']} required={required} ref={node=>syncAutofocus(node,props.autoFocus)} className="ui-input" data-has-icon={!!icon||undefined} data-has-trailing={!!trailing||undefined}/>
  {trailing&&<span className="ui-input-trailing">{trailing}</span>}
 </div>}</Field>;
}
export function SearchField({value,onValueChange,placeholder='搜索项目…',shortcut,label='搜索项目'}:{value:string;onValueChange:(value:string)=>void;placeholder?:string;shortcut?:string;label?:string}) {
 return <TextField label={label} hideLabel icon="search" type="search" value={value} placeholder={placeholder} onChange={e=>onValueChange(e.target.value)} trailing={value?<IconButton label="清除搜索" icon="close" size="sm" onClick={event=>{onValueChange('');event.currentTarget.closest('.ui-input-wrap')?.querySelector('input')?.focus();}}/>:shortcut?<kbd className="ui-keycap">{shortcut}</kbd>:undefined}/>;
}
export function TextArea({label,description,error,hideLabel,id,required,'aria-describedby':describedBy,...props}:Omit<React.TextareaHTMLAttributes<HTMLTextAreaElement>,'className'|'style'>&FieldProps) {
 const scrollRef=useScrollArea<HTMLTextAreaElement>();
 const bind=useCallback((node:HTMLTextAreaElement|null)=>{scrollRef(node);syncAutofocus(node,props.autoFocus);},[scrollRef,props.autoFocus]);
 return <Field {...{label,description,error,hideLabel,id,required}} aria-describedby={describedBy}>{attributes=><textarea {...props} {...attributes} aria-invalid={attributes['aria-invalid']??props['aria-invalid']} required={required} ref={bind} className="ui-input ui-textarea"/>}</Field>;
}
export type SelectFieldProps=FieldProps&{value:string;onValueChange:(value:string)=>void;options:ReadonlyArray<{value:string;label:string;disabled?:boolean}>;disabled?:boolean;placeholder?:string;name?:string;autoFocus?:boolean;form?:string;scrollButtons?:boolean};
// React scope survives Popover portals; a non-modal panel is not a boundary for
// the Select's existing outside-click behavior. Only the enclosing modal is.
const selectPointerScopes=new WeakMap<HTMLElement,number>();
function retainSelectPointerScope(scope:HTMLElement){
 selectPointerScopes.set(scope,(selectPointerScopes.get(scope)??0)+1);
 scope.setAttribute('data-ui-select-pointer-scope','');
 return()=>{
  const remaining=(selectPointerScopes.get(scope)??1)-1;
  if(remaining)selectPointerScopes.set(scope,remaining);
  else{selectPointerScopes.delete(scope);scope.removeAttribute('data-ui-select-pointer-scope');}
 };
}
function getSelectPointerScopes(trigger:HTMLButtonElement|null,dialog:HTMLDivElement|null,doc:Document){
 const boundary=dialog??trigger?.closest<HTMLElement>(modalSelector)??doc.body;
 const scopes=new Set<HTMLElement>([boundary]);
 // A portalled Popover is outside the modal's DOM subtree and Radix gives the
 // lower layer its own inline pointer lock. Retain that real surface as well.
 for(let panel=trigger?.closest<HTMLElement>('[data-ui-popover-content]');panel;panel=panel.parentElement?.closest<HTMLElement>('[data-ui-popover-content]'))scopes.add(panel);
 return scopes;
}
export function SelectField({label,description,error,hideLabel,id,required,value,onValueChange,options,placeholder='请选择…',disabled,name,form,autoFocus,scrollButtons=true,'aria-describedby':describedBy}:SelectFieldProps) {
 useLayoutEffect(()=>retainInputModality(document),[]);
 const viewportScroll=useScrollArea<HTMLDivElement>();
 const dialogScope=useContext(ModalScopeContext);
 // Radix restores focus after selection; browsers can carry :focus-visible from
 // the focused option even for a pointer choice. Keep focus, but track its origin.
 const [pointerFocus,setPointerFocus]=useState(false);
 const [requestedOpen,setOpen]=useState(false);
 useLayoutEffect(()=>(typeof document!=='undefined'?retainInputModality(document):undefined),[]);
 const {open,active,isActive,changeOpen}=useOwnedOpen(requestedOpen,setOpen,true),ownedPortal=useOwnedPortal();
 const trigger=useRef<HTMLButtonElement>(null),dismissedByPointer=useRef(false),invalidatingRef=useRef(false);
 const initialValue=useRef(value),resetEvents=useRef(new Set<Event>()),resetVersion=useRef(0);
 const resetTimers=useRef(new Set<ReturnType<typeof setTimeout>>());
 const latest=useRef({value,onValueChange,disabled});latest.current={value,onValueChange,disabled};
 // Radix reserves the empty string for a placeholder. Encoding options preserves existing
 // callers with a real empty-valued option, without reserving any user-provided string.
 const encodedValue=value!==''||options.some(option=>option.value==='')?JSON.stringify(value):'';
 useLayoutEffect(()=>{resetVersion.current++;},[value,disabled,form]);
 // A synchronous controlled update can rebind listeners in the middle of one
 // reset dispatch. Keep its identity/version until completion so the new target
 // listener cannot revive that stale request after React's capture handler.
 useEffect(()=>()=>{for(const timer of resetTimers.current)clearTimeout(timer);resetTimers.current.clear();resetEvents.current.clear();},[]);
 useEffect(()=>{
  const current=trigger.current,field=current?.closest('.ui-field');if(!current||!field)return;
  // Let native validation choose the first invalid control. checkValidity() only
  // reports validity; redirect focus only when the hidden select actually gets it.
  const focus=(event:Event)=>{
   if(event.target instanceof HTMLSelectElement&&event.target.getAttribute('aria-hidden')==='true'){
    invalidatingRef.current=true;setPointerFocus(false);current.focus();invalidatingRef.current=false;
   }
  };
  field.addEventListener('focus',focus,true);
  return()=>field.removeEventListener('focus',focus,true);
 },[]);
 useEffect(()=>{
  const current=trigger.current;if(!current)return;
  const doc=current.ownerDocument;
  const getOwner=()=>{
   if(!current.isConnected)return null;
   const owner=form?doc.getElementById(form):current.form;
   return owner instanceof HTMLFormElement?owner:null;
  };
  const boundOwner=getOwner();
  const timers=resetTimers.current;
  const reset=(event:Event)=>{
   const owner=getOwner(),belongs=event.target===owner;
   if(event.currentTarget===doc&&!belongs||resetEvents.current.has(event))return;
   resetEvents.current.add(event);const version=belongs?++resetVersion.current:resetVersion.current;
   // Radix requests its initial value synchronously during reset. Wait until
   // every listener (including React and later native listeners) may cancel it.
   const timer=setTimeout(()=>{
    timers.delete(timer);
    resetEvents.current.delete(event);
    if(!belongs||owner!==getOwner()||event.defaultPrevented||version!==resetVersion.current)return;
    const state=latest.current;
    if(!state.disabled&&state.value!==initialValue.current)state.onValueChange(initialValue.current);
   },0);timers.add(timer);
  };
  // Resolve the live form for every reset, including a replacement with the same
  // ID or a form mounted after this field. Radix's listener follows encodedValue/form;
  // keep a capture guard on that bound node to suppress its stale detached resets.
  doc.addEventListener('reset',reset,true);boundOwner?.addEventListener('reset',reset,true);
  return()=>{doc.removeEventListener('reset',reset,true);boundOwner?.removeEventListener('reset',reset,true);};
 },[form,encodedValue]);
 const menuRef=useCallback((menu:HTMLDivElement|null)=>{
  ownedPortal(menu);
  if(!menu)return;
  // Keep the real pointer target available through the exit animation. Radix still
  // dismisses the menu and manages keyboard focus; no click is replayed or synthesized.
  // A dialog is the boundary, so its backdrop continues to protect the page behind it.
  const releases=Array.from(getSelectPointerScopes(trigger.current,dialogScope?.current??null,menu.ownerDocument),retainSelectPointerScope);
  return()=>{releases.forEach(release=>release());ownedPortal(null);};
 },[dialogScope,ownedPortal]);
 useEffect(()=>{
  if(!open||!trigger.current)return;
  const current=trigger.current,scopes=getSelectPointerScopes(current,dialogScope?.current??null,current.ownerDocument);
  const dismissForAnotherSelect=(event:PointerEvent)=>{
   const next=event.target instanceof Element?event.target.closest('[data-ui-primitive="select-trigger"]'):null;
   // Close before another Select registers its layer; otherwise Radix can consider
   // this menu a lower layer and skip its document-level outside dismissal.
   if(next&&next!==current&&Array.from(scopes).some(scope=>scope.contains(next))){dismissedByPointer.current=true;setOpen(false);}
  };
  current.ownerDocument.addEventListener('pointerdown',dismissForAnotherSelect,true);
  return()=>current.ownerDocument.removeEventListener('pointerdown',dismissForAnotherSelect,true);
 },[open,dialogScope]);
 return <Field {...{label,description,error,hideLabel,id,required}} aria-describedby={describedBy}>{attributes=><>
  {name&&<input type="hidden" name={name} form={form} disabled={disabled} value={value}/>}
  <SelectPrimitive.Root open={open} value={encodedValue} onValueChange={next=>{
   // A reset listener may synchronously reset another form. Protect the outer
   // dispatch too after the nested event has returned to Event.NONE.
   if(Array.from(resetEvents.current).some(event=>event.eventPhase!==Event.NONE))return;
   onValueChange(next===''?'':JSON.parse(next) as string);
  }} onOpenChange={next=>{if(next)dismissedByPointer.current=false;changeOpen(next);}} disabled={disabled} required={required} form={form}>
   <SelectPrimitive.Trigger {...attributes} ref={trigger} autoFocus={autoFocus} className="ui-input ui-select" data-ui-primitive="select-trigger" data-pointer-focus={pointerFocus||undefined}
    onPointerDown={()=>{if(!disabled)setPointerFocus(true);}}
    onFocus={event=>{if(!disabled&&!invalidatingRef.current&&isPointerInteraction(event.currentTarget.ownerDocument))setPointerFocus(true);}}
    onKeyDown={event=>{if(shouldClearPointerFocus(event.nativeEvent))setPointerFocus(false);}}
    onBlur={event=>{if(event.currentTarget.ownerDocument.activeElement!==event.currentTarget)setPointerFocus(false);}}>
    <span className="ui-select-value"><SelectPrimitive.Value placeholder={placeholder}/></span>
    <SelectPrimitive.Icon className="ui-select-chevron"><Icon name="chevron" size={14}/></SelectPrimitive.Icon>
   </SelectPrimitive.Trigger>
   <SelectPrimitive.Portal><SelectPrimitive.Content key={active?'available':'hidden'} ref={menuRef} className="ui-select-menu" position="popper" side="bottom" align="start" sideOffset={6} collisionPadding={12}
    onPointerDownCapture={()=>setPointerFocus(true)} onPointerUpCapture={()=>setPointerFocus(true)} onKeyDownCapture={event=>{if(shouldClearPointerFocus(event.nativeEvent))setPointerFocus(false);}}
    onPointerDownOutside={()=>{dismissedByPointer.current=true;}}
    onCloseAutoFocus={event=>{if(!isActive())event.preventDefault();else if(dismissedByPointer.current){event.preventDefault();trigger.current?.blur();}}}>
    {scrollButtons&&<SelectPrimitive.ScrollUpButton className="ui-select-scroll" aria-label="向上滚动"><Icon name="chevron" size={14}/></SelectPrimitive.ScrollUpButton>}
    <SelectPrimitive.Viewport ref={viewportScroll} className="ui-select-viewport">
     {options.map(option=><SelectPrimitive.Item key={option.value} value={JSON.stringify(option.value)} disabled={option.disabled} className="ui-select-item">
      <SelectPrimitive.ItemIndicator className="ui-select-indicator"><Icon name="check" size={16}/></SelectPrimitive.ItemIndicator>
      <SelectPrimitive.ItemText><span className="ui-select-item-text">{option.label}</span></SelectPrimitive.ItemText>
     </SelectPrimitive.Item>)}
    </SelectPrimitive.Viewport>
    {scrollButtons&&<SelectPrimitive.ScrollDownButton className="ui-select-scroll" aria-label="向下滚动"><Icon name="chevron" size={14}/></SelectPrimitive.ScrollDownButton>}
   </SelectPrimitive.Content></SelectPrimitive.Portal>
  </SelectPrimitive.Root>
 </>}</Field>;
}
export function Toggle({label,checked,onCheckedChange,disabled=false}:{label:string;checked:boolean;onCheckedChange:(value:boolean)=>void;disabled?:boolean}) {
 const pointer=usePointerFocus(disabled);
 return <label className="ui-toggle" onPointerDown={pointer.onPointerDown}><input type="checkbox" role="switch" aria-label={label} checked={checked} disabled={disabled} data-pointer-focus={pointer.pointerFocus||undefined} onFocus={pointer.onFocus} onKeyDown={pointer.onKeyDown} onBlur={pointer.onBlur} onChange={e=>onCheckedChange(e.target.checked)}/><span className="ui-toggle-track" aria-hidden="true"/></label>;
}
export function SegmentedControl<T extends string>({label,options,value,onValueChange}:{label:string;options:ReadonlyArray<{value:T;label:string;icon?:IconName}>;value:T;onValueChange:(v:T)=>void}) {
 return <div className="ui-segmented" role="group" aria-label={label}>{options.map(o=><Button key={o.value} size="sm" variant="ghost" icon={o.icon} aria-pressed={value===o.value} onClick={()=>onValueChange(o.value)}>{o.label}</Button>)}</div>;
}
export function TabBar<T extends string>({label,items,value,onValueChange}:{label:string;items:ReadonlyArray<{value:T;label:string;count?:number}>;value:T;onValueChange:(v:T)=>void}) {
 return <nav className="ui-tabs" aria-label={label}>{items.map(item=><Button key={item.value} variant="ghost" aria-pressed={value===item.value} onClick={()=>onValueChange(item.value)}><span>{item.label}</span>{item.count!==undefined&&<span className="ui-tab-count">{item.count}</span>}</Button>)}</nav>;
}

export interface DialogProps {open:boolean;onOpenChange:(v:boolean)=>void;title:string;description?:string;children:React.ReactNode;footer?:React.ReactNode;placement?:'center'|'side';draggable?:boolean;size?:'default'|'wide';modal?:boolean;dismissOnOutsidePointer?:boolean;ref?:React.Ref<DialogHandle>;}
export function Dialog({open:requestedOpen,onOpenChange,title,description,children,footer,placement='center',draggable=true,size='default',modal:requestedModal=true,dismissOnOutsidePointer=true,ref:handle}:DialogProps) {
 const parentModal=useContext(ModalScopeContext);
 // A non-modal tool must not release an enclosing real modal's interaction boundary.
 const modal=requestedModal||parentModal!==null;
 const {open,active,changeOpen}=useOwnedOpen(requestedOpen,onOpenChange),{scope,bindOwner}=usePresentationScope(open),ownedPortal=useOwnedPortal();
 const {shown,release,blockClosed}=useExitPresentation(open,{title,description,children,footer,placement,draggable,size,modal});
 const drag=useDialogDrag(open,shown.draggable&&shown.placement==='center'),bindDrag=drag.bind;
 const bodyScroll=useScrollArea<HTMLDivElement>();
 const ref=useRef<HTMLDivElement>(null),focus=useModalFocus(open,ref,active);
 // Some IMEs omit the key's composing flag. Keep its real editor identity so
 // an ended/removed child composition cannot suppress another field's Escape.
 const composing=useRef<EventTarget|null>(null);
 const isComposing=useCallback((event:KeyboardEvent)=>event.isComposing||event.keyCode===229||composing.current===event.target,[]);
 useLayoutEffect(()=>{composing.current=null;},[open]);
 const activation=useDialogActivation(open,modal,ref,handle,()=>changeOpen(false),focus.activate,isComposing),bindActivation=activation.bind;
 const bindContent=useCallback((node:HTMLDivElement|null)=>{ref.current=node;bindDrag(node);bindOwner(node);ownedPortal(node);bindActivation();if(!node)release();},[release,bindOwner,ownedPortal,bindDrag,bindActivation]);
 const popoverBackdrop=useRef<Event|null>(null);
 return <DialogPrimitive.Root open={open} modal={shown.modal} onOpenChange={changeOpen}><ModalScopeContext.Provider value={shown.modal?ref:parentModal}><PresentationScopeContext.Provider value={scope}>{active&&<DialogPrimitive.Portal>
  {shown.modal&&<DialogPrimitive.Overlay className="ui-dialog-overlay" data-placement={shown.placement} onPointerDown={event=>{
   if(!open)return;
   // Remember the physical press through Radix's deferred outside callback. It
   // belongs to the child Popover even if that child has begun exiting by then.
   const doc=event.currentTarget.ownerDocument;
   if(doc.querySelector('[data-ui-popover-content][data-state="open"],.ui-combobox-list[data-state="open"]'))popoverBackdrop.current=event.nativeEvent;
   // Preserve the editor's focus as well as the open state; Field also observes
   // the original pointer default when deciding whether blank space should blur.
   if(!dismissOnOutsidePointer)event.preventDefault();
   if(dismissOnOutsidePointer&&event.target===event.currentTarget&&event.button===0&&!event.ctrlKey&&!doc.querySelector('.ui-select-menu[data-state="open"],[data-ui-menu-content][data-state="open"],[data-ui-popover-content][data-state="open"],.ui-combobox-list[data-state="open"]'))changeOpen(false);
  }}/>}
  <DialogPrimitive.Content ref={bindContent} className="ui-dialog" data-placement={shown.placement} data-size={shown.size} data-draggable={shown.draggable&&shown.placement==='center'||undefined} aria-modal={shown.modal} tabIndex={-1} inert={focus.inert} onKeyDown={event=>enterDialogTabOrder(event,shown.modal)} onClickCapture={blockClosed} onSubmitCapture={blockClosed} onPointerDownCapture={activation.onPointerDownCapture} onFocusCapture={activation.onFocusCapture}
   onCompositionStartCapture={event=>{composing.current=event.target;}} onCompositionEndCapture={event=>{if(composing.current===event.target)composing.current=null;}}
   onBlurCapture={event=>{if(composing.current===event.target)composing.current=null;}}
   onEscapeKeyDown={event=>{
    if(!open||isComposing(event)){event.preventDefault();return;}
    cancelPendingEscape(event);
    if(event.defaultPrevented)return;
    if(!shown.modal){activation.onEscapeKeyDown(event);return;}
    const panel=ref.current;
    if(!shown.modal&&panel&&!ownsPresentationFocus(panel,panel.ownerDocument.activeElement??panel.ownerDocument.body))event.preventDefault();
   }}
   onInteractOutside={event=>{if(!shown.modal)event.preventDefault();}}
   onPointerDownOutside={event=>{
    if(!open){event.preventDefault();return;}
    if(shown.modal&&!dismissOnOutsidePointer){event.detail.originalEvent.preventDefault();event.preventDefault();}
    if(event.detail.originalEvent===popoverBackdrop.current||ref.current?.ownerDocument.querySelector('[data-ui-popover-content][data-state="open"],.ui-combobox-list[data-state="open"]'))event.preventDefault();
   }}
   onOpenAutoFocus={focus.onOpenAutoFocus} onCloseAutoFocus={focus.onCloseAutoFocus}>
   <header className="ui-dialog-header" onPointerDown={drag.onPointerDown} onDoubleClick={drag.onDoubleClick}><div title={shown.draggable&&shown.placement==='center'?'拖动标题移动弹窗，双击标题居中':undefined}><DialogPrimitive.Title>{shown.title}</DialogPrimitive.Title>{shown.description&&<DialogPrimitive.Description>{shown.description}</DialogPrimitive.Description>}</div><IconButton icon="close" label="关闭弹窗" onClick={()=>{if(open)changeOpen(false);}}/></header>
   <div ref={bodyScroll} className="ui-dialog-body">{shown.children}</div>{shown.footer&&<footer className="ui-dialog-footer">{shown.footer}</footer>}
  </DialogPrimitive.Content>
 </DialogPrimitive.Portal>}</PresentationScopeContext.Provider></ModalScopeContext.Provider></DialogPrimitive.Root>;
}
export type NoticeTone='neutral'|'info'|'positive'|'warning'|'danger';
export type NoticeProps={
 children:React.ReactNode;
 tone?:NoticeTone;
 title?:React.ReactNode;
 announce?:boolean;
 onDismiss?:()=>void;
 dismissLabel?:string;
};
export function Notice({children,tone='neutral',title,announce=true,onDismiss,dismissLabel='关闭提示'}:NoticeProps) {
 return <div className="ui-notice" data-tone={tone} role={announce?(tone==='danger'?'alert':'status'):undefined}><Icon name={tone==='positive'?'check':tone==='danger'?'close':'info'} size={18}/><div className="ui-notice-content">{title&&<strong className="ui-notice-title">{title}</strong>}<div>{children}</div></div>{onDismiss&&<IconButton icon="close" label={dismissLabel} size="sm" onClick={onDismiss}/>}</div>;
}
export function EmptyState({title,description,action,icon='folder'}:{title:string;description:string;action?:React.ReactNode;icon?:IconName}) {
 return <div className="ui-empty"><span className="ui-empty-icon"><Icon name={icon} size={24}/></span><h3>{title}</h3><p>{description}</p>{action}</div>;
}

export type ThemeMode='light'|'dark'|'system';
type ThemeState={mode:ThemeMode;resolved:'light'|'dark';setMode:(value:ThemeMode)=>void};
const ThemeContext=createContext<ThemeState|null>(null);
export function ThemeProvider({children}:{children:React.ReactNode}) {
 useLayoutEffect(()=>retainInputModality(document),[]);
 useLayoutEffect(()=>retainScrollAreas(document),[]);
 const [mode,setMode]=useState<ThemeMode>(()=>{try{const v=localStorage.getItem('mono-theme');return v==='dark'||v==='light'||v==='system'?v:'light';}catch{return 'light';}});
 const [systemDark,setSystemDark]=useState(()=>window.matchMedia('(prefers-color-scheme: dark)').matches);
 const resolved=mode==='system'?(systemDark?'dark':'light'):mode;
 const previous=useRef(resolved),transitionTimer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
 useEffect(()=>{const media=window.matchMedia('(prefers-color-scheme: dark)');const listener=(e:MediaQueryListEvent)=>setSystemDark(e.matches);media.addEventListener('change',listener);return()=>media.removeEventListener('change',listener);},[]);
 useLayoutEffect(()=>{
  const root=document.documentElement;
  if(previous.current!==resolved&&!window.matchMedia('(prefers-reduced-motion: reduce)').matches){
   clearTimeout(transitionTimer.current);root.dataset.themeChanging='true';
   transitionTimer.current=setTimeout(()=>{delete root.dataset.themeChanging;},220);
  }
  root.dataset.theme=resolved;previous.current=resolved;
 },[resolved]);
 useEffect(()=>()=>{clearTimeout(transitionTimer.current);delete document.documentElement.dataset.themeChanging;},[]);
 useEffect(()=>{try{localStorage.setItem('mono-theme',mode);}catch{/* Theme remains usable without persistence. */}},[mode]);
 return <ThemeContext.Provider value={{mode,resolved,setMode}}>{children}</ThemeContext.Provider>;
}
export function useTheme(){const context=useContext(ThemeContext);if(!context)throw new Error('Wrap the app in ThemeProvider');return context;}
export function ThemeToggle(){const {resolved,setMode}=useTheme();return <IconButton icon={resolved==='light'?'moon':'sun'} label={resolved==='light'?'切换深色模式':'切换浅色模式'} onClick={()=>setMode(resolved==='light'?'dark':'light')}/>;}
