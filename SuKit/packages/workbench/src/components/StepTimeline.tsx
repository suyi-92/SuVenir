import React from 'react';
import { Check, ChevronRight, Circle, Loader2, XCircle } from 'lucide-react';
import { cx } from '@sukit/primitives';

export type StepStatus = 'pending' | 'running' | 'done' | 'error';

export interface StepTimelineItem {
  id: string;
  title: React.ReactNode;
  detail?: React.ReactNode;
  meta?: React.ReactNode;
  status?: StepStatus;
  content?: React.ReactNode;
  defaultExpanded?: boolean;
}

export interface StepTimelineProps extends React.HTMLAttributes<HTMLDivElement> {
  items: readonly StepTimelineItem[];
}

export function StepTimeline({ items, className, ...rest }: StepTimelineProps) {
  const [expanded, setExpanded] = React.useState<Record<string, boolean>>(() => {
    const init: Record<string, boolean> = {};
    for (const item of items) {
      if (item.defaultExpanded) init[item.id] = true;
    }
    return init;
  });

  return (
    <div className={cx('sk-timeline', className)} {...rest}>
      {items.map((item, idx) => {
        const status = item.status ?? 'done';
        const isExpandable = Boolean(item.content);
        const isOpen = Boolean(expanded[item.id]);
        return (
          <div key={item.id} className="sk-timeline-item" data-status={status} data-last={idx === items.length - 1 ? 'true' : undefined}>
            <div className="sk-timeline-rail" aria-hidden="true">
              <span className="sk-timeline-dot">
                {status === 'running' ? (
                  <Loader2 className="sk-btn-spin" size={11} strokeWidth={2.2} />
                ) : status === 'done' ? (
                  <Check size={10} strokeWidth={2.5} />
                ) : status === 'error' ? (
                  <XCircle size={11} strokeWidth={2.2} />
                ) : (
                  <Circle size={8} strokeWidth={2.2} />
                )}
              </span>
              {idx < items.length - 1 ? <span className="sk-timeline-line" /> : null}
            </div>
            <div className="sk-timeline-body">
              <div
                className="sk-timeline-row"
                data-clickable={isExpandable ? 'true' : undefined}
                onClick={
                  isExpandable
                    ? () => setExpanded((prev) => ({ ...prev, [item.id]: !prev[item.id] }))
                    : undefined
                }
              >
                {isExpandable ? (
                  <ChevronRight className="sk-timeline-chev" data-open={isOpen ? 'true' : undefined} size={13} strokeWidth={1.8} />
                ) : null}
                <span className="sk-timeline-title">{item.title}</span>
                {item.detail ? <span className="sk-timeline-detail">{item.detail}</span> : null}
                {item.meta ? <span className="sk-timeline-meta">{item.meta}</span> : null}
              </div>
              {isExpandable && isOpen ? <div className="sk-timeline-content">{item.content}</div> : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}
