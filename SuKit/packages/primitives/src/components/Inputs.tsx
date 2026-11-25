import React from 'react';
import * as RadixSelect from '@radix-ui/react-select';
import { Check, ChevronDown, Search, X } from 'lucide-react';
import { useOwnedOpen, useOwnedPortal } from '../internal/presentation-scope.tsx';
import { cx, isImeComposingEvent, mergeRefs } from '../internal/utils.ts';

export interface FieldProps extends React.HTMLAttributes<HTMLDivElement> {
  label?: React.ReactNode;
  htmlFor?: string;
  hint?: React.ReactNode;
  error?: React.ReactNode;
  required?: boolean;
}

export const Field = React.forwardRef<HTMLDivElement, FieldProps>(function Field(
  { label, htmlFor, hint, error, required, className, children, ...rest },
  ref,
) {
  return (
    <div ref={ref} className={cx('sk-field', className)} data-invalid={error ? 'true' : undefined} {...rest}>
      {label ? (
        <label className="sk-field-label" htmlFor={htmlFor}>
          <span>{label}</span>
          {required ? <span className="sk-field-req" aria-hidden="true">*</span> : null}
        </label>
      ) : null}
      {children}
      {error ? <div className="sk-field-error" role="alert">{error}</div> : hint ? <div className="sk-field-hint">{hint}</div> : null}
    </div>
  );
});

export interface TextFieldProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'size'> {
  label?: React.ReactNode;
  hint?: React.ReactNode;
  error?: React.ReactNode;
  size?: 'sm' | 'md' | 'lg';
  leading?: React.ReactNode;
  trailing?: React.ReactNode;
  wrapperClassName?: string;
}

export const TextField = React.forwardRef<HTMLInputElement, TextFieldProps>(function TextField(
  { label, hint, error, size = 'md', leading, trailing, wrapperClassName, className, id, required, ...rest },
  ref,
) {
  const autoId = React.useId();
  const inputId = id ?? autoId;
  const control = (
    <div className={cx('sk-input-wrap', wrapperClassName)} data-size={size} data-invalid={error ? 'true' : undefined}>
      {leading ? <span className="sk-input-affix">{leading}</span> : null}
      <input ref={ref} id={inputId} required={required} aria-invalid={error ? true : undefined} className={cx('sk-input', className)} {...rest} />
      {trailing ? <span className="sk-input-affix">{trailing}</span> : null}
    </div>
  );

  if (!label && !hint && !error) return control;
  return (
    <Field label={label} htmlFor={inputId} hint={hint} error={error} required={required}>
      {control}
    </Field>
  );
});

export interface SearchFieldProps extends Omit<TextFieldProps, 'leading' | 'trailing'> {
  onClear?: () => void;
}

export const SearchField = React.forwardRef<HTMLInputElement, SearchFieldProps>(function SearchField(
  { value, onClear, placeholder = '搜索…', ...rest },
  ref,
) {
  const hasValue = typeof value === 'string' && value.length > 0;
  return (
    <TextField
      ref={ref}
      type="search"
      value={value}
      placeholder={placeholder}
      leading={<Search size={14} strokeWidth={1.7} />}
      trailing={
        hasValue && onClear ? (
          <button type="button" className="sk-input-clear" aria-label="清空搜索" onClick={onClear}>
            <X size={13} strokeWidth={1.8} />
          </button>
        ) : null
      }
      {...rest}
    />
  );
});

export interface TextAreaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  label?: React.ReactNode;
  hint?: React.ReactNode;
  error?: React.ReactNode;
  variant?: 'default' | 'bare';
  autoResize?: boolean;
  maxAutoHeight?: number;
}

export const TextArea = React.forwardRef<HTMLTextAreaElement, TextAreaProps>(function TextArea(
  {
    label,
    hint,
    error,
    variant = 'default',
    autoResize = false,
    maxAutoHeight = 220,
    className,
    id,
    required,
    value,
    onChange,
    style,
    ...rest
  },
  forwardedRef,
) {
  const autoId = React.useId();
  const inputId = id ?? autoId;
  const innerRef = React.useRef<HTMLTextAreaElement | null>(null);

  React.useLayoutEffect(() => {
    if (!autoResize || !innerRef.current) return;
    const el = innerRef.current;
    el.style.height = 'auto';
    const next = Math.min(el.scrollHeight, maxAutoHeight);
    el.style.height = `${next}px`;
    el.style.overflowY = el.scrollHeight > maxAutoHeight ? 'auto' : 'hidden';
  }, [autoResize, maxAutoHeight, value]);

  const el = (
    <textarea
      ref={mergeRefs(forwardedRef, innerRef)}
      id={inputId}
      required={required}
      aria-invalid={error ? true : undefined}
      data-variant={variant}
      data-invalid={error ? 'true' : undefined}
      className={cx('sk-textarea sk-scroll', className)}
      value={value}
      onChange={onChange}
      style={style}
      {...rest}
    />
  );

  if (!label && !hint && !error) return el;
  return (
    <Field label={label} htmlFor={inputId} hint={hint} error={error} required={required}>
      {el}
    </Field>
  );
});

export interface SelectOption {
  value: string;
  label: React.ReactNode;
  description?: React.ReactNode;
  disabled?: boolean;
}

export interface SelectProps {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  options: readonly SelectOption[];
  placeholder?: string;
  label?: React.ReactNode;
  hint?: React.ReactNode;
  error?: React.ReactNode;
  size?: 'sm' | 'md' | 'lg';
  disabled?: boolean;
  className?: string;
  'data-testid'?: string;
}

export function Select({
  value,
  defaultValue,
  onValueChange,
  options,
  placeholder = '请选择…',
  label,
  hint,
  error,
  size = 'md',
  disabled,
  className,
  'data-testid': testId,
}: SelectProps) {
  const [requestedOpen, setRequestedOpen] = React.useState(false);
  const owned = useOwnedOpen(requestedOpen, setRequestedOpen, true);
  const bindPortal = useOwnedPortal();
  const autoId = React.useId();

  const control = (
    <RadixSelect.Root
      value={value}
      defaultValue={defaultValue}
      onValueChange={onValueChange}
      open={owned.open}
      onOpenChange={owned.changeOpen}
      disabled={disabled}
    >
      <RadixSelect.Trigger
        id={autoId}
        data-size={size}
        data-invalid={error ? 'true' : undefined}
        data-testid={testId}
        className={cx('sk-select-trigger', className)}
      >
        <RadixSelect.Value placeholder={placeholder} />
        <RadixSelect.Icon className="sk-select-chevron">
          <ChevronDown size={14} strokeWidth={1.7} />
        </RadixSelect.Icon>
      </RadixSelect.Trigger>
      <RadixSelect.Portal>
        <RadixSelect.Content
          ref={bindPortal}
          position="popper"
          sideOffset={6}
          className="sk-select-content sk-scroll"
        >
          <RadixSelect.Viewport className="sk-select-viewport">
            {options.map((opt) => (
              <RadixSelect.Item
                key={opt.value}
                value={opt.value}
                disabled={opt.disabled}
                className="sk-select-item"
              >
                <span className="sk-select-item-body">
                  <RadixSelect.ItemText>{opt.label}</RadixSelect.ItemText>
                  {opt.description ? <span className="sk-select-item-desc">{opt.description}</span> : null}
                </span>
                <RadixSelect.ItemIndicator className="sk-select-check">
                  <Check size={14} strokeWidth={2} />
                </RadixSelect.ItemIndicator>
              </RadixSelect.Item>
            ))}
          </RadixSelect.Viewport>
        </RadixSelect.Content>
      </RadixSelect.Portal>
    </RadixSelect.Root>
  );

  if (!label && !hint && !error) return control;
  return (
    <Field label={label} htmlFor={autoId} hint={hint} error={error}>
      {control}
    </Field>
  );
}

export interface ComboboxProps {
  value: string;
  onChange: (value: string) => void;
  options: readonly SelectOption[];
  placeholder?: string;
  label?: React.ReactNode;
  hint?: React.ReactNode;
  emptyText?: string;
  allowCustomValue?: boolean;
  size?: 'sm' | 'md' | 'lg';
  disabled?: boolean;
  className?: string;
}

export function Combobox({
  value,
  onChange,
  options,
  placeholder = '输入或选择…',
  label,
  hint,
  emptyText = '无匹配项',
  allowCustomValue = true,
  size = 'md',
  disabled,
  className,
}: ComboboxProps) {
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState(value);
  const wrapRef = React.useRef<HTMLDivElement | null>(null);

  React.useEffect(() => {
    setQuery(value);
  }, [value]);

  React.useEffect(() => {
    if (!open) return;
    const onOutside = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', onOutside, true);
    return () => document.removeEventListener('pointerdown', onOutside, true);
  }, [open]);

  const filtered = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter((o) => {
      const labelText = typeof o.label === 'string' ? o.label : o.value;
      return o.value.toLowerCase().includes(q) || labelText.toLowerCase().includes(q);
    });
  }, [options, query]);

  const node = (
    <div ref={wrapRef} className={cx('sk-combobox', className)}>
      <TextField
        size={size}
        disabled={disabled}
        value={query}
        placeholder={placeholder}
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          const next = e.target.value;
          setQuery(next);
          setOpen(true);
          if (allowCustomValue) onChange(next);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !isImeComposingEvent(e)) {
            setOpen(false);
          }
        }}
        trailing={<ChevronDown size={14} strokeWidth={1.7} />}
      />
      {open ? (
        <div className="sk-combobox-list sk-scroll" role="listbox" data-state="open">
          {filtered.length === 0 ? (
            <div className="sk-combobox-empty">{emptyText}</div>
          ) : (
            filtered.map((opt) => (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={opt.value === value}
                disabled={opt.disabled}
                className="sk-combobox-item"
                onClick={() => {
                  onChange(opt.value);
                  setQuery(opt.value);
                  setOpen(false);
                }}
              >
                <span>{opt.label}</span>
                {opt.value === value ? <Check size={14} strokeWidth={2} /> : null}
              </button>
            ))
          )}
        </div>
      ) : null}
    </div>
  );

  if (!label && !hint) return node;
  return (
    <Field label={label} hint={hint}>
      {node}
    </Field>
  );
}
