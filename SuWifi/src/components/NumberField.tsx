import {TextField, isImeComposingEvent} from '@sukit/primitives';
import {useLayoutEffect, useRef} from 'react';

interface Props {
  name: string;
  label: string;
  value: string;
  min: number;
  max: number;
  disabled?: boolean;
  placeholder?: string;
  fallbackValue?: number;
  onChange: (value: string, lastValid: number) => void;
}

export function unsigned(text: string) {
  const value = text.trim();
  return /^\d{1,6}$/.test(value) ? Number(value) : NaN;
}

export function NumberField({name, label, value, min, max, disabled, placeholder, fallbackValue, onChange}: Props) {
  const current = unsigned(value);
  const status = name === 'expectedStatus';
  const valid = (n: number) => n >= min && n <= max && (!status || n === 0 || n >= 200);
  const invalid = !valid(current);
  const last = useRef(invalid ? fallbackValue ?? min : current);
  useLayoutEffect(() => {
    if (!invalid) last.current = current;
  }, [current, invalid]);
  return <TextField name={name} label={label} value={value} inputMode="numeric" disabled={disabled}
    placeholder={placeholder} aria-invalid={!disabled && invalid}
    onChange={e => {
      const value = e.currentTarget.value;
      const n = unsigned(value);
      onChange(value, valid(n) ? n : last.current);
    }}
    onKeyDown={e => {
      if (isImeComposingEvent(e.nativeEvent) || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
      e.preventDefault();
      const up = e.key === 'ArrowUp';
      let next = (Number.isNaN(current) ? last.current : current) + (up ? 1 : -1);
      if (status && next > 0 && next < 200) next = up ? 200 : 0;
      next = Math.max(min, Math.min(max, next));
      onChange(String(next), next);
    }} />;
}
