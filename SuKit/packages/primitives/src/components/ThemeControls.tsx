import React from 'react';
import { Check, Monitor, Moon, Sun } from 'lucide-react';
import { useTheme, type ThemeMode } from '@sukit/tokens';
import { cx } from '../internal/utils.ts';
import { IconButton } from './Button.tsx';
import { SegmentedControl } from './Navigation.tsx';
import { Tooltip } from './Overlay.tsx';

export interface ThemeModeToggleProps {
  size?: 'xs' | 'sm' | 'md' | 'lg';
  className?: string;
}

export function ThemeModeToggle({ size = 'sm', className }: ThemeModeToggleProps) {
  const { resolvedMode, toggleMode } = useTheme();
  const label = resolvedMode === 'dark' ? '切换为浅色模式' : '切换为深色模式';
  return (
    <Tooltip content={label} side="bottom">
      <IconButton
        size={size}
        variant="ghost"
        className={cx('sk-theme-mode-toggle', className)}
        label={label}
        icon={resolvedMode === 'dark' ? <Sun size={15} strokeWidth={1.7} /> : <Moon size={15} strokeWidth={1.7} />}
        onClick={toggleMode}
      />
    </Tooltip>
  );
}

export interface ThemePickerProps {
  showModeSwitch?: boolean;
  compact?: boolean;
  className?: string;
}

export function ThemePicker({ showModeSwitch = true, compact = false, className }: ThemePickerProps) {
  const { preset, mode, resolvedMode, setPreset, setMode, presets } = useTheme();

  return (
    <div className={cx('sk-theme-picker', className)} data-compact={compact ? 'true' : undefined}>
      {showModeSwitch ? (
        <div className="sk-theme-mode-row">
          <span className="sk-theme-section-label">外观亮度</span>
          <SegmentedControl<ThemeMode>
            size="sm"
            aria-label="外观亮度模式"
            value={mode}
            onChange={setMode}
            options={[
              { value: 'light', label: '浅色', icon: <Sun size={13} strokeWidth={1.7} /> },
              { value: 'dark', label: '深色', icon: <Moon size={13} strokeWidth={1.7} /> },
              { value: 'system', label: '跟随系统', icon: <Monitor size={13} strokeWidth={1.7} /> },
            ]}
          />
        </div>
      ) : null}

      <div className="sk-theme-preset-grid" role="radiogroup" aria-label="界面风格主题">
        {presets.map((item) => {
          const active = item.id === preset;
          const previewBg = resolvedMode === 'dark' ? item.swatches.darkCanvas : item.swatches.lightCanvas;
          return (
            <button
              key={item.id}
              type="button"
              role="radio"
              aria-checked={active}
              data-active={active ? 'true' : undefined}
              data-testid={`sukit-theme-preset-${item.id}`}
              className="sk-theme-card"
              onClick={() => setPreset(item.id)}
            >
              <span className="sk-theme-swatch-pair" aria-hidden="true">
                <span className="sk-theme-swatch-canvas" style={{ background: previewBg }} />
                <span className="sk-theme-swatch-accent" style={{ background: item.swatches.accent }} />
              </span>
              <span className="sk-theme-card-copy">
                <span className="sk-theme-card-title">{item.label}</span>
                {!compact ? <span className="sk-theme-card-desc">{item.description}</span> : null}
              </span>
              {active ? (
                <span className="sk-theme-card-check" aria-hidden="true">
                  <Check size={14} strokeWidth={2.2} />
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}
