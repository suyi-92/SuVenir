import React from 'react';
import {Button,IconButton} from '../components.js';
import {isPointerInteraction,retainInputModality,shouldClearPointerFocus} from '../input-modality.js';
import {Tooltip} from './Tooltip.js';
import {bindScrollArea} from '../scroll-area.js';

export interface LogEntry {
 id:string;
 timestamp:string;
 level:'debug'|'info'|'progress'|'warning'|'error';
 message:string;
}
export interface LogViewProps {
 label:string;
 streamKey:string;
 entries:readonly LogEntry[];
 follow:boolean;
 onFollowChange:(next:boolean)=>void;
 discardedCount?:number;
 emptyMessage?:string;
 density?:'standard'|'compact';
 followControl?:'text'|'icon';
 actions?:React.ReactNode;
 /** Positive finite reading-region height in CSS pixels; otherwise 320. */
 viewportHeight?:number;
}
interface Anchor {id:string;offset:number}
interface Viewport {anchor:Anchor|null;ids:readonly string[];nearBottom:boolean;scrollTop:number}
interface State {readingHold:boolean}
const bottomTolerance=4;
const levelLabel:Record<LogEntry['level'],string>={debug:'调试',info:'信息',progress:'进度',warning:'警告',error:'错误'};
function invalidIds(entries:readonly LogEntry[]){
 const ids=new Set<string>();
 for(const entry of entries){if(typeof entry.id!=='string'||entry.id.length===0||ids.has(entry.id))return true;ids.add(entry.id);}
 return false;
}

/** Controlled text only. The class snapshot deliberately measures before DOM mutation. */
export class LogView extends React.Component<LogViewProps,State,Viewport|null> {
 state:State={readingHold:!this.props.follow};
 private region=React.createRef<HTMLDivElement>();
 private scrollCleanup:(()=>void)|undefined;
 private modalityCleanup:(()=>void)|undefined;
 private regionPointerFocus=false;
 private bindRegion=(node:HTMLDivElement|null)=>{
  this.scrollCleanup?.();this.scrollCleanup=undefined;this.region.current=node;
  if(node)this.scrollCleanup=bindScrollArea(node);
 };
 private content=React.createRef<HTMLOListElement>();
 private lastView:Viewport|null=null;
 private readingHold=!this.props.follow;
 private pauseRequested=false;
 private observer:ResizeObserver|null=null;
 private mounted=false;
 private generation=0;
 private userIntent=false;
 private pointerReading=false;
 private intentTop=0;
 private intentFrame:number|undefined;
 private intentTimer:ReturnType<typeof setTimeout>|undefined;
 private expectedTop:number|undefined;
 private warned=false;

 private rows=()=>Array.from(this.content.current?.children??[]) as HTMLElement[];
 private nearBottom=()=>{
  const region=this.region.current;
  return !region||region.scrollHeight-region.clientHeight-region.scrollTop<=bottomTolerance;
 };
 private capture=():Viewport|null=>{
  const region=this.region.current;if(!region)return null;
  const rows=this.rows(),top=region.getBoundingClientRect().top+region.clientTop;
  const first=rows.find(row=>{const rect=row.getBoundingClientRect();return rect.bottom>top&&rect.top<top+region.clientHeight;});
  return {ids:rows.map(row=>row.dataset.logId!),anchor:first?{id:first.dataset.logId!,offset:first.getBoundingClientRect().top-top}:null,nearBottom:this.nearBottom(),scrollTop:region.scrollTop};
 };
 private setTop=(next:number)=>{
  const region=this.region.current;if(!region)return;
  const limit=Math.max(0,region.scrollHeight-region.clientHeight);
  region.scrollTo({top:Math.min(limit,Math.max(0,next)),behavior:'instant'});
  this.expectedTop=region.scrollTop;
 };
 private bottom=()=>{const region=this.region.current;if(region)this.setTop(region.scrollHeight-region.clientHeight);};
 private restore=(view:Viewport|null)=>{
  const region=this.region.current;if(!region)return;
  const rows=this.rows();if(!rows.length){this.setTop(0);return;}
  if(!view?.anchor){this.setTop(0);return;}
  const byId=new Map(rows.map(row=>[row.dataset.logId!,row]));
  let row=byId.get(view.anchor.id),offset=view.anchor.offset;
  if(!row){
   const index=view.ids.indexOf(view.anchor.id);
   const next=view.ids.slice(index+1).find(id=>byId.has(id))??view.ids.slice(0,Math.max(0,index)).reverse().find(id=>byId.has(id));
   row=next===undefined?undefined:byId.get(next);offset=0;
  }
  if(!row){this.setTop(0);return;}
  const rect=row.getBoundingClientRect(),top=region.getBoundingClientRect().top+region.clientTop;
  // Keep a shortened anchor at least partly visible after a width/line-wrap change.
  offset=Math.max(-Math.max(0,rect.height-1),Math.min(offset,Math.max(0,region.clientHeight-1)));
  this.setTop(region.scrollTop+rect.top-top-offset);
 };
 private hold=(next:boolean)=>{
  this.readingHold=next;
  if(this.state.readingHold!==next)this.setState({readingHold:next});
 };
 private cancelIntent=()=>{
  if(this.intentFrame!==undefined)cancelAnimationFrame(this.intentFrame);
  if(this.intentTimer!==undefined)clearTimeout(this.intentTimer);
  this.intentTimer=undefined;
  this.intentFrame=undefined;this.userIntent=false;this.pointerReading=false;
 };
 private initialize=()=>{
  this.cancelIntent();this.pauseRequested=false;this.hold(!this.props.follow);
  if(this.props.follow)this.bottom();else this.setTop(0);
  this.lastView=this.capture();
 };
 private observe=()=>{
  this.observer?.disconnect();
  const generation=this.generation;
  this.observer=new ResizeObserver(()=>{
   if(!this.mounted||generation!==this.generation)return;
   const region=this.region.current;if(!region||!region.clientHeight)return;
   const before=this.lastView;
   if(this.props.follow&&!this.readingHold&&before?.nearBottom)this.bottom();else this.restore(before);
   this.lastView=this.capture();
  });
  if(this.region.current)this.observer.observe(this.region.current);
  if(this.content.current)this.observer.observe(this.content.current);
 };
 private diagnose=()=>{
  const invalid=invalidIds(this.props.entries);
  if(invalid&&!this.warned)console.warn('LogView：日志数据无效，同一日志流内的条目 ID 必须是唯一的非空字符串。');
  this.warned=invalid;
 };
 private endPointer=()=>{this.pointerReading=false;};
 componentDidMount(){
  this.mounted=true;this.initialize();this.observe();this.diagnose();
  const doc=this.region.current?.ownerDocument??(typeof document!=='undefined'?document:undefined);
  if(doc)this.modalityCleanup=retainInputModality(doc);
  this.region.current?.ownerDocument.addEventListener('pointerup',this.endPointer,true);
  this.region.current?.ownerDocument.addEventListener('pointercancel',this.endPointer,true);
 }
 getSnapshotBeforeUpdate():Viewport|null{return this.capture();}
 componentDidUpdate(previous:LogViewProps,_state:State,before:Viewport|null){
  this.diagnose();
  if(previous.streamKey!==this.props.streamKey){this.generation++;this.initialize();this.observe();return;}
  // A false -> true prop transition is an explicit external resume. Repeated true is not.
  if(!previous.follow&&this.props.follow){this.cancelIntent();this.pauseRequested=false;this.hold(false);this.bottom();}
  else if(this.props.follow&&!this.readingHold&&before?.nearBottom)this.bottom();
  else this.restore(before);
  this.lastView=this.capture();
  // Invalid/empty input may replace the actual list node; observe its current identity.
  if(previous.entries.length===0||this.props.entries.length===0||invalidIds(previous.entries)!==invalidIds(this.props.entries))this.observe();
 }
 componentWillUnmount(){
  this.mounted=false;this.generation++;this.cancelIntent();this.observer?.disconnect();
  this.modalityCleanup?.();this.modalityCleanup=undefined;
  this.region.current?.ownerDocument.removeEventListener('pointerup',this.endPointer,true);
  this.region.current?.ownerDocument.removeEventListener('pointercancel',this.endPointer,true);
 }

 private protectReading=()=>{
  const region=this.region.current;
  if(!region||this.nearBottom()||this.readingHold)return;
  this.hold(true);
  if(this.props.follow&&!this.pauseRequested){this.pauseRequested=true;this.props.onFollowChange(false);}
 };
 private beginIntent=(wheel=false)=>{
  const region=this.region.current;if(!region)return;
  // Passive wheel events may reach React after the compositor has already moved
  // the viewport. The last committed reading position is the before-input value.
  this.userIntent=true;this.intentTop=wheel?(this.lastView?.scrollTop??region.scrollTop):region.scrollTop;
  if(wheel&&region.scrollTop!==this.intentTop)this.protectReading();
  if(this.intentFrame!==undefined)cancelAnimationFrame(this.intentFrame);
  if(this.intentTimer!==undefined)clearTimeout(this.intentTimer);
  const generation=this.generation;
  // Compositor scrolling may be delivered after two animation frames under load.
  // Keep the actual-input token briefly; neither an unchanged viewport nor a
  // matching programmatic scroll can turn it into a reading pause.
  this.intentTimer=setTimeout(()=>{if(generation!==this.generation||!this.mounted)return;this.intentTimer=undefined;this.userIntent=false;},250);
  // Native scrolling happens after wheel/key default actions. A second frame also
  // covers browsers which dispatch scroll at the following rendering opportunity.
  this.intentFrame=requestAnimationFrame(()=>{
   if(!this.mounted||generation!==this.generation)return;
   this.intentFrame=requestAnimationFrame(()=>{
    this.intentFrame=undefined;if(!this.mounted||generation!==this.generation)return;
    if(this.userIntent&&this.region.current?.scrollTop!==this.intentTop)this.protectReading();
    this.lastView=this.capture();
   });
  });
 };
 private onScroll=()=>{
  const region=this.region.current;if(!region)return;
  const ownScroll=this.expectedTop!==undefined&&Math.abs(region.scrollTop-this.expectedTop)<.5;
  this.expectedTop=undefined;
  const reading=(this.userIntent||this.pointerReading)&&region.scrollTop!==this.intentTop;
  if(!ownScroll&&reading)this.protectReading();
  // A browser clamp after resizing is not user intent and must not erase the
  // pre-resize ID anchor before ResizeObserver has restored it.
  if(ownScroll||reading)this.lastView=this.capture();
 };
  private onKeyDown=(event:React.KeyboardEvent<HTMLDivElement>)=>{
  if(shouldClearPointerFocus(event.nativeEvent)){this.regionPointerFocus=false;this.region.current?.removeAttribute('data-pointer-focus');}
  if(event.target!==event.currentTarget||event.altKey||event.ctrlKey||event.metaKey||event.nativeEvent.isComposing||event.nativeEvent.keyCode===229)return;
  if(event.shiftKey&&event.key!==' ')return;
  const region=this.region.current;if(!region)return;
  const page=Math.max(1,region.clientHeight*.875),line=40;
  const next=event.key==='Home'?0:event.key==='End'?region.scrollHeight:
   event.key==='ArrowUp'?region.scrollTop-line:event.key==='ArrowDown'?region.scrollTop+line:
   event.key==='PageUp'?region.scrollTop-page:event.key==='PageDown'?region.scrollTop+page:
   event.key===' '?region.scrollTop+(event.shiftKey?-page:page):undefined;
  if(next===undefined)return;
  // Chromium's native reading-key animator can outlive a stream change. Handle
  // only the focused reading region with the same local navigation, immediately.
  event.preventDefault();this.cancelIntent();this.setTop(next);this.protectReading();this.lastView=this.capture();
 };
 private toggleFollow=()=>{
  if(this.props.follow&&!this.readingHold){this.props.onFollowChange(false);return;}
  if(!this.props.follow){this.props.onFollowChange(true);return;}
  this.cancelIntent();this.pauseRequested=false;this.hold(false);this.bottom();this.lastView=this.capture();
 };
 render(){
  const {label,entries,follow,discardedCount=0,emptyMessage='暂无日志',density='standard',followControl='text',actions,viewportHeight}=this.props;
  const height=typeof viewportHeight==='number'&&Number.isFinite(viewportHeight)&&viewportHeight>0?viewportHeight:320;
  const invalid=invalidIds(entries),paused=!follow||this.state.readingHold;
  const followLabel=paused?'回到最新':'暂停跟随';
  const discarded=Number.isFinite(discardedCount)?Math.max(0,Math.floor(discardedCount)):0;
  return <div className="ui-log-view" data-log-density={density}>
   <div className="ui-log-toolbar">
    <div className="ui-log-summary"><span>{density==='compact'?(paused?'已暂停跟随':'实时跟随'):(paused?'已暂停跟随 · 日志仍在接收':'正在跟随最新日志')}</span><span>显示 {invalid?0:entries.length} 条{density!=='compact'||discarded>0?` · 容量已丢弃 ${discarded} 条`:''}</span></div>
    <div className="ui-log-actions">
     {actions}
     {followControl==='icon'?<Tooltip content={followLabel}><IconButton size="sm" icon={paused?'arrow-down':'pause'} label={followLabel} onClick={this.toggleFollow}/></Tooltip>:<Button size="sm" onClick={this.toggleFollow}>{followLabel}</Button>}
    </div>
   </div>
   <div ref={this.bindRegion} role="region" aria-label={label} tabIndex={0} className="ui-log-region" data-pointer-focus={this.regionPointerFocus?'':undefined} style={{height}} onScroll={this.onScroll} onWheel={()=>this.beginIntent(true)} onKeyDown={this.onKeyDown}
    onFocus={event=>{if(isPointerInteraction(event.currentTarget.ownerDocument)){this.regionPointerFocus=true;event.currentTarget.setAttribute('data-pointer-focus','');}}}
    onBlur={event=>{if(event.currentTarget.ownerDocument.activeElement!==event.currentTarget){this.regionPointerFocus=false;event.currentTarget.removeAttribute('data-pointer-focus');}}}
    onPointerDown={event=>{this.regionPointerFocus=true;event.currentTarget.setAttribute('data-pointer-focus','');this.beginIntent();this.pointerReading=true;}} onPointerUp={()=>{this.pointerReading=false;}} onPointerCancel={()=>{this.pointerReading=false;}}>
    {invalid?<p className="ui-log-empty">日志数据无效，请提供唯一且非空的条目 ID。</p>:entries.length?<ol ref={this.content} className="ui-log-entries">{entries.map(entry=><li key={entry.id} data-log-id={entry.id} className="ui-log-entry" data-level={entry.level}>
     <div className="ui-log-metadata"><span className="ui-log-time">{entry.timestamp}</span><span className="ui-log-level">{levelLabel[entry.level]}</span></div><div className="ui-log-message">{entry.message}</div>
    </li>)}</ol>:<p className="ui-log-empty">{emptyMessage}</p>}
   </div>
  </div>;
 }
}
