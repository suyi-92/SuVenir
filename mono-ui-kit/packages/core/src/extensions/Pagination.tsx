import React from 'react';
import {Button,SelectField,Text} from '../components.js';

export interface PaginationProps {
 page:number;
 pageSize:number;
 totalItems:number;
 onPageChange:(page:number)=>void;
 pageSizeOptions?:readonly number[];
 onPageSizeChange?:(pageSize:number)=>void;
 label?:string;
}
/** Controlled navigation only; data, page resets and selection policy belong to the caller. */
export function Pagination({page,pageSize,totalItems,onPageChange,pageSizeOptions,onPageSizeChange,label='分页'}:PaginationProps){
 const total=Number.isFinite(totalItems)?Math.min(Number.MAX_SAFE_INTEGER,Math.max(0,Math.floor(totalItems))):0;
 const size=Number.isFinite(pageSize)&&pageSize>=1?Math.min(Number.MAX_SAFE_INTEGER,Math.floor(pageSize)):10;
 const pages=Math.ceil(total/size);
 const current=Number.isFinite(page)?Math.min(Math.max(1,pages),Math.max(1,Math.floor(page))):1;
 const start=total===0?0:(current-1)*size+1;
 const end=total===0?0:Math.min(total,start-1+size);
 const sizes=[...new Set((pageSizeOptions??[]).filter(option=>Number.isSafeInteger(option)&&option>0))];
 if(!sizes.includes(size))sizes.push(size);
 const changePage=(next:number)=>{
  if(next!==current&&next>=1&&next<=pages)onPageChange(next);
 };
 return <nav className="ui-pagination" aria-label={label}>
  <div className="ui-pagination-summary" role="status" aria-live="polite" aria-atomic="true">
   <Text size="small" tone="secondary">{total===0?'共 0 条':`第 ${start}–${end} 条，共 ${total} 条`}</Text>
   <Text size="small" tone="secondary">{total===0?'暂无数据':`第 ${current} / ${pages} 页`}</Text>
  </div>
  <div className="ui-pagination-controls">
   {pageSizeOptions!==undefined&&onPageSizeChange&&<SelectField label="每页数量" hideLabel value={String(size)} options={sizes.map(value=>({value:String(value),label:`${value} 条 / 页`}))} onValueChange={value=>{
    const next=Number(value);
    if(next!==size&&sizes.includes(next))onPageSizeChange(next);
   }}/>}
   <Button onClick={()=>changePage(current-1)} disabled={total===0||current<=1}>上一页</Button>
   <Button onClick={()=>changePage(current+1)} disabled={total===0||current>=pages}>下一页</Button>
  </div>
 </nav>;
}
