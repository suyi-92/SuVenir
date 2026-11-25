import React from 'react';
import { Copy, Minus, Square, X } from 'lucide-react';
import { cx } from '@sukit/primitives';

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
  ...rest
}: WindowTitlebarProps) {
  const handleDoubleClick = (e: React.MouseEvent<HTMLElement>) => {
    if (!onToggleMaximize) return;
    if ((e.target as HTMLElement).closest('button, input, select, textarea, a, [data-no-drag="true"]')) return;
    onToggleMaximize();
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLElement>) => {
    if (e.button !== 0 || !onStartDrag) return;
    if ((e.target as HTMLElement).closest('button, input, select, textarea, a, [data-no-drag="true"]')) return;
    onStartDrag();
  };

  return (
    <header
      className={cx('sk-titlebar', className)}
      data-tauri-drag-region=""
      onDoubleClick={handleDoubleClick}
      onMouseDown={handleMouseDown}
      {...rest}
    >
      <div className="sk-titlebar-left" data-no-drag="true">
        {leading}
      </div>
      <div className="sk-titlebar-center" data-tauri-drag-region="">
        {center}
      </div>
      <div className="sk-titlebar-right" data-no-drag="true">
        {trailing}
        {showWindowControls ? (
          <div className="sk-win-controls" aria-label="窗口控制">
            <button type="button" className="sk-win-btn" aria-label="最小化" title="最小化" onClick={onMinimize}>
              <Minus size={14} strokeWidth={1.6} />
            </button>
            <button
              type="button"
              className="sk-win-btn"
              aria-label={isMaximized ? '还原窗口' : '最大化'}
              title={isMaximized ? '还原窗口' : '最大化'}
              onClick={onToggleMaximize}
            >
              {isMaximized ? <Copy size={12} strokeWidth={1.6} /> : <Square size={12} strokeWidth={1.6} />}
            </button>
            <button type="button" className="sk-win-btn sk-win-btn-close" aria-label="关闭窗口" title="关闭" onClick={onClose}>
              <X size={14} strokeWidth={1.7} />
            </button>
          </div>
        ) : null}
      </div>
    </header>
  );
}
