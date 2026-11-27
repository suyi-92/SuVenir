import React from 'react';
import { Copy, Minus, Square, X } from 'lucide-react';
import { cx, Tooltip } from '@sukit/primitives';

export interface WindowTitlebarProps extends React.HTMLAttributes<HTMLElement> {
  leading?: React.ReactNode;
  center?: React.ReactNode;
  trailing?: React.ReactNode;
  showWindowControls?: boolean;
  isMaximized?: boolean;
  onMinimize?: () => void;
  onToggleMaximize?: () => void;
  onClose?: () => void;
  onStartDrag?: () => void;
}

const NO_DRAG_SELECTOR = 'button, input, select, textarea, a, [role="button"], [data-no-drag="true"]';

export function WindowTitlebar({
  leading,
  center,
  trailing,
  showWindowControls = false,
  isMaximized = false,
  onMinimize,
  onToggleMaximize,
  onClose,
  onStartDrag,
  className,
  onMouseDown,
  onDoubleClick,
  ...rest
}: WindowTitlebarProps) {
  const useManagedDrag = Boolean(onStartDrag);

  const handleMouseDown = (e: React.MouseEvent<HTMLElement>) => {
    onMouseDown?.(e);
    if (e.defaultPrevented || e.button !== 0) return;
    if ((e.target as HTMLElement).closest(NO_DRAG_SELECTOR)) return;

    if (e.detail >= 2) {
      if (onToggleMaximize) {
        e.preventDefault();
        onToggleMaximize();
      }
      return;
    }

    if (onStartDrag) {
      e.preventDefault();
      onStartDrag();
    }
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLElement>) => {
    onDoubleClick?.(e);
    if (e.defaultPrevented || useManagedDrag || !onToggleMaximize) return;
    if ((e.target as HTMLElement).closest(NO_DRAG_SELECTOR)) return;
    onToggleMaximize();
  };

  return (
    <header
      className={cx('sk-titlebar', className)}
      data-has-center={center ? 'true' : undefined}
      data-tauri-drag-region={useManagedDrag ? undefined : ''}
      onDoubleClick={handleDoubleClick}
      onMouseDown={handleMouseDown}
      {...rest}
    >
      <div className="sk-titlebar-left">
        {leading}
      </div>
      <div className="sk-titlebar-center" data-tauri-drag-region={useManagedDrag ? undefined : ''}>
        {center}
      </div>
      <div className="sk-titlebar-right">
        {trailing}
        {showWindowControls ? (
          <div className="sk-win-controls" aria-label="窗口控制" data-no-drag="true">
            <Tooltip content="最小化" side="bottom">
              <button type="button" className="sk-win-btn" aria-label="最小化" onClick={onMinimize}>
                <Minus size={14} strokeWidth={1.6} />
              </button>
            </Tooltip>
            <Tooltip content={isMaximized ? '还原窗口' : '最大化'} side="bottom">
              <button
                type="button"
                className="sk-win-btn"
                aria-label={isMaximized ? '还原窗口' : '最大化'}
                onClick={onToggleMaximize}
              >
                {isMaximized ? <Copy size={12} strokeWidth={1.6} /> : <Square size={12} strokeWidth={1.6} />}
              </button>
            </Tooltip>
            <Tooltip content="关闭" side="bottom">
              <button type="button" className="sk-win-btn sk-win-btn-close" aria-label="关闭窗口" onClick={onClose}>
                <X size={14} strokeWidth={1.7} />
              </button>
            </Tooltip>
          </div>
        ) : null}
      </div>
    </header>
  );
}
