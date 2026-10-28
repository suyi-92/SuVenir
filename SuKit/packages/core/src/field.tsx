import React,{useEffect,useId,useRef} from 'react';

export type FieldProps={label:string;description?:string;error?:string;hideLabel?:boolean;id?:string;required?:boolean;'aria-describedby'?:string};
export function Field({label,description,error,hideLabel=false,id,required,children,'aria-describedby':describedBy}:FieldProps&{children:(attributes:{id:string;'aria-invalid'?:true;'aria-describedby'?:string})=>React.ReactNode}) {
 const ref=useRef<HTMLDivElement>(null);
 useEffect(()=>{
  const field=ref.current;if(!field)return;
  const dismiss=(event:PointerEvent)=>{
   if(event.defaultPrevented||!event.isPrimary||event.button!==0||event.ctrlKey||event.metaKey||event.altKey||event.shiftKey)return;
   const active=field.ownerDocument.activeElement,target=event.target;
   if(!(active instanceof HTMLElement)||!field.contains(active)||!(target instanceof Element))return;
   // Only dismiss on actual blank space. External controls and portals keep their
   // native focus behavior, including a caller's canceled pointer default/selection.
   if(target.closest('label,input,textarea,select,button,a[href],[contenteditable]:not([contenteditable="false"]),[tabindex],[role="option"]'))return;
   active.blur();
  };
  field.ownerDocument.addEventListener('pointerdown',dismiss);
  return()=>field.ownerDocument.removeEventListener('pointerdown',dismiss);
 },[]);
 const generated=useId(),fieldId=id??generated;
 const helpIds=[describedBy,description?fieldId+'-description':null,error?fieldId+'-error':null].filter(Boolean).join(' ')||undefined;
 return <div className="ui-field" ref={ref}>
  <label htmlFor={fieldId} className={hideLabel?'ui-sr-only':'ui-label'}>{label}{required&&<span className="ui-field-required" aria-hidden="true"/>}</label>
  {children({id:fieldId,'aria-invalid':error?true:undefined,'aria-describedby':helpIds})}
  {description&&<p id={fieldId+'-description'} className="ui-field-help">{description}</p>}
  {error&&<p id={fieldId+'-error'} className="ui-field-help" data-error role="alert">{error}</p>}
 </div>;
}
