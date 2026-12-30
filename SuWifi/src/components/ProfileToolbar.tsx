import {Button, Toggle} from '@sukit/primitives';
import {ArrowDown, ArrowUp, ArrowUpToLine, ListOrdered} from 'lucide-react';
import type {AdapterDraft} from '../state/model';

interface Props {
  draft?: AdapterDraft;
  disabled: boolean;
  active: number;
  movable: number;
  changeLabel?: string;
  move: (index: number) => void;
  bySignal: (checked: boolean) => void;
}

export function ProfileToolbar({draft, disabled, active, movable, changeLabel, move, bySignal}: Props) {
  const count = draft?.rows.filter(r => r.checked).length ?? 0;
  const total = draft?.rows.length ?? 0;
  const row = active >= 0 && active < movable ? draft?.rows[active] : undefined;
  const target = row && '调序目标 · ' + row.profile.name;
  const reserved = draft?.reservedMissing.length ?? 0;
  const locked = disabled || active < 0 || active >= movable;
  return (
    <div className="profile-toolbar">
      <div className="list-heading">
        <h2><ListOrdered size={18} />轮询白名单</h2>
        {changeLabel && <span className="change-label">{changeLabel}</span>}
        <span className="selected-count">已选 <b>{count}</b> / 可选 {movable}{total > movable && ' · 共 ' + total}</span>
        {reserved > 0 && <span className="reserved">保留 {reserved} 个名额</span>}
      </div>
      <div className="list-tools">
        <Toggle label="故障时优先强信号" checked={draft?.settings.bySignal ?? false}
          size="sm" onCheckedChange={bySignal} disabled={disabled} />
        <span className="sort-target" title={target}>{active < 0 ? <span>点击行或拖动手柄调整顺序</span> :
          <>调序项：<span>{row?.profile.name ?? '不可调序'}</span>{row && !row.checked && '（未勾选）'}</>}</span>
        <div className="sort-tools">
          <Button size="sm" title={target} disabled={locked || active === 0} icon={<ArrowUpToLine size={14} />} onClick={() => move(0)}>置顶</Button>
          <Button size="sm" title={target} disabled={locked || active === 0} icon={<ArrowUp size={14} />} onClick={() => move(active - 1)}>上移</Button>
          <Button size="sm" title={target} disabled={locked || active === movable - 1} icon={<ArrowDown size={14} />} onClick={() => move(active + 1)}>下移</Button>
        </div>
      </div>
    </div>
  );
}
