import React from 'react';
import * as RadixCollapsible from '@radix-ui/react-collapsible';
import * as RadixProgress from '@radix-ui/react-progress';
import { AlertCircle, AlertTriangle, CheckCircle2, ChevronRight, Info, Loader2, X } from 'lucide-react';
import { renderIcon, type IconInput } from '../internal/icons.tsx';
import { cx } from '../internal/utils.ts';

export type Tone = 'neutral' | 'accent' | 'positive' | 'warning' | 'danger' | 'info';

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  tone?: Tone;
  dot?: boolean;
}

export const Badge = React.forwardRef<HTMLSpanElement, BadgeProps>(function Badge(
  { tone = 'neutral', dot = false, className, children, ...rest },
  ref,
) {
  return (
    <span ref={ref} data-tone={tone} className={cx('sk-badge', className)} {...rest}>
      {dot ? <span className="sk-badge-dot" aria-hidden="true" /> : null}
      {children}
    </span>
  );
});

export interface NoticeProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'title'> {
  tone?: Tone;
  title?: React.ReactNode;
  action?: React.ReactNode;
  announce?: boolean;
  onDismiss?: () => void;
  dismissLabel?: string;
}

export const Notice = React.forwardRef<HTMLDivElement, NoticeProps>(function Notice(
  { tone = 'info', title, action, announce = true, onDismiss, dismissLabel = '关闭提示', className, children, ...rest },
  ref,
) {
  const Icon =
    tone === 'positive'
      ? CheckCircle2
      : tone === 'warning'
        ? AlertTriangle
        : tone === 'danger'
          ? AlertCircle
          : Info;

  return (
    <div
      ref={ref}
      role={announce ? (tone === 'danger' ? 'alert' : 'status') : undefined}
      data-tone={tone}
      className={cx('sk-notice', className)}
      {...rest}
    >
      <span className="sk-notice-icon" aria-hidden="true">
        <Icon size={15} strokeWidth={1.8} />
      </span>
      <div className="sk-notice-body">
        {title ? <div className="sk-notice-title">{title}</div> : null}
        <div className="sk-notice-text">{children}</div>
      </div>
      {action ? <div className="sk-notice-action">{action}</div> : null}
      {onDismiss ? (
        <button type="button" className="sk-notice-dismiss" aria-label={dismissLabel} onClick={onDismiss}>
          <X size={14} strokeWidth={1.8} />
        </button>
      ) : null}
    </div>
  );
});

export interface SpinnerProps extends React.HTMLAttributes<HTMLSpanElement> {
  size?: number;
  label?: string;
}

export const Spinner = React.forwardRef<HTMLSpanElement, SpinnerProps>(function Spinner(
  { size = 16, label, className, ...rest },
  ref,
) {
  return (
    <span ref={ref} role="status" className={cx('sk-spinner', className)} {...rest}>
      <Loader2 className="sk-btn-spin" size={size} strokeWidth={1.8} aria-hidden="true" />
      {label ? <span>{label}</span> : null}
    </span>
  );
});

export interface ProgressProps extends React.HTMLAttributes<HTMLDivElement> {
  value?: number | null;
  max?: number;
  label?: React.ReactNode;
  description?: React.ReactNode;
  tone?: 'accent' | 'positive' | 'warning' | 'danger';
}

export const Progress = React.forwardRef<HTMLDivElement, ProgressProps>(function Progress(
  { value, max = 100, label, description, tone = 'accent', className, ...rest },
  ref,
) {
  const determinate = typeof value === 'number' && Number.isFinite(value);
  const pct = determinate ? Math.max(0, Math.min(100, (value / max) * 100)) : 35;
  const bar = (
    <RadixProgress.Root
      ref={ref}
      value={determinate ? value : null}
      max={max}
      aria-label={typeof label === 'string' ? label : undefined}
      data-tone={tone}
      data-indeterminate={!determinate ? 'true' : undefined}
      className={cx('sk-progress', className)}
      {...rest}
    >
      <RadixProgress.Indicator
        className="sk-progress-fill"
        style={determinate ? { transform: `translateX(-${100 - pct}%)` } : undefined}
      />
    </RadixProgress.Root>
  );
  if (!label && !description) return bar;
  return (
    <div className="sk-progress-wrap">
      {label ? (
        <div className="sk-progress-head">
          <span className="sk-progress-label">{label}</span>
          {determinate ? <span className="sk-progress-pct">{Math.round(pct)}%</span> : null}
        </div>
      ) : null}
      {bar}
      {description ? <div className="sk-progress-desc">{description}</div> : null}
    </div>
  );
});

export interface EmptyStateProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'title'> {
  icon?: IconInput;
  title: React.ReactNode;
  description?: React.ReactNode;
  action?: React.ReactNode;
}

export const EmptyState = React.forwardRef<HTMLDivElement, EmptyStateProps>(function EmptyState(
  { icon = 'folder', title, description, action, className, ...rest },
  ref,
) {
  return (
    <div ref={ref} className={cx('sk-empty', className)} {...rest}>
      {icon ? <div className="sk-empty-icon">{renderIcon(icon, 24)}</div> : null}
      <div className="sk-empty-title">{title}</div>
      {description ? <div className="sk-empty-desc">{description}</div> : null}
      {action ? <div className="sk-empty-action">{action}</div> : null}
    </div>
  );
});

export const Kbd = React.forwardRef<HTMLElement, React.HTMLAttributes<HTMLElement>>(function Kbd(
  { className, ...rest },
  ref,
) {
  return <kbd ref={ref} className={cx('sk-kbd', className)} {...rest} />;
});

export interface CollapsibleProps {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  title?: React.ReactNode;
  meta?: React.ReactNode;
  flush?: boolean;
  className?: string;
  children: React.ReactNode;
}

export function Collapsible({
  open,
  defaultOpen = false,
  onOpenChange,
  title,
  meta,
  flush = false,
  className,
  children,
}: CollapsibleProps) {
  return (
    <RadixCollapsible.Root
      open={open}
      defaultOpen={defaultOpen}
      onOpenChange={onOpenChange}
      data-flush={flush ? 'true' : undefined}
      className={cx('sk-collapsible', className)}
    >
      {title !== undefined ? (
        <>
          <RadixCollapsible.Trigger className="sk-collapsible-trigger">
            <ChevronRight className="sk-collapsible-chevron" size={14} strokeWidth={1.8} />
            <span className="sk-collapsible-title">{title}</span>
            {meta ? <span className="sk-collapsible-meta">{meta}</span> : null}
          </RadixCollapsible.Trigger>
          <RadixCollapsible.Content className="sk-collapsible-content">{children}</RadixCollapsible.Content>
        </>
      ) : (
        children
      )}
    </RadixCollapsible.Root>
  );
}
