import type {PointerEventHandler} from 'react';
import {Badge, Button, Checkbox, Tooltip} from '@sukit/primitives';
import {ArrowDown, ArrowUp, GripVertical, LockKeyhole} from 'lucide-react';
import {authLabel, canConnect, lockHint, lockReason} from '../domain/profiles';
import type {ProfileRow as Row} from '../state/model';

interface Props {
  row: Row;
  number: number;
  current: boolean;
  active: boolean;
  tabStop: boolean;
  connecting: boolean;
  connectDisabled: boolean;
  scanReady: boolean;
  signalUnavailable?: string;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onConnect: () => void;
  dragging: boolean;
  insertion?: 'before' | 'after';
  disabled: boolean;
  onDragStart: PointerEventHandler<HTMLSpanElement>;
  onFocus: () => void;
  onToggle: () => void;
}

export function Signal({
  quality,
  unavailable,
  outOfRange = false,
}: {
  quality: number | null;
  unavailable?: string;
  outOfRange?: boolean;
}) {
  if (unavailable) return <span className="signal" data-empty="true" title={unavailable}>—</span>;
  if (quality == null) {
    if (outOfRange) {
      return (
        <span className="signal" data-empty="true" title="当前周围未扫描到此热点信号">
          <span className="signal-bars" data-tone="muted" aria-hidden="true">
            {[0, 25, 50, 75].map(level => <i key={level} data-lit={false} />)}
          </span>
          <span className="signal-offline-text">无信号</span>
        </span>
      );
    }
    return <span className="signal" data-empty="true" title="暂未扫描到信号">—</span>;
  }
  const tone = quality >= 60 ? 'positive' : quality >= 30 ? 'warning' : 'danger';
  return (
    <span className="signal" data-tone={tone}>
      <span className="signal-bars" data-tone={tone} aria-hidden="true">
        {[0, 25, 50, 75].map(level => <i key={level} data-lit={quality > level} />)}
      </span>
      <b className="signal-value">{quality}%</b>
    </span>
  );
}

export function focusAfterConnect(row: HTMLElement) {
  row.dataset.keepActive = '1';
  row.focus({preventScroll: true});
  delete row.dataset.keepActive;
}

function retainRowFocus(button: HTMLButtonElement | null) {
  if (!button) return;
  return () => {
    if (document.activeElement !== button) return;
    const row = button.closest<HTMLElement>('[data-row-id]');
    queueMicrotask(() => {
      if (!button.isConnected && row?.isConnected && document.activeElement === document.body) {
        focusAfterConnect(row);
      }
    });
  };
}

export function ProfileRow({
  row,
  number,
  current,
  active,
  tabStop,
  connecting,
  connectDisabled,
  scanReady,
  signalUnavailable,
  canMoveUp,
  canMoveDown,
  onMoveUp,
  onMoveDown,
  onConnect,
  dragging,
  insertion,
  disabled,
  onDragStart,
  onFocus,
  onToggle,
}: Props) {
  const p = row.profile;
  const reason = lockReason(p);
  const hint = reason && lockHint(p, reason);
  const quality = row.live ?? row.scanned;
  const inRange = current || quality !== null;
  const outOfRange = !inRange && !signalUnavailable && scanReady;
  const presenceState = inRange
    ? (quality !== null && quality < 35 ? 'weak' : 'online')
    : outOfRange ? 'offline' : 'unknown';

  return (
    <div className="profile-row" role="listitem" tabIndex={tabStop ? 0 : -1}
      aria-label={p.name + (hint ? '，' + hint : row.checked ? '，已勾选' : '，未勾选') + (outOfRange ? '，当前不在信号范围' : '')}
      data-row-id={row.rowId} data-active={active} data-checked={row.checked} data-locked={!!reason}
      data-in-range={inRange ? 'true' : outOfRange ? 'false' : 'unknown'}
      data-dragging={dragging} data-insert={insertion}
      onFocus={event => {
        if (event.target === event.currentTarget && event.currentTarget.dataset.keepActive !== '1') onFocus();
      }}
      onClick={event => {
        if (!(event.target instanceof Element) || event.target.closest('[role="checkbox"], button')) return;
        if (!active && document.activeElement === event.currentTarget) onFocus();
        else event.currentTarget.focus({preventScroll: true});
        if (!disabled && reason) onToggle();
      }}
      onDoubleClick={event => {
        if (!disabled && !reason && event.target instanceof Element && event.target.closest('.profile-name')) onToggle();
      }}>
      <div className="row-controls">
        {!reason ? <>
          <span className="row-grip" onPointerDown={onDragStart} title="按住拖动调整守护顺序">
            <GripVertical size={17} />
          </span>
          <span className="row-order">{row.checked && <b>{String(number).padStart(2, '0')}</b>}</span>
          <Checkbox checked={row.checked} tabIndex={-1} label={p.name} hideLabel disabled={disabled}
            onCheckedChange={onToggle} />
        </> : <Tooltip content={hint}><span className="row-lock"><LockKeyhole size={15} /></span></Tooltip>}
      </div>
      <div className="profile-name">
        <i className="presence-dot" data-state={presenceState}
          title={inRange ? '当前在信号范围内' : outOfRange ? '当前未搜到此热点信号' : '等待扫描信号'}
          aria-hidden="true" />
        <span className="name-copy" title={p.name + (p.ssid !== p.name ? ' · ' + p.ssid : '')}>
          <strong>{p.name}</strong>
          {p.ssid && p.ssid !== p.name && <small>{p.ssid}</small>}
        </span>
        {current && <Badge tone="positive">当前</Badge>}
        {row.identityChanged && <Badge tone="warning">身份变更</Badge>}
        {p.open && <Badge tone="warning">无加密</Badge>}
        {outOfRange && !reason && <span className="range-pill">不在范围</span>}
      </div>
      <span className="auth-copy">{reason ?? authLabel(p)}</span>
      <Signal quality={quality} unavailable={signalUnavailable} outOfRange={outOfRange} />
      <div className="row-actions">
        {!reason && (
          <span className="row-quick-move">
            <button
              type="button"
              className="row-step"
              tabIndex={-1}
              disabled={disabled || !canMoveUp}
              title={'上移 ' + p.name}
              aria-label={'上移 ' + p.name}
              onDoubleClick={e => e.stopPropagation()}
              onClick={e => {
                e.stopPropagation();
                onMoveUp();
              }}
            >
              <ArrowUp size={13} />
            </button>
            <button
              type="button"
              className="row-step"
              tabIndex={-1}
              disabled={disabled || !canMoveDown}
              title={'下移 ' + p.name}
              aria-label={'下移 ' + p.name}
              onDoubleClick={e => e.stopPropagation()}
              onClick={e => {
                e.stopPropagation();
                onMoveDown();
              }}
            >
              <ArrowDown size={13} />
            </button>
          </span>
        )}
        {current ? (
          <span className="row-current-state">已连接</span>
        ) : canConnect(p) ? (
          <Button ref={retainRowFocus} className="profile-connect" variant="secondary" size="sm"
            disabled={disabled || (connectDisabled && !connecting)} aria-busy={connecting} aria-disabled={connecting || undefined}
            tabIndex={active ? 0 : -1}
            title={outOfRange ? '当前未扫描到信号，点击仍可尝试连接至 ' + p.name : '连接至 ' + p.name}
            aria-label={'连接 ' + p.name}
            onDoubleClick={e => e.stopPropagation()} onClick={e => {
              e.stopPropagation();
              if (!connecting) onConnect();
            }}>{connecting ? '连接中' : '连接'}</Button>
        ) : null}
      </div>
    </div>
  );
}
