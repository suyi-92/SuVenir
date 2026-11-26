import React from 'react';
import { Check, Monitor, Moon, Sun } from 'lucide-react';
import { useTheme, type ThemeMode, type ThemePreset } from '@sukit/tokens';
import { retainInputModality, shouldClearPointerFocus } from '../internal/input-modality.ts';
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
  value?: ThemePreset;
  onValueChange?: (preset: ThemePreset) => void;
  className?: string;
}

export function ThemePicker({
  showModeSwitch = true,
  compact = false,
  value: controlledPreset,
  onValueChange,
  className,
}: ThemePickerProps) {
  React.useLayoutEffect(() => (typeof document !== 'undefined' ? retainInputModality(document) : undefined), []);
  const { preset: contextPreset, mode, resolvedMode, setPreset: setContextPreset, setMode, presets } = useTheme();
  const preset = controlledPreset ?? contextPreset;
  const selectPreset = React.useCallback(
    (next: ThemePreset) => {
      if (onValueChange) onValueChange(next);
      else setContextPreset(next);
    },
    [onValueChange, setContextPreset],
  );
  const cardRefs = React.useRef<Array<HTMLButtonElement | null>>([]);
  const activeIdx = Math.max(0, presets.findIndex((item) => item.id === preset));

  const handleCardKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
    if (shouldClearPointerFocus(event.nativeEvent)) {
      event.currentTarget.removeAttribute('data-pointer-focus');
    }
    let nextIdx: number | undefined;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIdx = (idx + 1) % presets.length;
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIdx = (idx - 1 + presets.length) % presets.length;
    } else if (event.key === 'Home') {
      nextIdx = 0;
    } else if (event.key === 'End') {
      nextIdx = presets.length - 1;
    }
    if (nextIdx === undefined || nextIdx === idx) return;
    event.preventDefault();
    const target = presets[nextIdx];
    if (!target) return;
    selectPreset(target.id);
    const btn = cardRefs.current[nextIdx];
    if (btn) {
      btn.removeAttribute('data-pointer-focus');
      btn.focus({ preventScroll: true });
    }
  };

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
        {presets.map((item, idx) => {
          const active = item.id === preset;
          const previewCanvas = resolvedMode === 'dark' ? item.swatches.darkCanvas : item.swatches.lightCanvas;
          const previewSurface = resolvedMode === 'dark' ? item.swatches.darkSurface : item.swatches.lightSurface;
          const previewAccent = resolvedMode === 'dark' ? item.swatches.darkAccent : item.swatches.accent;
          return (
            <button
              key={item.id}
              ref={(el) => {
                cardRefs.current[idx] = el;
              }}
              type="button"
              role="radio"
              tabIndex={idx === activeIdx ? 0 : -1}
              aria-checked={active}
              data-active={active ? 'true' : undefined}
              data-testid={`sukit-theme-preset-${item.id}`}
              className="sk-theme-card"
              onPointerDown={(e) => {
                e.currentTarget.setAttribute('data-pointer-focus', '');
              }}
              onKeyDown={(e) => handleCardKeyDown(e, idx)}
              onBlur={(e) => {
                if (e.currentTarget.ownerDocument.activeElement !== e.currentTarget) {
                  e.currentTarget.removeAttribute('data-pointer-focus');
                }
              }}
              onClick={() => selectPreset(item.id)}
            >
              <span className="sk-theme-swatch-pair" aria-hidden="true">
                <span
                  className="sk-theme-swatch-canvas"
                  style={{
                    background: `linear-gradient(135deg, ${previewCanvas} 52%, ${previewSurface} 52%)`,
                  }}
                />
                <span className="sk-theme-swatch-accent" style={{ background: previewAccent }} />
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
