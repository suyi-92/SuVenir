import React from 'react';
import {Badge,Button,EmptyState,IconButton,Inline,Text,ThemeToggle} from './components.js';
import {Icon,type IconName} from './icons.js';
import {uiVersion} from './version.js';
import {Checkbox} from './extensions/Checkbox.js';
import {retainScrollAreas,useScrollArea} from './scroll-area.js';

export interface NavigationItem {id:string;label:string;icon:IconName;count?:number;}
export function AppShell({brand='SuKit',brandCaption,workspace='个人工作区',workspaceDescription='本地工作区',sidebarNote,footerStart,footerEnd,items,activeId,onNavigate,children,headerExtra,navigationRef}:{brand?:string;brandCaption?:string;workspace?:string;workspaceDescription?:string;sidebarNote?:{title:string;description:string};footerStart?:React.ReactNode;footerEnd?:React.ReactNode;items:ReadonlyArray<NavigationItem>;activeId:string;onNavigate:(id:string)=>void;children:React.ReactNode;headerExtra?:React.ReactNode;navigationRef?:React.RefObject<HTMLElement|null>}){
 const active=items.find(x=>x.id===activeId);
 const mainScroll=useScrollArea<HTMLElement>(),navScroll=useScrollArea<HTMLElement>(navigationRef);
 return <div className="ui-shell">
 <aside className="ui-sidebar"><div className="ui-brand"><span className="ui-brand-mark" aria-hidden="true"><span/><span/></span><strong>{brand}</strong>{brandCaption&&<span className="ui-brand-caption">{brandCaption}</span>}</div>
 <div className="ui-workspace"><span className="ui-avatar" aria-hidden="true">S</span><span><strong>{workspace}</strong><small>{workspaceDescription}</small></span></div>
 <div className="ui-nav-label">工作空间</div><nav ref={navScroll} className="ui-nav" aria-label="主导航" tabIndex={-1}>{items.map(item=><Button key={item.id} variant="ghost" fullWidth icon={item.icon} aria-current={item.id===activeId?'page':undefined} onClick={()=>onNavigate(item.id)}><span>{item.label}</span>{item.count!==undefined&&<small>{item.count}</small>}</Button>)}</nav>
 <div className="ui-sidebar-bottom">{sidebarNote&&<div className="ui-sidebar-note"><strong>{sidebarNote.title}</strong><p>{sidebarNote.description}</p></div>}<div className="ui-sidebar-meta"><Icon name="layers" size={14}/><Text size="small" tone="muted">SuKit</Text><Text size="mono" tone="muted">v{uiVersion}</Text></div></div></aside>
 <div className="ui-shell-main"><header className="ui-topbar"><Inline gap={3}><Icon name="layout" size={16}/><Text size="small" tone="muted">工作区</Text><span className="ui-breadcrumb-divider" aria-hidden="true">/</span><Text size="small">{active?.label??'界面'}</Text></Inline><Inline gap={3}>{headerExtra}<ThemeToggle/></Inline></header>
 <main ref={mainScroll} className="ui-main" id="main-content">{children}</main>{(footerStart||footerEnd)&&<footer className="ui-shell-status">{footerStart}{footerEnd}</footer>}</div></div>;
}
export function PageHeader({eyebrow,title,description,actions}:{eyebrow?:string;title:string;description?:string;actions?:React.ReactNode}){
 return <header className="ui-page-header"><div>{eyebrow&&<div className="ui-eyebrow">{eyebrow}</div>}<h1>{title}</h1>{description&&<p>{description}</p>}</div>{actions&&<div className="ui-page-actions">{actions}</div>}</header>;
}
export interface PageProps {children:React.ReactNode;narrow?:boolean;fill?:boolean;}
export function Page({children,narrow=false,fill=false}:PageProps){React.useLayoutEffect(()=>retainScrollAreas(document),[]);return <div className="ui-page" data-narrow={narrow||undefined} data-fill={fill||undefined}>{children}</div>;}
export function Toolbar({children,trailing,spacing='default',wrap=false}:{children:React.ReactNode;trailing?:React.ReactNode;spacing?:'default'|'compact'|'none';wrap?:boolean}){return <div className="ui-toolbar" data-spacing={spacing} data-wrap={wrap||undefined}><div className="ui-toolbar-start">{children}</div>{trailing&&<div className="ui-toolbar-end">{trailing}</div>}</div>;}
/** Fixed layout keeps user text inside its own column. The fluid column receives the remainder. */
export interface Column<T>{key:string;heading:string;cell:(row:T)=>React.ReactNode;align?:'left'|'right';width?:number;hideBelow?:'medium'|'small';sortable?:boolean;}
export interface DataTableSort {columnKey:string;direction:'asc'|'desc';}
/** Sort state is owned by the caller; the table never reorders rows. */
export type DataTableSorting = {
 sort:DataTableSort|null;
 onSortChange:(next:DataTableSort|null)=>void;
} | {sort?:undefined;onSortChange?:undefined};
export type DataTableChecking<T> = {
 checkedKeys:ReadonlyArray<string>;
 onCheckedKeysChange:(keys:string[])=>void;
 getRowLabel:(row:T)=>string;
 isRowCheckable?:(row:T)=>boolean;
} | {checkedKeys?:undefined;onCheckedKeysChange?:undefined;getRowLabel?:undefined;isRowCheckable?:undefined};
export type DataTableProps<T> = {
 rows:ReadonlyArray<T>;columns:ReadonlyArray<Column<T>>;getKey:(row:T)=>string;empty?:React.ReactNode;selectedKey?:string|null;caption?:string;
 renderRow?:(row:T,element:React.ReactElement<React.ComponentPropsWithRef<'tr'>>)=>React.ReactElement;
} & DataTableChecking<T> & DataTableSorting;
export function DataTable<T>({rows,columns,getKey,empty,selectedKey,caption='项目列表',checkedKeys,onCheckedKeysChange,getRowLabel,isRowCheckable,renderRow,sort,onSortChange}:DataTableProps<T>){
 const scrollRef=useScrollArea<HTMLDivElement>();
 if(!rows.length)return <div className="ui-table-empty">{empty??<EmptyState title="暂无内容" description="新建第一项内容以开始使用。"/>}</div>;
 const checked=new Set(checkedKeys),eligible=rows.filter(row=>isRowCheckable?.(row)??true).map(getKey),eligibleSet=new Set(eligible);
 const checkedCount=eligible.filter(key=>checked.has(key)).length;
 const allChecked=eligible.length>0&&checkedCount===eligible.length;
 const changeVisible=(next:boolean)=>onCheckedKeysChange?.([...new Set([...(checkedKeys??[]).filter(key=>!eligibleSet.has(key)),...(next?eligible:[])])]);
 return <div ref={scrollRef} className="ui-table-scroll"><table className="ui-table"><caption className="ui-sr-only">{caption}</caption>
  <colgroup>{checkedKeys&&<col className="ui-table-check-column"/>}{columns.map(c=><col key={c.key} data-hide-below={c.hideBelow} style={c.width?{width:c.width}:undefined}/>)}</colgroup>
  <thead><tr>{checkedKeys&&<th scope="col" className="ui-table-check-cell"><Checkbox label="全选当前可选行" hideLabel disabled={!eligible.length} checked={allChecked?true:checkedCount?'indeterminate':false} onCheckedChange={next=>changeVisible(next===true)}/></th>}{columns.map(c=>{
   const sortable=c.sortable&&onSortChange!==undefined;
   const direction=sortable&&sort?.columnKey===c.key?sort.direction:undefined;
   const next:DataTableSort|null=direction==='desc'?null:{columnKey:c.key,direction:direction==='asc'?'desc':'asc'};
   const action=direction==='desc'?'清除排序':direction==='asc'?'降序排序':'升序排序';
   return <th key={c.key} scope="col" data-align={c.align} data-hide-below={c.hideBelow} aria-sort={direction==='asc'?'ascending':direction==='desc'?'descending':undefined}>{sortable
    ?<Button variant="ghost" size="sm" data-ui-table-sort aria-label={`${c.heading}，${action}`} onClick={()=>onSortChange(next)}><span className="ui-table-sort-label">{c.heading}<span className="ui-table-sort-indicator" aria-hidden="true">{direction==='asc'?'↑':direction==='desc'?'↓':'↕'}</span></span></Button>
    :c.heading}</th>;
  })}</tr></thead>
  <tbody>{rows.map(row=>{
   const key=getKey(row);
   const element=<tr data-selected={key===selectedKey||undefined} aria-current={key===selectedKey?'true':undefined}>
    {checkedKeys&&<td className="ui-table-check-cell" onClick={event=>event.stopPropagation()}><Checkbox label={getRowLabel!(row)} hideLabel disabled={!(isRowCheckable?.(row)??true)} checked={checked.has(key)} onCheckedChange={next=>onCheckedKeysChange?.(next===true?[...new Set([...checkedKeys,key])]:checkedKeys.filter(value=>value!==key))}/></td>}
    {columns.map(c=><td key={c.key} data-align={c.align} data-hide-below={c.hideBelow}>{c.cell(row)}</td>)}
   </tr>;
   return <React.Fragment key={key}>{renderRow?renderRow(row,element):element}</React.Fragment>;
  })}</tbody></table></div>;
}
export function ItemIdentity({title,description,icon='folder',onOpen,buttonRef}:{title:string;description:string;icon?:IconName;onOpen:()=>void;buttonRef?:React.Ref<HTMLButtonElement>}){
 return <div className="ui-item-identity"><span className="ui-item-icon" aria-hidden="true"><Icon name={icon} size={18}/></span><span className="ui-item-copy"><Button ref={buttonRef} variant="ghost" treatment="text" onClick={onOpen}>{title}</Button>{description&&<small>{description}</small>}</span></div>;
}
/** Existing inline layout remains available; narrow mode puts the detail first, never below a long list. */
export function SplitView({children,detail}:{children:React.ReactNode;detail:React.ReactNode}){return <div className="ui-split"><div className="ui-split-main">{children}</div><aside className="ui-detail">{detail}</aside></div>;}
export function DetailHeader({title,subtitle,onClose}:{title:string;subtitle:string;onClose:()=>void}){return <header className="ui-detail-heading"><div><Text tone="muted" size="small">项目详情</Text><h2>{title}</h2><p>{subtitle}</p></div><IconButton icon="close" label="关闭详情" onClick={onClose}/></header>;}
export function DetailList({items}:{items:ReadonlyArray<{label:string;value:React.ReactNode}>}){return <dl className="ui-detail-list">{items.map(item=><div key={item.label}><dt>{item.label}</dt><dd>{item.value}</dd></div>)}</dl>;}
export function SettingRow({label,description,children,appearance='row'}:{label:string;description?:string;children:React.ReactNode;appearance?:'row'|'standalone'}){return <div className="ui-setting-row" data-appearance={appearance}><div><strong>{label}</strong>{description&&<p>{description}</p>}</div><div>{children}</div></div>;}
export function CardGrid({children}:{children:React.ReactNode}){return <div className="ui-card-grid">{children}</div>;}
export function PatternCard({title,description,kind,onOpen}:{title:string;description:string;kind:'list'|'settings'|'dialog';onOpen:()=>void}){
 return <article className="ui-pattern-card"><div className="ui-pattern-preview" data-kind={kind} aria-hidden="true"><div className="ui-wire-side"/><div className="ui-wire-content"><div/><div/><div/><div/></div>{kind==='dialog'&&<div className="ui-wire-dialog"><span/><span/><span/></div>}</div><div className="ui-pattern-info"><h3>{title}</h3><p>{description}</p><Button size="sm" variant="ghost" icon="arrow" onClick={onOpen}>查看模板</Button></div></article>;
}
export function CodeBlock({children}:{children:string}){const scrollRef=useScrollArea<HTMLPreElement>();return <pre ref={scrollRef} className="ui-code"><code>{children}</code></pre>;}
export function SwatchGrid({items}:{items:ReadonlyArray<{name:string;token:'bg'|'surface'|'subtle'|'border'|'text'|'secondary'|'primary'|'positive'}>}){
 return <div className="ui-swatch-grid">{items.map(x=><div className="ui-swatch" key={x.token}><span data-swatch={x.token}/><strong>{x.name}</strong><small>--ui-{x.token}</small></div>)}</div>;
}
