import React,{useId,useLayoutEffect,useRef,useState} from 'react';
import * as RadioPrimitive from '@radix-ui/react-radio-group';
import {isPointerInteraction,retainInputModality,shouldClearPointerFocus} from '../input-modality.js';

export interface RadioOption {
  value: string;
  label: string;
  description?: string;
  disabled?: boolean;
}
export interface RadioGroupProps {
  label: string;
  value: string;
  onValueChange: (value: string) => void;
  options: ReadonlyArray<RadioOption>;
  description?: string;
  error?: string;
  disabled?: boolean;
  name?: string;
  form?: string;
  required?: boolean;
  id?: string;
}
/** The group has its own label; each radio is associated only with its option label. */
export function RadioGroup({label,value,onValueChange,options,description,error,disabled,name,form,required,id}: RadioGroupProps) {
  useLayoutEffect(()=>retainInputModality(document),[]);
  const generated=useId(),groupId=id??generated,group=useRef<HTMLDivElement>(null);
  const arrowSelection=useRef(false),invalidating=useRef(false);
  const [pointerFocusedValue,setPointerFocusedValue]=useState<string|null>(null);
  const describedBy=[description?`${groupId}-description`:null,error?`${groupId}-error`:null].filter(Boolean).join(' ')||undefined;
  return <div className="ui-field">
    <div id={`${groupId}-label`} className="ui-label">{label}{required&&<span className="ui-field-required" aria-hidden="true"/>}</div>
    {description&&<p id={`${groupId}-description`} className="ui-field-help">{description}</p>}
    <RadioPrimitive.Root ref={group} id={groupId} className="ui-radio-group" data-ui-primitive="radio-group" orientation="vertical"
      value={value} onValueChange={onValueChange} name={name} form={form} disabled={disabled}
      aria-required={required||undefined} aria-disabled={disabled||undefined} aria-labelledby={`${groupId}-label`} aria-describedby={describedBy} aria-invalid={error?true:undefined}
      onKeyDown={event=>{
        if(shouldClearPointerFocus(event.nativeEvent))setPointerFocusedValue(null);
        if(event.key!=='ArrowUp'&&event.key!=='ArrowDown')return;
        // Radix queues roving focus before this handler. Preserve selection intent
        // through that task even when a fast keyup precedes the focus event.
        arrowSelection.current=true;
        setTimeout(()=>{arrowSelection.current=false;},0);
      }}>
      {options.map((option,index)=>{
        const optionId=`${groupId}-option-${index}`;
        return <div key={option.value} className="ui-choice" data-disabled={disabled||option.disabled||undefined}>
          <div className="ui-choice-row" onPointerDown={()=>{if(!disabled&&!option.disabled)setPointerFocusedValue(option.value);}}>
            <RadioPrimitive.Item id={optionId} value={option.value} disabled={option.disabled} className="ui-choice-control ui-radio" data-ui-primitive="radio"
              data-pointer-focus={pointerFocusedValue===option.value||undefined}
              aria-invalid={error?true:undefined} aria-describedby={option.description?`${optionId}-description`:undefined}
              onFocus={event=>{
                if(!arrowSelection.current&&!invalidating.current&&isPointerInteraction(event.currentTarget.ownerDocument))setPointerFocusedValue(option.value);
                if(!arrowSelection.current)return;
                arrowSelection.current=false;
                // Consume this selection once; Radix still owns focus, looping and disabled skipping.
                event.preventDefault();event.currentTarget.click();
              }}
              onBlur={event=>{
                if(event.currentTarget.ownerDocument.activeElement!==event.currentTarget){
                  setPointerFocusedValue(current=>current===option.value?null:current);
                }
              }}>
              <RadioPrimitive.Indicator className="ui-radio-dot" aria-hidden="true"/>
            </RadioPrimitive.Item>
            <label htmlFor={optionId} className="ui-label">{option.label}</label>
          </div>
          {option.description&&<p id={`${optionId}-description`} className="ui-field-help">{option.description}</p>}
        </div>;
      })}
    </RadioPrimitive.Root>
    {/* One nameless native validator covers the group, including unnamed groups
        and controlled values that point to a disabled or missing option. */}
    {required&&<input type="checkbox" className="ui-sr-only" aria-hidden="true" tabIndex={-1} required disabled={disabled} form={form}
      checked={options.some(option=>option.value===value&&!option.disabled)} onChange={()=>{}}
      onInvalid={event=>{event.preventDefault();invalidating.current=true;setPointerFocusedValue(null);group.current?.querySelector<HTMLButtonElement>('[role="radio"]:not(:disabled)')?.focus();invalidating.current=false;}}/>}
    {error&&<p id={`${groupId}-error`} className="ui-field-help" data-error role="alert">{error}</p>}
  </div>;
}
