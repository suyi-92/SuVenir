import React,{useId} from 'react';
import * as AccordionPrimitive from '@radix-ui/react-accordion';
import {Button} from '../components.js';
import {Icon} from '../icons.js';
import {FoldingFocusBoundary} from '../folding-focus.js';
import {PresentationScopeContext,usePresentationScope} from '../presentation-scope.js';

export interface AccordionItem {id:string;title:string;content:React.ReactNode;disabled?:boolean}
export interface AccordionProps {
 value:string|null;
 onValueChange:(value:string|null)=>void;
 items:readonly AccordionItem[];
 headingLevel?:2|3|4|5|6;
}
function Entry({item,open,headingLevel}:{item:AccordionItem;open:boolean;headingLevel:2|3|4|5|6}){
 const {scope,bindOwner}=usePresentationScope(open);
 const id=useId(),triggerId=`${id}-trigger`,contentId=`${id}-content`;
 const Heading=`h${headingLevel}` as 'h2'|'h3'|'h4'|'h5'|'h6';
 return <AccordionPrimitive.Item value={item.id} disabled={item.disabled} className="ui-folding-item" data-ui-folding-item=""
  role="group" aria-label={item.title} tabIndex={-1}>
  <AccordionPrimitive.Header asChild><Heading className="ui-folding-heading">
   <AccordionPrimitive.Trigger asChild id={triggerId} aria-controls={contentId} data-ui-folding-trigger="">
    <Button variant="ghost" fullWidth><span className="ui-folding-title">{item.title}</span><span className="ui-folding-chevron"><Icon name="chevron" size={16}/></span></Button>
   </AccordionPrimitive.Trigger>
  </Heading></AccordionPrimitive.Header>
  <AccordionPrimitive.Content ref={bindOwner} className="ui-folding-content" id={contentId} role={undefined} hidden={!open} aria-labelledby={triggerId} data-ui-folding-panel={item.id}>
   <PresentationScopeContext.Provider value={scope}>{open?item.content:null}</PresentationScopeContext.Provider>
  </AccordionPrimitive.Content>
 </AccordionPrimitive.Item>;
}
/** Vertical, single-open accordion; null closes every item. */
export function Accordion({value,onValueChange,items,headingLevel=3}:AccordionProps){
 const counts=new Map<string,number>();
 for(const item of items)if(typeof item?.id==='string'&&item.id.trim()!=='')counts.set(item.id,(counts.get(item.id)??0)+1);
 const valid=items.filter(item=>typeof item?.id==='string'&&item.id.trim()!==''&&counts.get(item.id)===1&&typeof item.title==='string');
 const current=valid.some(item=>item.id===value)?value:null;
 const level=[2,3,4,5,6].includes(headingLevel)?headingLevel:3;
 return <FoldingFocusBoundary openKey={current}>{root=><AccordionPrimitive.Root ref={root} className="ui-accordion" tabIndex={-1} role="group" aria-label="折叠分组"
  type="single" orientation="vertical" collapsible value={current??''} onValueChange={next=>{
   if(next===''){if(current!==null)onValueChange(null);}
   else if(next!==current&&valid.some(item=>item.id===next&&!item.disabled))onValueChange(next);
  }}>
  {valid.length!==items.length&&<p className="ui-folding-diagnostic">分组 ID 必须是唯一的非空字符串，异常分组已排除。</p>}
  {valid.map(item=><Entry key={item.id} item={item} open={current===item.id} headingLevel={level}/>)}
 </AccordionPrimitive.Root>}</FoldingFocusBoundary>;
}
