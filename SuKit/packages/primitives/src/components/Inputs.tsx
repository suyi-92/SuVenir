import React from 'react';
import * as RadixPopover from '@radix-ui/react-popover';
import * as RadixSelect from '@radix-ui/react-select';
import { Check, ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import { cancelPendingEscape, useEscapeCancellation } from '../internal/escape-cancellation.ts';
import { renderIcon, type IconInput } from '../internal/icons.tsx';
import { isPointerInteraction, retainInputModality, shouldClearPointerFocus } from '../internal/input-modality.ts';
import { ModalScopeContext, modalSelector } from '../internal/modal-scope.ts';
import { useOwnedOpen, useOwnedPortal } from '../internal/presentation-scope.tsx';
import { useScrollArea } from '../internal/scroll-area.ts';
import { cx, mergeRefs } from '../internal/utils.ts';
import { IconButton } from './Button.tsx';

function syncAutofocus(node: HTMLInputElement | HTMLTextAreaElement | null, autoFocus?: boolean) {
  if (node) node.autofocus = Boolean(autoFocus);
}

export interface FieldProps extends React.HTMLAttributes<HTMLDivElement> {
  label?: React.ReactNode;
  labelId?: string;
  htmlFor?: string;
  hint?: React.ReactNode;
  description?: React.ReactNode;
  hideLabel?: boolean;
  error?: React.ReactNode;
  required?: boolean;
}

export const Field = React.forwardRef<HTMLDivElement, FieldProps>(function Field(
  { label, labelId, htmlFor, hint, description, hideLabel = false, error, required, className, children, ...rest },
  ref,
) {
  const helpText = hint ?? description;
  return (
    <div ref={ref} className={cx('sk-field', className)} data-invalid={error ? 'true' : undefined} {...rest}>
      {label ? (
        <label id={labelId} className={hideLabel ? 'sk-sr-only' : 'sk-field-label'} htmlFor={htmlFor}>
          <span>{label}</span>
          {required && !hideLabel ? <span className="sk-field-req" aria-hidden="true" /> : null}
        </label>
      ) : null}
      {children}
      {error ? (
        <div className="sk-field-error" role="alert">
          {error}
        </div>
      ) : helpText ? (
        <div className="sk-field-hint">{helpText}</div>
      ) : null}
    </div>
  );
});

export interface TextFieldProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'size'> {
  label?: React.ReactNode;
  hint?: React.ReactNode;
  description?: React.ReactNode;
  hideLabel?: boolean;
  error?: React.ReactNode;
  size?: 'sm' | 'md' | 'lg';
  icon?: IconInput;
  leading?: React.ReactNode;
  trailing?: React.ReactNode;
  wrapperClassName?: string;
}

export const TextField = React.forwardRef<HTMLInputElement, TextFieldProps>(function TextField(
  {
    label,
    hint,
    description,
    hideLabel = false,
    error,
    size = 'md',
    icon,
    leading,
    trailing,
    wrapperClassName,
    className,
    id,
    required,
    autoFocus,
    ...rest
  },
  ref,
) {
  const autoId = React.useId();
  const inputId = id ?? autoId;
  const resolvedLeading = leading ?? (icon ? renderIcon(icon, 15) : null);
  const control = (
    <div className={cx('sk-input-wrap', wrapperClassName)} data-size={size} data-invalid={error ? 'true' : undefined}>
      {resolvedLeading ? <span className="sk-input-affix">{resolvedLeading}</span> : null}
      <input
        ref={mergeRefs<HTMLInputElement>(ref, (node) => syncAutofocus(node, autoFocus))}
        id={inputId}
        required={required}
        autoFocus={autoFocus}
        aria-invalid={error ? true : undefined}
        className={cx('sk-input', className)}
        {...rest}
      />
      {trailing ? <span className="sk-input-affix">{trailing}</span> : null}
    </div>
  );

  if (!label && !hint && !description && !error) return control;
  return (
    <Field label={label} htmlFor={inputId} hint={hint} description={description} hideLabel={hideLabel} error={error} required={required}>
      {control}
    </Field>
  );
});

export interface SearchFieldProps extends Omit<TextFieldProps, 'leading' | 'trailing'> {
  onClear?: () => void;
  onValueChange?: (value: string) => void;
  shortcut?: string;
}

export const SearchField = React.forwardRef<HTMLInputElement, SearchFieldProps>(function SearchField(
  { value, onClear, onValueChange, onChange, shortcut, label = '搜索', hideLabel = true, placeholder = '搜索…', ...rest },
  ref,
) {
  const innerRef = React.useRef<HTMLInputElement | null>(null);
  const hasValue = typeof value === 'string' && value.length > 0;
  const handleClear = () => {
    const input = innerRef.current;
    onClear?.();
    onValueChange?.('');
    if (input) {
      input.focus({ preventScroll: true });
      queueMicrotask(() => {
        if (input.isConnected && input.ownerDocument.activeElement !== input) {
          input.focus({ preventScroll: true });
        }
      });
    }
  };

  return (
    <TextField
      ref={mergeRefs(ref, innerRef)}
      type="search"
      label={label}
      hideLabel={hideLabel}
      value={value}
      placeholder={placeholder}
      leading={<Search size={14} strokeWidth={1.7} />}
      onChange={(e) => {
        onChange?.(e);
        onValueChange?.(e.target.value);
      }}
      trailing={
        hasValue && (onClear || onValueChange) ? (
          <button
            type="button"
            className="sk-input-clear"
            aria-label="清除搜索"
            onPointerDown={(e) => {
              if (e.button === 0) e.preventDefault();
            }}
            onClick={handleClear}
          >
            <X size={13} strokeWidth={1.8} />
          </button>
        ) : shortcut ? (
          <kbd className="sk-kbd">{shortcut}</kbd>
        ) : null
      }
      {...rest}
    />
  );
});

export interface TextAreaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  label?: React.ReactNode;
  hint?: React.ReactNode;
  description?: React.ReactNode;
  hideLabel?: boolean;
  error?: React.ReactNode;
  variant?: 'default' | 'bare';
  autoResize?: boolean;
  maxAutoHeight?: number;
}

export const TextArea = React.forwardRef<HTMLTextAreaElement, TextAreaProps>(function TextArea(
  {
    label,
    hint,
    description,
    hideLabel = false,
    error,
    variant = 'default',
    autoResize = false,
    maxAutoHeight = 220,
    className,
    id,
    required,
    autoFocus,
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
  const scrollRef = useScrollArea<HTMLTextAreaElement>();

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
      ref={mergeRefs<HTMLTextAreaElement>(forwardedRef, innerRef, scrollRef, (node) => syncAutofocus(node, autoFocus))}
      id={inputId}
      required={required}
      autoFocus={autoFocus}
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

  if (!label && !hint && !description && !error) return el;
  return (
    <Field label={label} htmlFor={inputId} hint={hint} description={description} hideLabel={hideLabel} error={error} required={required}>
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
  description?: React.ReactNode;
  hideLabel?: boolean;
  error?: React.ReactNode;
  required?: boolean;
  name?: string;
  form?: string;
  autoFocus?: boolean;
  scrollButtons?: boolean;
  size?: 'sm' | 'md' | 'lg';
  disabled?: boolean;
  id?: string;
  className?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'data-testid'?: string;
}

const selectPointerScopes = new WeakMap<HTMLElement, number>();
function retainSelectPointerScope(scope: HTMLElement) {
  selectPointerScopes.set(scope, (selectPointerScopes.get(scope) ?? 0) + 1);
  scope.setAttribute('data-sk-select-pointer-scope', '');
  return () => {
    const remaining = (selectPointerScopes.get(scope) ?? 1) - 1;
    if (remaining) selectPointerScopes.set(scope, remaining);
    else {
      selectPointerScopes.delete(scope);
      scope.removeAttribute('data-sk-select-pointer-scope');
    }
  };
}

function getSelectPointerScopes(trigger: HTMLButtonElement | null, dialog: HTMLDivElement | null, doc: Document) {
  const boundary = dialog ?? trigger?.closest<HTMLElement>(modalSelector) ?? doc.body;
  const scopes = new Set<HTMLElement>([boundary]);
  for (
    let panel = trigger?.closest<HTMLElement>('[data-sk-popover-content]');
    panel;
    panel = panel.parentElement?.closest<HTMLElement>('[data-sk-popover-content]')
  ) {
    scopes.add(panel);
  }
  return scopes;
}

export function Select({
  value,
  defaultValue,
  onValueChange,
  options,
  placeholder = '请选择…',
  label,
  hint,
  description,
  hideLabel = false,
  error,
  required,
  name,
  form,
  autoFocus,
  scrollButtons = false,
  size = 'md',
  disabled,
  id,
  className,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
  'data-testid': testId,
}: SelectProps) {
  React.useLayoutEffect(() => (typeof document !== 'undefined' ? retainInputModality(document) : undefined), []);
  const viewportScroll = useScrollArea<HTMLDivElement>();
  const dialogScope = React.useContext(ModalScopeContext);
  const [pointerFocus, setPointerFocus] = React.useState(false);
  const [requestedOpen, setRequestedOpen] = React.useState(false);
  const owned = useOwnedOpen(!disabled && requestedOpen, setRequestedOpen, true);
  React.useLayoutEffect(() => {
    if (disabled && requestedOpen) setRequestedOpen(false);
  }, [disabled, requestedOpen]);
  const bindPortal = useOwnedPortal();
  const triggerRef = React.useRef<HTMLButtonElement | null>(null);
  const dismissedByPointer = React.useRef(false);
  const pointerInteracted = React.useRef(false);
  const toggledCloseByTrigger = React.useRef(false);
  const autoId = React.useId();
  const controlId = id ?? autoId;
  const labelId = label ? `${controlId}-label` : undefined;

  const encodedValue =
    value === undefined
      ? undefined
      : value !== '' || options.some((o) => o.value === '')
        ? JSON.stringify(value)
        : '';
  const encodedDefault =
    defaultValue === undefined
      ? undefined
      : defaultValue !== '' || options.some((o) => o.value === '')
        ? JSON.stringify(defaultValue)
        : '';

  const menuRef = React.useCallback(
    (menu: HTMLDivElement | null) => {
      bindPortal(menu);
      if (!menu) return;
      const releases = Array.from(
        getSelectPointerScopes(triggerRef.current, dialogScope?.current ?? null, menu.ownerDocument),
        retainSelectPointerScope,
      );
      return () => {
        releases.forEach((release) => release());
        bindPortal(null);
      };
    },
    [dialogScope, bindPortal],
  );

  React.useEffect(() => {
    if (!owned.open || !triggerRef.current) return;
    const current = triggerRef.current;
    const scopes = getSelectPointerScopes(current, dialogScope?.current ?? null, current.ownerDocument);
    const dismissForAnotherSelect = (event: PointerEvent) => {
      const next =
        event.target instanceof Element
          ? event.target.closest(
              '[data-sk-primitive="select-trigger"],.sk-combobox,[aria-haspopup="menu"],[aria-haspopup="listbox"],[aria-haspopup="dialog"]',
            )
          : null;
      if (next && next !== current && !current.contains(next) && Array.from(scopes).some((scope) => scope.contains(next))) {
        dismissedByPointer.current = true;
        setRequestedOpen(false);
      }
    };
    current.ownerDocument.addEventListener('pointerdown', dismissForAnotherSelect, true);
    return () => current.ownerDocument.removeEventListener('pointerdown', dismissForAnotherSelect, true);
  }, [owned.open, dialogScope]);

  const control = (
    <>
      {name ? <input type="hidden" name={name} form={form} disabled={disabled} value={value ?? ''} /> : null}
      <RadixSelect.Root
        value={encodedValue}
        defaultValue={encodedDefault}
        onValueChange={(next) => {
          onValueChange?.(next === '' ? '' : (JSON.parse(next) as string));
        }}
        open={!disabled && owned.open}
        onOpenChange={(next) => {
          if (disabled && next) return;
          if (next) dismissedByPointer.current = false;
          owned.changeOpen(next);
        }}
        disabled={disabled}
        required={required}
        form={form}
      >
        <RadixSelect.Trigger
          ref={triggerRef}
          id={controlId}
          autoFocus={autoFocus}
          aria-label={ariaLabel}
          aria-labelledby={ariaLabelledBy ?? labelId}
          data-sk-primitive="select-trigger"
          data-size={size}
          data-invalid={error ? 'true' : undefined}
          data-pointer-focus={pointerFocus ? '' : undefined}
          data-testid={testId}
          className={cx('sk-select-trigger', className)}
          onPointerDown={(event) => {
            if (!disabled) {
              pointerInteracted.current = true;
              setPointerFocus(true);
              if (owned.open && event.button === 0 && !event.ctrlKey) {
                toggledCloseByTrigger.current = true;
                dismissedByPointer.current = true;
                event.preventDefault();
                owned.changeOpen(false);
                return;
              }
              toggledCloseByTrigger.current = false;
            }
          }}
          onClick={(event) => {
            if (toggledCloseByTrigger.current) {
              toggledCloseByTrigger.current = false;
              event.preventDefault();
            }
          }}
          onFocus={(event) => {
            if (!disabled && isPointerInteraction(event.currentTarget.ownerDocument)) setPointerFocus(true);
          }}
          onKeyDown={(event) => {
            if (shouldClearPointerFocus(event.nativeEvent)) {
              pointerInteracted.current = false;
              setPointerFocus(false);
            }
          }}
          onBlur={(event) => {
            if (event.currentTarget.ownerDocument.activeElement !== event.currentTarget) setPointerFocus(false);
          }}
        >
          <span className="sk-select-value">
            <RadixSelect.Value placeholder={placeholder} />
          </span>
          <RadixSelect.Icon className="sk-select-chevron">
            <ChevronDown size={14} strokeWidth={1.7} />
          </RadixSelect.Icon>
        </RadixSelect.Trigger>
        {owned.active ? (
          <RadixSelect.Portal>
            <RadixSelect.Content
              ref={menuRef}
              position="popper"
              side="bottom"
              align="start"
              sideOffset={6}
              collisionPadding={12}
              className="sk-select-content"
              onPointerDownCapture={() => {
                pointerInteracted.current = true;
                setPointerFocus(true);
              }}
              onPointerUpCapture={() => {
                pointerInteracted.current = true;
                setPointerFocus(true);
              }}
              onKeyDownCapture={(event) => {
                if (shouldClearPointerFocus(event.nativeEvent)) {
                  pointerInteracted.current = false;
                  setPointerFocus(false);
                }
              }}
              onPointerDownOutside={() => {
                dismissedByPointer.current = true;
                pointerInteracted.current = true;
              }}
              onCloseAutoFocus={(event) => {
                const dismissedOutside = dismissedByPointer.current;
                dismissedByPointer.current = false;
                if (!owned.isActive()) {
                  event.preventDefault();
                } else if (dismissedOutside) {
                  event.preventDefault();
                  triggerRef.current?.blur();
                } else if (pointerInteracted.current) {
                  setPointerFocus(true);
                }
              }}
            >
              {scrollButtons ? (
                <RadixSelect.ScrollUpButton className="sk-select-scroll" aria-label="向上滚动">
                  <ChevronUp size={14} strokeWidth={1.7} />
                </RadixSelect.ScrollUpButton>
              ) : null}
              <RadixSelect.Viewport ref={viewportScroll} className="sk-select-viewport sk-scroll">
                {options.map((opt) => (
                  <RadixSelect.Item
                    key={opt.value}
                    value={JSON.stringify(opt.value)}
                    disabled={opt.disabled}
                    className="sk-select-item"
                  >
                    <span className="sk-select-item-body">
                      <RadixSelect.ItemText>
                        <span className="sk-select-item-text">{opt.label}</span>
                      </RadixSelect.ItemText>
                      {opt.description ? <span className="sk-select-item-desc">{opt.description}</span> : null}
                    </span>
                    <RadixSelect.ItemIndicator className="sk-select-check">
                      <Check size={14} strokeWidth={2} />
                    </RadixSelect.ItemIndicator>
                  </RadixSelect.Item>
                ))}
              </RadixSelect.Viewport>
              {scrollButtons ? (
                <RadixSelect.ScrollDownButton className="sk-select-scroll" aria-label="向下滚动">
                  <ChevronDown size={14} strokeWidth={1.7} />
                </RadixSelect.ScrollDownButton>
              ) : null}
            </RadixSelect.Content>
          </RadixSelect.Portal>
        ) : null}
      </RadixSelect.Root>
    </>
  );

  if (!label && !hint && !description && !error) return control;
  return (
    <Field label={label} labelId={labelId} htmlFor={controlId} hint={hint} description={description} hideLabel={hideLabel} error={error} required={required}>
      {control}
    </Field>
  );
}

export const SelectField = Select;
export type SelectFieldProps = SelectProps;

export interface ComboboxOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface ComboboxProps {
  value: string | null;
  onChange?: (value: string) => void;
  onValueChange?: (value: string | null) => void;
  options: readonly ComboboxOption[];
  placeholder?: string;
  label?: React.ReactNode;
  hint?: React.ReactNode;
  description?: React.ReactNode;
  hideLabel?: boolean;
  error?: React.ReactNode;
  required?: boolean;
  name?: string;
  form?: string;
  autoFocus?: boolean;
  clearable?: boolean;
  allowCustomValue?: boolean;
  maxLength?: number;
  emptyText?: string;
  size?: 'sm' | 'md' | 'lg';
  disabled?: boolean;
  id?: string;
  className?: string;
}

function encodeIdentity(value: string) {
  return value
    .split('')
    .map((character) => character.charCodeAt(0).toString(16))
    .join('-');
}

export function Combobox({
  value,
  onChange,
  onValueChange,
  options,
  placeholder = '搜索并选择…',
  label,
  hint,
  description,
  hideLabel = false,
  error,
  required,
  name,
  form,
  autoFocus,
  clearable = true,
  allowCustomValue = false,
  maxLength,
  emptyText = '没有匹配的选项',
  size = 'md',
  disabled = false,
  id,
  className,
}: ComboboxProps) {
  const valid = React.useMemo(() => {
    const counts = new Map<string, number>();
    for (const o of options) {
      if (typeof o?.value === 'string' && o.value !== '') counts.set(o.value, (counts.get(o.value) ?? 0) + 1);
    }
    return options.filter((o) => typeof o?.value === 'string' && o.value !== '' && counts.get(o.value) === 1 && typeof o.label === 'string');
  }, [options]);

  const selected = valid.find((o) => o.value === value);
  const committed = (allowCustomValue ? value : selected?.value) ?? '';
  const display = allowCustomValue ? committed : selected?.label ?? (value === null || value === '' ? '' : '当前选项不可用');

  const [requestedOpen, setRequestedOpen] = React.useState(false);
  const [query, setQuery] = React.useState<string | null>(null);
  const [active, setActive] = React.useState<string | null>(null);
  const ownedPortal = useOwnedPortal();
  const inputRef = React.useRef<HTMLInputElement | null>(null);
  const anchorRef = React.useRef<HTMLDivElement | null>(null);
  const listRef = React.useRef<HTMLDivElement | null>(null);
  const scrollRef = useScrollArea<HTMLDivElement>(listRef);
  const composingRef = React.useRef(false);
  const cancelCompRef = React.useRef(false);
  const autoId = React.useId();
  const inputId = id ?? autoId;
  const listId = `${inputId}-list`;

  const emit = React.useCallback(
    (next: string | null) => {
      onValueChange?.(next);
      onChange?.(next ?? '');
    },
    [onChange, onValueChange],
  );

  const close = React.useCallback(() => {
    setRequestedOpen(false);
    setQuery(null);
    setActive(null);
    if (composingRef.current) {
      cancelCompRef.current = true;
      composingRef.current = false;
    }
  }, []);

  const { open, active: present } = useOwnedOpen(
    requestedOpen,
    (next) => {
      if (!next) close();
    },
    true,
  );
  const expanded = open && !disabled;

  const search = allowCustomValue && query !== null && !composingRef.current ? display : query;
  const filtered = valid.filter((o) => search === null || o.label.toLowerCase().includes(search.trim().toLowerCase()));
  const enabled = filtered.filter((o) => !o.disabled);
  const activeOption = expanded ? (enabled.find((o) => o.value === active) ?? (allowCustomValue ? undefined : enabled[0])) : undefined;
  const activeId = activeOption ? `${listId}-${encodeIdentity(activeOption.value)}` : undefined;

  const show = () => {
    if (present && !disabled) {
      setRequestedOpen(true);
      setActive(!allowCustomValue && selected && !selected.disabled ? selected.value : null);
    }
  };

  const edit = (text: string) => {
    setQuery(text);
    setActive(null);
    setRequestedOpen(true);
    if (allowCustomValue && present && !composingRef.current) {
      const next = text || null;
      if (next !== value) emit(next);
    }
  };

  const cancel = React.useCallback(
    (event: KeyboardEvent) => {
      if (composingRef.current || event.isComposing || event.keyCode === 229) return true;
      if (!expanded && query === null) return false;
      close();
      return true;
    },
    [expanded, query, close],
  );
  useEscapeCancellation(inputRef, cancel, true);

  React.useLayoutEffect(() => {
    if (!allowCustomValue || composingRef.current) close();
  }, [value, allowCustomValue, close]);

  React.useLayoutEffect(() => {
    close();
  }, [disabled, close]);

  const request = (next: string | null) => {
    close();
    if (present && !disabled && next !== value && (next === null || valid.some((o) => o.value === next && !o.disabled))) {
      emit(next);
    }
  };

  const move = (dir: 1 | -1) => {
    if (!expanded) show();
    if (!expanded && !allowCustomValue && selected && !selected.disabled) return;
    const index = enabled.findIndex((o) => o.value === activeOption?.value);
    const next = index < 0 ? (dir === 1 ? 0 : enabled.length - 1) : Math.max(0, Math.min(enabled.length - 1, index + dir));
    setActive(enabled[next]?.value ?? null);
  };

  const bindList = React.useCallback(
    (node: HTMLDivElement | null) => {
      scrollRef(node);
      ownedPortal(node);
    },
    [scrollRef, ownedPortal],
  );

  const labelString = typeof label === 'string' ? label : '选项';

  const node = (
    <>
      {name ? <input type="hidden" name={name} form={form} disabled={disabled} value={committed} /> : null}
      <RadixPopover.Root
        modal={false}
        open={expanded}
        onOpenChange={(next) => {
          if (next) show();
          else close();
        }}
      >
        <RadixPopover.Anchor asChild>
          <div ref={anchorRef} className={cx('sk-input-wrap sk-combobox', className)} data-size={size}>
            <input
              ref={(el) => {
                inputRef.current = el;
                syncAutofocus(el, autoFocus);
              }}
              id={inputId}
              className="sk-input sk-combobox-input"
              type="text"
              role="combobox"
              autoComplete="off"
              spellCheck={false}
              value={allowCustomValue && !composingRef.current ? display : (query ?? display)}
              disabled={disabled}
              form={form}
              autoFocus={autoFocus}
              placeholder={placeholder}
              maxLength={maxLength}
              aria-autocomplete="list"
              aria-haspopup="listbox"
              aria-expanded={expanded}
              aria-controls={expanded ? listId : undefined}
              aria-activedescendant={activeId}
              aria-required={required || undefined}
              onClick={() => {
                if (!composingRef.current) cancelCompRef.current = false;
                if (!expanded) show();
              }}
              onChange={(event) => {
                if (!disabled && !cancelCompRef.current && event.currentTarget.ownerDocument.activeElement === event.currentTarget) {
                  edit(event.currentTarget.value);
                }
              }}
              onCompositionStart={() => {
                if (!disabled) {
                  composingRef.current = true;
                  cancelCompRef.current = false;
                }
              }}
              onPaste={() => {
                if (!composingRef.current) cancelCompRef.current = false;
              }}
              onCut={() => {
                if (!composingRef.current) cancelCompRef.current = false;
              }}
              onCompositionEnd={(event) => {
                composingRef.current = false;
                if (!cancelCompRef.current && !disabled && event.currentTarget === event.currentTarget.ownerDocument.activeElement) {
                  edit(event.currentTarget.value);
                } else {
                  close();
                }
              }}
              onBlur={(event) => {
                if (event.relatedTarget instanceof Node && (anchorRef.current?.contains(event.relatedTarget) || listRef.current?.contains(event.relatedTarget))) {
                  return;
                }
                close();
              }}
              onKeyDown={(event) => {
                if (composingRef.current || event.nativeEvent.isComposing || event.keyCode === 229) {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    event.stopPropagation();
                  }
                  return;
                }
                if (event.key === 'Escape' && cancel(event.nativeEvent)) {
                  event.preventDefault();
                  event.stopPropagation();
                } else if (event.key === 'Tab') {
                  close();
                } else if (event.key === 'Enter' && expanded) {
                  if (activeOption) {
                    event.preventDefault();
                    request(activeOption.value);
                  } else if (allowCustomValue) {
                    close();
                  } else {
                    event.preventDefault();
                  }
                } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
                  event.preventDefault();
                  move(event.key === 'ArrowDown' ? 1 : -1);
                } else if (!event.ctrlKey && !event.metaKey && !event.altKey) {
                  cancelCompRef.current = false;
                }
              }}
            />
            <span className="sk-input-affix">
              {clearable && value !== null && value !== '' ? (
                <IconButton
                  size="xs"
                  icon="close"
                  label={`清除${labelString}选择`}
                  disabled={disabled}
                  onPointerDown={(e) => {
                    if (e.button === 0) e.preventDefault();
                  }}
                  onClick={() => {
                    request(null);
                    inputRef.current?.focus({ preventScroll: true });
                  }}
                />
              ) : null}
              <IconButton
                size="xs"
                icon={<ChevronDown size={14} strokeWidth={1.7} />}
                tabIndex={-1}
                label={`${expanded ? '收起' : '展开'}${labelString}候选`}
                disabled={disabled}
                aria-expanded={expanded}
                aria-controls={expanded ? listId : undefined}
                onPointerDown={(e) => {
                  if (e.button === 0) e.preventDefault();
                }}
                onClick={() => {
                  if (expanded) close();
                  else show();
                  inputRef.current?.focus({ preventScroll: true });
                }}
              />
            </span>
          </div>
        </RadixPopover.Anchor>
        {present ? (
          <RadixPopover.Portal>
            <RadixPopover.Content
              ref={bindList}
              id={listId}
              role="listbox"
              aria-label={`${labelString}候选`}
              className="sk-combobox-list sk-scroll"
              side="bottom"
              align="start"
              sideOffset={4}
              sticky="partial"
              collisionPadding={{ top: 36, bottom: 8, left: 12, right: 12 }}
              tabIndex={-1}
              onOpenAutoFocus={(e) => e.preventDefault()}
              onCloseAutoFocus={(e) => e.preventDefault()}
              onEscapeKeyDown={cancelPendingEscape}
              onInteractOutside={(e) => {
                if (e.target instanceof Node && anchorRef.current?.contains(e.target)) e.preventDefault();
              }}
              onPointerDown={(e) => {
                if (e.button === 0) e.preventDefault();
              }}
            >
              {filtered.map((opt) => (
                <div
                  key={opt.value}
                  id={`${listId}-${encodeIdentity(opt.value)}`}
                  role="option"
                  aria-selected={opt.value === value}
                  aria-disabled={opt.disabled || undefined}
                  data-highlighted={opt.value === activeOption?.value ? 'true' : undefined}
                  className="sk-combobox-item"
                  onPointerMove={() => {
                    if (!opt.disabled) setActive(opt.value);
                  }}
                  onClick={() => {
                    if (!opt.disabled) {
                      request(opt.value);
                      inputRef.current?.focus({ preventScroll: true });
                    }
                  }}
                >
                  <span>{opt.label}</span>
                  {opt.value === value ? <Check size={14} strokeWidth={2} /> : null}
                </div>
              ))}
              {filtered.length === 0 ? (
                <div className="sk-combobox-empty" role="status">
                  {emptyText}
                </div>
              ) : null}
            </RadixPopover.Content>
          </RadixPopover.Portal>
        ) : null}
      </RadixPopover.Root>
    </>
  );

  if (!label && !hint && !description && !error) return node;
  return (
    <Field label={label} htmlFor={inputId} hint={hint} description={description} hideLabel={hideLabel} error={error} required={required}>
      {node}
    </Field>
  );
}
