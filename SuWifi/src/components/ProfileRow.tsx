import type {PointerEventHandler} from 'react';
import {Badge, Checkbox, Tooltip} from '@sukit/primitives';
import {GripVertical, LockKeyhole} from 'lucide-react';
import {isEnterprise, lockReason} from '../domain/profiles';
import type {ProfileRow as Row} from '../state/model';

interface Props {
  row: Row;
  number: number;
  current: boolean;
  active: boolean;
  dragging: boolean;
  insertion?: 'before' | 'after';
  disabled: boolean;
  onDragStart: PointerEventHandler<HTMLSpanElement>;
  onFocus: () => void;
  onToggle: () => void;
}

function Signal({quality}: {quality: number | null}) {
  if (quality == null) return <span className="signal">—</span>;
  return (
    <span className="signal">
      <span className="signal-bars" aria-hidden="true">
        {[0, 25, 50, 75].map(level => <i key={level} data-lit={quality > level} />)}
      </span>
      {quality}%
    </span>
  );
}

export function ProfileRow({row, number, current, active, dragging, insertion, disabled, onDragStart, onFocus, onToggle}: Props) {
  const p = row.profile;
  const reason = lockReason(p);
  const auth = p.open ? '开放网络' : isEnterprise(p) ? '企业 · 机器认证' :
    p.auth === 'OWE' ? 'OWE' : p.auth === 'WPA3SAE' ? 'WPA3' : p.auth === 'WPA2PSK' ? 'WPA2' : 'WPA';
  return (
    <div className="profile-row" role="listitem" tabIndex={active ? 0 : -1}
      aria-label={p.name + (reason ? '，' + reason : row.checked ? '，已勾选' : '，未勾选')}
      data-row-id={row.rowId} data-active={active} data-locked={!!reason}
      data-dragging={dragging} data-insert={insertion} onFocus={onFocus}
      onClick={event => event.currentTarget.focus({preventScroll: true})}>
      <div className="row-controls">
        {!reason ? <>
          <span className="row-grip" onPointerDown={onDragStart} title="拖动调整顺序">
            <GripVertical size={17} />
          </span>
          <span className="row-order">{row.checked && <b>{String(number).padStart(2, '0')}</b>}</span>
          <Checkbox checked={row.checked} tabIndex={-1} label={p.name} hideLabel disabled={disabled}
            onCheckedChange={onToggle} />
        </> : <Tooltip content={reason}><span className="row-lock"><LockKeyhole size={15} /></span></Tooltip>}
      </div>
      <div className="profile-name">
        <span className="name-copy" title={p.name + (p.ssid !== p.name ? ' · ' + p.ssid : '')}>
          <strong>{p.name}</strong>
          {p.ssid && p.ssid !== p.name && <small>{p.ssid}</small>}
        </span>
        {current && <Badge tone="positive">当前</Badge>}
        {row.identityChanged && <Badge tone="warning">身份变更</Badge>}
        {p.open && <Badge tone="warning">无加密</Badge>}
      </div>
      <span className="auth-copy">{reason ?? auth}</span>
      <Signal quality={row.live ?? row.scanned} />
    </div>
  );
}
