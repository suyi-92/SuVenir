import React from 'react';
import { Loader2 } from 'lucide-react';
import { usePointerFocus } from '../internal/input-modality.ts';
import { composeHandlers, cx, Slot } from '../internal/utils.ts';

export type ButtonVariant = 'primary' | 'accent' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'xs' | 'sm' | 'md' | 'lg';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: React.ReactNode;
  trailingIcon?: React.ReactNode;
  loading?: boolean;
  fullWidth?: boolean;
  asChild?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = 'secondary',
    size = 'md',
    icon,
    trailingIcon,
    loading = false,
    fullWidth = false,
    asChild = false,
    disabled,
    type = 'button',
    className,
    children,
    onPointerDown,
    onFocus,
    onKeyDown,
    onBlur,
    ...rest
  },
  ref,
) {
  const isDisabled = Boolean(disabled || loading);
  const pf = usePointerFocus(isDisabled);
  const Comp = asChild ? Slot : 'button';

  return (
    <Comp
      ref={ref as React.Ref<HTMLButtonElement & HTMLElement>}
      type={asChild ? undefined : type}
      disabled={asChild ? undefined : isDisabled}
      aria-busy={loading || undefined}
      data-variant={variant}
      data-size={size}
      data-full-width={fullWidth ? 'true' : undefined}
      className={cx('sk-btn', className)}
      onPointerDown={composeHandlers(onPointerDown, pf.onPointerDown)}
      onFocus={composeHandlers(onFocus, pf.onFocus)}
      onKeyDown={composeHandlers(onKeyDown, pf.onKeyDown)}
      onBlur={composeHandlers(onBlur, pf.onBlur)}
      {...(rest as Record<string, unknown>)}
    >
      {asChild ? (
        children
      ) : (
        <>
          {loading ? (
            <Loader2 className="sk-btn-spin" size={size === 'xs' ? 13 : 15} strokeWidth={1.8} aria-hidden="true" />
          ) : icon ? (
            <span className="sk-btn-icon" aria-hidden="true">
              {icon}
            </span>
          ) : null}
          {children != null && children !== false ? <span className="sk-btn-label">{children}</span> : null}
          {trailingIcon ? (
            <span className="sk-btn-icon" aria-hidden="true">
              {trailingIcon}
            </span>
          ) : null}
        </>
      )}
    </Comp>
  );
});

export interface IconButtonProps extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  icon: React.ReactNode;
  label: string;
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  active?: boolean;
}

export const IconButton = React.forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  {
    icon,
    label,
    variant = 'ghost',
    size = 'md',
    loading = false,
    active = false,
    disabled,
    type = 'button',
    title,
    className,
    onPointerDown,
    onFocus,
    onKeyDown,
    onBlur,
    ...rest
  },
  ref,
) {
  const isDisabled = Boolean(disabled || loading);
  const pf = usePointerFocus(isDisabled);

  return (
    <button
      ref={ref}
      type={type}
      disabled={isDisabled}
      aria-label={label}
      aria-pressed={active || undefined}
      title={title ?? label}
      data-variant={variant}
      data-size={size}
      data-active={active ? 'true' : undefined}
      className={cx('sk-icon-btn', className)}
      onPointerDown={composeHandlers(onPointerDown, pf.onPointerDown)}
      onFocus={composeHandlers(onFocus, pf.onFocus)}
      onKeyDown={composeHandlers(onKeyDown, pf.onKeyDown)}
      onBlur={composeHandlers(onBlur, pf.onBlur)}
      {...rest}
    >
      {loading ? <Loader2 className="sk-btn-spin" size={14} strokeWidth={1.8} aria-hidden="true" /> : icon}
    </button>
  );
});
