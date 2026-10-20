# 原始源码证据
来源：mono-ui-kit-source-20261020.zip。下列行号保留原样。完整源码尚未在本轮修改。
## packages/core/src/components.tsx

SHA-256: `fdfd03274011ee1a8e6c791eb47aa41957f795455a7975d61c2eafcd822e0852`

```text
   1 | import React, { createContext, useContext, useEffect, useId, useRef, useState } from 'react';
   2 | import { Icon, type IconName } from './icons.js';
   3 | 
   4 | export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
   5 | export type ButtonProps = Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'className' | 'style'> & {
   6 |   variant?: ButtonVariant; size?: 'sm' | 'md'; icon?: IconName; loading?: boolean; fullWidth?: boolean;
   7 | };
   8 | /** The only authored <button> primitive. All product actions and navigation compose this. */
   9 | export function Button({variant='secondary', size='md', icon, loading=false, fullWidth=false, children, disabled, type='button', ...props}: ButtonProps) {
  10 |   return <button {...props} type={type} className="ui-button" data-variant={variant} data-size={size} data-full={fullWidth || undefined}
  11 |     disabled={disabled || loading} aria-busy={loading || undefined}>
  12 |     {loading ? <span className="ui-spinner" aria-hidden="true"/> : icon ? <Icon name={icon} size={16}/> : null}{children}
  13 |   </button>;
  14 | }
  15 | export type ActionKind = 'create' | 'save' | 'delete' | 'cancel' | 'confirm' | 'refresh' | 'copy';
  16 | export const actionRegistry: Record<ActionKind, {label: string; icon?: IconName; variant: ButtonVariant}> = {
  17 |   create:{label:'新建项目',icon:'plus',variant:'primary'}, save:{label:'保存更改',icon:'check',variant:'primary'},
  18 |   delete:{label:'删除',icon:'trash',variant:'danger'}, cancel:{label:'取消',variant:'secondary'},
  19 |   confirm:{label:'确认',variant:'primary'}, refresh:{label:'刷新',icon:'refresh',variant:'secondary'},
  20 |   copy:{label:'复制',icon:'copy',variant:'secondary'},
  21 | };
  22 | export function ActionButton({action, label, ...props}: Omit<ButtonProps,'variant'|'icon'|'children'> & {action: ActionKind; label?: string}) {
  23 |   const spec=actionRegistry[action];
  24 |   return <Button {...props} variant={spec.variant} icon={spec.icon} data-ui-action={action}>{label ?? spec.label}</Button>;
  25 | }
  26 | export function IconButton({label, icon, ...props}: Omit<ButtonProps,'icon'|'children'> & {label: string; icon: IconName}) {
  27 |   return <Button {...props} variant={props.variant ?? 'ghost'} icon={icon} aria-label={label} title={label}/>;
  28 | }
  29 | export function Badge({children,tone='neutral'}: {children:React.ReactNode;tone?:'neutral'|'positive'|'accent'|'danger'}) {
  30 |  return <span className="ui-badge" data-tone={tone}>{tone==='positive'&&<span className="ui-status-dot"/>}{children}</span>;
  31 | }
  32 | export function Text({children,tone='default',size='body',as:Tag='span'}:{children:React.ReactNode;tone?:'default'|'secondary'|'muted';size?:'body'|'small'|'label'|'mono';as?:'span'|'p'|'div'}) {
  33 |  return <Tag className="ui-text" data-tone={tone} data-size={size}>{children}</Tag>;
  34 | }
  35 | export function Stack({children,gap=4}:{children:React.ReactNode;gap?:2|3|4|5|6|8|10}) { return <div className="ui-stack" data-gap={gap}>{children}</div>; }
  36 | export function Inline({children,gap=2,justify='start',wrap=false}:{children:React.ReactNode;gap?:1|2|3|4|6;justify?:'start'|'between'|'end';wrap?:boolean}) {
  37 |  return <div className="ui-inline" data-gap={gap} data-justify={justify} data-wrap={wrap || undefined}>{children}</div>;
  38 | }
  39 | export function Divider(){return <hr className="ui-divider"/>;}
  40 | export function Panel({title,description,children,footer}:{title?:string;description?:string;children:React.ReactNode;footer?:React.ReactNode}) {
  41 |  return <section className="ui-panel">{title&&<header className="ui-panel-heading"><h2>{title}</h2>{description&&<p>{description}</p>}</header>}<div className="ui-panel-body">{children}</div>{footer&&<footer className="ui-panel-footer">{footer}</footer>}</section>;
  42 | }
  43 | 
  44 | type InputProps=Omit<React.InputHTMLAttributes<HTMLInputElement>,'className'|'style'|'size'>;
  45 | // React's mount-time focus runs while dialogs are closed; showModal needs the native attribute.
  46 | function syncAutofocus(node:HTMLInputElement|HTMLTextAreaElement|null,autoFocus?:boolean){if(node)node.autofocus=!!autoFocus;}
  47 | export function TextField({label,description,error,hideLabel=false,icon,id,...props}:InputProps&{label:string;description?:string;error?:string;hideLabel?:boolean;icon?:IconName}) {
  48 |  const generated=useId(), fieldId=id??generated, helpId=fieldId+'-help';
  49 |  return <div className="ui-field"><label htmlFor={fieldId} className={hideLabel?'ui-sr-only':'ui-label'}>{label}</label>
  50 |  <div className="ui-input-wrap">{icon&&<span className="ui-input-icon"><Icon name={icon} size={16}/></span>}
  51 |  <input {...props} ref={node=>syncAutofocus(node,props.autoFocus)} id={fieldId} className="ui-input" data-has-icon={!!icon||undefined} aria-invalid={!!error||undefined} aria-describedby={error||description?helpId:undefined}/></div>
  52 |  {(error||description)&&<p id={helpId} className="ui-field-help" data-error={!!error||undefined}>{error||description}</p>}</div>;
  53 | }
  54 | export function SearchField({value,onValueChange,placeholder='搜索名称或标签…'}:{value:string;onValueChange:(value:string)=>void;placeholder?:string}) {
  55 |  return <TextField label="搜索项目" hideLabel icon="search" type="search" value={value} placeholder={placeholder} onChange={e=>onValueChange(e.target.value)}/>;
  56 | }
  57 | export function TextArea({label,id,...props}:Omit<React.TextareaHTMLAttributes<HTMLTextAreaElement>,'className'|'style'>&{label:string}) {
  58 |  const generated=useId();return <div className="ui-field"><label className="ui-label" htmlFor={id??generated}>{label}</label><textarea {...props} ref={node=>syncAutofocus(node,props.autoFocus)} id={id??generated} className="ui-input ui-textarea"/></div>;
  59 | }
  60 | export function SelectField({label,value,onValueChange,options,hideLabel=false}:{label:string;value:string;onValueChange:(value:string)=>void;options:ReadonlyArray<{value:string;label:string}>;hideLabel?:boolean}) {
  61 |  const id=useId();return <div className="ui-field"><label htmlFor={id} className={hideLabel?'ui-sr-only':'ui-label'}>{label}</label><select id={id} className="ui-input ui-select" value={value} onChange={e=>onValueChange(e.target.value)}>{options.map(o=><option key={o.value} value={o.value}>{o.label}</option>)}</select></div>;
  62 | }
  63 | export function Toggle({label,checked,onCheckedChange,disabled=false}:{label:string;checked:boolean;onCheckedChange:(value:boolean)=>void;disabled?:boolean}) {
  64 |  return <label className="ui-toggle"><input type="checkbox" role="switch" aria-label={label} checked={checked} disabled={disabled} onChange={e=>onCheckedChange(e.target.checked)}/><span className="ui-toggle-track" aria-hidden="true"/></label>;
  65 | }
  66 | export function SegmentedControl<T extends string>({label,options,value,onValueChange}:{label:string;options:ReadonlyArray<{value:T;label:string;icon?:IconName}>;value:T;onValueChange:(v:T)=>void}) {
  67 |  return <div className="ui-segmented" role="group" aria-label={label}>{options.map(o=><Button key={o.value} size="sm" variant="ghost" icon={o.icon} aria-pressed={value===o.value} onClick={()=>onValueChange(o.value)}>{o.label}</Button>)}</div>;
  68 | }
  69 | export function TabBar<T extends string>({label,items,value,onValueChange}:{label:string;items:ReadonlyArray<{value:T;label:string;count?:number}>;value:T;onValueChange:(v:T)=>void}) {
  70 |  return <nav className="ui-tabs" aria-label={label}>{items.map(item=><Button key={item.value} variant="ghost" aria-pressed={value===item.value} onClick={()=>onValueChange(item.value)}>{item.label}{item.count!==undefined&&<span className="ui-tab-count">{item.count}</span>}</Button>)}</nav>;
  71 | }
  72 | 
  73 | export function Dialog({open,onOpenChange,title,description,children,footer}:{open:boolean;onOpenChange:(v:boolean)=>void;title:string;description?:string;children:React.ReactNode;footer?:React.ReactNode}) {
  74 |  const ref=useRef<HTMLDialogElement>(null), returnFocus=useRef<HTMLElement|null>(null), id=useId();
  75 |  useEffect(()=>{
  76 |   const node=ref.current;if(!node)return;
  77 |   if(open&&!node.open){returnFocus.current=document.activeElement as HTMLElement;node.showModal();}
  78 |   if(!open&&node.open){node.close();returnFocus.current?.focus();}
  79 |  },[open]);
  80 |  return <dialog ref={ref} className="ui-dialog" aria-labelledby={id+'-title'} aria-describedby={description?id+'-desc':undefined}
  81 |  onCancel={event=>{event.preventDefault();onOpenChange(false);}}
  82 |  onKeyDown={event=>{
  83 |   if(event.key!=='Tab')return;
  84 |   const elements=Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),a[href],[tabindex]:not([tabindex="-1"])')).filter(el=>el.getClientRects().length>0);
  85 |   const first=elements[0],last=elements[elements.length-1];
  86 |   if(!first||!last){event.preventDefault();return;}
  87 |   if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus();}
  88 |   else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}
  89 |  }}
  90 |  onClick={event=>{if(event.target!==event.currentTarget)return;const rect=event.currentTarget.getBoundingClientRect();if(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom)onOpenChange(false);}}>
  91 |  <header className="ui-dialog-header"><div><h2 id={id+'-title'}>{title}</h2>{description&&<p id={id+'-desc'}>{description}</p>}</div><IconButton icon="close" label="关闭弹窗" onClick={()=>onOpenChange(false)}/></header>
  92 |  <div className="ui-dialog-body">{children}</div>{footer&&<footer className="ui-dialog-footer">{footer}</footer>}</dialog>;
  93 | }
  94 | export function Notice({children,tone='neutral'}:{children:React.ReactNode;tone?:'neutral'|'positive'|'danger'}) {
  95 |  return <div className="ui-notice" data-tone={tone} role={tone==='danger'?'alert':'status'}><Icon name={tone==='positive'?'check':'info'} size={16}/><span>{children}</span></div>;
  96 | }
  97 | export function EmptyState({title,description,action,icon='folder'}:{title:string;description:string;action?:React.ReactNode;icon?:IconName}) {
  98 |  return <div className="ui-empty"><span className="ui-empty-icon"><Icon name={icon} size={24}/></span><h3>{title}</h3><p>{description}</p>{action}</div>;
  99 | }
 100 | 
 101 | export type ThemeMode='light'|'dark'|'system';
 102 | type ThemeState={mode:ThemeMode;resolved:'light'|'dark';setMode:(value:ThemeMode)=>void};
 103 | const ThemeContext=createContext<ThemeState|null>(null);
 104 | export function ThemeProvider({children}:{children:React.ReactNode}) {
 105 |  const [mode,setMode]=useState<ThemeMode>(()=>{try{const v=localStorage.getItem('mono-theme');return v==='dark'||v==='light'||v==='system'?v:'light';}catch{return 'light';}});
 106 |  const [systemDark,setSystemDark]=useState(()=>window.matchMedia('(prefers-color-scheme: dark)').matches);
 107 |  const resolved=mode==='system'?(systemDark?'dark':'light'):mode;
 108 |  useEffect(()=>{const media=window.matchMedia('(prefers-color-scheme: dark)');const listener=(e:MediaQueryListEvent)=>setSystemDark(e.matches);media.addEventListener('change',listener);return()=>media.removeEventListener('change',listener);},[]);
 109 |  useEffect(()=>{document.documentElement.dataset.theme=resolved;try{localStorage.setItem('mono-theme',mode);}catch{/* Theme remains usable without persistence. */}},[mode,resolved]);
 110 |  return <ThemeContext.Provider value={{mode,resolved,setMode}}>{children}</ThemeContext.Provider>;
 111 | }
 112 | export function useTheme(){const context=useContext(ThemeContext);if(!context)throw new Error('Wrap the app in ThemeProvider');return context;}
 113 | export function ThemeToggle(){const {resolved,setMode}=useTheme();return <IconButton icon={resolved==='light'?'moon':'sun'} label={resolved==='light'?'切换深色模式':'切换浅色模式'} onClick={()=>setMode(resolved==='light'?'dark':'light')}/>;}
```

## packages/core/src/styles.css

SHA-256: `9d4508bda6971f94070f5c18f5244e77e50527f28be06492cdf59281a6f70660`

```text
   1 | @import './tokens.css';
   2 | *{box-sizing:border-box}html,body,#root{margin:0;min-width:760px;min-height:100%;font-family:var(--ui-font);font-size:13px;background:var(--ui-bg);color:var(--ui-text)}body{margin:0}button,input,textarea,select{font:inherit}button{cursor:pointer}a{color:inherit}p,h1,h2,h3,pre{margin:0}::selection{background:var(--ui-selected)}:focus-visible{outline:2px solid var(--ui-focus);outline-offset:3px}button:disabled{cursor:not-allowed;opacity:.46}button svg{flex-shrink:0}.ui-sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}.ui-text{font-size:13px;line-height:1.65}.ui-text[data-size=small]{font-size:12px}.ui-text[data-size=label]{font-size:12px;font-weight:600}.ui-text[data-size=mono]{font-family:var(--ui-mono);font-size:11px}.ui-text[data-tone=secondary]{color:var(--ui-secondary)}.ui-text[data-tone=muted]{color:var(--ui-muted)}
   3 | .ui-button{display:inline-flex;align-items:center;justify-content:center;gap:var(--ui-space-2);height:var(--ui-control);padding:0 var(--ui-space-3);border:1px solid var(--ui-border-strong);border-radius:var(--ui-radius-sm);background:var(--ui-surface);color:var(--ui-text);font-size:12px;font-weight:500;line-height:1;white-space:nowrap;box-shadow:var(--ui-shadow);transition:background .13s,border-color .13s;vertical-align:middle;flex-shrink:0}.ui-button:hover:not(:disabled){background:var(--ui-hover)}.ui-button[data-variant=primary]{background:var(--ui-primary);color:var(--ui-on-primary);border-color:var(--ui-primary)}.ui-button[data-variant=primary]:hover:not(:disabled){opacity:.88}.ui-button[data-variant=ghost]{border-color:transparent;background:transparent;box-shadow:none;color:var(--ui-secondary)}.ui-button[data-variant=ghost]:hover:not(:disabled){background:var(--ui-hover);color:var(--ui-text)}.ui-button[data-variant=danger]{background:var(--ui-danger-bg);color:var(--ui-danger);border-color:transparent}.ui-button[data-variant=danger]:hover:not(:disabled){border-color:var(--ui-danger)}.ui-button[data-size=sm]{height:var(--ui-control-sm);font-size:12px;padding:0 9px}.ui-button[data-full]{width:100%}.ui-button[aria-label]:not(:has(>span)){min-width:32px}.ui-spinner{width:14px;height:14px;border:1.5px solid currentColor;border-right-color:transparent;border-radius:50%;animation:ui-spin .7s linear infinite}@keyframes ui-spin{to{transform:rotate(360deg)}}
   4 | .ui-badge{display:inline-flex;align-items:center;gap:6px;padding:3px 7px;border-radius:5px;background:var(--ui-subtle);border:1px solid var(--ui-border);color:var(--ui-secondary);font-size:10.5px;font-weight:500;line-height:1.35;white-space:nowrap}.ui-badge[data-tone=positive]{color:var(--ui-positive);background:var(--ui-positive-bg);border-color:transparent}.ui-badge[data-tone=accent]{color:var(--ui-accent);background:var(--ui-accent-bg);border-color:transparent}.ui-badge[data-tone=danger]{color:var(--ui-danger);background:var(--ui-danger-bg);border-color:transparent}.ui-status-dot{display:inline-block;width:5px;height:5px;background:var(--ui-positive);border-radius:50%;flex-shrink:0}
   5 | .ui-stack{display:flex;flex-direction:column;gap:var(--ui-space-4)}.ui-stack[data-gap="2"]{gap:var(--ui-space-2)}.ui-stack[data-gap="3"]{gap:var(--ui-space-3)}.ui-stack[data-gap="5"]{gap:var(--ui-space-5)}.ui-stack[data-gap="6"]{gap:var(--ui-space-6)}.ui-stack[data-gap="8"]{gap:var(--ui-space-8)}.ui-stack[data-gap="10"]{gap:var(--ui-space-10)}.ui-inline{display:flex;align-items:center;gap:var(--ui-space-2)}.ui-inline[data-gap="1"]{gap:var(--ui-space-1)}.ui-inline[data-gap="3"]{gap:var(--ui-space-3)}.ui-inline[data-gap="4"]{gap:var(--ui-space-4)}.ui-inline[data-gap="6"]{gap:var(--ui-space-6)}.ui-inline[data-justify=between]{justify-content:space-between}.ui-inline[data-justify=end]{justify-content:flex-end}.ui-inline[data-wrap]{flex-wrap:wrap}.ui-divider{height:1px;border:0;background:var(--ui-border);margin:0}
   6 | .ui-field{display:flex;flex-direction:column;gap:7px;min-width:0}.ui-label{font-size:12px;font-weight:500}.ui-input-wrap{position:relative}.ui-input{width:100%;height:var(--ui-control);padding:0 11px;border:1px solid var(--ui-border-strong);border-radius:var(--ui-radius-sm);color:var(--ui-text);background:var(--ui-surface);box-shadow:var(--ui-shadow);font-size:12px}.ui-input::placeholder{color:var(--ui-muted)}.ui-input:focus{outline:2px solid var(--ui-focus);outline-offset:2px}.ui-input[aria-invalid=true]{border-color:var(--ui-danger)}.ui-input[data-has-icon]{padding-left:35px}.ui-input-icon{position:absolute;left:11px;top:50%;transform:translateY(-50%);height:16px;color:var(--ui-muted)}.ui-field-help{font-size:11px;color:var(--ui-muted);line-height:1.6}.ui-field-help[data-error]{color:var(--ui-danger)}.ui-textarea{resize:vertical;min-height:92px;padding:10px 11px;line-height:1.7}.ui-select{padding-right:28px;min-width:130px}.ui-toggle{position:relative;display:inline-flex;width:32px;height:19px;flex-shrink:0;cursor:pointer}.ui-toggle input{position:absolute;inset:0;opacity:0;margin:0;cursor:pointer;width:100%;height:100%;z-index:1}.ui-toggle-track{position:absolute;inset:0;background:var(--ui-border-strong);border-radius:100px;transition:background .15s}.ui-toggle-track:after{content:'';position:absolute;left:3px;top:3px;width:13px;height:13px;border-radius:50%;background:var(--ui-bg);box-shadow:var(--ui-shadow);transition:transform .15s}.ui-toggle input:checked+.ui-toggle-track{background:var(--ui-primary)}.ui-toggle input:checked+.ui-toggle-track:after{background:var(--ui-on-primary);transform:translateX(13px)}.ui-toggle input:focus-visible+.ui-toggle-track{outline:2px solid var(--ui-focus);outline-offset:3px}.ui-toggle input:disabled+.ui-toggle-track{opacity:.45}
   7 | .ui-segmented{display:inline-flex;padding:3px;gap:2px;background:var(--ui-subtle);border:1px solid var(--ui-border);border-radius:var(--ui-radius-md)}.ui-segmented .ui-button[aria-pressed=true]{background:var(--ui-surface);box-shadow:var(--ui-shadow);color:var(--ui-text);border-color:var(--ui-border)}.ui-tabs{display:flex;align-items:center;gap:22px;border-bottom:1px solid var(--ui-border)}.ui-tabs .ui-button{border-radius:0;padding:0 1px;height:43px;border-width:0;border-bottom:2px solid transparent;font-size:12px}.ui-tabs .ui-button[aria-pressed=true]{border-bottom-color:var(--ui-text);color:var(--ui-text)}.ui-tabs .ui-button:hover{background:transparent}.ui-tab-count{border-radius:4px;background:var(--ui-subtle);font-size:10px;padding:2px 5px;color:var(--ui-secondary)}
   8 | .ui-panel{border:1px solid var(--ui-border);border-radius:var(--ui-radius-md);background:var(--ui-surface);overflow:hidden}.ui-panel-heading{padding:22px 24px 0}.ui-panel-heading h2{font-size:14px;font-weight:600}.ui-panel-heading p{font-size:12px;color:var(--ui-secondary);margin-top:7px;line-height:1.7}.ui-panel-body{padding:24px}.ui-panel-footer{border-top:1px solid var(--ui-border);padding:13px 24px;background:var(--ui-subtle)}.ui-setting-row{display:flex;justify-content:space-between;align-items:center;gap:24px;padding:20px 0;border-bottom:1px solid var(--ui-border)}.ui-setting-row:first-child{padding-top:0}.ui-setting-row:last-child{border-bottom:0;padding-bottom:0}.ui-setting-row strong{font-size:12px;font-weight:500}.ui-setting-row p{font-size:12px;color:var(--ui-secondary);margin-top:6px;line-height:1.6}.ui-setting-row>div:last-child{flex-shrink:0}
   9 | .ui-dialog{margin:auto;position:fixed;width:480px;max-width:calc(100vw - 48px);max-height:85vh;border:1px solid var(--ui-border-strong);border-radius:var(--ui-radius-lg);padding:0;background:var(--ui-surface);color:var(--ui-text);box-shadow:var(--ui-dialog-shadow);overflow:auto}.ui-dialog::backdrop{background:var(--ui-overlay)}.ui-dialog-header{display:flex;align-items:flex-start;justify-content:space-between;padding:24px 22px 0 28px;gap:16px}.ui-dialog-header h2{font-size:18px;letter-spacing:-.3px;font-weight:600}.ui-dialog-header p{margin-top:9px;font-size:12px;line-height:1.7;color:var(--ui-secondary)}.ui-dialog-body{padding:24px 28px 28px}.ui-dialog-footer{padding:16px 28px;display:flex;justify-content:flex-end;gap:8px;border-top:1px solid var(--ui-border);background:var(--ui-subtle)}.ui-notice{display:flex;align-items:center;gap:9px;border:1px solid var(--ui-border);border-radius:var(--ui-radius-sm);padding:11px 13px;font-size:12px;line-height:1.6;background:var(--ui-subtle);color:var(--ui-secondary)}.ui-notice svg{flex-shrink:0}.ui-notice[data-tone=positive]{background:var(--ui-positive-bg);color:var(--ui-positive);border-color:transparent}.ui-notice[data-tone=danger]{background:var(--ui-danger-bg);color:var(--ui-danger);border-color:transparent}
  10 | .ui-empty{padding:64px 20px;display:flex;flex-direction:column;align-items:center;gap:13px;text-align:center}.ui-empty-icon{display:flex;align-items:center;justify-content:center;width:52px;height:52px;border:1px solid var(--ui-border);border-radius:14px;background:var(--ui-surface);color:var(--ui-muted)}.ui-empty h3{font-size:14px;font-weight:600}.ui-empty p{font-size:12px;color:var(--ui-secondary);line-height:1.7;max-width:320px}.ui-empty .ui-button{margin-top:4px}
  11 | .ui-shell{display:flex;min-height:100vh}.ui-sidebar{width:var(--ui-sidebar-width);position:fixed;inset:0 auto 0 0;border-right:1px solid var(--ui-border);background:var(--ui-sidebar);padding:0 14px;display:flex;flex-direction:column;z-index:2}.ui-brand{height:72px;display:flex;gap:9px;align-items:center;padding:0 10px}.ui-brand strong{font-size:24px;letter-spacing:-1.4px;font-weight:700}.ui-brand-caption{font-size:8px;letter-spacing:1.4px;color:var(--ui-muted);padding-left:3px;padding-top:6px}.ui-brand-mark{display:flex;align-items:center;gap:3px;width:22px;transform:rotate(-14deg)}.ui-brand-mark span{height:23px;width:7px;border-radius:2px;background:var(--ui-text)}.ui-brand-mark span:last-child{height:17px}.ui-workspace{display:flex;gap:10px;align-items:center;margin:4px 4px 28px;padding:10px;border:1px solid var(--ui-border);border-radius:8px;background:var(--ui-surface)}.ui-avatar{width:29px;height:29px;display:flex;align-items:center;justify-content:center;background:var(--ui-subtle);border:1px solid var(--ui-border);border-radius:6px;font-size:12px;font-weight:600;flex-shrink:0}.ui-workspace>span:nth-child(2){flex:1}.ui-workspace strong{display:block;font-size:11px;font-weight:500}.ui-workspace small{display:block;color:var(--ui-muted);font-size:9px;margin-top:3px}.ui-workspace>svg{color:var(--ui-muted)}.ui-nav-label{padding:0 12px 10px;font-size:10px;letter-spacing:.5px;color:var(--ui-muted)}.ui-nav{display:flex;flex-direction:column;gap:4px}.ui-nav .ui-button{height:37px;padding:0 12px;justify-content:flex-start;gap:10px;font-size:12px;border-radius:6px}.ui-nav .ui-button[aria-current=page]{background:var(--ui-selected);color:var(--ui-text);font-weight:550}.ui-nav .ui-button small{margin-left:auto;font-size:10px;color:var(--ui-muted)}.ui-sidebar-bottom{margin-top:auto;padding:24px 6px 18px}.ui-sidebar-note{padding:17px 11px 24px;color:var(--ui-secondary)}.ui-sidebar-note svg{display:block;margin-bottom:10px}.ui-sidebar-note strong{font-size:11px;font-weight:500;display:block}.ui-sidebar-note p{font-size:10px;color:var(--ui-muted);line-height:1.7;margin-top:6px}.ui-sidebar-meta{display:flex;align-items:center;justify-content:space-between;padding-top:15px;border-top:1px solid var(--ui-border)}.ui-sidebar-meta .ui-badge{font-family:var(--ui-mono);font-size:9px}.ui-shell-main{margin-left:var(--ui-sidebar-width);width:calc(100% - var(--ui-sidebar-width));min-width:0;display:flex;flex-direction:column;min-height:100vh}.ui-topbar{height:58px;border-bottom:1px solid var(--ui-border);display:flex;justify-content:space-between;align-items:center;padding:0 35px;flex-shrink:0}.ui-topbar>.ui-inline>svg{color:var(--ui-muted)}.ui-main{flex:1;min-width:0}.ui-shell-status{display:flex;justify-content:space-between;border-top:1px solid var(--ui-border);padding:10px 35px;gap:16px;margin-top:32px}.ui-shell-status .ui-text{font-size:10px}.ui-page{padding:35px 40px 12px;max-width:var(--ui-content-max);margin:0 auto}.ui-page[data-narrow]{max-width:850px}.ui-page-header{display:flex;align-items:center;justify-content:space-between;gap:24px;margin-bottom:27px}.ui-eyebrow{font-size:9px;letter-spacing:1.7px;font-weight:500;color:var(--ui-muted);margin-bottom:9px}.ui-page-header h1{font-size:27px;letter-spacing:-.8px;font-weight:600;line-height:1.3}.ui-page-header p{font-size:12px;color:var(--ui-secondary);margin-top:10px;line-height:1.7}.ui-page-actions{display:flex;gap:8px;align-items:center;flex-shrink:0}
  12 | .ui-toolbar{display:flex;align-items:center;justify-content:space-between;padding:19px 0;gap:16px}.ui-toolbar-start{display:flex;align-items:center;gap:10px}.ui-toolbar-start>.ui-field:first-child{width:245px}.ui-toolbar-end{display:flex;align-items:center;gap:10px}.ui-table-scroll{overflow:auto;border:1px solid var(--ui-border);border-radius:var(--ui-radius-md)}.ui-table{border-collapse:collapse;width:100%;text-align:left;white-space:nowrap;background:var(--ui-surface)}.ui-table th{font-size:10px;font-weight:500;color:var(--ui-muted);height:39px;background:var(--ui-subtle);padding:0 18px;border-bottom:1px solid var(--ui-border)}.ui-table td{font-size:12px;padding:17px 18px;border-bottom:1px solid var(--ui-border);height:74px}.ui-table tr:last-child td{border-bottom:0}.ui-table tbody tr:hover{background:var(--ui-subtle)}.ui-table [data-align=right]{text-align:right}.ui-table [data-align=right]>.ui-inline{justify-content:flex-end}.ui-table td:first-child{min-width:250px}.ui-table-empty{border:1px dashed var(--ui-border-strong);border-radius:var(--ui-radius-md)}.ui-item-identity{display:flex;align-items:center;gap:12px}.ui-item-icon{display:flex;align-items:center;justify-content:center;width:36px;height:36px;border:1px solid var(--ui-border);border-radius:8px;color:var(--ui-secondary);background:var(--ui-surface);flex-shrink:0}.ui-item-identity>span:last-child{min-width:0}.ui-item-identity .ui-button{height:auto;padding:0;text-align:left;font-size:12px;color:var(--ui-text);font-weight:500}.ui-item-identity .ui-button:hover{background:transparent;text-decoration:underline;text-underline-offset:3px}.ui-item-identity small{display:block;font-size:10px;color:var(--ui-muted);margin-top:5px}.ui-split{display:grid;grid-template-columns:minmax(0,1fr) 285px;gap:20px}.ui-split-main{min-width:0}.ui-detail{border:1px solid var(--ui-border);border-radius:var(--ui-radius-md);background:var(--ui-surface);padding:21px;align-self:start}.ui-detail-heading{display:flex;justify-content:space-between;gap:5px;margin-bottom:20px}.ui-detail-heading h2{font-size:16px;font-weight:600;margin-top:12px;line-height:1.5}.ui-detail-heading p{font-size:11px;color:var(--ui-secondary);line-height:1.7;margin-top:8px}.ui-detail-heading .ui-button{padding:0 4px}.ui-detail-list{margin:0}.ui-detail-list>div{display:flex;justify-content:space-between;gap:12px;margin:16px 0;font-size:11px}.ui-detail-list dt{color:var(--ui-muted)}.ui-detail-list dd{margin:0;text-align:right}.ui-card-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(235px,1fr));gap:18px}.ui-pattern-card{border:1px solid var(--ui-border);border-radius:var(--ui-radius-md);overflow:hidden;background:var(--ui-surface)}.ui-pattern-preview{height:170px;position:relative;display:flex;gap:10px;padding:22px;background:var(--ui-subtle);border-bottom:1px solid var(--ui-border)}.ui-wire-side{width:22%;border:1px solid var(--ui-border);background:var(--ui-surface);border-radius:5px}.ui-wire-content{display:flex;flex:1;flex-direction:column;gap:10px}.ui-wire-content>div{height:19px;border-radius:4px;background:var(--ui-surface);border:1px solid var(--ui-border)}.ui-wire-content>div:first-child{width:60%;height:14px;margin:5px 0}.ui-pattern-preview[data-kind=settings] .ui-wire-content>div{height:28px}.ui-wire-dialog{position:absolute;left:25%;top:34px;width:58%;height:105px;border:1px solid var(--ui-border-strong);border-radius:6px;background:var(--ui-surface);box-shadow:var(--ui-shadow);padding:18px;display:flex;flex-direction:column;gap:10px}.ui-wire-dialog span{height:8px;border-radius:3px;background:var(--ui-border);width:80%}.ui-wire-dialog span:first-child{width:40%;background:var(--ui-muted)}.ui-wire-dialog span:last-child{height:16px;width:30%;margin-left:auto;background:var(--ui-primary);margin-top:5px}.ui-pattern-info{padding:20px}.ui-pattern-info h3{font-size:13px;font-weight:600}.ui-pattern-info p{font-size:11px;color:var(--ui-secondary);line-height:1.8;margin:8px 0 13px}.ui-pattern-info>.ui-button{padding-left:0}.ui-code{font-family:var(--ui-mono);font-size:11px;background:var(--ui-subtle);border:1px solid var(--ui-border);border-radius:6px;padding:16px;line-height:1.85;overflow:auto;color:var(--ui-secondary)}.ui-swatch-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:18px}.ui-swatch{min-width:0}.ui-swatch>span{display:block;height:48px;border-radius:6px;border:1px solid var(--ui-border);margin-bottom:9px}.ui-swatch strong{font-size:11px;font-weight:500;display:block}.ui-swatch small{font-family:var(--ui-mono);font-size:10px;color:var(--ui-muted);display:block;margin-top:4px}.ui-swatch [data-swatch=bg]{background:var(--ui-bg)}.ui-swatch [data-swatch=surface]{background:var(--ui-surface)}.ui-swatch [data-swatch=subtle]{background:var(--ui-subtle)}.ui-swatch [data-swatch=border]{background:var(--ui-border)}.ui-swatch [data-swatch=text]{background:var(--ui-text)}.ui-swatch [data-swatch=secondary]{background:var(--ui-secondary)}.ui-swatch [data-swatch=primary]{background:var(--ui-primary)}.ui-swatch [data-swatch=positive]{background:var(--ui-positive)}
  13 | .ui-workspace>span:nth-child(2),.ui-detail-heading>div{min-width:0;overflow-wrap:anywhere}
  14 | [data-density=compact] .ui-table td{height:57px;padding-top:9px;padding-bottom:9px}
  15 | @media(max-width:1150px){.ui-page{padding:28px}.ui-topbar{padding:0 28px}.ui-split{grid-template-columns:1fr}.ui-detail{margin-top:4px}.ui-sidebar{width:190px}.ui-shell-main{margin-left:190px;width:calc(100% - 190px)}.ui-brand-caption{display:none}.ui-toolbar{flex-wrap:wrap}.ui-toolbar-end{margin-left:auto}}
  16 | @media(prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:.001ms!important;transition:none!important;scroll-behavior:auto!important}}
```

## packages/core/src/tokens.css

SHA-256: `10646a13debcc1c36c6f2e0f82b2e726f2a5ab4d3461a4a50ac8cbca760d05d0`

```text
   1 | /* One shared semantic palette. Values below are a proposed baseline, not an approved design. */
   2 | :root,[data-theme="light"] {
   3 |   color-scheme: light;
   4 |   --ui-bg: #ffffff; --ui-sidebar: #fafafa; --ui-surface: #ffffff;
   5 |   --ui-subtle: #f7f7f8; --ui-hover: #f0f0f2; --ui-selected: #ededf0;
   6 |   --ui-text: #202126; --ui-secondary: #666870; --ui-muted: #747680;
   7 |   --ui-border: #e8e8ec; --ui-border-strong: #d8d8df;
   8 |   --ui-primary: #202126; --ui-on-primary: #ffffff;
   9 |   --ui-focus: #555968; --ui-positive: #267451; --ui-positive-bg: #eef8f2;
  10 |   --ui-danger: #b33737; --ui-danger-bg: #fff2f2;
  11 |   --ui-accent: #6461b1; --ui-accent-bg: #f2f1fc;
  12 |   --ui-overlay: #12141a55; --ui-shadow: 0 1px 2px #12141a08;
  13 |   --ui-dialog-shadow: 0 24px 80px #0b0c132c;
  14 |   --ui-font: 'Segoe UI Variable Text','Segoe UI',-apple-system,BlinkMacSystemFont,'Noto Sans CJK SC','Microsoft YaHei',sans-serif;
  15 |   --ui-mono: 'Cascadia Code','Consolas',monospace;
  16 |   --ui-space-1: 4px; --ui-space-2: 8px; --ui-space-3: 12px;
  17 |   --ui-space-4: 16px; --ui-space-5: 20px; --ui-space-6: 24px;
  18 |   --ui-space-8: 32px; --ui-space-10: 40px; --ui-space-12: 48px;
  19 |   --ui-radius-sm: 6px; --ui-radius-md: 8px; --ui-radius-lg: 12px;
  20 |   --ui-control: 36px; --ui-control-sm: 30px;
  21 |   --ui-sidebar-width: 218px; --ui-content-max: 1160px;
  22 | }
  23 | [data-theme="dark"] {
  24 |   color-scheme: dark;
  25 |   --ui-bg: #141416; --ui-sidebar: #101012; --ui-surface: #19191c;
  26 |   --ui-subtle: #1d1d21; --ui-hover: #26262c; --ui-selected: #2b2b32;
  27 |   --ui-text: #efeff1; --ui-secondary: #a4a4ae; --ui-muted: #91919e;
  28 |   --ui-border: #2b2b32; --ui-border-strong: #3b3b45;
  29 |   --ui-primary: #ededf0; --ui-on-primary: #19191c;
  30 |   --ui-focus: #b9bdcd; --ui-positive: #8bd0ab; --ui-positive-bg: #192a23;
  31 |   --ui-danger: #f0a0a0; --ui-danger-bg: #352023;
  32 |   --ui-accent: #bebaf1; --ui-accent-bg: #28263e;
  33 |   --ui-overlay: #00000088; --ui-shadow: 0 1px 2px #00000022;
  34 |   --ui-dialog-shadow: 0 24px 80px #00000070;
  35 | }
  36 | [data-density="compact"] { --ui-control: 32px; --ui-control-sm: 28px; }
```

## packages/core/src/patterns.tsx

SHA-256: `14be9484f13a65cc023a77226acd8b72d955f719fe78428e36bddb0991b9602a`

```text
   1 | import React from 'react';
   2 | import {Badge,Button,EmptyState,IconButton,Inline,Text,ThemeToggle} from './components.js';
   3 | import {Icon,type IconName} from './icons.js';
   4 | import {uiVersion} from './version.js';
   5 | 
   6 | export interface NavigationItem {id:string;label:string;icon:IconName;count?:number;}
   7 | export function AppShell({brand='mono.',brandCaption='WORKSPACE',workspace='个人工作区',workspaceDescription='本地工作区',sidebarNote,footerStart,footerEnd,items,activeId,onNavigate,children,headerExtra}:{brand?:string;brandCaption?:string;workspace?:string;workspaceDescription?:string;sidebarNote?:{title:string;description:string};footerStart?:React.ReactNode;footerEnd?:React.ReactNode;items:ReadonlyArray<NavigationItem>;activeId:string;onNavigate:(id:string)=>void;children:React.ReactNode;headerExtra?:React.ReactNode}){
   8 |  const active=items.find(x=>x.id===activeId);
   9 |  return <div className="ui-shell">
  10 |  <aside className="ui-sidebar"><div className="ui-brand"><span className="ui-brand-mark"><span/><span/></span><strong>{brand}</strong><span className="ui-brand-caption">{brandCaption}</span></div>
  11 |  <div className="ui-workspace"><span className="ui-avatar">M</span><span><strong>{workspace}</strong><small>{workspaceDescription}</small></span><Icon name="chevron" size={14}/></div>
  12 |  <div className="ui-nav-label">工作空间</div><nav className="ui-nav" aria-label="主导航">{items.map(item=><Button key={item.id} variant="ghost" fullWidth icon={item.icon} aria-current={item.id===activeId?'page':undefined} onClick={()=>onNavigate(item.id)}><span>{item.label}</span>{item.count!==undefined&&<small>{item.count}</small>}</Button>)}</nav>
  13 |  <div className="ui-sidebar-bottom">{sidebarNote&&<div className="ui-sidebar-note"><Icon name="layers" size={18}/><strong>{sidebarNote.title}</strong><p>{sidebarNote.description}</p></div>}<div className="ui-sidebar-meta"><Text size="mono" tone="muted">@mono-ui/core</Text><Badge>v{uiVersion}</Badge></div></div></aside>
  14 |  <div className="ui-shell-main"><header className="ui-topbar"><Inline gap={3}><Icon name="layout" size={16}/><Text tone="muted">工作区</Text><Text tone="muted">/</Text><Text size="small">{active?.label??'界面'}</Text></Inline><Inline gap={3}>{headerExtra}<ThemeToggle/></Inline></header>
  15 |  <main className="ui-main" id="main-content">{children}</main><footer className="ui-shell-status"><Inline gap={2}><span className="ui-status-dot"/>{footerStart??<Text size="small" tone="muted">组件版本 v{uiVersion}</Text>}</Inline>{footerEnd??null}</footer></div></div>;
  16 | }
  17 | export function PageHeader({eyebrow,title,description,actions}:{eyebrow?:string;title:string;description?:string;actions?:React.ReactNode}){
  18 |  return <header className="ui-page-header"><div>{eyebrow&&<div className="ui-eyebrow">{eyebrow}</div>}<h1>{title}</h1>{description&&<p>{description}</p>}</div>{actions&&<div className="ui-page-actions">{actions}</div>}</header>;
  19 | }
  20 | export function Page({children,narrow=false}:{children:React.ReactNode;narrow?:boolean}){return <div className="ui-page" data-narrow={narrow||undefined}>{children}</div>;}
  21 | export function Toolbar({children,trailing}:{children:React.ReactNode;trailing?:React.ReactNode}){return <div className="ui-toolbar"><div className="ui-toolbar-start">{children}</div>{trailing&&<div className="ui-toolbar-end">{trailing}</div>}</div>;}
  22 | export interface Column<T>{key:string;heading:string;cell:(row:T)=>React.ReactNode;align?:'left'|'right';}
  23 | export function DataTable<T>({rows,columns,getKey,empty}:{rows:ReadonlyArray<T>;columns:ReadonlyArray<Column<T>>;getKey:(row:T)=>string;empty?:React.ReactNode}){
  24 |  if(!rows.length)return <div className="ui-table-empty">{empty??<EmptyState title="暂无内容" description="新建第一项内容以开始使用。"/>}</div>;
  25 |  return <div className="ui-table-scroll"><table className="ui-table"><thead><tr>{columns.map(c=><th key={c.key} scope="col" data-align={c.align}>{c.heading}</th>)}</tr></thead><tbody>{rows.map(row=><tr key={getKey(row)}>{columns.map(c=><td key={c.key} data-align={c.align}>{c.cell(row)}</td>)}</tr>)}</tbody></table></div>;
  26 | }
  27 | export function ItemIdentity({title,description,icon='folder',onOpen}:{title:string;description:string;icon?:IconName;onOpen:()=>void}){
  28 |  return <div className="ui-item-identity"><span className="ui-item-icon"><Icon name={icon} size={18}/></span><span><Button variant="ghost" onClick={onOpen}>{title}</Button><small>{description}</small></span></div>;
  29 | }
  30 | export function SplitView({children,detail}:{children:React.ReactNode;detail:React.ReactNode}){return <div className="ui-split"><div className="ui-split-main">{children}</div><aside className="ui-detail">{detail}</aside></div>;}
  31 | export function DetailHeader({title,subtitle,onClose}:{title:string;subtitle:string;onClose:()=>void}){return <header className="ui-detail-heading"><div><Text tone="muted" size="small">项目详情</Text><h2>{title}</h2><p>{subtitle}</p></div><IconButton icon="close" label="关闭详情" onClick={onClose}/></header>;}
  32 | export function DetailList({items}:{items:ReadonlyArray<{label:string;value:React.ReactNode}>}){return <dl className="ui-detail-list">{items.map(item=><div key={item.label}><dt>{item.label}</dt><dd>{item.value}</dd></div>)}</dl>;}
  33 | export function SettingRow({label,description,children}:{label:string;description?:string;children:React.ReactNode}){return <div className="ui-setting-row"><div><strong>{label}</strong>{description&&<p>{description}</p>}</div><div>{children}</div></div>;}
  34 | export function CardGrid({children}:{children:React.ReactNode}){return <div className="ui-card-grid">{children}</div>;}
  35 | export function PatternCard({title,description,kind,onOpen}:{title:string;description:string;kind:'list'|'settings'|'dialog';onOpen:()=>void}){
  36 |  return <article className="ui-pattern-card"><div className="ui-pattern-preview" data-kind={kind} aria-hidden="true"><div className="ui-wire-side"/><div className="ui-wire-content"><div/><div/><div/><div/></div>{kind==='dialog'&&<div className="ui-wire-dialog"><span/><span/><span/></div>}</div><div className="ui-pattern-info"><h3>{title}</h3><p>{description}</p><Button size="sm" variant="ghost" icon="arrow" onClick={onOpen}>查看模板</Button></div></article>;
  37 | }
  38 | export function CodeBlock({children}:{children:string}){return <pre className="ui-code"><code>{children}</code></pre>;}
  39 | export function SwatchGrid({items}:{items:ReadonlyArray<{name:string;token:'bg'|'surface'|'subtle'|'border'|'text'|'secondary'|'primary'|'positive'}>}){
  40 |  return <div className="ui-swatch-grid">{items.map(x=><div className="ui-swatch" key={x.token}><span data-swatch={x.token}/><strong>{x.name}</strong><small>--ui-{x.token}</small></div>)}</div>;
  41 | }
```

## apps/ui-lab/src/App.tsx

SHA-256: `dc264a8707678476017e72c7adaf7099ef7bcd617b380fc1e1e6b8e41da086c6`

```text
   1 | import React,{useEffect,useState} from 'react';
   2 | import {
   3 |  ActionButton,AppShell,Badge,Button,CardGrid,CodeBlock,DataTable,DetailHeader,DetailList,Dialog,Divider,
   4 |  EmptyState,Icon,IconButton,Inline,ItemIdentity,Notice,Page,PageHeader,Panel,PatternCard,SearchField,
   5 |  SegmentedControl,SelectField,SettingRow,SplitView,Stack,SwatchGrid,TabBar,Text,TextArea,TextField,
   6 |  ThemeProvider,Toggle,Toolbar,uiVersion,useTheme,
   7 |  type ButtonVariant,type Column,type NavigationItem,type ThemeMode,
   8 | } from '@mono-ui/core';
   9 | import {decodeRecords,filterRecords,validateName,type ProjectRecord} from './model.mjs';
  10 | 
  11 | type View='projects'|'components'|'templates'|'versions'|'settings';
  12 | const statusLabel={active:'进行中',draft:'草稿',archived:'已归档'} as const;
  13 | const statusTone={active:'positive',draft:'neutral',archived:'neutral'} as const;
  14 | const read=(key:string)=>{try{return localStorage.getItem(key);}catch{return null;}};
  15 | const write=(key:string,value:unknown)=>{try{localStorage.setItem(key,JSON.stringify(value));return true;}catch{return false;}};
  16 | function loadPreferences(){try{const v=JSON.parse(read('mono-preferences')??'{}');return {workspace:typeof v.workspace==='string'?v.workspace:'个人工作区',compact:!!v.compact,showVersion:v.showVersion!==false};}catch{return {workspace:'个人工作区',compact:false,showVersion:true};}}
  17 | export function App(){return <ThemeProvider><Workbench/></ThemeProvider>;}
  18 | function Workbench(){
  19 |  const [view,setView]=useState<View>('projects');
  20 |  const [records,setRecords]=useState<ProjectRecord[]>(()=>decodeRecords(read('mono-records-v1')));
  21 |  const [query,setQuery]=useState(''),[status,setStatus]=useState('all'),[kind,setKind]=useState('all');
  22 |  const [selected,setSelected]=useState<string|null>(null),[createOpen,setCreateOpen]=useState(false),[deleteTarget,setDeleteTarget]=useState<ProjectRecord|null>(null);
  23 |  const [notice,setNotice]=useState(''),[failed,setFailed]=useState(false),[preferences,setPreferences]=useState(loadPreferences);
  24 |  const selectedRecord=records.find(x=>x.id===selected);
  25 |  const nav:NavigationItem[]=[{id:'projects',label:'所有项目',icon:'grid',count:records.length},{id:'components',label:'组件实验室',icon:'layers'},{id:'templates',label:'界面模板',icon:'layout'},{id:'versions',label:'版本与交接',icon:'code'},{id:'settings',label:'设置',icon:'settings'}];
  26 |  const navigate=(id:string)=>{setView(id as View);setNotice('');};
  27 |  const feedback=(message:string,isError=false)=>{setNotice(message);setFailed(isError);};
  28 |  useEffect(()=>{document.documentElement.dataset.density=preferences.compact?'compact':'comfortable';},[preferences.compact]);
  29 |  useEffect(()=>{const listener=(event:KeyboardEvent)=>{if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='k'&&!document.querySelector('dialog[open]')){event.preventDefault();setView('projects');setTimeout(()=>document.querySelector<HTMLInputElement>('input[type="search"]')?.focus(),0);}};window.addEventListener('keydown',listener);return()=>window.removeEventListener('keydown',listener);},[]);
  30 |  const persist=(next:ProjectRecord[])=>{setRecords(next);const saved=write('mono-records-v1',next);feedback(saved?'已保存到此设备的本地示例数据。':'当前环境无法保存到本地；本次会话内仍可继续使用。',!saved);};
  31 |  const tableColumns:Column<ProjectRecord>[]=[
  32 |   {key:'name',heading:'项目名称',cell:row=><ItemIdentity title={row.name} description={row.description} icon={row.kind==='组件库'?'layers':'folder'} onOpen={()=>setSelected(row.id)}/>},
  33 |   {key:'status',heading:'状态',cell:row=><Badge tone={statusTone[row.status]}>{statusLabel[row.status]}</Badge>},
  34 |   ...(!selectedRecord?[{key:'kind',heading:'类型',cell:(row:ProjectRecord)=><Text size="small" tone="secondary">{row.kind}</Text>}]:[]),
  35 |   ...(preferences.showVersion&&!selectedRecord?[{key:'version',heading:'UI 版本',cell:(row:ProjectRecord)=><Badge>v{row.version}</Badge>}]:[]),
  36 |   ...(!selectedRecord?[{key:'updated',heading:'更新日期',cell:(row:ProjectRecord)=><Text size="small" tone="muted">{row.updated.replaceAll('-','.')}</Text>}]:[]),
  37 |   {key:'actions',heading:'操作',align:'right',cell:row=><IconButton label={`查看 ${row.name}`} icon="arrow" size="sm" onClick={()=>setSelected(row.id)}/>},
  38 |  ];
  39 |  const visible=filterRecords(records,query,status,kind);
  40 |  const list=<DataTable rows={visible} columns={tableColumns} getKey={row=>row.id} empty={<EmptyState icon="search" title={query||status!=='all'||kind!=='all'?'没有找到匹配项目':'从你的第一个项目开始'} description="尝试调整筛选条件，或创建一个新的本地示例项目。" action={<ActionButton action="create" onClick={()=>setCreateOpen(true)}/>}/>}/>;
  41 |  return <AppShell brandCaption="UI STUDIO" workspaceDescription="本地界面实验室" sidebarNote={{title:'同一组件，每处一致。',description:'在真实界面中打磨你的设计。'}} footerStart={<Text size="small" tone="muted">组件源码联动 · 本地示例数据</Text>} footerEnd={<Text size="small" tone="muted">视觉草案 · 待你确认</Text>} items={nav} activeId={view} onNavigate={navigate} workspace={preferences.workspace} headerExtra={<Badge>{'__TAURI_INTERNALS__' in window?'桌面运行':'浏览器预览'}</Badge>}>
  42 |   {view==='projects'&&<Page><PageHeader eyebrow="YOUR WORKSPACE" title="所有项目" description="把想法变成界面。从同一套组件开始。" actions={<ActionButton action="create" onClick={()=>setCreateOpen(true)}/>}/>
  43 |   <TabBar label="项目状态" value={status} onValueChange={setStatus} items={[{value:'all',label:'全部项目',count:records.length},{value:'active',label:'进行中',count:records.filter(x=>x.status==='active').length},{value:'draft',label:'草稿',count:records.filter(x=>x.status==='draft').length},{value:'archived',label:'已归档'}]}/>
  44 |   <Toolbar trailing={<Inline gap={3}><Text size="small" tone="muted">{visible.length} 个项目</Text><Badge>Ctrl K</Badge></Inline>}><SearchField value={query} onValueChange={setQuery}/><SelectField label="项目类型" hideLabel value={kind} onValueChange={setKind} options={[{value:'all',label:'所有类型'},...['桌面应用','效率工具','组件库','项目模板'].map(x=>({value:x,label:x}))]}/></Toolbar>
  45 |   <Stack gap={4}>{notice&&<Notice tone={failed?'danger':'positive'}>{notice}</Notice>}
  46 |   {selectedRecord?<SplitView detail={<Stack gap={4}><DetailHeader title={selectedRecord.name} subtitle={selectedRecord.description||'暂无描述'} onClose={()=>setSelected(null)}/><Badge tone={statusTone[selectedRecord.status]}>{statusLabel[selectedRecord.status]}</Badge><Divider/><DetailList items={[{label:'项目类型',value:selectedRecord.kind},{label:'依赖版本',value:`@mono-ui/core ${selectedRecord.version}`},{label:'更新日期',value:selectedRecord.updated}]}/><Text size="small" tone="muted">这是用于验证布局的示例记录，不会创建电脑上的项目文件。</Text><ActionButton action="delete" label="删除项目" onClick={()=>setDeleteTarget(selectedRecord)}/></Stack>}>{list}</SplitView>:list}
  47 |   <Inline justify="between"><Text size="small" tone="muted">示例内容保存在当前设备，不连接任何云服务。</Text><Button variant="ghost" size="sm" icon="layers" onClick={()=>navigate('components')}>查看共享组件</Button></Inline></Stack></Page>}
  48 |   {view==='components'&&<ComponentsPage openDialog={()=>setCreateOpen(true)} feedback={feedback} notice={notice}/>}
  49 |   {view==='templates'&&<Page><PageHeader eyebrow="PAGE PATTERNS" title="界面模板" description="不是重新搭一遍组件，而是复用已经打磨过的页面结构。"/><Stack gap={6}><CardGrid>
  50 |    <PatternCard title="列表 / 详情" description="搜索、筛选与侧栏详情。适合文件、任务和内容管理。" kind="list" onOpen={()=>{setSelected(records[0]?.id??null);navigate('projects');}}/>
  51 |    <PatternCard title="设置页面" description="分组表单、明暗主题与统一保存操作。" kind="settings" onOpen={()=>navigate('settings')}/>
  52 |    <PatternCard title="操作弹窗" description="明确的输入、即时校验与一致的确认操作。" kind="dialog" onOpen={()=>setCreateOpen(true)}/>
  53 |   </CardGrid><Panel title="让页面反过来完善组件" description="先在实际页面中验证，再把有共性的改进沉淀为组件接口。"><Inline gap={4}><Icon name="layers" size={24}/><Text tone="secondary">组件实验室、页面模板和业务界面，引用的是同一个 @mono-ui/core。</Text></Inline></Panel><Notice>模板缩略图是结构示意；点击后打开真实可操作的页面。视觉基准尚待你的确认。</Notice></Stack></Page>}
  54 |   {view==='settings'&&<SettingsPage value={preferences} onSave={value=>{setPreferences(value);const ok=write('mono-preferences',value);feedback(ok?'设置已保存，所有页面已应用。':'设置已应用，但本地保存失败。',!ok);}} notice={notice} failed={failed}/>}
  55 |   {view==='versions'&&<Page narrow><PageHeader eyebrow="DEPENDENCY CONTRACT" title="版本与交接" description="开发时联动，发布时固定，升级时可检查、可回退。"/><Stack gap={6}>
  56 |   <Panel title="当前运行方式"><DetailList items={[{label:'组件库',value:<Badge>@mono-ui/core v{uiVersion}</Badge>},{label:'调试台依赖',value:'开发源码（Vite alias）'},{label:'视觉状态',value:<Badge>草案 · 未经用户确认</Badge>},{label:'Windows 构建',value:'需在你的 Windows 环境验证'}]}/></Panel>
  57 |   <Panel title="创建固定版本的业务项目" description="以下命令在工程根目录运行。本界面不执行系统命令。"><CodeBlock>{`npm run ui:release\nnpm run app:create -- my-desktop-app\n# 新项目引用本地不可变 .tgz，不复制组件源码`}</CodeBlock></Panel>
  58 |   <Panel title="升级与回退" description="升级脚本先给出计划，显式 --apply 才修改依赖。"><CodeBlock>{`npm run app:upgrade -- ./projects/my-desktop-app ./releases/mono-ui-core-0.1.1.tgz\n# 检查计划后加 --apply；回退使用已保留的旧版本包\n# 改依赖后重新安装、检查页面并构建应用`}</CodeBlock></Panel>
  59 |   <Notice>这里的版本记录用于说明流程；发布命令才会实际构建组件包并计算校验值。升级不意味着已安装的软件会自动更新。</Notice>
  60 |   </Stack></Page>}
  61 |   <CreateProjectDialog open={createOpen} onOpenChange={setCreateOpen} records={records} onCreate={record=>{persist([record,...records]);setQuery('');setStatus('all');setKind('all');setView('projects');}}/>
  62 |   <Dialog open={!!deleteTarget} onOpenChange={open=>{if(!open)setDeleteTarget(null);}} title="删除这个项目？" description="这会删除本地示例记录，不会删除任何电脑文件。" footer={<><ActionButton action="cancel" onClick={()=>setDeleteTarget(null)}/><ActionButton action="delete" label="确认删除" onClick={()=>{if(deleteTarget){persist(records.filter(x=>x.id!==deleteTarget.id));if(selected===deleteTarget.id)setSelected(null);}setDeleteTarget(null);}}/></>}><Text>“{deleteTarget?.name}”将从列表中移除。此操作无法在界面中撤销。</Text></Dialog>
  63 |  </AppShell>;
  64 | }
  65 | 
  66 | function CreateProjectDialog({open,onOpenChange,records,onCreate}:{open:boolean;onOpenChange:(value:boolean)=>void;records:ProjectRecord[];onCreate:(row:ProjectRecord)=>void}){
  67 |  const [name,setName]=useState(''),[description,setDescription]=useState(''),[kind,setKind]=useState('桌面应用'),[error,setError]=useState('');
  68 |  useEffect(()=>{if(open){setName('');setDescription('');setKind('桌面应用');setError('');}},[open]);
  69 |  const submit=(event:React.FormEvent)=>{event.preventDefault();const problem=validateName(name,records);if(problem){setError(problem);return;}onCreate({id:globalThis.crypto?.randomUUID?.()??`local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`,name:name.trim(),description:description.trim(),kind,status:'draft',updated:new Date().toISOString().slice(0,10),version:uiVersion});onOpenChange(false);};
  70 |  return <Dialog open={open} onOpenChange={onOpenChange} title="新建项目" description="先建立一条示例记录，看看你的内容在模板中的效果。" footer={<><ActionButton action="cancel" onClick={()=>onOpenChange(false)}/><ActionButton action="create" type="submit" form="create-project-form"/></>}>
  71 |  <form id="create-project-form" onSubmit={submit} noValidate><Stack gap={5}><TextField label="项目名称" placeholder="例如：我的桌面工具" value={name} maxLength={40} autoFocus required error={error} onChange={e=>{setName(e.target.value);setError('');}}/><SelectField label="项目类型" value={kind} onValueChange={setKind} options={['桌面应用','效率工具','组件库','项目模板'].map(x=>({value:x,label:x}))}/><TextArea label="描述（可选）" value={description} maxLength={200} placeholder="用一句话说明这个项目…" onChange={e=>setDescription(e.target.value)}/></Stack></form>
  72 |  </Dialog>;
  73 | }
  74 | 
  75 | function SettingsPage({value,onSave,notice,failed}:{value:ReturnType<typeof loadPreferences>;onSave:(v:ReturnType<typeof loadPreferences>)=>void;notice:string;failed:boolean}){
  76 |  const [draft,setDraft]=useState(value),[error,setError]=useState('');const {mode,setMode}=useTheme();
  77 |  const submit=(e:React.FormEvent)=>{e.preventDefault();if(!draft.workspace.trim()){setError('请输入工作区名称。');return;}setError('');onSave({...draft,workspace:draft.workspace.trim()});};
  78 |  return <Page narrow><PageHeader eyebrow="PREFERENCES" title="设置" description="让界面适合你的工作方式。" actions={<ActionButton action="save" type="submit" form="settings-form"/>}/><form id="settings-form" onSubmit={submit} noValidate><Stack gap={6}>
  79 |  {notice&&<Notice tone={failed?'danger':'positive'}>{notice}</Notice>}
  80 |  <Panel title="工作区" description="这些设置仅保存在当前设备。"><TextField label="工作区名称" value={draft.workspace} maxLength={30} error={error} onChange={e=>setDraft({...draft,workspace:e.target.value})} description="将显示在所有页面的侧边栏中。"/></Panel>
  81 |  <Panel title="外观" description="同一套组件，在明亮与黑夜模式下保持一致的层级。"><SettingRow label="界面主题" description="立即预览，无需保存。"><SegmentedControl<ThemeMode> label="界面主题" value={mode} onValueChange={setMode} options={[{value:'light',label:'明亮',icon:'sun'},{value:'dark',label:'黑夜',icon:'moon'},{value:'system',label:'系统',icon:'monitor'}]}/></SettingRow><SettingRow label="紧凑列表" description="减小列表行高，在同一窗口中显示更多内容。"><Toggle label="紧凑列表" checked={draft.compact} onCheckedChange={v=>setDraft({...draft,compact:v})}/></SettingRow><SettingRow label="显示 UI 版本" description="在项目列表中显示每条示例记录的依赖版本。"><Toggle label="显示 UI 版本" checked={draft.showVersion} onCheckedChange={v=>setDraft({...draft,showVersion:v})}/></SettingRow></Panel>
  82 |  <Inline justify="between"><Text size="small" tone="muted">列表选项在保存后应用。主题始终即时预览。</Text><ActionButton action="save" type="submit"/></Inline></Stack></form></Page>;
  83 | }
  84 | 
  85 | function ComponentsPage({openDialog,feedback,notice}:{openDialog:()=>void;feedback:(text:string)=>void;notice:string}){
  86 |  const [label,setLabel]=useState('继续'),[variant,setVariant]=useState<ButtonVariant>('primary'),[disabled,setDisabled]=useState(false),[loading,setLoading]=useState(false);
  87 |  return <Page><PageHeader eyebrow="COMPONENT PLAYGROUND" title="组件实验室" description="调整参数，即时预览。所有页面都使用这里的同一份实现。" actions={<Badge>源码联动</Badge>}/><Stack gap={6}>
  88 |  {notice&&<Notice>{notice}</Notice>}
  89 |  <Panel title="Button / 通用按钮" description="用于普通交互；新建、保存、删除等业务动作统一通过 ActionButton。"><Stack gap={6}>
  90 |  <Inline gap={4} wrap><TextField label="文字" value={label} onChange={e=>setLabel(e.target.value)}/><SelectField label="外观" value={variant} onValueChange={v=>setVariant(v as ButtonVariant)} options={[{value:'primary',label:'主要操作'},{value:'secondary',label:'次要操作'},{value:'ghost',label:'轻量操作'},{value:'danger',label:'危险操作'}]}/><Inline><Text>禁用</Text><Toggle label="禁用按钮" checked={disabled} onCheckedChange={setDisabled}/></Inline><Inline><Text>加载中</Text><Toggle label="按钮加载中" checked={loading} onCheckedChange={setLoading}/></Inline></Inline>
  91 |  <Divider/><Inline gap={4}><Button variant={variant} disabled={disabled} loading={loading} onClick={()=>feedback('预览按钮已触发；调用方负责业务逻辑。')}>{label||'按钮'}</Button><Button variant={variant} size="sm" disabled={disabled} loading={loading} onClick={()=>feedback('小尺寸按钮已触发。')}>{label||'按钮'}</Button><Text tone="muted" size="small">md / sm · 同一组件</Text></Inline>
  92 |  <CodeBlock>{`<Button variant="${variant}" disabled={${disabled}} loading={${loading}}>\n  ${label||'按钮'}\n</Button>`}</CodeBlock></Stack></Panel>
  93 |  <Panel title="ActionButton / 语义操作" description="操作类型控制默认图标、外观和标签；页面只传状态、文字与回调。"><Inline gap={3} wrap><ActionButton action="create" onClick={openDialog}/><ActionButton action="save" onClick={()=>feedback('保存操作示例：这里不修改任何业务数据。')}/><ActionButton action="cancel" onClick={()=>feedback('取消操作示例。')}/><ActionButton action="delete" onClick={()=>feedback('删除操作示例：实际删除需要确认弹窗。')}/><ActionButton action="save" loading/><ActionButton action="create" disabled/></Inline></Panel>
  94 |  <Panel title="语义配色" description="组件引用含义，而不是在页面中重复填写颜色。"><SwatchGrid items={[{name:'画布',token:'bg'},{name:'表面',token:'surface'},{name:'弱背景',token:'subtle'},{name:'分隔线',token:'border'},{name:'主要文字',token:'text'},{name:'辅助文字',token:'secondary'},{name:'主要操作',token:'primary'},{name:'成功状态',token:'positive'}]}/></Panel>
  95 |  <Panel title="状态与反馈"><Inline gap={3} wrap><Badge>草稿</Badge><Badge tone="positive">进行中</Badge><Badge tone="accent">新能力</Badge><Badge tone="danger">需要处理</Badge><Button icon="layout" onClick={openDialog}>预览操作弹窗</Button></Inline></Panel>
  96 |  </Stack></Page>;
  97 | }
```

## tests/e2e/workbench.spec.ts

SHA-256: `f9127b074f2ec3cd41447b45500155c0cbf2e118a2e2b842df1a1ae5bbba2b59`

```text
   1 | import {test,expect} from '@playwright/test';
   2 | test.beforeEach(async({page})=>{await page.goto('/');});
   3 | test('search, filtering and same-layout dark theme',async({page})=>{
   4 |  await expect(page.locator('tbody tr')).toHaveCount(7);
   5 |  await page.getByRole('searchbox',{name:'搜索项目'}).fill('文件');await expect(page.locator('tbody tr')).toHaveCount(1);
   6 |  await page.getByRole('button',{name:'切换深色模式'}).click();await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
   7 | });
   8 | test('create validation and persistent sample record',async({page})=>{
   9 |  await page.getByRole('button',{name:'新建项目',exact:true}).click();const dialog=page.getByRole('dialog');
  10 |  await dialog.getByRole('button',{name:'新建项目',exact:true}).click();await expect(dialog.getByText('请输入项目名称。')).toBeVisible();
  11 |  await dialog.getByLabel('项目名称',{exact:true}).fill('测试项目');await dialog.getByRole('button',{name:'新建项目',exact:true}).click();await expect(page.locator('tbody tr')).toHaveCount(8);
  12 |  await page.reload();await expect(page.getByRole('button',{name:'测试项目',exact:true})).toBeVisible();
  13 | });
  14 | test('Escape closes modal and focus stays in the dialog',async({page})=>{
  15 |  const trigger=page.getByRole('button',{name:'新建项目',exact:true});await trigger.click();
  16 |  await expect(page.getByRole('dialog').getByLabel('项目名称',{exact:true})).toBeFocused();
  17 |  for(let i=0;i<12;i++){await page.keyboard.press('Tab');expect(await page.evaluate(()=>document.querySelector('dialog[open]')?.contains(document.activeElement))).toBe(true);}
  18 |  await page.keyboard.press('Escape');await expect(page.getByRole('dialog')).not.toBeVisible();await expect(trigger).toBeFocused();
  19 |  await trigger.click();await expect(page.getByRole('dialog').getByLabel('项目名称',{exact:true})).toBeFocused();
  20 |  await page.keyboard.press('Escape');await expect(trigger).toBeFocused();
  21 | });
  22 | test('all controls use the canonical Button implementation',async({page})=>{
  23 |  expect(await page.locator('button').evaluateAll(buttons=>buttons.every(button=>button.classList.contains('ui-button')))).toBe(true);
  24 | });
  25 | test('settings persist and affect other screens',async({page})=>{
  26 |  await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'设置',exact:true}).click();
  27 |  await page.getByLabel('工作区名称').fill('我的工作区');await page.getByRole('switch',{name:'紧凑列表'}).check();await page.getByRole('button',{name:'保存更改',exact:true}).first().click();
  28 |  await page.reload();await expect(page.getByText('我的工作区',{exact:true})).toBeVisible();await expect(page.locator('html')).toHaveAttribute('data-density','compact');
  29 | });
  30 | test('no document overflow at the desktop minimum width',async({page})=>{
  31 |  await page.setViewportSize({width:960,height:720});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  32 | });
  33 | test('long workspace names stay inside the sidebar in both themes',async({page})=>{
  34 |  await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'设置',exact:true}).click();
  35 |  await page.getByLabel('工作区名称').fill('W'.repeat(30));await page.getByRole('button',{name:'保存更改',exact:true}).first().click();
  36 |  for(const theme of ['light','dark']){
  37 |   if(theme==='dark')await page.getByRole('button',{name:'切换深色模式'}).click();
  38 |   expect(await page.locator('.ui-workspace').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  39 |  }
  40 | });
  41 | test('long project names and descriptions stay inside the detail panel',async({page})=>{
  42 |  const name='W'.repeat(40),description='W'.repeat(200);
  43 |  await page.getByRole('button',{name:'新建项目',exact:true}).click();const dialog=page.getByRole('dialog');
  44 |  await dialog.getByLabel('项目名称',{exact:true}).fill(name);await dialog.getByLabel('描述（可选）').fill(description);
  45 |  await dialog.getByRole('button',{name:'新建项目',exact:true}).click();await page.getByRole('button',{name,exact:true}).click();
  46 |  for(const theme of ['light','dark']){
  47 |   if(theme==='dark')await page.getByRole('button',{name:'切换深色模式'}).click();
  48 |   expect(await page.locator('.ui-detail').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  49 |   expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  50 |  }
  51 | });
```

## scripts/check-ui.mjs

SHA-256: `6f2c1d2ea2e35791390e4a46880de08e18cdc607acb12e6583d3c352e655cb4c`

```text
   1 | import fs from 'node:fs/promises';import path from 'node:path';import ts from 'typescript';import {root} from './lib.mjs';
   2 | const findings=[];
   3 | async function walk(dir){let list;try{list=await fs.readdir(dir,{withFileTypes:true});}catch{return [];}const result=[];for(const e of list){if(['node_modules','dist','src-tauri'].includes(e.name))continue;const file=path.join(dir,e.name);if(e.isDirectory())result.push(...await walk(file));else if(/\.tsx$/.test(e.name))result.push(file);}return result;}
   4 | const locations=[path.join(root,'src'),path.join(root,'apps'),path.join(root,'templates/desktop/src')];
   5 | for(const location of locations)for(const file of await walk(location)){
   6 |  const text=await fs.readFile(file,'utf8'),source=ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),managed=new Set();
   7 |  const report=(node,message)=>{const {line}=source.getLineAndCharacterOfPosition(node.getStart());findings.push(`${path.relative(root,file)}:${line+1} ${message}`);};
   8 |  for(const statement of source.statements)if(ts.isImportDeclaration(statement)&&ts.isStringLiteral(statement.moduleSpecifier)){
   9 |   const id=statement.moduleSpecifier.text;
  10 |   if(id==='@mono-ui/core'&&statement.importClause?.namedBindings&&ts.isNamedImports(statement.importClause.namedBindings))for(const el of statement.importClause.namedBindings.elements)managed.add(el.name.text);
  11 |   if(/packages\/(core|ui)\/src|@mono-ui\/core\/(src|dist)\/.+\.(t|j)sx?$/.test(id))report(statement,'Import the public @mono-ui/core API, not component source internals.');
  12 |  }
  13 |  function visit(node){
  14 |   if(ts.isJsxOpeningElement(node)||ts.isJsxSelfClosingElement(node)){
  15 |    const tag=node.tagName.getText(source);
  16 |    if(['button','input','textarea','select','dialog'].includes(tag))report(node,`Raw <${tag}> duplicates a managed primitive; compose the shared component or extend it.`);
  17 |    for(const a of node.attributes.properties)if(ts.isJsxAttribute(a)){
  18 |     const name=a.name.getText(source);
  19 |     if(managed.has(tag)&&['className','style'].includes(name))report(a,'A shared component is being visually overridden; prefer a semantic prop or shared variant.');
  20 |     if(name==='role'&&a.initializer&&ts.isStringLiteral(a.initializer)&&a.initializer.text==='button'&&!managed.has(tag))report(a,'A custom button role bypasses the shared Button implementation.');
  21 |    }
  22 |   }
  23 |   ts.forEachChild(node,visit);
  24 |  }
  25 |  visit(source);
  26 | }
  27 | if(findings.length){console.log(findings.join('\n'));console.log(`\n${findings.length} ownership/duplication finding(s). Fix locally or explain a precise exception; do not stop unrelated work.`);if(process.argv.includes('--strict'))process.exitCode=1;}
  28 | else console.log('UI ownership check passed: no authored raw controls, deep source imports or visual overrides found in scanned pages.');
  29 | console.log('This AST check cannot prove semantic sameness or visual quality. It does not evaluate aesthetic changes.');
```

## apps/ui-lab/src-tauri/tauri.conf.json

SHA-256: `808e90e544cdf6947c3ab192e1842f704960f70aacbafe496698ce6c8f12e2b1`

```text
   1 | {
   2 |   "$schema": "https://schema.tauri.app/config/2",
   3 |   "productName": "Mono UI Studio",
   4 |   "version": "0.1.0",
   5 |   "identifier": "com.example.monoui.studio",
   6 |   "build": {
   7 |     "beforeDevCommand": "npm run dev",
   8 |     "devUrl": "http://127.0.0.1:5173",
   9 |     "beforeBuildCommand": "npm run build",
  10 |     "frontendDist": "../dist"
  11 |   },
  12 |   "app": {
  13 |     "windows": [
  14 |       {
  15 |         "label": "main",
  16 |         "title": "Mono · UI Studio",
  17 |         "width": 1280,
  18 |         "height": 880,
  19 |         "minWidth": 960,
  20 |         "minHeight": 680,
  21 |         "resizable": true,
  22 |         "decorations": true
  23 |       }
  24 |     ],
  25 |     "security": {
  26 |       "csp": "default-src 'self'; style-src 'self'; img-src 'self' data:; connect-src ipc: http://ipc.localhost",
  27 |       "devCsp": "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src ipc: http://ipc.localhost http://127.0.0.1:5173 ws://127.0.0.1:5173"
  28 |     }
  29 |   },
  30 |   "bundle": {
  31 |     "active": true,
  32 |     "targets": [
  33 |       "nsis"
  34 |     ],
  35 |     "icon": [
  36 |       "icons/32x32.png",
  37 |       "icons/128x128.png",
  38 |       "icons/icon.ico"
  39 |     ]
  40 |   }
  41 | }
```

