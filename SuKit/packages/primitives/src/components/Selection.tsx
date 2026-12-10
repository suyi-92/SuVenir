import React from 'react';
import * as RadixCheckbox from '@radix-ui/react-checkbox';
import * as RadixRadioGroup from '@radix-ui/react-radio-group';
import { Check, Minus } from 'lucide-react';
import { usePointerFocus } from '../internal/input-modality.ts';
import { composeHandlers, cx } from '../internal/utils.ts';

export interface CheckboxProps extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'checked' | 'defaultChecked' | 'onChange' | 'value'> {
  checked?: boolean | 'indeterminate';
  defaultChecked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  label?: React.ReactNode;
  description?: React.ReactNode;
  hideLabel?: boolean;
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
  hideLabel = false,
  disabled,
  className,
  id,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
  'aria-describedby': ariaDescribedBy,
  onPointerDown,
  onFocus,
  onKeyDown,
  onBlur,
  ...rest
}: CheckboxProps) {
  const autoId = React.useId();
  const boxId = id ?? autoId;
  const labelId = `${boxId}-label`;
  const descId = `${boxId}-desc`;
  const pf = usePointerFocus(Boolean(disabled));
  const resolvedLabelledBy = ariaLabelledBy ?? (!hideLabel && label ? labelId : undefined);
  const resolvedDescribedBy = [ariaDescribedBy, !hideLabel && description ? descId : undefined].filter(Boolean).join(' ') || undefined;
  return (
    <div className={cx('sk-check-row', className)} data-disabled={disabled ? 'true' : undefined}>
      <RadixCheckbox.Root
        id={boxId}
        checked={checked}
        defaultChecked={defaultChecked}
        disabled={disabled}
        aria-label={ariaLabel ?? (hideLabel && typeof label === 'string' ? label : undefined)}
        aria-labelledby={resolvedLabelledBy}
        aria-describedby={resolvedDescribedBy}
        data-pointer-focus={pf.pointerFocus ? '' : undefined}
        onCheckedChange={(v) => onCheckedChange?.(v === true)}
        onPointerDown={composeHandlers(onPointerDown, pf.onPointerDown)}
        onFocus={composeHandlers(onFocus, pf.onFocus)}
        onKeyDown={composeHandlers(onKeyDown, pf.onKeyDown)}
        onBlur={composeHandlers(onBlur, pf.onBlur)}
        className="sk-checkbox"
        {...rest}
      >
        <RadixCheckbox.Indicator className="sk-checkbox-ind">
          {checked === 'indeterminate' ? <Minus size={12} strokeWidth={2.4} /> : <Check size={12} strokeWidth={2.4} />}
        </RadixCheckbox.Indicator>
      </RadixCheckbox.Root>
      {hideLabel && label ? <label id={labelId} htmlFor={boxId} className="sk-sr-only">{label}</label> : null}
      {!hideLabel && (label || description) ? (
        <span className="sk-check-copy">
          {label ? (
            <label id={labelId} htmlFor={boxId} className="sk-check-label">
              {label}
            </label>
          ) : null}
          {description ? (
            <span id={descId} className="sk-check-desc">
              {description}
            </span>
          ) : null}
        </span>
      ) : null}
    </div>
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
  const baseId = React.useId();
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
      {options.map((opt, idx) => {
        const itemId = `${baseId}-${idx}`;
        const labelId = `${itemId}-label`;
        const descId = `${itemId}-desc`;
        return (
          <div key={opt.value} className="sk-check-row" data-disabled={opt.disabled ? 'true' : undefined}>
            <RadixRadioGroup.Item
              id={itemId}
              value={opt.value}
              disabled={opt.disabled}
              aria-labelledby={labelId}
              aria-describedby={opt.description ? descId : undefined}
              className="sk-radio"
            >
              <RadixRadioGroup.Indicator className="sk-radio-dot" />
            </RadixRadioGroup.Item>
            <span className="sk-check-copy">
              <label id={labelId} htmlFor={itemId} className="sk-check-label">
                {opt.label}
              </label>
              {opt.description ? (
                <span id={descId} className="sk-check-desc">
                  {opt.description}
                </span>
              ) : null}
            </span>
          </div>
        );
      })}
    </RadixRadioGroup.Root>
  );
}

export interface ToggleProps extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'onChange'> {
  checked: boolean;
  onChange?: (checked: boolean) => void;
  onCheckedChange?: (checked: boolean) => void;
  label?: React.ReactNode;
  hideLabel?: boolean;
  size?: 'sm' | 'md';
}

export const Toggle = React.forwardRef<HTMLButtonElement, ToggleProps>(function Toggle(
  {
    checked,
    onChange,
    onCheckedChange,
    label,
    hideLabel = false,
    size = 'md',
    disabled,
    className,
    id,
    'aria-label': ariaLabel,
    onPointerDown,
    onFocus,
    onKeyDown,
    onBlur,
    ...rest
  },
  ref,
) {
  const autoId = React.useId();
  const switchId = id ?? autoId;
  const labelId = `${switchId}-label`;
  const pf = usePointerFocus(Boolean(disabled));
  const handleToggle = () => {
    const next = !checked;
    onChange?.(next);
    onCheckedChange?.(next);
  };
  const showLabel = Boolean(label && !hideLabel);
  const sw = (
    <button
      ref={ref}
      id={switchId}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel ?? (typeof label === 'string' ? label : undefined)}
      aria-labelledby={showLabel ? labelId : undefined}
      disabled={disabled}
      data-size={size}
      data-checked={checked ? 'true' : 'false'}
      data-pointer-focus={pf.pointerFocus ? '' : undefined}
      className={cx('sk-toggle', className)}
      onClick={handleToggle}
      onPointerDown={composeHandlers(onPointerDown, pf.onPointerDown)}
      onFocus={composeHandlers(onFocus, pf.onFocus)}
      onKeyDown={composeHandlers(onKeyDown, pf.onKeyDown)}
      onBlur={composeHandlers(onBlur, pf.onBlur)}
      {...rest}
    >
      <span className="sk-toggle-thumb" />
    </button>
  );
  if (!showLabel) return sw;
  return (
    <div className="sk-toggle-wrap" data-disabled={disabled ? 'true' : undefined}>
      {sw}
      <label id={labelId} htmlFor={switchId} className="sk-check-label">
        {label}
      </label>
    </div>
  );
});
