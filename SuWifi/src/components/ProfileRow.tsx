import type {PointerEventHandler} from 'react';
import {Badge, Button, Checkbox, Tooltip} from '@sukit/primitives';
import {GripVertical, LockKeyhole} from 'lucide-react';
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
  signalUnavailable?: string;
  onConnect: () => void;
  dragging: boolean;
  insertion?: 'before' | 'after';
  disabled: boolean;
  onDragStart: PointerEventHandler<HTMLSpanElement>;
  onFocus: () => void;
  onToggle: () => void;
}

function Signal({quality, unavailable}: {quality: number | null; unavailable?: string}) {
  if (unavailable || quality == null) return <span className="signal" title={unavailable ?? '暂未扫描到信号'}>—</span>;
  const tone = quality >= 60 ? 'positive' : quality >= 30 ? 'warning' : 'danger';
  return (
    <span className="signal">
      <span className="signal-bars" data-tone={tone} aria-hidden="true">
        {[0, 25, 50, 75].map(level => <i key={level} data-lit={quality > level} />)}
      </span>
      {quality}%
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

export function ProfileRow({row, number, current, active, tabStop, connecting, connectDisabled, signalUnavailable, onConnect,
  dragging, insertion, disabled, onDragStart, onFocus, onToggle}: Props) {
  const p = row.profile;
  const reason = lockReason(p);
  const hint = reason && lockHint(p, reason);
  return (
    <div className="profile-row" role="listitem" tabIndex={tabStop ? 0 : -1}
      aria-label={p.name + (hint ? '，' + hint : row.checked ? '，已勾选' : '，未勾选')}
      data-row-id={row.rowId} data-active={active} data-checked={row.checked} data-locked={!!reason}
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
          <span className="row-grip" onPointerDown={onDragStart} title="拖动调整顺序">
            <GripVertical size={17} />
          </span>
          <span className="row-order">{row.checked && <b>{String(number).padStart(2, '0')}</b>}</span>
          <Checkbox checked={row.checked} tabIndex={-1} label={p.name} hideLabel disabled={disabled}
            onCheckedChange={onToggle} />
        </> : <Tooltip content={hint}><span className="row-lock"><LockKeyhole size={15} /></span></Tooltip>}
      </div>
      <div className="profile-name">
        <span className="name-copy" title={p.name + (p.ssid !== p.name ? ' · ' + p.ssid : '')}>
          <strong>{p.name}</strong>
          {p.ssid && p.ssid !== p.name && <small>{p.ssid}</small>}
        </span>
        {current && <Badge tone="positive">当前</Badge>}
        {row.identityChanged && <Badge tone="warning">身份变更</Badge>}
        {p.open && <Badge tone="warning">无加密</Badge>}
        {!current && canConnect(p) && <Button ref={retainRowFocus} className="profile-connect" variant="secondary" size="sm"
          disabled={disabled || (connectDisabled && !connecting)} aria-busy={connecting} aria-disabled={connecting || undefined}
          tabIndex={active ? 0 : -1} title={'连接至 ' + p.name} aria-label={'连接 ' + p.name}
          onDoubleClick={e => e.stopPropagation()} onClick={e => {
            e.stopPropagation();
            if (!connecting) onConnect();
          }}>{connecting ? '连接中' : '连接'}</Button>}
      </div>
      <span className="auth-copy">{reason ?? authLabel(p)}</span>
      <Signal quality={row.live ?? row.scanned} unavailable={signalUnavailable} />
    </div>
  );
}
