import React, { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import * as SelectPrimitive from '@radix-ui/react-select';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { Icon, type IconName } from './icons.js';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonProps = Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'className' | 'style'> & {
  variant?: ButtonVariant; size?: 'sm' | 'md'; icon?: IconName; loading?: boolean; fullWidth?: boolean;
  treatment?: 'control' | 'text';
};
/** Shared authored button primitive; semantic controls compose this implementation. */
export function Button({variant='secondary', size='md', icon, loading=false, fullWidth=false, treatment='control', children, disabled, type='button', ...props}: ButtonProps) {
  return <button {...props} type={type} className="ui-button" data-variant={variant} data-treatment={treatment} data-size={size} data-full={fullWidth || undefined}
    disabled={disabled || loading} data-loading={loading || undefined} aria-busy={loading || undefined}>
    <span className="ui-button-content">{icon && <Icon name={icon} size={16}/>}{children!=null&&<span className="ui-button-label">{children}</span>}</span>
    {loading && <span className="ui-spinner" aria-hidden="true"/>}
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
export function Panel({title,description,children,footer,surface='card'}:{title?:string;description?:string;children:React.ReactNode;footer?:React.ReactNode;surface?:'card'|'plain'}) {
 return <section className="ui-panel" data-surface={surface}>{title&&<header className="ui-panel-heading"><h2>{title}</h2>{description&&<p>{description}</p>}</header>}<div className="ui-panel-body">{children}</div>{footer&&<footer className="ui-panel-footer">{footer}</footer>}</section>;
}

type InputProps=Omit<React.InputHTMLAttributes<HTMLInputElement>,'className'|'style'|'size'>;
type FieldProps={label:string;description?:string;error?:string;hideLabel?:boolean;id?:string;required?:boolean;'aria-describedby'?:string};
function Field({label,description,error,hideLabel=false,id,required,children,'aria-describedby':describedBy}:FieldProps&{children:(attributes:{id:string;'aria-invalid'?:true;'aria-describedby'?:string})=>React.ReactNode}) {
 const generated=useId(),fieldId=id??generated;
 const helpIds=[describedBy,description?fieldId+'-description':null,error?fieldId+'-error':null].filter(Boolean).join(' ')||undefined;
 return <div className="ui-field">
  <label htmlFor={fieldId} className={hideLabel?'ui-sr-only':'ui-label'}>{label}{required&&<span className="ui-field-required" aria-hidden="true"/>}</label>
  {children({id:fieldId,'aria-invalid':error?true:undefined,'aria-describedby':helpIds})}
  {description&&<p id={fieldId+'-description'} className="ui-field-help">{description}</p>}
  {error&&<p id={fieldId+'-error'} className="ui-field-help" data-error role="alert">{error}</p>}
 </div>;
}
// Keep the autofocus attribute available to the shared Dialog's opening focus policy.
function syncAutofocus(node:HTMLInputElement|HTMLTextAreaElement|null,autoFocus?:boolean){if(node)node.autofocus=!!autoFocus;}
export function TextField({label,description,error,hideLabel,icon,trailing,id,required,'aria-describedby':describedBy,...props}:InputProps&FieldProps&{icon?:IconName;trailing?:React.ReactNode}) {
 return <Field {...{label,description,error,hideLabel,id,required}} aria-describedby={describedBy}>{attributes=><div className="ui-input-wrap">
  {icon&&<span className="ui-input-icon"><Icon name={icon} size={16}/></span>}
  <input {...props} {...attributes} aria-invalid={attributes['aria-invalid']??props['aria-invalid']} required={required} ref={node=>syncAutofocus(node,props.autoFocus)} className="ui-input" data-has-icon={!!icon||undefined} data-has-trailing={!!trailing||undefined}/>
  {trailing&&<span className="ui-input-trailing">{trailing}</span>}
 </div>}</Field>;
}
export function SearchField({value,onValueChange,placeholder='搜索项目…',shortcut}:{value:string;onValueChange:(value:string)=>void;placeholder?:string;shortcut?:string}) {
 return <TextField label="搜索项目" hideLabel icon="search" type="search" value={value} placeholder={placeholder} onChange={e=>onValueChange(e.target.value)} trailing={value?<IconButton label="清除搜索" icon="close" size="sm" onClick={event=>{onValueChange('');event.currentTarget.closest('.ui-input-wrap')?.querySelector('input')?.focus();}}/>:shortcut?<kbd className="ui-keycap">{shortcut}</kbd>:undefined}/>;
}
export function TextArea({label,description,error,hideLabel,id,required,'aria-describedby':describedBy,...props}:Omit<React.TextareaHTMLAttributes<HTMLTextAreaElement>,'className'|'style'>&FieldProps) {
 return <Field {...{label,description,error,hideLabel,id,required}} aria-describedby={describedBy}>{attributes=><textarea {...props} {...attributes} aria-invalid={attributes['aria-invalid']??props['aria-invalid']} required={required} ref={node=>syncAutofocus(node,props.autoFocus)} className="ui-input ui-textarea"/>}</Field>;
}
export type SelectFieldProps=FieldProps&{value:string;onValueChange:(value:string)=>void;options:ReadonlyArray<{value:string;label:string;disabled?:boolean}>;disabled?:boolean;placeholder?:string;name?:string;autoFocus?:boolean;form?:string};
export function SelectField({label,description,error,hideLabel,id,required,value,onValueChange,options,placeholder='请选择…',disabled,name,form,autoFocus,'aria-describedby':describedBy}:SelectFieldProps) {
 // Radix reserves the empty string for a placeholder. Encoding options preserves existing
 // callers with a real empty-valued option, without reserving any user-provided string.
 const encodedValue=value!==''||options.some(option=>option.value==='')?JSON.stringify(value):'';
 return <Field {...{label,description,error,hideLabel,id,required}} aria-describedby={describedBy}>{attributes=><>
  {name&&<input type="hidden" name={name} form={form} disabled={disabled} value={value}/>}
  <SelectPrimitive.Root value={encodedValue} onValueChange={next=>onValueChange(next===''?'':JSON.parse(next) as string)} disabled={disabled} required={required} form={form}>
   <SelectPrimitive.Trigger {...attributes} autoFocus={autoFocus} className="ui-input ui-select" data-ui-primitive="select-trigger">
    <span className="ui-select-value"><SelectPrimitive.Value placeholder={placeholder}/></span>
    <SelectPrimitive.Icon className="ui-select-chevron"><Icon name="chevron" size={14}/></SelectPrimitive.Icon>
   </SelectPrimitive.Trigger>
   <SelectPrimitive.Portal><SelectPrimitive.Content className="ui-select-menu" position="popper" side="bottom" align="start" sideOffset={6} collisionPadding={12}>
    <SelectPrimitive.ScrollUpButton className="ui-select-scroll" aria-label="向上滚动"><Icon name="chevron" size={14}/></SelectPrimitive.ScrollUpButton>
    <SelectPrimitive.Viewport className="ui-select-viewport">
     {options.map(option=><SelectPrimitive.Item key={option.value} value={JSON.stringify(option.value)} disabled={option.disabled} className="ui-select-item">
      <SelectPrimitive.ItemIndicator className="ui-select-indicator"><Icon name="check" size={16}/></SelectPrimitive.ItemIndicator>
      <SelectPrimitive.ItemText><span className="ui-select-item-text">{option.label}</span></SelectPrimitive.ItemText>
     </SelectPrimitive.Item>)}
    </SelectPrimitive.Viewport>
    <SelectPrimitive.ScrollDownButton className="ui-select-scroll" aria-label="向下滚动"><Icon name="chevron" size={14}/></SelectPrimitive.ScrollDownButton>
   </SelectPrimitive.Content></SelectPrimitive.Portal>
  </SelectPrimitive.Root>
 </>}</Field>;
}
export function Toggle({label,checked,onCheckedChange,disabled=false}:{label:string;checked:boolean;onCheckedChange:(value:boolean)=>void;disabled?:boolean}) {
 return <label className="ui-toggle"><input type="checkbox" role="switch" aria-label={label} checked={checked} disabled={disabled} onChange={e=>onCheckedChange(e.target.checked)}/><span className="ui-toggle-track" aria-hidden="true"/></label>;
}
export function SegmentedControl<T extends string>({label,options,value,onValueChange}:{label:string;options:ReadonlyArray<{value:T;label:string;icon?:IconName}>;value:T;onValueChange:(v:T)=>void}) {
 return <div className="ui-segmented" role="group" aria-label={label}>{options.map(o=><Button key={o.value} size="sm" variant="ghost" icon={o.icon} aria-pressed={value===o.value} onClick={()=>onValueChange(o.value)}>{o.label}</Button>)}</div>;
}
export function TabBar<T extends string>({label,items,value,onValueChange}:{label:string;items:ReadonlyArray<{value:T;label:string;count?:number}>;value:T;onValueChange:(v:T)=>void}) {
 return <nav className="ui-tabs" aria-label={label}>{items.map(item=><Button key={item.value} variant="ghost" aria-pressed={value===item.value} onClick={()=>onValueChange(item.value)}><span>{item.label}</span>{item.count!==undefined&&<span className="ui-tab-count">{item.count}</span>}</Button>)}</nav>;
}

export function Dialog({open,onOpenChange,title,description,children,footer,placement='center'}:{open:boolean;onOpenChange:(v:boolean)=>void;title:string;description?:string;children:React.ReactNode;footer?:React.ReactNode;placement?:'center'|'side'}) {
 const ref=useRef<HTMLDivElement>(null), returnFocus=useRef<HTMLElement|null>(null);
 useLayoutEffect(()=>{if(open)returnFocus.current=document.activeElement instanceof HTMLElement?document.activeElement:null;},[open]);
 return <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}><DialogPrimitive.Portal>
  <DialogPrimitive.Overlay className="ui-dialog-overlay" data-placement={placement} onPointerDown={event=>{
   // A backdrop press belongs to the open Select first. Subsequent presses dismiss
   // the Dialog directly, including after a nested layer restores pointer handling.
   if(event.target===event.currentTarget&&event.button===0&&!event.ctrlKey&&!event.currentTarget.ownerDocument.querySelector('.ui-select-menu[data-state="open"]'))onOpenChange(false);
  }}/>
  <DialogPrimitive.Content ref={ref} className="ui-dialog" data-placement={placement} aria-modal="true"
   onOpenAutoFocus={event=>{const target=ref.current?.querySelector<HTMLElement>('[autofocus]:not(:disabled)');if(target){event.preventDefault();target.focus();}}}
   onCloseAutoFocus={event=>{event.preventDefault();if(returnFocus.current?.isConnected)returnFocus.current.focus();else document.querySelector<HTMLElement>('main button:not(:disabled)')?.focus();}}>
   <header className="ui-dialog-header"><div><DialogPrimitive.Title>{title}</DialogPrimitive.Title>{description&&<DialogPrimitive.Description>{description}</DialogPrimitive.Description>}</div><IconButton icon="close" label="关闭弹窗" onClick={()=>onOpenChange(false)}/></header>
   <div className="ui-dialog-body">{children}</div>{footer&&<footer className="ui-dialog-footer">{footer}</footer>}
  </DialogPrimitive.Content>
 </DialogPrimitive.Portal></DialogPrimitive.Root>;
}
export function Notice({children,tone='neutral'}:{children:React.ReactNode;tone?:'neutral'|'positive'|'danger'}) {
 return <div className="ui-notice" data-tone={tone} role={tone==='danger'?'alert':'status'}><Icon name={tone==='positive'?'check':'info'} size={16}/><span>{children}</span></div>;
}
export function EmptyState({title,description,action,icon='folder'}:{title:string;description:string;action?:React.ReactNode;icon?:IconName}) {
 return <div className="ui-empty"><span className="ui-empty-icon"><Icon name={icon} size={24}/></span><h3>{title}</h3><p>{description}</p>{action}</div>;
}

export type ThemeMode='light'|'dark'|'system';
type ThemeState={mode:ThemeMode;resolved:'light'|'dark';setMode:(value:ThemeMode)=>void};
const ThemeContext=createContext<ThemeState|null>(null);
export function ThemeProvider({children}:{children:React.ReactNode}) {
 const [mode,setMode]=useState<ThemeMode>(()=>{try{const v=localStorage.getItem('mono-theme');return v==='dark'||v==='light'||v==='system'?v:'light';}catch{return 'light';}});
 const [systemDark,setSystemDark]=useState(()=>window.matchMedia('(prefers-color-scheme: dark)').matches);
 const resolved=mode==='system'?(systemDark?'dark':'light'):mode;
 useEffect(()=>{const media=window.matchMedia('(prefers-color-scheme: dark)');const listener=(e:MediaQueryListEvent)=>setSystemDark(e.matches);media.addEventListener('change',listener);return()=>media.removeEventListener('change',listener);},[]);
 useEffect(()=>{document.documentElement.dataset.theme=resolved;try{localStorage.setItem('mono-theme',mode);}catch{/* Theme remains usable without persistence. */}},[mode,resolved]);
 return <ThemeContext.Provider value={{mode,resolved,setMode}}>{children}</ThemeContext.Provider>;
}
export function useTheme(){const context=useContext(ThemeContext);if(!context)throw new Error('Wrap the app in ThemeProvider');return context;}
export function ThemeToggle(){const {resolved,setMode}=useTheme();return <IconButton icon={resolved==='light'?'moon':'sun'} label={resolved==='light'?'切换深色模式':'切换浅色模式'} onClick={()=>setMode(resolved==='light'?'dark':'light')}/>;}
