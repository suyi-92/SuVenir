import React from 'react';
import * as RadixTabs from '@radix-ui/react-tabs';
import { renderIcon, type IconInput } from '../internal/icons.tsx';
import { retainInputModality, shouldClearPointerFocus, usePointerFocus } from '../internal/input-modality.ts';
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
  React.useLayoutEffect(() => (typeof document !== 'undefined' ? retainInputModality(document) : undefined), []);
  const buttonRefs = React.useRef<Array<HTMLButtonElement | null>>([]);
  const handleSelect = (next: T) => {
    onChange?.(next);
    onValueChange?.(next);
  };
  const enabledIndices = options.reduce<number[]>((acc, opt, idx) => {
    if (!opt.disabled) acc.push(idx);
    return acc;
  }, []);
  const selectedIndex = options.findIndex((opt) => opt.value === value && !opt.disabled);
  const tabbableIndex = selectedIndex >= 0 ? selectedIndex : (enabledIndices[0] ?? -1);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, currentIdx: number) => {
    if (shouldClearPointerFocus(event.nativeEvent)) {
      event.currentTarget.removeAttribute('data-pointer-focus');
    }
    if (enabledIndices.length === 0) return;
    let targetIdx: number | undefined;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      const pos = enabledIndices.indexOf(currentIdx);
      targetIdx = enabledIndices[(pos + 1) % enabledIndices.length];
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      const pos = enabledIndices.indexOf(currentIdx);
      targetIdx = enabledIndices[(pos - 1 + enabledIndices.length) % enabledIndices.length];
    } else if (event.key === 'Home') {
      targetIdx = enabledIndices[0];
    } else if (event.key === 'End') {
      targetIdx = enabledIndices[enabledIndices.length - 1];
    }
    if (targetIdx === undefined || targetIdx === currentIdx) return;
    event.preventDefault();
    const nextOpt = options[targetIdx];
    if (!nextOpt) return;
    handleSelect(nextOpt.value);
    const nextBtn = buttonRefs.current[targetIdx];
    if (nextBtn) {
      nextBtn.removeAttribute('data-pointer-focus');
      nextBtn.focus();
    }
  };

  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel ?? label}
      data-size={size}
      data-full-width={fullWidth ? 'true' : undefined}
      className={cx('sk-segmented', className)}
    >
      {options.map((opt, idx) => {
        const selected = opt.value === value;
        return (
          <button
            key={opt.value}
            ref={(el) => {
              buttonRefs.current[idx] = el;
            }}
            type="button"
            role="radio"
            tabIndex={opt.disabled ? -1 : idx === tabbableIndex ? 0 : -1}
            aria-checked={selected}
            aria-pressed={selected}
            disabled={opt.disabled}
            data-selected={selected ? 'true' : undefined}
            className="sk-segmented-item"
            onPointerDown={(e) => {
              if (!opt.disabled) e.currentTarget.setAttribute('data-pointer-focus', '');
            }}
            onBlur={(e) => {
              if (e.currentTarget.ownerDocument.activeElement !== e.currentTarget) {
                e.currentTarget.removeAttribute('data-pointer-focus');
              }
            }}
            onKeyDown={(e) => handleKeyDown(e, idx)}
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
              <TabsTrigger
                key={item.value}
                value={item.value}
                disabled={item.disabled}
              >
                {item.icon ? <span className="sk-tabs-icon" aria-hidden="true">{renderIcon(item.icon, 14)}</span> : null}
                <span>{item.label}</span>
                {item.badge ? <span className="sk-tabs-badge">{item.badge}</span> : null}
              </TabsTrigger>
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
  function TabsTrigger({ className, disabled, onPointerDown, onFocus, onKeyDown, onBlur, ...rest }, ref) {
    const pf = usePointerFocus(Boolean(disabled));
    return (
      <RadixTabs.Trigger
        ref={ref}
        disabled={disabled}
        data-pointer-focus={pf.pointerFocus ? '' : undefined}
        className={cx('sk-tabs-trigger', className)}
        onPointerDown={composeHandlers(onPointerDown, pf.onPointerDown)}
        onFocus={composeHandlers(onFocus, pf.onFocus)}
        onKeyDown={composeHandlers(onKeyDown, pf.onKeyDown)}
        onBlur={composeHandlers(onBlur, pf.onBlur)}
        {...rest}
      />
    );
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
