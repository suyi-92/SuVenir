import React from 'react';

export interface SkeletonProps {
 variant?:'text'|'list'|'block';
 size?:'sm'|'md'|'lg';
 /** Text lines or list rows, limited to 1–6; ignored by block. */
 lines?:number;
}

/** Decorative structure only. The caller owns loading, busy and announcements. */
export function Skeleton({variant='text',size='md',lines=3}:SkeletonProps){
 const count=Number.isFinite(lines)?Math.min(6,Math.max(1,Math.floor(lines))):3;
 const shape=variant==='list'||variant==='block'?variant:'text';
 const scale=size==='sm'||size==='lg'?size:'md';
 return <span className="ui-skeleton" data-variant={shape} data-size={scale} aria-hidden="true">
  {shape==='block'?<span className="ui-skeleton-bar ui-skeleton-block"/>:Array.from({length:count},(_,index)=>shape==='list'?
   <span className="ui-skeleton-row" key={index}><span className="ui-skeleton-bar ui-skeleton-marker"/><span className="ui-skeleton-copy"><span className="ui-skeleton-bar"/><span className="ui-skeleton-bar"/></span></span>:
   <span className="ui-skeleton-bar ui-skeleton-line" key={index}/>)}
 </span>;
}
