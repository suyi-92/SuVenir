import {TextField, isImeComposingEvent} from '@sukit/primitives';

interface Props {
  label: string;
  value: string;
  min: number;
  max: number;
  disabled?: boolean;
  autoFocus?: boolean;
  onChange: (value: string) => void;
}

export function unsigned(text: string) {
  return /^\d{1,6}$/.test(text) ? Number(text) : NaN;
}

export function NumberField({label, value, min, max, disabled, autoFocus, onChange}: Props) {
  return <TextField label={label} value={value} inputMode="numeric" maxLength={6} disabled={disabled}
    data-autofocus={autoFocus} onChange={e => onChange(e.currentTarget.value)}
    onKeyDown={e => {
      if (isImeComposingEvent(e.nativeEvent) || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
      e.preventDefault();
      const current = unsigned(value);
      const next = Number.isNaN(current) ? min : current + (e.key === 'ArrowUp' ? 1 : -1);
      onChange(String(Math.max(min, Math.min(max, next))));
    }} />;
}
