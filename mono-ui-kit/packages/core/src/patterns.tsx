import React from 'react';
import {Badge,Button,EmptyState,IconButton,Inline,Text,ThemeToggle} from './components.js';
import {Icon,type IconName} from './icons.js';
import {uiVersion} from './version.js';

export interface NavigationItem {id:string;label:string;icon:IconName;count?:number;}
export function AppShell({brand='mono.',brandCaption='WORKSPACE',workspace='个人工作区',workspaceDescription='本地工作区',sidebarNote,footerStart,footerEnd,items,activeId,onNavigate,children,headerExtra}:{brand?:string;brandCaption?:string;workspace?:string;workspaceDescription?:string;sidebarNote?:{title:string;description:string};footerStart?:React.ReactNode;footerEnd?:React.ReactNode;items:ReadonlyArray<NavigationItem>;activeId:string;onNavigate:(id:string)=>void;children:React.ReactNode;headerExtra?:React.ReactNode}){
 const active=items.find(x=>x.id===activeId);
 return <div className="ui-shell">
 <aside className="ui-sidebar"><div className="ui-brand"><span className="ui-brand-mark"><span/><span/></span><strong>{brand}</strong><span className="ui-brand-caption">{brandCaption}</span></div>
 <div className="ui-workspace"><span className="ui-avatar">M</span><span><strong>{workspace}</strong><small>{workspaceDescription}</small></span><Icon name="chevron" size={14}/></div>
 <div className="ui-nav-label">工作空间</div><nav className="ui-nav" aria-label="主导航">{items.map(item=><Button key={item.id} variant="ghost" fullWidth icon={item.icon} aria-current={item.id===activeId?'page':undefined} onClick={()=>onNavigate(item.id)}><span>{item.label}</span>{item.count!==undefined&&<small>{item.count}</small>}</Button>)}</nav>
 <div className="ui-sidebar-bottom">{sidebarNote&&<div className="ui-sidebar-note"><Icon name="layers" size={18}/><strong>{sidebarNote.title}</strong><p>{sidebarNote.description}</p></div>}<div className="ui-sidebar-meta"><Text size="mono" tone="muted">@mono-ui/core</Text><Badge>v{uiVersion}</Badge></div></div></aside>
 <div className="ui-shell-main"><header className="ui-topbar"><Inline gap={3}><Icon name="layout" size={16}/><Text tone="muted">工作区</Text><Text tone="muted">/</Text><Text size="small">{active?.label??'界面'}</Text></Inline><Inline gap={3}>{headerExtra}<ThemeToggle/></Inline></header>
 <main className="ui-main" id="main-content">{children}</main><footer className="ui-shell-status"><Inline gap={2}><span className="ui-status-dot"/>{footerStart??<Text size="small" tone="muted">组件版本 v{uiVersion}</Text>}</Inline>{footerEnd??null}</footer></div></div>;
}
export function PageHeader({eyebrow,title,description,actions}:{eyebrow?:string;title:string;description?:string;actions?:React.ReactNode}){
 return <header className="ui-page-header"><div>{eyebrow&&<div className="ui-eyebrow">{eyebrow}</div>}<h1>{title}</h1>{description&&<p>{description}</p>}</div>{actions&&<div className="ui-page-actions">{actions}</div>}</header>;
}
export function Page({children,narrow=false}:{children:React.ReactNode;narrow?:boolean}){return <div className="ui-page" data-narrow={narrow||undefined}>{children}</div>;}
export function Toolbar({children,trailing}:{children:React.ReactNode;trailing?:React.ReactNode}){return <div className="ui-toolbar"><div className="ui-toolbar-start">{children}</div>{trailing&&<div className="ui-toolbar-end">{trailing}</div>}</div>;}
export interface Column<T>{key:string;heading:string;cell:(row:T)=>React.ReactNode;align?:'left'|'right';}
export function DataTable<T>({rows,columns,getKey,empty}:{rows:ReadonlyArray<T>;columns:ReadonlyArray<Column<T>>;getKey:(row:T)=>string;empty?:React.ReactNode}){
 if(!rows.length)return <div className="ui-table-empty">{empty??<EmptyState title="暂无内容" description="新建第一项内容以开始使用。"/>}</div>;
 return <div className="ui-table-scroll"><table className="ui-table"><thead><tr>{columns.map(c=><th key={c.key} scope="col" data-align={c.align}>{c.heading}</th>)}</tr></thead><tbody>{rows.map(row=><tr key={getKey(row)}>{columns.map(c=><td key={c.key} data-align={c.align}>{c.cell(row)}</td>)}</tr>)}</tbody></table></div>;
}
export function ItemIdentity({title,description,icon='folder',onOpen}:{title:string;description:string;icon?:IconName;onOpen:()=>void}){
 return <div className="ui-item-identity"><span className="ui-item-icon"><Icon name={icon} size={18}/></span><span><Button variant="ghost" onClick={onOpen}>{title}</Button><small>{description}</small></span></div>;
}
export function SplitView({children,detail}:{children:React.ReactNode;detail:React.ReactNode}){return <div className="ui-split"><div className="ui-split-main">{children}</div><aside className="ui-detail">{detail}</aside></div>;}
export function DetailHeader({title,subtitle,onClose}:{title:string;subtitle:string;onClose:()=>void}){return <header className="ui-detail-heading"><div><Text tone="muted" size="small">项目详情</Text><h2>{title}</h2><p>{subtitle}</p></div><IconButton icon="close" label="关闭详情" onClick={onClose}/></header>;}
export function DetailList({items}:{items:ReadonlyArray<{label:string;value:React.ReactNode}>}){return <dl className="ui-detail-list">{items.map(item=><div key={item.label}><dt>{item.label}</dt><dd>{item.value}</dd></div>)}</dl>;}
export function SettingRow({label,description,children}:{label:string;description?:string;children:React.ReactNode}){return <div className="ui-setting-row"><div><strong>{label}</strong>{description&&<p>{description}</p>}</div><div>{children}</div></div>;}
export function CardGrid({children}:{children:React.ReactNode}){return <div className="ui-card-grid">{children}</div>;}
export function PatternCard({title,description,kind,onOpen}:{title:string;description:string;kind:'list'|'settings'|'dialog';onOpen:()=>void}){
 return <article className="ui-pattern-card"><div className="ui-pattern-preview" data-kind={kind} aria-hidden="true"><div className="ui-wire-side"/><div className="ui-wire-content"><div/><div/><div/><div/></div>{kind==='dialog'&&<div className="ui-wire-dialog"><span/><span/><span/></div>}</div><div className="ui-pattern-info"><h3>{title}</h3><p>{description}</p><Button size="sm" variant="ghost" icon="arrow" onClick={onOpen}>查看模板</Button></div></article>;
}
export function CodeBlock({children}:{children:string}){return <pre className="ui-code"><code>{children}</code></pre>;}
export function SwatchGrid({items}:{items:ReadonlyArray<{name:string;token:'bg'|'surface'|'subtle'|'border'|'text'|'secondary'|'primary'|'positive'}>}){
 return <div className="ui-swatch-grid">{items.map(x=><div className="ui-swatch" key={x.token}><span data-swatch={x.token}/><strong>{x.name}</strong><small>--ui-{x.token}</small></div>)}</div>;
}
