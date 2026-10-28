import React,{useId} from 'react';
import * as ProgressPrimitive from '@radix-ui/react-progress';
import {Text} from '../components.js';

export interface ProgressProps {
 label:string;
 value?:number|null;
 max?:number;
 description?:string;
}
/** Controlled presentation only. Invalid values are unknown, never a made-up percent. */
export function Progress({label,value,max=100,description}:ProgressProps){
 const descriptionId=useId();
 const limit=Number.isFinite(max)&&max>0?max:100;
 const current=typeof value==='number'&&Number.isFinite(value)?Math.min(limit,Math.max(0,value)):null;
 const percent=current===null?null:current/limit*100;
 const text=percent===null?'进度未知':`${Math.round(percent)}%`;
 return <div className="ui-progress-group">
  <div className="ui-progress-heading"><Text size="small">{label}</Text><Text size="small" tone="secondary">{text}</Text></div>
  <ProgressPrimitive.Root className="ui-progress" value={current} max={limit} aria-label={label} aria-valuetext={text} aria-describedby={description?descriptionId:undefined}>
   <ProgressPrimitive.Indicator className="ui-progress-indicator" style={percent===null?undefined:{transform:`translateX(${percent-100}%)`}}/>
  </ProgressPrimitive.Root>
  {description&&<div id={descriptionId}><Text size="small" tone="secondary">{description}</Text></div>}
 </div>;
}
