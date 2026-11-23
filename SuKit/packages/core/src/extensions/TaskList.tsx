import React,{useEffect,useId,useLayoutEffect,useRef} from 'react';
import {ActionButton,Button,Notice,Text} from '../components.js';
import {retainInputModality} from '../input-modality.js';
import {Progress} from './Progress.js';
import {Spinner} from './Spinner.js';

export type TaskStatus='queued'|'running'|'succeeded'|'failed'|'cancelled';
export type TaskAction='cancel'|'retry'|'view';
export interface TaskListItem {
 id:string;
 title:string;
 status:TaskStatus;
 description?:string;
 progress?:{value:number|null;max?:number};
 error?:string;
 actions?:readonly TaskAction[];
 disabled?:boolean;
 pendingAction?:'cancel'|'retry'|null;
}
export interface TaskListProps {
 label:string;
 tasks:readonly TaskListItem[];
 onAction?:(taskId:string,action:TaskAction)=>void;
 emptyMessage?:string;
}
const statusLabels:Record<TaskStatus,string>={queued:'等待中',running:'进行中',succeeded:'已完成',failed:'失败',cancelled:'已取消'};
function allowed(task:TaskListItem,action:TaskAction){
 return action==='view'||(action==='cancel'?(task.status==='queued'||task.status==='running'):(task.status==='failed'||task.status==='cancelled'));
}
function validIds(tasks:readonly TaskListItem[]){
 const seen=new Set<string>();
 return tasks.every(task=>{
  if(typeof task.id!=='string'||task.id.length===0||seen.has(task.id))return false;
  seen.add(task.id);return true;
 });
}
interface FocusProps {root:React.RefObject<HTMLDivElement|null>;ids:readonly string[];children:React.ReactNode}
interface FocusSnapshot {active:HTMLElement;document:Document;id:string;action:boolean;ids:readonly string[];focusEpoch:number}
/** Capture ownership before React disables or removes the focused native button. */
class TaskFocusBoundary extends React.Component<FocusProps,Record<string,never>,FocusSnapshot|null> {
 state:Record<string,never>={};
 private focusEpoch=0;
 private document:Document|undefined;
 private trackFocus=()=>{this.focusEpoch++;};
 componentDidMount(){this.document=this.props.root.current?.ownerDocument;this.document?.addEventListener('focusin',this.trackFocus);}
 componentWillUnmount(){this.document?.removeEventListener('focusin',this.trackFocus);}
 getSnapshotBeforeUpdate(previous:FocusProps):FocusSnapshot|null {
  const root=this.props.root.current,document=root?.ownerDocument,active=document?.activeElement;
  if(!root||!document||!active||!root.contains(active))return null;
  const row=active.closest<HTMLElement>('[data-task-id]');
  if(!row||!root.contains(row))return null;
  const action=active.hasAttribute('data-task-action');
  if(active!==row&&!action)return null;
  return {active:active as HTMLElement,document,id:row.dataset.taskId!,action,ids:previous.ids,focusEpoch:this.focusEpoch};
 }
 componentDidUpdate(_previous:FocusProps,_state:Record<string,never>,snapshot:FocusSnapshot|null){
  if(!snapshot||snapshot.focusEpoch!==this.focusEpoch)return;
  const root=this.props.root.current;if(!root)return;
  const current=snapshot.document.activeElement;
  if(current&&current!==snapshot.active&&current!==snapshot.document.body&&current!==snapshot.document.documentElement)return;
  const survives=this.props.ids.includes(snapshot.id);
  if(survives&&(!snapshot.action||(snapshot.active.isConnected&&!(snapshot.active as HTMLButtonElement).disabled)))return;
  let targetId=survives?snapshot.id:undefined;
  if(targetId===undefined){
   const position=snapshot.ids.indexOf(snapshot.id),ids=new Set(this.props.ids);
   targetId=snapshot.ids.slice(position+1).find(id=>ids.has(id))??snapshot.ids.slice(0,position).reverse().find(id=>ids.has(id))??this.props.ids[0];
  }
  const target=targetId===undefined?root.querySelector<HTMLElement>('[data-task-empty]'):Array.from(root.querySelectorAll<HTMLElement>('[data-task-id]')).find(row=>row.dataset.taskId===targetId);
  if(target?.isConnected&&!target.closest('[hidden],[inert]'))target.focus({preventScroll:true});
 }
 render(){return this.props.children;}
}
/** Controlled task snapshots. Execution, request locks and attempt identities belong to the caller. */
export function TaskList({label,tasks,onAction,emptyMessage='暂无任务'}:TaskListProps){
 useLayoutEffect(()=>(typeof document!=='undefined'?retainInputModality(document):undefined),[]);
 const root=useRef<HTMLDivElement>(null),instance=useId(),invalid=!validIds(tasks),diagnostic=useRef(false);
 useEffect(()=>{
  if(invalid&&!diagnostic.current)console.warn('TaskList：任务数据无效，列表内 ID 必须是唯一的非空字符串。');
  diagnostic.current=invalid;
 },[invalid]);
 const ids=invalid?[]:tasks.map(task=>task.id);
 return <TaskFocusBoundary root={root} ids={ids}><div ref={root} className="ui-task-list">
  {invalid?<div data-task-empty tabIndex={-1} role="group" aria-label={`${label}：数据无效`} className="ui-task-empty"><Notice tone="danger" announce={false} title="任务数据无效">任务 ID 必须唯一且非空。请修正数据后重试。</Notice></div>:
   !tasks.length?<div data-task-empty tabIndex={-1} role="group" aria-label={label} className="ui-task-empty"><Text tone="secondary">{emptyMessage}</Text></div>:
   <ul aria-label={label} className="ui-task-items">{tasks.map(task=>{
    const titleId=`${instance}-task-${Array.from({length:task.id.length},(_,i)=>task.id.charCodeAt(i).toString(16)).join('-')}`;
    const active=task.status==='queued'||task.status==='running';
    const known=typeof task.progress?.value==='number'&&Number.isFinite(task.progress.value);
    const actions=onAction?(['cancel','retry','view'] as const).filter(action=>task.actions?.includes(action)&&allowed(task,action)):[];
    const request=(action:TaskAction)=>{if(!task.disabled&&(!task.pendingAction||action==='view')&&allowed(task,action)&&task.actions?.includes(action))onAction?.(task.id,action);};
    return <li key={task.id} data-task-id={task.id} data-task-status={task.status} tabIndex={-1} aria-labelledby={titleId} className="ui-task-item">
     <div className="ui-task-heading"><strong id={titleId} className="ui-task-title">{task.title}</strong><span className="ui-task-status">{task.status==='running'&&<Spinner decorative size="sm"/>}{statusLabels[task.status]}</span></div>
     {task.description&&<Text as="p" tone="secondary" size="small">{task.description}</Text>}
     {active||known?<Progress label={`${task.title}进度`} value={task.progress?.value??null} max={task.progress?.max}/>:<Text tone="secondary" size="small">最后进度未知，任务已结束</Text>}
     {task.error&&<Notice tone="danger" announce={false} title="任务错误">{task.error}</Notice>}
     {task.pendingAction&&<Text as="p" tone="secondary" size="small">{task.pendingAction==='cancel'?'取消请求处理中':'重试请求处理中'}</Text>}
     {actions.length>0&&<div className="ui-task-actions">{actions.map(action=>action==='view'?<Button key={action} size="sm" data-task-action={action} disabled={task.disabled} onClick={()=>request(action)}>查看日志</Button>:<ActionButton key={action} size="sm" data-task-action={action} action={action==='cancel'?'cancel':'refresh'} label={action==='cancel'?'取消':'重试'} loading={task.pendingAction===action} disabled={task.disabled||Boolean(task.pendingAction)} onClick={()=>request(action)}/>)}</div>}
    </li>;
   })}</ul>}
 </div></TaskFocusBoundary>;
}
