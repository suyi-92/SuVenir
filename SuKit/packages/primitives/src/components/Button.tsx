import React from 'react';
import { Loader2 } from 'lucide-react';
import { renderIcon, type IconInput, type IconName } from '../internal/icons.tsx';
import { usePointerFocus } from '../internal/input-modality.ts';
import { composeHandlers, cx, Slot } from '../internal/utils.ts';

export type ButtonVariant = 'primary' | 'accent' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'xs' | 'sm' | 'md' | 'lg';
export type ActionKind = 'create' | 'save' | 'delete' | 'cancel' | 'confirm' | 'refresh' | 'copy';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: IconInput;
  trailingIcon?: IconInput;
  loading?: boolean;
  fullWidth?: boolean;
  treatment?: 'control' | 'text';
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
    treatment = 'control',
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
  const iconSize = size === 'xs' ? 13 : size === 'sm' ? 14 : 15;
  const externalPointerFocus = (rest as Record<string, unknown>)['data-pointer-focus'];
  const hasPointerFocus = pf.pointerFocus || (externalPointerFocus !== undefined && externalPointerFocus !== false);

  return (
    <Comp
      ref={ref as React.Ref<HTMLButtonElement & HTMLElement>}
      type={asChild ? undefined : type}
      disabled={asChild ? undefined : isDisabled}
      aria-busy={loading || undefined}
      data-variant={variant}
      data-size={size}
      data-treatment={treatment}
      data-full-width={fullWidth ? 'true' : undefined}
      data-pointer-focus={hasPointerFocus ? 'true' : undefined}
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
            <Loader2 className="sk-btn-spin" size={iconSize} strokeWidth={1.8} aria-hidden="true" />
          ) : icon ? (
            <span className="sk-btn-icon" aria-hidden="true">
              {renderIcon(icon, iconSize)}
            </span>
          ) : null}
          {children != null && children !== false ? <span className="sk-btn-label">{children}</span> : null}
          {trailingIcon ? (
            <span className="sk-btn-icon" aria-hidden="true">
              {renderIcon(trailingIcon, iconSize)}
            </span>
          ) : null}
        </>
      )}
    </Comp>
  );
});

const ACTION_SPECS: Record<ActionKind, { label: string; icon?: IconName; variant: ButtonVariant }> = {
  create: { label: '新建项目', icon: 'plus', variant: 'primary' },
  save: { label: '保存更改', icon: 'check', variant: 'primary' },
  delete: { label: '删除', icon: 'trash', variant: 'danger' },
  cancel: { label: '取消', variant: 'secondary' },
  confirm: { label: '确认', variant: 'primary' },
  refresh: { label: '刷新', icon: 'refresh', variant: 'secondary' },
  copy: { label: '复制', icon: 'copy', variant: 'secondary' },
};

export interface ActionButtonProps extends Omit<ButtonProps, 'variant' | 'icon' | 'children'> {
  action: ActionKind;
  label?: string;
  emphasis?: 'default' | 'subtle';
}

export const ActionButton = React.forwardRef<HTMLButtonElement, ActionButtonProps>(function ActionButton(
  { action, label, emphasis = 'default', ...rest },
  ref,
) {
  const spec = ACTION_SPECS[action];
  return (
    <Button
      ref={ref}
      {...rest}
      variant={emphasis === 'subtle' && action !== 'delete' ? 'ghost' : spec.variant}
      icon={spec.icon}
      data-emphasis={emphasis}
      data-sk-action={action}
    >
      {label ?? spec.label}
    </Button>
  );
});

export interface IconButtonProps extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  icon: IconInput;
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
  const iconSize = size === 'xs' ? 13 : size === 'sm' ? 14 : 16;
  const externalPointerFocus = (rest as Record<string, unknown>)['data-pointer-focus'];
  const hasPointerFocus = pf.pointerFocus || (externalPointerFocus !== undefined && externalPointerFocus !== false);

  return (
    <button
      ref={ref}
      type={type}
      disabled={isDisabled}
      aria-label={label || undefined}
      aria-pressed={active || undefined}
      title={title}
      data-variant={variant}
      data-size={size}
      data-icon-only="true"
      data-active={active ? 'true' : undefined}
      data-pointer-focus={hasPointerFocus ? 'true' : undefined}
      className={cx('sk-icon-btn', className)}
      onPointerDown={composeHandlers(onPointerDown, pf.onPointerDown)}
      onFocus={composeHandlers(onFocus, pf.onFocus)}
      onKeyDown={composeHandlers(onKeyDown, pf.onKeyDown)}
      onBlur={composeHandlers(onBlur, pf.onBlur)}
      {...rest}
    >
      {loading ? <Loader2 className="sk-btn-spin" size={iconSize} strokeWidth={1.8} aria-hidden="true" /> : renderIcon(icon, iconSize)}
    </button>
  );
});
