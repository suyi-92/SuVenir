import React from 'react';
import { useScrollArea } from '../internal/scroll-area.ts';
import { cx, mergeRefs } from '../internal/utils.ts';

export interface StackProps extends React.HTMLAttributes<HTMLDivElement> {
  gap?: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 8;
  align?: 'start' | 'center' | 'end' | 'stretch';
}

export const Stack = React.forwardRef<HTMLDivElement, StackProps>(function Stack(
  { gap = 3, align = 'stretch', className, style, ...rest },
  ref,
) {
  return (
    <div
      ref={ref}
      className={cx('sk-stack', className)}
      style={{
        gap: gap === 0 ? 0 : `var(--sk-space-${gap})`,
        alignItems: align,
        ...style,
      }}
      {...rest}
    />
  );
});

export interface InlineProps extends React.HTMLAttributes<HTMLDivElement> {
  gap?: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 8;
  align?: 'start' | 'center' | 'end' | 'stretch' | 'baseline';
  justify?: 'start' | 'center' | 'end' | 'between';
  wrap?: boolean;
}

export const Inline = React.forwardRef<HTMLDivElement, InlineProps>(function Inline(
  { gap = 2, align = 'center', justify = 'start', wrap = false, className, style, ...rest },
  ref,
) {
  const justifyMap = { start: 'flex-start', center: 'center', end: 'flex-end', between: 'space-between' } as const;
  return (
    <div
      ref={ref}
      className={cx('sk-inline', className)}
      style={{
        gap: gap === 0 ? 0 : `var(--sk-space-${gap})`,
        alignItems: align,
        justifyContent: justifyMap[justify],
        flexWrap: wrap ? 'wrap' : 'nowrap',
        ...style,
      }}
      {...rest}
    />
  );
});

export interface TextProps extends React.HTMLAttributes<HTMLSpanElement> {
  as?: 'span' | 'p' | 'div' | 'h1' | 'h2' | 'h3' | 'h4' | 'label';
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl' | '2xl' | 'label' | 'small';
  tone?: 'default' | 'secondary' | 'muted' | 'subtle' | 'accent' | 'positive' | 'warning' | 'danger';
  weight?: 'regular' | 'medium' | 'semibold' | 'bold';
  display?: boolean;
  mono?: boolean;
  truncate?: boolean;
}

export const Text = React.forwardRef<HTMLElement, TextProps>(function Text(
  {
    as = 'span',
    size = 'md',
    tone = 'default',
    weight,
    display = false,
    mono = false,
    truncate = false,
    className,
    ...rest
  },
  ref,
) {
  const Comp = as as React.ElementType;
  const resolvedSize = size === 'small' ? 'xs' : size === 'label' ? 'sm' : size;
  const resolvedWeight = weight ?? (size === 'label' ? 'semibold' : undefined);
  return (
    <Comp
      ref={ref}
      data-size={resolvedSize}
      data-tone={tone}
      data-weight={resolvedWeight}
      data-display={display ? 'true' : undefined}
      data-mono={mono ? 'true' : undefined}
      data-truncate={truncate ? 'true' : undefined}
      className={cx('sk-text', className)}
      {...rest}
    />
  );
});

export interface DividerProps extends React.HTMLAttributes<HTMLHRElement> {
  orientation?: 'horizontal' | 'vertical';
}

export const Divider = React.forwardRef<HTMLHRElement, DividerProps>(function Divider(
  { orientation = 'horizontal', className, ...rest },
  ref,
) {
  if (orientation === 'vertical') {
    return (
      <span
        ref={ref as React.Ref<HTMLSpanElement>}
        role="separator"
        aria-orientation="vertical"
        className={cx('sk-divider-v', className)}
        {...(rest as React.HTMLAttributes<HTMLSpanElement>)}
      />
    );
  }
  return <hr ref={ref} className={cx('sk-divider', className)} {...rest} />;
});

export interface ScrollAreaProps extends React.HTMLAttributes<HTMLDivElement> {
  direction?: 'vertical' | 'horizontal' | 'both';
}

export const ScrollArea = React.forwardRef<HTMLDivElement, ScrollAreaProps>(function ScrollArea(
  { direction = 'vertical', className, ...rest },
  ref,
) {
  const bindScroll = useScrollArea<HTMLDivElement>();
  return (
    <div
      ref={mergeRefs(ref, bindScroll)}
      data-direction={direction}
      className={cx('sk-scroll-area sk-scroll', className)}
      {...rest}
    />
  );
});

export interface SettingRowProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'title'> {
  title?: React.ReactNode;
  label?: React.ReactNode;
  description?: React.ReactNode;
  control?: React.ReactNode;
  align?: 'center' | 'start';
}

export const SettingRow = React.forwardRef<HTMLDivElement, SettingRowProps>(function SettingRow(
  { title, label, description, control, children, align = 'center', className, ...rest },
  ref,
) {
  return (
    <div ref={ref} data-align={align} className={cx('sk-setting-row', className)} {...rest}>
      <div className="sk-setting-copy">
        <div className="sk-setting-title">{title ?? label}</div>
        {description ? <div className="sk-setting-desc">{description}</div> : null}
      </div>
      <div className="sk-setting-control">{control ?? children}</div>
    </div>
  );
});
