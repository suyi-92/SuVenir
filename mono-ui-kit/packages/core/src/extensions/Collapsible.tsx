import React,{useId} from 'react';
import * as CollapsiblePrimitive from '@radix-ui/react-collapsible';
import {Button} from '../components.js';
import {Icon} from '../icons.js';
import {FoldingFocusBoundary} from '../folding-focus.js';

export interface CollapsibleProps {
 title:string;
 description?:string;
 open:boolean;
 onOpenChange:(open:boolean)=>void;
 disabled?:boolean;
 children:React.ReactNode;
}
/** One controlled disclosure. The caller owns every accepted field value. */
export function Collapsible({title,description,open,onOpenChange,disabled=false,children}:CollapsibleProps){
 const id=useId(),contentId=`${id}-content`,descriptionId=`${id}-description`;
 return <FoldingFocusBoundary openKey={open?'content':null}>{root=><CollapsiblePrimitive.Root ref={root}
  className="ui-collapsible ui-folding-item" data-ui-folding-item="" role="group" aria-label={title} tabIndex={-1}
  open={open} onOpenChange={next=>{if(!disabled)onOpenChange(next);}} disabled={disabled}>
  <CollapsiblePrimitive.Trigger asChild aria-controls={contentId} aria-describedby={description?descriptionId:undefined} data-ui-folding-trigger="">
   <Button variant="ghost" fullWidth data-ui-folding-trigger=""><span className="ui-folding-title">{title}</span><span className="ui-folding-chevron"><Icon name="chevron" size={16}/></span></Button>
  </CollapsiblePrimitive.Trigger>
  {description&&<p className="ui-folding-description" id={descriptionId}>{description}</p>}
  <CollapsiblePrimitive.Content className="ui-folding-content" id={contentId} hidden={!open} data-ui-folding-panel="content">
   {open?children:null}
  </CollapsiblePrimitive.Content>
 </CollapsiblePrimitive.Root>}</FoldingFocusBoundary>;
}
