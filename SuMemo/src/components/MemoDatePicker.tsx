import React from 'react';
import { Calendar, ChevronLeft, ChevronRight, X } from 'lucide-react';
import { IconButton, Inline, Tooltip } from '@sukit/primitives';
import {
  buildMonthGrid,
  formatFullDateSummary,
  isSameLocalDay,
  resolveQuickDatePreset,
  type QuickDatePreset,
} from '../lib/memoLogic.ts';

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'] as const;

const QUICK_PRESETS: ReadonlyArray<{ key: QuickDatePreset; label: string }> = [
  { key: 'today', label: '今天' },
  { key: 'tomorrow', label: '明天' },
  { key: 'dayAfter', label: '后天' },
  { key: 'nextWeek', label: '一周后' },
];

export interface MemoDatePickerProps {
  value: number | null;
  onChange: (nextDueAt: number | null) => void;
}

export function MemoDatePicker({ value, onChange }: MemoDatePickerProps) {
  const nowMs = Date.now();
  const [viewMonth, setViewMonth] = React.useState(() => {
    const base = value !== null ? new Date(value) : new Date(nowMs);
    return { year: base.getFullYear(), month: base.getMonth() };
  });

  React.useEffect(() => {
    if (value !== null) {
      const d = new Date(value);
      if (!Number.isNaN(d.getTime())) {
        setViewMonth({ year: d.getFullYear(), month: d.getMonth() });
      }
    }
  }, [value]);

  const cells = React.useMemo(
    () => buildMonthGrid(viewMonth.year, viewMonth.month),
    [viewMonth.year, viewMonth.month],
  );

  const nowDate = new Date(nowMs);
  const isCurrentMonthView =
    viewMonth.year === nowDate.getFullYear() && viewMonth.month === nowDate.getMonth();

  const handlePickDay = (dayStartMs: number) => {
    const picked = new Date(dayStartMs);
    picked.setHours(18, 0, 0, 0);
    onChange(picked.getTime());
  };

  return (
    <div className="sm-dp" role="group" aria-label="选择截止日期">
      <div className="sm-dp-presets">
        {QUICK_PRESETS.map((preset) => {
          const targetMs = resolveQuickDatePreset(preset.key, nowMs);
          const active = value !== null && isSameLocalDay(value, targetMs);
          return (
            <button
              key={preset.key}
              type="button"
              className="sm-dp-preset-btn"
              data-active={active ? 'true' : undefined}
              onClick={() => onChange(targetMs)}
            >
              {preset.label}
            </button>
          );
        })}
      </div>

      <div className="sm-dp-nav">
        <span className="sm-dp-month-label">
          {viewMonth.year}年 {viewMonth.month + 1}月
        </span>
        <Inline gap={1} align="center">
          {!isCurrentMonthView ? (
            <button
              type="button"
              className="sm-dp-today-jump"
              onClick={() =>
                setViewMonth({ year: nowDate.getFullYear(), month: nowDate.getMonth() })
              }
            >
              本月
            </button>
          ) : null}
          <Tooltip content="上个月">
            <IconButton
              size="xs"
              variant="ghost"
              label="上个月"
              icon={<ChevronLeft size={13} />}
              onClick={() =>
                setViewMonth((prev) =>
                  prev.month === 0
                    ? { year: prev.year - 1, month: 11 }
                    : { year: prev.year, month: prev.month - 1 },
                )
              }
            />
          </Tooltip>
          <Tooltip content="下个月">
            <IconButton
              size="xs"
              variant="ghost"
              label="下个月"
              icon={<ChevronRight size={13} />}
              onClick={() =>
                setViewMonth((prev) =>
                  prev.month === 11
                    ? { year: prev.year + 1, month: 0 }
                    : { year: prev.year, month: prev.month + 1 },
                )
              }
            />
          </Tooltip>
        </Inline>
      </div>

      <div className="sm-dp-weekdays" aria-hidden="true">
        {WEEKDAYS.map((w, idx) => (
          <span key={w} className="sm-dp-weekday" data-weekend={idx >= 5 ? 'true' : undefined}>
            {w}
          </span>
        ))}
      </div>

      <div className="sm-dp-grid">
        {cells.map((cell) => {
          const isToday = isSameLocalDay(cell.dayStartMs, nowMs);
          const isSelected = value !== null && isSameLocalDay(value, cell.dayStartMs);
          return (
            <button
              key={cell.dayStartMs}
              type="button"
              className="sm-dp-day"
              aria-label={`${cell.date.getFullYear()}年${cell.date.getMonth() + 1}月${cell.date.getDate()}日`}
              aria-pressed={isSelected}
              data-muted={!cell.inCurrentMonth ? 'true' : undefined}
              data-today={isToday ? 'true' : undefined}
              data-selected={isSelected ? 'true' : undefined}
              onClick={() => handlePickDay(cell.dayStartMs)}
            >
              <span>{cell.date.getDate()}</span>
            </button>
          );
        })}
      </div>

      <div className="sm-dp-foot">
        <span className="sm-dp-summary" data-has-value={value !== null ? 'true' : undefined}>
          <Calendar size={11} />
          <span>{formatFullDateSummary(value, nowMs)}</span>
        </span>
        {value !== null ? (
          <button
            type="button"
            className="sm-dp-clear-btn"
            onClick={() => onChange(null)}
          >
            <X size={11} />
            <span>清除</span>
          </button>
        ) : null}
      </div>
    </div>
  );
}
