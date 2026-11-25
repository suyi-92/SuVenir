import React from 'react';
import * as RadixCheckbox from '@radix-ui/react-checkbox';
import * as RadixRadioGroup from '@radix-ui/react-radio-group';
import { Check, Minus } from 'lucide-react';
import { cx } from '../internal/utils.ts';

export interface CheckboxProps {
  checked?: boolean | 'indeterminate';
  defaultChecked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  label?: React.ReactNode;
  description?: React.ReactNode;
  disabled?: boolean;
  className?: string;
  id?: string;
}

export function Checkbox({
  checked,
  defaultChecked,
  onCheckedChange,
  label,
  description,
  disabled,
  className,
  id,
}: CheckboxProps) {
  const autoId = React.useId();
  const boxId = id ?? autoId;
  return (
    <label className={cx('sk-check-row', className)} htmlFor={boxId} data-disabled={disabled ? 'true' : undefined}>
      <RadixCheckbox.Root
        id={boxId}
        checked={checked}
        defaultChecked={defaultChecked}
        disabled={disabled}
        onCheckedChange={(v) => onCheckedChange?.(v === true)}
        className="sk-checkbox"
      >
        <RadixCheckbox.Indicator className="sk-checkbox-ind">
          {checked === 'indeterminate' ? <Minus size={12} strokeWidth={2.4} /> : <Check size={12} strokeWidth={2.4} />}
        </RadixCheckbox.Indicator>
      </RadixCheckbox.Root>
      {label || description ? (
        <span className="sk-check-copy">
          {label ? <span className="sk-check-label">{label}</span> : null}
          {description ? <span className="sk-check-desc">{description}</span> : null}
        </span>
      ) : null}
    </label>
  );
}

export interface RadioOption {
  value: string;
  label: React.ReactNode;
  description?: React.ReactNode;
  disabled?: boolean;
}

export interface RadioGroupProps {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  options: readonly RadioOption[];
  orientation?: 'vertical' | 'horizontal';
  className?: string;
  'aria-label'?: string;
}

export function RadioGroup({
  value,
  defaultValue,
  onValueChange,
  options,
  orientation = 'vertical',
  className,
  'aria-label': ariaLabel,
}: RadioGroupProps) {
  return (
    <RadixRadioGroup.Root
      value={value}
      defaultValue={defaultValue}
      onValueChange={onValueChange}
      orientation={orientation}
      aria-label={ariaLabel}
      data-orientation={orientation}
      className={cx('sk-radio-group', className)}
    >
      {options.map((opt) => (
        <label key={opt.value} className="sk-check-row" data-disabled={opt.disabled ? 'true' : undefined}>
          <RadixRadioGroup.Item value={opt.value} disabled={opt.disabled} className="sk-radio">
            <RadixRadioGroup.Indicator className="sk-radio-dot" />
          </RadixRadioGroup.Item>
          <span className="sk-check-copy">
            <span className="sk-check-label">{opt.label}</span>
            {opt.description ? <span className="sk-check-desc">{opt.description}</span> : null}
          </span>
        </label>
      ))}
    </RadixRadioGroup.Root>
  );
}

export interface ToggleProps extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'onChange'> {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: React.ReactNode;
  size?: 'sm' | 'md';
}

export const Toggle = React.forwardRef<HTMLButtonElement, ToggleProps>(function Toggle(
  { checked, onChange, label, size = 'md', disabled, className, ...rest },
  ref,
) {
  const sw = (
    <button
      ref={ref}
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      data-size={size}
      data-checked={checked ? 'true' : 'false'}
      className={cx('sk-toggle', className)}
      onClick={() => onChange(!checked)}
      {...rest}
    >
      <span className="sk-toggle-thumb" />
    </button>
  );
  if (!label) return sw;
  return (
    <span className="sk-toggle-wrap">
      {sw}
      <span className="sk-check-label">{label}</span>
    </span>
  );
});
