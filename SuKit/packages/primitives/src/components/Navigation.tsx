import React from 'react';
import * as RadixTabs from '@radix-ui/react-tabs';
import { renderIcon, type IconInput } from '../internal/icons.tsx';
import { usePointerFocus } from '../internal/input-modality.ts';
import { composeHandlers, cx } from '../internal/utils.ts';

export interface NavItemProps extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  label: React.ReactNode;
  leading?: React.ReactNode;
  trailing?: React.ReactNode;
  hoverActions?: React.ReactNode;
  active?: boolean;
  compact?: boolean;
}

export const NavItem = React.forwardRef<HTMLButtonElement, NavItemProps>(function NavItem(
  {
    label,
    leading,
    trailing,
    hoverActions,
    active = false,
    compact = false,
    disabled,
    type = 'button',
    className,
    onPointerDown,
    onFocus,
    onKeyDown,
    onBlur,
    ...rest
  },
  ref,
) {
  const pf = usePointerFocus(Boolean(disabled));
  return (
    <div className={cx('sk-nav-row', className)} data-active={active ? 'true' : undefined} data-compact={compact ? 'true' : undefined}>
      <button
        ref={ref}
        type={type}
        disabled={disabled}
        aria-current={active ? 'page' : undefined}
        data-pointer-focus={pf.pointerFocus ? '' : undefined}
        className="sk-nav-btn"
        onPointerDown={composeHandlers(onPointerDown, pf.onPointerDown)}
        onFocus={composeHandlers(onFocus, pf.onFocus)}
        onKeyDown={composeHandlers(onKeyDown, pf.onKeyDown)}
        onBlur={composeHandlers(onBlur, pf.onBlur)}
        {...rest}
      >
        {leading ? <span className="sk-nav-leading" aria-hidden="true">{leading}</span> : null}
        <span className="sk-nav-label">{label}</span>
        {trailing ? <span className="sk-nav-trailing">{trailing}</span> : null}
      </button>
      {hoverActions ? <div className="sk-nav-hover-actions">{hoverActions}</div> : null}
    </div>
  );
});

export interface SegmentedOption<T extends string = string> {
  value: T;
  label: React.ReactNode;
  icon?: IconInput;
  disabled?: boolean;
}

export interface SegmentedControlProps<T extends string = string> {
  value: T;
  onChange?: (value: T) => void;
  onValueChange?: (value: T) => void;
  options: readonly SegmentedOption<T>[];
  label?: string;
  size?: 'sm' | 'md';
  fullWidth?: boolean;
  className?: string;
  'aria-label'?: string;
}

export function SegmentedControl<T extends string = string>({
  value,
  onChange,
  onValueChange,
  options,
  label,
  size = 'md',
  fullWidth = false,
  className,
  'aria-label': ariaLabel,
}: SegmentedControlProps<T>) {
  const handleSelect = (next: T) => {
    onChange?.(next);
    onValueChange?.(next);
  };
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel ?? label}
      data-size={size}
      data-full-width={fullWidth ? 'true' : undefined}
      className={cx('sk-segmented', className)}
    >
      {options.map((opt) => {
        const selected = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-pressed={selected}
            disabled={opt.disabled}
            data-selected={selected ? 'true' : undefined}
            className="sk-segmented-item"
            onClick={() => handleSelect(opt.value)}
          >
            {opt.icon ? <span className="sk-segmented-icon" aria-hidden="true">{renderIcon(opt.icon, 14)}</span> : null}
            <span>{opt.label}</span>
          </button>
        );
      })}
    </div>
  );
}

export interface TabItem {
  value: string;
  label: React.ReactNode;
  icon?: IconInput;
  badge?: React.ReactNode;
  disabled?: boolean;
  content: React.ReactNode;
}

export interface TabsProps {
  value?: string | null;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  items?: readonly TabItem[];
  label?: string;
  variant?: 'underline' | 'pill';
  className?: string;
  children?: React.ReactNode;
}

function TabsRoot({
  value,
  defaultValue,
  onValueChange,
  items,
  label,
  variant = 'underline',
  className,
  children,
}: TabsProps) {
  return (
    <RadixTabs.Root
      value={value ?? undefined}
      defaultValue={defaultValue ?? items?.[0]?.value}
      onValueChange={onValueChange}
      data-variant={variant}
      className={cx('sk-tabs', className)}
    >
      {items ? (
        <>
          <RadixTabs.List aria-label={label} className="sk-tabs-list">
            {items.map((item) => (
              <RadixTabs.Trigger
                key={item.value}
                value={item.value}
                disabled={item.disabled}
                className="sk-tabs-trigger"
              >
                {item.icon ? <span className="sk-tabs-icon" aria-hidden="true">{renderIcon(item.icon, 14)}</span> : null}
                <span>{item.label}</span>
                {item.badge ? <span className="sk-tabs-badge">{item.badge}</span> : null}
              </RadixTabs.Trigger>
            ))}
          </RadixTabs.List>
          {items.map((item) => (
            <RadixTabs.Content key={item.value} value={item.value} className="sk-tabs-content">
              {item.content}
            </RadixTabs.Content>
          ))}
        </>
      ) : (
        children
      )}
    </RadixTabs.Root>
  );
}

const TabsList = React.forwardRef<HTMLDivElement, React.ComponentPropsWithoutRef<typeof RadixTabs.List>>(
  function TabsList({ className, ...rest }, ref) {
    return <RadixTabs.List ref={ref} className={cx('sk-tabs-list', className)} {...rest} />;
  },
);

const TabsTrigger = React.forwardRef<HTMLButtonElement, React.ComponentPropsWithoutRef<typeof RadixTabs.Trigger>>(
  function TabsTrigger({ className, ...rest }, ref) {
    return <RadixTabs.Trigger ref={ref} className={cx('sk-tabs-trigger', className)} {...rest} />;
  },
);

const TabsContent = React.forwardRef<HTMLDivElement, React.ComponentPropsWithoutRef<typeof RadixTabs.Content>>(
  function TabsContent({ className, ...rest }, ref) {
    return <RadixTabs.Content ref={ref} className={cx('sk-tabs-content', className)} {...rest} />;
  },
);

export const Tabs = Object.assign(TabsRoot, {
  Root: TabsRoot,
  List: TabsList,
  Trigger: TabsTrigger,
  Content: TabsContent,
});
