import React,{useId,useRef} from 'react';
import * as CheckboxPrimitive from '@radix-ui/react-checkbox';
import {Icon} from '../icons.js';
import {usePointerFocus} from '../input-modality.js';

export type CheckboxState = boolean | 'indeterminate';
export interface CheckboxProps {
  label: string;
  checked: CheckboxState;
  onCheckedChange: (checked: CheckboxState) => void;
  hideLabel?: boolean;
  description?: string;
  descriptionLayout?: 'below'|'inline';
  error?: string;
  disabled?: boolean;
  required?: boolean;
  name?: string;
  value?: string;
  form?: string;
  id?: string;
}
/** A controlled checkbox; the caller decides which records a mixed state represents. */
export function Checkbox({label,checked,onCheckedChange,hideLabel=false,description,descriptionLayout='below',error,disabled,required,name,value,form,id}: CheckboxProps) {
  const generated=useId(),controlId=id??generated,control=useRef<HTMLButtonElement>(null),invalidating=useRef(false);
  const pointer=usePointerFocus(Boolean(disabled));
  const describedBy=[description?`${controlId}-description`:null,error?`${controlId}-error`:null].filter(Boolean).join(' ')||undefined;
  return <div className="ui-choice" data-description-layout={descriptionLayout==='inline'?'inline':undefined} data-disabled={disabled||undefined} data-hide-label={hideLabel||undefined} onInvalid={event=>{event.preventDefault();invalidating.current=true;pointer.setPointerFocus(false);control.current?.focus();invalidating.current=false;}}>
    <div className="ui-choice-row" onPointerDown={pointer.onPointerDown}>
      <CheckboxPrimitive.Root ref={control} id={controlId} className="ui-choice-control ui-checkbox" data-ui-primitive="checkbox"
        data-pointer-focus={pointer.pointerFocus||undefined}
        checked={checked} onCheckedChange={onCheckedChange} disabled={disabled} required={required} name={name} value={value} form={form}
        aria-invalid={error?true:undefined} aria-describedby={describedBy}
        onFocus={event=>{if(!invalidating.current)pointer.onFocus(event);}}
        onKeyDown={pointer.onKeyDown}
        onBlur={pointer.onBlur}>
        <CheckboxPrimitive.Indicator className="ui-choice-indicator" aria-hidden="true">
          {checked==='indeterminate'?<span className="ui-checkbox-dash"/>:<Icon name="check" size={14}/>}
        </CheckboxPrimitive.Indicator>
      </CheckboxPrimitive.Root>
      <label htmlFor={controlId} className={hideLabel?'ui-sr-only':'ui-label'}>{label}{required&&<span className="ui-field-required" aria-hidden="true"/>}</label>
    </div>
    {description&&<p id={`${controlId}-description`} className="ui-field-help">{description}</p>}
    {error&&<p id={`${controlId}-error`} className="ui-field-help" data-error role="alert">{error}</p>}
  </div>;
}
